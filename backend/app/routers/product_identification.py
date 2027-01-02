from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query, Request, Response, status
from sqlalchemy import select

from ..deps import CurrentProductReader, CurrentUser, CurrentWritableUser, DbSession
from ..models import InventoryItem, ProductSku
from ..schemas import (
    IdentificationSettingsOut,
    IdentificationSettingsUpdate,
    ProductSkuCreate,
    ProductSkuOut,
    ProductSkuResolutionOut,
    ProductSkuReplace,
    ProductSkuRetire,
)
from ..services.activity_log_formatter import log_operational_event, snapshot_product_by_id
from ..services.activity_service import record_store_activity
from ..services.product_identification_service import (
    SKU_NORMALIZATION_VERSION,
    format_generated_sku,
    get_identification_settings,
    normalize_sku,
    register_sku,
    retire_sku,
    replace_sku,
    update_identification_settings,
)
from ..services.store_service import active_store_context, owner_store_context


router = APIRouter(prefix="/store/product-identification", tags=["product identification"])


def _output(settings) -> IdentificationSettingsOut:
    preview = None
    if settings.sku_mode in {"automatic", "hybrid"}:
        try:
            preview = format_generated_sku(settings, settings.next_sku_sequence)
        except HTTPException:
            preview = None
    return IdentificationSettingsOut.model_validate(settings).model_copy(
        update={"sku_normalization_version": SKU_NORMALIZATION_VERSION, "next_sku_preview": preview}
    )


@router.get("", response_model=IdentificationSettingsOut)
def read_settings(current_user: CurrentUser, db: DbSession):
    context = active_store_context(db, current_user)
    return _output(get_identification_settings(db, context.store.id))


@router.patch("", response_model=IdentificationSettingsOut)
def update_settings(payload: IdentificationSettingsUpdate, request: Request, current_user: CurrentUser, db: DbSession):
    context = owner_store_context(db, current_user)
    before = _output(get_identification_settings(db, context.store.id)).model_dump(mode="json")
    updated = update_identification_settings(
        db,
        store_id=context.store.id,
        membership_id=context.membership.id,
        expected_version=payload.expected_version,
        values=payload.model_dump(exclude={"expected_version"}),
    )
    after = _output(updated)
    record_store_activity(
        db,
        current_user,
        action="product_identification.settings_updated",
        target_entity="store_identification_settings",
        target_id=context.store.id,
        before=before,
        after=after.model_dump(mode="json"),
    )
    db.commit()
    db.refresh(updated)
    log_operational_event(
        db, current_user, event_type="inventory", title="⚙️ تغییر تنظیمات کد کالا (SKU)",
        extra_fields={"🔖 حالت کدگذاری": updated.sku_mode, "پیشوند": updated.sku_prefix or "-"},
        path="/api/store/product-identification", request=request,
    )
    return _output(updated)


@router.get("/products/{product_id}/skus", response_model=list[ProductSkuOut])
def list_product_skus(product_id: int, current_user: CurrentProductReader, db: DbSession):
    context = active_store_context(db, current_user)
    product = db.scalar(select(InventoryItem.id).where(
        InventoryItem.id == product_id,
        InventoryItem.store_id == context.store.id,
        InventoryItem.deleted_at.is_(None),
    ))
    if product is None:
        raise HTTPException(status_code=404, detail="PRODUCT_NOT_FOUND")
    return list(db.scalars(select(ProductSku).where(
        ProductSku.store_id == context.store.id,
        ProductSku.product_id == product_id,
    ).order_by(ProductSku.created_at.desc(), ProductSku.id.desc())))


