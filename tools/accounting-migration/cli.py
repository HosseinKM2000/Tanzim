#!/usr/bin/env python3
"""Standalone CLI tool for inspecting, converting, and importing Sepidar & Holoo data into Tanzim.

Usage examples:
  python tools/accounting-migration/cli.py inspect --input Backup_Sepidar01.bak
  python tools/accounting-migration/cli.py export --input Backup_Sepidar01.bak --auto-classify-auto-parts --output payload.json --review-csv preview.csv
  python tools/accounting-migration/cli.py import-store --payload payload.json --store-id 59 --dry-run
  python tools/accounting-migration/cli.py import-store --payload payload.json --store-id 59 --apply
"""
from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path

# Ensure sibling modules resolve cleanly when invoked directly as a script
_TOOL_DIR = Path(__file__).resolve().parent
if str(_TOOL_DIR) not in sys.path:
    sys.path.insert(0, str(_TOOL_DIR))

from adapters import load_source_payload
from mssql_bak_reader import BakReaderError
from normalizers import export_review_csv
from tanzim_importer import import_payload_into_store


def _configure_utf8_stdout() -> None:
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass


def _print_payload_summary(payload: dict, bak_db=None) -> None:
    items = payload.get("items") or []
    invoices = payload.get("invoices") or []
    cps = payload.get("counterparties") or []
    checks = payload.get("checks") or {}
    in_stock = [i for i in items if (i.get("quantity") or 0) > 0]
    total_units = sum(int(i.get("quantity") or 0) for i in items)
    buy_val = sum(int(i.get("quantity") or 0) * int(i.get("purchase_price") or 0) for i in items)
    sell_val = sum(int(i.get("quantity") or 0) * int(i.get("sale_price") or 0) for i in items)

    print("==========================================")
    print(f"منبع تشخیص‌داده‌شده : {payload.get('source_system')} ({payload.get('source_file')})")
    print(f"واحد پول مبدا      : {payload.get('source_currency')} -> تبدیل‌شده به تومان استاندارد تنظیم")
    if payload.get("fiscal_period_title"):
        print(f"دوره مالی فعال     : {payload['fiscal_period_title']} (ID={payload.get('fiscal_period_id')})")
    hint = payload.get("company_hint") or {}
    if hint.get("name") or hint.get("phone"):
        print(f"مشخصات فروشگاه     : {hint.get('name') or '-'} | تلفن: {hint.get('phone') or '-'}")
    print("------------------------------------------")
    print(f"کل کالاها          : {len(items):,} قلم (موجود: {len(in_stock):,} | موجودی صفر: {len(items) - len(in_stock):,})")
    print(f"جمع موجودی         : {total_units:,} عدد")
    print(f"دارای بارکد        : {sum(1 for i in items if i.get('barcode')):,}")
    print(f"دارای قیمت فروش    : {sum(1 for i in items if i.get('sale_price') is not None):,} | قیمت خرید: {sum(1 for i in items if i.get('purchase_price') is not None):,}")
    print(f"ارزش خرید انبار    : {buy_val:,} تومان")
    print(f"ارزش فروش انبار    : {sell_val:,} تومان")
    print(f"طرف‌حساب‌ها         : {len(cps):,}")
    inv_counts = Counter((i["invoice_type"], i["status"]) for i in invoices)
    print(f"فاکتورها           : {len(invoices):,} ({dict(inv_counts)}) | کل ردیف‌ها: {sum(len(i.get('lines') or []) for i in invoices):,}")

    if checks.get("stock_reconciliation_exact") is not None:
        print(
            f"کنترل ریاضی موجودی : {checks['stock_reconciliation_exact']:,} / {checks['stock_reconciliation_total']:,} تطابق کامل"
        )
    if checks.get("duplicate_title_count"):
        print(f"عنوان‌های تکراری    : {checks['duplicate_title_count']} مورد (با کد SKU مجزا حفظ می‌شوند)")
    anomalies = checks.get("anomalies") or []
    if anomalies:
        print(f"هشدارها ({len(anomalies)}):")
        for msg in anomalies[:10]:
            print(f"  - {msg}")

    if bak_db is not None:
        print("------------------------------------------")
        print(f"تعداد جداول غیرخالی `.bak`: {len(bak_db.tables)} (صفحات 8KB: {bak_db.page_count})")
        top_tables = sorted(((len(r), name) for name, r in bak_db.tables.items()), reverse=True)[:15]
        for cnt, name in top_tables:
            print(f"  {cnt:6d} rows | {name}")
    print("==========================================")


