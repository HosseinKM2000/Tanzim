import hashlib
import json
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload, selectinload

from ..models import (
    InventoryItem,
    InventoryMovement,
    InventoryTransaction,
    Invoice,
    InvoiceLine,
    Counterparty,
    SyncChange,
    User,
)
from ..inventory_policy import validate_product_quantity
from .inventory_projection import inventory_record
from .store_service import active_store_context


def _movement_operation(command_id: str, product_id: int, phase: str) -> str:
    return hashlib.sha256(f"invoice:{command_id}:{product_id}:{phase}".encode()).hexdigest()


def _product_record(item: InventoryItem) -> dict[str, Any]:
    return {
        "id": item.id,
        "quantity": item.quantity,
        "version": item.version,
        "status": item.status,
        "updated_at": item.updated_at,
    }


def _invoice_record(invoice: Invoice, *, include_purchase_prices: bool = True) -> dict[str, Any]:
    lines = []
    for line in invoice.lines:
        value = {
            "id": line.id,
            "product_id": line.product_id,
            "product_name": line.product_name,
            "quantity": line.quantity,
            "unit": line.unit,
            "pack_size": line.pack_size,
            "base_quantity": line.base_quantity,
            "unit_price": line.unit_price,
            "line_total": line.line_total,
            "before_quantity": line.before_quantity,
            "after_quantity": line.after_quantity,
            "returned_base_quantity": line.returned_base_quantity,
        }
        if invoice.invoice_type == "purchase" and not include_purchase_prices:
            value["unit_price"] = None
            value["line_total"] = None
        lines.append(value)
    return {
        "id": invoice.id,
        "invoice_type": invoice.invoice_type,
        "title": invoice.title,
        "counterparty_id": invoice.counterparty_id,
        "counterparty": invoice.counterparty,
        "status": invoice.status,
        "total_amount": invoice.total_amount if include_purchase_prices or invoice.invoice_type == "sale" else None,
        "invoice_date": invoice.invoice_date,
        "invoice_number": invoice.invoice_number,
        "document_code": invoice.document_code,
        "actor_user_id": invoice.actor_user_id,
        "actor_membership_id": invoice.actor_membership_id,
        "post_operation_id": invoice.post_operation_id,
        "cancel_operation_id": invoice.cancel_operation_id,
        "posted_at": invoice.posted_at,
        "cancelled_at": invoice.cancelled_at,
        "lines": lines,
    }


def invoice_record(invoice: Invoice, *, include_purchase_prices: bool = True) -> dict[str, Any]:
    return _invoice_record(invoice, include_purchase_prices=include_purchase_prices)


def _validated_lines(payload: dict[str, Any]) -> list[dict[str, int | str | None]]:
    raw_lines = payload.get("lines")
    if not isinstance(raw_lines, list) or not 1 <= len(raw_lines) <= 100:
        raise ValueError("INVOICE_LINES_INVALID")
    consolidated: dict[int, dict[str, int | str | None]] = {}
    for raw in raw_lines:
        if not isinstance(raw, dict):
            raise ValueError("INVOICE_LINE_INVALID")
        product_id = raw.get("product_id")
        quantity = raw.get("quantity")
        unit_price = raw.get("unit_price")
        unit = raw.get("unit", "unit")
        pack_size = raw.get("pack_size")
        if isinstance(product_id, bool) or not isinstance(product_id, int):
            raise ValueError("INVOICE_PRODUCT_INVALID")
        if isinstance(quantity, bool) or not isinstance(quantity, int) or quantity <= 0:
            raise ValueError("INVOICE_QUANTITY_INVALID")
        if isinstance(unit_price, bool) or not isinstance(unit_price, int) or unit_price < 0:
            raise ValueError("INVOICE_PRICE_REQUIRED")
        if unit not in {"unit", "pack"}:
            raise ValueError("INVOICE_UNIT_INVALID")
        if unit == "pack" and (isinstance(pack_size, bool) or not isinstance(pack_size, int) or pack_size <= 0):
            raise ValueError("INVOICE_PACK_SIZE_INVALID")
        normalized_pack = pack_size if unit == "pack" else None
        previous = consolidated.get(product_id)
        if previous is not None:
            if previous["unit"] != unit or previous["unit_price"] != unit_price or previous["pack_size"] != normalized_pack:
                raise ValueError("DUPLICATE_INVOICE_PRODUCT")
            previous["quantity"] = int(previous["quantity"]) + quantity
        else:
            consolidated[product_id] = {
                "product_id": product_id,
                "product_name": raw["product_name"].strip()[:200] if isinstance(raw.get("product_name"), str) else None,
                "quantity": quantity,
                "unit_price": unit_price,
                "unit": unit,
                "pack_size": normalized_pack,
            }
    return [consolidated[key] for key in sorted(consolidated)]


