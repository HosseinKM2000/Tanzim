import json
from pathlib import Path

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from ..config import settings
from ..models import CatalogFamily, CatalogProduct, CatalogProductFamily, Industry, InventoryItem, Store, SyncChange, User
from ..repositories import catalog_products as repository
from ..schemas import CatalogFamilyCreate, CatalogProductCreate, CatalogProductUpdate
from .inventory_projection import inventory_record
from .audit_service import record_admin_action
from .subscription_service import entitlement_for_store


def _record_inventory_change(db: Session, item: InventoryItem) -> None:
    db.add(
        SyncChange(
            store_id=item.store_id,
            user_id=item.user_id,
            entity="product",
            entity_id=item.id,
            operation="UPSERT",
            payload=json.dumps(inventory_record(item)),
        )
    )


def _reconcile_catalog_assignments(db: Session, product: CatalogProduct) -> None:
    # Serialize assignment reconciliation for this definition. The store-level
    # unique constraint remains the final concurrency guard.
    db.execute(
        select(CatalogProduct.id)
        .where(CatalogProduct.id == product.id)
        .with_for_update()
    )
    items = list(
        db.scalars(
            select(InventoryItem)
            .options(
                joinedload(InventoryItem.catalog_product).joinedload(
                    CatalogProduct.industry
                ),
            )
            .where(InventoryItem.catalog_product_id == product.id)
        )
    )
    by_store = {item.store_id: item for item in items}
    changed: list[InventoryItem] = []

    for item in items:
        store = db.get(Store, item.store_id)
        if (store is None or store.industry_id != product.industry_id) and not item.is_hidden:
            item.is_hidden = True
            item.version = (item.version or 1) + 1
        item.is_catalog_backed = True
        changed.append(item)

    if settings.CATALOG_ON_DEMAND_ADOPTION_ENABLED:
        db.flush()
        for item in changed:
            _record_inventory_change(db, item)
        db.flush()
        return

    stores = list(
        db.scalars(
            select(Store)
            .where(Store.industry_id == product.industry_id)
            .order_by(Store.id)
            .with_for_update()
        )
    )
    for store in stores:
        if store.id in by_store:
            continue
        limits = entitlement_for_store(db, store)["limits"]
        inventory_count = db.scalar(select(func.count(InventoryItem.id)).where(InventoryItem.store_id == store.id)) or 0
        catalog_count = db.scalar(select(func.count(InventoryItem.id)).where(
            InventoryItem.store_id == store.id,
            InventoryItem.is_catalog_backed.is_(True),
        )) or 0
        if limits["inventory_items"] is not None and inventory_count >= limits["inventory_items"]:
            continue
        if limits["catalog_items"] is not None and catalog_count >= limits["catalog_items"]:
            continue
        item = InventoryItem(
            store_id=store.id,
            user_id=store.owner_user_id,
            catalog_product_id=product.id,
            catalog_product=product,
            is_catalog_backed=True,
        )
        db.add(item)
        changed.append(item)

    db.flush()
    for item in changed:
        _record_inventory_change(db, item)
    db.flush()


def list_catalog_products(
    db: Session,
    search: str | None = None,
    industry_id: int | None = None,
):
    return repository.get_catalog_products(db, search, industry_id, is_active=True)


def list_catalog_products_page(db: Session, **kwargs):
    return repository.get_catalog_products_page(db, **kwargs)


def list_catalog_families_for_browse(db: Session, industry_id: int) -> list[dict]:
    rows = db.execute(
        select(CatalogFamily, func.count(CatalogProduct.id))
        .outerjoin(
            CatalogProductFamily,
            CatalogProductFamily.catalog_family_id == CatalogFamily.id,
        )
        .outerjoin(
            CatalogProduct,
            (CatalogProduct.id == CatalogProductFamily.catalog_product_id)
            & CatalogProduct.is_shared.is_(True)
            & CatalogProduct.is_active.is_(True),
        )
        .where(
            CatalogFamily.industry_id == industry_id,
            CatalogFamily.is_active.is_(True),
        )
        .group_by(CatalogFamily.id)
        .order_by(CatalogFamily.sort_order, CatalogFamily.id)
    ).all()
    return [
        {
            "id": family.id,
            "industry_id": family.industry_id,
            "slug": family.slug,
            "name": family.name,
            "is_active": family.is_active,
            "sort_order": family.sort_order,
            "created_at": family.created_at,
            "updated_at": family.updated_at,
            "product_count": int(product_count),
        }
        for family, product_count in rows
    ]


def require_catalog_family(db: Session, family_id: int, industry_id: int) -> CatalogFamily:
    family = db.get(CatalogFamily, family_id)
    if family is None or not family.is_active or family.industry_id != industry_id:
        raise HTTPException(status_code=404, detail="CATALOG_FAMILY_NOT_FOUND")
    return family


