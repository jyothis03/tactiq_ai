"""PostgreSQL read, form computation, and cache-fingerprint helpers."""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import desc, or_, select
from sqlalchemy.orm import Session, joinedload

from backend.app.db.models import (
    CompetitionSeason,
    Fixture,
    HeadToHeadCache,
    IngestionRun,
    MatchFact,
    MatchReport,
    Standing,
    Team,
    TeamStat,
)

STALE_THRESHOLD_HOURS = 12
LIVE_GUARD_HOURS = 2
PRE_MATCH_ALLOWED_STATUSES = {"SCHEDULED", "TIMED", "POSTPONED"}


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def is_fixture_live(fx: Fixture, now_utc: datetime | None = None) -> bool:
    """Only classify IN_PLAY/PAUSED matches as LIVE within 2 hours of kickoff."""
    if fx.status not in ("IN_PLAY", "PAUSED"):
        return False
    raw_now = now_utc or _utcnow()
    now_val = raw_now if raw_now.tzinfo else raw_now.replace(tzinfo=timezone.utc)
    ko = fx.utc_kickoff if fx.utc_kickoff.tzinfo else fx.utc_kickoff.replace(tzinfo=timezone.utc)
    elapsed = now_val - ko
    return timedelta(minutes=-5) <= elapsed <= timedelta(hours=LIVE_GUARD_HOURS)


def _serialize_team(team: Team) -> dict[str, Any]:
    return {
        "id": team.id,
        "slug": team.slug,
        "name": team.name,
        "short_name": team.short_name,
        "tla": team.tla,
        "crest_url": team.crest_url,
    }


def _serialize_standing(s: Standing) -> dict[str, Any]:
    return {
        "team_id": s.team_id,
        "team": _serialize_team(s.team),
        "rank": s.rank,
        "played": s.played,
        "won": s.won,
        "drawn": s.drawn,
        "lost": s.lost,
        "gf": s.gf,
        "ga": s.ga,
        "gd": s.gd,
        "points": s.points,
        "form": s.form,
        "source_run_id": s.source_run_id,
        "published_at": s.published_at.isoformat() if s.published_at else None,
    }


def get_active_competition_season(
    db: Session, code: str = "PL", season_year: int = 2026
) -> CompetitionSeason | None:
    return db.scalar(
        select(CompetitionSeason).where(
            CompetitionSeason.code == code,
            CompetitionSeason.season_year == season_year,
        )
    )