def _locked_products(db: Session, store_id: int, product_ids: list[int]) -> dict[int, InventoryItem]:
    rows = db.scalars(
        select(InventoryItem)
        .options(
            joinedload(InventoryItem.catalog_product),
            joinedload(InventoryItem.media_asset),
            selectinload(InventoryItem.labels),
        )
        .where(InventoryItem.store_id == store_id, InventoryItem.id.in_(product_ids))
        .order_by(InventoryItem.id)
        .with_for_update(of=InventoryItem)
    ).unique().all()
    return {item.id: item for item in rows}


def _record_product_change(db: Session, actor: User, item: InventoryItem) -> None:
    record = inventory_record(item)
    asset = item.media_asset
    if asset is not None:
        record.update({
            "media_version": asset.version,
            "media_content_sha256": asset.content_sha256,
            "media_byte_size": asset.byte_size,
            "media_preview_url": f"/api/media/{asset.id}/preview",
            "media_detail_url": f"/api/media/{asset.id}/detail",
        })
    sale_price = item.sale_price
    record.update({
        "sale_price": sale_price,
        "purchase_price": item.purchase_price,
        "price": sale_price or 0,
        "price_missing": sale_price is None,
    })
    db.add(SyncChange(
        store_id=actor.store_id,
        actor_user_id=actor.id,
        user_id=actor.data_owner_id,
        entity="product",
        entity_id=item.id,
        operation="UPSERT",
        payload=json.dumps(record, ensure_ascii=False, default=str),
    ))


