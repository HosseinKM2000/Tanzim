from __future__ import annotations

import logging
from typing import Any

from fastapi import Request
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload, selectinload

from ..models import (
    Category,
    Counterparty,
    InventoryItem,
    Invoice,
    Label,
    ProductBarcode,
    ProductSku,
    Store,
    StoreMembership,
    User,
)
from .central_logger_service import format_fa_number
from .logging_service import send_shagerd_telegram_alert

logger = logging.getLogger("tanzim.activity_log")

_MOVEMENT_KIND_FA: dict[str, str] = {
    "receive": "ورود به انبار",
    "issue": "خروج از انبار",
    "correction": "اصلاح موجودی",
    "reversal": "برگشت عملیات",
}

_SCAN_SOURCE_FA: dict[str, str] = {
    "camera": "دوربین",
    "hardware": "بارکدخوان",
    "manual": "دستی",
}

_COUNTERPARTY_KIND_FA: dict[str, str] = {
    "person": "شخص حقیقی",
    "organization": "شرکت / فروشگاه",
    "customer": "مشتری",
    "supplier": "تأمین‌کننده",
    "both": "مشتری و تأمین‌کننده",
}


def _money_unit(price_unit: str | None) -> tuple[int, str]:
    if str(price_unit or "").upper() == "RIAL":
        return 10, "ریال"
    return 1, "تومان"


def format_money(amount_toman: int | None, price_unit: str | None = "TOMAN") -> str:
    if amount_toman is None:
        return "نامشخص"
    mult, unit = _money_unit(price_unit)
    return f"{format_fa_number(int(amount_toman) * mult)} {unit}"


def _clean_text(value: Any, max_len: int = 80) -> str:
    text = " ".join(str(value or "").split()).strip()
    if len(text) > max_len:
        return text[: max_len - 1] + "…"
    return text


def _request_meta(request: Request | None) -> tuple[str | None, str | None]:
    if request is None:
        return None, None
    ip = request.client.host if request.client else None
    ua = request.headers.get("user-agent")
    return ip, ua


def resolve_store_and_actor(db: Session, current_user: User) -> dict[str, Any]:
    store_id = getattr(current_user, "store_id", None) or getattr(current_user, "active_store_id", None)
    store = db.get(Store, store_id) if store_id else None
    store_name = store.name if store and store.name else (f"فروشگاه #{store_id}" if store_id else "-")
    phone = getattr(current_user, "phone", None)
    store_label = f"{store_name} ({phone})" if phone else store_name
    price_unit = getattr(store, "price_display_unit", "TOMAN") if store else "TOMAN"

    actor_name = " ".join(
        p for p in (getattr(current_user, "first_name", None), getattr(current_user, "last_name", None)) if p
    ).strip() or getattr(current_user, "username", None) or f"کاربر #{current_user.id}"

    role_label = "مالک"
    is_owner = True
    membership_id = getattr(current_user, "membership_id", None)
    if membership_id:
        membership = db.get(StoreMembership, membership_id)
        if membership is not None:
            is_owner = bool(membership.is_owner)
            if not is_owner:
                role_label = membership.role.name if membership.role and membership.role.name else "همکار"
    elif store is not None and store.owner_user_id != current_user.id:
        is_owner = False
        role_label = "همکار"

    return {
        "store_id": store_id,
        "store_label": store_label,
        "price_unit": price_unit,
        "actor_label": f"{actor_name} ({role_label})",
        "is_owner": is_owner,
    }


def _category_name(db: Session, category_id: int | None) -> str | None:
    if not category_id:
        return None
    cat = db.get(Category, category_id)
    return cat.name if cat and cat.name else None


def _product_name_by_id(db: Session, store_id: int | None, product_id: int | None) -> str | None:
    if not store_id or not product_id:
        return None
    item = db.scalar(
        select(InventoryItem)
        .options(joinedload(InventoryItem.catalog_product))
        .where(InventoryItem.id == product_id, InventoryItem.store_id == store_id)
    )
    if item is None:
        return None
    return _resolve_item_name(item)


def _resolve_item_name(item: InventoryItem) -> str:
    if item.custom_label and item.custom_label.strip():
        return item.custom_label.strip()
    if item.catalog_product and item.catalog_product.name and item.catalog_product.name.strip():
        return item.catalog_product.name.strip()
    return f"کالای #{item.id}"


def snapshot_product(db: Session, item: InventoryItem | None) -> dict[str, Any] | None:
    if item is None:
        return None
    cat_name = _category_name(db, item.category_id)
    labels: list[str] = []
    try:
        labels = sorted(lbl.name for lbl in (item.labels or []) if getattr(lbl, "name", None))
    except Exception:
        labels = []
    return {
        "id": item.id,
        "name": _resolve_item_name(item),
        "quantity": int(item.quantity or 0),
        "sale_price": item.sale_price,
        "purchase_price": item.purchase_price,
        "category_id": item.category_id,
        "category_name": cat_name,
        "low_stock_threshold": int(item.low_stock_threshold or 0),
        "low_stock_alert": bool(item.low_stock_alert),
        "is_hidden": bool(item.is_hidden),
        "note": (item.note or "").strip() or None,
        "is_packaged": bool(getattr(item, "effective_is_packaged", False)),
        "pack_size": getattr(item, "effective_pack_size", None),
        "has_image": bool(item.image_url or item.media_asset_id),
        "image_ref": item.media_asset_id or item.image_url,
        "labels": labels,
    }


def snapshot_product_by_id(db: Session, store_id: int, product_id: int) -> dict[str, Any] | None:
    item = db.scalar(
        select(InventoryItem)
        .options(joinedload(InventoryItem.catalog_product), selectinload(InventoryItem.labels))
        .where(InventoryItem.id == product_id, InventoryItem.store_id == store_id)
    )
    return snapshot_product(db, item)