def get_season_freshness(
    db: Session, code: str = "PL", season_year: int = 2026
) -> dict[str, Any]:
    comp = get_active_competition_season(db, code=code, season_year=season_year)
    if comp is None:
        return {
            "has_data": False,
            "is_stale": True,
            "last_successful_refresh": None,
            "last_stats_refresh": None,
            "last_analysis_run": None,
            "standings_published_at": None,
            "fixtures_count": 0,
            "standings_count": 0,
            "attribution": "Football data provided by the Football-Data.org API",
        }

    fixtures_count = len(
        db.scalars(select(Fixture.id).where(Fixture.competition_season_id == comp.id)).all()
    )
    standings_rows = db.scalars(
        select(Standing).where(Standing.competition_season_id == comp.id)
    ).all()

    last_primary = db.scalar(
        select(IngestionRun)
        .where(
            IngestionRun.competition_season_id == comp.id,
            IngestionRun.job_name.in_(["sync-primary", "recover-backup"]),
            IngestionRun.status.in_(["SUCCESS", "PARTIAL"]),
        )
        .order_by(desc(IngestionRun.finished_at))
        .limit(1)
    )

    last_stats = db.scalar(
        select(IngestionRun)
        .where(
            IngestionRun.competition_season_id == comp.id,
            IngestionRun.job_name == "sync-stats",
            IngestionRun.status == "SUCCESS",
        )
        .order_by(desc(IngestionRun.finished_at))
        .limit(1)
    )

    last_analysis = db.scalar(
        select(IngestionRun)
        .where(
            IngestionRun.competition_season_id == comp.id,
            IngestionRun.job_name == "analyze-upcoming",
            IngestionRun.status.in_(["SUCCESS", "PARTIAL"]),
        )
        .order_by(desc(IngestionRun.finished_at))
        .limit(1)
    )

    last_live = db.scalar(
        select(IngestionRun)
        .where(
            IngestionRun.competition_season_id == comp.id,
            IngestionRun.job_name == "sync-live",
            IngestionRun.status == "SUCCESS",
        )
        .order_by(desc(IngestionRun.finished_at))
        .limit(1)
    )

    last_refresh_dt = last_primary.finished_at if last_primary else None
    is_stale = True
    if last_refresh_dt is not None:
        ref = (
            last_refresh_dt
            if last_refresh_dt.tzinfo
            else last_refresh_dt.replace(tzinfo=timezone.utc)
        )
        is_stale = (_utcnow() - ref) > timedelta(hours=STALE_THRESHOLD_HOURS)

    standings_pub = max((s.published_at for s in standings_rows), default=None)

    return {
        "has_data": fixtures_count > 0 and len(standings_rows) > 0,
        "is_stale": is_stale,
        "last_successful_refresh": last_refresh_dt.isoformat() if last_refresh_dt else None,
        "last_refresh_provider": last_primary.provider if last_primary else None,
        "last_refresh_status": last_primary.status if last_primary else None,
        "last_stats_refresh": (
            last_stats.finished_at.isoformat() if last_stats and last_stats.finished_at else None
        ),
        "last_analysis_run": (
            last_analysis.finished_at.isoformat()
            if last_analysis and last_analysis.finished_at
            else None
        ),
        "last_live_refresh": (
            last_live.finished_at.isoformat() if last_live and last_live.finished_at else None
        ),
        "standings_published_at": standings_pub.isoformat() if standings_pub else None,
        "fixtures_count": fixtures_count,
        "standings_count": len(standings_rows),
        "attribution": "Football data provided by the Football-Data.org API",
    }


def compute_team_form_and_splits(
    db: Session,
    team_id: int,
    competition_season_id: int,
    before_utc: datetime,
    limit: int = 5,
) -> dict[str, Any]:
    completed = db.scalars(
        select(Fixture)
        .options(joinedload(Fixture.home_team), joinedload(Fixture.away_team))
        .where(
            Fixture.competition_season_id == competition_season_id,
            Fixture.status == "FINISHED",
            Fixture.home_score.is_not(None),
            Fixture.away_score.is_not(None),
            Fixture.utc_kickoff < before_utc,
            or_(Fixture.home_team_id == team_id, Fixture.away_team_id == team_id),
        )
        .order_by(desc(Fixture.utc_kickoff))
    ).all()

    home_split = {"played": 0, "won": 0, "drawn": 0, "lost": 0, "gf": 0, "ga": 0}
    away_split = {"played": 0, "won": 0, "drawn": 0, "lost": 0, "gf": 0, "ga": 0}
    recent_matches: list[dict[str, Any]] = []
    form_letters: list[str] = []

    for idx, fx in enumerate(completed):
        is_home = fx.home_team_id == team_id
        gf = int(fx.home_score if is_home else fx.away_score)
        ga = int(fx.away_score if is_home else fx.home_score)
        bucket = home_split if is_home else away_split
        bucket["played"] += 1
        bucket["gf"] += gf
        bucket["ga"] += ga

        if gf > ga:
            res = "W"
            bucket["won"] += 1
        elif gf == ga:
            res = "D"
            bucket["drawn"] += 1
        else:
            res = "L"
            bucket["lost"] += 1

        if idx < limit:
            opponent = fx.away_team if is_home else fx.home_team
            form_letters.append(res)
            recent_matches.append(
                {
                    "fixture_id": fx.id,
                    "utc_kickoff": fx.utc_kickoff.isoformat(),
                    "matchday": fx.matchday,
                    "venue": "HOME" if is_home else "AWAY",
                    "opponent": _serialize_team(opponent),
                    "goals_for": gf,
                    "goals_against": ga,
                    "result": res,
                }
            )

    return {
        "team_id": team_id,
        "form": form_letters,
        "recent_matches": recent_matches,
        "home_split": home_split,
        "away_split": away_split,
        "completed_total": len(completed),
    }