def post_invoice(
    db: Session,
    actor: User,
    *,
    invoice_id: int,
    operation_id: str,
    payload: dict[str, Any],
    client_occurred_at: datetime | None,
) -> dict[str, Any]:
    if db.scalar(select(Invoice).where(Invoice.id == invoice_id, Invoice.store_id == actor.store_id)) is not None:
        raise ValueError("INVOICE_ID_EXISTS")
    invoice_type = payload.get("invoice_type")
    if invoice_type not in {"purchase", "sale"}:
        raise ValueError("INVOICE_TYPE_INVALID")
    title = payload.get("title")
    if not isinstance(title, str) or not title.strip() or len(title.strip()) > 200:
        raise ValueError("INVOICE_TITLE_INVALID")
    counterparty_id = payload.get("counterparty_id")
    if counterparty_id is not None and (isinstance(counterparty_id, bool) or not isinstance(counterparty_id, int)):
        raise ValueError("INVOICE_COUNTERPARTY_INVALID")
    counterparty_record = None
    if counterparty_id is not None:
        counterparty_record = db.scalar(select(Counterparty).where(
            Counterparty.id == counterparty_id,
            Counterparty.store_id == actor.store_id,
        ))
        if counterparty_record is None:
            raise ValueError("INVOICE_COUNTERPARTY_NOT_FOUND")
    counterparty = counterparty_record.name if counterparty_record is not None else payload.get("counterparty")
    if counterparty is not None and (not isinstance(counterparty, str) or len(counterparty.strip()) > 200):
        raise ValueError("INVOICE_COUNTERPARTY_INVALID")
    lines = _validated_lines(payload)
    invoice_date = payload.get("invoice_date")
    invoice_number = payload.get("invoice_number")
    document_code = payload.get("document_code")
    if invoice_date is None:
        parsed_invoice_date = (client_occurred_at or datetime.now(timezone.utc)).date()
    elif not isinstance(invoice_date, str) or len(invoice_date) != 10:
        raise ValueError("INVOICE_DATE_INVALID")
    else:
        try:
            parsed_invoice_date = datetime.strptime(invoice_date, "%Y-%m-%d").date()
        except ValueError:
            raise ValueError("INVOICE_DATE_INVALID") from None
    if invoice_number is None:
        invoice_number = f"legacy-{invoice_id}"
    if document_code is None:
        document_code = invoice_number
    if not isinstance(invoice_number, str) or not invoice_number.strip() or len(invoice_number.strip()) > 64:
        raise ValueError("INVOICE_NUMBER_INVALID")
    if not isinstance(document_code, str) or not document_code.strip() or len(document_code.strip()) > 64:
        raise ValueError("INVOICE_DOCUMENT_CODE_INVALID")
    if db.scalar(select(Invoice.id).where(Invoice.store_id == actor.store_id, Invoice.invoice_number == invoice_number.strip())) is not None:
        raise ValueError("INVOICE_NUMBER_EXISTS")
    products = _locked_products(db, actor.store_id, [int(line["product_id"]) for line in lines])
    if len(products) != len(lines):
        raise ValueError("INVOICE_PRODUCT_NOT_FOUND")
    for item in products.values():
        if item.deleted_at is not None or item.is_hidden:
            raise ValueError("INVOICE_PRODUCT_NOT_ACTIVE")

    context = active_store_context(db, actor)
    now = datetime.now(timezone.utc)
    invoice = Invoice(
        id=invoice_id,
        store_id=context.store.id,
        actor_user_id=actor.id,
        actor_membership_id=context.membership.id,
        invoice_type=invoice_type,
        title=title.strip(),
        counterparty_id=counterparty_record.id if counterparty_record is not None else None,
        counterparty=counterparty.strip() if isinstance(counterparty, str) and counterparty.strip() else None,
        status="posted",
        total_amount=sum(int(line["quantity"]) * int(line["unit_price"]) for line in lines),
        invoice_date=parsed_invoice_date,
        invoice_number=invoice_number.strip(),
        document_code=document_code.strip(),
        post_operation_id=operation_id,
        posted_at=now,
    )
    db.add(invoice)
    db.flush()
    affected: list[dict[str, Any]] = []
    for position, value in enumerate(lines):
        item = products[int(value["product_id"])]
        pack_size = int(value["pack_size"]) if value["pack_size"] is not None else None
        if value["unit"] == "pack":
            if not item.effective_is_packaged or item.effective_pack_size != pack_size:
                raise ValueError("INVOICE_PACKAGING_MISMATCH")
        base_quantity = int(value["quantity"]) * (pack_size or 1)
        if base_quantity <= 0:
            raise ValueError("INVOICE_QUANTITY_INVALID")
        before = item.quantity
        after = before + base_quantity if invoice_type == "purchase" else before - base_quantity
        if after < 0:
            raise ValueError("INSUFFICIENT_STOCK")
        validate_product_quantity(after)
        line = InvoiceLine(
            invoice=invoice,
            store_id=context.store.id,
            product_id=item.id,
            position=position,
            product_name=value["product_name"] or item.custom_label or item.catalog_product.name,
            quantity=int(value["quantity"]),
            unit="بسته" if value["unit"] == "pack" else "عدد",
            pack_size=pack_size,
            base_quantity=base_quantity,
            unit_price=int(value["unit_price"]),
            line_total=int(value["quantity"]) * int(value["unit_price"]),
            before_quantity=before,
            after_quantity=after,
        )
        db.add(line)
        db.flush()
        movement_id = _movement_operation(operation_id, item.id, "post")
        db.add(InventoryMovement(
            store_id=context.store.id,
            product_id=item.id,
            actor_user_id=actor.id,
            actor_membership_id=context.membership.id,
            operation_id=movement_id,
            kind="receive" if invoice_type == "purchase" else "issue",
            delta=base_quantity if invoice_type == "purchase" else -base_quantity,
            correction_quantity=None,
            scan_source="manual",
            barcode_id=None,
            barcode_value=None,
            scan_quantity=1,
            before_quantity=before,
            after_quantity=after,
            reverses_operation_id=None,
            invoice_id=invoice.id,
            invoice_line_id=line.id,
            client_occurred_at=client_occurred_at,
        ))
        item.quantity = after
        item.version = (item.version or 1) + 1
        db.flush()
        db.add(InventoryTransaction(
            store_id=context.store.id,
            actor_user_id=actor.id,
            user_id=actor.data_owner_id,
            inventory_item_id=item.id,
            type="stock_in" if invoice_type == "purchase" else "stock_out",
            quantity=base_quantity,
            before_quantity=before,
            after_quantity=after,
            note=f"invoice:{invoice.id}",
        ))
        _record_product_change(db, actor, item)
        affected.append(_product_record(item))
    db.flush()
    return {"invoice": _invoice_record(invoice), "products": affected}


def cancel_invoice(
    db: Session,
    actor: User,
    *,
    invoice_id: int,
    operation_id: str,
    client_occurred_at: datetime | None,
) -> dict[str, Any]:
    invoice = db.execute(select(Invoice).options(joinedload(Invoice.lines)).where(
        Invoice.id == invoice_id, Invoice.store_id == actor.store_id
    )).unique().scalar_one_or_none()
    if invoice is None:
        raise ValueError("INVOICE_NOT_FOUND")
    return return_invoice(db, actor, invoice_id=invoice_id, operation_id=operation_id,
        items=[{"product_id": line.product_id, "base_quantity": line.base_quantity - line.returned_base_quantity} for line in invoice.lines if line.base_quantity > line.returned_base_quantity],
        client_occurred_at=client_occurred_at)


