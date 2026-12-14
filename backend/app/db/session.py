from __future__ import annotations

from collections.abc import Generator
from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from backend.app.core.config import settings


def normalize_pg_url(url: str) -> str:
    if not url:
        return ""
    cleaned = url.strip()
    for _ in range(3):
        if len(cleaned) >= 2 and (
            (cleaned.startswith('"') and cleaned.endswith('"'))
            or (cleaned.startswith("'") and cleaned.endswith("'"))
        ):
            cleaned = cleaned[1:-1].strip()
        if cleaned.startswith("export "):
            cleaned = cleaned[len("export ") :].strip()
        if cleaned.startswith("psql "):
            cleaned = cleaned[len("psql ") :].strip()
        for prefix in ("DATABASE_URL_UNPOOLED=", "DATABASE_URL="):
            if cleaned.startswith(prefix):
                cleaned = cleaned[len(prefix) :].strip()
    if cleaned.startswith("postgres://"):
        return "postgresql+psycopg://" + cleaned[len("postgres://") :]
    if cleaned.startswith("postgresql://"):
        return "postgresql+psycopg://" + cleaned[len("postgresql://") :]
    return cleaned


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
    if not target.startswith(("postgresql+psycopg://", "postgresql://", "postgres://", "sqlite://")):
        raise RuntimeError(
            "Invalid DATABASE_URL format. Copy only the postgresql://... connection string (not 'psql' or quotes)."
        )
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
