import json
import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import StoreActivity, User
from .store_service import active_store_context


SENSITIVE_KEYS = frozenset({
    "password", "hashed_password", "password_hash", "access_token", "refresh_token", "token",
    "authorization", "cookie", "set_cookie", "secret", "client_secret", "temporary_password",
    "api_key",
})


def _key(value: str) -> str:
    return "_".join(part for part in "".join(
        character.lower() if character.isalnum() else " " for character in value
    ).split())


def _sensitive_key(value: str) -> bool:
    compact = _key(value).replace("_", "")
    return any(key.replace("_", "") in compact for key in SENSITIVE_KEYS)


def _redact(value: Any) -> Any:
    if isinstance(value, dict):
        return {key: _redact(item) for key, item in value.items() if not _sensitive_key(key)}
    if isinstance(value, list):
        return [_redact(item) for item in value]
    return value


def _safe(value: dict[str, Any] | None) -> str | None:
    if value is None:
        return None
    return json.dumps(_redact(value), default=str)


def record_store_activity(
    db: Session,
    actor: User,
    *,
    action: str,
    target_entity: str,
    target_id: str | int | None = None,
    operation_id: str | None = None,
    before: dict[str, Any] | None = None,
    after: dict[str, Any] | None = None,
    outcome: str = "applied",
    client_occurred_at: datetime | None = None,
) -> StoreActivity:
    context = active_store_context(db, actor)
    effective_op_id = operation_id or str(uuid.uuid4())
    existing = (
        db.scalar(
            select(StoreActivity).where(
                StoreActivity.store_id == context.store.id,
                StoreActivity.actor_user_id == actor.id,
                StoreActivity.operation_id == effective_op_id,
            )
        )
        if operation_id is not None
        else None
    )
    if existing is not None:
        existing.target_entity = target_entity
        existing.target_id = str(target_id) if target_id is not None else None
        existing.action = action
        existing.before_json = _safe(before)
        existing.after_json = _safe(after)
        existing.outcome = outcome
        if client_occurred_at is not None:
            existing.client_occurred_at = client_occurred_at
        return existing

    item = StoreActivity(
        store_id=context.store.id,
        actor_user_id=actor.id,
        actor_membership_id=context.membership.id,
        actor_display_name=" ".join(part for part in (actor.first_name, actor.last_name) if part).strip() or actor.username,
        actor_role_name="مالک" if context.is_owner else (context.membership.role.name if context.membership.role else ""),
        operation_id=effective_op_id,
        target_entity=target_entity,
        target_id=str(target_id) if target_id is not None else None,
        action=action,
        before_json=_safe(before),
        after_json=_safe(after),
        outcome=outcome,
        client_occurred_at=client_occurred_at,
    )
    db.add(item)
    return item

