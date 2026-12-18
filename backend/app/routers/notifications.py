from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select

from ..deps import CurrentAdmin, CurrentUser, DbSession
from ..models import AppNotification, AppNotificationRead, User

router = APIRouter(tags=["notifications"])


class SendNotificationRequest(BaseModel):
    title: str = Field(min_length=2, max_length=160)
    body: str = Field(min_length=2, max_length=2000)
    kind: Literal["info", "success", "warning", "promo"] = "info"
    action_url: str | None = Field(default=None, max_length=500)
    action_label: str | None = Field(default=None, max_length=80)
    broadcast: bool = False
    user_ids: list[int] = Field(default_factory=list)
    expires_in_days: int | None = Field(default=14, ge=1, le=365)


def _serialize_user_notification(item: AppNotification, is_read: bool) -> dict:
    return {
        "id": item.id,
        "title": item.title,
        "body": item.body,
        "kind": item.kind,
        "action_url": item.action_url,
        "action_label": item.action_label,
        "is_broadcast": item.user_id is None,
        "is_read": is_read,
        "created_at": item.created_at.isoformat() if item.created_at else None,
        "expires_at": item.expires_at.isoformat() if item.expires_at else None,
    }


@router.get("/notifications/me")
def list_my_notifications(
    current_user: CurrentUser,
    db: DbSession,
    unread_only: bool = False,
) -> dict:
    now = datetime.now(timezone.utc)
    rows = db.scalars(
        select(AppNotification)
        .where(
            or_(AppNotification.user_id == current_user.id, AppNotification.user_id.is_(None)),
            or_(AppNotification.expires_at.is_(None), AppNotification.expires_at > now),
        )
        .order_by(AppNotification.created_at.desc(), AppNotification.id.desc())
        .limit(30)
    ).all()

    notif_ids = [r.id for r in rows]
    read_ids: set[int] = set()
    if notif_ids:
        read_ids = set(
            db.scalars(
                select(AppNotificationRead.notification_id).where(
                    AppNotificationRead.user_id == current_user.id,
                    AppNotificationRead.notification_id.in_(notif_ids),
                )
            ).all()
        )

    items = [
        _serialize_user_notification(r, r.id in read_ids)
        for r in rows
        if not unread_only or r.id not in read_ids
    ]
    unread_count = sum(1 for r in rows if r.id not in read_ids)
    return {"items": items, "unread_count": unread_count}


@router.post("/notifications/{notification_id}/read")
def mark_notification_read(
    notification_id: int,
    current_user: CurrentUser,
    db: DbSession,
) -> dict:
    notif = db.get(AppNotification, notification_id)
    if not notif or (notif.user_id is not None and notif.user_id != current_user.id):
        raise HTTPException(404, detail="NOTIFICATION_NOT_FOUND")
    existing = db.scalar(
        select(AppNotificationRead).where(
            AppNotificationRead.notification_id == notification_id,
            AppNotificationRead.user_id == current_user.id,
        )
    )
    if existing is None:
        db.add(AppNotificationRead(notification_id=notification_id, user_id=current_user.id))
        db.commit()
    return {"ok": True, "id": notification_id}


@router.post("/notifications/read-all")
def mark_all_notifications_read(
    current_user: CurrentUser,
    db: DbSession,
) -> dict:
    now = datetime.now(timezone.utc)
    ids = db.scalars(
        select(AppNotification.id).where(
            or_(AppNotification.user_id == current_user.id, AppNotification.user_id.is_(None)),
            or_(AppNotification.expires_at.is_(None), AppNotification.expires_at > now),
        )
    ).all()
    if not ids:
        return {"ok": True, "marked": 0}
    already = set(
        db.scalars(
            select(AppNotificationRead.notification_id).where(
                AppNotificationRead.user_id == current_user.id,
                AppNotificationRead.notification_id.in_(ids),
            )
        ).all()
    )
    new_ids = [nid for nid in ids if nid not in already]
    for nid in new_ids:
        db.add(AppNotificationRead(notification_id=nid, user_id=current_user.id))
    db.commit()
    return {"ok": True, "marked": len(new_ids)}


