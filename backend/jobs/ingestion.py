"""Transactional ingestion, enrichment, and backup recovery services."""

from __future__ import annotations

import json
import logging
import re
import threading
from datetime import datetime, timedelta, timezone
import time
from pathlib import Path
from typing import Any

import httpx
from sqlalchemy import delete, select, text
from sqlalchemy.orm import Session, joinedload

from backend.app.core.config import settings
from backend.app.db.models import (
    CompetitionSeason,
    Fixture,
    FixtureProviderId,
    HeadToHeadCache,
    IngestionRun,
    MatchFact,
    MatchReport,
    Standing,
    Team,
    TeamProviderId,
    TeamStat,
)
from backend.app.services.ai_service import (
    InsufficientEvidenceError,
    generate_pre_match_report,
)
from backend.app.services.football_service import compute_match_data_fingerprint

logger = logging.getLogger(__name__)

FOOTBALL_DATA_BASE = "https://api.football-data.org/v4"
STRIKER_STATS_URL = "https://mcp.strikerapi.com/v1/get_team_stats"
ESPN_SCOREBOARD_URL = "https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/scoreboard"
ESPN_SUMMARY_URL = "https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/summary"

_LIVE_SYNC_LOCK = threading.Lock()
_LAST_LIVE_SYNC_AT: dict[str, datetime] = {}

_ESPN_NAME_ALIASES = {
    "spurs": "tottenham hotspur",
    "tottenham": "tottenham hotspur",
    "man utd": "manchester united",
    "man united": "manchester united",
    "man city": "manchester city",
    "nottm forest": "nottingham forest",
    "nottingham": "nottingham forest",
    "c palace": "crystal palace",
    "brighton": "brighton hove albion",
    "brighton hove": "brighton hove albion",
    "newcastle": "newcastle united",
    "leeds": "leeds united",
    "hull": "hull city",
    "coventry": "coventry city",
    "ipswich": "ipswich town",
    "wolves": "wolverhampton wanderers",
}

