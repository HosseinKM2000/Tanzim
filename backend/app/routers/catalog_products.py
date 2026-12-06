from fastapi import APIRouter, HTTPException, Query, status

from ..deps import CurrentCatalogManager, CurrentCatalogUser, DbSession

from ..schemas import (
    CatalogAdoptionStatus,
    CatalogProductCreate,
    CatalogProductUpdate,
    CatalogProductOut,
    CatalogProductPage,
    CatalogFamilyBrowseOut,
    CatalogFamilyCreate,
    CatalogFamilyOut,
)
from ..config import settings

from ..services import catalog_product_service
from ..services.authorization_service import is_admin
from ..services.store_service import active_store_context

router = APIRouter(
    prefix="/catalog-products",
    tags=["catalog-products"],
)


def _authorized_industry(db: DbSession, user, requested: int | None) -> int | None:
    if is_admin(user):
        return requested
    store_industry_id = active_store_context(db, user).store.industry_id
    if store_industry_id is None:
        raise HTTPException(status_code=409, detail="INDUSTRY_NOT_SELECTED")
    if requested is not None and requested != store_industry_id:
        raise HTTPException(status_code=404, detail="CATALOG_NOT_FOUND")
    return store_industry_id


@router.get("/adoption-status", response_model=CatalogAdoptionStatus)
def catalog_adoption_status(_: CurrentCatalogUser):
    return CatalogAdoptionStatus(
        enabled=settings.CATALOG_ON_DEMAND_ADOPTION_ENABLED,
        cursor_read_v2_enabled=settings.CATALOG_CURSOR_READ_V2_ENABLED,
        reference_media_v1_enabled=settings.CATALOG_REFERENCE_MEDIA_V1_ENABLED,
        offline_families_v1_enabled=settings.CATALOG_OFFLINE_FAMILIES_V1_ENABLED,
    )


@router.get("/page", response_model=CatalogProductPage)
def list_catalog_products_page(
    current_user: CurrentCatalogUser,
    db: DbSession,
    search: str | None = Query(default=None, max_length=200),
    industry_id: int | None = Query(default=None, gt=0),
    cursor: str | None = Query(default=None, max_length=1000),
    limit: int = Query(default=24, ge=1, le=100),
):
    if not settings.CATALOG_CURSOR_READ_V2_ENABLED:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="CATALOG_CURSOR_READ_V2_DISABLED")
    try:
        items, next_cursor, has_more = catalog_product_service.list_catalog_products_page(
            db, search=search, industry_id=_authorized_industry(db, current_user, industry_id), cursor=cursor, limit=limit
        )
    except ValueError as error:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(error)) from error
    return CatalogProductPage(items=items, next_cursor=next_cursor, has_more=has_more)


# =========================================================
# LIST
# =========================================================
@router.get(
    "",
    response_model=list[CatalogProductOut],
)
def list_catalog_products(
    current_user: CurrentCatalogUser,
    db: DbSession,
    search: str | None = Query(default=None, max_length=200),
    industry_id: int | None = Query(default=None, gt=0),
):
    return catalog_product_service.list_catalog_products(
        db=db,
        search=search,
        industry_id=_authorized_industry(db, current_user, industry_id),
    )


@router.get("/families", response_model=list[CatalogFamilyBrowseOut])
def list_catalog_families(
    current_user: CurrentCatalogUser,
    db: DbSession,
    industry_id: int | None = Query(default=None, gt=0),
):
    authorized = _authorized_industry(db, current_user, industry_id)
    if authorized is None:
        raise HTTPException(status_code=422, detail="INDUSTRY_REQUIRED")
    return catalog_product_service.list_catalog_families_for_browse(db, authorized)


@router.post("/families", response_model=CatalogFamilyOut, status_code=status.HTTP_201_CREATED)
def create_catalog_family(
    payload: CatalogFamilyCreate,
    actor: CurrentCatalogManager,
    db: DbSession,
):
    return catalog_product_service.create_catalog_family(db, payload, actor)