@router.post("/products/{product_id}/skus", response_model=ProductSkuOut, status_code=status.HTTP_201_CREATED)
def create_product_sku(
    product_id: int,
    payload: ProductSkuCreate,
    request: Request,
    response: Response,
    current_user: CurrentWritableUser,
    db: DbSession,
):
    context = active_store_context(db, current_user)
    sku, created = register_sku(
        db,
        store_id=context.store.id,
        membership_id=context.membership.id,
        sku_id=payload.id,
        product_id=product_id,
        value=payload.value,
        source=payload.source,
        external_system=payload.external_system,
        external_reference=payload.external_reference,
    )
    if created:
        record_store_activity(
            db,
            current_user,
            action="product_sku.created",
            target_entity="product_sku",
            target_id=sku.id,
            after=ProductSkuOut.model_validate(sku).model_dump(mode="json"),
        )
    else:
        response.status_code = status.HTTP_200_OK
    db.commit()
    db.refresh(sku)
    if created:
        prod = snapshot_product_by_id(db, context.store.id, product_id) or {}
        log_operational_event(
            db, current_user, event_type="inventory", title="🔖 ثبت کد کالا (SKU)",
            extra_fields={"📦 نام کالا": prod.get("name") or f"کالای #{product_id}", "🔖 کد کالا": sku.raw_value},
            path=f"/api/store/product-identification/products/{product_id}/skus", status_code=201, request=request,
        )
    return sku


@router.get("/skus/resolve", response_model=ProductSkuResolutionOut)
def resolve_product_sku(
    current_user: CurrentProductReader,
    db: DbSession,
    value: str = Query(min_length=1, max_length=256),
):
    context = active_store_context(db, current_user)
    try:
        _, canonical = normalize_sku(value)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    sku = db.scalar(select(ProductSku).where(
        ProductSku.store_id == context.store.id,
        ProductSku.canonical_value == canonical,
    ))
    if sku is None:
        return ProductSkuResolutionOut(status="unknown", canonical_value=canonical)
    resolution = "found" if sku.status == "active" else "retired"
    return ProductSkuResolutionOut(status=resolution, canonical_value=canonical, sku=sku)


@router.post("/skus/{sku_id}/retire", response_model=ProductSkuOut)
def retire_product_sku(
    sku_id: int,
    payload: ProductSkuRetire,
    request: Request,
    current_user: CurrentWritableUser,
    db: DbSession,
):
    context = active_store_context(db, current_user)
    sku = retire_sku(
        db,
        store_id=context.store.id,
        membership_id=context.membership.id,
        sku_id=sku_id,
        expected_version=payload.expected_version,
    )
    record_store_activity(
        db,
        current_user,
        action="product_sku.retired",
        target_entity="product_sku",
        target_id=sku.id,
        after=ProductSkuOut.model_validate(sku).model_dump(mode="json"),
    )
    db.commit()
    db.refresh(sku)
    prod = snapshot_product_by_id(db, context.store.id, sku.product_id) or {}
    log_operational_event(
        db, current_user, event_type="inventory", title="🔖 بازنشانی کد کالا (SKU)",
        extra_fields={"📦 نام کالا": prod.get("name") or f"کالای #{sku.product_id}", "🔖 کد کالا": sku.raw_value},
        path=f"/api/store/product-identification/skus/{sku_id}/retire", request=request,
    )
    return sku


@router.post("/skus/{sku_id}/replace")
def replace_product_sku(
    sku_id: int,
    payload: ProductSkuReplace,
    request: Request,
    current_user: CurrentWritableUser,
    db: DbSession,
):
    context = active_store_context(db, current_user)
    retired, replacement = replace_sku(
        db,
        store_id=context.store.id,
        membership_id=context.membership.id,
        sku_id=sku_id,
        expected_version=payload.expected_version,
        replacement_id=payload.id,
        value=payload.value,
        source=payload.source,
    )
    record_store_activity(
        db,
        current_user,
        action="product_sku.replaced",
        target_entity="product_sku",
        target_id=sku_id,
        after={
            "retired": ProductSkuOut.model_validate(retired).model_dump(mode="json"),
            "replacement": ProductSkuOut.model_validate(replacement).model_dump(mode="json"),
        },
    )
    db.commit()
    prod = snapshot_product_by_id(db, context.store.id, replacement.product_id) or {}
    log_operational_event(
        db, current_user, event_type="inventory", title="🔖 جایگزینی کد کالا (SKU)",
        extra_fields={
            "📦 نام کالا": prod.get("name") or f"کالای #{replacement.product_id}",
            "🔖 تغییر کد": f"«{retired.raw_value}» ← «{replacement.raw_value}»",
        },
        path=f"/api/store/product-identification/skus/{sku_id}/replace", request=request,
    )
    return {"retired": ProductSkuOut.model_validate(retired), "replacement": ProductSkuOut.model_validate(replacement)}