def create_catalog_family(db: Session, payload: CatalogFamilyCreate, actor: User) -> CatalogFamily:
    if db.get(Industry, payload.industry_id) is None:
        raise HTTPException(status_code=404, detail="INDUSTRY_NOT_FOUND")
    family = CatalogFamily(**payload.model_dump(), is_active=True)
    db.add(family)
    try:
        db.flush()
        record_admin_action(db, actor, "catalog.family_created", metadata={
            "family_id": family.id, "industry_id": family.industry_id, "slug": family.slug,
        })
        db.commit()
        db.refresh(family)
        return family
    except IntegrityError as error:
        db.rollback()
        raise HTTPException(status_code=409, detail="CATALOG_FAMILY_EXISTS") from error


def assign_catalog_product_family(db: Session, family_id: int, product_id: int, actor: User) -> CatalogFamily:
    family = db.get(CatalogFamily, family_id)
    product = db.get(CatalogProduct, product_id)
    if family is None or product is None or not product.is_shared:
        raise HTTPException(status_code=404, detail="CATALOG_REFERENCE_NOT_FOUND")
    if family.industry_id != product.industry_id:
        raise HTTPException(status_code=409, detail="CATALOG_FAMILY_INDUSTRY_MISMATCH")
    if db.get(CatalogProductFamily, (product.id, family.id)) is None:
        db.add(CatalogProductFamily(catalog_product_id=product.id, catalog_family_id=family.id))
        record_admin_action(db, actor, "catalog.family_product_linked", metadata={
            "family_id": family.id, "catalog_product_id": product.id,
        })
        db.commit()
    return family


def list_archived_catalog_products(
    db: Session,
    search: str | None = None,
    industry_id: int | None = None,
):
    return repository.get_catalog_products(db, search, industry_id, is_active=False)


def get_catalog_product_or_404(db: Session, catalog_id: int) -> CatalogProduct:
    product = repository.get_catalog_product(db, catalog_id)
    if product is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="CATALOG_PRODUCT_NOT_FOUND",
        )
    return product


def get_catalog_product_any_state_or_404(
    db: Session,
    catalog_id: int,
) -> CatalogProduct:
    product = repository.get_catalog_product_any_state(db, catalog_id)
    if product is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="CATALOG_PRODUCT_NOT_FOUND",
        )
    return product


def _ensure_industry_exists(db: Session, industry_id: int) -> None:
    if db.get(Industry, industry_id) is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="CATALOG_INDUSTRY_NOT_FOUND",
        )


def _ensure_catalog_name_available(
    db: Session,
    industry_id: int,
    name: str,
    exclude_id: int | None = None,
) -> None:
    statement = select(CatalogProduct.id).where(
        CatalogProduct.industry_id == industry_id,
        CatalogProduct.is_shared.is_(True),
        func.lower(CatalogProduct.name) == name.lower(),
    )
    if exclude_id is not None:
        statement = statement.where(CatalogProduct.id != exclude_id)
    if db.scalar(statement.limit(1)) is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="CATALOG_PRODUCT_EXISTS",
        )


def _assign_family(db: Session, product: CatalogProduct, family_id: int | None) -> None:
    if family_id is None:
        return
    family = db.get(CatalogFamily, family_id)
    if family is None or not family.is_active:
        raise HTTPException(status_code=404, detail="CATALOG_FAMILY_NOT_FOUND")
    if family.industry_id != product.industry_id:
        raise HTTPException(status_code=409, detail="CATALOG_FAMILY_INDUSTRY_MISMATCH")
    if db.get(CatalogProductFamily, (product.id, family.id)) is None:
        db.add(CatalogProductFamily(catalog_product_id=product.id, catalog_family_id=family.id))


def create_catalog_product(db: Session, payload: CatalogProductCreate):
    _ensure_industry_exists(db, payload.industry_id)
    _ensure_catalog_name_available(db, payload.industry_id, payload.name)
    try:
        product = repository.create_catalog_product(db, payload)
        product = repository.get_catalog_product(db, product.id)
        _assign_family(db, product, payload.family_id)
        _reconcile_catalog_assignments(db, product)
        db.commit()
        return repository.get_catalog_product_any_state(db, product.id)
    except IntegrityError as error:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="CATALOG_PRODUCT_CREATE_CONFLICT",
        ) from error


