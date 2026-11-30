import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from app.database import Base
from app.models import User
from app.services.bootstrap_service import ensure_system_admin


def test_custom_bootstrap_username_applies_only_on_first_creation():
    engine = create_engine("sqlite://")
    try:
        Base.metadata.create_all(engine)
        with Session(engine) as db:
            ensure_system_admin(db, username="admin_1")
            admin = db.scalars(select(User)).one()
            original_hash = admin.hashed_password
            ensure_system_admin(db)
            ensure_system_admin(db, username="admin_1")
            with pytest.raises(RuntimeError, match="another username"):
                ensure_system_admin(db, username="admin_2")
            assert db.scalars(select(User)).one() is admin
            assert admin.is_system_admin and admin.username == "admin_1"
            assert admin.hashed_password == original_hash
    finally:
        engine.dispose()
