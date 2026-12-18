from __future__ import annotations

import argparse
import re
from pathlib import Path

from sqlalchemy import select

from ..database import SessionLocal
from ..models import User
from ..security import verify_password


def load_handoff_accounts(path: Path) -> dict[str, str]:
    content = path.read_text(encoding="utf-8-sig")
    accounts: dict[str, str] = {}
    for section in re.split(r"(?m)^##\s+", content):
        values = re.findall(r"(?m)^-\s*[^:\r\n]+:\s*`([^`]+)`\s*$", section)
        if len(values) < 2:
            continue
        username, password = values[:2]
        if username == "HosseinKM2000" or username.startswith("qa-gate7-tax-"):
            accounts[username] = password
    return accounts


def verify_accounts(path: Path) -> tuple[int, list[str]]:
    accounts = load_handoff_accounts(path)
    expected_usernames = {
        "HosseinKM2000",
        "qa-gate7-tax-auto-owner",
        "qa-gate7-tax-apparel-owner",
        "qa-gate7-tax-electronics-owner",
        "qa-gate7-tax-food-owner",
        "qa-gate7-tax-tools-owner",
    }
    if accounts.keys() != expected_usernames:
        missing = sorted(expected_usernames - accounts.keys())
        return 0, missing or ["handoff format or account set is invalid"]

    failures: list[str] = []
    with SessionLocal() as db:
        for username, password in accounts.items():
            user = db.scalar(select(User).where(User.username == username))
            if user is None or not user.is_active or not verify_password(password, user.hashed_password):
                failures.append(username)
            elif username == "HosseinKM2000" and not user.is_system_admin:
                failures.append(username)
    return len(accounts) - len(failures), failures


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify local QA login handoff without printing credentials.")
    parser.add_argument("--handoff", required=True, type=Path)
    args = parser.parse_args()
    passed, failures = verify_accounts(args.handoff)
    if failures:
        print(f"QA account credential check failed: {passed} verified; {len(failures)} failed.")
        for username in failures:
            print(f"FAIL {username}")
        return 1
    print(f"QA account credential check passed: {passed} accounts; credentials were not printed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
