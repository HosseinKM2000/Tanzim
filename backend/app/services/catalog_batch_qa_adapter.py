"""
Auditable QA-only adapter for staging verified source catalog bundles into Tanzim's
existing shared CatalogProduct + CatalogFamily registry.

Hard safety invariants:
- Refuses to execute in production or non-QA/test environments.
- Requires platform-admin authority (`is_admin(actor)`).
- Refuses any write unless `CATALOG_ON_DEMAND_ADOPTION_ENABLED` is True (proving
  Gate 1 no-fan-out to Store InventoryItem/SyncChange) and
  `CATALOG_REFERENCE_MEDIA_V1_ENABLED` is True (for CatalogFamily registry).
- Never bypasses media rights (`rights_confirmed` is never faked to True when
  source `rights_status` is not cleared).
- Never publishes a `CatalogRelease` or mutates `CatalogReleasePointer`.
- Establishes idempotency via an explicit QA mapping ledger (`reference_id ->
  catalog_product_id`) and never silently hijacks existing DB rows by name alone.
- Captures before/after operational row counts and asserts ZERO deltas on
  InventoryItem, Category, Label, InventoryTransaction, Invoice, SyncChange,
  SyncOperation, CatalogRelease, and CatalogReleasePointer.
"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import zipfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import HTTPException, status
from PIL import Image
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import settings
from ..models import (
    CatalogFamily,
    CatalogProduct,
    CatalogProductFamily,
    CatalogRelease,
    CatalogReleasePointer,
    Category,
    Industry,
    InventoryItem,
    InventoryTransaction,
    Invoice,
    Label,
    ReferenceMediaAsset,
    SyncChange,
    SyncOperation,
    User,
)
from ..schemas import CatalogFamilyCreate, CatalogProductCreate
from . import catalog_product_service, catalog_reference_service
from .authorization_service import is_admin


ALLOWED_QA_ENVIRONMENTS = {"test", "qa"}
EXPECTED_IMAGE_SIZE = (800, 800)


@dataclass(frozen=True)
class VerifiedBatchBundle:
    zip_path: Path
    zip_sha256: str
    zip_size_bytes: int
    root_prefix: str
    bundle_name: str
    version: str
    public_release_allowed: bool
    logo_sha256: str
    manifest_files_verified: int
    records: list[dict[str, Any]]


def _assert_safe_zip_member(info: zipfile.ZipInfo) -> None:
    name = info.filename
    if name.startswith("/") or name.startswith("\\") or ".." in Path(name).parts:
        raise ValueError(f"UNSAFE_ZIP_PATH:{name}")
    # Unix symlink mode check (0o120000)
    if ((info.external_attr >> 16) & 0o170000) == 0o120000:
        raise ValueError(f"ZIP_SYMLINK_FORBIDDEN:{name}")
    if info.file_size > 20 * 1024 * 1024:
        raise ValueError(f"ZIP_ENTRY_TOO_LARGE:{name}")


def verify_batch_zip(zip_path: str | Path) -> VerifiedBatchBundle:
    """Read-only cryptographic, structural, and image verification of the source ZIP."""
    path = Path(zip_path).expanduser().resolve()
    if not path.is_file():
        raise FileNotFoundError(f"BATCH_ZIP_NOT_FOUND:{path}")

    raw_bytes = path.read_bytes()
    zip_sha256 = hashlib.sha256(raw_bytes).hexdigest()

    with zipfile.ZipFile(io.BytesIO(raw_bytes), "r") as zf:
        bad_member = zf.testzip()
        if bad_member is not None:
            raise ValueError(f"CORRUPT_ZIP_MEMBER:{bad_member}")

        infos = zf.infolist()
        seen_names: set[str] = set()
        for info in infos:
            _assert_safe_zip_member(info)
            if info.filename in seen_names:
                raise ValueError(f"DUPLICATE_ZIP_ENTRY:{info.filename}")
            seen_names.add(info.filename)

        manifest_candidates = [n for n in seen_names if n.endswith("manifest.json")]
        if len(manifest_candidates) != 1:
            raise ValueError("MANIFEST_JSON_NOT_UNIQUE")
        manifest_member = manifest_candidates[0]
        root_prefix = manifest_member[: -len("manifest.json")]

        manifest = json.loads(zf.read(manifest_member).decode("utf-8"))
        manifest_files = manifest.get("files", [])
        verified_files = 0
        for entry in manifest_files:
            rel = entry["path"]
            member = f"{root_prefix}{rel}"
            if member not in seen_names:
                raise ValueError(f"MANIFEST_FILE_MISSING:{rel}")
            data = zf.read(member)
            actual_sha = hashlib.sha256(data).hexdigest()
            if entry.get("sha256") and actual_sha != entry["sha256"]:
                raise ValueError(f"MANIFEST_SHA_MISMATCH:{rel}")
            expected_size = entry.get("size_bytes", entry.get("bytes"))
            if expected_size is not None and len(data) != int(expected_size):
                raise ValueError(f"MANIFEST_SIZE_MISMATCH:{rel}")
            verified_files += 1

        products_json = json.loads(zf.read(f"{root_prefix}products.json").decode("utf-8"))
        records = products_json.get("products") or products_json.get("records") or []
        if not isinstance(records, list) or len(records) != 20:
            raise ValueError(f"UNEXPECTED_RECORD_COUNT:{len(records)}")

        csv_text = zf.read(f"{root_prefix}products.csv").decode("utf-8-sig")
        csv_rows = {
            (row.get("catalog_reference_id") or row.get("reference_id") or "").strip(): row
            for row in csv.DictReader(io.StringIO(csv_text))
        }

        logo_member = f"{root_prefix}brand/tanzim_logo_ORIGINAL_48.png"
        if logo_member not in seen_names:
            logo_member = f"{root_prefix}brand/Tanzim_original_favicon_48.png"
        logo_bytes = zf.read(logo_member)
        logo_sha256 = hashlib.sha256(logo_bytes).hexdigest()
        expected_logo_sha = manifest.get("logo_original_sha256") or products_json.get("brand_logo_original_sha256")
        if expected_logo_sha and logo_sha256 != expected_logo_sha:
            raise ValueError("LOGO_SHA256_MISMATCH")

        seen_ref_ids: set[str] = set()
        seen_image_paths: set[str] = set()
        for idx, rec in enumerate(records, start=1):
            ref_id = (rec.get("catalog_reference_id") or rec.get("reference_id") or "").strip()
            if not ref_id or ref_id in seen_ref_ids:
                raise ValueError(f"INVALID_OR_DUPLICATE_REF_ID:{ref_id}")
            seen_ref_ids.add(ref_id)

            title = (rec.get("name_fa") or rec.get("name_fa_source_corrected") or "").strip()
            if not title:
                raise ValueError(f"EMPTY_TITLE:{ref_id}")

            csv_row = csv_rows.get(ref_id)
            if csv_row is None:
                raise ValueError(f"CSV_MISSING_RECORD:{ref_id}")
            csv_title = (csv_row.get("name_fa") or csv_row.get("name_fa_source_corrected") or "").strip()
            if csv_title != title:
                raise ValueError(f"CSV_TITLE_MISMATCH:{ref_id}")

            img_rel = rec["image_path"]
            if img_rel in seen_image_paths:
                raise ValueError(f"DUPLICATE_IMAGE_MAPPING:{img_rel}")
            seen_image_paths.add(img_rel)
            img_bytes = zf.read(f"{root_prefix}{img_rel}")
            if hashlib.sha256(img_bytes).hexdigest() != rec["image_sha256"]:
                raise ValueError(f"IMAGE_SHA_MISMATCH:{ref_id}")
            if len(img_bytes) != int(rec["image_size_bytes"]):
                raise ValueError(f"IMAGE_SIZE_MISMATCH:{ref_id}")
            with Image.open(io.BytesIO(img_bytes)) as probe:
                if probe.format != "WEBP" or probe.size != EXPECTED_IMAGE_SIZE:
                    raise ValueError(f"IMAGE_FORMAT_OR_SIZE_INVALID:{ref_id}:{probe.format}:{probe.size}")
                probe.verify()

            crop_rel = rec.get("source_crop_path") or f"reference/{ref_id}_approved_photo_crop.png"
            if crop_rel:
                if f"{root_prefix}{crop_rel}" not in seen_names:
                    raise ValueError(f"SOURCE_CROP_MISSING:{ref_id}:{crop_rel}")
                crop_bytes = zf.read(f"{root_prefix}{crop_rel}")
                if rec.get("source_crop_sha256") and hashlib.sha256(crop_bytes).hexdigest() != rec["source_crop_sha256"]:
                    raise ValueError(f"CROP_SHA_MISMATCH:{ref_id}")

            legacy_codes = rec.get("legacy_codes_do_not_overwrite", rec.get("related_legacy_catalog_codes_DO_NOT_OVERWRITE", []))
            if isinstance(legacy_codes, str):
                try:
                    legacy_codes = json.loads(legacy_codes)
                except json.JSONDecodeError as error:
                    raise ValueError(f"INVALID_LEGACY_CODES_JSON:{ref_id}") from error
            if not isinstance(legacy_codes, list) or not all(isinstance(code, str) for code in legacy_codes):
                raise ValueError(f"INVALID_LEGACY_CODES:{ref_id}")

            # Normalize supported handoff schema revisions once at the trust boundary.
            # The staging path below consumes one canonical shape and never guesses IDs.
            rec["catalog_reference_id"] = ref_id
            rec["name_fa"] = title
            rec["source_title_status"] = rec.get("source_title_status") or rec.get("title_review_status", "UNKNOWN")
            rec["rights_status"] = rec.get("rights_status") or rec.get("public_reuse_rights", "NOT_VERIFIED")
            rec["source_crop_path"] = crop_rel
            rec["related_legacy_catalog_codes_DO_NOT_OVERWRITE"] = legacy_codes
            rec["_sequence"] = rec.get("sequence") or rec.get("source_position_rtl") or idx

    return VerifiedBatchBundle(
        zip_path=path,
        zip_sha256=zip_sha256,
        zip_size_bytes=len(raw_bytes),
        root_prefix=root_prefix,
        bundle_name=str(manifest.get("bundle_name") or path.stem),
        version=str(manifest.get("version") or products_json.get("catalog_version") or "unknown"),
        public_release_allowed=bool(manifest.get("public_release_allowed", False)),
        logo_sha256=logo_sha256,
        manifest_files_verified=verified_files,
        records=records,
    )


def snapshot_counts(db: Session) -> dict[str, int]:
    """Capture exact table row counts for catalog and operational tables."""
    return {
        "catalog_products": db.scalar(select(func.count(CatalogProduct.id))) or 0,
        "catalog_families": db.scalar(select(func.count(CatalogFamily.id))) or 0,
        "catalog_product_families": db.scalar(select(func.count(CatalogProductFamily.catalog_product_id))) or 0,
        "reference_media_assets": db.scalar(select(func.count(ReferenceMediaAsset.id))) or 0,
        "catalog_releases": db.scalar(select(func.count(CatalogRelease.id))) or 0,
        "catalog_release_pointers": db.scalar(select(func.count(CatalogReleasePointer.industry_id))) or 0,
        "inventory_items": db.scalar(select(func.count(InventoryItem.id))) or 0,
        "categories": db.scalar(select(func.count(Category.id))) or 0,
        "labels": db.scalar(select(func.count(Label.id))) or 0,
        "inventory_transactions": db.scalar(select(func.count(InventoryTransaction.id))) or 0,
        "invoices": db.scalar(select(func.count(Invoice.id))) or 0,
        "sync_changes": db.scalar(select(func.count(SyncChange.id))) or 0,
        "sync_operations": db.scalar(select(func.count(SyncOperation.id))) or 0,
    }


def _load_ledger(ledger_path: Path | None) -> dict[str, Any]:
    if ledger_path is None or not ledger_path.exists():
        return {"mappings": {}}
    return json.loads(ledger_path.read_text(encoding="utf-8"))


def _save_ledger(ledger_path: Path | None, ledger: dict[str, Any]) -> None:
    if ledger_path is None:
        return
    ledger_path.parent.mkdir(parents=True, exist_ok=True)
    ledger_path.write_text(json.dumps(ledger, ensure_ascii=False, indent=2), encoding="utf-8")


def stage_qa_connector_batch(
    db: Session,
    *,
    zip_path: str | Path,
    industry_id: int,
    actor: User,
    family_slug: str = "auto-connectors",
    family_name_fa: str = "سوکت‌ها و کانکتورها",
    ledger_path: str | Path | None = None,
    dry_run: bool = True,
) -> dict[str, Any]:
    """
    Safely dry-run or stage the 20 automotive connector catalog records into an
    isolated QA database using ONLY existing authorized Tanzim service primitives.
    """
    if settings.ENVIRONMENT not in ALLOWED_QA_ENVIRONMENTS:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"QA_BATCH_ADAPTER_FORBIDDEN_IN_ENVIRONMENT:{settings.ENVIRONMENT}",
        )
    if not is_admin(actor):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="PLATFORM_ADMIN_REQUIRED",
        )
    if db.get(Industry, industry_id) is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="INDUSTRY_NOT_FOUND",
        )

    if not dry_run:
        if not settings.CATALOG_ON_DEMAND_ADOPTION_ENABLED:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="CATALOG_ON_DEMAND_ADOPTION_MUST_BE_ENABLED_BEFORE_QA_STAGING",
            )
        if not settings.CATALOG_REFERENCE_MEDIA_V1_ENABLED:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="CATALOG_REFERENCE_MEDIA_V1_MUST_BE_ENABLED_FOR_FAMILY_REGISTRY",
            )

    bundle = verify_batch_zip(zip_path)
    before = snapshot_counts(db)
    ledger_file = Path(ledger_path) if ledger_path is not None else None
    ledger = _load_ledger(ledger_file)
    mappings: dict[str, dict[str, Any]] = ledger.setdefault("mappings", {})

    existing_family = db.scalar(
        select(CatalogFamily).where(
            CatalogFamily.industry_id == industry_id,
            CatalogFamily.slug == family_slug,
        )
    )
    family_action = "reuse" if existing_family is not None else "create"
    family_id: int | None = existing_family.id if existing_family is not None else None

    if not dry_run and existing_family is None:
        created_family = catalog_reference_service.create_family(
            db,
            CatalogFamilyCreate(
                industry_id=industry_id,
                slug=family_slug,
                name=family_name_fa,
                sort_order=10,
            ),
            actor=actor,
        )
        family_id = created_family.id

    results: list[dict[str, Any]] = []
    summary = {
        "new": 0,
        "reuse": 0,
        "conflict": 0,
        "blocked_title": 0,
        "rights_pending": 0,
        "image_present": 0,
        "publishable": 0,
        "media_blocked_rights": 0,
    }

    for rec in bundle.records:
        ref_id = rec["catalog_reference_id"]
        seq = rec["_sequence"]
        title = rec["name_fa"].strip()
        title_status = rec.get("source_title_status", "UNKNOWN")
        rights_status = rec.get("rights_status", "NOT_VERIFIED")
        tech_status = rec.get("technical_verification", "NOT_VERIFIED")
        pub_status = rec.get("publication_status", "DRAFT_QA_ONLY")
        rights_cleared = rights_status == "CLEARED_FOR_PUBLIC_REUSE" and bundle.public_release_allowed

        summary["image_present"] += 1
        if title_status != "TITLE_VERIFIED_FROM_SCREENSHOT":
            summary["blocked_title"] += 1
        if not rights_cleared:
            summary["rights_pending"] += 1
            summary["media_blocked_rights"] += 1

        ledger_entry = mappings.get(ref_id)
        existing_by_pk: CatalogProduct | None = None
        if ledger_entry and ledger_entry.get("industry_id") == industry_id:
            candidate = db.get(CatalogProduct, int(ledger_entry["catalog_product_id"]))
            if candidate is not None and candidate.industry_id == industry_id:
                existing_by_pk = candidate

        existing_by_name = db.scalar(
            select(CatalogProduct).where(
                CatalogProduct.industry_id == industry_id,
                CatalogProduct.is_shared.is_(True),
                func.lower(CatalogProduct.name) == title.lower(),
            )
        )

        conflict_reason = ""
        action = ""
        resolved_pk: int | None = None
        ingestion_status = ""

        if existing_by_pk is not None:
            action = "reuse"
            resolved_pk = existing_by_pk.id
            summary["reuse"] += 1
            ingestion_status = "DRY_RUN_REUSE" if dry_run else "REUSED_STAGED_METADATA_MEDIA_BLOCKED_RIGHTS"
        elif existing_by_name is not None:
            # Never silently match/overwrite an existing product by name alone
            action = "conflict"
            resolved_pk = existing_by_name.id
            conflict_reason = f"UNMAPPED_NAME_COLLISION_WITH_PK:{existing_by_name.id}"
            summary["conflict"] += 1
            ingestion_status = "CONFLICT_NAME_COLLISION"
        else:
            action = "new"
            summary["new"] += 1
            if dry_run:
                ingestion_status = "DRY_RUN_CREATE_METADATA_ONLY_MEDIA_BLOCKED_RIGHTS"
            else:
                safe_description = (
                    f"[QA_DRAFT:{ref_id}] {rec.get('description_fa', '').strip()} "
                    f"(title={title_status}; tech={tech_status}; rights={rights_status})"
                )[:1000]
                created_product = catalog_product_service.create_catalog_product(
                    db,
                    CatalogProductCreate(
                        name=title,
                        description=safe_description,
                        brand=rec.get("source_brand_as_listed"),
                        industry_id=industry_id,
                        is_packaged=False,
                        pack_size=None,
                    ),
                )
                resolved_pk = created_product.id
                mappings[ref_id] = {
                    "catalog_product_id": resolved_pk,
                    "industry_id": industry_id,
                    "source_zip_sha256": bundle.zip_sha256,
                    "image_sha256": rec["image_sha256"],
                    "title_review_status": title_status,
                    "rights_status": rights_status,
                    "technical_status": tech_status,
                    "staged_at": datetime.now(timezone.utc).isoformat(),
                }
                ingestion_status = "STAGED_METADATA_ONLY_MEDIA_BLOCKED_RIGHTS"

        if not dry_run and action in {"new", "reuse"} and resolved_pk is not None and family_id is not None:
            catalog_reference_service.link_product_family(
                db,
                family_id=family_id,
                product_id=resolved_pk,
                actor=actor,
            )

        results.append({
            "reference_id": ref_id,
            "sequence": seq,
            "source_title": title,
            "review_status": title_status,
            "proposed_action": action,
            "actual_catalog_product_pk": resolved_pk,
            "actual_family_pk_or_slug": f"{family_id}:{family_slug}" if family_id is not None else family_slug,
            "source_sha256": bundle.zip_sha256,
            "image_sha256": rec["image_sha256"],
            "rights_status": rights_status,
            "technical_status": tech_status,
            "publication_status": pub_status,
            "media_ingestion_status": "BLOCKED_RIGHTS" if not rights_cleared else "ELIGIBLE",
            "ingestion_status": ingestion_status,
            "conflict_reason": conflict_reason,
            "legacy_codes": rec.get("related_legacy_catalog_codes_DO_NOT_OVERWRITE", []),
        })

    if not dry_run:
        ledger["bundle_name"] = bundle.bundle_name
        ledger["bundle_version"] = bundle.version
        ledger["source_zip_sha256"] = bundle.zip_sha256
        ledger["industry_id"] = industry_id
        ledger["family_slug"] = family_slug
        ledger["family_id"] = family_id
        ledger["updated_at"] = datetime.now(timezone.utc).isoformat()
        _save_ledger(ledger_file, ledger)

    after = snapshot_counts(db)
    deltas = {k: after[k] - before[k] for k in before}

    operational_keys = (
        "inventory_items",
        "categories",
        "labels",
        "inventory_transactions",
        "invoices",
        "sync_changes",
        "sync_operations",
        "catalog_releases",
        "catalog_release_pointers",
        "reference_media_assets",
    )
    operational_deltas = {k: deltas[k] for k in operational_keys}
    if any(v != 0 for v in operational_deltas.values()):
        raise RuntimeError(f"UNEXPECTED_OPERATIONAL_OR_RELEASE_MUTATION:{operational_deltas}")
    if dry_run and any(v != 0 for v in deltas.values()):
        raise RuntimeError(f"DRY_RUN_MUTATED_DATABASE:{deltas}")

    return {
        "mode": "dry_run" if dry_run else "isolated_qa_stage",
        "environment": settings.ENVIRONMENT,
        "flags": {
            "CATALOG_ON_DEMAND_ADOPTION_ENABLED": settings.CATALOG_ON_DEMAND_ADOPTION_ENABLED,
            "CATALOG_CURSOR_READ_V2_ENABLED": settings.CATALOG_CURSOR_READ_V2_ENABLED,
            "CATALOG_REFERENCE_MEDIA_V1_ENABLED": settings.CATALOG_REFERENCE_MEDIA_V1_ENABLED,
            "CATALOG_OFFLINE_FAMILIES_V1_ENABLED": settings.CATALOG_OFFLINE_FAMILIES_V1_ENABLED,
        },
        "bundle": {
            "name": bundle.bundle_name,
            "version": bundle.version,
            "zip_sha256": bundle.zip_sha256,
            "zip_size_bytes": bundle.zip_size_bytes,
            "manifest_files_verified": bundle.manifest_files_verified,
            "logo_sha256": bundle.logo_sha256,
            "public_release_allowed": bundle.public_release_allowed,
        },
        "target": {
            "industry_id": industry_id,
            "family_slug": family_slug,
            "family_name_fa": family_name_fa,
            "family_action": family_action,
            "family_id": family_id,
        },
        "summary": summary,
        "before_counts": before,
        "after_counts": after,
        "deltas": deltas,
        "operational_deltas": operational_deltas,
        "records": results,
    }
