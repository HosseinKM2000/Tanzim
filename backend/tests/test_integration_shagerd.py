from __future__ import annotations

from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base, get_db
from app.main import app
from app.models import Industry, User
from app.security import hash_password
from app.services.store_service import create_owner_store
from app.services.subscription_service import seed_default_plans


def _make_client():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    TestingSession = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    Base.metadata.create_all(bind=engine)

    with TestingSession() as db:
        ind = Industry(name="عمومی", is_active=True)
        db.add(ind)
        db.flush()
        seed_default_plans(db)
        admin = User(
            username="plat_admin",
            phone="09190000001",
            role="ADMIN",
            hashed_password=hash_password("Pass1234!"),
            industry_id=ind.id,
        )
        owner = User(
            username="owner_store",
            phone="09120000002",
            role="USER",
            hashed_password=hash_password("Pass1234!"),
            industry_id=ind.id,
        )
        db.add_all([admin, owner])
        db.flush()
        create_owner_store(db, admin)
        ctx = create_owner_store(db, owner)
        db.commit()
        owner_id = owner.id
        store_id = ctx.store.id

    def override_get_db():
        with TestingSession() as db:
            yield db

    app.dependency_overrides[get_db] = override_get_db
    return TestClient(app), owner_id, store_id


def test_integration_auth_and_subscription_management(monkeypatch):
    client, owner_id, store_id = _make_client()
    try:
        monkeypatch.delenv("SHAGERD_INTEGRATION_TOKEN", raising=False)
        r503 = client.get("/api/integration/shagerd/overview")
        assert r503.status_code == 503

        monkeypatch.setenv("SHAGERD_INTEGRATION_TOKEN", "secret-test-token")
        r401 = client.get("/api/integration/shagerd/overview", headers={"X-Integration-Token": "wrong"})
        assert r401.status_code == 401

        hdr = {"X-Integration-Token": "secret-test-token"}

        ov = client.get("/api/integration/shagerd/overview", headers=hdr)
        assert ov.status_code == 200
        assert "stats" in ov.json() and "payments" in ov.json()

        stores = client.get("/api/integration/shagerd/stores?q=09120000002", headers=hdr)
        assert stores.status_code == 200
        assert len(stores.json()) == 1

        exp = (datetime.now(timezone.utc) + timedelta(days=30)).isoformat()
        sub = client.patch(
            f"/api/integration/shagerd/users/{owner_id}/subscription",
            headers=hdr,
            json={"plan": "pro", "subscription_expires_at": exp},
        )
        assert sub.status_code == 200, sub.text
        assert sub.json()["plan"] == "pro"

        grant = client.post(
            "/api/integration/shagerd/grants",
            headers=hdr,
            json={
                "request_id": "shg-grant-1",
                "store_id": store_id,
                "plan_id": "vip",
                "source": "support",
                "reason": "تست اعطای هدیه",
                "starts_at": datetime.now(timezone.utc).isoformat(),
                "ends_at": (datetime.now(timezone.utc) + timedelta(days=7)).isoformat(),
            },
        )
        assert grant.status_code == 201, grant.text
        gid = grant.json()["id"]

        rev = client.post(
            f"/api/integration/shagerd/grants/{gid}/revoke",
            headers=hdr,
            json={"reason": "پایان تست"},
        )
        assert rev.status_code == 200
        assert rev.json()["revoked_at"] is not None

        notif = client.post(
            "/api/integration/shagerd/notifications",
            headers=hdr,
            json={
                "title": "اعلان از پنل شاگرد",
                "body": "اشتراک شما فعال شد.",
                "kind": "success",
                "user_ids": [owner_id],
            },
        )
        assert notif.status_code == 200
        assert notif.json()["created_count"] == 1
        assert notif.json()["missing_user_ids"] == []

        missing = client.post(
            "/api/integration/shagerd/notifications",
            headers=hdr,
            json={
                "title": "اعلان برای کاربر حذف‌شده",
                "body": "نباید ۵۰۰ شود.",
                "kind": "warning",
                "user_ids": [276],
            },
        )
        assert missing.status_code == 404
        detail = missing.json()["detail"]
        assert detail["code"] == "TARGET_USERS_NOT_FOUND"
        assert detail["missing_user_ids"] == [276]

        partial = client.post(
            "/api/integration/shagerd/notifications",
            headers=hdr,
            json={
                "title": "اعلان مخلوط",
                "body": "فقط کاربرهای موجود ثبت شوند.",
                "kind": "info",
                "user_ids": [owner_id, 276],
            },
        )
        assert partial.status_code == 200
        body = partial.json()
        assert body["created_count"] == 1
        assert body["missing_user_ids"] == [276]
    finally:
        app.dependency_overrides.clear()
