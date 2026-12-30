from datetime import datetime
import re
import unicodedata
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field, StrictInt, field_validator, model_validator
from pydantic_core import PydanticCustomError

from .mobile import INVALID_MOBILE_MESSAGE, normalize_iranian_mobile
from .inventory_policy import MAX_PRODUCT_QUANTITY


# =========================================================
# AUTH / USER
# =========================================================
USERNAME_PATTERN = re.compile(r"^[A-Za-z][A-Za-z0-9._-]*$")


class UserBase(BaseModel):
    first_name: str | None = Field(default=None, min_length=1, max_length=120)
    last_name: str | None = Field(default=None, min_length=1, max_length=120)
    username: str = Field(min_length=3, max_length=30)

    @field_validator("username", mode="before")
    @classmethod
    def validate_username(cls, value: object) -> str:
        if not isinstance(value, str):
            raise ValueError("USERNAME_INVALID")
        username = value.strip()
        if not USERNAME_PATTERN.fullmatch(username):
            raise ValueError("USERNAME_INVALID")
        return username


class SignupRequest(UserBase):
    consent_version: Literal["2026-11-29"]
    email: EmailStr | None = None
    phone: str = Field(max_length=40)
    device_fingerprint: str
    password: str = Field(min_length=8, max_length=128)
    industry_id: int | None = None

    @model_validator(mode="before")
    @classmethod
    def require_phone(cls, value: Any) -> Any:
        if not isinstance(value, dict) or "phone" not in value or value.get("phone") is None:
            raise PydanticCustomError("iranian_mobile", INVALID_MOBILE_MESSAGE)
        return value

    @field_validator("phone", mode="before")
    @classmethod
    def validate_phone(cls, value: object) -> str:
        if not isinstance(value, str):
            raise PydanticCustomError("iranian_mobile", INVALID_MOBILE_MESSAGE)
        try:
            return normalize_iranian_mobile(value)
        except ValueError as error:
            raise PydanticCustomError("iranian_mobile", INVALID_MOBILE_MESSAGE) from error

    @field_validator("password")
    @classmethod
    def validate_password_bytes(cls, value: str) -> str:
        if len(value.encode("utf-8")) > 72:
            raise ValueError("PASSWORD_TOO_LONG")
        if not any(character.isupper() for character in value):
            raise ValueError("PASSWORD_UPPERCASE_REQUIRED")
        if not any(character.islower() for character in value):
            raise ValueError("PASSWORD_LOWERCASE_REQUIRED")
        if not any(character.isdigit() for character in value):
            raise ValueError("PASSWORD_NUMBER_REQUIRED")
        return value


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=120)
    password: str = Field(min_length=1, max_length=128)
    device_fingerprint: str = Field(min_length=1, max_length=255)

    @field_validator("username")
    @classmethod
    def normalize_identifier(cls, value: str) -> str:
        return value.strip()

    @field_validator("password")
    @classmethod
    def validate_login_password_bytes(cls, value: str) -> str:
        if len(value.encode("utf-8")) > 72:
            raise ValueError("PASSWORD_TOO_LONG")
        return value