VALID_STATUSES = {
    "SCHEDULED",
    "TIMED",
    "IN_PLAY",
    "PAUSED",
    "FINISHED",
    "POSTPONED",
    "SUSPENDED",
    "CANCELLED",
    "AWARDED",
}


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _slugify(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    return slug or "club"


def _normalize_name(name: str) -> str:
    cleaned = re.sub(r"\b(fc|afc|cf)\b", "", name.lower())
    return re.sub(r"[^a-z0-9]+", " ", cleaned).strip()


def _parse_utc_iso(raw: str) -> datetime:
    dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _acquire_scope_lock(session: Session, scope_key: str) -> None:
    if session.bind and session.bind.dialect.name == "postgresql":
        session.execute(
            text("SELECT pg_advisory_xact_lock(hashtext(:scope_key))"),
            {"scope_key": scope_key},
        )


def _get_or_create_competition_season(
    session: Session, code: str = "PL", season_year: int = 2026, name: str = "Premier League"
) -> CompetitionSeason:
    comp = session.scalar(
        select(CompetitionSeason).where(
            CompetitionSeason.code == code,
            CompetitionSeason.season_year == season_year,
        )
    )
    if comp is None:
        comp = CompetitionSeason(code=code, season_year=season_year, name=name)
        session.add(comp)
        session.flush()
    return comp


def record_failed_run(
    session_factory,
    *,
    provider: str,
    job_name: str,
    error_summary: str,
    started_at: datetime,
    code: str = "PL",
    season_year: int = 2026,
) -> int:
    with session_factory() as session:
        with session.begin():
            comp = _get_or_create_competition_season(session, code=code, season_year=season_year)
            run = IngestionRun(
                provider=provider,
                job_name=job_name,
                competition_season_id=comp.id,
                started_at=started_at,
                finished_at=_utcnow(),
                status="FAILED",
                rows_upserted=0,
                is_complete_table=False,
                error_summary=error_summary[:1000],
            )
            session.add(run)
            session.flush()
            return run.id


def validate_primary_payload(
    matches: list[dict[str, Any]],
    standings_table: list[dict[str, Any]],
) -> None:
    if not matches:
        raise ValueError("Primary matches payload is empty.")

    for m in matches:
        if m.get("id") is None:
            raise ValueError("Match missing external id.")
        status = str(m.get("status") or "").upper()
        if status not in VALID_STATUSES:
            raise ValueError(f"Unsupported match status '{status}' for match {m.get('id')}.")
        utc_raw = m.get("utcDate")
        if not utc_raw:
            raise ValueError(f"Match {m.get('id')} missing utcDate.")
        _parse_utc_iso(str(utc_raw))

        home_id = (m.get("homeTeam") or {}).get("id")
        away_id = (m.get("awayTeam") or {}).get("id")
        if home_id is None or away_id is None:
            raise ValueError(f"Match {m.get('id')} missing homeTeam or awayTeam id.")

        if status == "FINISHED":
            ft = (m.get("score") or {}).get("fullTime") or {}
            if ft.get("home") is None or ft.get("away") is None:
                raise ValueError(f"Finished match {m.get('id')} missing full-time score.")

    if len(standings_table) != 20:
        raise ValueError(f"Expected 20 standings rows for PL, got {len(standings_table)}.")

    positions = [row.get("position") for row in standings_table]
    if sorted(positions) != list(range(1, 21)):
        raise ValueError("Standings positions are incomplete or duplicated.")

    for row in standings_table:
        team = row.get("team") or {}
        if team.get("id") is None or not team.get("name"):
            raise ValueError("Standing row missing team id or name.")


def _upsert_team_from_provider(
    session: Session,
    *,
    provider: str,
    external_id: str,
    name: str,
    short_name: str,
    tla: str,
    crest_url: str | None,
) -> Team:
    mapping = session.scalar(
        select(TeamProviderId).where(
            TeamProviderId.provider == provider,
            TeamProviderId.external_id == external_id,
        )
    )
    if mapping is not None:
        team = session.get(Team, mapping.team_id)
        if team is not None:
            team.name = name
            team.short_name = short_name or name
            team.tla = tla or name[:3].upper()
            if crest_url:
                team.crest_url = crest_url
            return team

    base_slug = _slugify(short_name or name)
    slug = base_slug
    suffix = 2
    while session.scalar(select(Team).where(Team.slug == slug)) is not None:
        slug = f"{base_slug}-{suffix}"
        suffix += 1

    team = Team(
        slug=slug,
        name=name,
        short_name=short_name or name,
        tla=(tla or name[:3]).upper(),
        crest_url=crest_url,
    )
    session.add(team)
    session.flush()

    session.add(
        TeamProviderId(
            team_id=team.id,
            provider=provider,
            external_id=external_id,
        )
    )
    session.flush()
    return team


def publish_football_data(
    session: Session,
    matches: list[dict[str, Any]],
    standings_table: list[dict[str, Any]],
    *,
    code: str = "PL",
    season_year: int = 2026,
    started_at: datetime | None = None,
) -> dict[str, Any]:
    """Validate and atomically publish fixtures + complete standings for a season."""
    validate_primary_payload(matches, standings_table)
    start_ts = started_at or _utcnow()

    with session.begin():
        _acquire_scope_lock(session, f"{code}:{season_year}")
        comp = _get_or_create_competition_season(session, code=code, season_year=season_year)

        run = IngestionRun(
            provider="football_data",
            job_name="sync-primary",
            competition_season_id=comp.id,
            started_at=start_ts,
            status="RUNNING",
            rows_upserted=0,
            is_complete_table=False,
        )
        session.add(run)
        session.flush()

        # Preload existing provider mappings in bulk so re-runs avoid 400+ round-trips over remote Postgres
        existing_team_maps = {
            m.external_id: m.team_id
            for m in session.scalars(
                select(TeamProviderId).where(TeamProviderId.provider == "football_data")
            ).all()
        }
        existing_teams_by_id = {
            t.id: t
            for t in session.scalars(
                select(Team).where(Team.id.in_(list(existing_team_maps.values())))
            ).all()
        } if existing_team_maps else {}

        teams_by_ext: dict[str, Team] = {}

        def _ensure_team(t_obj: dict[str, Any]) -> Team:
            ext_id = str(t_obj["id"])
            if ext_id in teams_by_ext:
                return teams_by_ext[ext_id]
            mapped_tid = existing_team_maps.get(ext_id)
            if mapped_tid and mapped_tid in existing_teams_by_id:
                tm = existing_teams_by_id[mapped_tid]
                tm.name = str(t_obj["name"])
                tm.short_name = str(t_obj.get("shortName") or t_obj["name"])
                tm.tla = str(t_obj.get("tla") or t_obj["name"][:3]).upper()
                if t_obj.get("crest"):
                    tm.crest_url = t_obj.get("crest")
                teams_by_ext[ext_id] = tm
                return tm
            tm = _upsert_team_from_provider(
                session,
                provider="football_data",
                external_id=ext_id,
                name=str(t_obj["name"]),
                short_name=str(t_obj.get("shortName") or t_obj["name"]),
                tla=str(t_obj.get("tla") or t_obj["name"][:3]),
                crest_url=t_obj.get("crest"),
            )
            teams_by_ext[ext_id] = tm
            return tm

        for row in standings_table:
            _ensure_team(row["team"])

        for m in matches:
            _ensure_team(m["homeTeam"])
            _ensure_team(m["awayTeam"])

        existing_fixture_maps = {
            m.external_id: m.fixture_id
            for m in session.scalars(
                select(FixtureProviderId).where(FixtureProviderId.provider == "football_data")
            ).all()
        }
        existing_fixtures_by_id = {
            fx.id: fx
            for fx in session.scalars(
                select(Fixture).where(Fixture.id.in_(list(existing_fixture_maps.values())))
            ).all()
        } if existing_fixture_maps else {}

        fixtures_upserted = 0
        for m in matches:
            ext_match_id = str(m["id"])
            status = str(m["status"]).upper()
            kickoff = _parse_utc_iso(str(m["utcDate"]))
            home_team = teams_by_ext[str(m["homeTeam"]["id"])]
            away_team = teams_by_ext[str(m["awayTeam"]["id"])]

            ft = (m.get("score") or {}).get("fullTime") or {}
            if status in ("FINISHED", "IN_PLAY", "PAUSED") and ft.get("home") is not None and ft.get("away") is not None:
                home_score = int(ft["home"])
                away_score = int(ft["away"])
            else:
                home_score = None
                away_score = None

            mapped_fid = existing_fixture_maps.get(ext_match_id)
            if mapped_fid and mapped_fid in existing_fixtures_by_id:
                fixture = existing_fixtures_by_id[mapped_fid]
                fixture.home_team_id = home_team.id
                fixture.away_team_id = away_team.id
                fixture.matchday = m.get("matchday")
                fixture.stage = m.get("stage")
                fixture.utc_kickoff = kickoff

                # Do not erase newer live/finished scores (e.g., from ESPN) when Football-Data lags
                preserve_finished = (
                    fixture.status == "FINISHED"
                    and fixture.home_score is not None
                    and fixture.away_score is not None
                    and status != "FINISHED"
                )
                preserve_live = (
                    fixture.status in ("IN_PLAY", "PAUSED")
                    and fixture.home_score is not None
                    and fixture.away_score is not None
                    and status in ("SCHEDULED", "TIMED")
                )
                if not preserve_finished and not preserve_live:
                    fixture.status = status
                    fixture.home_score = home_score
                    fixture.away_score = away_score

                fixture.venue = m.get("venue")
                fixture.source_run_id = run.id
            else:
                fixture = Fixture(
                    competition_season_id=comp.id,
                    home_team_id=home_team.id,
                    away_team_id=away_team.id,
                    matchday=m.get("matchday"),
                    stage=m.get("stage"),
                    utc_kickoff=kickoff,
                    status=status,
                    home_score=home_score,
                    away_score=away_score,
                    venue=m.get("venue"),
                    source_run_id=run.id,
                )
                session.add(fixture)
                session.flush()
                session.add(
                    FixtureProviderId(
                        fixture_id=fixture.id,
                        provider="football_data",
                        external_id=ext_match_id,
                    )
                )
            fixtures_upserted += 1

        # Publish complete verified standings snapshot
        session.execute(
            delete(Standing).where(Standing.competition_season_id == comp.id)
        )
        now_ts = _utcnow()
        for row in standings_table:
            team = teams_by_ext[str(row["team"]["id"])]
            session.add(
                Standing(
                    competition_season_id=comp.id,
                    team_id=team.id,
                    rank=int(row["position"]),
                    played=int(row["playedGames"]),
                    won=int(row["won"]),
                    drawn=int(row["draw"]),
                    lost=int(row["lost"]),
                    gf=int(row["goalsFor"]),
                    ga=int(row["goalsAgainst"]),
                    gd=int(row["goalDifference"]),
                    points=int(row["points"]),
                    form=row.get("form"),
                    source_run_id=run.id,
                    published_at=now_ts,
                )
            )

        run.status = "SUCCESS"
        run.finished_at = now_ts
        run.rows_upserted = fixtures_upserted + len(standings_table)
        run.is_complete_table = True

        return {
            "run_id": run.id,
            "fixtures_upserted": fixtures_upserted,
            "standings_rows": len(standings_table),
            "status": run.status,
        }


def fetch_and_sync_primary(session_factory, season: int = 2026) -> dict[str, Any]:
    if not settings.football_data_api_key:
        raise RuntimeError("FOOTBALL_DATA_API_KEY is not configured.")

    started_at = _utcnow()
    headers = {"X-Auth-Token": settings.football_data_api_key}
    try:
        with httpx.Client(timeout=25) as client:
            m_resp = client.get(
                f"{FOOTBALL_DATA_BASE}/competitions/PL/matches",
                params={"season": season},
                headers=headers,
            )
            m_resp.raise_for_status()
            s_resp = client.get(
                f"{FOOTBALL_DATA_BASE}/competitions/PL/standings",
                params={"season": season},
                headers=headers,
            )
            s_resp.raise_for_status()

        matches = m_resp.json().get("matches", [])
        standings_groups = s_resp.json().get("standings", [])
        total_table = next(
            (s.get("table", []) for s in standings_groups if s.get("type") == "TOTAL"),
            standings_groups[0].get("table", []) if standings_groups else [],
        )

        with session_factory() as session:
            return publish_football_data(
                session,
                matches,
                total_table,
                code="PL",
                season_year=season,
                started_at=started_at,
            )
    except Exception as exc:
        record_failed_run(
            session_factory,
            provider="football_data",
            job_name="sync-primary",
            error_summary=str(exc),
            started_at=started_at,
            code="PL",
            season_year=season,
        )
        raise


def publish_striker_stats(
    session: Session,
    striker_rows: list[dict[str, Any]],
    *,
    code: str = "PL",
    season_year: int = 2026,
    started_at: datetime | None = None,
) -> dict[str, Any]:
    if not striker_rows:
        raise ValueError("StrikerAPI payload contained 0 team rows.")

    start_ts = started_at or _utcnow()

    with session.begin():
        _acquire_scope_lock(session, f"{code}:{season_year}:stats")
        comp = _get_or_create_competition_season(session, code=code, season_year=season_year)

        run = IngestionRun(
            provider="strikerapi",
            job_name="sync-stats",
            competition_season_id=comp.id,
            started_at=start_ts,
            status="RUNNING",
            rows_upserted=0,
            is_complete_table=False,
        )
        session.add(run)
        session.flush()

        all_teams = session.scalars(select(Team)).all()
        by_norm = {_normalize_name(t.name): t for t in all_teams}
        by_short = {_normalize_name(t.short_name): t for t in all_teams}
        by_tla = {t.tla.upper(): t for t in all_teams}

        provider_mappings = session.scalars(
            select(TeamProviderId).where(TeamProviderId.provider == "strikerapi")
        ).all()
        team_by_striker_id = {m.external_id: m.team_id for m in provider_mappings}

        upserted = 0
        now_ts = _utcnow()
        for row in striker_rows:
            ext_id = str(row.get("team_id") or row.get("id") or "")
            team_id = team_by_striker_id.get(ext_id)
            if team_id is None:
                display = str(row.get("display_name") or row.get("team_name") or "")
                abbr = str(row.get("abbrev") or row.get("abbreviation") or "").upper()
                matched = (
                    by_norm.get(_normalize_name(display))
                    or by_short.get(_normalize_name(display))
                    or by_tla.get(abbr)
                )
                if matched is None:
                    continue
                team_id = matched.id
                if ext_id:
                    session.add(
                        TeamProviderId(
                            team_id=team_id,
                            provider="strikerapi",
                            external_id=ext_id,
                        )
                    )

            existing = session.scalar(
                select(TeamStat).where(
                    TeamStat.competition_season_id == comp.id,
                    TeamStat.team_id == team_id,
                    TeamStat.provider == "strikerapi",
                    TeamStat.stats_window == "season",
                )
            )
            if existing is not None:
                existing.metrics_json = row
                existing.source_run_id = run.id
                existing.fetched_at = now_ts
            else:
                session.add(
                    TeamStat(
                        competition_season_id=comp.id,
                        team_id=team_id,
                        provider="strikerapi",
                        stats_window="season",
                        metrics_json=row,
                        source_run_id=run.id,
                        fetched_at=now_ts,
                    )
                )
            upserted += 1

        if upserted == 0:
            raise ValueError("No StrikerAPI rows mapped to known clubs; run sync-primary first.")

        run.status = "SUCCESS"
        run.finished_at = now_ts
        run.rows_upserted = upserted
        run.is_complete_table = False

        return {"run_id": run.id, "stats_upserted": upserted, "status": run.status}


def fetch_and_sync_stats(session_factory, season: int = 2026) -> dict[str, Any]:
    if not settings.striker_api_key:
        raise RuntimeError("STRIKER_API_KEY is not configured.")

    started_at = _utcnow()
    headers = {
        "Content-Type": "application/json",
        "x-api-key": settings.striker_api_key,
    }
    try:
        with httpx.Client(timeout=25) as client:
            resp = client.post(
                STRIKER_STATS_URL,
                headers=headers,
                json={"league": "soccer", "season": season},
            )
            resp.raise_for_status()
            payload = resp.json()

        data_node = payload.get("data") if isinstance(payload, dict) else {}
        rows = data_node.get("teams", []) if isinstance(data_node, dict) else []
        with session_factory() as session:
            return publish_striker_stats(
                session, rows, code="PL", season_year=season, started_at=started_at
            )
    except Exception as exc:
        record_failed_run(
            session_factory,
            provider="strikerapi",
            job_name="sync-stats",
            error_summary=str(exc),
            started_at=started_at,
            code="PL",
            season_year=season,
        )
        raise


def recover_backup_snapshot(
    session: Session,
    snapshot_path: Path,
    *,
    expected_code: str = "PL",
    expected_season: int = 2026,
    provider_label: str = "manual_backup",
) -> dict[str, Any]:
    """Validate and apply a manual backup snapshot without wiping verified standings on partial data."""
    started_at = _utcnow()
    raw = json.loads(snapshot_path.read_text(encoding="utf-8"))

    comp_code = str(raw.get("competition") or "").upper()
    season_year = int(raw.get("season") or 0)
    if comp_code != expected_code or season_year != expected_season:
        raise ValueError(
            f"Backup mismatch: expected {expected_code}:{expected_season}, got {comp_code}:{season_year}."
        )

    matches = raw.get("matches", [])
    if not isinstance(matches, list) or not matches:
        raise ValueError("Backup snapshot contains no match records.")

    with session.begin():
        _acquire_scope_lock(session, f"{expected_code}:{expected_season}")
        comp = _get_or_create_competition_season(
            session, code=expected_code, season_year=expected_season
        )

        all_teams = session.scalars(select(Team)).all()
        by_norm = {_normalize_name(t.name): t for t in all_teams}
        by_short = {_normalize_name(t.short_name): t for t in all_teams}

        run = IngestionRun(
            provider=provider_label,
            job_name="recover-backup",
            competition_season_id=comp.id,
            started_at=started_at,
            status="RUNNING",
            rows_upserted=0,
            is_complete_table=False,
        )
        session.add(run)
        session.flush()

        updated_count = 0
        for m in matches:
            status = str(m.get("status") or "").upper()
            if status not in VALID_STATUSES:
                raise ValueError(f"Invalid backup status '{status}'.")
            kickoff = _parse_utc_iso(str(m["utcDate"]))
            if kickoff.year not in (expected_season, expected_season + 1):
                raise ValueError(f"Match kickoff {kickoff.isoformat()} outside {expected_season}/{expected_season+1}.")

            home_name = (m.get("homeTeam") or {}).get("name") or m.get("home_team") or ""
            away_name = (m.get("awayTeam") or {}).get("name") or m.get("away_team") or ""
            home_team = by_norm.get(_normalize_name(home_name)) or by_short.get(_normalize_name(home_name))
            away_team = by_norm.get(_normalize_name(away_name)) or by_short.get(_normalize_name(away_name))
            if not home_team or not away_team:
                raise ValueError(f"Unmapped teams in backup match: '{home_name}' vs '{away_name}'.")

            ft = (m.get("score") or {}).get("fullTime") or {}
            home_score = int(ft["home"]) if status == "FINISHED" and ft.get("home") is not None else None
            away_score = int(ft["away"]) if status == "FINISHED" and ft.get("away") is not None else None

            fixture = None
            ext_id = m.get("id")
            if ext_id is not None:
                f_map = session.scalar(
                    select(FixtureProviderId).where(
                        FixtureProviderId.external_id == str(ext_id),
                    )
                )
                if f_map is not None:
                    fixture = session.get(Fixture, f_map.fixture_id)

            if fixture is None:
                fixture = session.scalar(
                    select(Fixture).where(
                        Fixture.competition_season_id == comp.id,
                        Fixture.home_team_id == home_team.id,
                        Fixture.away_team_id == away_team.id,
                    )
                )

            if fixture is not None:
                fixture.utc_kickoff = kickoff
                fixture.status = status
                fixture.home_score = home_score
                fixture.away_score = away_score
                if m.get("matchday") is not None:
                    fixture.matchday = m["matchday"]
                fixture.source_run_id = run.id
                updated_count += 1

        # Partial backup preserves the last verified complete standings table
        standings_rows = raw.get("standings")
        standings_updated = False
        if isinstance(standings_rows, list) and len(standings_rows) == 20:
            # Verify all 20 positions exist before replacing standings
            positions = sorted(int(r.get("position", 0)) for r in standings_rows)
            if positions == list(range(1, 21)):
                standings_updated = True
                session.execute(
                    delete(Standing).where(Standing.competition_season_id == comp.id)
                )
                now_ts = _utcnow()
                for row in standings_rows:
                    t_name = str((row.get("team") or {}).get("name") or "")
                    team = by_norm.get(_normalize_name(t_name)) or by_short.get(_normalize_name(t_name))
                    if team is None:
                        raise ValueError(f"Unmapped team '{t_name}' in backup standings.")
                    session.add(
                        Standing(
                            competition_season_id=comp.id,
                            team_id=team.id,
                            rank=int(row["position"]),
                            played=int(row["playedGames"]),
                            won=int(row["won"]),
                            drawn=int(row["draw"]),
                            lost=int(row["lost"]),
                            gf=int(row["goalsFor"]),
                            ga=int(row["goalsAgainst"]),
                            gd=int(row["goalDifference"]),
                            points=int(row["points"]),
                            form=row.get("form"),
                            source_run_id=run.id,
                            published_at=now_ts,
                        )
                    )

        run.finished_at = _utcnow()
        run.rows_upserted = updated_count + (20 if standings_updated else 0)
        run.is_complete_table = standings_updated
        run.status = "SUCCESS" if standings_updated else "PARTIAL"

        return {
            "run_id": run.id,
            "fixtures_updated": updated_count,
            "standings_replaced": standings_updated,
            "status": run.status,
        }



def run_upcoming_analysis_job(
    session_factory,
    *,
    window_hours: int = 24,
    max_matches: int = 12,
    delay_seconds: float = 1.5,
    code: str = "PL",
    season_year: int = 2026,
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    """Generate and persist pre-match reports for upcoming fixtures within window_hours."""
    started_at = now_utc or _utcnow()
    cutoff = started_at + timedelta(hours=window_hours)

    with session_factory() as session:
        comp = session.scalar(
            select(CompetitionSeason).where(
                CompetitionSeason.code == code,
                CompetitionSeason.season_year == season_year,
            )
        )
        if comp is None:
            raise RuntimeError(f"Competition {code}:{season_year} not found; run sync-primary first.")

        candidates = session.scalars(
            select(Fixture)
            .options(joinedload(Fixture.home_team), joinedload(Fixture.away_team))
            .where(
                Fixture.competition_season_id == comp.id,
                Fixture.status.in_(["SCHEDULED", "TIMED"]),
                Fixture.utc_kickoff >= started_at,
                Fixture.utc_kickoff <= cutoff,
            )
            .order_by(Fixture.utc_kickoff.asc())
        ).all()

        candidate_ids = [fx.id for fx in candidates]
        comp_id = comp.id

    generated_count = 0
    skipped_current = 0
    errors: list[str] = []

    for fx_id in candidate_ids:
        if generated_count >= max_matches:
            break

        with session_factory() as session:
            fx = session.scalar(
                select(Fixture)
                .options(joinedload(Fixture.home_team), joinedload(Fixture.away_team))
                .where(Fixture.id == fx_id)
            )
            if fx is None:
                continue

            fp = compute_match_data_fingerprint(session, fx)
            existing = session.scalar(
                select(MatchReport).where(
                    MatchReport.fixture_id == fx.id,
                    MatchReport.report_type == "PRE_MATCH",
                    MatchReport.data_fingerprint == fp,
                )
            )
            if existing is not None:
                skipped_current += 1
                continue

            try:
                result = generate_pre_match_report(session, fx.id)
                now_ts = _utcnow()
                session.add(
                    MatchReport(
                        fixture_id=fx.id,
                        report_type="PRE_MATCH",
                        data_fingerprint=result["data_fingerprint"],
                        status="READY",
                        report_json=result["report"],
                        evidence_json=result["evidence"],
                        model_used=result["model_used"],
                        data_as_of=result["data_as_of"],
                        generated_at=now_ts,
                    )
                )
                session.commit()
                generated_count += 1
                if delay_seconds > 0 and generated_count < max_matches:
                    time.sleep(delay_seconds)
            except InsufficientEvidenceError as exc:
                errors.append(f"match {fx.id}: {exc}")
            except Exception as exc:
                session.rollback()
                errors.append(f"match {fx.id}: {exc}")

    # Record audit run
    if not errors:
        status = "SUCCESS"
    elif generated_count > 0 or skipped_current > 0:
        status = "PARTIAL"
    else:
        status = "FAILED"

    with session_factory() as session:
        with session.begin():
            run = IngestionRun(
                provider="llm_agent",
                job_name="analyze-upcoming",
                competition_season_id=comp_id,
                started_at=started_at,
                finished_at=_utcnow(),
                status=status,
                rows_upserted=generated_count,
                is_complete_table=False,
                error_summary="; ".join(errors)[:1000] if errors else None,
            )
            session.add(run)
            session.flush()
            run_id = run.id

    return {
        "run_id": run_id,
        "status": status,
        "window_hours": window_hours,
        "candidates_in_window": len(candidate_ids),
        "skipped_already_current": skipped_current,
        "reports_generated": generated_count,
        "errors": errors,
    }


def _map_espn_status(status_type: dict[str, Any]) -> str:
    name = str(status_type.get("name") or "").upper()
    state = str(status_type.get("state") or "").lower()
    completed = bool(status_type.get("completed"))

    if name == "STATUS_POSTPONED":
        return "POSTPONED"
    if name in ("STATUS_CANCELED", "STATUS_CANCELLED", "STATUS_ABANDONED"):
        return "CANCELLED"
    if completed or state == "post" or name in (
        "STATUS_FULL_TIME",
        "STATUS_FINAL",
        "STATUS_FINAL_AET",
        "STATUS_FINAL_PEN",
    ):
        return "FINISHED"
    if name == "STATUS_HALFTIME":
        return "PAUSED"
    if state == "in" or name in (
        "STATUS_IN_PROGRESS",
        "STATUS_FIRST_HALF",
        "STATUS_SECOND_HALF",
        "STATUS_OVERTIME",
        "STATUS_EXTRA_TIME",
        "STATUS_SHOOTOUT",
    ):
        return "IN_PLAY"
    return "TIMED"


def _parse_int_score(raw: Any) -> int | None:
    if raw is None or raw == "":
        return None
    try:
        val = int(raw)
        return val if val >= 0 else None
    except (TypeError, ValueError):
        return None


def _resolve_espn_team(
    team_obj: dict[str, Any],
    by_espn_id: dict[str, Team],
    by_norm: dict[str, Team],
    by_short: dict[str, Team],
    by_tla: dict[str, Team],
) -> Team | None:
    ext_id = str(team_obj.get("id") or "")
    if ext_id and ext_id in by_espn_id:
        return by_espn_id[ext_id]

    for candidate in (
        team_obj.get("displayName"),
        team_obj.get("shortDisplayName"),
        team_obj.get("name"),
    ):
        if not candidate:
            continue
        norm = _normalize_name(str(candidate))
        aliased = _ESPN_NAME_ALIASES.get(norm, norm)
        found = by_norm.get(aliased) or by_short.get(aliased) or by_norm.get(norm)
        if found is not None:
            return found

    abbr = str(team_obj.get("abbreviation") or "").upper()
    return by_tla.get(abbr)


def _apply_espn_live_events_in_tx(
    session: Session,
    events: list[dict[str, Any]],
    *,
    code: str,
    season_year: int,
    started_at: datetime,
    record_noop: bool,
) -> dict[str, Any]:
    _acquire_scope_lock(session, f"{code}:{season_year}:live")
    comp = session.scalar(
        select(CompetitionSeason).where(
            CompetitionSeason.code == code,
            CompetitionSeason.season_year == season_year,
        )
    )
    if comp is None:
        return {"run_id": None, "fixtures_updated": 0, "events_checked": len(events), "status": "SKIPPED"}

    all_teams = session.scalars(select(Team)).all()
    teams_by_id = {t.id: t for t in all_teams}
    by_norm = {_normalize_name(t.name): t for t in all_teams}
    by_short = {_normalize_name(t.short_name): t for t in all_teams}
    by_tla = {t.tla.upper(): t for t in all_teams}

    espn_team_maps = session.scalars(
        select(TeamProviderId).where(TeamProviderId.provider == "espn")
    ).all()
    by_espn_id = {m.external_id: teams_by_id[m.team_id] for m in espn_team_maps if m.team_id in teams_by_id}

    season_fixtures = session.scalars(
        select(Fixture).where(Fixture.competition_season_id == comp.id)
    ).all()
    fixtures_by_pair: dict[tuple[int, int], list[Fixture]] = {}
    for fx in season_fixtures:
        fixtures_by_pair.setdefault((fx.home_team_id, fx.away_team_id), []).append(fx)

    espn_fx_maps = {
        m.external_id: m.fixture_id
        for m in session.scalars(
            select(FixtureProviderId).where(FixtureProviderId.provider == "espn")
        ).all()
    }
    fixtures_by_id = {fx.id: fx for fx in season_fixtures}

    updated_count = 0
    matched_count = 0

    for ev in events:
        ext_event_id = str(ev.get("id") or "")
        comps = ev.get("competitions") or []
        if not comps:
            continue
        comp_node = comps[0]
        competitors = comp_node.get("competitors") or []
        home_comp = next((c for c in competitors if c.get("homeAway") == "home"), None)
        away_comp = next((c for c in competitors if c.get("homeAway") == "away"), None)
        if not home_comp or not away_comp:
            continue

        home_team = _resolve_espn_team(
            home_comp.get("team") or {}, by_espn_id, by_norm, by_short, by_tla
        )
        away_team = _resolve_espn_team(
            away_comp.get("team") or {}, by_espn_id, by_norm, by_short, by_tla
        )
        if not home_team or not away_team:
            continue

        # Save ESPN team provider IDs cleanly if newly resolved
        for c_node, resolved in ((home_comp, home_team), (away_comp, away_team)):
            t_ext = str((c_node.get("team") or {}).get("id") or "")
            if t_ext and t_ext not in by_espn_id:
                session.add(
                    TeamProviderId(team_id=resolved.id, provider="espn", external_id=t_ext)
                )
                by_espn_id[t_ext] = resolved

        kickoff_raw = ev.get("date") or comp_node.get("date")
        ev_kickoff = _parse_utc_iso(str(kickoff_raw)) if kickoff_raw else None

        fixture = None
        if ext_event_id and ext_event_id in espn_fx_maps:
            fixture = fixtures_by_id.get(espn_fx_maps[ext_event_id])
        if fixture is None:
            pair_candidates = fixtures_by_pair.get((home_team.id, away_team.id), [])
            if len(pair_candidates) == 1:
                fixture = pair_candidates[0]
            elif pair_candidates and ev_kickoff is not None:
                fixture = min(
                    pair_candidates,
                    key=lambda fx: abs(
                        (
                            fx.utc_kickoff
                            if fx.utc_kickoff.tzinfo
                            else fx.utc_kickoff.replace(tzinfo=timezone.utc)
                        )
                        - ev_kickoff
                    ),
                )
                fx_ko = (
                    fixture.utc_kickoff
                    if fixture.utc_kickoff.tzinfo
                    else fixture.utc_kickoff.replace(tzinfo=timezone.utc)
                )
                if abs(fx_ko - ev_kickoff) > timedelta(days=10):
                    fixture = None

        if fixture is None:
            continue

        matched_count += 1
        if ext_event_id and ext_event_id not in espn_fx_maps:
            session.add(
                FixtureProviderId(fixture_id=fixture.id, provider="espn", external_id=ext_event_id)
            )
            espn_fx_maps[ext_event_id] = fixture.id

        status_type = ((ev.get("status") or {}).get("type") or {}) or (
            (comp_node.get("status") or {}).get("type") or {}
        )
        new_status = _map_espn_status(status_type)

        if new_status in ("IN_PLAY", "PAUSED", "FINISHED"):
            new_home = _parse_int_score(home_comp.get("score"))
            new_away = _parse_int_score(away_comp.get("score"))
            if new_status == "FINISHED" and (new_home is None or new_away is None):
                continue
        else:
            new_home = None
            new_away = None

        # Never downgrade an already finalized fixture with scores back to pre/in-play
        if (
            fixture.status == "FINISHED"
            and fixture.home_score is not None
            and fixture.away_score is not None
            and new_status != "FINISHED"
        ):
            continue

        changed = (
            fixture.status != new_status
            or fixture.home_score != new_home
            or fixture.away_score != new_away
        )
        if changed:
            fixture.status = new_status
            fixture.home_score = new_home
            fixture.away_score = new_away
            updated_count += 1

    run_id = None
    if updated_count > 0 or record_noop:
        now_ts = _utcnow()
        run = IngestionRun(
            provider="espn_live",
            job_name="sync-live",
            competition_season_id=comp.id,
            started_at=started_at,
            finished_at=now_ts,
            status="SUCCESS",
            rows_upserted=updated_count,
            is_complete_table=False,
        )
        session.add(run)
        session.flush()
        run_id = run.id

    return {
        "run_id": run_id,
        "fixtures_updated": updated_count,
        "events_matched": matched_count,
        "events_checked": len(events),
        "status": "SUCCESS",
    }


def apply_espn_live_events(
    session: Session,
    events: list[dict[str, Any]],
    *,
    code: str = "PL",
    season_year: int = 2026,
    started_at: datetime | None = None,
    record_noop: bool = False,
) -> dict[str, Any]:
    start_ts = started_at or _utcnow()
    if session.in_transaction():
        res = _apply_espn_live_events_in_tx(
            session,
            events,
            code=code,
            season_year=season_year,
            started_at=start_ts,
            record_noop=record_noop,
        )
        session.commit()
        return res

    with session.begin():
        return _apply_espn_live_events_in_tx(
            session,
            events,
            code=code,
            season_year=season_year,
            started_at=start_ts,
            record_noop=record_noop,
        )


def fetch_espn_events(
    dates: list[str] | None = None,
    *,
    timeout: float = 5.0,
) -> list[dict[str, Any]]:
    seen_ids: set[str] = set()
    collected: list[dict[str, Any]] = []
    queries: list[dict[str, str]] = [{}]
    for d in (dates or [])[:3]:
        queries.append({"dates": d})

    with httpx.Client(timeout=timeout) as client:
        for params in queries:
            resp = client.get(ESPN_SCOREBOARD_URL, params=params or None)
            resp.raise_for_status()
            for ev in resp.json().get("events", []):
                ev_id = str(ev.get("id") or "")
                if ev_id and ev_id in seen_ids:
                    continue
                if ev_id:
                    seen_ids.add(ev_id)
                collected.append(ev)
    return collected


def _find_open_live_dates(
    db: Session,
    *,
    code: str = "PL",
    season_year: int = 2026,
    now_ts: datetime | None = None,
) -> list[str]:
    now_val = now_ts or _utcnow()
    comp = db.scalar(
        select(CompetitionSeason).where(
            CompetitionSeason.code == code,
            CompetitionSeason.season_year == season_year,
        )
    )
    if comp is None:
        return []

    open_kickoffs = db.scalars(
        select(Fixture.utc_kickoff).where(
            Fixture.competition_season_id == comp.id,
            Fixture.status.notin_(["FINISHED", "CANCELLED", "POSTPONED"]),
            Fixture.utc_kickoff <= now_val + timedelta(minutes=5),
            or_cond := (
                (Fixture.utc_kickoff >= now_val - timedelta(days=7))
                | (Fixture.status.in_(["IN_PLAY", "PAUSED"]))
            ),
        )
    ).all()
    _ = or_cond

    dates: list[str] = []
    for ko in open_kickoffs:
        ko_utc = ko if ko.tzinfo else ko.replace(tzinfo=timezone.utc)
        d_str = ko_utc.astimezone(timezone.utc).strftime("%Y%m%d")
        if d_str not in dates:
            dates.append(d_str)
    return dates


def fetch_and_sync_espn_live(
    session_factory,
    *,
    season: int = 2026,
    code: str = "PL",
    record_noop: bool = True,
    force: bool = False,
) -> dict[str, Any]:
    started_at = _utcnow()
    with session_factory() as session:
        open_dates = _find_open_live_dates(session, code=code, season_year=season, now_ts=started_at)

    if not open_dates and not force:
        return {
            "run_id": None,
            "fixtures_updated": 0,
            "events_matched": 0,
            "events_checked": 0,
            "status": "SKIPPED_NO_OPEN_MATCHES",
        }

    try:
        events = fetch_espn_events(open_dates, timeout=12.0)
        with session_factory() as session:
            return apply_espn_live_events(
                session,
                events,
                code=code,
                season_year=season,
                started_at=started_at,
                record_noop=record_noop,
            )
    except Exception as exc:
        record_failed_run(
            session_factory,
            provider="espn_live",
            job_name="sync-live",
            error_summary=str(exc),
            started_at=started_at,
            code=code,
            season_year=season,
        )
        raise


def maybe_refresh_live_scores(
    db: Session,
    *,
    code: str = "PL",
    season_year: int = 2026,
    min_interval_seconds: int = 45,
) -> dict[str, Any] | None:
    """Rate-limited on-demand ESPN live score refresh called on public page reads."""
    now_ts = _utcnow()
    cache_key = f"{code}:{season_year}"

    with _LIVE_SYNC_LOCK:
        last_at = _LAST_LIVE_SYNC_AT.get(cache_key)
        if last_at is not None and (now_ts - last_at).total_seconds() < min_interval_seconds:
            return None
        open_dates = _find_open_live_dates(db, code=code, season_year=season_year, now_ts=now_ts)
        if not open_dates:
            _LAST_LIVE_SYNC_AT[cache_key] = now_ts
            return None
        _LAST_LIVE_SYNC_AT[cache_key] = now_ts

    try:
        events = fetch_espn_events(open_dates, timeout=4.0)
        return apply_espn_live_events(
            db,
            events,
            code=code,
            season_year=season_year,
            started_at=now_ts,
            record_noop=False,
        )
    except Exception as exc:
        logger.warning("On-demand ESPN live score check failed: %s", exc)
        db.rollback()
        return None


def _num_val(raw: Any, *, as_float: bool = False) -> int | float | None:
    if raw is None or raw == "":
        return None
    try:
        cleaned = str(raw).replace("%", "").strip()
        return round(float(cleaned), 1) if as_float else int(float(cleaned))
    except (TypeError, ValueError):
        return None


def parse_espn_summary_payload(summary: dict[str, Any]) -> dict[str, Any]:
    """Normalize ESPN /summary boxscore, key events, and rosters into stable match facts."""
    boxscore_teams = (summary.get("boxscore") or {}).get("teams") or []
    boxscore: dict[str, dict[str, Any]] = {}
    team_ids_by_side: dict[str, str] = {}
    team_names_by_side: dict[str, str] = {}

    for tm in boxscore_teams:
        side = str(tm.get("homeAway") or "").lower()
        if side not in ("home", "away"):
            continue
        team_meta = tm.get("team") or {}
        if team_meta.get("id"):
            team_ids_by_side[str(team_meta["id"])] = side
        if team_meta.get("displayName"):
            team_names_by_side[_normalize_name(str(team_meta["displayName"]))] = side

        raw_stats = {
            str(st.get("name")): st.get("displayValue")
            for st in (tm.get("statistics") or [])
            if st.get("name")
        }
        acc_passes = _num_val(raw_stats.get("accuratePasses"))
        tot_passes = _num_val(raw_stats.get("totalPasses"))
        pass_acc = (
            round((acc_passes / tot_passes) * 100, 1)
            if acc_passes is not None and tot_passes and tot_passes > 0
            else None
        )
        boxscore[side] = {
            "possession_pct": _num_val(raw_stats.get("possessionPct"), as_float=True),
            "total_shots": _num_val(raw_stats.get("totalShots")),
            "shots_on_target": _num_val(raw_stats.get("shotsOnTarget")),
            "blocked_shots": _num_val(raw_stats.get("blockedShots")),
            "corners": _num_val(raw_stats.get("wonCorners")),
            "fouls": _num_val(raw_stats.get("foulsCommitted")),
            "yellow_cards": _num_val(raw_stats.get("yellowCards")),
            "red_cards": _num_val(raw_stats.get("redCards")),
            "offsides": _num_val(raw_stats.get("offsides")),
            "saves": _num_val(raw_stats.get("saves")),
            "accurate_passes": acc_passes,
            "total_passes": tot_passes,
            "pass_accuracy_pct": pass_acc,
            "tackles": _num_val(raw_stats.get("totalTackles")),
            "interceptions": _num_val(raw_stats.get("interceptions")),
            "clearances": _num_val(raw_stats.get("effectiveClearance") or raw_stats.get("totalClearance")),
        }

    key_events: list[dict[str, Any]] = []
    for ke in summary.get("keyEvents") or []:
        t_obj = ke.get("type") or {}
        type_text = str(t_obj.get("text") or "").strip()
        is_goal = bool(ke.get("scoringPlay"))
        lower_t = type_text.lower()

        if is_goal or "goal" in lower_t or "penalty" in lower_t:
            category = "goal" if is_goal or "scored" in lower_t or "own goal" in lower_t else "other"
        elif "card" in lower_t:
            category = "card"
        elif "substitution" in lower_t:
            category = "sub"
        else:
            continue

        ev_team = ke.get("team") or {}
        ev_tid = str(ev_team.get("id") or "")
        ev_tname = str(ev_team.get("displayName") or "")
        side = team_ids_by_side.get(ev_tid) or team_names_by_side.get(_normalize_name(ev_tname))

        players = [
            str((p.get("athlete") or {}).get("displayName"))
            for p in (ke.get("participants") or [])
            if (p.get("athlete") or {}).get("displayName")
        ]
        key_events.append(
            {
                "minute": str((ke.get("clock") or {}).get("displayValue") or ""),
                "type": type_text,
                "category": category,
                "is_goal": is_goal,
                "side": side,
                "team_name": ev_tname,
                "players": players,
                "text": str(ke.get("text") or ""),
            }
        )

    lineups: dict[str, dict[str, Any]] = {}
    for r in summary.get("rosters") or []:
        side = str(r.get("homeAway") or "").lower()
        if side not in ("home", "away"):
            continue
        starters = []
        subs = []
        for entry in r.get("roster") or []:
            athlete = entry.get("athlete") or {}
            player_info = {
                "name": athlete.get("displayName") or athlete.get("shortName"),
                "jersey": entry.get("jersey"),
                "position": (entry.get("position") or {}).get("abbreviation"),
                "subbed_in": bool(entry.get("subbedIn")),
                "subbed_out": bool(entry.get("subbedOut")),
            }
            if entry.get("starter"):
                starters.append(player_info)
            else:
                subs.append(player_info)
        lineups[side] = {
            "formation": r.get("formation"),
            "starters": starters,
            "subs": subs,
        }

    game_info = summary.get("gameInfo") or {}
    return {
        "boxscore": boxscore,
        "key_events": key_events,
        "lineups": lineups,
        "venue": (game_info.get("venue") or {}).get("fullName"),
        "attendance": game_info.get("attendance"),
    }


def ensure_post_match_facts(
    db: Session,
    fixture: Fixture,
    *,
    summary_override: dict[str, Any] | None = None,
) -> MatchFact | None:
    """Return cached post-match ESPN boxscore/events/lineups, fetching lazily once per finished match."""
    if fixture.status not in ("FINISHED", "AWARDED"):
        return None

    existing = db.scalar(select(MatchFact).where(MatchFact.fixture_id == fixture.id))
    if existing is not None:
        return existing

    if summary_override is not None:
        parsed = parse_espn_summary_payload(summary_override)
        fact = MatchFact(
            fixture_id=fixture.id,
            provider="espn_summary",
            external_event_id=str(summary_override.get("id") or "override"),
            facts_json=parsed,
        )
        db.add(fact)
        db.commit()
        db.refresh(fact)
        return fact

    try:
        espn_map = db.scalar(
            select(FixtureProviderId).where(
                FixtureProviderId.fixture_id == fixture.id,
                FixtureProviderId.provider == "espn",
            )
        )
        if espn_map is None:
            ko_utc = (
                fixture.utc_kickoff
                if fixture.utc_kickoff.tzinfo
                else fixture.utc_kickoff.replace(tzinfo=timezone.utc)
            )
            date_str = ko_utc.astimezone(timezone.utc).strftime("%Y%m%d")
            events = fetch_espn_events([date_str], timeout=5.0)
            apply_espn_live_events(db, events, record_noop=False)
            espn_map = db.scalar(
                select(FixtureProviderId).where(
                    FixtureProviderId.fixture_id == fixture.id,
                    FixtureProviderId.provider == "espn",
                )
            )

        if espn_map is None:
            return None

        with httpx.Client(timeout=6.0) as client:
            resp = client.get(ESPN_SUMMARY_URL, params={"event": espn_map.external_id})
            resp.raise_for_status()
            summary_json = resp.json()

        parsed = parse_espn_summary_payload(summary_json)
        if not parsed.get("boxscore") and not parsed.get("key_events"):
            return None

        fact = MatchFact(
            fixture_id=fixture.id,
            provider="espn_summary",
            external_event_id=espn_map.external_id,
            facts_json=parsed,
        )
        db.add(fact)
        db.commit()
        db.refresh(fact)
        return fact
    except Exception as exc:
        logger.warning("Lazy ESPN match summary fetch failed for fixture %s: %s", fixture.id, exc)
        db.rollback()
        return None


def ensure_head_to_head_cache(
    db: Session,
    fixture: Fixture,
    *,
    limit: int = 8,
    max_age_days: int = 14,
    payload_override: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """Fetch and cache historical head-to-head meetings for a club pair from Football-Data.org."""
    pair_key = f"{min(fixture.home_team_id, fixture.away_team_id)}:{max(fixture.home_team_id, fixture.away_team_id)}"
    existing = db.scalar(select(HeadToHeadCache).where(HeadToHeadCache.pair_key == pair_key))

    now_ts = _utcnow()
    if existing is not None and payload_override is None:
        fetched = (
            existing.fetched_at
            if existing.fetched_at.tzinfo
            else existing.fetched_at.replace(tzinfo=timezone.utc)
        )
        if (now_ts - fetched) <= timedelta(days=max_age_days):
            return existing.matches_json or []

    try:
        if payload_override is not None:
            raw = payload_override
        else:
            if not settings.football_data_api_key:
                return existing.matches_json if existing else []
            fd_map = db.scalar(
                select(FixtureProviderId).where(
                    FixtureProviderId.fixture_id == fixture.id,
                    FixtureProviderId.provider == "football_data",
                )
            )
            if fd_map is None:
                return existing.matches_json if existing else []

            with httpx.Client(timeout=5.0) as client:
                resp = client.get(
                    f"{FOOTBALL_DATA_BASE}/matches/{fd_map.external_id}/head2head",
                    params={"limit": limit},
                    headers={"X-Auth-Token": settings.football_data_api_key},
                )
                resp.raise_for_status()
                raw = resp.json()

        parsed: list[dict[str, Any]] = []
        for m in raw.get("matches", []):
            if str(m.get("status") or "").upper() != "FINISHED":
                continue
            ft = (m.get("score") or {}).get("fullTime") or {}
            if ft.get("home") is None or ft.get("away") is None:
                continue
            utc_raw = m.get("utcDate")
            if not utc_raw:
                continue
            h_team = m.get("homeTeam") or {}
            a_team = m.get("awayTeam") or {}
            comp_name = (m.get("competition") or {}).get("name") or "Premier League"
            parsed.append(
                {
                    "fixture_id": m.get("id"),
                    "utc_kickoff": str(utc_raw),
                    "matchday": m.get("matchday"),
                    "competition": comp_name,
                    "home_team": h_team.get("shortName") or h_team.get("name") or "Home",
                    "away_team": a_team.get("shortName") or a_team.get("name") or "Away",
                    "home_score": int(ft["home"]),
                    "away_score": int(ft["away"]),
                }
            )

        if existing is not None:
            existing.matches_json = parsed
            existing.fetched_at = now_ts
        else:
            db.add(HeadToHeadCache(pair_key=pair_key, matches_json=parsed, fetched_at=now_ts))
        db.commit()
        return parsed
    except Exception as exc:
        logger.warning("Lazy H2H fetch failed for pair %s: %s", pair_key, exc)
        db.rollback()
        return existing.matches_json if existing else []
