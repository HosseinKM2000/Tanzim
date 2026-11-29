"""
SMS Provider Service for Tanzim
Supports Mock/Console provider for dev/testing, and Kavenegar / SMS.ir for production.
"""
from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass
import json
import logging
import urllib.error
import urllib.parse
import urllib.request

from ..config import settings

logger = logging.getLogger("tanzim.sms")


@dataclass
class SmsRecord:
    to: str
    code: str
    sent_at: str
    provider: str


class SmsProvider(ABC):
    provider_name: str = "unknown"

    @abstractmethod
    def send_otp(self, to: str, code: str) -> bool:
        """Send verification OTP code to target Iranian phone number."""
        pass


class MockSmsProvider(SmsProvider):
    """Development and test mock SMS provider. Logs OTP to console and stores outbox."""
    provider_name = "mock"

    def __init__(self) -> None:
        self.outbox: list[SmsRecord] = []

    def send_otp(self, to: str, code: str) -> bool:
        from datetime import datetime, timezone
        record = SmsRecord(
            to=to,
            code=code,
            sent_at=datetime.now(timezone.utc).isoformat(),
            provider="mock",
        )
        self.outbox.insert(0, record)
        if len(self.outbox) > 100:
            self.outbox.pop()
        logger.info("[SMS:MOCK] Verification code for %s is: %s", to, code)
        return True


class KavenegarSmsProvider(SmsProvider):
    """Sends OTP using Kavenegar Lookup verification service."""
    provider_name = "kavenegar"

    def __init__(self, api_key: str, template: str) -> None:
        self.api_key = api_key
        self.template = template

    def send_otp(self, to: str, code: str) -> bool:
        url = (
            f"https://api.kavenegar.com/v1/{self.api_key}/verify/lookup.json?"
            + urllib.parse.urlencode({
                "receptor": to,
                "token": code,
                "template": self.template,
            })
        )
        try:
            req = urllib.request.Request(url, method="GET")
            with urllib.request.urlopen(req, timeout=10) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                return bool(data.get("return", {}).get("status") == 200)
        except Exception as exc:
            logger.error("Failed to send Kavenegar SMS to %s: %s", to, exc)
            return False


class SmsIrProvider(SmsProvider):
    """Sends OTP using SMS.ir verification template service."""
    provider_name = "sms.ir"

    def __init__(self, api_key: str, template_id: str) -> None:
        self.api_key = api_key
        self.template_id = template_id

    def send_otp(self, to: str, code: str) -> bool:
        url = "https://api.sms.ir/v1/send/verify"
        payload = json.dumps({
            "mobile": to,
            "templateId": int(self.template_id) if self.template_id.isdigit() else self.template_id,
            "parameters": [
                {"name": "CODE", "value": code},
            ],
        }).encode("utf-8")
        headers = {
            "X-API-KEY": self.api_key,
            "Content-Type": "application/json",
            "Accept": "application/json",
        }
        try:
            req = urllib.request.Request(url, data=payload, headers=headers, method="POST")
            with urllib.request.urlopen(req, timeout=10) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                ok = bool(data.get("status") == 1)
                if not ok:
                    logger.error("SMS.ir rejected OTP for %s: %s", to, data)
                return ok
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", errors="replace")[:300]
            logger.error("SMS.ir HTTP %s for %s: %s", exc.code, to, body)
            return False
        except Exception as exc:
            logger.error("Failed to send SMS.ir to %s: %s", to, exc)
            return False


_global_mock_provider = MockSmsProvider()


def get_sms_provider() -> SmsProvider:
    if settings.KAVENEGAR_API_KEY:
        return KavenegarSmsProvider(
            api_key=settings.KAVENEGAR_API_KEY,
            template=settings.KAVENEGAR_OTP_TEMPLATE,
        )
    if settings.SMSIR_API_KEY and settings.SMSIR_TEMPLATE_ID:
        return SmsIrProvider(
            api_key=settings.SMSIR_API_KEY,
            template_id=settings.SMSIR_TEMPLATE_ID,
        )
    return _global_mock_provider
