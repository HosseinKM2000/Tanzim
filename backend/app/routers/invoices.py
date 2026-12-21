import hashlib
import hmac
import time
from html import escape
from typing import Literal

from fastapi.responses import HTMLResponse
from ..config import settings
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import joinedload, selectinload

from ..deps import CurrentProductReader, DbSession, require_capability
from ..models import Invoice, InvoiceReturn, Store
from ..services.jalali_date import format_jalali_datetime
from ..services.invoice_service import invoice_record, invoice_return_record
from ..services.ocr_service import (
    OCR_MAX_PAGES,
    decode_invoice_image,
    get_sample_invoice_result,
    match_products_to_inventory,
    parse_ocr_text,
    read_invoice_images,
)
from ..services.store_authorization import StorePermission, effective_permissions
from ..services.store_service import active_store_context


router = APIRouter(prefix="/invoices", tags=["invoices"])


def _read_context(db: DbSession, user: CurrentProductReader):
    permissions = effective_permissions(active_store_context(db, user))
    if StorePermission.INVOICES_VIEW.value not in permissions:
        raise HTTPException(403, detail=f"PERMISSION_REQUIRED:{StorePermission.INVOICES_VIEW.value}")
    # Historical invoices remain readable after a downgrade. New posting,
    # cancellation, reports and output still require the current capability.
    return permissions


@router.get("")
def list_invoices(current_user: CurrentProductReader, db: DbSession) -> list[dict]:
    permissions = _read_context(db, current_user)
    rows = db.execute(
        select(Invoice)
        .options(
            selectinload(Invoice.lines),
            selectinload(Invoice.returns).selectinload(InvoiceReturn.lines),
        )
        .where(Invoice.store_id == current_user.store_id)
        .order_by(Invoice.posted_at.desc(), Invoice.id.desc())
    ).unique().scalars().all()
    show_purchase = StorePermission.PURCHASE_PRICE_VIEW.value in permissions
    return [invoice_record(row, include_purchase_prices=show_purchase) for row in rows]


@router.get("/{invoice_id}")
def get_invoice(invoice_id: int, current_user: CurrentProductReader, db: DbSession) -> dict:
    permissions = _read_context(db, current_user)
    row = db.execute(
        select(Invoice)
        .options(
            selectinload(Invoice.lines),
            selectinload(Invoice.returns).selectinload(InvoiceReturn.lines),
        )
        .where(Invoice.id == invoice_id, Invoice.store_id == current_user.store_id)
    ).unique().scalar_one_or_none()
    if row is None:
        raise HTTPException(404, detail="INVOICE_NOT_FOUND")
    return invoice_record(
        row,
        include_purchase_prices=StorePermission.PURCHASE_PRICE_VIEW.value in permissions,
    )


@router.get("/{invoice_id}/returns")
def list_invoice_returns(
    invoice_id: int, current_user: CurrentProductReader, db: DbSession
) -> list[dict]:
    _read_context(db, current_user)
    exists = db.scalar(select(Invoice.id).where(
        Invoice.id == invoice_id, Invoice.store_id == current_user.store_id
    ))
    if exists is None:
        raise HTTPException(404, detail="INVOICE_NOT_FOUND")
    rows = db.execute(
        select(InvoiceReturn)
        .options(selectinload(InvoiceReturn.lines))
        .where(
            InvoiceReturn.store_id == current_user.store_id,
            InvoiceReturn.invoice_id == invoice_id,
        )
        .order_by(InvoiceReturn.created_at, InvoiceReturn.id)
    ).unique().scalars().all()
    return [invoice_return_record(row) for row in rows]


class InvoiceOcrRequest(BaseModel):
    sample: bool = False
    image_base64: str | None = Field(default=None, max_length=12_000_000)
    image: str | None = Field(default=None, max_length=12_000_000)
    images_base64: list[str] | None = Field(default=None, max_length=OCR_MAX_PAGES)
    markdown: str | None = Field(default=None, max_length=100_000)
    currency_preference: str = "auto"
    currency: str | None = None
    invoice_type: Literal["purchase", "sale"] = "purchase"


