"""Secure one-time permanent administrator bootstrap.

Usage (PowerShell):
  $env:SYSTEM_ADMIN_PASSWORD = Read-Host "Temporary bootstrap password"
  python -m app.bootstrap_admin --username admin_1

Set SYSTEM_ADMIN_PASSWORD through the deployment secret manager, run this
command once, and then remove the variable from the environment.
"""

import argparse

from .database import SessionLocal
from .config import settings
from .services.bootstrap_service import ensure_system_admin
from .services.subscription_service import seed_default_plans


def main() -> None:
    parser = argparse.ArgumentParser(description="Initialize the permanent administrator.")
    parser.add_argument("--username", help="Login name to use on first creation")
    args = parser.parse_args()
    if not settings.SYSTEM_ADMIN_PASSWORD:
        raise SystemExit("SYSTEM_ADMIN_PASSWORD is required")
    with SessionLocal() as db:
        seed_default_plans(db)
        ensure_system_admin(db, username=args.username)
    print("Permanent system administrator is ready.")


if __name__ == "__main__":
    main()