def snapshot_category(category: Category | None) -> dict[str, Any] | None:
    if category is None:
        return None
    return {
        "id": category.id,
        "name": category.name,
        "description": (category.description or "").strip() or None,
        "is_active": bool(category.is_active),
    }


def snapshot_label(label: Label | None) -> dict[str, Any] | None:
    if label is None:
        return None
    return {"id": label.id, "name": label.name}


def snapshot_barcode(db: Session, barcode: ProductBarcode | None) -> dict[str, Any] | None:
    if barcode is None:
        return None
    return {
        "id": barcode.id,
        "product_id": barcode.product_id,
        "product_name": _product_name_by_id(db, barcode.store_id, barcode.product_id),
        "value": barcode.value,
        "symbology": barcode.symbology,
        "meaning": barcode.meaning,
        "scan_quantity": barcode.scan_quantity,
        "is_active": bool(barcode.is_active),
    }


def snapshot_sku(db: Session, sku: ProductSku | None) -> dict[str, Any] | None:
    if sku is None:
        return None
    return {
        "id": sku.id,
        "product_id": sku.product_id,
        "product_name": _product_name_by_id(db, sku.store_id, sku.product_id),
        "raw_value": sku.raw_value,
        "source": sku.source,
        "status": sku.status,
    }


def snapshot_counterparty(row: Counterparty | None) -> dict[str, Any] | None:
    if row is None:
        return None
    raw_note = getattr(row, "notes", None) or getattr(row, "note", None)
    return {
        "id": row.id,
        "name": row.name,
        "kind": row.kind,
        "phone": (getattr(row, "phone", None) or "").strip() or None,
        "note": (str(raw_note).strip() if raw_note else None) or None,
    }


def snapshot_invoice(invoice: Invoice | None) -> dict[str, Any] | None:
    if invoice is None:
        return None
    return {
        "id": invoice.id,
        "invoice_type": invoice.invoice_type,
        "title": invoice.title,
        "invoice_number": invoice.invoice_number,
        "document_code": invoice.document_code,
        "counterparty": invoice.counterparty,
        "status": invoice.status,
        "total_amount": invoice.total_amount,
        "lines_count": len(invoice.lines or []),
    }


def format_product_diffs(
    before: dict[str, Any] | None,
    after: dict[str, Any] | None,
    *,
    price_unit: str = "TOMAN",
) -> list[str]:
    if not before or not after:
        return []
    diffs: list[str] = []

    b_name = before.get("name")
    a_name = after.get("name")
    if b_name and a_name and b_name != a_name:
        diffs.append(f"نام: «{_clean_text(b_name, 45)}» ← «{_clean_text(a_name, 45)}»")

    b_qty = before.get("quantity")
    a_qty = after.get("quantity")
    if b_qty is not None and a_qty is not None and int(b_qty) != int(a_qty):
        delta = int(a_qty) - int(b_qty)
        sign = "+" if delta > 0 else "−"
        diffs.append(
            f"موجودی: {format_fa_number(b_qty)} ← {format_fa_number(a_qty)} ({sign}{format_fa_number(abs(delta))})"
        )

    b_sale = before.get("sale_price")
    a_sale = after.get("sale_price")
    if b_sale != a_sale:
        if b_sale is None and a_sale is not None:
            diffs.append(f"قیمت فروش: ثبت {format_money(a_sale, price_unit)}")
        elif a_sale is None:
            diffs.append(f"قیمت فروش: {format_money(b_sale, price_unit)} ← حذف شد")
        else:
            diffs.append(f"قیمت فروش: {format_money(b_sale, price_unit)} ← {format_money(a_sale, price_unit)}")

    b_buy = before.get("purchase_price")
    a_buy = after.get("purchase_price")
    if b_buy != a_buy:
        if b_buy is None and a_buy is not None:
            diffs.append(f"قیمت خرید: ثبت {format_money(a_buy, price_unit)}")
        elif a_buy is None:
            diffs.append(f"قیمت خرید: {format_money(b_buy, price_unit)} ← حذف شد")
        else:
            diffs.append(f"قیمت خرید: {format_money(b_buy, price_unit)} ← {format_money(a_buy, price_unit)}")

    if before.get("category_id") != after.get("category_id"):
        b_cat = before.get("category_name") or "بدون دسته"
        a_cat = after.get("category_name") or "بدون دسته"
        diffs.append(f"دسته‌بندی: «{_clean_text(b_cat, 35)}» ← «{_clean_text(a_cat, 35)}»")

    if before.get("low_stock_alert") != after.get("low_stock_alert"):
        diffs.append(f"هشدار کمبود: {'فعال شد' if after.get('low_stock_alert') else 'غیرفعال شد'}")

    if before.get("low_stock_threshold") != after.get("low_stock_threshold"):
        diffs.append(
            f"حد هشدار: {format_fa_number(before.get('low_stock_threshold') or 0)} ← {format_fa_number(after.get('low_stock_threshold') or 0)}"
        )

    if before.get("is_hidden") != after.get("is_hidden"):
        diffs.append("وضعیت نمایش: مخفی شد" if after.get("is_hidden") else "وضعیت نمایش: بازگردانی شد")

    if before.get("is_packaged") != after.get("is_packaged") or before.get("pack_size") != after.get("pack_size"):
        if after.get("is_packaged"):
            diffs.append(f"بسته‌بندی: کارتن/بسته {format_fa_number(after.get('pack_size') or 1)} عددی")
        else:
            diffs.append("بسته‌بندی: تکی")

    if before.get("image_ref") != after.get("image_ref"):
        if after.get("has_image"):
            diffs.append("تصویر کالا: به‌روزرسانی شد" if before.get("has_image") else "تصویر کالا: افزوده شد")
        elif before.get("has_image"):
            diffs.append("تصویر کالا: حذف شد")

    if (before.get("labels") or []) != (after.get("labels") or []):
        after_lbls = "، ".join(after.get("labels") or []) or "بدون برچسب"
        diffs.append(f"برچسب‌ها: {_clean_text(after_lbls, 50)}")

    if (before.get("note") or None) != (after.get("note") or None):
        if after.get("note"):
            diffs.append(f"یادداشت: «{_clean_text(after.get('note'), 45)}»")
        else:
            diffs.append("یادداشت: حذف شد")

    return diffs


