from fastapi.testclient import TestClient

from app.database import SessionLocal
from app.main import app
from app.models import User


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


def test_support_ticket_create_reply_and_notification():
    with TestClient(app) as client:
        admin_auth = _signup(client, "tkt_admin", "09128880001")
        user_auth = _signup(client, "tkt_user", "09128880002")

        with SessionLocal() as db:
            u = db.get(User, admin_auth["user"]["id"])
            assert u is not None
            u.role = "ADMIN"
            db.commit()

        h_admin = _headers(admin_auth, "tkt_admin")
        h_user = _headers(user_auth, "tkt_user")

        created = client.post(
            "/api/support/tickets",
            json={"kind": "issue", "subject": "مشکل اسکن", "message": "دوربین باز نشد"},
            headers=h_user,
        )
        assert created.status_code == 200, created.text
        tid = created.json()["id"]
        assert created.json()["status"] == "open"

        # Admin replies -> ticket becomes answered AND user gets an in-app notification
        replied = client.post(
            f"/api/admin/support/tickets/{tid}/reply",
            json={"message": "سلام، دسترسی دوربین را بررسی کنید."},
            headers=h_admin,
        )
        assert replied.status_code == 200, replied.text
        assert replied.json()["status"] == "answered"
        assert len(replied.json()["messages"]) == 2

        mine = client.get("/api/support/tickets/me", headers=h_user).json()
        assert mine["items"][0]["id"] == tid
        assert mine["items"][0]["messages"][1]["sender_role"] == "admin"

        notifs = client.get("/api/notifications/me?unread_only=true", headers=h_user).json()
        assert notifs["unread_count"] >= 1
        assert f"#{tid}" in notifs["items"][0]["title"]
