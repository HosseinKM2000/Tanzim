from fastapi.testclient import TestClient

from app.database import SessionLocal
from app.main import app
from app.models import User, WebPushSubscription


def _signup(client: TestClient, username: str, phone: str) -> dict:
    resp = client.post(
        "/api/auth/signup",
        json={
            "username": username,
            "password": "Password123!",
            "phone": phone,
            "first_name": username,
            "last_name": "تست",
            "consent_version": "2026-11-29",
            "device_fingerprint": f"dev-{username}",
        },
        headers={"X-Device-Fingerprint": f"dev-{username}"},
    )
    assert resp.status_code in (200, 201), resp.text
    return resp.json()


def _headers(auth: dict, username: str) -> dict:
    return {
        "Authorization": f"Bearer {auth['access_token']}",
        "X-Device-Fingerprint": f"dev-{username}",
    }


def test_admin_can_send_targeted_and_broadcast_notifications_and_user_can_mark_read():
    with TestClient(app) as client:
        admin_auth = _signup(client, "notif_admin", "09129990001")
        user_a = _signup(client, "notif_user_a", "09129990002")
        user_b = _signup(client, "notif_user_b", "09129990003")

        with SessionLocal() as db:
            u = db.get(User, admin_auth["user"]["id"])
            assert u is not None
            u.role = "ADMIN"
            db.commit()

        h_admin = _headers(admin_auth, "notif_admin")
        h_a = _headers(user_a, "notif_user_a")
        h_b = _headers(user_b, "notif_user_b")

        # Non-admin cannot send
        forbidden = client.post(
            "/api/admin/notifications",
            json={"title": "تست", "body": "متن تست", "broadcast": True},
            headers=h_a,
        )
        assert forbidden.status_code == 403

        # Admin sends targeted notification to user A only
        sent = client.post(
            "/api/admin/notifications",
            json={
                "title": "دعوت به شاگرد",
                "body": "اپلیکیشن شاگرد آماده است",
                "kind": "promo",
                "action_url": "https://shagerdapp.ir",
                "action_label": "مشاهده شاگرد",
                "broadcast": False,
                "user_ids": [user_a["user"]["id"]],
            },
            headers=h_admin,
        )
        assert sent.status_code == 200, sent.text
        notif_id = sent.json()["ids"][0]

        # User A sees it, User B does not
        mine_a = client.get("/api/notifications/me?unread_only=true", headers=h_a).json()
        mine_b = client.get("/api/notifications/me?unread_only=true", headers=h_b).json()
        assert mine_a["unread_count"] == 1
        assert mine_a["items"][0]["id"] == notif_id
        assert mine_b["unread_count"] == 0

        # User A marks read
        r_read = client.post(f"/api/notifications/{notif_id}/read", headers=h_a)
        assert r_read.status_code == 200
        mine_a_after = client.get("/api/notifications/me?unread_only=true", headers=h_a).json()
        assert mine_a_after["unread_count"] == 0

        # Admin sees read_count == 1
        hist = client.get("/api/admin/notifications", headers=h_admin).json()
        row = next(item for item in hist["items"] if item["id"] == notif_id)
        assert row["read_count"] == 1


def test_user_can_register_rotate_and_remove_push_subscription():
    with TestClient(app) as client:
        auth = _signup(client, "push_user", "09129990004")
        headers = _headers(auth, "push_user")
        payload = {
            "endpoint": "https://push.example.test/subscription/first",
            "p256dh": "public-encryption-key",
            "auth": "auth-secret",
            "device_fingerprint": "dev-push_user",
        }

        created = client.put("/api/notifications/push/subscription", json=payload, headers=headers)
        assert created.status_code == 200, created.text

        rotated = client.put(
            "/api/notifications/push/subscription",
            json={**payload, "endpoint": "https://push.example.test/subscription/rotated"},
            headers=headers,
        )
        assert rotated.status_code == 200, rotated.text

        with SessionLocal() as db:
            rows = db.query(WebPushSubscription).filter_by(user_id=auth["user"]["id"]).all()
            assert len(rows) == 1
            assert rows[0].endpoint.endswith("/rotated")

        removed = client.delete(
            "/api/notifications/push/subscription?device_fingerprint=dev-push_user",
            headers=headers,
        )
        assert removed.status_code == 200, removed.text
        assert removed.json()["removed"] == 1