def _base_fields(ctx: dict[str, Any]) -> dict[str, Any]:
    fields: dict[str, Any] = {"فروشگاه": ctx["store_label"]}
    if not ctx["is_owner"]:
        fields["انجام‌دهنده"] = ctx["actor_label"]
    return fields


def _format_invoice_lines_block(lines: list[dict[str, Any]], *, price_unit: str, limit: int = 8) -> str:
    formatted: list[str] = []
    for ln in lines[:limit]:
        nm = _clean_text(ln.get("product_name") or f"کالای #{ln.get('product_id') or '-'}", 38)
        qty = format_fa_number(ln.get("quantity") or 0)
        raw_unit = str(ln.get("unit") or "عدد").strip()
        unit_fa = "بسته" if raw_unit in {"pack", "بسته"} else "عدد"
        up = ln.get("unit_price")
        lt = ln.get("line_total")
        parts = [f"• {nm} — {qty} {unit_fa}"]
        if up is not None:
            parts.append(f"× {format_money(up, price_unit)}")
        if lt is not None:
            parts.append(f"= {format_money(lt, price_unit)}")
        bq = ln.get("before_quantity")
        aq = ln.get("after_quantity")
        if bq is not None and aq is not None:
            parts.append(f"(موجودی: {format_fa_number(bq)}←{format_fa_number(aq)})")
        formatted.append(" ".join(parts))
    if len(lines) > limit:
        formatted.append(f"… و {format_fa_number(len(lines) - limit)} قلم دیگر")
    return "\n".join(formatted)


