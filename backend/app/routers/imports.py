import base64
import json
import time
import uuid
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from ..config import settings
from ..deps import CurrentProductReader, DbSession, require_capability
from ..services.ocr_service import match_products_to_inventory, parse_ocr_text, request_dongi_ocr
from ..services.store_authorization import StorePermission, effective_permissions
from ..services.store_service import active_store_context


router = APIRouter(prefix="/imports", tags=["imports"])


class ProductOcrRequest(BaseModel):
    image_base64: str = Field(min_length=16, max_length=8_400_000)
    currency_preference: str = Field(default="auto", pattern="^(auto|toman|rial)$")
    invoice_type: Literal["purchase", "sale"] = "purchase"


@router.post("/ocr")
def process_product_import_ocr(
    payload: ProductOcrRequest,
    current_user: CurrentProductReader,
    db: DbSession,
) -> dict:
    permissions = effective_permissions(active_store_context(db, current_user))
    if StorePermission.IMPORT_USE.value not in permissions:
        raise HTTPException(403, detail=f"PERMISSION_REQUIRED:{StorePermission.IMPORT_USE.value}")
    require_capability(db, current_user, "import.xlsx")
    if not settings.DONGI_OCR_TOKEN:
        raise HTTPException(503, detail="OCR_PROVIDER_NOT_CONFIGURED")

    encoded = payload.image_base64.split(",", 1)[-1]
    try:
        image_bytes = base64.b64decode(encoded, validate=True)
    except Exception:
        raise HTTPException(400, detail="INVALID_BASE64_IMAGE") from None
    if len(image_bytes) > 6 * 1024 * 1024:
        raise HTTPException(413, detail="OCR_IMAGE_TOO_LARGE")
    if not (
        image_bytes.startswith(b"\xff\xd8\xff")
        or image_bytes.startswith(b"\x89PNG\r\n\x1a\n")
        or (image_bytes.startswith(b"RIFF") and image_bytes[8:12] == b"WEBP")
    ):
        raise HTTPException(422, detail="OCR_IMAGE_FORMAT_UNSUPPORTED")
    try:
        import time
        from ..services.logging_service import notify_ocr_completed, notify_ocr_started

        notify_ocr_started(
            db,
            store_id=current_user.store_id,
            user_id=current_user.id,
            phone=current_user.phone,
            invoice_type=payload.invoice_type,
            currency_pref=payload.currency_preference,
        )
        t0 = time.perf_counter()
        raw_text = request_dongi_ocr(image_bytes, invoice_type=payload.invoice_type)
        elapsed = time.perf_counter() - t0
    except RuntimeError:
        raise HTTPException(502, detail="OCR_PROVIDER_UNAVAILABLE") from None

    parsed = parse_ocr_text(raw_text, currency_preference=payload.currency_preference)
    parsed["lines"] = match_products_to_inventory(
        db, current_user.store_id, parsed.get("lines", []), invoice_type=payload.invoice_type
    )
    if settings.ENVIRONMENT != "test":
        try:
            now_utc = datetime.now(timezone.utc)
            ext = "png" if image_bytes.startswith(b"\x89PNG\r\n\x1a\n") else ("webp" if image_bytes.startswith(b"RIFF") else "jpg")
            archive_dir = settings.UPLOAD_DIR / "ocr_invoices" / now_utc.strftime("%Y-%m-%d")
            archive_dir.mkdir(parents=True, exist_ok=True)
            stem = f"store_{current_user.store_id}_{now_utc.strftime('%H%M%S')}_{uuid.uuid4().hex[:8]}"
            (archive_dir / f"{stem}.{ext}").write_bytes(image_bytes)
            (archive_dir / f"{stem}.json").write_text(
                json.dumps(
                    {
                        "store_id": current_user.store_id,
                        "user_id": current_user.id,
                        "phone": current_user.phone,
                        "invoice_type": payload.invoice_type,
                        "currency_preference": payload.currency_preference,
                        "duration_sec": round(elapsed, 3),
                        "raw_text": raw_text,
                        "parsed": parsed,
                    },
                    ensure_ascii=False,
                    indent=2,
                ),
                encoding="utf-8",
            )
        except Exception:
            pass
    try:
        notify_ocr_completed(
            db,
            store_id=current_user.store_id,
            user_id=current_user.id,
            phone=current_user.phone,
            invoice_type=payload.invoice_type,
            parsed=parsed,
            duration_sec=elapsed,
            image_bytes=image_bytes,
        )
    except Exception:
        pass
    return parsed


@router.get("/ocr/draft/{draft_id}")
def get_ocr_draft(
    draft_id: str,
    current_user: CurrentProductReader,
    db: DbSession,
) -> dict:
    import re
    permissions = effective_permissions(active_store_context(db, current_user))
    if StorePermission.IMPORT_USE.value not in permissions:
        raise HTTPException(403, detail=f"PERMISSION_REQUIRED:{StorePermission.IMPORT_USE.value}")
    if not re.fullmatch(r"[A-Za-z0-9_-]{4,64}", draft_id):
        raise HTTPException(400, detail="INVALID_DRAFT_ID")
    draft_path = settings.UPLOAD_DIR / "ocr_drafts" / f"store_{current_user.store_id}_{draft_id}.json"
    if not draft_path.is_file():
        raise HTTPException(404, detail="OCR_DRAFT_NOT_FOUND")
    return json.loads(draft_path.read_text(encoding="utf-8"))
