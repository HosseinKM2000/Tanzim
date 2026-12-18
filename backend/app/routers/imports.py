import json
import time
import uuid
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from ..config import settings
from ..deps import CurrentProductReader, DbSession, require_capability
from ..services.ocr_service import OCR_MAX_PAGES, decode_invoice_image, match_products_to_inventory, read_invoice_images
from ..services.store_authorization import StorePermission, effective_permissions
from ..services.store_service import active_store_context


router = APIRouter(prefix="/imports", tags=["imports"])


class ProductOcrRequest(BaseModel):
    image_base64: str | None = Field(default=None, max_length=12_000_000)
    images_base64: list[str] | None = Field(default=None, max_length=OCR_MAX_PAGES)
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

    encoded_images = list(payload.images_base64 or [])
    if payload.image_base64:
        encoded_images.insert(0, payload.image_base64)
    if not encoded_images:
        raise HTTPException(400, detail="IMAGE_REQUIRED")
    if any(len(item) > 12_000_000 for item in encoded_images):
        raise HTTPException(413, detail="OCR_IMAGE_TOO_LARGE")
    try:
        images = [decode_invoice_image(item) for item in encoded_images[:OCR_MAX_PAGES]]
    except ValueError as exc:
        raise HTTPException(413 if str(exc) == "OCR_IMAGE_TOO_LARGE" else 422 if "FORMAT" in str(exc) else 400, detail=str(exc)) from None
    image_bytes = images[0]
    try:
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
        parsed = read_invoice_images(images, invoice_type=payload.invoice_type, currency_preference=payload.currency_preference)
        elapsed = time.perf_counter() - t0
    except TimeoutError:
        raise HTTPException(504, detail="خواندن تصویر بیش از حد طول کشید. لطفاً دوباره تلاش کنید.") from None
    except RuntimeError:
        raise HTTPException(502, detail="OCR_PROVIDER_UNAVAILABLE") from None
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
                        "page_count": len(images),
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
