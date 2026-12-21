import hashlib
import hmac
import json
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session, joinedload, selectinload

from ..models import (
    Counterparty,
    InventoryItem,
    InventoryMovement,
    InventoryTransaction,
    Invoice,
    InvoiceLine,
    InvoiceReturn,
    InvoiceReturnLine,
    SyncChange,
    User,
)
from ..inventory_policy import validate_product_quantity
from .inventory_projection import inventory_record
from .store_service import active_store_context


RETURN_REASON_MAX_LENGTH = 500
RETURN_NOTE_MAX_LENGTH = 1000
LEGACY_CANCEL_REASON = "لغو کامل فاکتور"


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


def _return_line_record(line: InvoiceReturnLine) -> dict[str, Any]:
    return {
        "id": line.id,
        "invoice_line_id": line.invoice_line_id,
        "product_id": line.product_id,
        "product_name": line.product_name,
        "quantity": line.quantity,
        "before_quantity": line.before_quantity,
        "after_quantity": line.after_quantity,
        "delta": line.delta,
    }


def _return_record(return_row: InvoiceReturn) -> dict[str, Any]:
    return {
        "id": return_row.id,
        "invoice_id": return_row.invoice_id,
        "operation_id": return_row.operation_id,
        "document_code": return_row.document_code,
        "kind": return_row.kind,
        "status": return_row.status,
        "reason": return_row.reason,
        "note": return_row.note,
        "actor_user_id": return_row.actor_user_id,
        "actor_membership_id": return_row.actor_membership_id,
        "client_occurred_at": return_row.client_occurred_at,
        "created_at": return_row.created_at,
        "lines": [
            _return_line_record(line)
            for line in sorted(return_row.lines, key=lambda value: value.id or 0)
        ],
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
    returns = [
        _return_record(row)
        for row in sorted(invoice.returns, key=lambda value: value.id or 0)
    ]
    return {
        "id": invoice.id,
        "invoice_type": invoice.invoice_type,
        "title": invoice.title,
        "counterparty_id": invoice.counterparty_id,
        "counterparty": invoice.counterparty,
        "status": invoice.status,
        "inventory_effect": invoice.inventory_effect,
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
        "returns": returns,
    }


def invoice_record(invoice: Invoice, *, include_purchase_prices: bool = True) -> dict[str, Any]:
    return _invoice_record(invoice, include_purchase_prices=include_purchase_prices)


def invoice_return_record(return_row: InvoiceReturn) -> dict[str, Any]:
    return _return_record(return_row)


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
    if not product_ids:
        return {}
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


def _locked_invoice(db: Session, store_id: int, invoice_id: int) -> Invoice | None:
    return db.execute(
        select(Invoice)
        .options(
            selectinload(Invoice.lines),
            selectinload(Invoice.returns).selectinload(InvoiceReturn.lines),
        )
        .where(Invoice.id == invoice_id, Invoice.store_id == store_id)
        .with_for_update(of=Invoice)
    ).unique().scalar_one_or_none()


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
        inventory_effect="applied",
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


def _lock_return_operation(db: Session, store_id: int, operation_id: str) -> None:
    """Serialize idempotency-key resolution across actors on PostgreSQL."""
    if db.bind is None or db.bind.dialect.name != "postgresql":
        return
    digest = hashlib.sha256(f"invoice-return:{store_id}:{operation_id}".encode("utf-8")).digest()
    lock_key = int.from_bytes(digest[:8], byteorder="big", signed=True)
    db.execute(select(func.pg_advisory_xact_lock(lock_key)))


def _return_request_fingerprint(
    mode: str,
    invoice_id: int,
    requested: dict[int, int] | None,
    reason: str,
    note: str | None,
) -> str:
    semantic: dict[str, Any] = {
        "mode": mode,
        "invoice_id": invoice_id,
        "reason": reason,
        "note": note,
    }
    if requested is not None:
        semantic["items"] = [[product_id, requested[product_id]] for product_id in sorted(requested)]
    canonical = json.dumps(
        semantic, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    ).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()


def _existing_return_result(
    db: Session,
    actor: User,
    invoice_id: int,
    operation_id: str,
    request_fingerprint: str,
    actor_membership_id: int,
) -> dict[str, Any] | None:
    existing = db.execute(
        select(InvoiceReturn)
        .options(selectinload(InvoiceReturn.lines))
        .where(InvoiceReturn.store_id == actor.store_id, InvoiceReturn.operation_id == operation_id)
    ).unique().scalar_one_or_none()
    if existing is None:
        return None
    if (
        existing.invoice_id != invoice_id
        or existing.actor_user_id != actor.id
        or existing.actor_membership_id != actor_membership_id
        or not hmac.compare_digest(existing.request_fingerprint or "", request_fingerprint)
    ):
        raise ValueError("INVOICE_RETURN_OPERATION_CONFLICT")
    invoice = db.execute(
        select(Invoice)
        .options(
            selectinload(Invoice.lines),
            selectinload(Invoice.returns).selectinload(InvoiceReturn.lines),
        )
        .where(Invoice.id == invoice_id, Invoice.store_id == actor.store_id)
    ).unique().scalar_one_or_none()
    if invoice is None:
        raise ValueError("INVOICE_NOT_FOUND")
    product_ids = sorted({line.product_id for line in existing.lines})
    current_products = _locked_products(db, actor.store_id, product_ids)
    return {
        "invoice": _invoice_record(invoice),
        "products": [_product_record(current_products[pid]) for pid in product_ids if pid in current_products],
        "return": _return_record(existing),
    }


def _normalized_reason(value: Any, *, allow_legacy_default: bool) -> str:
    if value is None or (isinstance(value, str) and not value.strip()):
        if allow_legacy_default:
            return LEGACY_CANCEL_REASON
        raise ValueError("INVOICE_RETURN_REASON_REQUIRED")
    if not isinstance(value, str):
        raise ValueError("INVOICE_RETURN_REASON_INVALID")
    cleaned = value.strip()
    if not cleaned:
        raise ValueError("INVOICE_RETURN_REASON_REQUIRED")
    if len(cleaned) > RETURN_REASON_MAX_LENGTH:
        raise ValueError("INVOICE_RETURN_REASON_TOO_LONG")
    return cleaned


def _normalized_note(value: Any) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("INVOICE_RETURN_NOTE_INVALID")
    cleaned = value.strip()
    if not cleaned:
        return None
    if len(cleaned) > RETURN_NOTE_MAX_LENGTH:
        raise ValueError("INVOICE_RETURN_NOTE_TOO_LONG")
    return cleaned


def _parse_requested_items(items: Any) -> dict[int, int]:
    if not isinstance(items, list) or not 1 <= len(items) <= 100:
        raise ValueError("INVOICE_RETURN_ITEMS_INVALID")
    requested: dict[int, int] = {}
    for raw in items:
        if not isinstance(raw, dict):
            raise ValueError("INVOICE_RETURN_ITEMS_INVALID")
        product_id = raw.get("product_id")
        quantity = raw.get("base_quantity")
        if (
            isinstance(product_id, bool)
            or not isinstance(product_id, int)
            or isinstance(quantity, bool)
            or not isinstance(quantity, int)
            or quantity <= 0
            or product_id in requested
        ):
            raise ValueError("INVOICE_RETURN_ITEMS_INVALID")
        requested[product_id] = quantity
    return requested


def create_return(
    db: Session,
    actor: User,
    *,
    invoice_id: int,
    operation_id: str,
    items: Any,
    reason: Any,
    note: Any,
    client_occurred_at: datetime | None,
    mode: str,
) -> dict[str, Any]:
    """Atomically create an immutable return/reversal document.

    The invoice row is locked first, so every return for one invoice is
    serialized. Product rows are then locked in ascending id order to avoid
    deadlocks between different invoices that share products.
    """
    if mode not in {"return", "cancel"}:
        raise ValueError("INVOICE_OPERATION_INVALID")
    if (
        not isinstance(operation_id, str)
        or not operation_id
        or operation_id.strip() != operation_id
        or len(operation_id) > 64
    ):
        raise ValueError("INVOICE_OPERATION_INVALID")

    cleaned_reason = _normalized_reason(reason, allow_legacy_default=mode == "cancel")
    cleaned_note = _normalized_note(note)
    parsed_items = _parse_requested_items(items) if mode == "return" else None
    request_fingerprint = _return_request_fingerprint(
        mode, invoice_id, parsed_items, cleaned_reason, cleaned_note
    )
    context = active_store_context(db, actor)

    _lock_return_operation(db, actor.store_id, operation_id)
    existing = _existing_return_result(
        db, actor, invoice_id, operation_id, request_fingerprint, context.membership.id
    )
    if existing is not None:
        return existing

    invoice = _locked_invoice(db, actor.store_id, invoice_id)
    if invoice is None:
        raise ValueError("INVOICE_NOT_FOUND")
    existing = _existing_return_result(
        db, actor, invoice_id, operation_id, request_fingerprint, context.membership.id
    )
    if existing is not None:
        return existing
    if invoice.inventory_effect == "not_applied":
        raise ValueError("INVOICE_NOT_APPLIED")

    if invoice.status == "cancelled" or invoice.inventory_effect == "fully_reversed":
        if mode == "cancel":
            # Retry/void of an already fully reversed invoice is an idempotent
            # no-op: no new document, no stock movement.
            product_ids = sorted({line.product_id for line in invoice.lines})
            current_products = _locked_products(db, actor.store_id, product_ids)
            return {
                "invoice": _invoice_record(invoice),
                "products": [_product_record(current_products[pid]) for pid in product_ids if pid in current_products],
            }
        raise ValueError("INVOICE_RETURN_QUANTITY_EXCEEDED")

    lines_by_product = {line.product_id: line for line in invoice.lines}
    if mode == "return":
        requested = parsed_items or {}
        if any(product_id not in lines_by_product for product_id in requested):
            raise ValueError("INVOICE_RETURN_ITEMS_INVALID")
    else:
        requested = {}
        for line in invoice.lines:
            remaining = line.base_quantity - line.returned_base_quantity
            if remaining > 0:
                requested[line.product_id] = remaining
        if not requested:
            product_ids = sorted({line.product_id for line in invoice.lines})
            current_products = _locked_products(db, actor.store_id, product_ids)
            return {
                "invoice": _invoice_record(invoice),
                "products": [_product_record(current_products[pid]) for pid in product_ids if pid in current_products],
            }

    for product_id, quantity in requested.items():
        line = lines_by_product[product_id]
        remaining = line.base_quantity - line.returned_base_quantity
        if quantity > remaining:
            raise ValueError("INVOICE_RETURN_QUANTITY_EXCEEDED")

    is_full = all(
        line.returned_base_quantity + requested.get(line.product_id, 0) == line.base_quantity
        for line in invoice.lines
    )

    requested_product_ids = sorted(requested)
    products = _locked_products(db, actor.store_id, requested_product_ids)
    if len(products) != len(requested):
        raise ValueError("INVOICE_PRODUCT_NOT_FOUND")
    if invoice.invoice_type == "purchase":
        for product_id in requested_product_ids:
            if products[product_id].quantity < requested[product_id]:
                raise ValueError("INSUFFICIENT_REVERSAL_STOCK")

    now = datetime.now(timezone.utc)
    existing_count = db.scalar(
        select(func.count()).select_from(InvoiceReturn).where(
            InvoiceReturn.store_id == actor.store_id,
            InvoiceReturn.invoice_id == invoice.id,
        )
    ) or 0
    return_row = InvoiceReturn(
        invoice=invoice,
        store_id=context.store.id,
        invoice_id=invoice.id,
        operation_id=operation_id,
        request_fingerprint=request_fingerprint,
        document_code=f"RTN-{invoice.id}-{existing_count + 1}",
        kind="full" if is_full else "partial",
        status="applied",
        reason=cleaned_reason,
        note=cleaned_note,
        actor_user_id=actor.id,
        actor_membership_id=context.membership.id,
        client_occurred_at=client_occurred_at,
        created_at=now,
    )
    db.add(return_row)
    db.flush()

    affected: list[dict[str, Any]] = []
    for product_id in requested_product_ids:
        line = lines_by_product[product_id]
        item = products[product_id]
        quantity = requested[product_id]
        before = item.quantity
        delta = -quantity if invoice.invoice_type == "purchase" else quantity
        after = before + delta
        validate_product_quantity(after)
        return_line = InvoiceReturnLine(
            return_record=return_row,
            store_id=context.store.id,
            invoice_line_id=line.id,
            product_id=item.id,
            product_name=line.product_name,
            quantity=quantity,
            before_quantity=before,
            after_quantity=after,
            delta=delta,
        )
        db.add(return_line)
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
            note=f"invoice-return:{invoice.id}:{return_row.id}",
        ))
        _record_product_change(db, actor, item)
        line.returned_base_quantity = line.returned_base_quantity + quantity
        affected.append(_product_record(item))

    fully_reversed = all(
        line.returned_base_quantity >= line.base_quantity for line in invoice.lines
    )
    invoice.inventory_effect = "fully_reversed" if fully_reversed else "partially_reversed"
    invoice.status = "cancelled" if fully_reversed else "posted"
    if fully_reversed:
        invoice.cancel_operation_id = operation_id
        invoice.cancelled_at = now
        invoice.cancelled_by_user_id = actor.id
        invoice.cancelled_by_membership_id = context.membership.id
    db.flush()
    return {
        "invoice": _invoice_record(invoice),
        "products": affected,
        "return": _return_record(return_row),
    }


def return_invoice(
    db: Session,
    actor: User,
    *,
    invoice_id: int,
    operation_id: str,
    items: Any,
    reason: Any = None,
    note: Any = None,
    client_occurred_at: datetime | None,
) -> dict[str, Any]:
    return create_return(
        db,
        actor,
        invoice_id=invoice_id,
        operation_id=operation_id,
        items=items,
        reason=reason,
        note=note,
        client_occurred_at=client_occurred_at,
        mode="return",
    )


def cancel_invoice(
    db: Session,
    actor: User,
    *,
    invoice_id: int,
    operation_id: str,
    reason: Any = None,
    note: Any = None,
    client_occurred_at: datetime | None,
) -> dict[str, Any]:
    return create_return(
        db,
        actor,
        invoice_id=invoice_id,
        operation_id=operation_id,
        items=None,
        reason=reason,
        note=note,
        client_occurred_at=client_occurred_at,
        mode="cancel",
    )
