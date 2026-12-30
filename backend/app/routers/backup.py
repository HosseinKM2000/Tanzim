from fastapi import APIRouter, HTTPException, Request, status
from sqlalchemy import select

from ..deps import CurrentUser, DbSession, require_backup_access
from ..services.activity_log_formatter import log_operational_event
from ..services.central_logger_service import format_fa_number
from ..services.store_service import owner_store_context
from ..models import InventoryItem
from ..schemas import InventoryOut
from ..services.store_authorization import project_inventory_item

router = APIRouter(prefix="/backup", tags=["backup"])


@router.get("", response_model=list[InventoryOut])
def get_backup(
    request: Request,
    current_user: CurrentUser,
    db: DbSession,
):
    require_backup_access(db, current_user)
    owner_store_context(db, current_user)

    stmt = (
        select(InventoryItem)
        .where(
            InventoryItem.store_id == current_user.store_id,
            InventoryItem.deleted_at.is_(None),
        )
        .order_by(InventoryItem.created_at.desc(), InventoryItem.id.desc())
    )
    items = list(db.scalars(stmt))
    projected = [project_inventory_item(db, current_user, item) for item in items]
    log_operational_event(
        db, current_user, event_type="admin", title="💾 دریافت پشتیبان از انبار",
        extra_fields={"📦 تعداد کالا": f"{format_fa_number(len(projected))} کالا"},
        path="/api/backup", request=request,
    )

    return projected


@router.post("/restore")
def restore_backup(
    current_user: CurrentUser,
    db: DbSession,
):
    require_backup_access(db, current_user)
    owner_store_context(db, current_user)

    # This endpoint has no snapshot/version input and therefore cannot perform
    # a safe restore. Return an intentional response instead of claiming that
    # data was restored when no mutation occurred.
    raise HTTPException(
        status_code=status.HTTP_501_NOT_IMPLEMENTED,
        detail="BACKUP_RESTORE_NOT_IMPLEMENTED",
    )
