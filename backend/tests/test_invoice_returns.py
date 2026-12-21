import hashlib
import json
import unittest
from datetime import datetime, timezone

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.database import Base, SessionLocal, engine
from app.main import app
from app.models import (
    InventoryItem,
    Invoice,
    InvoiceLine,
    InvoiceReturn,
    InvoiceReturnLine,
    Store,
    StoreMembership,
    StoreRole,
    SyncOperation,
    User,
)
from app.schemas import SyncOperationIn
from app.routers.sync import _authorize_operation
from app.services.bootstrap_service import ensure_system_admin
from app.services.invoice_service import return_invoice
from app.services.store_authorization import normalize_permissions
from app.services.store_service import attach_store_context
from app.services.subscription_service import seed_default_plans


def _mobile(seed: str) -> str:
    digits = int(hashlib.sha256(seed.encode()).hexdigest()[:12], 16) % 1_000_000_000
    return f"09{digits:09d}"


class InvoiceReturnApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        Base.metadata.create_all(bind=engine)
        with SessionLocal() as db:
            seed_default_plans(db)
            ensure_system_admin(db)
        cls.client = TestClient(app)
        signup = cls.client.post("/api/auth/signup", json={
            "consent_version": "2026-11-29",
            "first_name": "Return",
            "last_name": "Tester",
            "username": "invoice-return-owner",
            "phone": _mobile("invoice-return-owner"),
            "password": "StrongPass123!",
            "device_fingerprint": "invoice-return-device",
        })
        assert signup.status_code == 201, signup.text
        cls.user_id = signup.json()["user"]["id"]
        cls.headers = {
            "Authorization": f"Bearer {signup.json()['access_token']}",
            "X-Device-Fingerprint": "invoice-return-device",
            "X-Client-Data-Schema": "2",
        }
        with SessionLocal() as db:
            user = db.get(User, cls.user_id)
            store = user.store_memberships[0].store
            cls.store_id = store.id
            user.plan = store.plan = "pro"
            db.commit()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.client.close()

    def push(self, operations: list[dict]):
        return self.client.post(
            "/api/sync/batch",
            headers=self.headers,
            data={"operations_json": json.dumps({"operations": operations})},
        )

    def create_product(self, product_id: int, quantity: int, label: str) -> None:
        result = self.push([{
            "operation_id": f"return-product-{product_id}",
            "entity": "product",
            "entity_id": product_id,
            "operation": "CREATE",
            "payload": {
                "quantity": quantity,
                "sale_price": 1000,
                "purchase_price": 600,
                "custom_label": label,
                "catalog_product": {"id": 0, "name": label},
            },
        }]).json()["results"][0]
        self.assertEqual(result["status"], "applied", result)

    def post_invoice(self, invoice_id: int, invoice_type: str, product_id: int, quantity: int) -> dict:
        result = self.push([{
            "operation_id": f"return-invoice-{invoice_id}",
            "entity": "invoice",
            "entity_id": invoice_id,
            "operation": "CREATE",
            "payload": {
                "invoice_type": invoice_type,
                "title": f"Return fixture {invoice_id}",
                "lines": [{
                    "product_id": product_id,
                    "product_name": f"Snapshot {product_id}",
                    "quantity": quantity,
                    "unit": "unit",
                    "pack_size": None,
                    "unit_price": 500,
                }],
            },
        }]).json()["results"][0]
        self.assertEqual(result["status"], "applied", result)
        return result

    def test_partial_return_sale_creates_auditable_document_and_history(self) -> None:
        product_id, invoice_id = 1_800_000_100_001, 1_800_000_100_002
        self.create_product(product_id, 5, "Sale return product")
        posted = self.post_invoice(invoice_id, "sale", product_id, 3)
        self.assertEqual(posted["record"]["products"][0]["quantity"], 2)
        self.assertEqual(posted["record"]["invoice"]["inventory_effect"], "applied")
        self.assertEqual(posted["record"]["invoice"]["returns"], [])

        operation = {
            "operation_id": "return-sale-partial-1",
            "entity": "invoice",
            "entity_id": invoice_id,
            "operation": "UPDATE",
            "payload": {
                "action": "return",
                "reason": "کالای معیوب",
                "note": "مرجوعی یک عدد",
                "items": [{"product_id": product_id, "base_quantity": 1}],
            },
            "client_occurred_at": "2026-12-21T10:00:00Z",
        }
        result = self.push([operation]).json()["results"][0]
        self.assertEqual(result["status"], "applied", result)
        self.assertEqual(result["record"]["products"][0]["quantity"], 3)
        invoice = result["record"]["invoice"]
        self.assertEqual(invoice["status"], "posted")
        self.assertEqual(invoice["inventory_effect"], "partially_reversed")
        self.assertEqual(invoice["lines"][0]["returned_base_quantity"], 1)
        self.assertEqual(len(invoice["returns"]), 1)
        doc = invoice["returns"][0]
        self.assertEqual(doc["kind"], "partial")
        self.assertEqual(doc["status"], "applied")
        self.assertEqual(doc["reason"], "کالای معیوب")
        self.assertEqual(doc["note"], "مرجوعی یک عدد")
        self.assertEqual(doc["operation_id"], "return-sale-partial-1")
        self.assertTrue(doc["document_code"].startswith("RTN-"))
        self.assertEqual(doc["actor_user_id"], self.user_id)
        self.assertEqual(doc["lines"][0]["quantity"], 1)
        self.assertEqual(doc["lines"][0]["before_quantity"], 2)
        self.assertEqual(doc["lines"][0]["after_quantity"], 3)
        self.assertEqual(doc["lines"][0]["delta"], 1)

        replay = self.push([operation]).json()["results"][0]
        self.assertEqual(replay, result)
        with SessionLocal() as db:
            self.assertEqual(db.get(InventoryItem, product_id).quantity, 3)
            self.assertEqual(db.query(InvoiceReturn).filter_by(invoice_id=invoice_id).count(), 1)
            self.assertEqual(db.query(InvoiceReturnLine).count() >= 1, True)

        history = self.client.get(f"/api/invoices/{invoice_id}", headers=self.headers)
        self.assertEqual(history.status_code, 200, history.text)
        self.assertEqual(history.json()["inventory_effect"], "partially_reversed")
        self.assertEqual(history.json()["returns"][0]["document_code"], doc["document_code"])
        returns = self.client.get(f"/api/invoices/{invoice_id}/returns", headers=self.headers)
        self.assertEqual(returns.status_code, 200, returns.text)
        self.assertEqual([item["document_code"] for item in returns.json()], [doc["document_code"]])

    def test_partial_purchase_return_and_insufficient_stock_conflict(self) -> None:
        product_id, invoice_id = 1_800_000_110_001, 1_800_000_110_002
        self.create_product(product_id, 0, "Purchase return product")
        posted = self.post_invoice(invoice_id, "purchase", product_id, 5)
        self.assertEqual(posted["record"]["products"][0]["quantity"], 5)
        consumed = self.push([{
            "operation_id": "return-purchase-consume",
            "entity": "invoice",
            "entity_id": invoice_id + 1,
            "operation": "CREATE",
            "payload": {
                "invoice_type": "sale",
                "title": "Consume purchased stock",
                "lines": [{"product_id": product_id, "quantity": 4, "unit": "unit", "unit_price": 100}],
            },
        }]).json()["results"][0]
        self.assertEqual(consumed["status"], "applied", consumed)
        refused = self.push([{
            "operation_id": "return-purchase-too-much",
            "entity": "invoice",
            "entity_id": invoice_id,
            "operation": "UPDATE",
            "payload": {
                "action": "return",
                "reason": "مرجوعی به تامین‌کننده",
                "items": [{"product_id": product_id, "base_quantity": 2}],
            },
        }]).json()["results"][0]
        self.assertEqual((refused["status"], refused["error"]), ("conflict", "INSUFFICIENT_REVERSAL_STOCK"))
        with SessionLocal() as db:
            self.assertEqual(db.get(InventoryItem, product_id).quantity, 1)
            invoice = db.get(Invoice, invoice_id)
            self.assertEqual((invoice.status, invoice.inventory_effect), ("posted", "applied"))
            self.assertEqual(db.query(InvoiceReturn).filter_by(invoice_id=invoice_id).count(), 0)

        partial = self.push([{
            "operation_id": "return-purchase-partial",
            "entity": "invoice",
            "entity_id": invoice_id,
            "operation": "UPDATE",
            "payload": {
                "action": "return",
                "reason": "مرجوعی به تامین‌کننده",
                "items": [{"product_id": product_id, "base_quantity": 1}],
            },
        }]).json()["results"][0]
        self.assertEqual(partial["status"], "applied", partial)
        self.assertEqual(partial["record"]["products"][0]["quantity"], 0)
        line = partial["record"]["return"]["lines"][0]
        self.assertEqual((line["delta"], line["after_quantity"]), (-1, 0))

    def test_full_cancel_after_several_partials_and_over_return(self) -> None:
        product_id, invoice_id = 1_800_000_120_001, 1_800_000_120_002
        self.create_product(product_id, 5, "Full return product")
        self.post_invoice(invoice_id, "sale", product_id, 3)
        for index, quantity in enumerate((1, 1), start=1):
            result = self.push([{
                "operation_id": f"return-multi-{index}",
                "entity": "invoice",
                "entity_id": invoice_id,
                "operation": "UPDATE",
                "payload": {
                    "action": "return",
                    "reason": "مرجوعی مرحله‌ای",
                    "items": [{"product_id": product_id, "base_quantity": quantity}],
                },
            }]).json()["results"][0]
            self.assertEqual(result["status"], "applied", result)
            self.assertEqual(result["record"]["invoice"]["inventory_effect"], "partially_reversed")
        over = self.push([{
            "operation_id": "return-over",
            "entity": "invoice",
            "entity_id": invoice_id,
            "operation": "UPDATE",
            "payload": {
                "action": "return",
                "reason": "بیش از باقی‌مانده",
                "items": [{"product_id": product_id, "base_quantity": 2}],
            },
        }]).json()["results"][0]
        self.assertEqual((over["status"], over["error"]), ("conflict", "INVOICE_RETURN_QUANTITY_EXCEEDED"))
        cancelled = self.push([{
            "operation_id": "return-multi-full",
            "entity": "invoice",
            "entity_id": invoice_id,
            "operation": "UPDATE",
            "payload": {"action": "cancel", "reason": "لغو کامل پس از مرجوعی", "note": "پایان کار"},
        }]).json()["results"][0]
        self.assertEqual(cancelled["status"], "applied", cancelled)
        self.assertEqual(cancelled["record"]["products"][0]["quantity"], 5)
        invoice = cancelled["record"]["invoice"]
        self.assertEqual((invoice["status"], invoice["inventory_effect"]), ("cancelled", "fully_reversed"))
        self.assertEqual(len(invoice["returns"]), 3)
        full_doc = invoice["returns"][-1]
        self.assertEqual(full_doc["kind"], "full")
        self.assertEqual(full_doc["lines"][0]["quantity"], 1)
        self.assertEqual(full_doc["lines"][0]["before_quantity"], 4)
        self.assertEqual(full_doc["lines"][0]["after_quantity"], 5)
        self.assertEqual(invoice["lines"][0]["returned_base_quantity"], 3)

        noop = self.push([{
            "operation_id": "return-multi-full-again",
            "entity": "invoice",
            "entity_id": invoice_id,
            "operation": "UPDATE",
            "payload": {"action": "cancel", "reason": "تلاش دوباره"},
        }]).json()["results"][0]
        self.assertEqual(noop["status"], "applied", noop)
        self.assertEqual(noop["record"]["invoice"]["status"], "cancelled")
        self.assertEqual(noop["record"]["products"][0]["quantity"], 5)
        self.assertEqual(len(noop["record"]["invoice"]["returns"]), 3)
        with SessionLocal() as db:
            self.assertEqual(db.get(InventoryItem, product_id).quantity, 5)
            self.assertEqual(db.query(InvoiceReturn).filter_by(invoice_id=invoice_id).count(), 3)

    def test_return_requires_reason_and_permission_is_separate_from_cancel(self) -> None:
        product_id, invoice_id = 1_800_000_130_001, 1_800_000_130_002
        self.create_product(product_id, 5, "Permission product")
        self.post_invoice(invoice_id, "sale", product_id, 2)
        missing_reason = self.push([{
            "operation_id": "return-without-reason",
            "entity": "invoice",
            "entity_id": invoice_id,
            "operation": "UPDATE",
            "payload": {"action": "return", "items": [{"product_id": product_id, "base_quantity": 1}]},
        }]).json()["results"][0]
        self.assertEqual((missing_reason["status"], missing_reason["error"]), ("fatal_error", "INVOICE_RETURN_REASON_REQUIRED"))
        with SessionLocal() as db:
            self.assertEqual(db.get(InventoryItem, product_id).quantity, 3)

        self.assertIn("invoices.return", normalize_permissions(["invoices.return"]))
        with SessionLocal() as db:
            role = StoreRole(store_id=self.store_id, name="Returnless", permissions_json=json.dumps([
                "products.view", "invoices.view", "invoices.post", "invoices.cancel",
            ]))
            db.add(role)
            db.flush()
            member = User(
                first_name="No",
                last_name="Return",
                username="invoice-returnless-member",
                hashed_password="x",
                plan="pro",
                industry_id=db.get(User, self.user_id).industry_id,
            )
            db.add(member)
            db.flush()
            db.add(StoreMembership(
                store_id=self.store_id,
                user_id=member.id,
                role_id=role.id,
                status="active",
                is_owner=False,
                authorization_checked_at=datetime.now(timezone.utc),
            ))
            db.commit()
            member_id = member.id
            store_id = self.store_id

        with SessionLocal() as db:
            store = db.get(Store, self.store_id)
            store.plan = "vip"
            db.commit()

        try:
            with SessionLocal() as db:
                member = db.get(User, member_id)
                attach_store_context(db, member)
                accepted_at = datetime.now(timezone.utc)
                return_op = SyncOperationIn(
                    operation_id="return-permission-check",
                    entity="invoice",
                    entity_id=invoice_id,
                    operation="UPDATE",
                    payload={"action": "return", "reason": "x", "items": [{"product_id": product_id, "base_quantity": 1}]},
                )
                with self.assertRaises(ValueError) as raised:
                    _authorize_operation(db, member, return_op, accepted_at=accepted_at)
                self.assertEqual(str(raised.exception), "PERMISSION_REQUIRED:invoices.return")
                cancel_op = SyncOperationIn(
                    operation_id="cancel-permission-check",
                    entity="invoice",
                    entity_id=invoice_id,
                    operation="UPDATE",
                    payload={"action": "cancel", "reason": "x"},
                )
                _authorize_operation(db, member, cancel_op, accepted_at=accepted_at)
                self.assertEqual(store_id, db.get(User, member_id).store_memberships[0].store_id)
        finally:
            with SessionLocal() as db:
                db.get(Store, self.store_id).plan = "pro"
                db.commit()

    def test_operation_id_is_scoped_by_actor_and_payload(self) -> None:
        product_id, invoice_id = 1_800_000_140_001, 1_800_000_140_002
        self.create_product(product_id, 5, "Idempotent return product")
        posted = self.post_invoice(invoice_id, "sale", product_id, 3)
        self.assertEqual(posted["record"]["products"][0]["quantity"], 2)

        with SessionLocal() as db:
            owner = db.get(User, self.user_id)
            attach_store_context(db, owner)
            created = return_invoice(
                db, owner,
                invoice_id=invoice_id,
                operation_id="service-return-idem",
                items=[{"product_id": product_id, "base_quantity": 1}],
                reason="  مرجوعی خدمت  ",
                note=" یادداشت ",
                client_occurred_at=None,
            )
            db.commit()
            return_id = created["return"]["id"]
            self.assertEqual(created["return"]["reason"], "مرجوعی خدمت")
            self.assertEqual(created["return"]["note"], "یادداشت")
            stored = db.get(InvoiceReturn, return_id)
            self.assertEqual(len(stored.request_fingerprint), 64)
            self.assertTrue(stored.request_fingerprint)

        with SessionLocal() as db:
            owner = db.get(User, self.user_id)
            attach_store_context(db, owner)
            replay = return_invoice(
                db, owner,
                invoice_id=invoice_id,
                operation_id="service-return-idem",
                items=[{"product_id": product_id, "base_quantity": 1}],
                reason="مرجوعی خدمت",
                note="یادداشت",
                client_occurred_at=None,
            )
            self.assertEqual(replay["return"]["id"], return_id)
            self.assertEqual(
                db.query(InvoiceReturn).filter_by(invoice_id=invoice_id).count(), 1
            )
            self.assertEqual(db.get(InventoryItem, product_id).quantity, 3)

            for items, reason, note in (
                ([{"product_id": product_id, "base_quantity": 2}], "مرجوعی خدمت", "یادداشت"),
                ([{"product_id": product_id, "base_quantity": 1}], "مرجوعی خدمت", "یادداشت دیگر"),
                ([{"product_id": product_id, "base_quantity": 1}], "دلیل دیگر", "یادداشت"),
            ):
                with self.assertRaises(ValueError) as raised:
                    return_invoice(
                        db, owner,
                        invoice_id=invoice_id,
                        operation_id="service-return-idem",
                        items=items,
                        reason=reason,
                        note=note,
                        client_occurred_at=None,
                    )
                self.assertEqual(
                    str(raised.exception), "INVOICE_RETURN_OPERATION_CONFLICT"
                )
                db.rollback()
                owner = db.get(User, self.user_id)
                attach_store_context(db, owner)

            self.assertEqual(db.get(InventoryItem, product_id).quantity, 3)
            self.assertEqual(
                db.query(InvoiceReturn).filter_by(invoice_id=invoice_id).count(), 1
            )

            member_id = self._create_return_member()

        with SessionLocal() as db:
            member = db.get(User, member_id)
            attach_store_context(db, member)
            member_membership_id = member.membership_id
            with self.assertRaises(ValueError) as raised:
                return_invoice(
                    db, member,
                    invoice_id=invoice_id,
                    operation_id="service-return-idem",
                    items=[{"product_id": product_id, "base_quantity": 1}],
                    reason="مرجوعی خدمت",
                    note="یادداشت",
                    client_occurred_at=None,
                )
            self.assertEqual(
                str(raised.exception), "INVOICE_RETURN_OPERATION_CONFLICT"
            )
            db.rollback()
            member = db.get(User, member_id)
            attach_store_context(db, member)
            independent = return_invoice(
                db, member,
                invoice_id=invoice_id,
                operation_id="service-return-member-2",
                items=[{"product_id": product_id, "base_quantity": 1}],
                reason="مرجوعی عضو",
                note=None,
                client_occurred_at=None,
            )
            db.commit()
            self.assertEqual(independent["return"]["actor_user_id"], member_id)
            self.assertEqual(
                independent["return"]["actor_membership_id"], member_membership_id
            )
            self.assertEqual(
                independent["invoice"]["lines"][0]["returned_base_quantity"], 2
            )
            self.assertEqual(db.get(InventoryItem, product_id).quantity, 4)
            self.assertEqual(
                db.query(InvoiceReturn).filter_by(invoice_id=invoice_id).count(), 2
            )

        for invalid_id in ("", " leading", "trailing ", "x" * 65):
            with SessionLocal() as db:
                owner = db.get(User, self.user_id)
                attach_store_context(db, owner)
                with self.assertRaises(ValueError) as raised:
                    return_invoice(
                        db, owner,
                        invoice_id=invoice_id,
                        operation_id=invalid_id,
                        items=[{"product_id": product_id, "base_quantity": 1}],
                        reason="مرجوعی",
                        note=None,
                        client_occurred_at=None,
                    )
                self.assertEqual(str(raised.exception), "INVOICE_OPERATION_INVALID")

    def _create_return_member(self) -> int:
        with SessionLocal() as db:
            owner = db.get(User, self.user_id)
            role = StoreRole(
                store_id=self.store_id,
                name="Return idempotency role",
                permissions_json=json.dumps(normalize_permissions([
                    "invoices.view", "invoices.return", "invoices.cancel",
                ])),
            )
            db.add(role)
            db.flush()
            member = User(
                first_name="Return",
                last_name="Member",
                username="invoice-return-idem-member",
                hashed_password="x",
                plan="pro",
                industry_id=owner.industry_id,
            )
            db.add(member)
            db.flush()
            db.add(StoreMembership(
                store_id=self.store_id,
                user_id=member.id,
                role_id=role.id,
                status="active",
                is_owner=False,
                authorization_checked_at=datetime.now(timezone.utc),
            ))
            db.commit()
            return member.id

    def test_not_applied_invoice_rejects_return_and_cancel_without_stock_change(self) -> None:
        product_id, invoice_id = 1_800_000_150_001, 1_800_000_150_002
        self.create_product(product_id, 5, "Not applied product")
        with SessionLocal() as db:
            owner = db.get(User, self.user_id)
            attach_store_context(db, owner)
            db.add(Invoice(
                id=invoice_id,
                store_id=self.store_id,
                actor_user_id=owner.id,
                actor_membership_id=owner.membership_id,
                invoice_type="sale",
                title="Not applied invoice",
                status="posted",
                inventory_effect="not_applied",
                total_amount=200,
                invoice_number=f"NA-{invoice_id}",
                document_code=f"NA-{invoice_id}",
                post_operation_id=f"not-applied-post-{invoice_id}",
                posted_at=datetime.now(timezone.utc),
            ))
            db.flush()
            db.add(InvoiceLine(
                invoice_id=invoice_id,
                store_id=self.store_id,
                product_id=product_id,
                position=0,
                product_name="Not applied product",
                quantity=2,
                unit="عدد",
                pack_size=None,
                base_quantity=2,
                unit_price=100,
                line_total=200,
                before_quantity=5,
                after_quantity=5,
            ))
            db.commit()

        for index, payload in enumerate((
            {"action": "return", "reason": "مرجوعی", "items": [{"product_id": product_id, "base_quantity": 1}]},
            {"action": "cancel", "reason": "لغو"},
        )):
            result = self.push([{
                "operation_id": f"not-applied-op-{index}",
                "entity": "invoice",
                "entity_id": invoice_id,
                "operation": "UPDATE",
                "payload": payload,
            }]).json()["results"][0]
            self.assertEqual(
                (result["status"], result["error"]),
                ("conflict", "INVOICE_NOT_APPLIED"),
                result,
            )

        with SessionLocal() as db:
            self.assertEqual(db.get(InventoryItem, product_id).quantity, 5)
            invoice = db.get(Invoice, invoice_id)
            self.assertEqual((invoice.status, invoice.inventory_effect), ("posted", "not_applied"))
            self.assertEqual(
                db.query(InvoiceReturn).filter_by(invoice_id=invoice_id).count(), 0
            )


if __name__ == "__main__":
    unittest.main()