@router.get("/families/{family_id}/page", response_model=CatalogProductPage)
def list_catalog_family_products(
    family_id: int,
    current_user: CurrentCatalogUser,
    db: DbSession,
    search: str | None = Query(default=None, max_length=200),
    industry_id: int | None = Query(default=None, gt=0),
    cursor: str | None = Query(default=None, max_length=1000),
    limit: int = Query(default=100, ge=1, le=100),
):
    authorized = _authorized_industry(db, current_user, industry_id)
    if authorized is None:
        raise HTTPException(status_code=422, detail="INDUSTRY_REQUIRED")
    catalog_product_service.require_catalog_family(db, family_id, authorized)
    try:
        items, next_cursor, has_more = catalog_product_service.list_catalog_products_page(
            db,
            search=search,
            industry_id=authorized,
            family_id=family_id,
            cursor=cursor,
            limit=limit,
        )
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    return CatalogProductPage(items=items, next_cursor=next_cursor, has_more=has_more)


@router.post("/families/{family_id}/products/{product_id}", response_model=CatalogFamilyOut)
def assign_catalog_product_family(
    family_id: int,
    product_id: int,
    actor: CurrentCatalogManager,
    db: DbSession,
):
    return catalog_product_service.assign_catalog_product_family(db, family_id, product_id, actor)


# =========================================================
# ARCHIVED LIST (ADMIN)
# =========================================================
@router.get(
    "/archived",
    response_model=list[CatalogProductOut],
)
def list_archived_catalog_products(
    _: CurrentCatalogManager,
    db: DbSession,
    search: str | None = Query(default=None, max_length=200),
    industry_id: int | None = Query(default=None, gt=0),
):
    return catalog_product_service.list_archived_catalog_products(
        db=db,
        search=search,
        industry_id=industry_id,
    )


# =========================================================
# GET ONE
# =========================================================
@router.get(
    "/{catalog_id}",
    response_model=CatalogProductOut,
)
def get_catalog(
    catalog_id: int,
    current_user: CurrentCatalogUser,
    db: DbSession,
):
    product = catalog_product_service.get_catalog_product_or_404(db, catalog_id)
    authorized = _authorized_industry(db, current_user, None)
    if authorized is not None and product.industry_id != authorized:
        raise HTTPException(status_code=404, detail="CATALOG_PRODUCT_NOT_FOUND")
    return product


# =========================================================
# CREATE
# =========================================================
@router.post(
    "",
    response_model=CatalogProductOut,
    status_code=status.HTTP_201_CREATED,
)
def create_catalog(
    payload: CatalogProductCreate,
    _: CurrentCatalogManager,
    db: DbSession,
):
    return catalog_product_service.create_catalog_product(
        db,
        payload,
    )


# =========================================================
# UPDATE
# =========================================================
@router.patch(
    "/{catalog_id}",
    response_model=CatalogProductOut,
)
def update_catalog(
    catalog_id: int,
    payload: CatalogProductUpdate,
    _: CurrentCatalogManager,
    db: DbSession,
):
    return catalog_product_service.update_catalog_product(
        db,
        catalog_id,
        payload,
    )


# =========================================================
# ARCHIVE / RESTORE
# =========================================================
@router.patch(
    "/{catalog_id}/archive",
    response_model=CatalogProductOut,
)
def archive_catalog(
    catalog_id: int,
    admin: CurrentCatalogManager,
    db: DbSession,
):
    return catalog_product_service.archive_catalog_product(db, catalog_id, admin)


@router.patch(
    "/{catalog_id}/restore",
    response_model=CatalogProductOut,
)
def restore_catalog(
    catalog_id: int,
    admin: CurrentCatalogManager,
    db: DbSession,
):
    return catalog_product_service.restore_catalog_product(db, catalog_id, admin)


# =========================================================
# PERMANENT DELETE
# =========================================================
@router.delete(
    "/{catalog_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
def delete_catalog(
    catalog_id: int,
    admin: CurrentCatalogManager,
    db: DbSession,
):
    catalog_product_service.permanently_delete_catalog_product(
        db,
        catalog_id,
        admin,
    )

    return
