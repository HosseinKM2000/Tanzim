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
import socket
import sqlite3
import time
import urllib.request
from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from ..database import SessionLocal
from ..models import AppNotification, SupportTicket, SupportTicketMessage

logging.basicConfig(level=logging.INFO, format="%(asctime)s [ticket_bot] %(levelname)s %(message)s")
logger = logging.getLogger("tanzim.ticket_bot")

TICKET_ID_RE = re.compile(r"تیکت[^#\d]*#(\d+)")
CMD_REPLY_RE = re.compile(r"^/(?:reply|r)\s+(\d+)\s+([\s\S]+)$", re.IGNORECASE)
GROUP_CHAT_ID = "-1004353847525"
DEFAULT_TICKET_TOPICS = {
    "ticket-tanzim": 4700,
    "ticket-shagerd": 4703,
    "ticket-biabeshka": 4704,
}


def _load_notify_hub_token() -> str:
    tok = os.getenv("NOTIFY_HUB_TOKEN", "").strip()
    if tok:
        return tok
    if os.path.exists("/etc/parsin-notify-hub.env"):
        try:
            with open("/etc/parsin-notify-hub.env", "r", encoding="utf-8", errors="ignore") as f:
                for line in f:
                    if line.startswith("NOTIFY_HUB_TOKEN="):
                        return line.split("=", 1)[1].strip().strip('"').strip("'")
        except Exception:
            pass
    return ""


def _resolve_ticket_topics() -> dict[str, int]:
    topics = dict(DEFAULT_TICKET_TOPICS)
    db_path = "/opt/parsin-notify-hub/data/queue.db"
    if os.path.exists(db_path):
        try:
            with sqlite3.connect(db_path, timeout=2) as con:
                for app_name, tid in con.execute(
                    "SELECT app_name, thread_id FROM app_topics WHERE chat_id=? AND enabled=1 AND thread_id IS NOT NULL AND app_name LIKE 'ticket-%'",
                    (GROUP_CHAT_ID,),
                ):
                    if app_name and tid:
                        topics[str(app_name)] = int(tid)
        except Exception:
            pass
    return topics


def _forward_topic_reply(url: str, payload: dict, token: str, chat_id: str, thread_id: int, msg_id: int | None) -> None:
    hub_tok = _load_notify_hub_token()
    try:
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "X-Notify-Token": hub_tok,
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            res = json.loads(resp.read().decode("utf-8") or "{}")
    except Exception as exc:
        logger.warning("Topic reply forward failed (%s): %s", url, exc)
        return

    if res.get("ok") and res.get("handled"):
        confirm_text = res.get("confirm_text") or (
            f"✅ پاسخ شما برای تیکت #{res.get('ticket_id')} ثبت شد و در اپلیکیشن برای کاربر نمایش داده می‌شود."
        )
        send_payload: dict = {
            "chat_id": chat_id,
            "message_thread_id": thread_id,
            "text": confirm_text,
        }
        if msg_id:
            send_payload["reply_to_message_id"] = msg_id
        try:
            _tg_api(token, "sendMessage", send_payload, timeout=10)
        except Exception as exc:
            logger.warning("Failed to send topic confirmation: %s", exc)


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
    if (msg.get("from") or {}).get("is_bot"):
        return
    chat = msg.get("chat") or {}
    chat_id = str(chat.get("id", ""))
    if allowed_chats and chat_id not in allowed_chats:
        return

    thread_id = msg.get("message_thread_id")
    reply_to = msg.get("reply_to_message")
    text = (msg.get("text") or "").strip()
    if not text:
        return

    replied_msg_id = reply_to.get("message_id") if reply_to else None
    replied_text = (reply_to.get("text") or "") if reply_to else ""
    topics = _resolve_ticket_topics()
    tanzim_tid = topics.get("ticket-tanzim", 4700)
    shagerd_tid = topics.get("ticket-shagerd", 4703)
    biabeshka_tid = topics.get("ticket-biabeshka", 4704)

    sender = msg.get("from") or {}
    sender_name = " ".join(p for p in [sender.get("first_name"), sender.get("last_name")] if p).strip() or sender.get("username") or "پشتیبانی"

    # Topic-isolated routing inside the unified hub group
    if chat_id == GROUP_CHAT_ID:
        if thread_id == shagerd_tid:
            _forward_topic_reply(
                "http://127.0.0.1:4010/api/internal/tg-ticket-reply",
                {
                    "chat_id": chat_id,
                    "thread_id": thread_id,
                    "message_id": msg.get("message_id"),
                    "text": text,
                    "reply_to_message_id": replied_msg_id,
                    "reply_to_text": replied_text,
                    "sender_name": sender_name,
                },
                token,
                chat_id,
                int(thread_id),
                msg.get("message_id"),
            )
            return
        if thread_id == biabeshka_tid:
            _forward_topic_reply(
                "http://127.0.0.1:8058/api/internal/tg-ticket-reply",
                {
                    "chat_id": chat_id,
                    "thread_id": thread_id,
                    "message_id": msg.get("message_id"),
                    "text": text,
                    "reply_to_message_id": replied_msg_id,
                    "reply_to_text": replied_text,
                    "sender_name": sender_name,
                },
                token,
                chat_id,
                int(thread_id),
                msg.get("message_id"),
            )
            return
        if thread_id != tanzim_tid:
            return

    cmd_match = CMD_REPLY_RE.match(text)
    explicit_tid: int | None = None
    if cmd_match:
        explicit_tid = int(cmd_match.group(1))
        text = cmd_match.group(2).strip()
        if not text:
            return
    elif not reply_to:
        return

    with SessionLocal() as db:
        ticket: SupportTicket | None = None
        if explicit_tid:
            ticket = db.get(SupportTicket, explicit_tid)
        if ticket is None and replied_msg_id:
            ticket = db.scalar(
                select(SupportTicket).where(SupportTicket.tg_message_id == int(replied_msg_id))
            )
            if ticket is None:
                m_row = db.scalar(
                    select(SupportTicketMessage).where(SupportTicketMessage.tg_message_id == int(replied_msg_id))
                )
                if m_row:
                    ticket = db.get(SupportTicket, m_row.ticket_id)

        if ticket is None and replied_text:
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
        confirm_payload: dict = {
            "chat_id": chat_id,
            "reply_to_message_id": msg.get("message_id"),
            "text": f"✅ پاسخ شما برای تیکت #{ticket_id} ثبت شد و در اپلیکیشن برای کاربر نمایش داده می‌شود.",
        }
        if thread_id:
            confirm_payload["message_thread_id"] = thread_id
        _tg_api(token, "sendMessage", confirm_payload, timeout=10)
    except Exception as exc:
        logger.warning("Failed to send Telegram confirmation: %s", exc)


def main() -> None:
    _orig_getaddrinfo = socket.getaddrinfo

    def _ipv4_getaddrinfo(host, port, family=0, type=0, proto=0, flags=0):
        res = _orig_getaddrinfo(host, port, family, type, proto, flags)
        v4 = [r for r in res if r[0] == socket.AF_INET]
        return v4 or res

    socket.getaddrinfo = _ipv4_getaddrinfo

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