class PasswordRecoveryRequest(BaseModel):
    identifier: str = Field(min_length=1, max_length=120)

    model_config = ConfigDict(extra="forbid")

    @field_validator("identifier")
    @classmethod
    def normalize_identifier(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("RECOVERY_IDENTIFIER_REQUIRED")
        return normalized


class PasswordRecoveryResponse(BaseModel):
    message: str = "PASSWORD_RECOVERY_REQUEST_ACCEPTED"
    delivery_available: bool = False


class OtpRequest(BaseModel):
    channel: Literal["sms", "bale"] = "sms"
    phone: str = Field(min_length=10, max_length=20)
    model_config = ConfigDict(extra="forbid")

    @field_validator("phone")
    @classmethod
    def clean_phone(cls, value: str) -> str:
        return value.strip()


class OtpRequestResponse(BaseModel):
    bot_url: str | None = None
    success: bool = True
    cooldown: int = 60
    expires_in: int = 180
    is_new_user: bool = False
    message: str = "کد ورود یکبار مصرف ارسال شد"


class OtpVerifyRequest(BaseModel):
    consent_version: Literal["2026-11-29"] | None = None
    phone: str = Field(min_length=10, max_length=20)
    code: str = Field(min_length=4, max_length=10)
    device_fingerprint: str = Field(min_length=1, max_length=255)
    full_name: str | None = Field(default=None, max_length=120)
    store_name: str | None = Field(default=None, max_length=120)
    model_config = ConfigDict(extra="forbid")

    @field_validator("phone", "code", "device_fingerprint")
    @classmethod
    def clean_fields(cls, value: str) -> str:
        return value.strip()

    @field_validator("full_name", "store_name")
    @classmethod
    def clean_optional_fields(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class PhoneChangeRequestIn(BaseModel):
    new_phone: str = Field(min_length=10, max_length=20)
    channel: Literal["sms", "bale"] = "sms"


class PhoneChangeConfirmIn(BaseModel):
    new_phone: str = Field(min_length=10, max_length=20)
    code: str = Field(min_length=5, max_length=5)


class UserUpdate(BaseModel):
    first_name: str | None = Field(default=None, min_length=1, max_length=120)
    last_name: str | None = Field(default=None, min_length=1, max_length=120)
    username: str | None = Field(default=None, min_length=3, max_length=120)
    email: EmailStr | None = None
    phone: str | None = Field(default=None, max_length=40)
    store_name: str | None = Field(default=None, min_length=1, max_length=160)
    invoice_address: str | None = Field(default=None, max_length=160)
    invoice_account: str | None = Field(default=None, max_length=34, pattern=r"^[0-9۰-۹٠-٩ -]*$")

    @field_validator("invoice_address", "invoice_account")
    @classmethod
    def normalize_invoice_footer(cls, value: str | None) -> str | None:
        return " ".join((value or "").split()) or None

    store_currency_unit: Literal["toman", "rial"] | None = None

    @model_validator(mode="before")
    @classmethod
    def reject_explicit_empty_phone(cls, value: Any) -> Any:
        if isinstance(value, dict) and "phone" in value and value.get("phone") is None:
            raise PydanticCustomError("iranian_mobile", INVALID_MOBILE_MESSAGE)
        return value

    @field_validator("phone", mode="before")
    @classmethod
    def validate_phone(cls, value: object) -> str | None:
        if value is None:
            return None
        if not isinstance(value, str):
            raise PydanticCustomError("iranian_mobile", INVALID_MOBILE_MESSAGE)
        try:
            return normalize_iranian_mobile(value)
        except ValueError as error:
            raise PydanticCustomError("iranian_mobile", INVALID_MOBILE_MESSAGE) from error

    @field_validator("store_name", mode="before")
    @classmethod
    def validate_store_name(cls, value: object) -> str | None:
        if value is None:
            return None
        if not isinstance(value, str) or not value.strip():
            raise ValueError("STORE_NAME_REQUIRED")
        return value.strip()


class PasswordUpdate(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=8, max_length=128)

    @field_validator("new_password")
    @classmethod
    def validate_new_password(cls, value: str) -> str:
        if len(value.encode("utf-8")) > 72:
            raise ValueError("PASSWORD_TOO_LONG")
        if not any(character.isupper() for character in value):
            raise ValueError("PASSWORD_UPPERCASE_REQUIRED")
        if not any(character.islower() for character in value):
            raise ValueError("PASSWORD_LOWERCASE_REQUIRED")
        if not any(character.isdigit() for character in value):
            raise ValueError("PASSWORD_NUMBER_REQUIRED")
        return value


class IndustrySelect(BaseModel):
    industry_id: int

class IndustrySimpleOut(BaseModel):
    id: int
    name: str

    model_config = ConfigDict(
        from_attributes=True
    )

class UserOut(BaseModel):
    id: int
    first_name: str | None
    last_name: str | None
    username: str
    email: str | None = None
    phone: str | None = None
    plan: str
    is_active: bool
    is_admin: bool
    role: Literal["USER", "ADMIN"]
    is_system_admin: bool
    subscription_started_at: datetime | None = None
    subscription_expires_at: datetime | None = None
    industry_id: int | None = None
    created_at: datetime
    industry: IndustrySimpleOut | None = None
    store_id: int | None = None
    store_name: str | None = None
    invoice_address: str | None = None
    invoice_account: str | None = None
    membership_id: int | None = None
    store_role_id: int | None = None
    store_role_name: str | None = None
    store_permissions: list[str] = Field(default_factory=list)
    is_store_owner: bool = False
    temporary_password_required: bool = False
    credentials_notice_viewed: bool = True
    membership_authorization_checked_at: datetime | None = None
    store_operating_mode: Literal["solo", "team"] | None = None
    store_policy_version: int | None = None
    store_policy_changed_at: datetime | None = None
    price_display_unit: Literal["TOMAN", "RIAL"] = "TOMAN"

    model_config = ConfigDict(from_attributes=True)

class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserOut


class StoreRoleCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    permissions: list[str] = Field(default_factory=list)


class StoreRoleUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    permissions: list[str] | None = None


class StoreRoleOut(BaseModel):
    id: int
    name: str
    permissions: list[str]
    assigned_count: int = 0


class PersonnelCreate(BaseModel):
    first_name: str = Field(min_length=1, max_length=120)
    last_name: str = Field(min_length=1, max_length=120)
    username: str | None = Field(default=None, min_length=3, max_length=120)
    role_id: int


class PersonnelUpdate(BaseModel):
    role_id: int | None = None
    active: bool | None = None


class PersonnelOut(BaseModel):
    membership_id: int
    user_id: int
    first_name: str
    last_name: str
    username: str
    role_id: int
    role_name: str
    active: bool
    temporary_password_required: bool
    credentials_notice_viewed: bool
    created_at: datetime
    last_activity_at: datetime | None = None


class PersonnelCreated(PersonnelOut):
    temporary_password: str


class PersonnelCapacityOut(BaseModel):
    enabled: bool
    used: int
    limit: int | None
    available: int | None


class ActivityOut(BaseModel):
    id: int
    actor_user_id: int
    actor_membership_id: int
    actor_display_name: str
    actor_role_name: str
    operation_id: str
    target_entity: str
    target_id: str | None
    action: str
    before: dict[str, Any] | None
    after: dict[str, Any] | None
    outcome: str
    client_occurred_at: datetime | None
    accepted_at: datetime


class ActivityPage(BaseModel):
    items: list[ActivityOut]
    total: int
    page: int
    page_size: int


# =========================================================
# CATEGORY
# =========================================================
class CategoryBase(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str | None = None


class CategoryCreate(CategoryBase):
    id: int | None = Field(default=None, gt=0)


class CategoryUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = None
    is_active: bool | None = None


class CategoryOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    description: str | None = None
    code: str | None = None
    sector_code: str | None = None
    origin: Literal["system", "custom", "legacy"] = "legacy"
    approval_status: str = "legacy"
    is_active: bool = True
    reference_key: str | None = None
    taxonomy_version: str | None = None
    version: int = 1
    created_at: datetime
    updated_at: datetime


class CategoryWithStats(CategoryOut):
    product_count: int
    total_quantity: int


class ReferenceCategoryOut(BaseModel):
    id: int
    reference_key: str
    code: str
    name_fa: str
    examples: list[str]
    approval_status: Literal["approved", "proposed"]


class ReferenceSectorOut(BaseModel):
    id: int
    reference_key: str
    code: str
    name_fa: str
    taxonomy_version: str
    custom_categories_allowed: bool


class TaxonomyStoreStateOut(BaseModel):
    taxonomy_version: str | None
    taxonomy_policy_version: int
    sector_code: str | None
    adopted_at: datetime | None
    has_historical_inventory_usage: bool
    adoption_enabled: bool


class TaxonomyAdoptRequest(BaseModel):
    sector_code: str = Field(pattern=r"^\d{2}$")
    expected_policy_version: int = Field(ge=0)


class RecategorizationPreviewRequest(BaseModel):
    product_ids: list[int] = Field(min_length=1, max_length=100)
    destination_category_id: int = Field(gt=0)


class RecategorizationTarget(BaseModel):
    product_id: int
    version: int
    current_category_id: int | None
    internal_labels_to_replace: int = Field(ge=0)


class RecategorizationPreviewOut(BaseModel):
    store_id: int
    destination_category_id: int
    targets: list[RecategorizationTarget]
    expires_at: str
    confirmation_token: str


class RecategorizationConfirmRequest(BaseModel):
    operation_id: str = Field(min_length=8, max_length=64)
    destination_category_id: int = Field(gt=0)
    targets: list[RecategorizationTarget] = Field(min_length=1, max_length=100)
    expires_at: str
    confirmation_token: str = Field(min_length=64, max_length=64)


class BarcodeResolutionOut(BaseModel):
    status: Literal["active", "retired", "ambiguous", "not_found", "unavailable"]
    value: str
    target_id: int | None = None
    barcode_id: int | None = None
    product_version: int | None = None


class LabelOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    name: str
    normalized_name: str
    version: int = 1
    created_at: datetime
    updated_at: datetime


# =========================================================
# CATALOG
# =========================================================
class CatalogAdoptionStatus(BaseModel):
    enabled: bool
    cursor_read_v2_enabled: bool
    reference_media_v1_enabled: bool
    offline_families_v1_enabled: bool


class CatalogProductBase(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=5000)
    brand: str | None = Field(default=None, max_length=120)
    image_url: str | None = Field(default=None, max_length=500)
    is_packaged: bool = False
    pack_size: StrictInt | None = Field(default=None, ge=1)

    @model_validator(mode="after")
    def validate_packaging(self):
        if not self.is_packaged:
            self.pack_size = None
        elif self.pack_size is None:
            raise ValueError("PACK_SIZE_REQUIRED")
        return self

    @field_validator("name")
    @classmethod
    def normalize_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("CATALOG_NAME_REQUIRED")
        return value

    @field_validator("description", "brand", "image_url")
    @classmethod
    def normalize_optional_text(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        if not value:
            return None
        return value

class CatalogProductCreate(CatalogProductBase):
    industry_id: int = Field(gt=0)
    family_id: int | None = Field(default=None, gt=0)


class CatalogProductUpdate(BaseModel):
    industry_id: int | None = Field(default=None, gt=0)
    family_id: int | None = Field(default=None, gt=0)
    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=5000)
    brand: str | None = Field(default=None, max_length=120)
    image_url: str | None = Field(default=None, max_length=500)
    is_packaged: bool | None = None
    pack_size: StrictInt | None = Field(default=None, ge=1)

    @field_validator("name")
    @classmethod
    def normalize_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        if not value:
            raise ValueError("CATALOG_NAME_REQUIRED")
        return value

    @field_validator("description", "brand", "image_url")
    @classmethod
    def normalize_optional_text(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return value.strip() or None

class CatalogReferenceAssetSummary(BaseModel):
    asset_id: str
    content_hash: str
    storage_key: str
    width: int
    height: int
    byte_size: int


class CatalogProductOut(BaseModel):
    id: int

    industry_id: int

    is_active: bool

    name: str

    description: str | None

    brand: str | None

    image_url: str | None

    reference_preview_url: str | None = None

    reference_detail_url: str | None = None

    reference_preview: CatalogReferenceAssetSummary | None = None

    reference_detail: CatalogReferenceAssetSummary | None = None

    reference_family_slug: str | None = None

    is_packaged: bool

    pack_size: int | None

    created_at: datetime

    industry: IndustrySimpleOut

    model_config = ConfigDict(from_attributes=True)


class CatalogProductPage(BaseModel):
    items: list[CatalogProductOut]
    next_cursor: str | None
    has_more: bool


class CatalogFamilyCreate(BaseModel):
    industry_id: int = Field(gt=0)
    slug: str = Field(pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$", min_length=2, max_length=120)
    name: str = Field(min_length=1, max_length=200)
    sort_order: int = Field(default=0, ge=0)

    @field_validator("name")
    @classmethod
    def normalize_family_name(cls, value: str) -> str:
        return value.strip()


class CatalogFamilyOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    industry_id: int
    slug: str
    name: str
    is_active: bool
    sort_order: int
    created_at: datetime
    updated_at: datetime


class CatalogFamilyBrowseOut(CatalogFamilyOut):
    product_count: int = 0


class ReferenceMediaAssetOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    source_sha256: str
    content_sha256: str
    mime_type: str
    width: int
    height: int
    byte_size: int
    variant_type: Literal["preview", "detail"]
    validation_status: Literal["approved", "review", "rejected"]
    created_at: datetime
    read_url: str


class ReferenceMediaIngestOut(BaseModel):
    source_sha256: str
    deduplicated: bool
    assets: list[ReferenceMediaAssetOut]


class CatalogPublishRequest(BaseModel):
    request_id: str = Field(pattern=r"^[0-9a-fA-F-]{36}$")
    industry_id: int = Field(gt=0)


class CatalogReleaseOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    request_id: str
    industry_id: int
    version: int
    status: Literal["staging", "published", "superseded", "failed"]
    manifest_path: str | None
    manifest_hash: str | None
    previous_release_id: str | None
    created_at: datetime
    published_at: datetime | None


# =========================================================
# INVENTORY
# =========================================================
class InventoryCreate(BaseModel):
    custom_label: str | None = None
    note: str | None = None
    quantity: int = Field(default=0, ge=0, le=MAX_PRODUCT_QUANTITY)
    price: int = Field(default=0, ge=0)
    sale_price: int | None = Field(default=None, ge=0)
    purchase_price: int | None = Field(default=None, ge=0)
    low_stock_threshold: int = Field(default=0, ge=0)
    low_stock_alert: bool = False


class InventoryUpdate(BaseModel):
    custom_label: str | None = None
    note: str | None = None
    quantity: int | None = Field(default=None, ge=0, le=MAX_PRODUCT_QUANTITY)
    price: int | None = Field(default=None, ge=0)
    sale_price: int | None = Field(default=None, ge=0)
    purchase_price: int | None = Field(default=None, ge=0)
    low_stock_threshold: int | None = Field(default=None, ge=0)
    low_stock_alert: bool | None = None


class InventoryOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    catalog_product_id: int
    is_catalog_backed: bool = False
    category_id: int | None = None
    label_ids: list[int] = []
    quantity: int
    price: int
    sale_price: int | None = None
    purchase_price: int | None = None
    price_missing: bool = False

    image_url: str | None = None
    media_asset_id: str | None = None
    media_version: int | None = None
    media_content_sha256: str | None = None
    media_byte_size: int | None = None
    media_preview_url: str | None = None
    media_detail_url: str | None = None
    version: int = 1
    primary_sku: str | None = None

    custom_label: str | None = None
    note: str | None = None

    low_stock_threshold: int
    low_stock_alert: bool

    is_hidden: bool
    deleted_at: datetime | None = None

    status: str

    created_at: datetime
    updated_at: datetime

    catalog_product: CatalogProductOut


class InventoryMeta(BaseModel):
    page: int
    limit: int
    total: int


class InventoryListResponse(BaseModel):
    items: list[InventoryOut]
    meta: InventoryMeta

# =========================================================
# TRANSACTIONS
# =========================================================
class CounterpartyBase(BaseModel):
    kind: Literal["person", "organization"] = "person"
    name: str = Field(min_length=1, max_length=160)
    phone: str | None = Field(default=None, max_length=32)
    address: str | None = Field(default=None, max_length=300)

    @field_validator("name", "phone", "address", mode="before")
    @classmethod
    def trim_counterparty_text(cls, value: object) -> object:
        if isinstance(value, str):
            value = value.strip()
            return value or None
        return value


class CounterpartyCreate(CounterpartyBase):
    pass


class CounterpartyUpdate(BaseModel):
    kind: Literal["person", "organization"] | None = None
    name: str | None = Field(default=None, min_length=1, max_length=160)
    phone: str | None = Field(default=None, max_length=32)
    address: str | None = Field(default=None, max_length=300)

    @field_validator("name", "phone", "address", mode="before")
    @classmethod
    def trim_counterparty_update_text(cls, value: object) -> object:
        if isinstance(value, str):
            value = value.strip()
            return value or None
        return value


class CounterpartyOut(CounterpartyBase):
    model_config = ConfigDict(from_attributes=True)

    id: int
    created_at: datetime
    updated_at: datetime


class TransactionCreate(BaseModel):
    type: Literal["stock_in", "stock_out"]
    quantity: int = Field(gt=0, le=MAX_PRODUCT_QUANTITY)
    note: str | None = None


class TransactionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    inventory_item_id: int
    type: str
    quantity: int
    before_quantity: int
    after_quantity: int
    note: str | None = None
    created_at: datetime


# =========================================================
# CUSTOM PRODUCTS
# =========================================================
class CustomProductCreate(BaseModel):
    name: str
    description: str | None = None
    image_url: str | None = None
    quantity: int = Field(default=0, ge=0, le=MAX_PRODUCT_QUANTITY)
    price: int = Field(default=0, ge=0)
    note: str | None = None


class CustomProductUpdate(BaseModel):
    name: str | None = None
    description: str | None = None
    image_url: str | None = None
    quantity: int | None = Field(default=None, ge=0, le=MAX_PRODUCT_QUANTITY)
    price: int | None = Field(default=None, ge=0)
    note: str | None = None


class CustomProductOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    description: str | None = None
    image_url: str | None = None
    quantity: int
    price: int
    note: str | None = None
    created_at: datetime
    updated_at: datetime


# =========================================================
# DASHBOARD
# =========================================================
class DashboardStats(BaseModel):
    total_products: int

    hidden_products: int

    deleted_products: int

    inventory_value: int

    low_stock: int

    out_of_stock: int


class InventoryStats(BaseModel):
    total_items: int
    total_quantity: int
    inventory_value: int
    low_stock_count: int
    out_of_stock_count: int
    cheapest_price: int | None = None
    most_expensive_price: int | None = None


# =========================================================
# PAGINATION
# =========================================================
class PaginationMeta(BaseModel):
    total: int
    page: int
    limit: int


class PaginatedInventory(BaseModel):
    items: list[InventoryOut]
    meta: PaginationMeta


class PaginatedCatalog(BaseModel):
    items: list[CatalogProductOut]
    meta: PaginationMeta


# =========================================================
# BULK SYNC (offline -> online)
# =========================================================
class InventorySyncItem(BaseModel):
    id: int
    quantity: int = Field(ge=0, le=MAX_PRODUCT_QUANTITY)
    price: int
    custom_label: str | None = None
    note: str | None = None


class InventoryBulkSync(BaseModel):
    items: list[InventorySyncItem]


class BarcodeOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    store_id: int
    product_id: int
    value: str
    source: Literal["manufacturer", "tanzim"]
    symbology: Literal["code128", "datamatrix", "ean13", "ean8", "upca", "upce", "unknown"]
    meaning: Literal["unit", "package"]
    scan_quantity: int
    is_active: bool
    is_default: bool
    version: int
    lifecycle_status: Literal["active", "retired", "deleted"] = "active"
    reservation_id: int | None = None
    category_reference_key: str | None = None
    created_at: datetime
    updated_at: datetime


class BarcodeSnapshot(BaseModel):
    items: list[BarcodeOut]


class IdentificationSettingsOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    store_id: int
    sku_mode: Literal["legacy", "manual", "automatic", "imported", "external", "hybrid"]
    barcode_mode: Literal["legacy", "existing", "internal", "hybrid", "external"]
    sku_prefix: str | None = None
    sku_suffix: str | None = None
    sku_separator: str = "-"
    sequence_width: int = 6
    sku_template: str | None = None
    allow_manual_override: bool = False
    default_internal_symbology: Literal["datamatrix", "code128"] = "datamatrix"
    sku_normalization_version: int = 1
    next_sku_preview: str | None = None
    version: int


class IdentificationSettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_version: int = Field(ge=0)
    sku_mode: Literal["legacy", "manual", "automatic", "imported", "external", "hybrid"]
    barcode_mode: Literal["legacy", "existing", "internal", "hybrid", "external"]
    sku_prefix: str | None = Field(default=None, max_length=32)
    sku_suffix: str | None = Field(default=None, max_length=32)
    sku_separator: str = Field(default="-", min_length=1, max_length=4)
    sequence_width: int = Field(default=6, ge=1, le=18)
    sku_template: str | None = Field(default=None, max_length=160)
    allow_manual_override: bool = False
    default_internal_symbology: Literal["datamatrix", "code128"] = "datamatrix"

    @field_validator("sku_prefix", "sku_suffix", "sku_template")
    @classmethod
    def reject_control_characters(cls, value: str | None) -> str | None:
        if value is not None and any(unicodedata.category(character) in {"Cc", "Cs"} for character in value):
            raise ValueError("SKU_SETTING_CONTROL_CHARACTER_INVALID")
        return value

    @field_validator("sku_separator")
    @classmethod
    def validate_separator(cls, value: str) -> str:
        if any(unicodedata.category(character) in {"Cc", "Cs", "Zl", "Zp"} for character in value):
            raise ValueError("SKU_SEPARATOR_INVALID")
        return value


class ProductSkuOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    store_id: int
    product_id: int
    raw_value: str
    canonical_value: str
    source: Literal["manual", "generated", "imported", "external", "legacy"]
    status: Literal["active", "retired", "pending_allocation"]
    is_primary: bool
    external_system: str | None = None
    external_reference: str | None = None
    replaced_by_sku_id: int | None = None
    version: int
    created_at: datetime
    updated_at: datetime
    retired_at: datetime | None = None


class ProductSkuCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: StrictInt = Field(gt=0, le=9_007_199_254_740_991)
    value: str = Field(min_length=1, max_length=256)
    source: Literal["manual", "imported", "external"]
    external_system: str | None = Field(default=None, max_length=80)
    external_reference: str | None = Field(default=None, max_length=160)

    @model_validator(mode="after")
    def validate_external_metadata(self):
        if self.source == "external" and not self.external_system:
            raise ValueError("EXTERNAL_SYSTEM_REQUIRED")
        if self.source != "external" and (self.external_system or self.external_reference):
            raise ValueError("EXTERNAL_METADATA_REQUIRES_EXTERNAL_SOURCE")
        return self


class ProductSkuRetire(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_version: int = Field(ge=1)


class ProductSkuReplace(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: StrictInt = Field(gt=0, le=9_007_199_254_740_991)
    expected_version: int = Field(ge=1)
    value: str = Field(min_length=1, max_length=256)
    source: Literal["manual", "imported", "external"] = "manual"


class ProductSkuResolutionOut(BaseModel):
    status: Literal["found", "retired", "unknown"]
    canonical_value: str
    sku: ProductSkuOut | None = None


class ProductSkuSnapshot(BaseModel):
    items: list[ProductSkuOut]


class InventoryMovementOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    operation_id: str
    product_id: int
    actor_user_id: int
    actor_membership_id: int
    kind: Literal["receive", "issue", "correction", "reversal"]
    delta: int
    correction_quantity: int | None
    scan_source: Literal["manual", "hardware", "camera"]
    barcode_id: int | None
    barcode_value: str | None
    scan_quantity: int
    before_quantity: int
    after_quantity: int
    reverses_operation_id: str | None
    invoice_id: int | None = None
    invoice_line_id: int | None = None
    created_at: datetime


class SyncOperationIn(BaseModel):
    operation_id: str = Field(min_length=1, max_length=64)
    entity: Literal["product", "category", "label", "barcode", "product_sku", "inventory_movement", "invoice"]
    entity_id: int
    operation: Literal["CREATE", "UPDATE", "DELETE"]
    payload: dict[str, Any] | None = None
    base_version: int | None = Field(default=None, ge=1)
    client_occurred_at: datetime | None = None
    execution_mode: Literal["solo", "team"] | None = None
    policy_version: int | None = Field(default=None, ge=1)


class StoreOperatingModeOut(BaseModel):
    operating_mode: Literal["solo", "team"]
    policy_version: int
    changed_at: datetime
    changed_by_user_id: int | None
    team_eligible: bool


class TeamActivationRequest(BaseModel):
    transition_id: str = Field(min_length=1, max_length=64)
    expected_policy_version: int = Field(ge=1)


class SyncBatchRequest(BaseModel):
    operations: list[SyncOperationIn] = Field(max_length=200)


class SyncOperationResult(BaseModel):
    operation_id: str
    status: Literal["applied", "conflict", "fatal_error"]
    entity_id: int
    record: dict[str, Any] | InventoryOut | None = None
    error: str | None = None


class SyncBatchResponse(BaseModel):
    results: list[SyncOperationResult]
    cursor: int


class SyncChangeOut(BaseModel):
    cursor: int
    entity: Literal["product"]
    entity_id: int
    operation: Literal["UPSERT", "DELETE"]
    record: InventoryOut | None = None


class SyncChangesResponse(BaseModel):
    cursor: int
    changes: list[SyncChangeOut]


# =========================================================
# GENERIC RESPONSES
# =========================================================
class ApiResponse(BaseModel):
    success: bool = True
    data: Any = None


class MessageResponse(BaseModel):
    success: bool = True
    message: str


class ErrorResponse(BaseModel):
    success: bool = False
    detail: str

# =========================================================
# PLAN
# =========================================================
class EntitlementOut(BaseModel):
    user_id: int
    plan: str
    label: str
    status: Literal["active", "expired"]
    account_status: Literal["active"]
    started_at: datetime | None = None
    expires_at: datetime | None = None
    server_time: datetime
    synced_at: datetime
    capabilities: dict[str, bool]
    limits: dict[str, int | None]
    tools: dict[str, bool]
    store_id: int | None = None
    base_plan: str
    entitlement_source: Literal["subscription", "grant", "administrator"]
    grant_id: int | None = None
    grant_expires_at: datetime | None = None
    policy_revision: int


class PlanDefinitionOut(BaseModel):
    id: str
    name: str
    description: str | None = None
    price_minor: int | None = None
    price_toman: int | None = None
    first_month_price_minor: int | None = None
    first_month_price_toman: int | None = None
    discount_percent: int | None = None
    annual_price_toman: int | None = None
    annual_first_purchase_price_toman: int | None = None
    annual_discount_percent: int | None = None
    annual_savings_toman: int | None = None
    annual_monthly_equivalent_toman: int | None = None
    annual_term_days: int | None = None
    campaign_id: str | None = None
    campaign_title: str | None = None
    campaign_discount_percent: int | None = None
    campaign_price_toman: int | None = None
    campaign_ends_at: datetime | None = None
    currency: str
    duration: int | None = None
    duration_unit: Literal["day", "month", "year"] | None = None
    is_offer_available: bool = False
    is_active: bool
    features: dict[str, bool]
    limits: dict[str, int | None]
    policy_revision: int
    commercial_status: Literal["legacy_unapproved", "legacy_only"]
    configuration_errors: list[str] = Field(default_factory=list)
    created_at: datetime

    updated_at: datetime


class PlanCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(pattern=r"^[a-z0-9_-]+$", min_length=2, max_length=40)
    name: str = Field(min_length=1, max_length=120)
    description: str | None = None
    price_toman: StrictInt | None = Field(default=None, ge=0, le=10_000_000_000)
    duration: int | None = Field(default=None, gt=0)
    duration_unit: Literal["day", "month", "year"] | None = None
    is_offer_available: bool = False
    is_active: bool = True
    features: dict[str, bool]
    limits: dict[str, int | None]
    reason: str = Field(min_length=3, max_length=1000)


class PlanPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(ge=1)
    reason: str = Field(min_length=3, max_length=1000)
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = None
    price_toman: StrictInt | None = Field(default=None, ge=0, le=10_000_000_000)
    duration: int | None = Field(default=None, gt=0)
    duration_unit: Literal["day", "month", "year"] | None = None
    is_offer_available: bool | None = None
    is_active: bool | None = None
    features: dict[str, bool] | None = None
    limits: dict[str, int | None] | None = None


class PlanOfferOut(BaseModel):
    offer_id: str
    plan_id: str
    plan_revision: int
    amount_toman: int
    currency: Literal["TOMAN"]
    term_count: int
    term_unit: Literal["day", "month", "year"]
    captured_at: datetime
    checkout_available: Literal[False] = False
    checkout_status: Literal["PAYMENT_PROVIDER_NOT_CONFIGURED"] = "PAYMENT_PROVIDER_NOT_CONFIGURED"



class StorePlanGrantCreate(BaseModel):
    request_id: str = Field(pattern=r"^[A-Za-z0-9_-]+$", min_length=8, max_length=64)
    store_id: int = Field(gt=0)
    plan_id: Literal["personal", "pro", "vip"]
    source: Literal["early_user_gift", "support", "promotion", "manual"]
    reason: str = Field(min_length=3, max_length=2000)
    starts_at: datetime
    ends_at: datetime


class StorePlanGrantRevoke(BaseModel):
    reason: str = Field(min_length=3, max_length=2000)


class StorePlanGrantOut(BaseModel):
    id: int
    request_id: str
    store_id: int
    plan_id: str
    source: str
    reason: str
    starts_at: datetime
    ends_at: datetime
    granted_by_user_id: int
    revoked_at: datetime | None = None
    revoked_by_user_id: int | None = None
    revocation_reason: str | None = None
    created_at: datetime


class AdminUserStateUpdate(BaseModel):
    is_active: bool


class AdminUserRoleUpdate(BaseModel):
    role: Literal["USER", "ADMIN"]


class AdminSubscriptionUpdate(BaseModel):
    plan: str
    subscription_started_at: datetime | None = None
    subscription_expires_at: datetime | None = None


class PlatformConfigOut(BaseModel):
    otp_enabled: bool = False
    registration_enabled: bool = True
    telewhat_alerts_enabled: bool = True
    telewhat_target: str = "-1004353847525"
    telewhat_relay_url: str = "http://127.0.0.1:8100/api/send"
    maintenance_mode: bool = False


class PlatformConfigUpdate(BaseModel):
    otp_enabled: bool | None = None
    registration_enabled: bool | None = None
    telewhat_alerts_enabled: bool | None = None
    telewhat_target: str | None = None
    telewhat_relay_url: str | None = None
    maintenance_mode: bool | None = None


class AdminStatsOut(BaseModel):
    total_users: int
    active_users: int
    users_by_plan: dict[str, int]
    total_stores: int
    total_items: int
    total_quantity: float
    total_inventory_value: float
    total_logs_today: int
    error_logs_today: int
    config: dict[str, Any]


class AdminStoreOut(BaseModel):
    id: int
    name: str
    owner_user_id: int
    owner_username: str | None = None
    owner_name: str | None = None
    owner_phone: str | None = None
    plan: str
    industry_id: int | None = None
    industry_name: str | None = None
    operating_mode: str
    item_count: int = 0
    total_units: float = 0.0
    total_inventory_value: float = 0.0
    created_at: datetime


class AdminLogItem(BaseModel):
    id: int
    created_at: datetime
    level: str
    source: str
    event: str
    user_id: int | None = None
    store_id: int | None = None
    request_id: str | None = None
    path: str | None = None
    status_code: int | None = None
    message: str
    details: dict[str, Any] | None = None
    ip_address: str | None = None


class AdminLogsResponse(BaseModel):
    total: int
    items: list[AdminLogItem]


class AiUsageModelBreakdown(BaseModel):
    model: str
    count: int
    success_count: int
    failed_count: int
    estimated_cost_usd: float
    estimated_cost_toman: int


class AiUsageStoreBreakdown(BaseModel):
    store_id: int | None = None
    store_name: str
    count: int
    success_count: int
    failed_count: int
    last_used_at: datetime | None = None


class AdminAiUsageOut(BaseModel):
    active_ocr_url: str
    active_chat_url: str
    active_vision_model: str
    dongigpt_live: dict[str, Any] | None = None
    available_vision_models: list[dict[str, Any]] = []
    today_requests: int = 0
    week_requests: int = 0
    month_requests: int = 0
    total_requests: int = 0
    success_count: int = 0
    failed_count: int = 0
    total_estimated_cost_usd: float = 0.0
    total_estimated_cost_toman: int = 0
    by_model: list[AiUsageModelBreakdown] = []
    by_store: list[AiUsageStoreBreakdown] = []
    recent_logs: list[AdminLogItem] = []


class AdminUserOut(UserOut):
    subscription_status: Literal["active", "expired"]
    last_activity_at: datetime | None = None
    remaining_days: int | None = None
    device_limit_mode: Literal["inherit", "unlimited", "limited"]
    device_limit_override: int | None = None
    effective_device_limit: int | None = None
    device_limit_source: Literal["plan", "user"]
    active_session_count: int = 0


class AdminDevicePolicyUpdate(BaseModel):
    mode: Literal["inherit", "unlimited", "limited"]
    limit: int | None = Field(default=None, gt=0)

    @model_validator(mode="after")
    def validate_policy(self):
        if (self.mode == "limited") != (self.limit is not None):
            raise ValueError("DEVICE_POLICY_INVALID")
        return self
    

class DeviceInfo(BaseModel):
    device_fingerprint: str

class IndustryBase(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=5000)

    @field_validator("name")
    @classmethod
    def normalize_industry_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("INDUSTRY_NAME_REQUIRED")
        return value


class IndustryCreate(IndustryBase):
    is_active: bool = True
    tools: dict[str, bool] | None = None

    @field_validator("tools")
    @classmethod
    def validate_tools(cls, value):
        if value is not None and set(value) - {"import", "labels", "categories", "export", "catalog", "recovery"}:
            raise ValueError("UNKNOWN_TOOL_ID")
        return value


class IndustryUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    is_active: bool | None = None
    description: str | None = Field(default=None, max_length=5000)
    tools: dict[str, bool] | None = None

    @field_validator("tools")
    @classmethod
    def validate_tools(cls, value):
        if value is not None and set(value) - {"import", "labels", "categories", "export", "catalog", "recovery"}:
            raise ValueError("UNKNOWN_TOOL_ID")
        return value

    @field_validator("name")
    @classmethod
    def normalize_industry_update_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        if not value:
            raise ValueError("INDUSTRY_NAME_REQUIRED")
        return value


class IndustryOut(IndustryBase):
    sector_code: str | None = None
    id: int
    is_active: bool
    tools: dict[str, bool]

    model_config = ConfigDict(from_attributes=True)