def update_catalog_product(
    db: Session,
    catalog_id: int,
    payload: CatalogProductUpdate,
):
    product = get_catalog_product_any_state_or_404(db, catalog_id)
    if "name" in payload.model_fields_set and payload.name is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="CATALOG_NAME_REQUIRED",
        )
    if "industry_id" in payload.model_fields_set and payload.industry_id is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="CATALOG_INDUSTRY_REQUIRED",
        )
    if payload.industry_id is not None:
        _ensure_industry_exists(db, payload.industry_id)

    effective_packaged = (
        payload.is_packaged
        if "is_packaged" in payload.model_fields_set
        else product.is_packaged
    )
    effective_pack_size = (
        payload.pack_size
        if "pack_size" in payload.model_fields_set
        else product.pack_size
    )
    if effective_packaged and effective_pack_size is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="PACK_SIZE_REQUIRED",
        )
    if not effective_packaged:
        product.pack_size = None
        if "pack_size" in payload.model_fields_set:
            payload.pack_size = None

    _ensure_catalog_name_available(
        db,
        payload.industry_id or product.industry_id,
        payload.name or product.name,
        exclude_id=product.id,
    )

    try:
        product = repository.update_catalog_product(db, product, payload)
        _assign_family(db, product, payload.family_id)
        if product.is_active:
            _reconcile_catalog_assignments(db, product)
        db.commit()
        return repository.get_catalog_product_any_state(db, product.id)
    except IntegrityError as error:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="CATALOG_PRODUCT_UPDATE_CONFLICT",
        ) from error


def archive_catalog_product(
    db: Session,
    catalog_id: int,
    actor: User,
) -> CatalogProduct:
    product = get_catalog_product_any_state_or_404(db, catalog_id)
    if not product.is_active:
        return product

    try:
        affected_items = list(
            db.scalars(
                select(InventoryItem)
                .options(
                    joinedload(InventoryItem.catalog_product).joinedload(
                        CatalogProduct.industry
                    )
                )
                .where(InventoryItem.catalog_product_id == product.id)
            )
        )
        repository.archive_catalog_product(db, product)
        # The inventory row remains intact, but every user's local snapshot
        # must learn that its shared catalog source is no longer eligible.
        for item in affected_items:
            _record_inventory_change(db, item)
        record_admin_action(
            db,
            actor,
            "catalog.archived",
            metadata={"catalog_product_id": product.id, "name": product.name},
        )
        db.commit()
        return repository.get_catalog_product_any_state(db, catalog_id)
    except Exception:
        db.rollback()
        raise


def restore_catalog_product(
    db: Session,
    catalog_id: int,
    actor: User,
) -> CatalogProduct:
    product = get_catalog_product_any_state_or_404(db, catalog_id)
    if product.is_active:
        return product

    try:
        repository.restore_catalog_product(db, product)
        # Provision users who joined the industry while this product was
        # archived. Existing assignments are keyed by catalog_product_id and
        # therefore cannot be duplicated.
        _reconcile_catalog_assignments(db, product)
        record_admin_action(
            db,
            actor,
            "catalog.restored",
            metadata={"catalog_product_id": product.id, "name": product.name},
        )
        db.commit()
        return repository.get_catalog_product_any_state(db, catalog_id)
    except Exception:
        db.rollback()
        raise


def permanently_delete_catalog_product(
    db: Session,
    catalog_id: int,
    actor: User,
) -> None:
    product = get_catalog_product_any_state_or_404(db, catalog_id)
    inventory_items = list(
        db.scalars(
            select(InventoryItem).where(
                InventoryItem.catalog_product_id == product.id
            )
        )
    )
    uploaded_images = {
        value for value in [product.image_url]
        if value and value.startswith("/uploads/")
    }

    try:
        # A platform catalog definition is global reference data, but adopted
        # inventory and invoice history belong to each customer store. Detach
        # every adopted row onto its own private snapshot before deleting the
        # shared definition; never erase customer business data as a side
        # effect of an administrator catalog action.
        for item in inventory_items:
            private_snapshot = CatalogProduct(
                industry_id=product.industry_id,
                name=product.name,
                description=product.description,
                brand=product.brand,
                image_url=item.image_url or product.image_url,
                is_packaged=product.is_packaged,
                pack_size=product.pack_size,
                is_shared=False,
                is_active=True,
            )
            db.add(private_snapshot)
            db.flush()
            item.catalog_product = private_snapshot
            item.is_catalog_backed = False
            item.version = (item.version or 1) + 1
            db.flush()
            _record_inventory_change(db, item)

        db.flush()
        record_admin_action(
            db,
            actor,
            "catalog.deleted",
            metadata={
                "catalog_product_id": product.id,
                "name": product.name,
                "inventory_items_preserved": len(inventory_items),
            },
        )
        repository.permanently_delete_catalog_product(db, product)
        db.commit()
    except IntegrityError as error:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="CATALOG_PERMANENT_DELETE_CONFLICT",
        ) from error
    except Exception:
        # Catalog, inventory rows, transaction rows, tombstones and audit entry
        # all share this transaction. No partial database delete can commit.
        db.rollback()
        raise

    # Filesystem cleanup happens only after the atomic database commit. A
    # missing file is harmless and must not turn a committed delete into 500.
    for image_url in uploaded_images:
        try:
            (settings.UPLOAD_DIR / Path(image_url).name).unlink(missing_ok=True)
        except OSError:
            pass
