"""Two-way Telegram reply listener for Tanzim support tickets.

Polls the configured Telegram alert bot (TELEGRAM_BOT_TOKEN) via getUpdates.
When the admin replies to a ticket message in Telegram, the reply is stored in
support_ticket_messages, marks the ticket answered, creates an in-app
AppNotification for the user, and sends a confirmation back in Telegram.
"""
from __future__ import annotations

import json
import logging
import os
import re
import time
import urllib.request
from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from ..database import SessionLocal
from ..models import AppNotification, SupportTicket, SupportTicketMessage

logging.basicConfig(level=logging.INFO, format="%(asctime)s [ticket_bot] %(levelname)s %(message)s")
logger = logging.getLogger("tanzim.ticket_bot")

TICKET_ID_RE = re.compile(r"تیکت[^#\d]*#(\d+)")


def _tg_api(token: str, method: str, payload: dict | None = None, timeout: int = 35) -> dict:
    url = f"https://api.telegram.org/bot{token}/{method}"
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/json"} if data else {},
        method="POST" if data else "GET",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _handle_reply(token: str, allowed_chats: set[str], msg: dict) -> None:
    chat = msg.get("chat") or {}
    chat_id = str(chat.get("id", ""))
    if allowed_chats and chat_id not in allowed_chats:
        return

    reply_to = msg.get("reply_to_message")
    text = (msg.get("text") or "").strip()
    if not reply_to or not text:
        return

    replied_msg_id = reply_to.get("message_id")
    replied_text = reply_to.get("text") or ""

    with SessionLocal() as db:
        ticket: SupportTicket | None = None
        if replied_msg_id:
            ticket = db.scalar(
                select(SupportTicket).where(SupportTicket.tg_message_id == int(replied_msg_id))
            )
            if ticket is None:
                m_row = db.scalar(
                    select(SupportTicketMessage).where(SupportTicketMessage.tg_message_id == int(replied_msg_id))
                )
                if m_row:
                    ticket = db.get(SupportTicket, m_row.ticket_id)

        if ticket is None:
            match = TICKET_ID_RE.search(replied_text)
            if match:
                ticket = db.get(SupportTicket, int(match.group(1)))

        if ticket is None:
            return

        db.add(
            SupportTicketMessage(
                ticket_id=ticket.id,
                sender_role="admin",
                body=text,
                tg_message_id=msg.get("message_id"),
            )
        )
        ticket.status = "answered"
        ticket.updated_at = datetime.now(timezone.utc)
        db.add(
            AppNotification(
                user_id=ticket.user_id,
                title=f"پاسخ پشتیبانی به تیکت #{ticket.id}: {ticket.subject}",
                body=text,
                kind="success",
                action_url="/setting/support",
                action_label="مشاهده پاسخ تیکت",
                expires_at=datetime.now(timezone.utc) + timedelta(days=30),
            )
        )
        db.commit()
        ticket_id = ticket.id

    try:
        _tg_api(
            token,
            "sendMessage",
            {
                "chat_id": chat_id,
                "reply_to_message_id": msg.get("message_id"),
                "text": f"✅ پاسخ شما برای تیکت #{ticket_id} ثبت شد و در اپلیکیشن برای کاربر نمایش داده می‌شود.",
            },
            timeout=10,
        )
    except Exception as exc:
        logger.warning("Failed to send Telegram confirmation: %s", exc)


def main() -> None:
    token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
    admin_chat = os.getenv("TELEGRAM_ADMIN_CHAT_ID", "").strip()
    allowed = {c.strip() for c in [admin_chat, "-1004353847525"] if c.strip()}
    if not token:
        logger.error("TELEGRAM_BOT_TOKEN is not set; exiting.")
        raise SystemExit(1)

    logger.info("Starting Tanzim Telegram ticket reply listener (allowed chats: %s)", sorted(allowed))
    offset = 0
    while True:
        try:
            res = _tg_api(token, f"getUpdates?timeout=25&offset={offset}", timeout=35)
            for upd in res.get("result") or []:
                offset = max(offset, int(upd["update_id"]) + 1)
                msg = upd.get("message")
                if msg:
                    _handle_reply(token, allowed, msg)
        except Exception as exc:
            logger.warning("Poll error: %s", exc)
            time.sleep(5)


if __name__ == "__main__":
    main()
