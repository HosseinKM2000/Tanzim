"""Voice Assistant API endpoints (DongiGPT STT + Chat + confirmed execution)."""
from __future__ import annotations

from fastapi import APIRouter, File, Form, Request, Response, UploadFile
from pydantic import BaseModel, Field

from ..config import settings
from ..deps import CurrentUser, DbSession
from ..services.store_service import active_store_context
from ..services.voice_assistant_service import (
    analyze_voice_command,
    execute_voice_action,
    synthesize_speech_via_dongigpt,
    transcribe_audio_via_dongigpt,
)

router = APIRouter(prefix="/voice", tags=["voice"])


class VoiceCommandIn(BaseModel):
    text: str = Field(min_length=1, max_length=1000)


class VoiceExecuteIn(BaseModel):
    action: str
    item_id: int | None = Field(default=None, gt=0)
    product_name: str | None = Field(default=None, max_length=120)
    quantity: int | None = Field(default=None, ge=0)
    sale_price: int | None = Field(default=None, ge=0)
    purchase_price: int | None = Field(default=None, ge=0)


class VoiceSpeechIn(BaseModel):
    text: str = Field(min_length=1, max_length=1000)
    voice: str = Field(default="alloy", max_length=32)


@router.get("/status")
def voice_status(current_user: CurrentUser, db: DbSession):
    ctx = active_store_context(db, current_user)
    configured = bool(settings.DONGI_OCR_TOKEN and (settings.DONGI_STT_URL or settings.DONGI_STT_PUBLIC_URL))
    return {
        "enabled": True,
        "server_stt_available": configured,
        "server_ai_available": bool(settings.DONGI_OCR_TOKEN and (settings.DONGI_CHAT_URL or settings.DONGI_CHAT_PUBLIC_URL)),
        "store_id": ctx.store.id,
        "store_name": ctx.store.name,
        "price_display_unit": getattr(ctx.store, "price_display_unit", "TOMAN") or "TOMAN",
    }


@router.post("/transcribe")
async def voice_transcribe(
    current_user: CurrentUser,
    db: DbSession,
    file: UploadFile = File(...),
    language: str = Form(default="fa"),
):
    active_store_context(db, current_user)
    audio_bytes = await file.read(15 * 1024 * 1024 + 1)
    if len(audio_bytes) > 15 * 1024 * 1024:
        return {"ok": False, "text": "", "error": "AUDIO_TOO_LARGE"}
    return transcribe_audio_via_dongigpt(
        audio_bytes,
        filename=file.filename or "voice.webm",
        mime=(file.content_type or "audio/webm").split(";")[0],
        language=language or "fa",
    )


@router.post("/command")
def voice_command(
    payload: VoiceCommandIn,
    request: Request,
    current_user: CurrentUser,
    db: DbSession,
):
    ctx = active_store_context(db, current_user)
    return analyze_voice_command(db, ctx, current_user, payload.text, request=request)


@router.post("/execute")
def voice_execute(
    payload: VoiceExecuteIn,
    request: Request,
    current_user: CurrentUser,
    db: DbSession,
):
    ctx = active_store_context(db, current_user)
    return execute_voice_action(
        db,
        ctx,
        current_user,
        action=payload.action,
        item_id=payload.item_id,
        product_name=payload.product_name,
        quantity=payload.quantity,
        sale_price=payload.sale_price,
        purchase_price=payload.purchase_price,
        request=request,
    )


@router.post("/speech")
def voice_speech(
    payload: VoiceSpeechIn,
    current_user: CurrentUser,
    db: DbSession,
):
    active_store_context(db, current_user)
    audio = synthesize_speech_via_dongigpt(payload.text, voice=payload.voice)
    return Response(content=audio, media_type="audio/mpeg")
