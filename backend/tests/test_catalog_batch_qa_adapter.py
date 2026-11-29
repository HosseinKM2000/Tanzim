"""
Comprehensive T0-T4 verification tests for Automotive Connector Catalog Batch 01
using the existing Tanzim catalog services in an isolated disposable QA database.
"""
from __future__ import annotations

import io
import uuid
from pathlib import Path

import pytest
from fastapi import HTTPException
from PIL import Image
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker

from app.config import settings
from app.database import Base
from app.models import (
    CatalogFamily,
    CatalogProduct,
    CatalogProductFamily,
    Category,
    Industry,
    InventoryItem,
    Store,
    SyncChange,
    User,
)
from app.security import hash_password
from app.services import catalog_product_service, catalog_reference_service
from app.services.catalog_batch_qa_adapter import (
    snapshot_counts,
    stage_qa_connector_batch,
    verify_batch_zip,
)
from app.services.store_service import create_owner_store


BATCH_01_ZIP = Path(
    r"C:\Users\EXO\.gemini\antigravity\brain\64a42daa-25b0-49bc-ac1d-3d1584626b23\.user_uploaded\media_1795954074961_38d476d0.zip"
)


@pytest.fixture
def db_session(tmp_path: Path):
    db_file = tmp_path / "isolated_qa_catalog.db"
    engine = create_engine(f"sqlite:///{db_file.as_posix()}", future=True)
    Base.metadata.create_all(bind=engine)
    TestingSessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    session = TestingSessionLocal()
    try:
        yield session
    finally:
        session.close()
        engine.dispose()


def _make_user(db: Session, *, username: str, phone: str, is_admin: bool, industry_id: int | None) -> User:
    user = User(
        first_name="QA",
        last_name=username,
        username=username,
        phone=phone,
        hashed_password=hash_password("QaPass1234"),
        plan="pro",
        is_active=True,
        is_admin=is_admin,
        role="ADMIN" if is_admin else "USER",
        industry_id=industry_id,
    )
    db.add(user)
    db.flush()
    create_owner_store(db, user)
    db.commit()
    db.refresh(user)
    return user


def _make_synthetic_png_bytes(color: tuple[int, int, int] = (32, 128, 200)) -> bytes:
    buf = io.BytesIO()
    img = Image.new("RGB", (600, 600), color=color)
    img.save(buf, format="PNG")
    return buf.getvalue()


@pytest.mark.skipif(not BATCH_01_ZIP.is_file(), reason="Batch 01 handoff ZIP not present on host")
def test_t0_batch_01_zip_integrity():
    bundle = verify_batch_zip(BATCH_01_ZIP)
    assert bundle.manifest_files_verified == 46
    assert len(bundle.records) == 20
    assert bundle.public_release_allowed is False
    assert bundle.logo_sha256 == "722809acacf594e7ce7a0a3ba1d8efc44aa354c1dd0c1ef0abd34d82ebd0f3f0"

    recheck_ids = [r["catalog_reference_id"] for r in bundle.records if r["source_title_status"] == "TITLE_NEEDS_RECHECK"]
    assert recheck_ids == ["TZ-CAT-CON-0005", "TZ-CAT-CON-0009"]
    assert all(r["rights_status"] == "SELLER_IMAGE_PUBLIC_REUSE_PERMISSION_NOT_ESTABLISHED" for r in bundle.records)
    assert all(r["technical_verification"] == "NOT_VERIFIED" for r in bundle.records)