@router.get("/admin/notifications")
def admin_list_notifications(
    _: CurrentAdmin,
    db: DbSession,
    limit: int = 50,
) -> dict:
    rows = db.scalars(
        select(AppNotification)
        .order_by(AppNotification.created_at.desc(), AppNotification.id.desc())
        .limit(min(max(limit, 1), 100))
    ).all()
    ids = [r.id for r in rows]
    read_counts: dict[int, int] = {}
    if ids:
        for nid, cnt in db.execute(
            select(AppNotificationRead.notification_id, func.count(AppNotificationRead.id))
            .where(AppNotificationRead.notification_id.in_(ids))
            .group_by(AppNotificationRead.notification_id)
        ).all():
            read_counts[int(nid)] = int(cnt)

    user_ids = {r.user_id for r in rows if r.user_id is not None}
    user_map: dict[int, str] = {}
    if user_ids:
        for u in db.scalars(select(User).where(User.id.in_(user_ids))).all():
            full = f"{u.first_name or ''} {u.last_name or ''}".strip()
            user_map[u.id] = full or u.username or u.phone or f"کاربر #{u.id}"

    return {
        "items": [
            {
                "id": r.id,
                "user_id": r.user_id,
                "target_label": "همه کاربران" if r.user_id is None else user_map.get(r.user_id, f"کاربر #{r.user_id}"),
                "title": r.title,
                "body": r.body,
                "kind": r.kind,
                "action_url": r.action_url,
                "action_label": r.action_label,
                "read_count": read_counts.get(r.id, 0),
                "created_at": r.created_at.isoformat() if r.created_at else None,
                "expires_at": r.expires_at.isoformat() if r.expires_at else None,
            }
            for r in rows
        ]
    }


@router.post("/admin/notifications")
def admin_send_notifications(
    payload: SendNotificationRequest,
    admin_user: CurrentAdmin,
    db: DbSession,
) -> dict:
    if not payload.broadcast and not payload.user_ids:
        raise HTTPException(422, detail="حداقل یک کاربر انتخاب کنید یا ارسال همگانی را فعال کنید.")

    action_url = (payload.action_url or "").strip() or None
    action_label = (payload.action_label or "").strip() or None
    if action_url and not (action_url.startswith("/") or action_url.startswith("https://") or action_url.startswith("http://")):
        raise HTTPException(422, detail="لینک اقدام باید با / یا https:// شروع شود.")

    expires_at = (
        datetime.now(timezone.utc) + timedelta(days=payload.expires_in_days)
        if payload.expires_in_days
        else None
    )

    created_ids: list[int] = []
    if payload.broadcast:
        row = AppNotification(
            user_id=None,
            title=payload.title.strip(),
            body=payload.body.strip(),
            kind=payload.kind,
            action_url=action_url,
            action_label=action_label,
            created_by_admin_id=admin_user.id,
            expires_at=expires_at,
        )
        db.add(row)
        db.flush()
        created_ids.append(row.id)
    else:
        valid_ids = list(
            db.scalars(select(User.id).where(User.id.in_(set(payload.user_ids)))).all()
        )
        if not valid_ids:
            raise HTTPException(404, detail="کاربر انتخاب‌شده پیدا نشد.")
        for uid in valid_ids:
            row = AppNotification(
                user_id=uid,
                title=payload.title.strip(),
                body=payload.body.strip(),
                kind=payload.kind,
                action_url=action_url,
                action_label=action_label,
                created_by_admin_id=admin_user.id,
                expires_at=expires_at,
            )
            db.add(row)
            db.flush()
            created_ids.append(row.id)

    db.commit()
    return {"ok": True, "created_count": len(created_ids), "ids": created_ids}


@router.delete("/admin/notifications/{notification_id}")
def admin_delete_notification(
    notification_id: int,
    _: CurrentAdmin,
    db: DbSession,
) -> dict:
    row = db.get(AppNotification, notification_id)
    if not row:
        raise HTTPException(404, detail="NOTIFICATION_NOT_FOUND")
    db.delete(row)
    db.commit()
    return {"ok": True, "id": notification_id}
