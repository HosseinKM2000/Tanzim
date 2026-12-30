import os
import tempfile
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
PROJECT_DIR = BASE_DIR.parent


def _load_dotenv() -> None:
    """Minimal .env loader so we don't add a dependency just for this."""
    for env_path in (PROJECT_DIR / ".env", BASE_DIR / ".env"):
        if not env_path.exists():
            continue
        for line in env_path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, value = line.partition("=")
            os.environ.setdefault(key.strip(), value.strip())


_load_dotenv()


def _environment_flag(name: str, default: bool = False) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


class Settings:
    ENVIRONMENT: str = os.getenv("ENVIRONMENT", "development").strip().lower()
    SECRET_KEY: str = os.getenv("SECRET_KEY", "dev-secret-change-me")
    ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = int(
        os.getenv("ACCESS_TOKEN_EXPIRE_MINUTES", "129600")  # 90 days
    )
    DATABASE_URL: str = os.getenv("DATABASE_URL", "").strip()
    CORS_ORIGINS: list[str] = [
        origin.strip()
        for origin in os.getenv(
            "CORS_ORIGINS",
            "http://localhost:4173,http://127.0.0.1:4173,"
            "https://tanzimapp.ir,https://www.tanzimapp.ir,"
            "https://app.tanzimapp.ir",
        ).split(",")
        if origin.strip()
    ]
    SYSTEM_ADMIN_PASSWORD: str | None = os.getenv("SYSTEM_ADMIN_PASSWORD")
    APP_BUILD_ID: str = os.getenv("APP_BUILD_ID", "development").strip() or "development"
    DATABASE_SCHEMA_VERSION: str = os.getenv("DATABASE_SCHEMA_VERSION", "20261222_0039").strip() or "20261222_0039"
    PASSWORD_RECOVERY_WINDOW_MINUTES: int = int(
        os.getenv("PASSWORD_RECOVERY_WINDOW_MINUTES", "15")
    )
    PASSWORD_RECOVERY_IDENTIFIER_LIMIT: int = int(
        os.getenv("PASSWORD_RECOVERY_IDENTIFIER_LIMIT", "5")
    )
    PASSWORD_RECOVERY_SOURCE_LIMIT: int = int(
        os.getenv("PASSWORD_RECOVERY_SOURCE_LIMIT", "20")
    )
    # Reference data may be deployed before customer adoption. Keep this off
    # until the Code 128 label-capacity and physical release gates are cleared.
    TAXONOMY_ADOPTION_ENABLED: bool = _environment_flag("TAXONOMY_ADOPTION_ENABLED")
    # QA-only proposed taxonomy. The version override selects a versioned
    # reference file and never changes the production default (`scb-2026-11-14-v1`).
    TAXONOMY_VERSION_OVERRIDE: str = os.getenv("TAXONOMY_VERSION_OVERRIDE", "").strip()
    QA_PROPOSED_TAXONOMY_ENABLED: bool = _environment_flag("QA_PROPOSED_TAXONOMY_ENABLED")
    # Gate 1: preserve legacy Catalog fan-out unless a development environment
    # explicitly enables on-demand Store adoption.
    CATALOG_ON_DEMAND_ADOPTION_ENABLED: bool = _environment_flag(
        "CATALOG_ON_DEMAND_ADOPTION_ENABLED"
    )
    # Gate 2 is independently reversible. It only selects the cursor-backed
    # catalog reader; the legacy list endpoint remains available to clients.
    CATALOG_CURSOR_READ_V2_ENABLED: bool = _environment_flag(
        "CATALOG_CURSOR_READ_V2_ENABLED"
    )
    # Gate 3: reference assets remain invisible until the registry, publication
    # and access policy are deliberately enabled in an authorized environment.
    CATALOG_REFERENCE_MEDIA_V1_ENABLED: bool = _environment_flag(
        "CATALOG_REFERENCE_MEDIA_V1_ENABLED"
    )
    CATALOG_OFFLINE_FAMILIES_V1_ENABLED: bool = _environment_flag(
        "CATALOG_OFFLINE_FAMILIES_V1_ENABLED"
    )
    REFERENCE_ASSET_MAX_INPUT_BYTES: int = int(
        os.getenv("REFERENCE_ASSET_MAX_INPUT_BYTES", str(8 * 1024 * 1024))
    )
    REFERENCE_ASSET_MAX_PIXELS: int = int(
        os.getenv("REFERENCE_ASSET_MAX_PIXELS", "25000000")
    )
    REFERENCE_ASSET_PREVIEW_MAX_PX: int = int(
        os.getenv("REFERENCE_ASSET_PREVIEW_MAX_PX", "320")
    )
    REFERENCE_ASSET_DETAIL_MAX_PX: int = int(
        os.getenv("REFERENCE_ASSET_DETAIL_MAX_PX", "1024")
    )
    REFERENCE_ASSET_WEBP_QUALITY: int = int(
        os.getenv("REFERENCE_ASSET_WEBP_QUALITY", "88")
    )
    APP_ORIGIN: str = os.getenv("APP_ORIGIN", "https://app.tanzimapp.ir").strip().rstrip("/")
    WEB_PUSH_VAPID_PUBLIC_KEY: str = os.getenv("WEB_PUSH_VAPID_PUBLIC_KEY", "").strip()
    WEB_PUSH_VAPID_PRIVATE_KEY: str = os.getenv("WEB_PUSH_VAPID_PRIVATE_KEY", "").strip()
    WEB_PUSH_VAPID_SUBJECT: str = os.getenv("WEB_PUSH_VAPID_SUBJECT", "mailto:support@tanzimapp.ir").strip()
    DONGI_OCR_URL: str = os.getenv("DONGI_OCR_URL", "http://127.0.0.1:8031/api/v1/public/ocr").strip()
    DONGI_OCR_PUBLIC_URL: str = os.getenv("DONGI_OCR_PUBLIC_URL", "https://api.chat.dongigpt.ir/api/v1/public/ocr").strip()
    DONGI_CHAT_URL: str = os.getenv("DONGI_CHAT_URL", "http://127.0.0.1:8031/api/v1/public/chat").strip()
    DONGI_CHAT_PUBLIC_URL: str = os.getenv("DONGI_CHAT_PUBLIC_URL", "https://api.chat.dongigpt.ir/api/v1/public/chat").strip()
    DONGI_STT_URL: str = os.getenv("DONGI_STT_URL", "http://127.0.0.1:8031/api/v1/public/transcribe").strip()
    DONGI_STT_PUBLIC_URL: str = os.getenv("DONGI_STT_PUBLIC_URL", "https://api.chat.dongigpt.ir/api/v1/public/transcribe").strip()
    DONGI_TTS_URL: str = os.getenv("DONGI_TTS_URL", "http://127.0.0.1:8031/api/v1/public/speech").strip()
    DONGI_TTS_PUBLIC_URL: str = os.getenv("DONGI_TTS_PUBLIC_URL", "https://api.chat.dongigpt.ir/api/v1/public/speech").strip()
    DONGI_OCR_TOKEN: str = os.getenv("DONGI_OCR_TOKEN", "").strip()
    AI_VISION_MODEL: str = os.getenv("AI_VISION_MODEL", "netarz-gemini-3.1-flash-lite").strip()
    DONGIPAY_BASE_URL: str = os.getenv(
        "DONGIPAY_BASE_URL", "http://127.0.0.1:8031/api/v1/dongipay"
    ).strip().rstrip("/")
    DONGIPAY_TOKEN: str = os.getenv("DONGIPAY_TOKEN", "").strip()
    TELEWHAT_RELAY_URL: str = os.getenv(
        "TELEWHAT_RELAY_URL", "http://127.0.0.1:8100/api/send"
    ).strip()
    TELEWHAT_TG_TARGET: str = os.getenv("TELEWHAT_TG_TARGET", "-1004353847525").strip()
    TELEWHAT_ENABLED: bool = _environment_flag("TELEWHAT_ENABLED")
    UPLOAD_DIR: Path = BASE_DIR / "uploads"
    # Product media must survive application/database replacement. Production
    # deployments provide an absolute durable mount; tests/development use an
    # operating-system runtime directory rather than the source tree.
    MEDIA_STORAGE_DIR: Path = Path(
        os.getenv("MEDIA_STORAGE_DIR", str(Path(tempfile.gettempdir()) / "tanzim-media"))
    ).expanduser().resolve()
    REFERENCE_ASSET_STORAGE_DIR: Path = Path(
        os.getenv(
            "REFERENCE_ASSET_STORAGE_DIR",
            str(Path(tempfile.gettempdir()) / "tanzim-reference-assets"),
        )
    ).expanduser().resolve()
    KAVENEGAR_API_KEY: str = os.getenv("KAVENEGAR_API_KEY", "")
    KAVENEGAR_OTP_TEMPLATE: str = os.getenv("KAVENEGAR_OTP_TEMPLATE", "tanzim-verify")
    BALE_BOT_TOKEN: str = os.getenv("BALE_BOT_TOKEN", "")
    BALE_BOT_USERNAME: str = os.getenv("BALE_BOT_USERNAME", "Tanzimapp_bot")
    POLMSG_BASE_URL: str = os.getenv("POLMSG_BASE_URL", "https://polmsg.parsindade.com").strip().rstrip("/")
    POLMSG_SEND_PATH: str = os.getenv("POLMSG_SEND_PATH", "/api/v1/messages").strip()
    POLMSG_SECRET: str = os.getenv("POLMSG_SECRET", "").strip()
    SMSIR_API_KEY: str = os.getenv("SMSIR_API_KEY", "")
    SMSIR_TEMPLATE_ID: str = os.getenv("SMSIR_TEMPLATE_ID", "310684")
    OTP_DEMO_CODE: str = os.getenv("OTP_DEMO_CODE", "12345")
    OTP_ENABLED: bool = _environment_flag("OTP_ENABLED", default=True)