def compute_head_to_head(
    db: Session,
    home_team_id: int,
    away_team_id: int,
    before_utc: datetime,
    limit: int = 6,
) -> list[dict[str, Any]]:
    before_aware = before_utc if before_utc.tzinfo else before_utc.replace(tzinfo=timezone.utc)
    meetings = db.scalars(
        select(Fixture)
        .options(joinedload(Fixture.home_team), joinedload(Fixture.away_team))
        .where(
            Fixture.status == "FINISHED",
            Fixture.home_score.is_not(None),
            Fixture.away_score.is_not(None),
            Fixture.utc_kickoff < before_utc,
            or_(
                (Fixture.home_team_id == home_team_id) & (Fixture.away_team_id == away_team_id),
                (Fixture.home_team_id == away_team_id) & (Fixture.away_team_id == home_team_id),
            ),
        )
        .order_by(desc(Fixture.utc_kickoff))
        .limit(limit)
    ).all()

    combined: list[dict[str, Any]] = []
    seen_keys: set[tuple[str, str, str]] = set()

    for m in meetings:
        ko = m.utc_kickoff if m.utc_kickoff.tzinfo else m.utc_kickoff.replace(tzinfo=timezone.utc)
        h_name = m.home_team.short_name
        a_name = m.away_team.short_name
        dedupe_key = (ko.date().isoformat(), h_name.lower(), a_name.lower())
        seen_keys.add(dedupe_key)
        combined.append(
            {
                "fixture_id": m.id,
                "utc_kickoff": ko.isoformat(),
                "matchday": m.matchday,
                "competition": "Premier League",
                "home_team": h_name,
                "away_team": a_name,
                "home_score": m.home_score,
                "away_score": m.away_score,
                "_sort_dt": ko,
            }
        )

    pair_key = f"{min(home_team_id, away_team_id)}:{max(home_team_id, away_team_id)}"
    cached = db.scalar(select(HeadToHeadCache).where(HeadToHeadCache.pair_key == pair_key))
    if cached and cached.matches_json:
        for item in cached.matches_json:
            raw_dt = str(item.get("utc_kickoff") or "")
            try:
                dt = datetime.fromisoformat(raw_dt.replace("Z", "+00:00"))
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
            except ValueError:
                continue
            if dt >= before_aware:
                continue
            h_name = str(item.get("home_team") or "")
            a_name = str(item.get("away_team") or "")
            dedupe_key = (dt.date().isoformat(), h_name.lower(), a_name.lower())
            if dedupe_key in seen_keys:
                continue
            seen_keys.add(dedupe_key)
            combined.append({**item, "_sort_dt": dt})

    combined.sort(key=lambda x: x["_sort_dt"], reverse=True)
    return [{k: v for k, v in row.items() if k != "_sort_dt"} for row in combined[:limit]]


