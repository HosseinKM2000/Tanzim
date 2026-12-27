from datetime import datetime

from pydantic import BaseModel
from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from ..entitlements import CAPACITY_REGISTRY
from ..models import InventoryItem, User
from .store_authorization import StorePermission, effective_permissions
from .store_service import active_personnel_count, active_store_context
from .subscription_service import entitlement_for_user


class UsageMeter(BaseModel):
    key: str
    label: str
    capability: str | None
    enabled: bool
    unit: str
    limit: int | None
    used: int | None
    remaining: int | None


class SubscriptionUsage(BaseModel):
    user_id: int
    store_id: int
    plan: str
    policy_revision: int
    grant_id: int | None
    measured_at: datetime
    meters: list[UsageMeter]


def subscription_usage(db: Session, user: User) -> SubscriptionUsage:
    context = active_store_context(db, user)
    entitlement = entitlement_for_user(db, user)
    permissions = effective_permissions(context)
    may_measure = not context.membership.temporary_password_required and (
        context.is_owner or entitlement["capabilities"]["inventory.read"]
    )
    counts: dict[str, int | None] = {}
    if may_measure and StorePermission.PRODUCTS_VIEW.value in permissions:
        catalog_count = func.count(case((InventoryItem.is_catalog_backed.is_(True), 1)))
        inventory, catalog = db.execute(select(func.count(InventoryItem.id), catalog_count)
            .where(InventoryItem.store_id == context.store.id)).one()
        counts["inventory_items"] = inventory
        if StorePermission.CATALOG_USE.value in permissions:
            counts["catalog_items"] = catalog
    if may_measure and context.is_owner:
        counts["active_personnel"] = active_personnel_count(db, context.store.id)
        # Device admission is unrestricted in V1; the count is not a quota.
        counts["devices"] = None

    meters = []
    for key, used in counts.items():
        definition = CAPACITY_REGISTRY[key]
        limit = None if key == "devices" else entitlement["limits"][key]
        meters.append(UsageMeter(
            key=key, label=definition.label_fa, capability=definition.capability,
            enabled=definition.capability is None or entitlement["capabilities"][definition.capability],
            unit=definition.unit, limit=limit, used=used,
            remaining=max(0, limit - used) if limit is not None and used is not None else None,
        ))
    return SubscriptionUsage(
        user_id=user.id, store_id=context.store.id, plan=entitlement["plan"],
        policy_revision=entitlement["policy_revision"], grant_id=entitlement["grant_id"],
        measured_at=entitlement["server_time"], meters=meters,
    )
