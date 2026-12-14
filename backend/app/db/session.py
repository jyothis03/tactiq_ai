from __future__ import annotations

from collections.abc import Generator
from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from backend.app.core.config import settings


def normalize_pg_url(url: str) -> str:
    if not url:
        return ""
    if url.startswith("postgres://"):
        return "postgresql+psycopg://" + url[len("postgres://") :]
    if url.startswith("postgresql://"):
        return "postgresql+psycopg://" + url[len("postgresql://") :]
    return url


class Base(DeclarativeBase):
    pass


def get_runtime_database_url() -> str:
    return normalize_pg_url(settings.database_url or settings.database_url_unpooled)


def get_direct_database_url() -> str:
    return normalize_pg_url(settings.database_url_unpooled or settings.database_url)


def make_engine(url: str | None = None, *, direct: bool = False):
    target = normalize_pg_url(url) if url else (get_direct_database_url() if direct else get_runtime_database_url())
    if not target:
        raise RuntimeError("DATABASE_URL is not configured in environment.")
    return create_engine(
        target,
        pool_pre_ping=True,
        pool_recycle=300,
    )


_runtime_url = get_runtime_database_url()
engine = make_engine(_runtime_url) if _runtime_url else None
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False) if engine else None


def get_db() -> Generator[Session, None, None]:
    if SessionLocal is None:
        raise RuntimeError("Database engine is not initialized; check DATABASE_URL.")
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