def compute_match_data_fingerprint(db: Session, fixture: Fixture) -> str:
    latest_home_fin = db.scalar(
        select(Fixture.id, Fixture.home_score, Fixture.away_score)
        .where(
            Fixture.competition_season_id == fixture.competition_season_id,
            Fixture.status == "FINISHED",
            or_(
                Fixture.home_team_id == fixture.home_team_id,
                Fixture.away_team_id == fixture.home_team_id,
            ),
        )
        .order_by(desc(Fixture.utc_kickoff))
        .limit(1)
    )
    latest_away_fin = db.scalar(
        select(Fixture.id, Fixture.home_score, Fixture.away_score)
        .where(
            Fixture.competition_season_id == fixture.competition_season_id,
            Fixture.status == "FINISHED",
            or_(
                Fixture.home_team_id == fixture.away_team_id,
                Fixture.away_team_id == fixture.away_team_id,
            ),
        )
        .order_by(desc(Fixture.utc_kickoff))
        .limit(1)
    )

    standings_run_id = db.scalar(
        select(Standing.source_run_id)
        .where(Standing.competition_season_id == fixture.competition_season_id)
        .limit(1)
    )
    stats_runs = db.scalars(
        select(TeamStat.source_run_id)
        .where(
            TeamStat.competition_season_id == fixture.competition_season_id,
            TeamStat.team_id.in_([fixture.home_team_id, fixture.away_team_id]),
        )
        .order_by(TeamStat.team_id)
    ).all()

    payload = {
        "fixture_id": fixture.id,
        "utc_kickoff": fixture.utc_kickoff.isoformat(),
        "status": fixture.status,
        "home_score": fixture.home_score,
        "away_score": fixture.away_score,
        "latest_home_fin": latest_home_fin,
        "latest_away_fin": latest_away_fin,
        "standings_run_id": standings_run_id,
        "stats_runs": list(stats_runs),
    }
    raw = json.dumps(payload, sort_keys=True, default=str)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def get_fixtures_list(
    db: Session,
    *,
    view: str = "upcoming",
    matchday: int | None = None,
    search: str | None = None,
    code: str = "PL",
    season_year: int = 2026,
) -> dict[str, Any]:
    freshness = get_season_freshness(db, code=code, season_year=season_year)
    comp = get_active_competition_season(db, code=code, season_year=season_year)
    if comp is None:
        return {
            "competition": {"code": code, "season_year": season_year, "name": "Premier League"},
            "freshness": freshness,
            "fixtures": [],
            "matchdays": [],
        }

    stmt = (
        select(Fixture)
        .options(joinedload(Fixture.home_team), joinedload(Fixture.away_team))
        .where(Fixture.competition_season_id == comp.id)
    )

    if view == "upcoming":
        stmt = stmt.where(Fixture.status != "FINISHED").order_by(Fixture.utc_kickoff.asc())
    elif view == "results":
        stmt = stmt.where(Fixture.status == "FINISHED").order_by(Fixture.utc_kickoff.desc())
    else:
        stmt = stmt.order_by(Fixture.utc_kickoff.asc())

    if matchday is not None:
        stmt = stmt.where(Fixture.matchday == matchday)

    rows = db.scalars(stmt).all()

    # Check which fixtures have saved reports
    saved_fixture_ids = set(
        db.scalars(select(MatchReport.fixture_id).where(MatchReport.status == "READY")).all()
    )

    # Standings rank lookup for card badges
    standings_rows = db.scalars(
        select(Standing).where(Standing.competition_season_id == comp.id)
    ).all()
    rank_by_team = {s.team_id: s.rank for s in standings_rows}

    q = (search or "").strip().lower()
    fixtures_out: list[dict[str, Any]] = []
    for fx in rows:
        if q:
            hay = f"{fx.home_team.name} {fx.home_team.short_name} {fx.away_team.name} {fx.away_team.short_name} {fx.venue or ''}".lower()
            if q not in hay:
                continue
        fixtures_out.append(
            {
                "id": fx.id,
                "matchday": fx.matchday,
                "stage": fx.stage,
                "utc_kickoff": fx.utc_kickoff.isoformat(),
                "status": fx.status,
                "is_live": is_fixture_live(fx),
                "home_score": fx.home_score,
                "away_score": fx.away_score,
                "venue": fx.venue,
                "home_team": {
                    **_serialize_team(fx.home_team),
                    "rank": rank_by_team.get(fx.home_team_id),
                },
                "away_team": {
                    **_serialize_team(fx.away_team),
                    "rank": rank_by_team.get(fx.away_team_id),
                },
                "has_saved_report": fx.id in saved_fixture_ids,
            }
        )

    all_matchdays = sorted(
        {
            md
            for md in db.scalars(
                select(Fixture.matchday).where(
                    Fixture.competition_season_id == comp.id,
                    Fixture.matchday.is_not(None),
                )
            ).all()
        }
    )

    return {
        "competition": {
            "id": comp.id,
            "code": comp.code,
            "season_year": comp.season_year,
            "name": comp.name,
        },
        "freshness": freshness,
        "matchdays": all_matchdays,
        "fixtures": fixtures_out,
    }


