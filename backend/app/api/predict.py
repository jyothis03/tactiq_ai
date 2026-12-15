"""FastAPI endpoints for fixtures, standings, ingestion status, and on-demand match reports."""

from __future__ import annotations

import json
from datetime import datetime, timezone

import redis
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.app.core.config import settings
from backend.app.db.models import Fixture, MatchReport
from backend.app.db.session import get_db
from backend.app.services.ai_service import (
    InsufficientEvidenceError,
    PredictionEngineUnavailableError,
    generate_post_match_report,
    generate_pre_match_report,
)
from backend.app.services.football_service import (
    get_fixtures_list,
    get_ingestion_status_payload,
    get_match_detail_payload,
    get_standings_payload,
)
from backend.jobs.ingestion import ensure_head_to_head_cache, ensure_post_match_facts, maybe_refresh_live_scores

router = APIRouter(prefix="/api/v1", tags=["football-analytics"])

redis_client = redis.Redis.from_url(
    settings.redis_url,
    decode_responses=True,
    socket_connect_timeout=1,
    socket_timeout=1,
)
_MEMORY_REPORT_CACHE: dict[str, dict] = {}


def _cache_key(match_id: int, fingerprint: str, report_type: str = "PRE_MATCH") -> str:
    return f"report:{report_type}:{match_id}:{fingerprint}"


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
    fx = db.get(Fixture, match_id)
    if fx is not None:
        ensure_head_to_head_cache(db, fx)
        if fx.status in ("FINISHED", "AWARDED"):
            ensure_post_match_facts(db, fx)
    payload = get_match_detail_payload(db, match_id)
    if payload is None:
        raise HTTPException(status_code=404, detail=f"Match {match_id} not found")
    return payload


def _generate_or_fetch_report(
    *,
    db: Session,
    match_id: int,
    report_type: str,
    fingerprint: str,
    existing_payload: dict | None,
    generator_fn,
    force: bool,
) -> dict:
    c_key = _cache_key(match_id, fingerprint, report_type)

    if not force:
        if existing_payload is not None:
            return existing_payload

        try:
            cached = redis_client.get(c_key)
            if cached:
                return json.loads(cached)
        except redis.exceptions.RedisError:
            if c_key in _MEMORY_REPORT_CACHE:
                return _MEMORY_REPORT_CACHE[c_key]

    try:
        generated = generator_fn(db, match_id)
    except InsufficientEvidenceError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except PredictionEngineUnavailableError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    existing = db.scalar(
        select(MatchReport).where(
            MatchReport.fixture_id == match_id,
            MatchReport.report_type == report_type,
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
            report_type=report_type,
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
        "report_type": record.report_type,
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

    fx = db.get(Fixture, match_id)
    if fx is not None:
        ensure_head_to_head_cache(db, fx)

    return _generate_or_fetch_report(
        db=db,
        match_id=match_id,
        report_type="PRE_MATCH",
        fingerprint=detail["data_fingerprint"],
        existing_payload=detail["saved_report"],
        generator_fn=generate_pre_match_report,
        force=force,
    )


@router.post("/matches/{match_id}/post-match-analyze")
def analyze_post_match(
    match_id: int,
    force: bool = Query(False),
    db: Session = Depends(get_db),
):
    fx = db.get(Fixture, match_id)
    if fx is None:
        raise HTTPException(status_code=404, detail=f"Match {match_id} not found")
    if fx.status not in ("FINISHED", "AWARDED"):
        raise HTTPException(
            status_code=409,
            detail="Post-match review is only available after the match has finished.",
        )

    ensure_post_match_facts(db, fx)
    detail = get_match_detail_payload(db, match_id)
    if detail is None:
        raise HTTPException(status_code=404, detail=f"Match {match_id} not found")
    if not detail.get("can_post_match_analyze"):
        raise HTTPException(
            status_code=422,
            detail="Post-match box-score and events data are currently unavailable for this match.",
        )

    return _generate_or_fetch_report(
        db=db,
        match_id=match_id,
        report_type="POST_MATCH",
        fingerprint=detail["data_fingerprint"],
        existing_payload=detail.get("post_match_report"),
        generator_fn=generate_post_match_report,
        force=force,
    )


@router.get("/standings")
def list_standings(db: Session = Depends(get_db)):
    return get_standings_payload(db)


@router.get("/ingestion/status")
def ingestion_status(db: Session = Depends(get_db)):
    return get_ingestion_status_payload(db)
