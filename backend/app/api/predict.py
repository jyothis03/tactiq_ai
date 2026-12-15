"""FastAPI endpoints for fixtures, standings, ingestion status, and on-demand match reports."""

from __future__ import annotations

import json
from datetime import datetime, timezone

import redis
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.app.core.config import settings
from backend.app.db.models import MatchReport
from backend.app.db.session import get_db
from backend.app.services.ai_service import (
    InsufficientEvidenceError,
    PredictionEngineUnavailableError,
    generate_pre_match_report,
)
from backend.app.services.football_service import (
    compute_match_data_fingerprint,
    get_fixtures_list,
    get_ingestion_status_payload,
    get_match_detail_payload,
    get_standings_payload,
)
from backend.jobs.ingestion import maybe_refresh_live_scores

router = APIRouter(prefix="/api/v1", tags=["football-analytics"])

redis_client = redis.Redis.from_url(
    settings.redis_url,
    decode_responses=True,
    socket_connect_timeout=1,
    socket_timeout=1,
)
_MEMORY_REPORT_CACHE: dict[str, dict] = {}


def _cache_key(match_id: int, fingerprint: str) -> str:
    return f"report:match:{match_id}:{fingerprint}"


@router.get("/fixtures")
def list_fixtures(
    view: str = Query("upcoming", pattern="^(upcoming|results|all)$"),
    matchday: int | None = Query(None, ge=1, le=38),
    search: str | None = Query(None),
    db: Session = Depends(get_db),
):
    maybe_refresh_live_scores(db)
    return get_fixtures_list(db, view=view, matchday=matchday, search=search)


@router.get("/matches/{match_id}")
def get_match_detail(match_id: int, db: Session = Depends(get_db)):
    maybe_refresh_live_scores(db)
    payload = get_match_detail_payload(db, match_id)
    if payload is None:
        raise HTTPException(status_code=404, detail=f"Match {match_id} not found")
    return payload


@router.post("/matches/{match_id}/analyze")
def analyze_match(
    match_id: int,
    force: bool = Query(False),
    db: Session = Depends(get_db),
):
    detail = get_match_detail_payload(db, match_id)
    if detail is None:
        raise HTTPException(status_code=404, detail=f"Match {match_id} not found")

    if not detail.get("can_analyze"):
        raise HTTPException(
            status_code=409,
            detail="Pre-match analysis is unavailable once a match has started or finished.",
        )

    fingerprint = detail["data_fingerprint"]
    c_key = _cache_key(match_id, fingerprint)

    if not force:
        if detail["saved_report"] is not None:
            return detail["saved_report"]

        try:
            cached = redis_client.get(c_key)
            if cached:
                return json.loads(cached)
        except redis.exceptions.RedisError:
            if c_key in _MEMORY_REPORT_CACHE:
                return _MEMORY_REPORT_CACHE[c_key]

    try:
        generated = generate_pre_match_report(db, match_id)
    except InsufficientEvidenceError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except PredictionEngineUnavailableError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    existing = db.scalar(
        select(MatchReport).where(
            MatchReport.fixture_id == match_id,
            MatchReport.data_fingerprint == generated["data_fingerprint"],
        )
    )
    now_ts = datetime.now(timezone.utc)
    if existing is not None:
        existing.report_json = generated["report"]
        existing.evidence_json = generated["evidence"]
        existing.model_used = generated["model_used"]
        existing.data_as_of = generated["data_as_of"]
        existing.generated_at = now_ts
        record = existing
    else:
        record = MatchReport(
            fixture_id=match_id,
            data_fingerprint=generated["data_fingerprint"],
            status="READY",
            report_json=generated["report"],
            evidence_json=generated["evidence"],
            model_used=generated["model_used"],
            data_as_of=generated["data_as_of"],
            generated_at=now_ts,
        )
        db.add(record)

    db.commit()
    db.refresh(record)

    response_payload = {
        "id": record.id,
        "fixture_id": record.fixture_id,
        "data_fingerprint": record.data_fingerprint,
        "model_used": record.model_used,
        "data_as_of": record.data_as_of.isoformat() if record.data_as_of else None,
        "generated_at": record.generated_at.isoformat(),
        "report": record.report_json,
        "evidence": record.evidence_json,
    }

    _MEMORY_REPORT_CACHE[c_key] = response_payload
    try:
        redis_client.setex(name=c_key, time=86400, value=json.dumps(response_payload))
    except redis.exceptions.RedisError:
        pass

    return response_payload


@router.get("/standings")
def list_standings(db: Session = Depends(get_db)):
    return get_standings_payload(db)


@router.get("/ingestion/status")
def ingestion_status(db: Session = Depends(get_db)):
    return get_ingestion_status_payload(db)
