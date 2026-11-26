from fastapi.testclient import TestClient
import pytest
from sqlalchemy import select

from app.database import Base, engine
from app.main import app
from app.models import LoginOtpCode, Store, StoreMembership, User
from app.services.otp_service import DEMO_PHONES, hash_otp_code


@pytest.fixture(autouse=True)
def setup_test_db():
    Base.metadata.create_all(bind=engine)
    yield


@pytest.fixture
def client():
    with TestClient(app) as test_client:
        yield test_client


def test_otp_request_and_verify_new_user(client: TestClient):
    phone = "09129991122"
    device_fp = "device-test-otp-1"

    # 1. Request OTP
    req_resp = client.post("/api/auth/otp/request", json={"phone": phone})
    assert req_resp.status_code == 200
    data = req_resp.json()
    assert data["success"] is True
    assert data["cooldown"] == 60
    assert data["expires_in"] == 180

    # Retrieve the generated code from database for testing
    from app.database import SessionLocal
    with SessionLocal() as db:
        code_record = db.scalar(
            select(LoginOtpCode)
            .where(LoginOtpCode.phone == phone)
            .order_by(LoginOtpCode.created_at.desc())
        )
        assert code_record is not None
        # Verify hash matches some 5-digit number
        found_code = None
        for cand in range(10000, 100000):
            if hash_otp_code(phone, str(cand)) == code_record.code_hash:
                found_code = str(cand)
                break
        assert found_code is not None

    # 2. Test Invalid Code
    fail_resp = client.post("/api/auth/otp/verify", json={
        "phone": phone,
        "code": "00000",
        "device_fingerprint": device_fp,
    })
    assert fail_resp.status_code == 400
    assert "OTP_INVALID_CODE" in fail_resp.json()["detail"]

    # 3. Test Valid Code -> Should auto-create user and return TokenResponse
    verify_resp = client.post("/api/auth/otp/verify", json={
        "phone": phone,
        "code": found_code,
        "device_fingerprint": device_fp,
    })
    assert verify_resp.status_code == 200
    auth_data = verify_resp.json()
    assert "access_token" in auth_data
    assert auth_data["token_type"] == "bearer"
    assert auth_data["user"]["phone"] == phone
    assert auth_data["user"]["store_id"] is not None

    # Verify user exists in database with an owner store
    with SessionLocal() as db:
        user = db.scalar(select(User).where(User.phone == phone))
        assert user is not None
        membership = db.scalar(select(StoreMembership).where(StoreMembership.user_id == user.id))
        assert membership is not None
        assert membership.store_id == auth_data["user"]["store_id"]


def test_otp_cooldown_rate_limit(client: TestClient):
    phone = "09128882233"
    r1 = client.post("/api/auth/otp/request", json={"phone": phone})
    assert r1.status_code == 200

    # Second request immediately should be rate-limited by cooldown
    r2 = client.post("/api/auth/otp/request", json={"phone": phone})
    assert r2.status_code == 429
    assert r2.json()["detail"] == "OTP_COOLDOWN_ACTIVE"
    assert "Retry-After" in r2.headers


def test_otp_demo_number(client: TestClient):
    demo_phone = "09120000000"
    device_fp = "device-demo-test"

    req_resp = client.post("/api/auth/otp/request", json={"phone": demo_phone})
    assert req_resp.status_code == 200

    # Fixed demo code 12345
    verify_resp = client.post("/api/auth/otp/verify", json={
        "phone": demo_phone,
        "code": "12345",
        "device_fingerprint": device_fp,
    })
    assert verify_resp.status_code == 200
    assert "access_token" in verify_resp.json()


def test_otp_persian_digits_normalization(client: TestClient):
    persian_phone = "۰۹۱۲۷۷۷۳۳۴۴"
    device_fp = "device-persian-digit"

    req_resp = client.post("/api/auth/otp/request", json={"phone": persian_phone})
    assert req_resp.status_code == 200

    from app.database import SessionLocal
    with SessionLocal() as db:
        code_record = db.scalar(
            select(LoginOtpCode)
            .where(LoginOtpCode.phone == "09127773344")
            .order_by(LoginOtpCode.created_at.desc())
        )
        assert code_record is not None
        found_code = None
        for cand in range(10000, 100000):
            if hash_otp_code("09127773344", str(cand)) == code_record.code_hash:
                found_code = str(cand)
                break
        assert found_code is not None

    # Verify using Persian digits for code
    persian_code = found_code.translate(str.maketrans("0123456789", "۰۱۲۳۴۵۶۷۸۹"))
    verify_resp = client.post("/api/auth/otp/verify", json={
        "phone": persian_phone,
        "code": persian_code,
        "device_fingerprint": device_fp,
    })
    assert verify_resp.status_code == 200
    assert verify_resp.json()["user"]["phone"] == "09127773344"
