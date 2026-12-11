import json
import os
import tempfile
import unittest
import uuid
from pathlib import Path

_db_path = Path(tempfile.mktemp(suffix="-legacy-cat-sync.db"))
os.environ["DATABASE_URL"] = f"sqlite:///{_db_path.as_posix()}"
os.environ["ENVIRONMENT"] = "test"
os.environ["SYSTEM_ADMIN_PASSWORD"] = "Test-only-system-admin-password-123!"

from fastapi.testclient import TestClient

from app.database import Base, SessionLocal, engine
from app.main import app
from app.services.subscription_service import seed_default_plans


class LegacyCategorySyncTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        Base.metadata.create_all(bind=engine)
        with SessionLocal() as db:
            seed_default_plans(db)
        cls.client = TestClient(app)

    def setUp(self) -> None:
        suffix = uuid.uuid4().hex[:8]
        phone = f"0912{int(suffix, 16) % 10_000_000:07d}"
        signup = self.client.post(
            "/api/auth/signup",
            json={
                "consent_version": "2026-11-29",
                "first_name": "Ghobar",
                "last_name": "Test",
                "username": f"ghobar_{suffix}",
                "phone": phone,
                "password": "StrongPass123!",
                "device_fingerprint": f"dev-{suffix}",
            },
        )
        self.assertEqual(signup.status_code, 201, signup.text)
        data = signup.json()
        self.headers = {
            "Authorization": f"Bearer {data['access_token']}",
            "X-Device-Fingerprint": f"dev-{suffix}",
            "X-Client-Data-Schema": "2",
        }

    def test_legacy_store_can_create_category_with_is_active_true_and_assign_product(self) -> None:
        cat_id = 3_541_566_548_749_000 + (uuid.uuid4().int % 1000)
        prod_id = 2_580_938_693_453_000 + (uuid.uuid4().int % 1000)

        res = self.client.post(
            "/api/sync/batch",
            headers=self.headers,
            data={
                "operations_json": json.dumps(
                    {
                        "operations": [
                            {
                                "operation_id": str(uuid.uuid4()),
                                "entity": "category",
                                "entity_id": cat_id,
                                "operation": "CREATE",
                                "payload": {
                                    "name": f"دسته تستی {uuid.uuid4().hex[:6]}",
                                    "is_active": True,
                                },
                            },
                            {
                                "operation_id": str(uuid.uuid4()),
                                "entity": "product",
                                "entity_id": prod_id,
                                "operation": "CREATE",
                                "payload": {
                                    "quantity": 5,
                                    "sale_price": 250000,
                                    "custom_label": "محصول تستی غبار",
                                    "category_id": cat_id,
                                    "catalog_product": {"id": 0, "name": "محصول تستی غبار"},
                                },
                            },
                        ]
                    }
                )
            },
        )
        self.assertEqual(res.status_code, 200, res.text)
        results = res.json()["results"]
        self.assertEqual(results[0]["status"], "applied", results)
        self.assertEqual(results[1]["status"], "applied", results)
        self.assertEqual(results[1]["record"]["category_id"], cat_id)


if __name__ == "__main__":
    unittest.main()
