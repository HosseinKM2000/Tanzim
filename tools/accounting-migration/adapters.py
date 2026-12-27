"""Adapters that convert Sepidar (.bak) and Holoo (.bak / .xlsx / .csv) into a Tanzim import payload."""
from __future__ import annotations

import csv
import re
from collections import Counter, defaultdict
from decimal import Decimal
from pathlib import Path
from typing import Any

from mssql_bak_reader import BakDatabase, read_bak_file
from normalizers import (
    classify_auto_part,
    clean_barcode,
    normalize_persian,
    normalize_phone,
    parse_decimal,
    to_canonical_toman,
)

PAYLOAD_SCHEMA_VERSION = 1


def detect_bak_source(db: BakDatabase) -> str:
    names = db.table_names_lower()
    if {"item", "itemsaleprice", "itemstocksummary"} <= names or {"item", "itemopening"} <= names:
        return "sepidar"
    if (
        "article" in names
        or ({"a_code", "a_name"} <= _all_col_names(db))
        or ({"m_group", "s_group"} <= names)
        or ({"fb1", "ab1"} <= names)
        or ({"fac1", "fac2"} <= names)
    ):
        return "holoo"
    if "sepidar" in db.backup_hint.lower():
        return "sepidar"
    if "holoo" in db.backup_hint.lower() or "holo" in db.backup_hint.lower():
        return "holoo"
    raise ValueError(
        "نوع نرم‌افزار حسابداری به‌صورت خودکار تشخیص داده نشد. "
        "از کلید `--source sepidar` یا `--source holoo` استفاده کنید و با دستور `inspect` جداول را ببینید."
    )


def _all_col_names(db: BakDatabase) -> set[str]:
    out: set[str] = set()
    for cols in db.table_columns.values():
        for col in cols:
            out.add(col.lower())
    return out


def _get_ci(row: dict[str, Any], *keys: str) -> Any:
    """Case-insensitive lookup across candidate column names."""
    if not row:
        return None
    lower_map = {k.lower(): v for k, v in row.items()}
    for k in keys:
        if k.lower() in lower_map:
            return lower_map[k.lower()]
    return None


