from __future__ import annotations

import json
import logging
import os
import urllib.request
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import selectinload

from ..config import settings
from ..deps import CurrentAdmin, CurrentUser, DbSession
from ..models import AppNotification, SupportTicket, SupportTicketMessage, User

logger = logging.getLogger("tanzim.support")
router = APIRouter(tags=["support"])

TEHRAN_TZ = timezone(timedelta(hours=3, minutes=30))
FA_DIGITS = str.maketrans("0123456789", "۰۱۲۳۴۵۶۷۸۹")


class CreateTicketRequest(BaseModel):
    kind: Literal["issue", "suggestion"] = "issue"
    subject: str = Field(min_length=2, max_length=160)
    message: str = Field(min_length=2, max_length=2000)


class TicketMessageRequest(BaseModel):
    message: str = Field(min_length=1, max_length=2000)


def _resolve_ticket_thread_id(chat_id: str) -> int | None:
    if str(chat_id).strip() != "-1004353847525":
        return None
    env_tid = os.getenv("TANZIM_TICKET_THREAD_ID", "").strip()
    if env_tid.isdigit():
        return int(env_tid)
    db_path = "/opt/parsin-notify-hub/data/queue.db"
    if os.path.exists(db_path):
        try:
            import sqlite3
            with sqlite3.connect(db_path, timeout=2) as con:
                row = con.execute(
                    "SELECT thread_id FROM app_topics WHERE app_name=? AND chat_id=? AND enabled=1",
                    ("ticket-tanzim", "-1004353847525"),
                ).fetchone()
                if row and row[0]:
                    return int(row[0])
        except Exception:
            pass
    return 4700