@pytest.mark.skipif(not BATCH_01_ZIP.is_file(), reason="Batch 01 handoff ZIP not present on host")
def test_t1_auth_guard_gate1_no_fanout_and_idempotency(db_session: Session, monkeypatch, tmp_path: Path):
    auto_industry = Industry(name="قطعات، لوازم و تجهیزات خودرو", is_active=True)
    other_industry = Industry(name="موبایل و لوازم جانبی", is_active=True)
    db_session.add_all([auto_industry, other_industry])
    db_session.commit()

    admin = _make_user(db_session, username="qa_admin", phone="09120001001", is_admin=True, industry_id=auto_industry.id)
    customer = _make_user(db_session, username="qa_store_owner", phone="09120001002", is_admin=False, industry_id=auto_industry.id)

    # 1. Customer Store role must be denied
    with pytest.raises(HTTPException) as exc:
        stage_qa_connector_batch(db_session, zip_path=BATCH_01_ZIP, industry_id=auto_industry.id, actor=customer, dry_run=True)
    assert exc.value.status_code == 403

    # 2. Dry-run performs ZERO mutations even with Gate 1 OFF
    monkeypatch.setattr(settings, "CATALOG_ON_DEMAND_ADOPTION_ENABLED", False)
    monkeypatch.setattr(settings, "CATALOG_REFERENCE_MEDIA_V1_ENABLED", False)
    dry = stage_qa_connector_batch(db_session, zip_path=BATCH_01_ZIP, industry_id=auto_industry.id, actor=admin, dry_run=True)
    assert dry["summary"]["new"] == 20
    assert dry["summary"]["blocked_title"] == 2
    assert dry["summary"]["rights_pending"] == 20
    assert dry["summary"]["publishable"] == 0
    assert all(v == 0 for v in dry["deltas"].values())

    # 3. Non-dry-run MUST refuse when Gate 1 (CATALOG_ON_DEMAND_ADOPTION_ENABLED) is OFF
    with pytest.raises(HTTPException) as exc2:
        stage_qa_connector_batch(db_session, zip_path=BATCH_01_ZIP, industry_id=auto_industry.id, actor=admin, dry_run=False)
    assert exc2.value.status_code == 409
    assert exc2.value.detail == "CATALOG_ON_DEMAND_ADOPTION_MUST_BE_ENABLED_BEFORE_QA_STAGING"

    # 4. Enable Gate 1 + Gate 3 in isolated QA runtime and run import ONCE
    monkeypatch.setattr(settings, "CATALOG_ON_DEMAND_ADOPTION_ENABLED", True)
    monkeypatch.setattr(settings, "CATALOG_REFERENCE_MEDIA_V1_ENABLED", True)
    ledger_path = tmp_path / "batch_01_ledger.json"

    run1 = stage_qa_connector_batch(
        db_session,
        zip_path=BATCH_01_ZIP,
        industry_id=auto_industry.id,
        actor=admin,
        ledger_path=ledger_path,
        dry_run=False,
    )
    assert run1["summary"]["new"] == 20
    assert run1["summary"]["reuse"] == 0
    assert run1["summary"]["conflict"] == 0
    assert run1["summary"]["media_blocked_rights"] == 20
    assert run1["deltas"]["catalog_products"] == 20
    assert run1["deltas"]["catalog_families"] == 1
    assert run1["deltas"]["catalog_product_families"] == 20
    # ZERO operational fan-out to existing customer Store
    assert all(v == 0 for v in run1["operational_deltas"].values())
    assert db_session.query(InventoryItem).count() == 0
    assert db_session.query(SyncChange).count() == 0

    # 5. Re-run import TWICE -> 100% idempotent
    run2 = stage_qa_connector_batch(
        db_session,
        zip_path=BATCH_01_ZIP,
        industry_id=auto_industry.id,
        actor=admin,
        ledger_path=ledger_path,
        dry_run=False,
    )
    assert run2["summary"]["new"] == 0
    assert run2["summary"]["reuse"] == 20
    assert run2["summary"]["conflict"] == 0
    assert all(v == 0 for v in run2["deltas"].values())

    # 6. Conflict detection: without ledger, existing same-name product is flagged as conflict, NOT overwritten
    run3_no_ledger = stage_qa_connector_batch(
        db_session,
        zip_path=BATCH_01_ZIP,
        industry_id=auto_industry.id,
        actor=admin,
        ledger_path=tmp_path / "empty_ledger.json",
        dry_run=True,
    )
    assert run3_no_ledger["summary"]["conflict"] == 20
    assert run3_no_ledger["summary"]["new"] == 0