def emit_sync_batch_activity_alerts(
    db: Session,
    current_user: User,
    *,
    applied_entries: list[dict[str, Any]],
    ip_address: str | None = None,
    user_agent: str | None = None,
) -> None:
    """Emit structured, human-readable Persian alerts for all applied operations in /api/sync/batch."""
    if not applied_entries:
        return

    ctx = resolve_store_and_actor(db, current_user)
    price_unit = ctx["price_unit"]
    store_id = ctx["store_id"]

    invoice_entries = [e for e in applied_entries if e["op"].entity == "invoice"]
    product_creates = [e for e in applied_entries if e["op"].entity == "product" and e["op"].operation == "CREATE"]
    product_updates = [e for e in applied_entries if e["op"].entity == "product" and e["op"].operation == "UPDATE"]
    product_deletes = [e for e in applied_entries if e["op"].entity == "product" and e["op"].operation == "DELETE"]
    movement_entries = [e for e in applied_entries if e["op"].entity == "inventory_movement"]
    category_entries = [e for e in applied_entries if e["op"].entity == "category"]
    label_entries = [e for e in applied_entries if e["op"].entity == "label"]
    id_entries = [e for e in applied_entries if e["op"].entity in {"barcode", "product_sku"}]

    # 1) Invoices (POST / RETURN / CANCEL)
    for entry in invoice_entries[:5]:
        op = entry["op"]
        res = entry["result"]
        action = entry.get("action") or ""
        raw_rec = res.record if isinstance(res.record, dict) else {}
        rec = raw_rec["invoice"] if isinstance(raw_rec.get("invoice"), dict) else raw_rec
        ret_obj = raw_rec["return"] if isinstance(raw_rec.get("return"), dict) else None
        payload = op.payload or {}
        before_inv = entry.get("before") or {}

        inv_type = str(rec.get("invoice_type") or before_inv.get("invoice_type") or payload.get("invoice_type") or "sale")
        inv_type_fa = "خرید" if inv_type == "purchase" else "فروش"
        counterparty = rec.get("counterparty") or before_inv.get("counterparty") or payload.get("counterparty") or "-"
        inv_ref = (
            rec.get("invoice_number")
            or rec.get("document_code")
            or rec.get("title")
            or before_inv.get("title")
            or payload.get("title")
            or f"#{op.entity_id}"
        )
        total_amt = rec.get("total_amount")
        if total_amt is None:
            total_amt = before_inv.get("total_amount")

        fields = _base_fields(ctx)
        if action == "invoice.returned" or payload.get("action") == "return":
            ev_type = "purchase" if inv_type == "purchase" else "sale"
            title = f"↩️ مرجوعی فاکتور {inv_type_fa} ثبت شد"
            fields["📋 فاکتور"] = _clean_text(inv_ref, 70)
            if counterparty and counterparty != "-":
                fields["🏢 طرف حساب"] = _clean_text(counterparty, 60)
            returns = rec.get("returns") if isinstance(rec.get("returns"), list) else []
            matched_ret = ret_obj or next((r for r in returns if r.get("operation_id") == op.operation_id), None)
            if matched_ret is None and returns:
                matched_ret = returns[-1]
            ret_lines = (matched_ret.get("lines") if isinstance(matched_ret, dict) else None) or []
            fields["📦 اقلام مرجوعی"] = f"{format_fa_number(len(ret_lines))} قلم"
            if ret_lines:
                ret_bullets = []
                for rl in ret_lines[:8]:
                    nm = _clean_text(rl.get("product_name") or f"کالای #{rl.get('product_id')}", 38)
                    q = format_fa_number(rl.get("quantity") or 0)
                    bq = rl.get("before_quantity")
                    aq = rl.get("after_quantity")
                    stock_txt = f" (موجودی: {format_fa_number(bq)}←{format_fa_number(aq)})" if bq is not None and aq is not None else ""
                    ret_bullets.append(f"• {nm} — {q} عدد{stock_txt}")
                if len(ret_lines) > 8:
                    ret_bullets.append(f"… و {format_fa_number(len(ret_lines) - 8)} قلم دیگر")
                fields["📝 جزئیات مرجوعی"] = "\n" + "\n".join(ret_bullets)
            reason = (matched_ret.get("reason") if isinstance(matched_ret, dict) else None) or payload.get("reason")
            if reason:
                fields["💬 دلیل"] = _clean_text(reason, 120)
        elif action == "invoice.cancelled" or op.operation == "CANCEL":
            ev_type = "admin"
            title = f"🗑️ ابطال فاکتور {inv_type_fa}"
            fields["📋 فاکتور"] = _clean_text(inv_ref, 70)
            if counterparty and counterparty != "-":
                fields["🏢 طرف حساب"] = _clean_text(counterparty, 60)
            if total_amt is not None:
                fields["💰 مبلغ فاکتور"] = format_money(int(total_amt), price_unit)
            lines_list = rec.get("lines") if isinstance(rec.get("lines"), list) else []
            if lines_list:
                fields["📦 تعداد اقلام"] = f"{format_fa_number(len(lines_list))} قلم"
            reason = payload.get("reason") or payload.get("note")
            if reason:
                fields["💬 دلیل ابطال"] = _clean_text(reason, 120)
        else:
            ev_type = "purchase" if inv_type == "purchase" else "sale"
            title = "📥 فاکتور خرید در انبار ثبت شد" if inv_type == "purchase" else "🛒 فاکتور فروش ثبت شد"
            lines_list = rec.get("lines") if isinstance(rec.get("lines"), list) else (payload.get("lines") or [])
            fields["🏢 طرف حساب"] = _clean_text(counterparty, 60)
            fields["📋 شماره/عنوان فاکتور"] = _clean_text(inv_ref, 70)
            fields["📦 تعداد اقلام"] = f"{format_fa_number(len(lines_list))} قلم"
            if total_amt is not None:
                fields["💵 مبلغ کل فاکتور"] = format_money(int(total_amt), price_unit)
            if lines_list:
                fields["📝 اقلام فاکتور"] = "\n" + _format_invoice_lines_block(lines_list, price_unit=price_unit)

        send_shagerd_telegram_alert(
            event_type=ev_type,
            title=title,
            fields=fields,
            db=db,
            user_id=current_user.id,
            store_id=store_id,
            path="/api/sync/batch",
            status_code=200,
            ip_address=ip_address,
            user_agent=user_agent,
            dedupe=False,
        )
    if len(invoice_entries) > 5:
        extra = len(invoice_entries) - 5
        fields = _base_fields(ctx)
        fields["📋 سایر فاکتورهای این همگام‌سازی"] = f"{format_fa_number(extra)} فاکتور دیگر نیز ثبت/به‌روزرسانی شد"
        send_shagerd_telegram_alert(
            event_type="sale",
            title="📑 خلاصه سایر فاکتورهای همگام‌سازی",
            fields=fields,
            db=db,
            user_id=current_user.id,
            store_id=store_id,
            path="/api/sync/batch",
            status_code=200,
            ip_address=ip_address,
            user_agent=user_agent,
            dedupe=False,
        )

    # 2) Product CREATES
    if 1 <= len(product_creates) <= 3:
        for entry in product_creates:
            op = entry["op"]
            p = op.payload or {}
            after = entry.get("after") or {}
            prod_name = (
                after.get("name")
                or p.get("custom_label")
                or p.get("name")
                or (p.get("catalog_product") or {}).get("name")
                or f"کالای #{op.entity_id}"
            )
            qty = after.get("quantity", p.get("quantity", 0))
            sale_p = after.get("sale_price", p.get("sale_price", p.get("price")))
            buy_p = after.get("purchase_price", p.get("purchase_price"))
            cat_name = after.get("category_name")

            fields = _base_fields(ctx)
            fields["📦 نام کالا"] = _clean_text(prod_name, 80)
            if cat_name:
                fields["🗂️ دسته‌بندی"] = _clean_text(cat_name, 50)
            fields["🔢 موجودی"] = f"{format_fa_number(qty)} عدد"
            if buy_p is not None:
                fields["💵 قیمت خرید"] = format_money(int(buy_p), price_unit)
            if sale_p is not None:
                fields["💰 قیمت فروش"] = format_money(int(sale_p), price_unit)
            initial_sku = p.get("initial_sku")
            if isinstance(initial_sku, dict) and initial_sku.get("value"):
                fields["🔖 کد کالا (SKU)"] = _clean_text(initial_sku.get("value"), 40)
            send_shagerd_telegram_alert(
                event_type="inventory",
                title="📦 کالای جدید در انبار ثبت شد",
                fields=fields,
                db=db,
                user_id=current_user.id,
                store_id=store_id,
                path="/api/sync/batch",
                status_code=200,
                ip_address=ip_address,
                user_agent=user_agent,
                dedupe=False,
            )
    elif len(product_creates) > 3:
        bullets = []
        for entry in product_creates[:10]:
            after = entry.get("after") or {}
            p = entry["op"].payload or {}
            nm = _clean_text(
                after.get("name")
                or p.get("custom_label")
                or p.get("name")
                or (p.get("catalog_product") or {}).get("name")
                or f"کالای #{entry['op'].entity_id}",
                42,
            )
            qty = after.get("quantity", p.get("quantity", 0))
            sale_p = after.get("sale_price", p.get("sale_price", p.get("price")))
            price_part = f" | فروش: {format_money(int(sale_p), price_unit)}" if sale_p is not None else ""
            bullets.append(f"• {nm} — {format_fa_number(qty)} عدد{price_part}")
        if len(product_creates) > 10:
            bullets.append(f"… و {format_fa_number(len(product_creates) - 10)} کالای دیگر")
        fields = _base_fields(ctx)
        fields["🔢 تعداد کالاهای جدید"] = f"{format_fa_number(len(product_creates))} کالا"
        fields["📝 فهرست کالاها"] = "\n" + "\n".join(bullets)
        send_shagerd_telegram_alert(
            event_type="inventory",
            title="📦 ثبت گروهی کالا در انبار",
            fields=fields,
            db=db,
            user_id=current_user.id,
            store_id=store_id,
            path="/api/sync/batch",
            status_code=200,
            ip_address=ip_address,
            user_agent=user_agent,
            dedupe=False,
        )

    # 3) Product UPDATES (with exact before -> after diffs!)
    if len(product_updates) == 1:
        entry = product_updates[0]
        before = entry.get("before") or {}
        after = entry.get("after") or {}
        nm = after.get("name") or before.get("name") or f"کالای #{entry['op'].entity_id}"
        diffs = format_product_diffs(before, after, price_unit=price_unit)
        fields = _base_fields(ctx)
        fields["📦 نام کالا"] = _clean_text(nm, 80)
        if diffs:
            fields["📝 تغییرات"] = "\n" + "\n".join(f"• {d}" for d in diffs)
        else:
            fields["📝 تغییرات"] = "ذخیره اطلاعات کالا"
        send_shagerd_telegram_alert(
            event_type="inventory",
            title="✏️ ویرایش کالا در انبار",
            fields=fields,
            db=db,
            user_id=current_user.id,
            store_id=store_id,
            path="/api/sync/batch",
            status_code=200,
            ip_address=ip_address,
            user_agent=user_agent,
            dedupe=False,
        )
    elif len(product_updates) > 1:
        bullets = []
        for entry in product_updates[:10]:
            before = entry.get("before") or {}
            after = entry.get("after") or {}
            nm = _clean_text(after.get("name") or before.get("name") or f"کالای #{entry['op'].entity_id}", 38)
            diffs = format_product_diffs(before, after, price_unit=price_unit)
            diff_text = " | ".join(diffs[:3]) if diffs else "ذخیره اطلاعات"
            bullets.append(f"• {nm}: {diff_text}")
        if len(product_updates) > 10:
            bullets.append(f"… و {format_fa_number(len(product_updates) - 10)} کالای دیگر")
        fields = _base_fields(ctx)
        fields["🔢 تعداد کالاهای ویرایش‌شده"] = f"{format_fa_number(len(product_updates))} کالا"
        fields["📝 جزئیات تغییرات"] = "\n" + "\n".join(bullets)
        send_shagerd_telegram_alert(
            event_type="inventory",
            title="✏️ ویرایش گروهی کالاها در انبار",
            fields=fields,
            db=db,
            user_id=current_user.id,
            store_id=store_id,
            path="/api/sync/batch",
            status_code=200,
            ip_address=ip_address,
            user_agent=user_agent,
            dedupe=False,
        )

    # 4) Product DELETES (with pre-delete item name & stock!)
    if len(product_deletes) == 1:
        entry = product_deletes[0]
        before = entry.get("before") or {}
        nm = before.get("name") or f"کالای #{entry['op'].entity_id}"
        fields = _base_fields(ctx)
        fields["📦 نام کالا"] = _clean_text(nm, 80)
        if before.get("quantity") is not None:
            fields["🔢 موجودی قبلی"] = f"{format_fa_number(before['quantity'])} عدد"
        if before.get("sale_price") is not None:
            fields["💰 قیمت فروش قبلی"] = format_money(int(before["sale_price"]), price_unit)
        send_shagerd_telegram_alert(
            event_type="inventory",
            title="🗑️ حذف کالا از انبار",
            fields=fields,
            db=db,
            user_id=current_user.id,
            store_id=store_id,
            path="/api/sync/batch",
            status_code=200,
            ip_address=ip_address,
            user_agent=user_agent,
            dedupe=False,
        )
    elif len(product_deletes) > 1:
        bullets = []
        for entry in product_deletes[:10]:
            before = entry.get("before") or {}
            nm = _clean_text(before.get("name") or f"کالای #{entry['op'].entity_id}", 42)
            qty_txt = f" (موجودی قبلی: {format_fa_number(before['quantity'])})" if before.get("quantity") is not None else ""
            bullets.append(f"• {nm}{qty_txt}")
        if len(product_deletes) > 10:
            bullets.append(f"… و {format_fa_number(len(product_deletes) - 10)} کالای دیگر")
        fields = _base_fields(ctx)
        fields["🔢 تعداد کالاهای حذف‌شده"] = f"{format_fa_number(len(product_deletes))} کالا"
        fields["📝 کالاهای حذف‌شده"] = "\n" + "\n".join(bullets)
        send_shagerd_telegram_alert(
            event_type="inventory",
            title="🗑️ حذف گروهی کالاها از انبار",
            fields=fields,
            db=db,
            user_id=current_user.id,
            store_id=store_id,
            path="/api/sync/batch",
            status_code=200,
            ip_address=ip_address,
            user_agent=user_agent,
            dedupe=False,
        )

    # 5) Inventory Movements (barcode scan / stock adjustment)
    if movement_entries:
        bullets = []
        for entry in movement_entries[:10]:
            rec = entry["result"].record if isinstance(entry["result"].record, dict) else {}
            mv = rec.get("movement") if isinstance(rec.get("movement"), dict) else {}
            prod = rec.get("product") if isinstance(rec.get("product"), dict) else {}
            p = entry["op"].payload or {}
            nm = _clean_text(
                prod.get("custom_label")
                or prod.get("name")
                or _product_name_by_id(db, store_id, mv.get("product_id") or p.get("product_id"))
                or f"کالای #{mv.get('product_id') or p.get('product_id')}",
                38,
            )
            kind = str(mv.get("kind") or p.get("kind") or "correction")
            kind_fa = _MOVEMENT_KIND_FA.get(kind, kind)
            delta = int(mv.get("delta") or p.get("delta") or 0)
            sign = "+" if delta > 0 else "−"
            bq = mv.get("before_quantity")
            aq = mv.get("after_quantity")
            qty_txt = (
                f"{format_fa_number(bq)} ← {format_fa_number(aq)} ({sign}{format_fa_number(abs(delta))})"
                if bq is not None and aq is not None
                else f"{sign}{format_fa_number(abs(delta))}"
            )
            bc = mv.get("barcode_value") or p.get("barcode_value")
            src = _SCAN_SOURCE_FA.get(str(mv.get("scan_source") or p.get("scan_source") or ""), "")
            extra = f" | بارکد: {bc}" if bc else ""
            if src:
                extra += f" ({src})"
            bullets.append(f"• {nm} — {kind_fa}: {qty_txt}{extra}")
        if len(movement_entries) > 10:
            bullets.append(f"… و {format_fa_number(len(movement_entries) - 10)} حرکت دیگر")
        fields = _base_fields(ctx)
        fields["🔢 تعداد عملیات"] = f"{format_fa_number(len(movement_entries))} مورد"
        fields["📝 جزئیات حرکت موجودی"] = "\n" + "\n".join(bullets)
        send_shagerd_telegram_alert(
            event_type="inventory",
            title="📊 ثبت حرکت موجودی انبار",
            fields=fields,
            db=db,
            user_id=current_user.id,
            store_id=store_id,
            path="/api/sync/batch",
            status_code=200,
            ip_address=ip_address,
            user_agent=user_agent,
            dedupe=False,
        )

    # 6) Categories
    if category_entries:
        bullets = []
        for entry in category_entries[:10]:
            op = entry["op"]
            before = entry.get("before") or {}
            after = entry.get("after") or {}
            p = op.payload or {}
            if op.operation == "CREATE":
                nm = _clean_text(after.get("name") or p.get("name") or f"#{op.entity_id}", 50)
                bullets.append(f"• ایجاد دسته‌بندی «{nm}»")
            elif op.operation == "DELETE":
                nm = _clean_text(before.get("name") or f"#{op.entity_id}", 50)
                bullets.append(f"• حذف/غیرفعال‌سازی دسته‌بندی «{nm}»")
            else:
                b_nm = before.get("name")
                a_nm = after.get("name") or p.get("name") or b_nm or f"#{op.entity_id}"
                if b_nm and a_nm and b_nm != a_nm:
                    bullets.append(f"• تغییر نام دسته‌بندی: «{_clean_text(b_nm, 35)}» ← «{_clean_text(a_nm, 35)}»")
                else:
                    bullets.append(f"• ویرایش دسته‌بندی «{_clean_text(a_nm, 50)}»")
        if len(category_entries) > 10:
            bullets.append(f"… و {format_fa_number(len(category_entries) - 10)} مورد دیگر")
        fields = _base_fields(ctx)
        fields["📝 عملیات دسته‌بندی"] = "\n" + "\n".join(bullets)
        send_shagerd_telegram_alert(
            event_type="inventory",
            title="🗂️ مدیریت دسته‌بندی‌ها",
            fields=fields,
            db=db,
            user_id=current_user.id,
            store_id=store_id,
            path="/api/sync/batch",
            status_code=200,
            ip_address=ip_address,
            user_agent=user_agent,
            dedupe=False,
        )

    # 7) Labels
    if label_entries:
        bullets = []
        for entry in label_entries[:10]:
            op = entry["op"]
            before = entry.get("before") or {}
            after = entry.get("after") or {}
            p = op.payload or {}
            if op.operation == "CREATE":
                nm = _clean_text(after.get("name") or p.get("name") or f"#{op.entity_id}", 50)
                bullets.append(f"• ایجاد برچسب «{nm}»")
            elif op.operation == "DELETE":
                nm = _clean_text(before.get("name") or f"#{op.entity_id}", 50)
                bullets.append(f"• حذف برچسب «{nm}»")
            else:
                b_nm = before.get("name")
                a_nm = after.get("name") or p.get("name") or b_nm or f"#{op.entity_id}"
                if b_nm and a_nm and b_nm != a_nm:
                    bullets.append(f"• ویرایش برچسب: «{_clean_text(b_nm, 35)}» ← «{_clean_text(a_nm, 35)}»")
                else:
                    bullets.append(f"• ویرایش برچسب «{_clean_text(a_nm, 50)}»")
        if len(label_entries) > 10:
            bullets.append(f"… و {format_fa_number(len(label_entries) - 10)} مورد دیگر")
        fields = _base_fields(ctx)
        fields["📝 عملیات برچسب"] = "\n" + "\n".join(bullets)
        send_shagerd_telegram_alert(
            event_type="inventory",
            title="🏷️ مدیریت برچسب‌ها",
            fields=fields,
            db=db,
            user_id=current_user.id,
            store_id=store_id,
            path="/api/sync/batch",
            status_code=200,
            ip_address=ip_address,
            user_agent=user_agent,
            dedupe=False,
        )

    # 8) Barcodes & SKUs
    if id_entries:
        bullets = []
        for entry in id_entries[:10]:
            op = entry["op"]
            before = entry.get("before") or {}
            after = entry.get("after") or {}
            p = op.payload or {}
            if op.entity == "barcode":
                val = after.get("value") or before.get("value") or p.get("value") or f"#{op.entity_id}"
                prod_nm = (
                    after.get("product_name")
                    or before.get("product_name")
                    or _product_name_by_id(db, store_id, p.get("product_id"))
                    or "-"
                )
                verb = "ثبت بارکد" if op.operation == "CREATE" else ("حذف بارکد" if op.operation == "DELETE" else "ویرایش بارکد")
                bullets.append(f"• {verb} «{val}» برای «{_clean_text(prod_nm, 40)}»")
            else:
                if op.operation == "UPDATE" and isinstance(after.get("replacement"), dict):
                    old_v = (after.get("retired") or {}).get("raw_value") or before.get("raw_value") or "-"
                    new_v = (after.get("replacement") or {}).get("raw_value") or "-"
                    prod_nm = before.get("product_name") or _product_name_by_id(db, store_id, (after.get("replacement") or {}).get("product_id")) or "-"
                    bullets.append(f"• جایگزینی کد کالا برای «{_clean_text(prod_nm, 40)}»: «{old_v}» ← «{new_v}»")
                else:
                    val = after.get("raw_value") or before.get("raw_value") or p.get("raw_value") or p.get("value") or f"#{op.entity_id}"
                    prod_nm = (
                        after.get("product_name")
                        or before.get("product_name")
                        or _product_name_by_id(db, store_id, after.get("product_id") or p.get("product_id"))
                        or "-"
                    )
                    verb = "ثبت کد کالا (SKU)" if op.operation == "CREATE" else "بازنشانی کد کالا (SKU)"
                    bullets.append(f"• {verb} «{val}» برای «{_clean_text(prod_nm, 40)}»")
        if len(id_entries) > 10:
            bullets.append(f"… و {format_fa_number(len(id_entries) - 10)} مورد دیگر")
        fields = _base_fields(ctx)
        fields["📝 جزئیات"] = "\n" + "\n".join(bullets)
        send_shagerd_telegram_alert(
            event_type="inventory",
            title="🔖 مدیریت بارکد و کد کالا (SKU)",
            fields=fields,
            db=db,
            user_id=current_user.id,
            store_id=store_id,
            path="/api/sync/batch",
            status_code=200,
            ip_address=ip_address,
            user_agent=user_agent,
            dedupe=False,
        )