def get_match_detail_payload(db: Session, match_id: int) -> dict[str, Any] | None:
    fx = db.scalar(
        select(Fixture)
        .options(joinedload(Fixture.home_team), joinedload(Fixture.away_team))
        .where(Fixture.id == match_id)
    )
    if fx is None:
        return None

    comp = db.get(CompetitionSeason, fx.competition_season_id)
    freshness = get_season_freshness(
        db, code=comp.code if comp else "PL", season_year=comp.season_year if comp else 2026
    )

    home_standing = db.scalar(
        select(Standing)
        .options(joinedload(Standing.team))
        .where(
            Standing.competition_season_id == fx.competition_season_id,
            Standing.team_id == fx.home_team_id,
        )
    )
    away_standing = db.scalar(
        select(Standing)
        .options(joinedload(Standing.team))
        .where(
            Standing.competition_season_id == fx.competition_season_id,
            Standing.team_id == fx.away_team_id,
        )
    )

    home_form = compute_team_form_and_splits(
        db, fx.home_team_id, fx.competition_season_id, fx.utc_kickoff, limit=5
    )
    away_form = compute_team_form_and_splits(
        db, fx.away_team_id, fx.competition_season_id, fx.utc_kickoff, limit=5
    )
    h2h = compute_head_to_head(db, fx.home_team_id, fx.away_team_id, fx.utc_kickoff, limit=5)

    home_stat = db.scalar(
        select(TeamStat).where(
            TeamStat.competition_season_id == fx.competition_season_id,
            TeamStat.team_id == fx.home_team_id,
        )
    )
    away_stat = db.scalar(
        select(TeamStat).where(
            TeamStat.competition_season_id == fx.competition_season_id,
            TeamStat.team_id == fx.away_team_id,
        )
    )

    can_analyze = fx.status in PRE_MATCH_ALLOWED_STATUSES
    fingerprint = compute_match_data_fingerprint(db, fx)
    current_report = db.scalar(
        select(MatchReport).where(
            MatchReport.fixture_id == fx.id,
            MatchReport.report_type == "PRE_MATCH",
            MatchReport.data_fingerprint == fingerprint,
        )
    )
    any_prior_report = None
    if current_report is None:
        any_prior_report = db.scalar(
            select(MatchReport)
            .where(
                MatchReport.fixture_id == fx.id,
                MatchReport.report_type == "PRE_MATCH",
            )
            .order_by(desc(MatchReport.generated_at))
            .limit(1)
        )

    # For already started/finished matches, surface any pre-kickoff saved outlook read-only
    display_report = current_report or (any_prior_report if not can_analyze else None)
    stale_report_exists = bool(can_analyze and current_report is None and any_prior_report is not None)

    match_fact = db.scalar(select(MatchFact).where(MatchFact.fixture_id == fx.id))
    post_match_report = db.scalar(
        select(MatchReport)
        .where(
            MatchReport.fixture_id == fx.id,
            MatchReport.report_type == "POST_MATCH",
        )
        .order_by(desc(MatchReport.generated_at))
        .limit(1)
    )
    can_post_match_analyze = bool(
        fx.status in ("FINISHED", "AWARDED") and match_fact is not None and bool(match_fact.facts_json)
    )

    def _serialize_report_row(r: MatchReport | None) -> dict[str, Any] | None:
        if r is None:
            return None
        return {
            "id": r.id,
            "fixture_id": r.fixture_id,
            "report_type": r.report_type,
            "data_fingerprint": r.data_fingerprint,
            "model_used": r.model_used,
            "data_as_of": r.data_as_of.isoformat() if r.data_as_of else None,
            "generated_at": r.generated_at.isoformat(),
            "report": r.report_json,
            "evidence": r.evidence_json,
        }

    facts_payload = None
    if match_fact is not None and match_fact.facts_json:
        facts_payload = {
            "provider": match_fact.provider,
            "fetched_at": match_fact.fetched_at.isoformat() if match_fact.fetched_at else None,
            **match_fact.facts_json,
        }

    return {
        "fixture": {
            "id": fx.id,
            "competition_season_id": fx.competition_season_id,
            "competition_name": comp.name if comp else "Premier League",
            "season_year": comp.season_year if comp else 2026,
            "matchday": fx.matchday,
            "stage": fx.stage,
            "utc_kickoff": fx.utc_kickoff.isoformat(),
            "status": fx.status,
            "is_live": is_fixture_live(fx),
            "home_score": fx.home_score,
            "away_score": fx.away_score,
            "venue": fx.venue or (facts_payload.get("venue") if facts_payload else None),
            "home_team": _serialize_team(fx.home_team),
            "away_team": _serialize_team(fx.away_team),
        },
        "standings": {
            "home": _serialize_standing(home_standing) if home_standing else None,
            "away": _serialize_standing(away_standing) if away_standing else None,
        },
        "form_and_splits": {
            "home": home_form,
            "away": away_form,
        },
        "head_to_head": h2h,
        "team_stats": {
            "provider": "strikerapi",
            "available": bool(home_stat or away_stat),
            "home": (
                {
                    **home_stat.metrics_json,
                    "fetched_at": home_stat.fetched_at.isoformat(),
                }
                if home_stat
                else None
            ),
            "away": (
                {
                    **away_stat.metrics_json,
                    "fetched_at": away_stat.fetched_at.isoformat(),
                }
                if away_stat
                else None
            ),
        },
        "match_facts": facts_payload,
        "freshness": freshness,
        "data_fingerprint": fingerprint,
        "can_analyze": can_analyze,
        "can_post_match_analyze": can_post_match_analyze,
        "stale_report_exists": stale_report_exists,
        "saved_report": _serialize_report_row(display_report),
        "post_match_report": _serialize_report_row(post_match_report),
    }