@router.post("/ocr")
def process_invoice_ocr(
    payload: InvoiceOcrRequest,
    current_user: CurrentProductReader,
    db: DbSession,
) -> dict:
    permissions = _read_context(db, current_user)
    require_capability(db, current_user, f"invoices.{payload.invoice_type}")
    price = StorePermission.PURCHASE_PRICE_VIEW if payload.invoice_type == "purchase" else StorePermission.SALE_PRICE_VIEW
    if StorePermission.INVOICES_POST.value not in permissions or price.value not in permissions:
        raise HTTPException(403, detail="INVOICE_SCAN_PERMISSION_REQUIRED")
    if payload.sample and StorePermission.PURCHASE_PRICE_VIEW.value not in permissions:
        raise HTTPException(403, detail="INVOICE_SAMPLE_PERMISSION_REQUIRED")
    if payload.sample:
        return get_sample_invoice_result(db, current_user.store_id)

    raw_images = list(payload.images_base64 or [])
    if not raw_images and (payload.image_base64 or payload.image):
        raw_images = [payload.image_base64 or payload.image or ""]
    if any(len(item) > 12_000_000 for item in raw_images):
        raise HTTPException(413, detail="OCR_IMAGE_TOO_LARGE")
    currency_pref = payload.currency or payload.currency_preference
    image_bytes = b""
    duration_ms = 0

    if payload.markdown:
        parsed = parse_ocr_text(payload.markdown, currency_preference=currency_pref, invoice_type=payload.invoice_type)
    elif raw_images:
        try:
            images = [decode_invoice_image(item) for item in raw_images[:OCR_MAX_PAGES]]
        except ValueError as exc:
            code = str(exc)
            status = 413 if code == "OCR_IMAGE_TOO_LARGE" else 422 if "FORMAT" in code else 400
            detail = "تصویر باید JPEG، PNG یا WebP باشد." if "FORMAT" in code else code
            raise HTTPException(status, detail=detail) from None
        image_bytes = images[0]
        try:
            from ..services.logging_service import notify_ocr_started
            notify_ocr_started(
                db,
                store_id=current_user.store_id,
                user_id=current_user.id,
                phone=current_user.phone,
                invoice_type=payload.invoice_type,
                currency_pref=currency_pref,
            )
            started_ocr = time.perf_counter()
            parsed = read_invoice_images(images, invoice_type=payload.invoice_type, currency_preference=currency_pref)
            duration_ms = round((time.perf_counter() - started_ocr) * 1000)
        except TimeoutError:
            raise HTTPException(504, detail="خواندن تصویر بیش از حد طول کشید. لطفاً دوباره تلاش کنید.") from None
        except RuntimeError as exc:
            try:
                from ..services.logging_service import send_shagerd_telegram_alert
                send_shagerd_telegram_alert(
                    event_type="error",
                    title="خطا در اسکن OCR فاکتور",
                    fields={
                        "کاربر": current_user.username,
                        "فروشگاه": f"#{current_user.store_id}",
                        "مدل": settings.AI_VISION_MODEL,
                        "خطا": str(exc)[:200],
                    },
                    level="warn",
                    db=db,
                    user_id=current_user.id,
                    store_id=current_user.store_id,
                    path="/api/invoices/ocr",
                    status_code=502,
                )
            except Exception:
                pass
            raise HTTPException(502, detail="خواندن تصویر ممکن نشد؛ دوباره تلاش کنید.") from None
    else:
        raise HTTPException(400, detail="IMAGE_OR_SAMPLE_REQUIRED")
    parsed["lines"] = match_products_to_inventory(
        db, current_user.store_id, parsed.get("lines", []), invoice_type=payload.invoice_type
    )
    if image_bytes:
        try:
            from ..services.logging_service import notify_ocr_completed, record_app_log
            notify_ocr_completed(
                db,
                store_id=current_user.store_id,
                user_id=current_user.id,
                phone=current_user.phone,
                invoice_type=payload.invoice_type,
                parsed=parsed,
                duration_sec=duration_ms / 1000.0,
                image_bytes=image_bytes,
            )
            is_free_model = "free" in settings.AI_VISION_MODEL.lower() or "dongi" in settings.DONGI_OCR_URL.lower()
            record_app_log(
                db,
                level="info",
                source="dongigpt",
                event="ocr.processed",
                message=f"پردازش موفق فاکتور ({len(parsed.get('lines', []))} قلم)",
                user_id=current_user.id,
                store_id=current_user.store_id,
                path="/api/invoices/ocr",
                status_code=200,
                details={
                    "model": settings.AI_VISION_MODEL,
                    "engine": "dongi-ocr",
                    "input_bytes": len(image_bytes),
                    "lines_count": len(parsed.get("lines", [])),
                    "duration_ms": duration_ms,
                    "estimated_cost_usd": 0.0 if is_free_model else 0.001,
                    "estimated_cost_toman": 0 if is_free_model else 70,
                    "tier": "free" if is_free_model else "paid",
                },
                notify_telegram=False,
            )
            from ..services.logging_service import send_shagerd_telegram_alert
            send_shagerd_telegram_alert(
                event_type="inventory",
                title="اسکن هوشمند فاکتور (OCR)",
                fields={
                    "کاربر": current_user.username,
                    "فروشگاه": f"#{current_user.store_id}",
                    "تعداد اقلام": len(parsed.get("lines", [])),
                    "مدل": settings.AI_VISION_MODEL,
                    "زمان پردازش": f"{duration_ms}ms",
                },
                db=db,
                user_id=current_user.id,
                store_id=current_user.store_id,
                path="/api/invoices/ocr",
                status_code=200,
            )
        except Exception:
            pass
    return parsed


