"""
Isolated QA CLI wrapper for staging a verified catalog batch bundle.
Refuses production environments and requires explicit --confirm-isolated-qa-db
for any non-dry-run execution. Never hardcodes credentials.

Example:
  ENVIRONMENT=qa CATALOG_ON_DEMAND_ADOPTION_ENABLED=true \
  CATALOG_REFERENCE_MEDIA_V1_ENABLED=true \
  python backend/scripts/qa_import_catalog_batch.py \
    --zip path/to/bundle.zip \
    --industry-id 1 \
    --admin-username qa_admin \
    --dry-run
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import select

from app.config import settings
from app.database import SessionLocal
from app.models import User
from app.services.catalog_batch_qa_adapter import stage_qa_connector_batch


def main() -> int:
    parser = argparse.ArgumentParser(description="Auditable QA-only catalog batch staging CLI")
    parser.add_argument("--zip", required=True, help="Path to source batch ZIP")
    parser.add_argument("--industry-id", required=True, type=int, help="Target Industry ID")
    parser.add_argument("--admin-username", required=True, help="Platform admin username in QA DB")
    parser.add_argument("--family-slug", default="auto-connectors", help="CatalogFamily slug")
    parser.add_argument("--family-name-fa", default="سوکت‌ها و کانکتورها", help="CatalogFamily Persian name")
    parser.add_argument("--ledger", default=None, help="Path to QA mapping ledger JSON")
    parser.add_argument("--dry-run", action="store_true", help="Verify and plan without DB writes")
    parser.add_argument(
        "--confirm-isolated-qa-db",
        action="store_true",
        help="Explicit acknowledgement that DATABASE_URL points to a disposable QA DB",
    )
    parser.add_argument("--out-json", default=None, help="Optional output path for JSON report")
    args = parser.parse_args()

    if settings.ENVIRONMENT not in {"qa", "test"}:
        print(f"REFUSED: ENVIRONMENT must be 'qa' or 'test', got {settings.ENVIRONMENT!r}", file=sys.stderr)
        return 2
    if not args.dry_run and not args.confirm_isolated_qa_db:
        print("REFUSED: non-dry-run requires --confirm-isolated-qa-db", file=sys.stderr)
        return 2

    with SessionLocal() as db:
        admin = db.scalar(select(User).where(User.username == args.admin_username))
        if admin is None:
            print(f"ERROR: admin user {args.admin_username!r} not found", file=sys.stderr)
            return 1

        report = stage_qa_connector_batch(
            db,
            zip_path=args.zip,
            industry_id=args.industry_id,
            actor=admin,
            family_slug=args.family_slug,
            family_name_fa=args.family_name_fa,
            ledger_path=args.ledger,
            dry_run=args.dry_run,
        )

    rendered = json.dumps(report, ensure_ascii=False, indent=2)
    if args.out_json:
        Path(args.out_json).write_text(rendered, encoding="utf-8")
    else:
        print(rendered)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