def get_standings_payload(db: Session, code: str = "PL", season_year: int = 2026) -> dict[str, Any]:
    freshness = get_season_freshness(db, code=code, season_year=season_year)
    comp = get_active_competition_season(db, code=code, season_year=season_year)
    if comp is None:
        return {"freshness": freshness, "standings": []}

    rows = db.scalars(
        select(Standing)
        .options(joinedload(Standing.team))
        .where(Standing.competition_season_id == comp.id)
        .order_by(Standing.rank.asc())
    ).all()
    return {
        "competition": {"code": comp.code, "season_year": comp.season_year, "name": comp.name},
        "freshness": freshness,
        "standings": [_serialize_standing(r) for r in rows],
    }


def get_ingestion_status_payload(
    db: Session, code: str = "PL", season_year: int = 2026, limit: int = 25
) -> dict[str, Any]:
    freshness = get_season_freshness(db, code=code, season_year=season_year)
    runs = db.scalars(
        select(IngestionRun).order_by(desc(IngestionRun.started_at)).limit(limit)
    ).all()
    return {
        "freshness": freshness,
        "runs": [
            {
                "id": r.id,
                "provider": r.provider,
                "job_name": r.job_name,
                "status": r.status,
                "rows_upserted": r.rows_upserted,
                "is_complete_table": r.is_complete_table,
                "started_at": r.started_at.isoformat() if r.started_at else None,
                "finished_at": r.finished_at.isoformat() if r.finished_at else None,
                "error_summary": r.error_summary,
            }
            for r in runs
        ],
    }
