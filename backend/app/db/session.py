from __future__ import annotations

import re
from collections.abc import Generator
from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from backend.app.core.config import settings

_URI_RE = re.compile(r"((?:postgresql(?:\+\w+)?|postgres|sqlite)://[^\s'\"`]+)")


def normalize_pg_url(url: str) -> str:
    if not url:
        return ""
    cleaned = url.strip()
    match = _URI_RE.search(cleaned)
    if match:
        cleaned = match.group(1)
    if cleaned.startswith("postgres://"):
        return "postgresql+psycopg://" + cleaned[len("postgres://") :]
    if cleaned.startswith("postgresql://"):
        return "postgresql+psycopg://" + cleaned[len("postgresql://") :]
    if cleaned.startswith("postgres+psycopg://"):
        return "postgresql+psycopg://" + cleaned[len("postgres+psycopg://") :]
    return cleaned


class Base(DeclarativeBase):
    pass


def get_runtime_database_url() -> str:
    return normalize_pg_url(settings.database_url or settings.database_url_unpooled)


def get_direct_database_url() -> str:
    return normalize_pg_url(settings.database_url_unpooled or settings.database_url)


def _describe_invalid_url(raw: str, source_name: str) -> str:
    stripped = (raw or "").strip()
    if "://" in stripped:
        scheme = stripped.split("://", 1)[0][:24]
        return f"Invalid {source_name} format: found '{scheme}://', expected 'postgresql://...'."
    return f"Invalid {source_name} format: no 'postgresql://' connection URI found (length {len(stripped)})."


def make_engine(url: str | None = None, *, direct: bool = False):
    if url is not None:
        source_name = "DATABASE_URL"
        target = normalize_pg_url(url)
    elif direct:
        source_name = "DATABASE_URL_UNPOOLED" if settings.database_url_unpooled else "DATABASE_URL"
        target = get_direct_database_url()
    else:
        source_name = "DATABASE_URL" if settings.database_url else "DATABASE_URL_UNPOOLED"
        target = get_runtime_database_url()

    if not target:
        raise RuntimeError(f"{source_name} is not configured in environment.")
    if not target.startswith(("postgresql+psycopg://", "postgresql://", "postgres://", "sqlite://")):
        raise RuntimeError(_describe_invalid_url(target, source_name))
    return create_engine(
        target,
        pool_pre_ping=True,
        pool_recycle=300,
    )


_runtime_url = get_runtime_database_url()
engine = make_engine(direct=False) if _runtime_url else None
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False) if engine else None


def get_db() -> Generator[Session, None, None]:
    if SessionLocal is None:
        raise RuntimeError("Database engine is not initialized; check DATABASE_URL.")
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