def return_invoice(
    db: Session,
    actor: User,
    *,
    invoice_id: int,
    operation_id: str,
    items: list[dict[str, Any]],
    client_occurred_at: datetime | None,
) -> dict[str, Any]:
    invoice = db.execute(
        select(Invoice)
        .options(joinedload(Invoice.lines))
        .where(Invoice.id == invoice_id, Invoice.store_id == actor.store_id)
        .with_for_update(of=Invoice)
    ).unique().scalar_one_or_none()
    if invoice is None:
        raise ValueError("INVOICE_NOT_FOUND")
    requested: dict[int, int] = {}
    for item in items:
        product_id, quantity = item.get("product_id"), item.get("base_quantity")
        if isinstance(product_id, bool) or not isinstance(product_id, int) or isinstance(quantity, bool) or not isinstance(quantity, int) or quantity <= 0 or product_id in requested:
            raise ValueError("INVOICE_RETURN_ITEMS_INVALID")
        requested[product_id] = quantity
    lines_by_product = {line.product_id: line for line in invoice.lines}
    if not requested or any(product_id not in lines_by_product for product_id in requested):
        raise ValueError("INVOICE_RETURN_ITEMS_INVALID")
    requested_product_ids = sorted(requested)
    movement_ids = [_movement_operation(operation_id, product_id, "return") for product_id in requested_product_ids]
    applied_movement_ids = set(db.scalars(select(InventoryMovement.operation_id).where(
        InventoryMovement.store_id == actor.store_id,
        InventoryMovement.operation_id.in_(movement_ids),
    )))
    if applied_movement_ids:
        if len(applied_movement_ids) != len(movement_ids):
            raise ValueError("INVOICE_RETURN_OPERATION_CONFLICT")
        current_products = _locked_products(db, actor.store_id, requested_product_ids)
        return {
            "invoice": _invoice_record(invoice),
            "products": [_product_record(current_products[pid]) for pid in requested_product_ids],
        }
    if invoice.status == "cancelled":
        # A new return cannot mutate a fully returned invoice. This also keeps
        # legacy full-cancel retries harmless when their movement IDs predate
        # the partial-return operation format.
        current_products = _locked_products(db, actor.store_id, requested_product_ids)
        return {
            "invoice": _invoice_record(invoice),
            "products": [_product_record(current_products[pid]) for pid in requested_product_ids],
        }
    for product_id, quantity in requested.items():
        line = lines_by_product[product_id]
        if quantity > line.base_quantity - line.returned_base_quantity:
            raise ValueError("INVOICE_RETURN_QUANTITY_EXCEEDED")
    products = _locked_products(db, actor.store_id, requested_product_ids)
    if len(products) != len(requested):
        raise ValueError("INVOICE_PRODUCT_NOT_FOUND")
    if invoice.invoice_type == "purchase":
        for product_id, quantity in requested.items():
            if products[product_id].quantity < quantity:
                raise ValueError("INSUFFICIENT_REVERSAL_STOCK")

    context = active_store_context(db, actor)
    affected: list[dict[str, Any]] = []
    for product_id in sorted(requested):
        line = lines_by_product[product_id]
        item = products[line.product_id]
        before = item.quantity
        return_quantity = requested[product_id]
        delta = -return_quantity if invoice.invoice_type == "purchase" else return_quantity
        after = before + delta
        validate_product_quantity(after)
        db.add(InventoryMovement(
            store_id=context.store.id,
            product_id=item.id,
            actor_user_id=actor.id,
            actor_membership_id=context.membership.id,
            operation_id=_movement_operation(operation_id, item.id, "return"),
            kind="issue" if delta < 0 else "receive",
            delta=delta,
            correction_quantity=None,
            scan_source="manual",
            barcode_id=None,
            barcode_value=None,
            scan_quantity=1,
            before_quantity=before,
            after_quantity=after,
            reverses_operation_id=None,
            invoice_id=invoice.id,
            invoice_line_id=line.id,
            client_occurred_at=client_occurred_at,
        ))
        item.quantity = after
        item.version = (item.version or 1) + 1
        db.flush()
        db.add(InventoryTransaction(
            store_id=context.store.id,
            actor_user_id=actor.id,
            user_id=actor.data_owner_id,
            inventory_item_id=item.id,
            type="stock_out" if delta < 0 else "stock_in",
            quantity=abs(delta),
            before_quantity=before,
            after_quantity=after,
            note=f"invoice-return:{invoice.id}",
        ))
        _record_product_change(db, actor, item)
        line.returned_base_quantity += return_quantity
        affected.append(_product_record(item))
    fully_returned = all(line.returned_base_quantity >= line.base_quantity for line in invoice.lines)
    invoice.status = "cancelled" if fully_returned else "posted"
    invoice.cancel_operation_id = operation_id
    invoice.cancelled_at = datetime.now(timezone.utc) if fully_returned else None
    invoice.cancelled_by_user_id = actor.id if fully_returned else None
    invoice.cancelled_by_membership_id = context.membership.id if fully_returned else None
    db.flush()
    return {"invoice": _invoice_record(invoice), "products": affected}