# ---------- Direct REST endpoint logging helpers ----------

def log_product_created(
    db: Session,
    current_user: User,
    item: InventoryItem,
    *,
    path: str,
    request: Request | None = None,
) -> None:
    try:
        ctx = resolve_store_and_actor(db, current_user)
        snap = snapshot_product(db, item) or {}
        price_unit = ctx["price_unit"]
        ip, ua = _request_meta(request)
        fields = _base_fields(ctx)
        fields["📦 نام کالا"] = _clean_text(snap.get("name") or f"کالای #{item.id}", 80)
        if snap.get("category_name"):
            fields["🗂️ دسته‌بندی"] = _clean_text(snap["category_name"], 50)
        fields["🔢 موجودی"] = f"{format_fa_number(snap.get('quantity', 0))} عدد"
        if snap.get("purchase_price") is not None:
            fields["💵 قیمت خرید"] = format_money(int(snap["purchase_price"]), price_unit)
        if snap.get("sale_price") is not None:
            fields["💰 قیمت فروش"] = format_money(int(snap["sale_price"]), price_unit)
        send_shagerd_telegram_alert(
            event_type="inventory",
            title="📦 کالای جدید در انبار ثبت شد",
            fields=fields,
            db=db,
            user_id=current_user.id,
            store_id=ctx["store_id"],
            path=path,
            status_code=201,
            ip_address=ip,
            user_agent=ua,
            dedupe=False,
        )
    except Exception:
        logger.exception("Failed to log direct product creation")


