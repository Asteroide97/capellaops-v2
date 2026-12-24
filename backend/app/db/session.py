from collections.abc import Generator

from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import get_settings


settings = get_settings()
database_url = settings.sqlalchemy_database_url

engine_kwargs: dict = {"future": True, "pool_pre_ping": True}
if database_url.startswith("sqlite"):
    engine_kwargs["connect_args"] = {"check_same_thread": False}

engine = create_engine(database_url, **engine_kwargs)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, class_=Session)


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def reserve_sqlite_writer(db: Session) -> None:
    """Lock before reading balances in short SQLite write operations.

    SQLite ignores SELECT FOR UPDATE. Its default driver can run SELECT
    outside a transaction, allowing two callers to compute stale balances.
    Never commit here. The route owns commit/rollback and nested callers
    must keep their existing transaction.
    """
    if db.get_bind().dialect.name != "sqlite":
        return
    connection = db.connection()
    if not connection.connection.driver_connection.in_transaction:
        connection.exec_driver_sql("BEGIN IMMEDIATE")