settings = Settings()
if not settings.DATABASE_URL:
    raise RuntimeError(
        "DATABASE_URL is required; configure the PostgreSQL connection explicitly"
    )
if settings.DATABASE_URL.startswith("sqlite") and settings.ENVIRONMENT not in {"test", "development"}:
    raise RuntimeError("SQLite is supported only when ENVIRONMENT is test or development")
if settings.ENVIRONMENT in {"production", "prod"} and settings.SECRET_KEY == "dev-secret-change-me":
    raise RuntimeError("SECRET_KEY must be configured before production startup")
if (settings.TAXONOMY_VERSION_OVERRIDE or settings.QA_PROPOSED_TAXONOMY_ENABLED) and settings.ENVIRONMENT not in {"qa", "test"}:
    raise RuntimeError("TAXONOMY_VERSION_OVERRIDE_AND_QA_PROPOSED_REQUIRE_QA_OR_TEST")
if settings.QA_PROPOSED_TAXONOMY_ENABLED and not settings.TAXONOMY_VERSION_OVERRIDE:
    raise RuntimeError("QA_PROPOSED_TAXONOMY_REQUIRES_VERSION_OVERRIDE")
settings.UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
if settings.ENVIRONMENT in {"production", "prod"} and not os.getenv("MEDIA_STORAGE_DIR"):
    raise RuntimeError("MEDIA_STORAGE_DIR is required in production")
settings.MEDIA_STORAGE_DIR.mkdir(parents=True, exist_ok=True)
if (
    settings.ENVIRONMENT in {"production", "prod"}
    and settings.CATALOG_REFERENCE_MEDIA_V1_ENABLED
    and not os.getenv("REFERENCE_ASSET_STORAGE_DIR")
):
    raise RuntimeError("REFERENCE_ASSET_STORAGE_DIR is required when reference media is enabled in production")
settings.REFERENCE_ASSET_STORAGE_DIR.mkdir(parents=True, exist_ok=True)