def log_product_updated(
    db: Session,
    current_user: User,
    before: dict[str, Any] | None,
    item: InventoryItem,
    *,
    path: str,
    request: Request | None = None,
    title: str = "✏️ ویرایش کالا در انبار",
) -> None:
    try:
        ctx = resolve_store_and_actor(db, current_user)
        after = snapshot_product(db, item) or {}
        diffs = format_product_diffs(before, after, price_unit=ctx["price_unit"])
        ip, ua = _request_meta(request)
        fields = _base_fields(ctx)
        fields["📦 نام کالا"] = _clean_text(after.get("name") or (before or {}).get("name") or f"کالای #{item.id}", 80)
        fields["📝 تغییرات"] = ("\n" + "\n".join(f"• {d}" for d in diffs)) if diffs else "ذخیره اطلاعات کالا"
        send_shagerd_telegram_alert(
            event_type="inventory",
            title=title,
            fields=fields,
            db=db,
            user_id=current_user.id,
            store_id=ctx["store_id"],
            path=path,
            status_code=200,
            ip_address=ip,
            user_agent=ua,
            dedupe=False,
        )
    except Exception:
        logger.exception("Failed to log direct product update")


def log_product_deleted(
    db: Session,
    current_user: User,
    before: dict[str, Any] | None,
    *,
    path: str,
    request: Request | None = None,
    permanent: bool = False,
) -> None:
    try:
        ctx = resolve_store_and_actor(db, current_user)
        snap = before or {}
        ip, ua = _request_meta(request)
        fields = _base_fields(ctx)
        fields["📦 نام کالا"] = _clean_text(snap.get("name") or "-", 80)
        if snap.get("quantity") is not None:
            fields["🔢 موجودی قبلی"] = f"{format_fa_number(snap['quantity'])} عدد"
        if snap.get("sale_price") is not None:
            fields["💰 قیمت فروش قبلی"] = format_money(int(snap["sale_price"]), ctx["price_unit"])
        send_shagerd_telegram_alert(
            event_type="inventory",
            title="🗑️ حذف دائمی کالا از انبار" if permanent else "🗑️ حذف کالا از انبار",
            fields=fields,
            db=db,
            user_id=current_user.id,
            store_id=ctx["store_id"],
            path=path,
            status_code=204,
            ip_address=ip,
            user_agent=ua,
            dedupe=False,
        )
    except Exception:
        logger.exception("Failed to log direct product deletion")


