"""Public hint so the web app can notice an older Android shell."""
import json
import os
from pathlib import Path

from fastapi import APIRouter, Request

router = APIRouter(tags=["android"])
ANDROID_PACKAGE = "ir.tanzimapp.android"


def load_published_android_version() -> dict:
    configured = os.environ.get("TANZIM_ANDROID_VERSION_PATH", "/soft/tanzimapp.ir/android/version.json")
    path = Path(configured)
    if not path.is_file():
        return {}
    try:
        parsed = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


@router.get("/android-shell")
def android_shell(request: Request) -> dict:
    published = load_published_android_version()
    package = request.headers.get("x-requested-with") or ""
    return {
        "package": package,
        "in_android_shell": package == ANDROID_PACKAGE,
        "versionCode": published.get("versionCode") or 0,
        "versionName": published.get("versionName") or "",
        "apkUrl": published.get("apkUrl") or "https://tanzimapp.ir/android/tanzim.apk",
        "releaseNotes": published.get("releaseNotes") or "",
        "force": bool(published.get("force")),
    }