def _consolidate_lines(raw_lines: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Consolidate duplicate product lines within one invoice to satisfy (invoice_id, product_id) uniqueness."""
    by_item: dict[str, dict[str, Any]] = {}
    order: list[str] = []
    for li in raw_lines:
        ext_id = str(li["external_item_id"])
        qty = max(1, int(li["quantity"]))
        u_price = max(0, int(li["unit_price"]))
        l_total = max(0, int(li["line_total"]))
        if ext_id not in by_item:
            order.append(ext_id)
            by_item[ext_id] = {
                "external_item_id": ext_id,
                "quantity": qty,
                "unit_price": u_price,
                "line_total": l_total,
            }
        else:
            by_item[ext_id]["quantity"] += qty
            by_item[ext_id]["line_total"] += l_total
            by_item[ext_id]["unit_price"] = int(round(by_item[ext_id]["line_total"] / by_item[ext_id]["quantity"]))
    return [{"position": idx, **by_item[k]} for idx, k in enumerate(order, start=1)]


# --------------------------------------------------------------------------- Sepidar adapter

def build_sepidar_payload(
    db: BakDatabase,
    *,
    currency_mode: str = "auto",
    fiscal_period_id: int | None = None,
    auto_classify_auto_parts: bool = False,
    include_cancelled_invoices: bool = True,
) -> dict[str, Any]:
    _, items = db.find_table("Item")
    if not items:
        raise ValueError("جدول `Item` در بکاپ سپیدار یافت نشد یا خالی است.")
    _, sale_prices = db.find_table("ItemSalePrice")
    _, stock_summaries = db.find_table("ItemStockSummary")
    _, openings = db.find_table("ItemOpening")
    _, item_groups = db.find_table("ItemGroup")
    _, currencies = db.find_table("Currency")
    _, fiscal_periods = db.find_table("FiscalPeriod")
    _, parties = db.find_table("Party")
    _, pur_invoices = db.find_table("PurchaseInvoice")
    _, pur_items = db.find_table("PurchaseInvoiceItem")
    _, sale_invoices = db.find_table("SaleInvoice")
    _, sale_items = db.find_table("SaleInvoiceItem")
    _, config_rows = db.find_table("Configuration")

    cfg = {
        normalize_persian(_get_ci(r, "Key")): normalize_persian(_get_ci(r, "Value"))
        for r in config_rows
        if _get_ci(r, "Key")
    }

    # Resolve active fiscal period (prefer State == 1, else highest ID)
    fperiods = {int(_get_ci(f, "FiscalPeriodID")): normalize_persian(_get_ci(f, "Title")) for f in fiscal_periods if _get_ci(f, "FiscalPeriodID") is not None}
    if fiscal_period_id is None and fiscal_periods:
        active_fps = [f for f in fiscal_periods if _get_ci(f, "State") == 1]
        chosen = max(active_fps or fiscal_periods, key=lambda r: int(_get_ci(r, "FiscalPeriodID") or 0))
        fiscal_period_id = int(_get_ci(chosen, "FiscalPeriodID"))

    # Resolve currency (Rial vs Toman)
    detected_currency = "rial"
    sys_cur_id = int(parse_decimal(cfg.get("SystemCurrency") or 1) or 1)
    for cur in currencies:
        if int(_get_ci(cur, "CurrencyID") or 0) == sys_cur_id:
            title = normalize_persian(_get_ci(cur, "Title"))
            if "تومان" in title or "تومن" in title:
                detected_currency = "toman"
            elif "ریال" in title:
                detected_currency = "rial"
            break
    source_currency = detected_currency if currency_mode == "auto" else currency_mode

    # Maps
    group_by_id = {
        int(_get_ci(g, "ItemGroupID")): normalize_persian(_get_ci(g, "Title"))
        for g in item_groups
        if _get_ci(g, "ItemGroupID") is not None
    }
    sale_price_by_item = {
        int(_get_ci(p, "ItemRef")): parse_decimal(_get_ci(p, "DefaultPrice", "Fee", "Price1"))
        for p in sale_prices
        if _get_ci(p, "ItemRef") is not None
    }
    stock_by_item: dict[int, Decimal] = {}
    for st in stock_summaries:
        fp = _get_ci(st, "FiscalPeriodRef")
        if fiscal_period_id is not None and fp is not None and int(fp) != fiscal_period_id:
            continue
        iid = _get_ci(st, "ItemRef")
        if iid is not None:
            stock_by_item[int(iid)] = stock_by_item.get(int(iid), Decimal(0)) + (parse_decimal(_get_ci(st, "Quantity")) or Decimal(0))

    pur_by_id = {int(_get_ci(h, "PurchaseInvoiceID")): h for h in pur_invoices if _get_ci(h, "PurchaseInvoiceID") is not None}
    sale_by_id = {int(_get_ci(h, "SaleInvoiceID")): h for h in sale_invoices if _get_ci(h, "SaleInvoiceID") is not None}

    # Purchase price precedence: latest posted purchase invoice -> latest opening
    pur_price_by_item: dict[int, Decimal] = {}
    for op in sorted(openings, key=lambda r: (int(_get_ci(r, "FiscalPeriodRef") or 0), str(_get_ci(r, "LastModificationDate") or ""), int(_get_ci(r, "ItemOpeningID") or 0))):
        pp = parse_decimal(_get_ci(op, "PurchasePrice"))
        iid = _get_ci(op, "ItemRef")
        if iid is not None and pp is not None and pp > 0:
            pur_price_by_item[int(iid)] = pp
    for li in sorted(pur_items, key=lambda r: (str(_get_ci(pur_by_id.get(int(_get_ci(r, "PurchaseInvoiceRef") or 0), {}), "Date") or ""), int(_get_ci(r, "PurchaseInvoiceItemID") or 0))):
        h = pur_by_id.get(int(_get_ci(li, "PurchaseInvoiceRef") or 0))
        fee = parse_decimal(_get_ci(li, "Fee"))
        iid = _get_ci(li, "ItemRef")
        if h and _get_ci(h, "State") == 1 and iid is not None and fee is not None and fee > 0:
            pur_price_by_item[int(iid)] = fee

    # Counterparties
    out_counterparties = []
    for p in parties:
        pid = _get_ci(p, "PartyId", "PartyID")
        if pid is None:
            continue
        full_name = normalize_persian(f"{_get_ci(p, 'Name') or ''} {_get_ci(p, 'LastName') or ''}")
        if not full_name:
            continue
        phone = normalize_phone(_get_ci(p, "Mobile", "Phone", "Code"))
        is_vendor = bool(_get_ci(p, "IsVendor"))
        is_customer = bool(_get_ci(p, "IsCustomer"))
        kind = "organization" if (is_vendor and not is_customer) else "person"
        out_counterparties.append({
            "external_party_id": str(pid),
            "name": full_name[:160],
            "kind": kind,
            "phone": phone,
            "address": normalize_persian(_get_ci(p, "Address"))[:300] or None,
        })

    # Items
    out_items = []
    anomalies: list[str] = []
    seen_titles: Counter[str] = Counter()
    for row in sorted(items, key=lambda r: (int(str(_get_ci(r, "Code") or "0")) if str(_get_ci(r, "Code") or "").isdigit() else 9999999, int(_get_ci(r, "ItemID") or 0))):
        iid = _get_ci(row, "ItemID")
        if iid is None:
            continue
        iid = int(iid)
        code = normalize_persian(_get_ci(row, "Code") or str(iid))
        title = normalize_persian(_get_ci(row, "Title"))[:200]
        if not title:
            continue
        seen_titles[title] += 1
        barcode = clean_barcode(_get_ci(row, "BarCode"))
        grp_id = _get_ci(row, "ItemGroupRef")
        cat_name = group_by_id.get(int(grp_id)) if grp_id is not None else None
        cat_code = classify_auto_part(title) if auto_classify_auto_parts else None

        qty_dec = stock_by_item.get(iid, Decimal(0))
        qty_int = max(0, int(qty_dec.quantize(Decimal("1"))))
        sale_toman = to_canonical_toman(sale_price_by_item.get(iid), source_currency=source_currency)
        buy_toman = to_canonical_toman(pur_price_by_item.get(iid), source_currency=source_currency)
        if buy_toman and sale_toman and buy_toman > sale_toman:
            anomalies.append(f"قیمت خرید بالاتر از فروش: کد {code} ({title}) — خرید {buy_toman:,} / فروش {sale_toman:,} تومان")

        out_items.append({
            "external_id": str(iid),
            "code": code[:160],
            "barcode": barcode,
            "title": title,
            "category_code": cat_code,
            "category_name": cat_name,
            "quantity": qty_int,
            "sale_price": sale_toman,
            "purchase_price": buy_toman,
            "note": f"کد سپیدار: {code}",
        })

    # Invoices
    pur_lines_map: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for li in pur_items:
        ref = _get_ci(li, "PurchaseInvoiceRef")
        if ref is not None:
            pur_lines_map[int(ref)].append(li)
    sale_lines_map: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for li in sale_items:
        ref = _get_ci(li, "SaleInvoiceRef")
        if ref is not None:
            sale_lines_map[int(ref)].append(li)

    valid_item_ids = {x["external_id"] for x in out_items}
    out_invoices = []

    for h in sorted(pur_invoices, key=lambda r: (str(_get_ci(r, "Date") or ""), int(_get_ci(r, "PurchaseInvoiceID") or 0))):
        inv_id = int(_get_ci(h, "PurchaseInvoiceID"))
        state = int(_get_ci(h, "State") or 1)
        if state != 1 and not include_cancelled_invoices:
            continue
        raw_lines = []
        for li in sorted(pur_lines_map.get(inv_id, []), key=lambda r: int(_get_ci(r, "RowNumber") or 0)):
            item_ref = str(_get_ci(li, "ItemRef"))
            if item_ref not in valid_item_ids:
                continue
            raw_lines.append({
                "external_item_id": item_ref,
                "quantity": max(1, int(parse_decimal(_get_ci(li, "Quantity")) or 1)),
                "unit_price": to_canonical_toman(_get_ci(li, "Fee"), source_currency=source_currency) or 0,
                "line_total": to_canonical_toman(_get_ci(li, "Price"), source_currency=source_currency) or 0,
            })
        lines = _consolidate_lines(raw_lines)
        if not lines:
            continue
        num = int(_get_ci(h, "Number") or inv_id)
        fp_title = fperiods.get(int(_get_ci(h, "FiscalPeriodRef") or 0), "0")
        status_tz = "posted" if state == 1 else "cancelled"
        suffix = "" if state == 1 else " (باطل‌شده در سپیدار)"
        date_iso = str(_get_ci(h, "Date") or "")
        out_invoices.append({
            "invoice_type": "purchase",
            "status": status_tz,
            "external_id": f"pur-{inv_id}",
            "external_party_id": str(_get_ci(h, "PartyRef")) if _get_ci(h, "PartyRef") is not None else None,
            "title": f"فاکتور خرید سپیدار شماره {num}{suffix}",
            "invoice_number": f"SEP-P-{fp_title}-{num:03d}-{inv_id}",
            "document_code": f"SEP-PUR-{inv_id}",
            "post_operation_id": f"sepidar-import-pur-{inv_id}",
            "cancel_operation_id": f"sepidar-import-pur-cancel-{inv_id}" if status_tz == "cancelled" else None,
            "date": date_iso[:10] if len(date_iso) >= 10 else None,
            "posted_at": date_iso or None,
            "total_amount": to_canonical_toman(_get_ci(h, "TotalNetPrice", "TotalPrice"), source_currency=source_currency) or 0,
            "lines": lines,
        })

    for h in sorted(sale_invoices, key=lambda r: (str(_get_ci(r, "Date") or ""), int(_get_ci(r, "SaleInvoiceID") or 0))):
        inv_id = int(_get_ci(h, "SaleInvoiceID"))
        state = int(_get_ci(h, "State") or 1)
        if state != 1 and not include_cancelled_invoices:
            continue
        raw_lines = []
        for li in sorted(sale_lines_map.get(inv_id, []), key=lambda r: int(_get_ci(r, "RowNumber") or 0)):
            item_ref = str(_get_ci(li, "ItemRef"))
            if item_ref not in valid_item_ids:
                continue
            raw_lines.append({
                "external_item_id": item_ref,
                "quantity": max(1, int(parse_decimal(_get_ci(li, "Quantity")) or 1)),
                "unit_price": to_canonical_toman(_get_ci(li, "Fee"), source_currency=source_currency) or 0,
                "line_total": to_canonical_toman(_get_ci(li, "Price"), source_currency=source_currency) or 0,
            })
        lines = _consolidate_lines(raw_lines)
        if not lines:
            continue
        num = int(_get_ci(h, "Number") or inv_id)
        fp_title = fperiods.get(int(_get_ci(h, "FiscalPeriodRef") or 0), "0")
        status_tz = "posted" if state == 1 else "cancelled"
        suffix = "" if state == 1 else (" (معلق در سپیدار)" if state == 2 else " (باطل‌شده در سپیدار)")
        date_iso = str(_get_ci(h, "Date") or "")
        out_invoices.append({
            "invoice_type": "sale",
            "status": status_tz,
            "external_id": f"sal-{inv_id}",
            "external_party_id": str(_get_ci(h, "PartyRef")) if _get_ci(h, "PartyRef") is not None else None,
            "title": f"فاکتور فروش سپیدار شماره {num}{suffix}",
            "invoice_number": f"SEP-S-{fp_title}-{num:03d}-{inv_id}",
            "document_code": f"SEP-SAL-{inv_id}",
            "post_operation_id": f"sepidar-import-sal-{inv_id}",
            "cancel_operation_id": f"sepidar-import-sal-cancel-{inv_id}" if status_tz == "cancelled" else None,
            "date": date_iso[:10] if len(date_iso) >= 10 else None,
            "posted_at": date_iso or None,
            "total_amount": to_canonical_toman(_get_ci(h, "TotalNetPrice", "TotalPrice"), source_currency=source_currency) or 0,
            "lines": lines,
        })

    # Arithmetic cross-check: Opening + PostedPurchases - PostedSales == StockSummary
    op_qty: dict[int, Decimal] = defaultdict(Decimal)
    for op in openings:
        if fiscal_period_id is not None and _get_ci(op, "FiscalPeriodRef") is not None and int(_get_ci(op, "FiscalPeriodRef")) != fiscal_period_id:
            continue
        iid = _get_ci(op, "ItemRef")
        if iid is not None:
            op_qty[int(iid)] += parse_decimal(_get_ci(op, "Quantity")) or Decimal(0)
    pur_qty: dict[int, Decimal] = defaultdict(Decimal)
    for li in pur_items:
        h = pur_by_id.get(int(_get_ci(li, "PurchaseInvoiceRef") or 0))
        if h and _get_ci(h, "State") == 1 and (fiscal_period_id is None or int(_get_ci(h, "FiscalPeriodRef") or 0) == fiscal_period_id):
            pur_qty[int(_get_ci(li, "ItemRef"))] += parse_decimal(_get_ci(li, "Quantity")) or Decimal(0)
    sale_qty: dict[int, Decimal] = defaultdict(Decimal)
    for li in sale_items:
        h = sale_by_id.get(int(_get_ci(li, "SaleInvoiceRef") or 0))
        if h and _get_ci(h, "State") == 1 and (fiscal_period_id is None or int(_get_ci(h, "FiscalPeriodRef") or 0) == fiscal_period_id):
            sale_qty[int(_get_ci(li, "ItemRef"))] += parse_decimal(_get_ci(li, "Quantity")) or Decimal(0)

    stock_matches = 0
    for item in out_items:
        iid = int(item["external_id"])
        if op_qty[iid] + pur_qty[iid] - sale_qty[iid] == stock_by_item.get(iid, Decimal(0)):
            stock_matches += 1

    company_name = normalize_persian(f"{cfg.get('FirstName', '')} {cfg.get('LastName', '')}".strip() or cfg.get("CompanyName", ""))
    company_phone = normalize_phone(f"{cfg.get('CompanyPhonePrefix', '')}{cfg.get('CompanyPhone', '')}")

    return {
        "schema_version": PAYLOAD_SCHEMA_VERSION,
        "source_system": "sepidar",
        "source_file": db.path.name,
        "source_currency": source_currency,
        "fiscal_period_id": fiscal_period_id,
        "fiscal_period_title": fperiods.get(fiscal_period_id or -1),
        "company_hint": {"name": company_name or None, "phone": company_phone},
        "checks": {
            "stock_reconciliation_exact": stock_matches,
            "stock_reconciliation_total": len(out_items),
            "duplicate_title_count": sum(1 for c in seen_titles.values() if c > 1),
            "anomalies": anomalies[:25],
        },
        "counterparties": out_counterparties,
        "items": out_items,
        "invoices": out_invoices,
    }


# --------------------------------------------------------------------------- Holoo adapter (.bak + .xlsx/.csv)

def build_holoo_bak_payload(
    db: BakDatabase,
    *,
    currency_mode: str = "auto",
    auto_classify_auto_parts: bool = False,
    include_cancelled_invoices: bool = True,
) -> dict[str, Any]:
    """Extract products, categories, counterparties, and factors from a Holoo SQL Server `.bak`."""
    _, articles = db.find_table("ARTICLE", "Kala", "Product", "Products", "Goods")
    if not articles:
        raise ValueError(
            "جدول کالا (`ARTICLE` / `Kala` / `Product`) در بکاپ هلو یافت نشد. "
            "ابتدا دستور `inspect` را اجرا کنید تا نام دقیق جداول نمایش داده شود."
        )
    _, m_groups = db.find_table("M_Group", "MainGroup", "MGroup", "Main_Group")
    _, s_groups = db.find_table("S_Group", "SideGroup", "SGroup", "Side_Group", "SubGroup")
    _, customers = db.find_table("CUSTOMER", "Customers", "Ashkhas", "Party")
    _, fac_headers = db.find_table("FB1", "FAC1", "Factor", "Factors", "FactorHeader")
    _, fac_lines = db.find_table("AB1", "FAC2", "FactorItem", "FactorItems", "FactorDetail")

    # Holoo stores monetary amounts in Rial by default across Iran unless explicitly configured in Toman.
    source_currency = "rial" if currency_mode == "auto" else currency_mode

    main_group_map = {
        normalize_persian(_get_ci(g, "M_groupcode", "Main_Group", "Code", "ID")): normalize_persian(_get_ci(g, "M_groupname", "Name", "Title"))
        for g in m_groups
        if _get_ci(g, "M_groupcode", "Main_Group", "Code", "ID") is not None
    }
    side_group_map = {
        (
            normalize_persian(_get_ci(g, "M_groupcode", "Main_Group", "MainCode") or ""),
            normalize_persian(_get_ci(g, "S_groupcode", "Side_Group", "Code", "ID")),
        ): normalize_persian(_get_ci(g, "S_groupname", "Name", "Title"))
        for g in s_groups
        if _get_ci(g, "S_groupcode", "Side_Group", "Code", "ID") is not None
    }

    out_counterparties = []
    for c in customers:
        cid = _get_ci(c, "C_Code", "C_Code_C", "CustomerID", "ID")
        name = normalize_persian(_get_ci(c, "C_Name", "Name", "FullName", "Title"))
        if cid is None or not name:
            continue
        phone = normalize_phone(_get_ci(c, "C_Mobile", "Mobile", "C_Tel", "Tel", "Phone"))
        address = normalize_persian(_get_ci(c, "C_Address", "Address"))[:300] or None
        out_counterparties.append({
            "external_party_id": normalize_persian(cid),
            "name": name[:160],
            "kind": "organization" if bool(_get_ci(c, "Is_Company", "IsVendor", "Is_Seller")) else "person",
            "phone": phone,
            "address": address,
        })

    out_items = []
    anomalies: list[str] = []
    seen_titles: Counter[str] = Counter()
    seen_codes: set[str] = set()

    for idx, row in enumerate(articles, start=1):
        ext_id = normalize_persian(_get_ci(row, "A_Code", "ArticleID", "ProductID", "ID") or str(idx))
        code = normalize_persian(_get_ci(row, "A_Code_C", "A_Code", "Code", "SKU") or ext_id)
        if code in seen_codes:
            code = f"{code}-{idx}"
        seen_codes.add(code)

        title = normalize_persian(_get_ci(row, "A_Name", "Name", "Title", "ProductName"))[:200]
        if not title:
            continue
        seen_titles[title] += 1
        barcode = clean_barcode(_get_ci(row, "BarCode", "Barcode", "A_Barcode", "IranCode"))

        mg = normalize_persian(_get_ci(row, "Main_Group", "M_groupcode", "MainGroupCode") or "")
        sg = normalize_persian(_get_ci(row, "Side_Group", "S_groupcode", "SideGroupCode") or "")
        cat_name = side_group_map.get((mg, sg)) or main_group_map.get(mg) or normalize_persian(_get_ci(row, "Category", "GroupName")) or None
        cat_code = classify_auto_part(title) if auto_classify_auto_parts else None

        qty_dec = parse_decimal(_get_ci(row, "Few", "Exist", "Quantity", "Stock", "Mojoodi")) or Decimal(0)
        qty_int = max(0, int(qty_dec.quantize(Decimal("1"))))
        sale_toman = to_canonical_toman(_get_ci(row, "Sel_Price", "Sel_Price1", "SalePrice", "Price"), source_currency=source_currency)
        buy_toman = to_canonical_toman(_get_ci(row, "Buy_Price", "PurchasePrice", "LastBuyPrice", "AvgPrice"), source_currency=source_currency)
        if buy_toman and sale_toman and buy_toman > sale_toman:
            anomalies.append(f"قیمت خرید بالاتر از فروش: کد {code} ({title}) — خرید {buy_toman:,} / فروش {sale_toman:,} تومان")

        out_items.append({
            "external_id": ext_id,
            "code": code[:160],
            "barcode": barcode,
            "title": title,
            "category_code": cat_code,
            "category_name": cat_name,
            "quantity": qty_int,
            "sale_price": sale_toman,
            "purchase_price": buy_toman,
            "note": f"کد هلو: {code}",
        })

    # Optional Holoo factors (FB1/AB1 or FAC1/FAC2)
    valid_item_ids = {x["external_id"] for x in out_items}
    lines_by_fac: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for li in fac_lines:
        fcode = normalize_persian(_get_ci(li, "Fac_Code", "F_Code", "FactorID", "ID_Factor"))
        if fcode:
            lines_by_fac[fcode].append(li)

    out_invoices = []
    for idx, h in enumerate(fac_headers, start=1):
        fcode = normalize_persian(_get_ci(h, "Fac_Code", "F_Code", "FactorID", "ID") or str(idx))
        ftype_raw = str(_get_ci(h, "Fac_Type", "F_Type", "Type", "Kind") or "").strip().upper()
        # Classic Holoo codes: 'P' / 'KH' / 1 = purchase, 'S' / 'F' / 2 = sale
        if ftype_raw in {"P", "KH", "BUY", "PURCHASE", "1"}:
            inv_type = "purchase"
        elif ftype_raw in {"S", "F", "SELL", "SALE", "2"}:
            inv_type = "sale"
        else:
            continue
        is_deleted = bool(_get_ci(h, "Deleted", "IsDeleted", "Cancel", "IsCancelled"))
        if is_deleted and not include_cancelled_invoices:
            continue

        raw_lines = []
        for li in lines_by_fac.get(fcode, []):
            item_ref = normalize_persian(_get_ci(li, "A_Code", "ArticleID", "ProductID"))
            if item_ref not in valid_item_ids:
                continue
            q = max(1, int(parse_decimal(_get_ci(li, "Few_Article", "Few", "Quantity", "Count")) or 1))
            u = to_canonical_toman(_get_ci(li, "Price_BS", "Fee", "UnitPrice", "Price"), source_currency=source_currency) or 0
            lt = to_canonical_toman(_get_ci(li, "Sum_Price", "TotalPrice", "LineTotal"), source_currency=source_currency)
            raw_lines.append({
                "external_item_id": item_ref,
                "quantity": q,
                "unit_price": u,
                "line_total": lt if lt is not None else u * q,
            })
        lines = _consolidate_lines(raw_lines)
        if not lines:
            continue

        tot = to_canonical_toman(_get_ci(h, "Sum_Price", "TotalPrice", "NetPrice"), source_currency=source_currency)
        if tot is None:
            tot = sum(ln["line_total"] for ln in lines)
        status_tz = "cancelled" if is_deleted else "posted"
        prefix = "P" if inv_type == "purchase" else "S"
        kind_fa = "خرید" if inv_type == "purchase" else "فروش"
        date_val = str(_get_ci(h, "Fac_Date", "Date", "CreatedAt") or "")
        iso_date = date_val[:10] if re.match(r"^\d{4}-\d{2}-\d{2}", date_val) else None
        out_invoices.append({
            "invoice_type": inv_type,
            "status": status_tz,
            "external_id": f"{prefix.lower()}-{fcode}",
            "external_party_id": normalize_persian(_get_ci(h, "C_Code", "CustomerID")) or None,
            "title": f"فاکتور {kind_fa} هلو شماره {fcode}" + (" (باطل‌شده)" if is_deleted else ""),
            "invoice_number": f"HOL-{prefix}-{fcode}-{idx}",
            "document_code": f"HOL-{prefix}-{fcode}",
            "post_operation_id": f"holoo-import-{prefix.lower()}-{fcode}-{idx}",
            "cancel_operation_id": f"holoo-import-{prefix.lower()}-cancel-{fcode}-{idx}" if is_deleted else None,
            "date": iso_date,
            "posted_at": date_val if iso_date else None,
            "total_amount": tot,
            "lines": lines,
        })

    return {
        "schema_version": PAYLOAD_SCHEMA_VERSION,
        "source_system": "holoo",
        "source_file": db.path.name,
        "source_currency": source_currency,
        "fiscal_period_id": None,
        "fiscal_period_title": None,
        "company_hint": {"name": None, "phone": None},
        "checks": {
            "stock_reconciliation_exact": None,
            "stock_reconciliation_total": len(out_items),
            "duplicate_title_count": sum(1 for c in seen_titles.values() if c > 1),
            "anomalies": anomalies[:25],
        },
        "counterparties": out_counterparties,
        "items": out_items,
        "invoices": out_invoices,
    }


def build_tabular_payload(
    file_path: str | Path,
    *,
    source_system: str = "holoo",
    currency_mode: str = "auto",
    auto_classify_auto_parts: bool = False,
) -> dict[str, Any]:
    """Read a CSV or XLSX export from Holoo or Sepidar into the canonical Tanzim import payload."""
    path = Path(file_path)
    if not path.exists():
        raise FileNotFoundError(f"فایل یافت نشد: {path}")

    rows: list[dict[str, Any]] = []
    suffix = path.suffix.lower()
    if suffix == ".csv":
        with path.open("r", encoding="utf-8-sig", newline="") as fh:
            reader = csv.DictReader(fh)
            for row in reader:
                rows.append({normalize_persian(k): v for k, v in row.items() if k is not None})
    elif suffix in (".xlsx", ".xlsm"):
        try:
            import openpyxl
        except ImportError as exc:
            raise RuntimeError("برای خواندن فایل `.xlsx` کتابخانه `openpyxl` نیاز است (در venv بک‌اند نصب است یا خروجی CSV بدهید).") from exc
        wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
        ws = wb.active
        it = ws.iter_rows(values_only=True)
        headers = [normalize_persian(h) for h in next(it, ())]
        for raw_row in it:
            if not any(cell is not None and str(cell).strip() for cell in raw_row):
                continue
            rows.append({headers[i]: raw_row[i] for i in range(min(len(headers), len(raw_row))) if headers[i]})
    else:
        raise ValueError(f"فرمت پشتیبانی‌نشده: {suffix} (فرمت‌های مجاز: .bak, .csv, .xlsx)")

    # Detect currency from headers if auto
    all_headers = " ".join(rows[0].keys()) if rows else ""
    if currency_mode == "auto":
        source_currency = "toman" if ("تومان" in all_headers or "تومن" in all_headers) else "rial"
    else:
        source_currency = currency_mode

    def pick(row: dict[str, Any], aliases: list[str], *, exclude: tuple[str, ...] = ()) -> Any:
        # 1) Exact match (case-insensitive) in alias priority order
        lower_keys = {k.lower(): k for k in row}
        for alias in aliases:
            orig_key = lower_keys.get(alias.lower())
            if orig_key is not None and row[orig_key] not in (None, ""):
                return row[orig_key]
        # 2) Substring match in alias priority order, honoring exclusions
        excl_lower = tuple(e.lower() for e in exclude)
        for alias in aliases:
            al = alias.lower()
            for k, v in row.items():
                if v in (None, ""):
                    continue
                kl = k.lower()
                if excl_lower and any(ex in kl for ex in excl_lower):
                    continue
                if al in kl:
                    return v
        return None

    out_items = []
    anomalies: list[str] = []
    seen_titles: Counter[str] = Counter()
    seen_codes: set[str] = set()

    for idx, row in enumerate(rows, start=1):
        title = normalize_persian(
            pick(
                row,
                ["نام کالا", "شرح کالا", "نام محصول", "عنوان", "A_Name", "Title", "Name"],
                exclude=("گروه", "دسته", "category", "group", "مشتری", "طرف"),
            )
        )[:200]
        if not title:
            continue
        seen_titles[title] += 1
        code = normalize_persian(
            pick(
                row,
                ["کد کالا", "کد", "شناسه کالا", "SKU", "A_Code_C", "A_Code", "Code"],
                exclude=("بارکد", "barcode", "گروه", "group"),
            )
            or str(idx)
        )
        if code in seen_codes:
            code = f"{code}-{idx}"
        seen_codes.add(code)
        barcode = clean_barcode(pick(row, ["بارکد", "بارکد کالا", "BarCode", "Barcode"]))
        cat_name = (
            normalize_persian(
                pick(
                    row,
                    ["گروه فرعی", "گروه اصلی", "دسته بندی", "دسته‌بندی", "گروه کالا", "Category", "Group"],
                    exclude=("کد", "code"),
                )
            )
            or None
        )
        cat_code = classify_auto_part(title) if auto_classify_auto_parts else None
        qty_dec = parse_decimal(pick(row, ["موجودی", "تعداد", "موجودی فعلی", "Few", "Quantity", "Stock"])) or Decimal(0)
        qty_int = max(0, int(qty_dec.quantize(Decimal("1"))))
        buy_toman = to_canonical_toman(
            pick(
                row,
                ["قیمت خرید", "فی خرید", "بهای تمام شده", "Buy_Price", "PurchasePrice"],
                exclude=("فروش", "sale", "sell"),
            ),
            source_currency=source_currency,
        )
        sale_toman = to_canonical_toman(
            pick(
                row,
                ["قیمت فروش", "فی فروش", "قیمت مصرف کننده", "قیمت", "Sel_Price", "SalePrice", "Price"],
                exclude=("خرید", "buy", "purchase", "بهای"),
            ),
            source_currency=source_currency,
        )
        if buy_toman and sale_toman and buy_toman > sale_toman:
            anomalies.append(f"قیمت خرید بالاتر از فروش: کد {code} ({title}) — خرید {buy_toman:,} / فروش {sale_toman:,} تومان")
        label_fa = "هلو" if source_system == "holoo" else "سپیدار"
        out_items.append({
            "external_id": f"row-{idx}",
            "code": code[:160],
            "barcode": barcode,
            "title": title,
            "category_code": cat_code,
            "category_name": cat_name,
            "quantity": qty_int,
            "sale_price": sale_toman,
            "purchase_price": buy_toman,
            "note": f"کد {label_fa}: {code}",
        })

    return {
        "schema_version": PAYLOAD_SCHEMA_VERSION,
        "source_system": source_system,
        "source_file": path.name,
        "source_currency": source_currency,
        "fiscal_period_id": None,
        "fiscal_period_title": None,
        "company_hint": {"name": None, "phone": None},
        "checks": {
            "stock_reconciliation_exact": None,
            "stock_reconciliation_total": len(out_items),
            "duplicate_title_count": sum(1 for c in seen_titles.values() if c > 1),
            "anomalies": anomalies[:25],
        },
        "counterparties": [],
        "items": out_items,
        "invoices": [],
    }


def load_source_payload(
    input_path: str | Path,
    *,
    source: str = "auto",
    currency_mode: str = "auto",
    fiscal_period_id: int | None = None,
    auto_classify_auto_parts: bool = False,
    include_cancelled_invoices: bool = True,
) -> tuple[dict[str, Any], BakDatabase | None]:
    path = Path(input_path)
    if path.suffix.lower() == ".bak":
        db = read_bak_file(path)
        resolved = detect_bak_source(db) if source == "auto" else source
        if resolved == "sepidar":
            return (
                build_sepidar_payload(
                    db,
                    currency_mode=currency_mode,
                    fiscal_period_id=fiscal_period_id,
                    auto_classify_auto_parts=auto_classify_auto_parts,
                    include_cancelled_invoices=include_cancelled_invoices,
                ),
                db,
            )
        if resolved == "holoo":
            return (
                build_holoo_bak_payload(
                    db,
                    currency_mode=currency_mode,
                    auto_classify_auto_parts=auto_classify_auto_parts,
                    include_cancelled_invoices=include_cancelled_invoices,
                ),
                db,
            )
        raise ValueError(f"منبع ناشناخته: {resolved}")

    resolved = "holoo" if source == "auto" else source
    return (
        build_tabular_payload(
            path,
            source_system=resolved,
            currency_mode=currency_mode,
            auto_classify_auto_parts=auto_classify_auto_parts,
        ),
        None,
    )
