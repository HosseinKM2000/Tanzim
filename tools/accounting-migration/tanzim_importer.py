"""Atomic Tanzim store importer for standardized Sepidar / Holoo payloads.

Designed strictly as an external operator script (never exposed inside the app UI or API).
Enforces Tanzim store-ownership invariants, defaults to dry-run, validates Pydantic wire
schemas before commit, and writes SyncChange rows for immediate offline-sync availability.
"""
from __future__ import annotations

import json
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from normalizers import normalize_persian

TEHRAN_TZ = timezone(timedelta(hours=3, minutes=30))


def _ensure_backend_importable(backend_dir: str | Path | None = None) -> Path:
    resolved = Path(backend_dir) if backend_dir else Path(__file__).resolve().parents[2] / "backend"
    if not (resolved / "app" / "models.py").exists():
        raise FileNotFoundError(f"پوشه بک‌اند تنظیم یافت نشد: {resolved}")
    path_str = str(resolved)
    if path_str not in sys.path:
        sys.path.insert(0, path_str)
    return resolved


def import_payload_into_store(
    payload: dict[str, Any],
    *,
    store_id: int,
    apply: bool = False,
    allow_non_empty: bool = False,
    create_missing_categories: bool = False,
    backend_dir: str | Path | None = None,
) -> dict[str, Any]:
    """Import a canonical Sepidar/Holoo payload into an existing Tanzim store.

    When `apply=False` (default), runs full validation and rolls back at the end (dry-run).
    """
    _ensure_backend_importable(backend_dir)

    from sqlalchemy import func, select
    from sqlalchemy.orm import joinedload, selectinload

    from app.database import SessionLocal
    from app.models import (
        CatalogProduct,
        Category,
        Counterparty,
        InventoryItem,
        Invoice,
        InvoiceLine,
        ProductBarcode,
        ProductSku,
        Store,
        StoreIdentificationSettings,
        StoreMembership,
        SyncChange,
        User,
    )
    from app.schemas import InventoryOut, ProductSkuOut, SyncChangeOut
    from app.services.inventory_projection import inventory_record
    from app.services.product_identification_service import normalize_sku

    source_system = str(payload.get("source_system") or "accounting").strip().lower()
    items_in = list(payload.get("items") or [])
    counterparties_in = list(payload.get("counterparties") or [])
    invoices_in = list(payload.get("invoices") or [])

    if not items_in:
        raise ValueError("فهرست کالاها در فایل خروجی خالی است.")

    with SessionLocal() as db:
        store = db.get(Store, store_id)
        if store is None:
            raise ValueError(f"فروشگاه با شناسه store_id={store_id} در دیتابیس یافت نشد.")

        owner = db.get(User, store.owner_user_id)
        if owner is None:
            raise ValueError(f"مالک فروشگاه (user_id={store.owner_user_id}) یافت نشد.")

        membership = db.scalar(
            select(StoreMembership).where(
                StoreMembership.store_id == store_id,
                StoreMembership.user_id == owner.id,
                StoreMembership.is_owner.is_(True),
                StoreMembership.status == "active",
            )
        )
        if membership is None:
            raise ValueError(f"عضویت فعال مالک برای فروشگاه {store_id} یافت نشد.")

        existing_items = int(
            db.scalar(
                select(func.count(InventoryItem.id)).where(
                    InventoryItem.store_id == store_id,
                    InventoryItem.deleted_at.is_(None),
                )
            )
            or 0
        )
        if existing_items > 0 and not allow_non_empty:
            raise RuntimeError(
                f"فروشگاه #{store_id} («{store.name}») هم‌اکنون دارای {existing_items} کالای فعال است. "
                "برای جلوگیری از ورود تکراری عملیات متوقف شد. در صورت اطمینان از کلید `--allow-non-empty` استفاده کنید."
            )

        industry_id = store.industry_id
        if industry_id is None:
            raise ValueError(
                f"برای فروشگاه #{store_id} («{store.name}») هنوز حوزه کاری (`industry_id`) انتخاب نشده است. "
                "ابتدا حوزه کاری فروشگاه را مشخص کنید."
            )

        # Build store category lookup maps (by code and by normalized Persian name)
        cats = list(
            db.scalars(
                select(Category).where(
                    Category.store_id == store_id,
                    Category.is_active.is_(True),
                )
            )
        )
        cat_by_code = {c.code: c.id for c in cats if c.code}
        cat_by_name = {normalize_persian(c.name): c.id for c in cats if c.name}
        fallback_cat_id = cat_by_code.get("99") or (cats[0].id if cats else None)

        # 1. Configure StoreIdentificationSettings in hybrid mode
        id_settings = db.get(StoreIdentificationSettings, store_id)
        next_seq = max(len(items_in) + 1, 1)
        if id_settings is None:
            id_settings = StoreIdentificationSettings(
                store_id=store_id,
                sku_mode="hybrid",
                barcode_mode="legacy",
                sku_separator="-",
                sequence_width=6,
                next_sku_sequence=next_seq,
                allow_manual_override=True,
                default_internal_symbology="datamatrix",
                version=1,
                updated_by_membership_id=membership.id,
            )
            db.add(id_settings)
        else:
            id_settings.sku_mode = "hybrid"
            id_settings.allow_manual_override = True
            id_settings.next_sku_sequence = max(id_settings.next_sku_sequence or 1, next_seq)
            id_settings.version = (id_settings.version or 0) + 1
            id_settings.updated_by_membership_id = membership.id

        store.has_historical_inventory_usage = True

        # 2. Import Counterparties (deduped by normalized name within store)
        existing_cps = {
            normalize_persian(c.name): c
            for c in db.scalars(select(Counterparty).where(Counterparty.store_id == store_id))
        }
        cp_map: dict[str, Counterparty] = {}
        created_counterparties = 0
        for cp_in in counterparties_in:
            cname = normalize_persian(cp_in.get("name"))[:160]
            if not cname:
                continue
            existing_cp = existing_cps.get(cname)
            if existing_cp is not None:
                cp_map[str(cp_in.get("external_party_id") or cname)] = existing_cp
                continue
            kind = cp_in.get("kind") if cp_in.get("kind") in {"person", "organization"} else "person"
            cp = Counterparty(
                store_id=store_id,
                created_by_user_id=owner.id,
                kind=kind,
                name=cname,
                phone=cp_in.get("phone"),
                address=cp_in.get("address"),
            )
            db.add(cp)
            db.flush()
            existing_cps[cname] = cp
            cp_map[str(cp_in.get("external_party_id") or cname)] = cp
            created_counterparties += 1

        # 3. Track existing SKUs & barcodes on this store to prevent constraint violations
        existing_skus = set(
            db.scalars(select(ProductSku.canonical_value).where(ProductSku.store_id == store_id))
        )
        existing_barcodes = set(
            db.scalars(select(ProductBarcode.value).where(ProductBarcode.store_id == store_id))
        )

        # 4. Import Items + Private CatalogProducts + ProductSkus + ProductBarcodes
        created_categories = 0
        created_barcodes = 0
        skipped_duplicate_skus = 0
        item_map: dict[str, InventoryItem] = {}
        created_item_ids: list[int] = []

        for idx, row in enumerate(items_in, start=1):
            title = normalize_persian(row.get("title"))[:200]
            if not title:
                continue

            # Resolve category
            cat_id: int | None = None
            cat_code = row.get("category_code")
            cat_name = normalize_persian(row.get("category_name"))[:120]
            if cat_code and cat_code in cat_by_code:
                cat_id = cat_by_code[cat_code]
            elif cat_name and cat_name in cat_by_name:
                cat_id = cat_by_name[cat_name]
            elif cat_name and create_missing_categories:
                new_cat = Category(
                    store_id=store_id,
                    user_id=owner.id,
                    name=cat_name,
                    origin="custom",
                    approval_status="approved",
                    is_active=True,
                )
                db.add(new_cat)
                db.flush()
                cat_by_name[cat_name] = new_cat.id
                cat_id = new_cat.id
                created_categories += 1
            else:
                cat_id = fallback_cat_id

            cp_prod = CatalogProduct(
                industry_id=industry_id,
                name=title,
                description=None,
                brand=None,
                is_packaged=False,
                pack_size=None,
                is_shared=False,
                is_active=True,
            )
            db.add(cp_prod)
            db.flush()

            qty = max(0, int(row.get("quantity") or 0))
            sale_price = int(row["sale_price"]) if row.get("sale_price") is not None else None
            purchase_price = int(row["purchase_price"]) if row.get("purchase_price") is not None else None
            code_raw = str(row.get("code") or idx).strip()

            inv_item = InventoryItem(
                store_id=store_id,
                user_id=owner.id,
                catalog_product_id=cp_prod.id,
                category_id=cat_id,
                quantity=qty,
                price=sale_price or 0,
                sale_price=sale_price,
                purchase_price=purchase_price,
                is_catalog_backed=False,
                version=1,
                custom_label=title,
                note=row.get("note") or f"کد {source_system}: {code_raw}",
                low_stock_threshold=0,
                low_stock_alert=False,
                is_hidden=False,
            )
            db.add(inv_item)
            db.flush()

            # Register primary SKU
            raw_sku, canonical_sku = normalize_sku(code_raw)
            if canonical_sku in existing_skus:
                raw_sku, canonical_sku = normalize_sku(f"{code_raw}-{inv_item.id}")
                skipped_duplicate_skus += 1
            existing_skus.add(canonical_sku)

            db.add(
                ProductSku(
                    store_id=store_id,
                    product_id=inv_item.id,
                    raw_value=raw_sku,
                    canonical_value=canonical_sku,
                    source="imported",
                    status="active",
                    is_primary=True,
                    external_system=source_system,
                    external_reference=str(row.get("external_id") or idx)[:160],
                    version=1,
                    created_by_membership_id=membership.id,
                )
            )

            # Optional manufacturer barcode
            bc_val = (row.get("barcode") or "").strip()
            if bc_val and 4 <= len(bc_val) <= 64 and bc_val not in existing_barcodes:
                symbology = "ean13" if bc_val.isdigit() and len(bc_val) == 13 else "code128"
                db.add(
                    ProductBarcode(
                        store_id=store_id,
                        product_id=inv_item.id,
                        value=bc_val,
                        source="manufacturer",
                        symbology=symbology,
                        meaning="unit",
                        scan_quantity=1,
                        is_active=True,
                        is_default=True,
                        version=1,
                        lifecycle_status="active",
                    )
                )
                existing_barcodes.add(bc_val)
                created_barcodes += 1

            ext_id = str(row.get("external_id") or idx)
            item_map[ext_id] = inv_item
            created_item_ids.append(inv_item.id)

        db.flush()

        # 5. Reload items and emit schema-validated SyncChange rows
        reloaded = list(
            db.scalars(
                select(InventoryItem)
                .options(
                    joinedload(InventoryItem.catalog_product),
                    joinedload(InventoryItem.media_asset),
                    selectinload(InventoryItem.labels),
                    selectinload(InventoryItem.barcodes),
                    selectinload(InventoryItem.skus),
                )
                .where(InventoryItem.id.in_(created_item_ids))
                .order_by(InventoryItem.id)
            ).unique()
        )
        created_sync_changes: list[SyncChange] = []
        for inv_item in reloaded:
            rec = inventory_record(inv_item)
            sc = SyncChange(
                store_id=store_id,
                actor_user_id=owner.id,
                user_id=owner.id,
                entity="product",
                entity_id=inv_item.id,
                operation="UPSERT",
                payload=json.dumps(rec, ensure_ascii=False, default=str),
            )
            db.add(sc)
            created_sync_changes.append(sc)
        db.flush()

        # 6. Import Invoices + InvoiceLines (`inventory_effect='not_applied'` to avoid double-counting stock)
        existing_ops = set(
            db.scalars(select(Invoice.post_operation_id).where(Invoice.store_id == store_id))
        )
        max_inv_id = int(db.scalar(select(func.coalesce(func.max(Invoice.id), 0))) or 0)
        next_inv_id = max(max_inv_id + 1, store_id * 1_000_000)

        created_invoices = 0
        created_invoice_lines = 0
        for inv_in in invoices_in:
            post_op = str(inv_in.get("post_operation_id") or "").strip()
            if not post_op or post_op in existing_ops:
                continue
            lines_in = list(inv_in.get("lines") or [])
            mapped_lines = [
                (ln, item_map.get(str(ln["external_item_id"])))
                for ln in lines_in
                if item_map.get(str(ln["external_item_id"])) is not None
            ]
            if not mapped_lines:
                continue

            inv_id = next_inv_id
            next_inv_id += 1
            cp = cp_map.get(str(inv_in.get("external_party_id") or ""))
            raw_dt = inv_in.get("posted_at") or (f"{inv_in['date']}T12:00:00" if inv_in.get("date") else None)
            if raw_dt:
                parsed_dt = datetime.fromisoformat(str(raw_dt))
                posted_dt = (parsed_dt if parsed_dt.tzinfo else parsed_dt.replace(tzinfo=TEHRAN_TZ)).astimezone(timezone.utc)
            else:
                posted_dt = datetime.now(timezone.utc)
            inv_date = date.fromisoformat(inv_in["date"]) if inv_in.get("date") else posted_dt.date()
            status_val = inv_in.get("status") if inv_in.get("status") in {"posted", "cancelled"} else "posted"
            is_cancelled = status_val == "cancelled"

            invoice = Invoice(
                id=inv_id,
                store_id=store_id,
                actor_user_id=owner.id,
                actor_membership_id=membership.id,
                invoice_type=inv_in["invoice_type"],
                title=str(inv_in.get("title") or f"فاکتور {source_system}")[:200],
                counterparty_id=cp.id if cp else None,
                counterparty=cp.name if cp else None,
                status=status_val,
                inventory_effect="not_applied",
                total_amount=max(0, int(inv_in.get("total_amount") or 0)),
                invoice_date=inv_date,
                invoice_number=inv_in.get("invoice_number"),
                document_code=inv_in.get("document_code"),
                post_operation_id=post_op,
                cancel_operation_id=inv_in.get("cancel_operation_id") if is_cancelled else None,
                posted_at=posted_dt,
                cancelled_at=posted_dt if is_cancelled else None,
                cancelled_by_user_id=owner.id if is_cancelled else None,
                cancelled_by_membership_id=membership.id if is_cancelled else None,
            )
            db.add(invoice)
            db.flush()
            existing_ops.add(post_op)

            for ln, mapped_item in mapped_lines:
                assert mapped_item is not None
                qty = max(1, int(ln["quantity"]))
                after_qty = int(mapped_item.quantity or 0)
                before_qty = max(0, after_qty - qty) if inv_in["invoice_type"] == "purchase" and not is_cancelled else after_qty
                db.add(
                    InvoiceLine(
                        invoice_id=invoice.id,
                        store_id=store_id,
                        product_id=mapped_item.id,
                        position=int(ln["position"]),
                        product_name=(mapped_item.custom_label or mapped_item.catalog_product.name)[:200],
                        quantity=qty,
                        unit="unit",
                        pack_size=None,
                        base_quantity=qty,
                        unit_price=max(0, int(ln["unit_price"])),
                        line_total=max(0, int(ln["line_total"])),
                        before_quantity=before_qty,
                        after_quantity=after_qty,
                        returned_base_quantity=0,
                    )
                )
                created_invoice_lines += 1
            created_invoices += 1

        # 7. Pre-commit Pydantic wire-contract validation!
        for sample_item in (reloaded[:5] + reloaded[-5:]):
            out = InventoryOut.model_validate(sample_item)
            assert out.primary_sku is not None
            if sample_item.skus:
                ProductSkuOut.model_validate(sample_item.skus[0])
        for sample_sc in (created_sync_changes[:5] + created_sync_changes[-5:]):
            SyncChangeOut(
                cursor=sample_sc.id,
                entity=sample_sc.entity,
                entity_id=sample_sc.entity_id,
                operation=sample_sc.operation,
                record=json.loads(sample_sc.payload) if sample_sc.payload else None,
                created_at=sample_sc.created_at,
            )

        summary = {
            "mode": "APPLY" if apply else "DRY_RUN",
            "store_id": store_id,
            "store_name": store.name,
            "owner_user_id": owner.id,
            "source_system": source_system,
            "items_imported": len(reloaded),
            "skus_imported": len(reloaded),
            "barcodes_imported": created_barcodes,
            "categories_created": created_categories,
            "counterparties_imported": created_counterparties,
            "invoices_imported": created_invoices,
            "invoice_lines_imported": created_invoice_lines,
            "sync_changes_created": len(created_sync_changes),
            "duplicate_skus_disambiguated": skipped_duplicate_skus,
            "total_units": sum(int(i.quantity or 0) for i in reloaded),
            "total_buy_val_toman": sum(int(i.quantity or 0) * int(i.purchase_price or 0) for i in reloaded),
            "total_sell_val_toman": sum(int(i.quantity or 0) * int(i.sale_price or 0) for i in reloaded),
            "committed": False,
        }

        if apply:
            db.commit()
            summary["committed"] = True
        else:
            db.rollback()
            summary["committed"] = False

        return summary
