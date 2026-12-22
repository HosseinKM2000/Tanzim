"""Multi-branch management backed strictly by Store ownership boundaries.

Every branch is a real `Store` row so inventory, categories, personnel, roles,
backups, sync cursors, and local outbox partitions remain isolated per branch.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from uuid import uuid4

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import case, func, select

from ..deps import CurrentUser, DbSession
from ..models import (
    BranchTransfer,
    BranchTransferLine,
    CatalogProduct,
    Industry,
    InventoryItem,
    InventoryMovement,
    Store,
    StoreMembership,
    StoreRole,
    SyncChange,
)
from ..schemas import UserOut
from ..services.authorization_service import is_admin
from ..services.catalog_product_service import inventory_record
from ..services.catalog_provisioning_service import provision_industry_inventory
from ..services.store_service import attach_store_context, owner_store_context
from ..services.subscription_service import entitlement_for_user

router = APIRouter(prefix="/branches", tags=["branches"])

MAX_BRANCHES_PER_OWNER = 10

_DEFAULT_BRANCH_ROLES = {
    "سرپرست": [
        "products.view", "products.create", "products.edit",
        "products.quantity.change", "products.price.change",
        "categories.manage", "labels.manage", "products.bulk",
        "barcodes.lookup", "barcodes.manage", "labels.print",
        "dashboard.view", "tools.import", "tools.export", "tools.catalog",
        "invoices.view", "invoices.post", "invoices.cancel", "invoices.return",
        "counterparties.view", "counterparties.manage",
    ],
    "اپراتور موجودی": [
        "products.view", "products.create", "products.edit",
        "products.quantity.change", "categories.manage", "labels.manage",
        "barcodes.lookup", "dashboard.view",
    ],
    "ویرایشگر قیمت": [
        "products.view", "products.price.change",
        "products.sale_price.view", "products.sale_price.change",
        "dashboard.view",
    ],
    "مشاهده‌گر": ["products.view", "dashboard.view"],
}


class BranchCreateIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    branch_code: str | None = Field(default=None, max_length=32)
    branch_address: str | None = Field(default=None, max_length=300)
    branch_phone: str | None = Field(default=None, max_length=40)
    industry_id: int | None = None


class BranchUpdateIn(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=120)
    branch_code: str | None = Field(default=None, max_length=32)
    branch_address: str | None = Field(default=None, max_length=300)
    branch_phone: str | None = Field(default=None, max_length=40)


class BranchOut(BaseModel):
    store_id: int
    parent_store_id: int | None = None
    name: str
    branch_code: str | None = None
    branch_address: str | None = None
    branch_phone: str | None = None
    is_main_branch: bool = True
    is_owner: bool = False
    is_active: bool = False
    industry_id: int | None = None
    industry_name: str | None = None
    plan: str = "free"
    item_count: int = 0
    total_quantity: int = 0
    total_value: int = 0
    low_stock_count: int = 0
    created_at: datetime


class BranchesSummaryOut(BaseModel):
    branch_count: int
    total_items: int
    total_quantity: int
    total_value: int
    total_low_stock: int


class BranchesListOut(BaseModel):
    max_branches: int = MAX_BRANCHES_PER_OWNER
    owned_count: int
    can_create_more: bool
    requires_subscription: bool
    active_store_id: int | None = None
    summary: BranchesSummaryOut
    branches: list[BranchOut]


class BranchMutationOut(BaseModel):
    branch: BranchOut
    user: UserOut


class TransferLineIn(BaseModel):
    source_item_id: int = Field(gt=0)
    quantity: int = Field(gt=0)


class BranchTransferIn(BaseModel):
    from_store_id: int = Field(gt=0)
    to_store_id: int = Field(gt=0)
    note: str | None = Field(default=None, max_length=500)
    lines: list[TransferLineIn] = Field(min_length=1, max_length=50)


class BranchTransferLineOut(BaseModel):
    catalog_product_id: int
    source_item_id: int
    target_item_id: int
    product_name: str
    quantity: int
    unit_cost: int | None = None


class BranchTransferOut(BaseModel):
    id: int
    transfer_code: str
    from_store_id: int
    from_store_name: str
    to_store_id: int
    to_store_name: str
    note: str | None = None
    status: str
    created_at: datetime
    lines: list[BranchTransferLineOut]


def _can_create_branch(db: DbSession, user, owned_count: int) -> tuple[bool, bool]:
    if owned_count >= MAX_BRANCHES_PER_OWNER:
        return False, False
    if owned_count == 0 or is_admin(user):
        return True, False
    unlocked = int(getattr(user, "extra_profiles_unlocked", 0) or 0)
    if owned_count < 1 + unlocked:
        return True, False
    if (user.plan or "free") == "free":
        return False, True
    try:
        ent = entitlement_for_user(db, user)
        if ent.get("status") == "active" and (user.plan or "free") != "free":
            return True, False
    except HTTPException as exc:
        if exc.detail != "PLAN_CONFIGURATION_MISSING":
            raise
        expires = getattr(user, "subscription_expires_at", None)
        if expires is not None and expires.tzinfo is None:
            expires = expires.replace(tzinfo=timezone.utc)
        if expires is None or expires > datetime.now(timezone.utc):
            return True, False
    return False, True


def _serialize_branch(
    db: DbSession,
    membership: StoreMembership,
    active_store_id: int | None,
) -> BranchOut:
    store = db.get(Store, membership.store_id)
    assert store is not None
    industry = db.get(Industry, store.industry_id) if store.industry_id else None

    rows = db.execute(
        select(
            func.count(InventoryItem.id),
            func.coalesce(func.sum(InventoryItem.quantity), 0),
            func.coalesce(
                func.sum(
                    InventoryItem.quantity
                    * func.coalesce(InventoryItem.purchase_price, InventoryItem.sale_price, InventoryItem.price, 0)
                ),
                0,
            ),
            func.coalesce(
                func.sum(
                    case(
                        (InventoryItem.quantity <= InventoryItem.low_stock_threshold, 1),
                        else_=0,
                    )
                ),
                0,
            ),
        ).where(
            InventoryItem.store_id == store.id,
            InventoryItem.deleted_at.is_(None),
        )
    ).one()

    item_count = int(rows[0] or 0)
    total_qty = int(rows[1] or 0)
    total_value = int(rows[2] or 0)
    low_stock = int(rows[3] or 0)

    return BranchOut(
        store_id=store.id,
        parent_store_id=store.parent_store_id,
        name=store.name,
        branch_code=store.branch_code,
        branch_address=store.branch_address,
        branch_phone=store.branch_phone,
        is_main_branch=bool(store.is_main_branch),
        is_owner=bool(membership.is_owner),
        is_active=(store.id == active_store_id),
        industry_id=store.industry_id,
        industry_name=industry.name if industry else None,
        plan=store.plan or "free",
        item_count=item_count,
        total_quantity=total_qty,
        total_value=total_value,
        low_stock_count=low_stock,
        created_at=store.created_at,
    )


@router.get("", response_model=BranchesListOut)
def list_branches(current_user: CurrentUser, db: DbSession):
    memberships = list(
        db.scalars(
            select(StoreMembership)
            .where(
                StoreMembership.user_id == current_user.id,
                StoreMembership.status == "active",
            )
            .order_by(StoreMembership.is_owner.desc(), StoreMembership.id.asc())
        )
    )
    active_store_id = getattr(current_user, "store_id", None) or current_user.active_store_id
    branches = [_serialize_branch(db, m, active_store_id) for m in memberships]
    owned_count = sum(1 for m in memberships if m.is_owner)
    can_create, requires_sub = _can_create_branch(db, current_user, owned_count)

    # Sort main branch first, then creation order
    branches.sort(key=lambda b: (not b.is_owner, not b.is_main_branch, b.store_id))

    summary = BranchesSummaryOut(
        branch_count=len(branches),
        total_items=sum(b.item_count for b in branches),
        total_quantity=sum(b.total_quantity for b in branches),
        total_value=sum(b.total_value for b in branches),
        total_low_stock=sum(b.low_stock_count for b in branches),
    )
    return BranchesListOut(
        max_branches=MAX_BRANCHES_PER_OWNER,
        owned_count=owned_count,
        can_create_more=can_create,
        requires_subscription=requires_sub,
        active_store_id=active_store_id,
        summary=summary,
        branches=branches,
    )


@router.post("", response_model=BranchMutationOut, status_code=status.HTTP_201_CREATED)
def create_branch(payload: BranchCreateIn, current_user: CurrentUser, db: DbSession):
    # Caller must be owner of their active workspace to open a new branch
    active_ctx = owner_store_context(db, current_user)

    owned_memberships = list(
        db.scalars(
            select(StoreMembership)
            .where(
                StoreMembership.user_id == current_user.id,
                StoreMembership.is_owner.is_(True),
                StoreMembership.status == "active",
            )
            .order_by(StoreMembership.id.asc())
        )
    )
    owned_count = len(owned_memberships)
    if owned_count >= MAX_BRANCHES_PER_OWNER:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="MAX_BRANCHES_REACHED",
        )
    can_create, requires_sub = _can_create_branch(db, current_user, owned_count)
    if not can_create or requires_sub:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="BRANCH_SUBSCRIPTION_REQUIRED",
        )

    clean_name = payload.name.strip()
    if len(clean_name) < 2:
        raise HTTPException(status_code=422, detail="BRANCH_NAME_REQUIRED")

    root_store_id = active_ctx.store.parent_store_id or active_ctx.store.id
    if not active_ctx.store.is_main_branch and owned_memberships:
        first_store = db.get(Store, owned_memberships[0].store_id)
        if first_store is not None:
            root_store_id = first_store.parent_store_id or first_store.id

    resolved_industry_id = payload.industry_id if payload.industry_id is not None else active_ctx.store.industry_id
    if resolved_industry_id is not None:
        ind = db.get(Industry, resolved_industry_id)
        if ind is None or not ind.is_active:
            raise HTTPException(status_code=404, detail="INDUSTRY_NOT_FOUND")

    code = (payload.branch_code or "").strip() or f"BR-{owned_count + 1:02d}"
    branch = Store(
        name=clean_name,
        owner_user_id=current_user.id,
        parent_store_id=root_store_id,
        branch_code=code,
        branch_address=(payload.branch_address or "").strip() or None,
        branch_phone=(payload.branch_phone or "").strip() or None,
        is_main_branch=False,
        plan=active_ctx.store.plan or current_user.plan or "free",
        subscription_started_at=active_ctx.store.subscription_started_at,
        subscription_expires_at=active_ctx.store.subscription_expires_at,
        industry_id=resolved_industry_id,
        operating_mode=active_ctx.store.operating_mode or "solo",
        price_display_unit=active_ctx.store.price_display_unit or "TOMAN",
        currency_unit=active_ctx.store.currency_unit or "toman",
    )
    db.add(branch)
    db.flush()

    for role_name, permissions in _DEFAULT_BRANCH_ROLES.items():
        db.add(StoreRole(store_id=branch.id, name=role_name, permissions_json=json.dumps(permissions)))

    membership = StoreMembership(
        store_id=branch.id,
        user_id=current_user.id,
        is_owner=True,
        status="active",
        role_id=None,
        authorization_checked_at=datetime.now(timezone.utc),
    )
    db.add(membership)
    current_user.active_store_id = branch.id
    db.flush()

    if resolved_industry_id is not None:
        try:
            provision_industry_inventory(db, current_user, resolved_industry_id)
        except Exception:
            pass

    db.commit()
    db.refresh(current_user)
    attach_store_context(db, current_user)

    return BranchMutationOut(
        branch=_serialize_branch(db, membership, branch.id),
        user=UserOut.model_validate(current_user),
    )


@router.patch("/{branch_id}", response_model=BranchOut)
def update_branch(
    branch_id: int,
    payload: BranchUpdateIn,
    current_user: CurrentUser,
    db: DbSession,
):
    membership = db.scalar(
        select(StoreMembership).where(
            StoreMembership.user_id == current_user.id,
            StoreMembership.store_id == branch_id,
            StoreMembership.is_owner.is_(True),
            StoreMembership.status == "active",
        )
    )
    if membership is None:
        raise HTTPException(status_code=403, detail="BRANCH_OWNER_REQUIRED")

    store = db.get(Store, branch_id)
    if store is None:
        raise HTTPException(status_code=404, detail="BRANCH_NOT_FOUND")

    if payload.name is not None:
        clean = payload.name.strip()
        if len(clean) < 2:
            raise HTTPException(status_code=422, detail="BRANCH_NAME_REQUIRED")
        store.name = clean
    if payload.branch_code is not None:
        store.branch_code = payload.branch_code.strip() or None
    if payload.branch_address is not None:
        store.branch_address = payload.branch_address.strip() or None
    if payload.branch_phone is not None:
        store.branch_phone = payload.branch_phone.strip() or None
    store.updated_at = datetime.now(timezone.utc)
    db.commit()

    active_store_id = getattr(current_user, "store_id", None) or current_user.active_store_id
    return _serialize_branch(db, membership, active_store_id)


@router.post("/{branch_id}/switch", response_model=BranchMutationOut)
def switch_branch(branch_id: int, current_user: CurrentUser, db: DbSession):
    membership = db.scalar(
        select(StoreMembership).where(
            StoreMembership.user_id == current_user.id,
            StoreMembership.store_id == branch_id,
            StoreMembership.status == "active",
        )
    )
    if membership is None:
        raise HTTPException(status_code=404, detail="BRANCH_NOT_FOUND_OR_UNAUTHORIZED")

    store = db.get(Store, branch_id)
    if store is None:
        raise HTTPException(status_code=404, detail="BRANCH_NOT_FOUND")

    current_user.active_store_id = store.id
    db.commit()
    db.refresh(current_user)
    attach_store_context(db, current_user)
    return BranchMutationOut(
        branch=_serialize_branch(db, membership, store.id),
        user=UserOut.model_validate(current_user),
    )


@router.get("/transfers", response_model=list[BranchTransferOut])
def list_branch_transfers(current_user: CurrentUser, db: DbSession):
    # Only show transfers for stores owned by the authenticated user
    transfers = list(
        db.scalars(
            select(BranchTransfer)
            .where(BranchTransfer.owner_user_id == current_user.id)
            .order_by(BranchTransfer.id.desc())
            .limit(50)
        )
    )
    store_ids = {t.from_store_id for t in transfers} | {t.to_store_id for t in transfers}
    stores_map = {
        s.id: s.name
        for s in db.scalars(select(Store).where(Store.id.in_(store_ids)))
    } if store_ids else {}

    return [
        BranchTransferOut(
            id=t.id,
            transfer_code=t.transfer_code,
            from_store_id=t.from_store_id,
            from_store_name=stores_map.get(t.from_store_id, f"#{t.from_store_id}"),
            to_store_id=t.to_store_id,
            to_store_name=stores_map.get(t.to_store_id, f"#{t.to_store_id}"),
            note=t.note,
            status=t.status,
            created_at=t.created_at,
            lines=[
                BranchTransferLineOut(
                    catalog_product_id=ln.catalog_product_id,
                    source_item_id=ln.source_item_id,
                    target_item_id=ln.target_item_id,
                    product_name=ln.product_name,
                    quantity=ln.quantity,
                    unit_cost=ln.unit_cost,
                )
                for ln in t.lines
            ],
        )
        for t in transfers
    ]


@router.post("/transfer", response_model=BranchTransferOut, status_code=status.HTTP_201_CREATED)
def transfer_between_branches(
    payload: BranchTransferIn,
    current_user: CurrentUser,
    db: DbSession,
):
    if payload.from_store_id == payload.to_store_id:
        raise HTTPException(status_code=422, detail="TRANSFER_SAME_BRANCH")

    # Verify authenticated user owns BOTH branches (never trust client store claims)
    src_membership = db.scalar(
        select(StoreMembership).where(
            StoreMembership.user_id == current_user.id,
            StoreMembership.store_id == payload.from_store_id,
            StoreMembership.is_owner.is_(True),
            StoreMembership.status == "active",
        )
    )
    dst_membership = db.scalar(
        select(StoreMembership).where(
            StoreMembership.user_id == current_user.id,
            StoreMembership.store_id == payload.to_store_id,
            StoreMembership.is_owner.is_(True),
            StoreMembership.status == "active",
        )
    )
    if src_membership is None or dst_membership is None:
        raise HTTPException(status_code=403, detail="TRANSFER_BRANCH_OWNER_REQUIRED")

    src_store = db.get(Store, payload.from_store_id)
    dst_store = db.get(Store, payload.to_store_id)
    if src_store is None or dst_store is None:
        raise HTTPException(status_code=404, detail="BRANCH_NOT_FOUND")

    transfer_code = f"TR-{datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')}-{uuid4().hex[:6].upper()}"
    transfer = BranchTransfer(
        owner_user_id=current_user.id,
        from_store_id=src_store.id,
        to_store_id=dst_store.id,
        actor_user_id=current_user.id,
        actor_membership_id=src_membership.id,
        transfer_code=transfer_code,
        note=(payload.note or "").strip() or None,
        status="completed",
    )
    db.add(transfer)
    db.flush()

    now = datetime.now(timezone.utc)
    seen_items: set[int] = set()
    for line in payload.lines:
        if line.source_item_id in seen_items:
            raise HTTPException(status_code=422, detail="TRANSFER_DUPLICATE_ITEM")
        seen_items.add(line.source_item_id)

        src_item = db.scalar(
            select(InventoryItem)
            .where(
                InventoryItem.id == line.source_item_id,
                InventoryItem.store_id == src_store.id,
                InventoryItem.deleted_at.is_(None),
            )
            .with_for_update()
        )
        if src_item is None:
            raise HTTPException(status_code=404, detail="SOURCE_ITEM_NOT_FOUND")
        if src_item.quantity < line.quantity:
            raise HTTPException(status_code=409, detail="INSUFFICIENT_SOURCE_STOCK")

        catalog = db.get(CatalogProduct, src_item.catalog_product_id)
        product_name = catalog.name if catalog else f"کالا #{src_item.id}"

        src_before = int(src_item.quantity)
        src_item.quantity = src_before - int(line.quantity)
        src_item.updated_at = now

        dst_item = db.scalar(
            select(InventoryItem)
            .where(
                InventoryItem.store_id == dst_store.id,
                InventoryItem.catalog_product_id == src_item.catalog_product_id,
            )
            .with_for_update()
        )
        if dst_item is None:
            dst_item = InventoryItem(
                store_id=dst_store.id,
                user_id=current_user.id,
                catalog_product_id=src_item.catalog_product_id,
                category_id=None,
                quantity=0,
                price=src_item.price,
                sale_price=src_item.sale_price,
                purchase_price=src_item.purchase_price,
                low_stock_threshold=src_item.low_stock_threshold,
            )
            db.add(dst_item)
            db.flush()
        elif dst_item.deleted_at is not None:
            dst_item.deleted_at = None

        dst_before = int(dst_item.quantity)
        dst_item.quantity = dst_before + int(line.quantity)
        dst_item.updated_at = now

        op_base = f"tr-{transfer.id}-{line.source_item_id}-{uuid4().hex[:8]}"
        db.add(
            InventoryMovement(
                store_id=src_store.id,
                product_id=src_item.id,
                actor_user_id=current_user.id,
                actor_membership_id=src_membership.id,
                operation_id=f"{op_base}-out",
                kind="issue",
                delta=-int(line.quantity),
                scan_source="manual",
                scan_quantity=int(line.quantity),
                before_quantity=src_before,
                after_quantity=int(src_item.quantity),
            )
        )
        db.add(
            InventoryMovement(
                store_id=dst_store.id,
                product_id=dst_item.id,
                actor_user_id=current_user.id,
                actor_membership_id=dst_membership.id,
                operation_id=f"{op_base}-in",
                kind="receive",
                delta=int(line.quantity),
                scan_source="manual",
                scan_quantity=int(line.quantity),
                before_quantity=dst_before,
                after_quantity=int(dst_item.quantity),
            )
        )
        db.add(
            SyncChange(
                store_id=src_store.id,
                actor_user_id=current_user.id,
                user_id=src_store.owner_user_id,
                entity="product",
                entity_id=src_item.id,
                operation="UPSERT",
                payload=json.dumps(inventory_record(src_item), ensure_ascii=False, default=str),
            )
        )
        db.add(
            SyncChange(
                store_id=dst_store.id,
                actor_user_id=current_user.id,
                user_id=dst_store.owner_user_id,
                entity="product",
                entity_id=dst_item.id,
                operation="UPSERT",
                payload=json.dumps(inventory_record(dst_item), ensure_ascii=False, default=str),
            )
        )
        db.add(
            BranchTransferLine(
                transfer_id=transfer.id,
                catalog_product_id=src_item.catalog_product_id,
                source_item_id=src_item.id,
                target_item_id=dst_item.id,
                product_name=product_name,
                quantity=int(line.quantity),
                unit_cost=src_item.purchase_price,
            )
        )

    db.commit()
    db.refresh(transfer)
    return BranchTransferOut(
        id=transfer.id,
        transfer_code=transfer.transfer_code,
        from_store_id=src_store.id,
        from_store_name=src_store.name,
        to_store_id=dst_store.id,
        to_store_name=dst_store.name,
        note=transfer.note,
        status=transfer.status,
        created_at=transfer.created_at,
        lines=[
            BranchTransferLineOut(
                catalog_product_id=ln.catalog_product_id,
                source_item_id=ln.source_item_id,
                target_item_id=ln.target_item_id,
                product_name=ln.product_name,
                quantity=ln.quantity,
                unit_cost=ln.unit_cost,
            )
            for ln in transfer.lines
        ],
    )
