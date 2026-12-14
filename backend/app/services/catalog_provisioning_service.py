import json

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from ..config import settings
from ..models import CatalogProduct, Category, Industry, InventoryItem, Store, SyncChange, User
from ..schemas import CategoryOut, InventoryOut
from .store_service import owner_store_context
from .taxonomy_service import (
    active_taxonomy_version,
    ensure_system_default_category,
    seed_sector_categories,
    store_has_inventory_usage,
)
from .subscription_service import entitlement_for_store


def _record_category_change(db: Session, category: Category) -> None:
    db.add(
        SyncChange(
            store_id=category.store_id,
            actor_user_id=category.user_id,
            user_id=category.user_id,
            entity="category",
            entity_id=category.id,
            operation="UPSERT",
            payload=json.dumps(
                CategoryOut.model_validate(category).model_dump(mode="json")
            ),
        )
    )


def _record_inventory_change(db: Session, item: InventoryItem) -> None:
    db.add(
        SyncChange(
            store_id=item.store_id,
            actor_user_id=item.user_id,
            user_id=item.user_id,
            entity="product",
            entity_id=item.id,
            operation="UPSERT",
            payload=json.dumps(
                InventoryOut.model_validate(item).model_dump(mode="json")
            ),
        )
    )


def provision_industry_inventory(
    db: Session,
    user: User,
    industry_id: int,
) -> User:
    context = owner_store_context(db, user)
    store = db.scalar(select(Store).where(Store.id == context.store.id).with_for_update().execution_options(populate_existing=True))
    industry = db.get(Industry, industry_id)
    if industry is None or not industry.is_active:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="INDUSTRY_NOT_FOUND",
        )

    if store.taxonomy_version is not None:
        raise HTTPException(status_code=409, detail="TAXONOMY_ADOPTION_ENDPOINT_REQUIRED")

    previous_industry_id = store.industry_id
    previous = db.get(Industry, previous_industry_id) if previous_industry_id is not None else None
    if previous and previous.reference_sector_id is not None:
        if previous.id == industry.id:
            return user
        raise HTTPException(status_code=409, detail="TAXONOMY_ADOPTION_ENDPOINT_REQUIRED")

    seeded_categories: list[Category] = []
    if industry.reference_sector_id is not None:
        if (settings.TAXONOMY_ADOPTION_ENABLED or previous_industry_id is not None
                or industry.taxonomy_version != active_taxonomy_version() or not industry.sector_code):
            raise HTTPException(status_code=409, detail="TAXONOMY_ADOPTION_ENDPOINT_REQUIRED")
        if store_has_inventory_usage(db, store):
            raise HTTPException(status_code=409, detail="LEGACY_STORE_REVIEW_REQUIRED")
        seeded_categories = seed_sector_categories(db, store, industry.sector_code)
    elif industry.id == 1 and not store_has_inventory_usage(db, store):
        seeded_categories = seed_sector_categories(db, store, "01")
    elif not store_has_inventory_usage(db, store):
        # Ensure unmapped legacy sectors (e.g. «عمومی») still receive the
        # system default category instead of leaving the store completely empty.
        seeded_categories = [ensure_system_default_category(db, store)]

    catalog_products = (
        []
        if settings.CATALOG_ON_DEMAND_ADOPTION_ENABLED
        else list(
            db.scalars(
                select(CatalogProduct)
                .options(joinedload(CatalogProduct.industry))
                .where(
                    CatalogProduct.industry_id == industry.id,
                    CatalogProduct.is_shared.is_(True),
                    CatalogProduct.is_active.is_(True),
                )
                .order_by(CatalogProduct.id)
            )
        )
    )
    existing_items = list(
        db.scalars(
            select(InventoryItem)
            .options(
                joinedload(InventoryItem.catalog_product).joinedload(
                    CatalogProduct.industry
                )
            )
            .where(InventoryItem.store_id == store.id)
        )
    )
    existing_by_catalog = {
        item.catalog_product_id: item for item in existing_items
    }
    limits = entitlement_for_store(db, store)["limits"]
    inventory_remaining = None if limits["inventory_items"] is None else max(0, limits["inventory_items"] - len(existing_items))
    catalog_used = sum(1 for item in existing_items if item.is_catalog_backed)
    catalog_remaining = None if limits["catalog_items"] is None else max(0, limits["catalog_items"] - catalog_used)
    changed: list[InventoryItem] = []

    # Preserve operational data when an industry changes. Old provisioned
    # products are hidden rather than deleted; user-created products are never
    # touched.
    if previous_industry_id is not None and previous_industry_id != industry.id:
        for item in existing_items:
            if (
                item.is_catalog_backed
                and item.catalog_product.industry_id != industry.id
                and not item.is_hidden
            ):
                item.is_hidden = True
                item.version = (item.version or 1) + 1
                changed.append(item)

    for catalog_product in catalog_products:
        existing = existing_by_catalog.get(catalog_product.id)
        if existing is not None:
            if not existing.is_catalog_backed:
                existing.is_catalog_backed = True
                existing.version = (existing.version or 1) + 1
                changed.append(existing)
            continue

        if inventory_remaining == 0 or catalog_remaining == 0:
            continue

        item = InventoryItem(
            store_id=store.id,
            user_id=store.owner_user_id,
            catalog_product_id=catalog_product.id,
            catalog_product=catalog_product,
            is_catalog_backed=True,
        )
        db.add(item)
        changed.append(item)
        if inventory_remaining is not None:
            inventory_remaining -= 1
        if catalog_remaining is not None:
            catalog_remaining -= 1

    store.industry_id = industry.id
    if changed or existing_items:
        store.has_historical_inventory_usage = True
    # Keep the legacy owner profile field as a compatibility mirror while the
    # store is the authoritative business-domain boundary.
    store.owner.industry_id = industry.id
    user.industry_id = industry.id
    db.flush()

    for category in seeded_categories:
        _record_category_change(db, category)

    for item in changed:
        _record_inventory_change(db, item)

    db.commit()
    db.refresh(user)
    return user
