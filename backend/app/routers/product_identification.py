from __future__ import annotations

from fastapi import APIRouter

from ..deps import CurrentUser, DbSession
from ..schemas import IdentificationSettingsOut, IdentificationSettingsUpdate
from ..services.activity_service import record_store_activity
from ..services.product_identification_service import (
    SKU_NORMALIZATION_VERSION,
    get_identification_settings,
    update_identification_settings,
)
from ..services.store_service import owner_store_context


router = APIRouter(prefix="/store/product-identification", tags=["product identification"])


def _output(settings) -> IdentificationSettingsOut:
    return IdentificationSettingsOut.model_validate(settings).model_copy(
        update={"sku_normalization_version": SKU_NORMALIZATION_VERSION}
    )


@router.get("", response_model=IdentificationSettingsOut)
def read_settings(current_user: CurrentUser, db: DbSession):
    context = owner_store_context(db, current_user)
    return _output(get_identification_settings(db, context.store.id))


@router.patch("", response_model=IdentificationSettingsOut)
def update_settings(payload: IdentificationSettingsUpdate, current_user: CurrentUser, db: DbSession):
    context = owner_store_context(db, current_user)
    before = _output(get_identification_settings(db, context.store.id)).model_dump(mode="json")
    updated = update_identification_settings(
        db,
        store_id=context.store.id,
        membership_id=context.membership.id,
        expected_version=payload.expected_version,
        values=payload.model_dump(exclude={"expected_version"}),
    )
    after = _output(updated)
    record_store_activity(
        db,
        current_user,
        action="product_identification.settings_updated",
        target_entity="store_identification_settings",
        target_id=context.store.id,
        before=before,
        after=after.model_dump(mode="json"),
    )
    db.commit()
    db.refresh(updated)
    return _output(updated)