def cmd_inspect(args: argparse.Namespace) -> int:
    payload, bak_db = load_source_payload(
        args.input,
        source=args.source,
        currency_mode=args.currency,
        fiscal_period_id=args.fiscal_period,
        auto_classify_auto_parts=args.auto_classify_auto_parts,
        include_cancelled_invoices=not args.exclude_cancelled,
    )
    _print_payload_summary(payload, bak_db)

    if args.dump_tables and bak_db is not None:
        dump_dir = Path(args.dump_tables)
        dump_dir.mkdir(parents=True, exist_ok=True)
        for full_name, rows in bak_db.tables.items():
            safe = full_name.replace(".", "__") + ".json"
            (dump_dir / safe).write_text(json.dumps(rows, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"تمامی {len(bak_db.tables)} جدول غیرخالی در {dump_dir} ذخیره شدند.")
    return 0


def cmd_export(args: argparse.Namespace) -> int:
    payload, bak_db = load_source_payload(
        args.input,
        source=args.source,
        currency_mode=args.currency,
        fiscal_period_id=args.fiscal_period,
        auto_classify_auto_parts=args.auto_classify_auto_parts,
        include_cancelled_invoices=not args.exclude_cancelled,
    )
    _print_payload_summary(payload, bak_db)

    out_path = Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"فایل استاندارد ورود به تنظیم ساخته شد: {out_path} ({out_path.stat().st_size:,} bytes)")

    if args.review_csv:
        csv_path = export_review_csv(payload, args.review_csv)
        print(f"فایل CSV بازبینی انسانی ساخته شد: {csv_path}")
    return 0


def cmd_import_store(args: argparse.Namespace) -> int:
    payload_path = Path(args.payload)
    if not payload_path.exists():
        raise FileNotFoundError(f"فایل payload یافت نشد: {payload_path}")
    payload = json.loads(payload_path.read_text(encoding="utf-8"))

    apply_changes = bool(args.apply)
    if not apply_changes:
        print("اجرا در حالت آزمایشی (DRY-RUN) — هیچ تغییری در دیتابیس ذخیره نمی‌شود. برای ثبت واقعی `--apply` را اضافه کنید.")

    summary = import_payload_into_store(
        payload,
        store_id=args.store_id,
        apply=apply_changes,
        allow_non_empty=bool(args.allow_non_empty),
        create_missing_categories=bool(args.create_missing_categories),
        backend_dir=args.backend_dir,
    )
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="tanzim-accounting-migration",
        description="ابزار مستقل بازیابی و انتقال داده از سپیدار و هلو به تنظیم (خارج از اپلیکیشن)",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    for name, help_text in [
        ("inspect", "بررسی فقط‌خواندنی بکاپ .bak یا خروجی اکسل/CSV سپیدار و هلو"),
        ("export", "تبدیل فایل سپیدار/هلو به JSON استاندارد تنظیم و CSV بازبینی"),
    ]:
        p = sub.add_parser(name, help=help_text)
        p.add_argument("--input", required=True, help="مسیر فایل `.bak`، `.xlsx` یا `.csv`")
        p.add_argument("--source", choices=["auto", "sepidar", "holoo"], default="auto", help="نرم‌افزار مبدا")
        p.add_argument("--currency", choices=["auto", "rial", "toman"], default="auto", help="واحد پول فایل مبدا")
        p.add_argument("--fiscal-period", type=int, default=None, help="شناسه دوره مالی (اختیاری، فقط سپیدار)")
        p.add_argument("--auto-classify-auto-parts", action="store_true", help="دسته‌بندی هوشمند کالاها در ۲۶ دسته لوازم یدکی خودرو")
        p.add_argument("--exclude-cancelled", action="store_true", help="حذف فاکتورهای باطل‌شده/معلق از خروجی")
        if name == "inspect":
            p.add_argument("--dump-tables", default=None, help="مسیر اختیاری برای استخراج خام تمام جداول غیرخالی `.bak`")
            p.set_defaults(func=cmd_inspect)
        else:
            p.add_argument("--output", required=True, help="مسیر فایل JSON خروجی برای مرحله import-store")
            p.add_argument("--review-csv", default=None, help="مسیر اختیاری فایل CSV بازبینی انسانی در اکسل")
            p.set_defaults(func=cmd_export)

    imp = sub.add_parser("import-store", help="ورود اتمی فایل JSON به یک پروفایل/فروشگاه تنظیم (پیش‌فرض: dry-run)")
    imp.add_argument("--payload", required=True, help="مسیر فایل JSON ساخته‌شده توسط دستور export")
    imp.add_argument("--store-id", type=int, required=True, help="شناسه فروشگاه مقصد (`stores.id`)")
    imp.add_argument("--apply", action="store_true", help="اعمال و Commit واقعی در دیتابیس (بدون این فلگ فقط Dry-Run اجرا می‌شود)")
    imp.add_argument("--allow-non-empty", action="store_true", help="اجازه ورود به فروشگاهی که از قبل کالا دارد")
    imp.add_argument("--create-missing-categories", action="store_true", help="ساخت خودکار دسته‌بندی‌های مبدا (هلو/سپیدار) اگر در فروشگاه نبودند")
    imp.add_argument("--backend-dir", default=None, help="مسیر پوشه backend تنظیم (اختیاری)")
    imp.set_defaults(func=cmd_import_store)

    return parser


def main(argv: list[str] | None = None) -> int:
    _configure_utf8_stdout()
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return args.func(args)
    except (BakReaderError, ValueError, FileNotFoundError, RuntimeError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