def log_inventory_transaction(
    db: Session,
    current_user: User,
    item: InventoryItem,
    *,
    tx_type: str,
    quantity: int,
    before_quantity: int,
    after_quantity: int,
    note: str | None,
    path: str,
    request: Request | None = None,
) -> None:
    try:
        ctx = resolve_store_and_actor(db, current_user)
        ip, ua = _request_meta(request)
        is_in = tx_type == "stock_in"
        sign = "+" if is_in else "−"
        fields = _base_fields(ctx)
        fields["📦 نام کالا"] = _clean_text(_resolve_item_name(item), 80)
        fields["📊 نوع تراکنش"] = "ورود به انبار" if is_in else "خروج از انبار"
        fields["🔢 تغییر موجودی"] = (
            f"{format_fa_number(before_quantity)} ← {format_fa_number(after_quantity)} "
            f"({sign}{format_fa_number(quantity)})"
        )
        if note and note.strip():
            fields["💬 یادداشت"] = _clean_text(note, 100)
        send_shagerd_telegram_alert(
            event_type="inventory",
            title="📥 افزایش موجودی کالا" if is_in else "📤 کاهش موجودی کالا",
            fields=fields,
            db=db,
            user_id=current_user.id,
            store_id=ctx["store_id"],
            path=path,
            status_code=200,
            ip_address=ip,
            user_agent=ua,
            dedupe=False,
        )
    except Exception:
        logger.exception("Failed to log inventory transaction")


