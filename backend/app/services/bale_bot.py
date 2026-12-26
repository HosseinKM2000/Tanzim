"""Private-chat delivery for pending, phone-bound login challenges."""
import hashlib
import json
import logging
import secrets
import time
from urllib.request import Request, urlopen

from sqlalchemy import select

from ..config import settings
from ..database import SessionLocal
from ..mobile import normalize_iranian_mobile
from ..models import LoginOtpCode
from .otp_service import _now, hash_otp_code

log = logging.getLogger("tanzim.bale")


def call(method, payload):
    request = Request(f"https://tapi.bale.ai/bot{settings.BALE_BOT_TOKEN}/{method}",
                      data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"})
    with urlopen(request, timeout=35) as response:
        body = json.load(response)
    if not body.get("ok"):
        raise RuntimeError("Bale request failed")
    return body["result"]


def reply(chat, text, keyboard=None):
    call("sendMessage", {"chat_id": chat, "text": text, "reply_markup": keyboard or {"remove_keyboard": True}})


def handle(db, message):
    chat = message.get("chat", {})
    sender = message.get("from", {}).get("id")
    if not sender or chat.get("type") != "private" or chat.get("id") != sender:
        return
    active = select(LoginOtpCode).where(LoginOtpCode.consumed_at.is_(None), LoginOtpCode.expires_at > _now())
    text = message.get("text", "")
    if text.startswith("/start "):
        digest = hashlib.sha256(text.split(" ", 1)[1].strip().encode()).hexdigest()
        row = db.scalar(active.where(LoginOtpCode.bale_challenge_hash == digest).with_for_update())
        if row and row.bale_chat_id in (None, str(sender)):
            row.bale_chat_id = str(sender)
            db.commit()
            reply(sender, "برای دریافت کد، شماره حساب بلهٔ خود را ارسال کنید.",
                  {"keyboard": [[{"text": "ارسال شمارهٔ من", "request_contact": True}]],
                   "resize_keyboard": True, "one_time_keyboard": True})
            return
    contact = message.get("contact") or {}
    if contact.get("user_id") == sender:
        raw = str(contact.get("phone_number", ""))
        try:
            phone = normalize_iranian_mobile("+" + raw if raw.startswith("98") else raw)
        except ValueError:
            phone = ""
        row = db.scalar(active.where(LoginOtpCode.phone == phone, LoginOtpCode.bale_chat_id == str(sender),
                                    LoginOtpCode.bale_challenge_hash.is_not(None))
                        .order_by(LoginOtpCode.id.desc()).limit(1).with_for_update())
        if row:
            code = str(secrets.randbelow(90000) + 10000)
            row.code_hash = hash_otp_code(phone, code)
            row.bale_challenge_hash = None
            row.bale_chat_id = None
            reply(sender, f"کد ورود تنظیم: {code}")
            db.commit()
            return
    reply(sender, "از فرم ورود تنظیم یک درخواست تازه بسازید و شمارهٔ همان حساب بله را ارسال کنید.")


def main():
    offset = 0
    while True:
        if not settings.BALE_BOT_TOKEN:
            time.sleep(30)
            continue
        try:
            for update in call("getUpdates", {"offset": offset, "timeout": 20}):
                with SessionLocal() as db:
                    handle(db, update.get("message") or {})
                offset = update["update_id"] + 1
        except Exception:
            log.warning("Bale delivery temporarily unavailable")
            time.sleep(5)


if __name__ == "__main__":
    main()