def _share_signature(store_id: int, invoice_id: int, expires: int) -> str:
    message = f"customer-invoice:v1:{store_id}:{invoice_id}:{expires}".encode()
    return hmac.new(settings.SECRET_KEY.encode(), message, hashlib.sha256).hexdigest()


@router.post("/{invoice_id}/share")
def share_invoice(invoice_id: int, current_user: CurrentProductReader, db: DbSession):
    permissions = _read_context(db, current_user)
    row = db.scalar(select(Invoice).where(Invoice.id == invoice_id, Invoice.store_id == current_user.store_id))
    if row is None:
        raise HTTPException(404)
    require_capability(db, current_user, f"invoices.{row.invoice_type}")
    price = StorePermission.PURCHASE_PRICE_VIEW if row.invoice_type == "purchase" else StorePermission.SALE_PRICE_VIEW
    if price.value not in permissions:
        raise HTTPException(403)
    expires = int(time.time()) + 7 * 86400
    signature = _share_signature(row.store_id, row.id, expires)
    return {"path": f"/api/invoices/shared/{row.store_id}/{row.id}/{expires}/{signature}"}


@router.get("/shared/{store_id}/{invoice_id}/{expires}/{signature}", response_class=HTMLResponse)
def customer_invoice(store_id: int, invoice_id: int, expires: int, signature: str, db: DbSession, receipt: bool = False):
    if expires < time.time() or not hmac.compare_digest(signature.encode(), _share_signature(store_id, invoice_id, expires).encode()):
        raise HTTPException(404)
    row = db.scalar(select(Invoice).where(Invoice.store_id == store_id, Invoice.id == invoice_id))
    if row is None:
        raise HTTPException(404)
    store = db.get(Store, store_id)
    rows = "".join(f"<tr><td>{escape(line.product_name)}</td><td>{line.quantity:,} {escape(line.unit)}</td>"
                   f"<td>{line.unit_price:,}</td><td>{line.line_total:,}</td></tr>" for line in row.lines)
    label = "فاکتور فروش" if row.invoice_type == "sale" else "فاکتور خرید"
    if receipt:
        label = "رسید خرید کالا" if row.invoice_type == "purchase" else "رسید فروش کالا"
    status = "باطل‌شده" if row.status == "cancelled" else "نهایی"
    html = f"""<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>{label}</title><style>body{{font:16px/1.8 Tahoma,sans-serif;max-width:820px;margin:3em auto;padding:1em;color:#282338}}
    table{{border-collapse:collapse;width:100%}}th,td{{text-align:right;border-bottom:1px solid #ccc;padding:.5em}}</style>
    <h1>{label} · {status}</h1><h2>{escape(store.name)} — {escape(row.title)}</h2>
    <p>طرف حساب: {escape(row.counterparty or "—")} · تاریخ: {format_jalali_datetime(row.posted_at)} · شناسه: {row.id}</p>
    <table><thead><tr><th>کالا</th><th>تعداد</th><th>قیمت واحد</th><th>مبلغ</th></tr></thead><tbody>{rows}</tbody></table>
    <p>جمع کل: <strong>{row.total_amount:,} تومان</strong></p></html>"""
    return HTMLResponse(html, headers={"Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer",
                                       "X-Robots-Tag": "noindex, nofollow", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"})
