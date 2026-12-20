from __future__ import annotations

import json

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from ..config import settings
from ..models import WebPushSubscription


def configured() -> bool:
    return bool(settings.WEB_PUSH_VAPID_PUBLIC_KEY and settings.WEB_PUSH_VAPID_PRIVATE_KEY)


def send_notification(
    db: Session,
    *,
    user_ids: list[int] | None,
    title: str,
    body: str,
    action_url: str | None,
    notification_id: int | None = None,
) -> dict[str, int]:
    if not configured():
        return {"sent": 0, "failed": 0, "removed": 0}

    from pywebpush import WebPushException, webpush

    query = select(WebPushSubscription)
    if user_ids is not None:
        query = query.where(WebPushSubscription.user_id.in_(user_ids))
    subscriptions = list(db.scalars(query))
    payload = json.dumps({
        "title": title,
        "body": body,
        "url": action_url or "/",
        "notificationId": notification_id,
        "tag": f"tanzim-notification-{notification_id}" if notification_id else "tanzim-notification",
    }, ensure_ascii=False)
    sent = failed = removed = 0
    for subscription in subscriptions:
        try:
            webpush(
                subscription_info={
                    "endpoint": subscription.endpoint,
                    "keys": {"p256dh": subscription.p256dh, "auth": subscription.auth},
                },
                data=payload,
                vapid_private_key=settings.WEB_PUSH_VAPID_PRIVATE_KEY,
                vapid_claims={"sub": settings.WEB_PUSH_VAPID_SUBJECT},
                timeout=8,
            )
            sent += 1
        except WebPushException as error:
            status_code = getattr(getattr(error, "response", None), "status_code", None)
            if status_code in {404, 410}:
                db.delete(subscription)
                removed += 1
            else:
                failed += 1
        except Exception:
            failed += 1
    if removed:
        db.commit()
    return {"sent": sent, "failed": failed, "removed": removed}