@pytest.mark.skipif(not BATCH_01_ZIP.is_file(), reason="Batch 01 handoff ZIP not present on host")
def test_t2_t3_t4_cursor_search_rights_block_and_synthetic_fixture_pipeline(
    db_session: Session, monkeypatch, tmp_path: Path
):
    monkeypatch.setattr(settings, "CATALOG_ON_DEMAND_ADOPTION_ENABLED", True)
    monkeypatch.setattr(settings, "CATALOG_CURSOR_READ_V2_ENABLED", True)
    monkeypatch.setattr(settings, "CATALOG_REFERENCE_MEDIA_V1_ENABLED", True)
    monkeypatch.setattr(settings, "REFERENCE_ASSET_STORAGE_DIR", tmp_path / "ref_assets")
    (tmp_path / "ref_assets").mkdir(parents=True, exist_ok=True)

    auto_industry = Industry(name="قطعات، لوازم و تجهیزات خودرو", is_active=True)
    other_industry = Industry(name="پوشاک", is_active=True)
    db_session.add_all([auto_industry, other_industry])
    db_session.commit()

    admin = _make_user(db_session, username="qa_admin2", phone="09120002001", is_admin=True, industry_id=auto_industry.id)
    store_user = _make_user(db_session, username="qa_auto_store", phone="09120002002", is_admin=False, industry_id=auto_industry.id)

    ledger_path = tmp_path / "ledger.json"
    stage_qa_connector_batch(
        db_session,
        zip_path=BATCH_01_ZIP,
        industry_id=auto_industry.id,
        actor=admin,
        ledger_path=ledger_path,
        dry_run=False,
    )

    # T2: Cursor pagination & Persian search normalization
    page1, cursor1, has_more1 = catalog_product_service.list_catalog_products_page(
        db_session, industry_id=auto_industry.id, limit=10
    )
    assert len(page1) == 10
    assert has_more1 is True and cursor1 is not None
    page2, cursor2, has_more2 = catalog_product_service.list_catalog_products_page(
        db_session, industry_id=auto_industry.id, cursor=cursor1, limit=10
    )
    assert len(page2) == 10
    assert has_more2 is False
    assert len({p.id for p in page1} | {p.id for p in page2}) == 20

    # Persian/Arabic Yeh/Kaf search works
    search_items, _, _ = catalog_product_service.list_catalog_products_page(
        db_session, industry_id=auto_industry.id, search="سوكت", limit=24
    )
    assert len(search_items) >= 1

    # Other industry sees 0 automotive families
    assert catalog_reference_service.list_families(db_session, other_industry.id) == []
    assert len(catalog_reference_service.list_families(db_session, auto_industry.id)) == 1

    # T3a: Source images with rights_confirmed=False are strictly rejected (422)
    first_product = page1[0]
    with pytest.raises(HTTPException) as rights_exc:
        catalog_reference_service.ingest_reference_image(
            db_session,
            product_id=first_product.id,
            content=_make_synthetic_png_bytes(),
            declared_mime="image/png",
            source_reference="TZ-CAT-CON-0001",
            rights_confirmed=False,
            actor=admin,
        )
    assert rights_exc.value.status_code == 422
    assert rights_exc.value.detail == "REFERENCE_SOURCE_APPROVAL_REQUIRED"

    # T3b: Independent approved synthetic QA fixture verifies media ingest + publish pipeline
    fixture_industry = Industry(name="QA Synthetic Fixture Industry", is_active=True)
    db_session.add(fixture_industry)
    db_session.commit()
    fixture_family = catalog_reference_service.create_family(
        db_session,
        catalog_reference_service.CatalogFamilyCreate(
            industry_id=fixture_industry.id,
            slug="qa-synthetic-fixture",
            name="فیکسچر آزمایشی مجاز",
            sort_order=1,
        ),
        actor=admin,
    )
    fixture_product = catalog_product_service.create_catalog_product(
        db_session,
        catalog_product_service.CatalogProductCreate(
            name="قطعه آزمایشی مجاز QA",
            description="Synthetic QA fixture only",
            industry_id=fixture_industry.id,
        ),
    )
    catalog_reference_service.link_product_family(
        db_session, family_id=fixture_family.id, product_id=fixture_product.id, actor=admin
    )
    ingested = catalog_reference_service.ingest_reference_image(
        db_session,
        product_id=fixture_product.id,
        content=_make_synthetic_png_bytes(),
        declared_mime="image/png",
        source_reference="qa-synthetic-owned-fixture-001",
        rights_confirmed=True,
        actor=admin,
    )
    assert len(ingested["assets"]) == 2
    variants = {a["variant_type"]: a for a in ingested["assets"]}
    assert variants["preview"]["width"] <= 320
    assert variants["detail"]["width"] <= 1024
    assert variants["preview"]["mime_type"] == "image/webp"

    # Publish ONLY the isolated synthetic fixture industry (automotive industry remains unpublished!)
    release = catalog_reference_service.publish_catalog(
        db_session,
        request_id=str(uuid.uuid4()),
        industry_id=fixture_industry.id,
        actor=admin,
    )
    assert release.status == "published"
    assert catalog_reference_service.current_release(db_session, auto_industry.id) is None

    # T4: Disposable QA Store has 0 operational items after all catalog staging & fixture publish
    store = db_session.scalar(select(Store).where(Store.owner_user_id == store_user.id))
    assert store is not None
    assert db_session.query(InventoryItem).filter(InventoryItem.store_id == store.id).count() == 0