def _send_ticket_to_telegram(text: str) -> int | None:
    """Send ticket alert to admin Telegram ticket topic synchronously and return Telegram message_id."""
    if settings.ENVIRONMENT == "test":
        return None
    bot_token = os.getenv("TELEGRAM_BOT_TOKEN") or getattr(settings, "TELEGRAM_BOT_TOKEN", "")
    chat_id = os.getenv("TELEGRAM_ADMIN_CHAT_ID") or getattr(settings, "TELEGRAM_ADMIN_CHAT_ID", "") or "-1004353847525"
    if not bot_token or not chat_id:
        return None
    payload: dict[str, Any] = {"chat_id": chat_id, "text": text[:3900]}
    thread_id = _resolve_ticket_thread_id(chat_id)
    if thread_id:
        payload["message_thread_id"] = thread_id
    try:
        req = urllib.request.Request(
            f"https://api.telegram.org/bot{bot_token}/sendMessage",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            body = json.loads(resp.read().decode("utf-8"))
            if body.get("ok") and isinstance(body.get("result"), dict):
                return int(body["result"]["message_id"])
    except Exception as exc:
        logger.warning("Failed to dispatch support ticket to Telegram: %s", exc)
    return None


def _user_display_name(user: User) -> str:
    full = f"{user.first_name or ''} {user.last_name or ''}".strip()
    return full or user.username or user.phone or f"کاربر #{user.id}"


def _serialize_ticket(ticket: SupportTicket) -> dict:
    return {
        "id": ticket.id,
        "kind": ticket.kind,
        "subject": ticket.subject,
        "status": ticket.status,
        "created_at": ticket.created_at.isoformat() if ticket.created_at else None,
        "updated_at": ticket.updated_at.isoformat() if ticket.updated_at else None,
        "messages": [
            {
                "id": m.id,
                "sender_role": m.sender_role,
                "body": m.body,
                "created_at": m.created_at.isoformat() if m.created_at else None,
            }
            for m in ticket.messages
        ],
    }


@router.get("/support/tickets/me")
def list_my_tickets(current_user: CurrentUser, db: DbSession) -> dict:
    rows = db.scalars(
        select(SupportTicket)
        .options(selectinload(SupportTicket.messages))
        .where(SupportTicket.user_id == current_user.id)
        .order_by(SupportTicket.updated_at.desc(), SupportTicket.id.desc())
        .limit(30)
    ).all()
    return {"items": [_serialize_ticket(t) for t in rows]}


@router.post("/support/tickets")
def create_support_ticket(
    payload: CreateTicketRequest,
    current_user: CurrentUser,
    db: DbSession,
) -> dict:
    ticket = SupportTicket(
        user_id=current_user.id,
        store_id=getattr(current_user, "store_id", None) or current_user.active_store_id,
        kind=payload.kind,
        subject=payload.subject.strip(),
        status="open",
    )
    db.add(ticket)
    db.flush()

    msg = SupportTicketMessage(
        ticket_id=ticket.id,
        sender_role="user",
        sender_user_id=current_user.id,
        body=payload.message.strip(),
    )
    db.add(msg)
    db.flush()

    kind_fa = "گزارش مشکل" if payload.kind == "issue" else "پیشنهاد بهبود"
    now_ir = datetime.now(TEHRAN_TZ).strftime("%H:%M:%S").translate(FA_DIGITS)
    tg_text = (
        f"🎫 تیکت پشتیبانی جدید #{ticket.id}\n"
        f"👤 کاربر: {_user_display_name(current_user)}\n"
        f"📞 موبایل: {current_user.phone or '-'}\n"
        f"🏷️ نوع: {kind_fa}\n"
        f"📌 موضوع: {ticket.subject}\n"
        f"💬 پیام:\n{msg.body}\n\n"
        f"↩️ برای پاسخ مستقیم به کاربر، روی همین پیام Reply بزنید.\n"
        f"⏰ ساعت: {now_ir}"
    )
    tg_msg_id = _send_ticket_to_telegram(tg_text)
    if tg_msg_id:
        ticket.tg_message_id = tg_msg_id
        msg.tg_message_id = tg_msg_id

    db.commit()
    db.refresh(ticket)
    return _serialize_ticket(ticket)


@router.post("/support/tickets/{ticket_id}/messages")
def add_user_ticket_message(
    ticket_id: int,
    payload: TicketMessageRequest,
    current_user: CurrentUser,
    db: DbSession,
) -> dict:
    ticket = db.scalar(
        select(SupportTicket)
        .options(selectinload(SupportTicket.messages))
        .where(SupportTicket.id == ticket_id, SupportTicket.user_id == current_user.id)
    )
    if not ticket:
        raise HTTPException(404, detail="TICKET_NOT_FOUND")

    msg = SupportTicketMessage(
        ticket_id=ticket.id,
        sender_role="user",
        sender_user_id=current_user.id,
        body=payload.message.strip(),
    )
    ticket.status = "open"
    ticket.updated_at = datetime.now(timezone.utc)
    db.add(msg)
    db.flush()

    now_ir = datetime.now(TEHRAN_TZ).strftime("%H:%M:%S").translate(FA_DIGITS)
    tg_text = (
        f"💬 پیام جدید کاربر در تیکت #{ticket.id}\n"
        f"👤 کاربر: {_user_display_name(current_user)} ({current_user.phone or '-'})\n"
        f"📌 موضوع: {ticket.subject}\n"
        f"📝 پیام:\n{msg.body}\n\n"
        f"↩️ برای پاسخ روی همین پیام Reply بزنید.\n"
        f"⏰ ساعت: {now_ir}"
    )
    tg_msg_id = _send_ticket_to_telegram(tg_text)
    if tg_msg_id:
        msg.tg_message_id = tg_msg_id

    db.commit()
    db.refresh(ticket)
    return _serialize_ticket(ticket)


@router.post("/admin/support/tickets/{ticket_id}/reply")
def admin_reply_ticket(
    ticket_id: int,
    payload: TicketMessageRequest,
    admin_user: CurrentAdmin,
    db: DbSession,
) -> dict:
    ticket = db.scalar(
        select(SupportTicket)
        .options(selectinload(SupportTicket.messages))
        .where(SupportTicket.id == ticket_id)
    )
    if not ticket:
        raise HTTPException(404, detail="TICKET_NOT_FOUND")

    reply_text = payload.message.strip()
    db.add(
        SupportTicketMessage(
            ticket_id=ticket.id,
            sender_role="admin",
            sender_user_id=admin_user.id,
            body=reply_text,
        )
    )
    ticket.status = "answered"
    ticket.updated_at = datetime.now(timezone.utc)
    db.add(
        AppNotification(
            user_id=ticket.user_id,
            title=f"پاسخ پشتیبانی به تیکت #{ticket.id}: {ticket.subject}",
            body=reply_text,
            kind="success",
            action_url="/setting/support",
            action_label="مشاهده گفت‌وگوی پشتیبانی",
            created_by_admin_id=admin_user.id,
            expires_at=datetime.now(timezone.utc) + timedelta(days=30),
        )
    )
    db.commit()
    db.refresh(ticket)
    return _serialize_ticket(ticket)
