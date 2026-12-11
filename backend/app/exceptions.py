import logging
from pathlib import Path
import traceback

from fastapi import Request
from fastapi.responses import JSONResponse

from .config import settings
from .services.logging_service import send_telewhat_alert


logger = logging.getLogger("tanzim.api")


async def global_exception_handler(request: Request, exc: Exception):
    request_id = getattr(request.state, "request_id", "unavailable")
    frames = traceback.extract_tb(exc.__traceback__) if exc.__traceback__ else []
    frame = frames[-1] if frames else None
    location = f"{Path(frame.filename).name}:{frame.lineno}:{frame.name}" if frame else "unavailable"
    trace_tail = " -> ".join(f"{Path(f.filename).name}:{f.lineno}:{f.name}" for f in frames[-3:]) or "unavailable"
    orig = getattr(exc, "orig", None)
    detail_msg = (str(orig) if orig is not None else str(exc)).replace("\n", " ").strip()[:500]
    logger.error(
        "Unhandled API error request_id=%s method=%s path=%s error_type=%s location=%s detail=%s trace=%s",
        request_id,
        request.method,
        request.url.path,
        type(exc).__name__,
        location,
        detail_msg,
        trace_tail,
    )
    send_telewhat_alert(
        level="critical",
        source="backend",
        event="unhandled_exception",
        message=f"{request.method} {request.url.path} -> {type(exc).__name__} @ {location} | {detail_msg[:260]}",
        request_id=request_id,
        path=request.url.path,
        status_code=500,
    )
    try:
        from .services.logging_service import send_shagerd_telegram_alert
        send_shagerd_telegram_alert(
            event_type="error",
            title="🚨 خطای داخلی سرور (500)",
            fields={
                "مسیر": f"{request.method} {request.url.path}",
                "شناسه درخواست": request_id,
                "نوع خطا": type(exc).__name__,
                "پیام": str(exc)[:300],
                "مکان": f"{Path(frame.filename).name}:{frame.lineno}" if frame else "-",
            },
            level="error",
            dedupe=True,
        )
    except Exception:
        pass
    return JSONResponse(
        status_code=500,
        content={
            "detail": "خطای داخلی سرور",
            "request_id": request_id,
        },
        headers={
            "X-Request-ID": request_id,
            "X-Tanzim-Build": settings.APP_BUILD_ID,
            "X-Tanzim-Schema": settings.DATABASE_SCHEMA_VERSION,
        },
    )
