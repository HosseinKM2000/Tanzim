from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from app.database import Base
from app.models import (
    Category,
    Industry,
    Store,
    StoreMembership,
    SyncChange,
    User,
)
from app.services.catalog_provisioning_service import provision_industry_inventory
from app.services.subscription_service import seed_default_plans
from app.services.taxonomy_service import SYSTEM_DEFAULT_CATEGORY_NAME


def _setup_store():
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine, future=True)
    db = Session()
    seed_default_plans(db)

    user = User(username="owner_test", hashed_password="x", plan="free", is_active=True)
    db.add(user)
    db.flush()

    store = Store(name="تست", owner_user_id=user.id, plan="free")
    db.add(store)
    db.flush()

    db.add(
        StoreMembership(
            store_id=store.id,
            user_id=user.id,
            is_owner=True,
            status="active",
        )
    )
    user.active_store_id = store.id
    user.store_id = store.id
    user.is_store_owner = True
    db.commit()
    return db, user, store


def test_unmapped_industry_seeds_system_default_category_and_sync_change():
    db, user, store = _setup_store()
    general = Industry(name="عمومی", is_active=True, sector_code=None, reference_sector_id=None)
    db.add(general)
    db.commit()

    provision_industry_inventory(db, user, general.id)

    cats = list(db.scalars(select(Category).where(Category.store_id == store.id)))
    assert len(cats) == 1
    assert cats[0].name == SYSTEM_DEFAULT_CATEGORY_NAME

    changes = list(
        db.scalars(
            select(SyncChange).where(
                SyncChange.store_id == store.id,
                SyncChange.entity == "category",
                SyncChange.operation == "UPSERT",
            )
        )
    )
    assert len(changes) == 1
    assert changes[0].entity_id == cats[0].id
    db.close()


def test_sync_changes_skips_non_product_rows_and_advances_cursor():
    from app.routers.sync import pull_changes

    db, user, store = _setup_store()
    general = Industry(name="عمومی", is_active=True, sector_code=None, reference_sector_id=None)
    db.add(general)
    db.commit()

    provision_industry_inventory(db, user, general.id)
    user.plan = "pro"
    db.commit()

    # Should skip category SyncChange rows instead of raising Pydantic ValidationError
    response = pull_changes(current_user=user, db=db, cursor=0, client_data_schema=2)
    assert response.changes == []
    assert response.cursor >= 1

    # Pulling with a non-zero cursor strictly before the category row must still return 200
    response_inc = pull_changes(current_user=user, db=db, cursor=response.cursor - 1, client_data_schema=2)
    assert response_inc.changes == []
    assert response_inc.cursor == response.cursor
    db.close()
