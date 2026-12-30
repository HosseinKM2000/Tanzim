import csv
import io

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.orm import joinedload, selectinload

from ..deps import CurrentUser, DbSession, require_capability
from ..services.activity_log_formatter import log_operational_event
from ..services.central_logger_service import format_fa_number
from ..services.store_authorization import StorePermission, require_store_permission, effective_permissions, project_inventory_item
from ..services.store_service import active_store_context
from ..models import InventoryItem, InventoryTransaction
from ..schemas import InventoryOut
from ..services.tool_policy import require_tool
from ..services.jalali_date import format_jalali_datetime

router = APIRouter(prefix="/export", tags=["export"])


# =========================
# EXPORT INVENTORY (JSON)
# =========================
@router.get("/inventory/json", response_model=list[InventoryOut])
def export_inventory_json(
    request: Request,
    current_user: CurrentUser,
    db: DbSession,
):
    require_capability(db, current_user, "export.server")
    require_store_permission(db, current_user, StorePermission.EXPORT_USE)
    require_tool(db, current_user, "export")
    items = db.scalars(
        select(InventoryItem).options(joinedload(InventoryItem.catalog_product), selectinload(InventoryItem.skus)).where(
            InventoryItem.store_id == current_user.store_id,
            InventoryItem.deleted_at.is_(None),
        ).order_by(InventoryItem.created_at.desc(), InventoryItem.id.desc())
    ).all()
    projected = [project_inventory_item(db, current_user, item) for item in items]
    log_operational_event(
        db, current_user, event_type="inventory", title="📤 دریافت خروجی JSON انبار",
        extra_fields={"📦 تعداد کالا": f"{format_fa_number(len(projected))} کالا"},
        path="/api/export/inventory/json", request=request,
    )

    return projected


# =========================
# EXPORT INVENTORY (CSV)
# =========================
@router.get("/inventory/csv")
def export_inventory_csv(
    request: Request,
    current_user: CurrentUser,
    db: DbSession,
):
    require_capability(db, current_user, "export.server")
    require_store_permission(db, current_user, StorePermission.EXPORT_USE)
    require_tool(db, current_user, "export")
    items = db.scalars(
        select(InventoryItem).options(selectinload(InventoryItem.barcodes), selectinload(InventoryItem.skus)).where(
            InventoryItem.store_id == current_user.store_id,
            InventoryItem.deleted_at.is_(None),
        ).order_by(InventoryItem.created_at.desc(), InventoryItem.id.desc())
    ).all()

    output = io.StringIO()
    output.write("\ufeff")
    writer = csv.writer(output)

    context = active_store_context(db, current_user)
    permissions = effective_permissions(context)
    include_purchase = StorePermission.PURCHASE_PRICE_VIEW.value in permissions
    price_unit = context.store.price_display_unit

    def display_price(value: int | None) -> int | str:
        if value is None:
            return ""
        return value * 10 if price_unit == "RIAL" else value

    writer.writerow([
        "ID",
        "Primary Barcode",
        "SKU",
        "Product Name",
        "Quantity",
        "Is Packaged",
        "Pack Size",
        f"Sale Price ({price_unit})",
        *([f"Purchase Price ({price_unit})"] if include_purchase else []),
        "Status",
        "Custom Label",
        "Catalog ID",
    ])

    for item in items:
        active_barcodes = [barcode for barcode in item.barcodes if barcode.is_active]
        primary_barcode = next((barcode.value for barcode in active_barcodes if barcode.is_default), active_barcodes[0].value if active_barcodes else "")
        primary_sku = next((sku.raw_value for sku in item.skus if sku.status == "active" and sku.is_primary), "")
        writer.writerow([
            item.id,
            primary_barcode,
            primary_sku,
            item.catalog_product.name if item.catalog_product else None,
            item.quantity,
            item.effective_is_packaged,
            item.effective_pack_size,
            display_price(item.sale_price),
            *([display_price(item.purchase_price)] if include_purchase else []),
            item.status,
            item.custom_label,
            item.catalog_product_id,
        ])

    output.seek(0)
    log_operational_event(
        db, current_user, event_type="inventory", title="📤 دریافت خروجی CSV/اکسل انبار",
        extra_fields={"📦 تعداد کالا": f"{format_fa_number(len(items))} کالا"},
        path="/api/export/inventory/csv", request=request,
    )

    return StreamingResponse(
        output,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": "attachment; filename=inventory.csv"},
    )


# =========================
# EXPORT TRANSACTIONS (CSV)
# =========================
@router.get("/transactions/csv")
def export_transactions_csv(
    current_user: CurrentUser,
    db: DbSession,
):
    require_capability(db, current_user, "export.server")
    require_store_permission(db, current_user, StorePermission.EXPORT_USE)
    require_tool(db, current_user, "export")
    transactions = db.scalars(
        select(InventoryTransaction).where(
            InventoryTransaction.store_id == current_user.store_id
        ).order_by(
            InventoryTransaction.created_at.desc(),
            InventoryTransaction.id.desc(),
        )
    ).all()

    output = io.StringIO()
    writer = csv.writer(output)

    writer.writerow([
        "ID",
        "Inventory Item ID",
        "Type",
        "Quantity",
        "Note",
        "Created At",
    ])

    for t in transactions:
        writer.writerow([
            t.id,
            t.inventory_item_id,
            t.type,
            t.quantity,
            t.note,
            format_jalali_datetime(t.created_at),
        ])

    output.seek(0)
    log_operational_event(
        db, current_user, event_type="inventory", title="📤 دریافت خروجی CSV/اکسل انبار",
        extra_fields={"📦 تعداد کالا": f"{format_fa_number(len(items))} کالا"},
        path="/api/export/inventory/csv", request=request,
    )

    return StreamingResponse(
        output,
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=transactions.csv"},
    )