def log_category_event(
    db: Session,
    current_user: User,
    action: str,
    *,
    before: dict[str, Any] | None = None,
    after: dict[str, Any] | None = None,
    path: str,
    request: Request | None = None,
) -> None:
    try:
        ctx = resolve_store_and_actor(db, current_user)
        ip, ua = _request_meta(request)
        fields = _base_fields(ctx)
        if action == "create":
            title = "🗂️ ایجاد دسته‌بندی جدید"
            fields["🗂️ نام دسته‌بندی"] = _clean_text((after or {}).get("name") or "-", 60)
            if (after or {}).get("description"):
                fields["💬 توضیحات"] = _clean_text(after["description"], 100)
        elif action == "delete":
            title = "🗑️ حذف دسته‌بندی"
            fields["🗂️ نام دسته‌بندی"] = _clean_text((before or {}).get("name") or "-", 60)
        else:
            title = "✏️ ویرایش دسته‌بندی"
            b_nm = (before or {}).get("name")
            a_nm = (after or {}).get("name")
            if b_nm and a_nm and b_nm != a_nm:
                fields["🗂️ تغییر نام"] = f"«{_clean_text(b_nm, 40)}» ← «{_clean_text(a_nm, 40)}»"
            else:
                fields["🗂️ نام دسته‌بندی"] = _clean_text(a_nm or b_nm or "-", 60)
            if (before or {}).get("is_active") != (after or {}).get("is_active"):
                fields["وضعیت"] = "فعال شد" if (after or {}).get("is_active") else "غیرفعال شد"
        send_shagerd_telegram_alert(
            event_type="inventory",
            title=title,
            fields=fields,
            db=db,
            user_id=current_user.id,
            store_id=ctx["store_id"],
            path=path,
            status_code=200,
            ip_address=ip,
            user_agent=ua,
            dedupe=False,
        )
    except Exception:
        logger.exception("Failed to log category event")


def log_counterparty_event(
    db: Session,
    current_user: User,
    action: str,
    *,
    before: dict[str, Any] | None = None,
    after: dict[str, Any] | None = None,
    path: str,
    request: Request | None = None,
) -> None:
    try:
        ctx = resolve_store_and_actor(db, current_user)
        ip, ua = _request_meta(request)
        fields = _base_fields(ctx)
        if action == "create":
            title = "👤 ثبت طرف حساب جدید"
            kind_fa = _COUNTERPARTY_KIND_FA.get(str((after or {}).get("kind") or ""), str((after or {}).get("kind") or "-"))
            fields["🏢 نام طرف حساب"] = _clean_text((after or {}).get("name") or "-", 60)
            fields["🏷️ نوع"] = kind_fa
            if (after or {}).get("phone"):
                fields["📞 شماره تماس"] = _clean_text(after["phone"], 30)
        elif action == "delete":
            title = "🗑️ حذف طرف حساب"
            fields["🏢 نام طرف حساب"] = _clean_text((before or {}).get("name") or "-", 60)
        else:
            title = "✏️ ویرایش طرف حساب"
            b = before or {}
            a = after or {}
            diffs: list[str] = []
            if b.get("name") != a.get("name"):
                diffs.append(f"نام: «{_clean_text(b.get('name'), 35)}» ← «{_clean_text(a.get('name'), 35)}»")
            if b.get("kind") != a.get("kind"):
                diffs.append(
                    f"نوع: {_COUNTERPARTY_KIND_FA.get(str(b.get('kind')), str(b.get('kind')))} ← {_COUNTERPARTY_KIND_FA.get(str(a.get('kind')), str(a.get('kind')))}"
                )
            if b.get("phone") != a.get("phone"):
                diffs.append(f"تلفن: {b.get('phone') or '-'} ← {a.get('phone') or '-'}")
            if b.get("note") != a.get("note"):
                diffs.append("یادداشت ویرایش شد")
            fields["🏢 نام طرف حساب"] = _clean_text(a.get("name") or b.get("name") or "-", 60)
            if diffs:
                fields["📝 تغییرات"] = "\n" + "\n".join(f"• {d}" for d in diffs)
        send_shagerd_telegram_alert(
            event_type="inventory",
            title=title,
            fields=fields,
            db=db,
            user_id=current_user.id,
            store_id=ctx["store_id"],
            path=path,
            status_code=200,
            ip_address=ip,
            user_agent=ua,
            dedupe=False,
        )
    except Exception:
        logger.exception("Failed to log counterparty event")


def log_operational_event(
    db: Session,
    current_user: User,
    *,
    event_type: str,
    title: str,
    extra_fields: dict[str, Any],
    path: str,
    status_code: int = 200,
    request: Request | None = None,
) -> None:
    """Generic safe Persian operational alert helper for settings, personnel, SKU, profile, exports."""
    try:
        ctx = resolve_store_and_actor(db, current_user)
        ip, ua = _request_meta(request)
        fields = _base_fields(ctx)
        fields.update(extra_fields)
        send_shagerd_telegram_alert(
            event_type=event_type,
            title=title,
            fields=fields,
            db=db,
            user_id=current_user.id,
            store_id=ctx["store_id"],
            path=path,
            status_code=status_code,
            ip_address=ip,
            user_agent=ua,
            dedupe=False,
        )
    except Exception:
        logger.exception("Failed to log operational event title=%s", title)
