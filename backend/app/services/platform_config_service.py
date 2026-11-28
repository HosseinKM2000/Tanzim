from __future__ import annotations

import json
import logging
from typing import Any
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import settings
from ..models import PlatformSetting

logger = logging.getLogger("tanzim.platform_config")

DEFAULT_PLATFORM_CONFIG = {
    "otp_enabled": False,
    "registration_enabled": True,
    "telewhat_alerts_enabled": True,
    "telewhat_target": "-1004353847525",
    "telewhat_relay_url": "http://127.0.0.1:8100/api/send",
    "maintenance_mode": False,
}


def get_platform_setting(db: Session, key: str, default: Any = None) -> Any:
    try:
        row = db.scalar(select(PlatformSetting).where(PlatformSetting.key == key))
        if row is not None:
            return json.loads(row.value_json)
    except Exception as exc:
        logger.debug("Failed to read platform setting %s: %s", key, exc)
    return DEFAULT_PLATFORM_CONFIG.get(key, default)


def set_platform_setting(db: Session, key: str, value: Any) -> None:
    value_json = json.dumps(value, ensure_ascii=False)
    row = db.scalar(select(PlatformSetting).where(PlatformSetting.key == key))
    if row is None:
        row = PlatformSetting(key=key, value_json=value_json)
        db.add(row)
    else:
        row.value_json = value_json
    db.commit()


def get_platform_config(db: Session) -> dict[str, Any]:
    config = dict(DEFAULT_PLATFORM_CONFIG)
    try:
        rows = list(db.scalars(select(PlatformSetting)))
        for r in rows:
            try:
                config[r.key] = json.loads(r.value_json)
            except Exception:
                pass
    except Exception as exc:
        logger.debug("Platform config fallback: %s", exc)
    return config


def update_platform_config(db: Session, updates: dict[str, Any]) -> dict[str, Any]:
    for key, value in updates.items():
        if key in DEFAULT_PLATFORM_CONFIG:
            value_json = json.dumps(value, ensure_ascii=False)
            row = db.scalar(select(PlatformSetting).where(PlatformSetting.key == key))
            if row is None:
                row = PlatformSetting(key=key, value_json=value_json)
                db.add(row)
            else:
                row.value_json = value_json
    db.commit()
    return get_platform_config(db)
