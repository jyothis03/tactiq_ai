"""Tool-calling LLM pre-match analysis agent backed by PostgreSQL."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any

import httpx
from google import genai
from google.genai import types
from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.app.core.config import settings
from backend.app.db.models import Fixture, MatchFact, MatchReport, Standing, TeamStat
from backend.app.models.prediction import PostMatchReport, PreMatchReport
from backend.app.services.football_service import (
    compute_head_to_head,
    compute_match_data_fingerprint,
    compute_team_form_and_splits,
    get_season_freshness,
)


class InsufficientEvidenceError(ValueError):
    """Raised when core ingested data is missing so no grounded report can be built."""


class PredictionEngineUnavailableError(RuntimeError):
    """Raised when all configured LLM providers fail or hit rate limits."""


def _build_db_tools(db: Session, fixture: Fixture, freshness: dict[str, Any]):
    """Construct read-only tools bound to the active PostgreSQL session."""

    def get_fixture_details(match_id: int) -> dict[str, Any]:
        """Get fixture kickoff time (UTC), matchday, status, clubs, and data freshness."""
        fx = db.get(Fixture, match_id)
        if fx is None:
            return {"error": f"Fixture {match_id} not found"}
        return {
            "fixture_id": fx.id,
            "competition_season_id": fx.competition_season_id,
            "matchday": fx.matchday,
            "utc_kickoff": fx.utc_kickoff.isoformat(),
            "status": fx.status,
            "venue": fx.venue,
            "home_team": {"id": fx.home_team_id, "name": fx.home_team.name, "tla": fx.home_team.tla},
            "away_team": {"id": fx.away_team_id, "name": fx.away_team.name, "tla": fx.away_team.tla},
            "data_as_of": freshness.get("last_successful_refresh"),
        }

    def get_league_standings(competition_season_id: int) -> dict[str, Any]:
        """Get the latest verified league standings for the two clubs and league leaders."""
        rows = db.scalars(
            select(Standing)
            .where(Standing.competition_season_id == competition_season_id)
            .order_by(Standing.rank.asc())
        ).all()
        relevant = [
            {
                "team_id": r.team_id,
                "team": r.team.name,
                "rank": r.rank,
                "played": r.played,
                "won": r.won,
                "drawn": r.drawn,
                "lost": r.lost,
                "gf": r.gf,
                "ga": r.ga,
                "gd": r.gd,
                "points": r.points,
                "published_at": r.published_at.isoformat() if r.published_at else None,
            }
            for r in rows
            if r.team_id in (fixture.home_team_id, fixture.away_team_id) or r.rank <= 4
        ]
        return {"table_size": len(rows), "clubs": relevant}

    def get_team_recent_form_and_splits(team_id: int, limit: int = 5) -> dict[str, Any]:
        """Compute recent finished matches and full-season home/away splits from Postgres fixtures."""
        return compute_team_form_and_splits(
            db, team_id, fixture.competition_season_id, fixture.utc_kickoff, limit=limit
        )

    def get_head_to_head(home_team_id: int, away_team_id: int, limit: int = 5) -> dict[str, Any]:
        """Retrieve completed head-to-head fixtures between both clubs prior to kickoff."""
        meetings = compute_head_to_head(
            db, home_team_id, away_team_id, fixture.utc_kickoff, limit=limit
        )
        return {"meetings_found": len(meetings), "matches": meetings}

    def get_optional_team_stats(team_id: int) -> dict[str, Any]:
        """Retrieve optional StrikerAPI season team aggregates (shots, xG, possession, etc.)."""
        row = db.scalar(
            select(TeamStat).where(
                TeamStat.competition_season_id == fixture.competition_season_id,
                TeamStat.team_id == team_id,
            )
        )
        if row is None:
            return {
                "available": False,
                "team_id": team_id,
                "reason": "Optional StrikerAPI team statistics are unavailable for this club.",
            }
        return {
            "available": True,
            "provider": row.provider,
            "fetched_at": row.fetched_at.isoformat(),
            "metrics": row.metrics_json,
        }

    def get_player_availability(team_id: int) -> dict[str, Any]:
        """Check player injury/suspension status. Explicitly reports unverified when no injury feed exists."""
        return {
            "available": False,
            "team_id": team_id,
            "status": "UNVERIFIED",
            "reason": (
                "No live injury, suspension, or lineup feed is connected. "
                "Player availability could not be verified and recent appearances do not establish fitness."
            ),
        }

    return {
        "get_fixture_details": get_fixture_details,
        "get_league_standings": get_league_standings,
        "get_team_recent_form_and_splits": get_team_recent_form_and_splits,
        "get_head_to_head": get_head_to_head,
        "get_optional_team_stats": get_optional_team_stats,
        "get_player_availability": get_player_availability,
    }


def _build_post_match_tools(
    db: Session, fixture: Fixture, freshness: dict[str, Any], match_fact: MatchFact
):
    """Construct read-only Postgres tools for post-match review grounded in cached match facts."""

    def get_fixture_details(match_id: int) -> dict[str, Any]:
        """Get final fixture score, clubs, kickoff time, and competition metadata."""
        fx = db.get(Fixture, match_id)
        if fx is None:
            return {"error": f"Fixture {match_id} not found"}
        return {
            "fixture_id": fx.id,
            "competition_season_id": fx.competition_season_id,
            "matchday": fx.matchday,
            "utc_kickoff": fx.utc_kickoff.isoformat(),
            "status": fx.status,
            "home_score": fx.home_score,
            "away_score": fx.away_score,
            "venue": fx.venue or (match_fact.facts_json or {}).get("venue"),
            "home_team": {"id": fx.home_team_id, "name": fx.home_team.name, "tla": fx.home_team.tla},
            "away_team": {"id": fx.away_team_id, "name": fx.away_team.name, "tla": fx.away_team.tla},
            "data_as_of": freshness.get("last_successful_refresh"),
        }

    def get_post_match_boxscore_and_events(match_id: int) -> dict[str, Any]:
        """Retrieve cached post-match boxscore stats, goals/cards/sub timeline, and lineups from Postgres."""
        facts = match_fact.facts_json or {}
        return {
            "fixture_id": match_id,
            "provider": match_fact.provider,
            "fetched_at": match_fact.fetched_at.isoformat() if match_fact.fetched_at else None,
            "boxscore": facts.get("boxscore"),
            "key_events": facts.get("key_events"),
            "lineups": {
                side: {
                    "formation": (info or {}).get("formation"),
                    "starter_names": [p.get("name") for p in (info or {}).get("starters", [])],
                }
                for side, info in (facts.get("lineups") or {}).items()
            },
            "attendance": facts.get("attendance"),
        }

    def get_league_standings(competition_season_id: int) -> dict[str, Any]:
        """Get verified league table entries for both clubs and top 4."""
        rows = db.scalars(
            select(Standing)
            .where(Standing.competition_season_id == competition_season_id)
            .order_by(Standing.rank.asc())
        ).all()
        relevant = [
            {
                "team_id": r.team_id,
                "team": r.team.name,
                "rank": r.rank,
                "played": r.played,
                "points": r.points,
                "gd": r.gd,
            }
            for r in rows
            if r.team_id in (fixture.home_team_id, fixture.away_team_id) or r.rank <= 4
        ]
        return {"table_size": len(rows), "clubs": relevant}

    def get_saved_pre_match_outlook(match_id: int) -> dict[str, Any]:
        """Check whether a pre-match outlook existed before kickoff for post-match comparison."""
        prior = db.scalar(
            select(MatchReport)
            .where(
                MatchReport.fixture_id == match_id,
                MatchReport.report_type == "PRE_MATCH",
            )
            .order_by(MatchReport.generated_at.desc())
            .limit(1)
        )
        if prior is None:
            return {"available": False, "reason": "No pre-match outlook was saved before kickoff."}
        rep = prior.report_json or {}
        return {
            "available": True,
            "generated_at": prior.generated_at.isoformat() if prior.generated_at else None,
            "predicted_outcome": rep.get("predicted_outcome"),
            "scoreline_lean": rep.get("scoreline_lean"),
            "qualitative_confidence": rep.get("qualitative_confidence"),
        }

    return {
        "get_fixture_details": get_fixture_details,
        "get_post_match_boxscore_and_events": get_post_match_boxscore_and_events,
        "get_league_standings": get_league_standings,
        "get_saved_pre_match_outlook": get_saved_pre_match_outlook,
    }


def _post_match_system_prompt(fixture: Fixture) -> str:
    return (
        "You are a disciplined Premier League post-match tactical analyst.\n"
        f"Review finished fixture_id={fixture.id}: {fixture.home_team.name} {fixture.home_score} - "
        f"{fixture.away_score} {fixture.away_team.name}.\n\n"
        "RULES:\n"
        "1. Retrieve all match evidence exclusively via the provided read-only database tools.\n"
        "2. Ground every minute, goalscorer, own goal, penalty, card, substitution, formation, and stat "
        "strictly in get_post_match_boxscore_and_events.\n"
        "3. Never invent goals, xG numbers, or events not returned by the tools.\n"
        "4. If per-match xG is absent from boxscore stats, explicitly note that in caveats_and_gaps."
    )


def _verify_minimum_evidence(db: Session, fixture: Fixture) -> None:
    standings_count = len(
        db.scalars(
            select(Standing.id).where(
                Standing.competition_season_id == fixture.competition_season_id,
                Standing.team_id.in_([fixture.home_team_id, fixture.away_team_id]),
            )
        ).all()
    )
    if standings_count < 2:
        raise InsufficientEvidenceError(
            "Verified standings for both clubs are missing. Run primary ingestion first."
        )

    home_form = compute_team_form_and_splits(
        db, fixture.home_team_id, fixture.competition_season_id, fixture.utc_kickoff, limit=5
    )
    away_form = compute_team_form_and_splits(
        db, fixture.away_team_id, fixture.competition_season_id, fixture.utc_kickoff, limit=5
    )
    if home_form["completed_total"] == 0 and away_form["completed_total"] == 0:
        raise InsufficientEvidenceError(
            "No completed match history exists yet for either club to ground tactical analysis."
        )


def _system_prompt(fixture: Fixture) -> str:
    return (
        "You are TactiqAI, a disciplined Premier League pre-match football analyst.\n"
        f"Analyze fixture_id={fixture.id}: {fixture.home_team.name} (team_id={fixture.home_team_id}) "
        f"vs {fixture.away_team.name} (team_id={fixture.away_team_id}), "
        f"competition_season_id={fixture.competition_season_id}.\n\n"
        "RULES:\n"
        "1. Retrieve all evidence exclusively via the provided read-only database tools before deciding.\n"
        "2. Do NOT invent numeric win percentages or Poisson probabilities; use qualitative_confidence (LOW, MEDIUM, HIGH).\n"
        "3. Cite concrete tool outputs in supporting_evidence with their timestamps.\n"
        "4. Explicitly document any missing or unverified data in caveats_and_gaps "
        "(including unverified player injury/suspension status if get_player_availability returns UNVERIFIED, "
        "or missing StrikerAPI stats if unavailable)."
    )


def _run_gemini_structured_agent(
    *,
    tools_map: dict[str, Any],
    system_prompt: str,
    user_instruction: str,
    schema_cls: type[PreMatchReport] | type[PostMatchReport],
    required_tool_check: tuple[str, dict[str, Any]] | None = None,
) -> tuple[Any, list[dict[str, Any]], str] | None:
    if not settings.gemini_api_key:
        return None

    client = genai.Client(api_key=settings.gemini_api_key)
    tool_functions = list(tools_map.values())
    evidence_log: list[dict[str, Any]] = []
    prompt = f"{system_prompt}\n\n{user_instruction}"

    for model_name in ("gemini-2.5-flash", "gemini-3-flash-preview"):
        try:
            evidence_log.clear()
            contents: list[Any] = [prompt]

            for _ in range(8):
                resp = client.models.generate_content(
                    model=model_name,
                    contents=contents,
                    config=types.GenerateContentConfig(
                        tools=tool_functions,
                        automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
                        temperature=0.3,
                    ),
                )
                candidate_content = resp.candidates[0].content if resp.candidates else None
                if candidate_content is not None:
                    contents.append(candidate_content)

                fn_calls = resp.function_calls or []
                if not fn_calls:
                    break

                fn_response_parts = []
                for call in fn_calls:
                    fn_name = call.name
                    fn_args = dict(call.args or {})
                    fn = tools_map.get(fn_name)
                    result: Any = {"error": f"Unknown tool {fn_name}"} if fn is None else fn(**fn_args)
                    evidence_log.append({"tool": fn_name, "args": fn_args, "output": result})
                    fn_response_parts.append(
                        types.Part.from_function_response(name=fn_name, response={"result": result})
                    )
                contents.append(types.Content(role="user", parts=fn_response_parts))

            if required_tool_check is not None:
                req_name, req_args = required_tool_check
                if req_name not in {e["tool"] for e in evidence_log}:
                    evidence_log.append(
                        {"tool": req_name, "args": req_args, "output": tools_map[req_name](**req_args)}
                    )

            structure_prompt = (
                f"Synthesize the retrieved tool evidence below into the required {schema_cls.__name__} JSON. "
                "Do not invent facts or stats not present in the evidence.\n\n"
                f"EVIDENCE LOG:\n{json.dumps(evidence_log, indent=2, default=str)}"
            )
            structured = client.models.generate_content(
                model=model_name,
                contents=structure_prompt,
                config=types.GenerateContentConfig(
                    response_mime_type="application/json",
                    response_schema=schema_cls,
                    temperature=0.2,
                ),
            )
            report = schema_cls.model_validate_json(structured.text)
            return report, evidence_log, model_name
        except Exception as exc:
            print(f"[AI Agent] Gemini {model_name} unavailable: {exc}")
            continue

    return None


def _run_groq_structured_fallback(
    *,
    system_prompt: str,
    evidence_log: list[dict[str, Any]],
    schema_cls: type[PreMatchReport] | type[PostMatchReport],
) -> tuple[Any, list[dict[str, Any]], str] | None:
    if not settings.groq_api_key:
        return None

    schema_json = json.dumps(schema_cls.model_json_schema(), indent=2)
    user_prompt = f"""{system_prompt}

RETRIEVED POSTGRES TOOL EVIDENCE:
{json.dumps(evidence_log, indent=2, default=str)}

Return ONLY a valid JSON object matching this schema:
{schema_json}
"""

    for model_name in ("openai/gpt-oss-120b", "qwen/qwen3.8-27b", "openai/gpt-oss-20b"):
        try:
            resp = httpx.post(
                "https://api.groq.com/openai/v1/chat/completions",
                headers={"Authorization": f"Bearer {settings.groq_api_key}"},
                json={
                    "model": model_name,
                    "messages": [
                        {
                            "role": "system",
                            "content": "You are a disciplined football analyst. Output only valid JSON matching the schema.",
                        },
                        {"role": "user", "content": user_prompt},
                    ],
                    "response_format": {"type": "json_object"},
                    "temperature": 0.25,
                    "max_tokens": 4096,
                },
                timeout=35,
            )
            if resp.status_code != 200:
                print(f"[AI Agent] Groq {model_name} HTTP {resp.status_code}")
                continue
            raw_content = resp.json()["choices"][0]["message"]["content"]
            report = schema_cls.model_validate_json(raw_content)
            return report, evidence_log, f"groq:{model_name}"
        except Exception as exc:
            print(f"[AI Agent] Groq {model_name} failed: {exc}")
            continue

    return None


def _run_gemini_tool_agent(
    fixture: Fixture, tools_map: dict[str, Any]
) -> tuple[PreMatchReport, list[dict[str, Any]], str] | None:
    return _run_gemini_structured_agent(
        tools_map=tools_map,
        system_prompt=_system_prompt(fixture),
        user_instruction=(
            "Call the read-only tools to inspect fixture details, standings, recent form and home/away splits "
            "for both clubs, head-to-head history, optional team stats, and player availability. "
            "Once you have retrieved the evidence, summarize your grounded findings."
        ),
        schema_cls=PreMatchReport,
        required_tool_check=("get_player_availability", {"team_id": fixture.home_team_id}),
    )


def _run_groq_tool_fallback(
    fixture: Fixture, tools_map: dict[str, Any]
) -> tuple[PreMatchReport, list[dict[str, Any]], str] | None:
    evidence_log = [
        {
            "tool": "get_fixture_details",
            "args": {"match_id": fixture.id},
            "output": tools_map["get_fixture_details"](fixture.id),
        },
        {
            "tool": "get_league_standings",
            "args": {"competition_season_id": fixture.competition_season_id},
            "output": tools_map["get_league_standings"](fixture.competition_season_id),
        },
        {
            "tool": "get_team_recent_form_and_splits",
            "args": {"team_id": fixture.home_team_id, "limit": 5},
            "output": tools_map["get_team_recent_form_and_splits"](fixture.home_team_id, 5),
        },
        {
            "tool": "get_team_recent_form_and_splits",
            "args": {"team_id": fixture.away_team_id, "limit": 5},
            "output": tools_map["get_team_recent_form_and_splits"](fixture.away_team_id, 5),
        },
        {
            "tool": "get_head_to_head",
            "args": {"home_team_id": fixture.home_team_id, "away_team_id": fixture.away_team_id, "limit": 5},
            "output": tools_map["get_head_to_head"](fixture.home_team_id, fixture.away_team_id, 5),
        },
        {
            "tool": "get_optional_team_stats",
            "args": {"team_id": fixture.home_team_id},
            "output": tools_map["get_optional_team_stats"](fixture.home_team_id),
        },
        {
            "tool": "get_optional_team_stats",
            "args": {"team_id": fixture.away_team_id},
            "output": tools_map["get_optional_team_stats"](fixture.away_team_id),
        },
        {
            "tool": "get_player_availability",
            "args": {"team_id": fixture.home_team_id},
            "output": tools_map["get_player_availability"](fixture.home_team_id),
        },
    ]
    return _run_groq_structured_fallback(
        system_prompt=_system_prompt(fixture),
        evidence_log=evidence_log,
        schema_cls=PreMatchReport,
    )


def generate_pre_match_report(
    db: Session, match_id: int
) -> dict[str, Any]:
    fixture = db.get(Fixture, match_id)
    if fixture is None:
        raise ValueError(f"Fixture {match_id} not found.")

    _verify_minimum_evidence(db, fixture)

    freshness = get_season_freshness(db, code="PL", season_year=2026)
    fingerprint = compute_match_data_fingerprint(db, fixture)
    tools_map = _build_db_tools(db, fixture, freshness)

    result = _run_gemini_tool_agent(fixture, tools_map)
    if result is None:
        result = _run_groq_tool_fallback(fixture, tools_map)
    if result is None:
        raise PredictionEngineUnavailableError(
            "AI analysis providers are currently unavailable or rate-limited. Please retry."
        )

    report, evidence_log, model_used = result
    data_as_of_raw = freshness.get("last_successful_refresh")
    data_as_of = (
        datetime.fromisoformat(data_as_of_raw)
        if isinstance(data_as_of_raw, str)
        else datetime.now(timezone.utc)
    )

    return {
        "fixture_id": fixture.id,
        "report_type": "PRE_MATCH",
        "data_fingerprint": fingerprint,
        "model_used": model_used,
        "data_as_of": data_as_of,
        "report": report.model_dump(),
        "evidence": evidence_log,
    }


def generate_post_match_report(db: Session, match_id: int) -> dict[str, Any]:
    fixture = db.get(Fixture, match_id)
    if fixture is None:
        raise ValueError(f"Fixture {match_id} not found.")
    if fixture.status not in ("FINISHED", "AWARDED"):
        raise InsufficientEvidenceError("Post-match review is only available once the match has finished.")

    match_fact = db.scalar(select(MatchFact).where(MatchFact.fixture_id == fixture.id))
    if match_fact is None or not (match_fact.facts_json or {}):
        raise InsufficientEvidenceError(
            "Post-match box-score and key events data are unavailable for this match."
        )

    freshness = get_season_freshness(db, code="PL", season_year=2026)
    fingerprint = compute_match_data_fingerprint(db, fixture)
    tools_map = _build_post_match_tools(db, fixture, freshness, match_fact)
    sys_prompt = _post_match_system_prompt(fixture)

    result = _run_gemini_structured_agent(
        tools_map=tools_map,
        system_prompt=sys_prompt,
        user_instruction=(
            "Call the read-only tools to inspect fixture details, cached box-score & key events, "
            "league standings, and any saved pre-match outlook before summarizing how the match unfolded."
        ),
        schema_cls=PostMatchReport,
        required_tool_check=("get_post_match_boxscore_and_events", {"match_id": fixture.id}),
    )
    if result is None:
        evidence_log = [
            {
                "tool": "get_fixture_details",
                "args": {"match_id": fixture.id},
                "output": tools_map["get_fixture_details"](fixture.id),
            },
            {
                "tool": "get_post_match_boxscore_and_events",
                "args": {"match_id": fixture.id},
                "output": tools_map["get_post_match_boxscore_and_events"](fixture.id),
            },
            {
                "tool": "get_league_standings",
                "args": {"competition_season_id": fixture.competition_season_id},
                "output": tools_map["get_league_standings"](fixture.competition_season_id),
            },
            {
                "tool": "get_saved_pre_match_outlook",
                "args": {"match_id": fixture.id},
                "output": tools_map["get_saved_pre_match_outlook"](fixture.id),
            },
        ]
        result = _run_groq_structured_fallback(
            system_prompt=sys_prompt,
            evidence_log=evidence_log,
            schema_cls=PostMatchReport,
        )

    if result is None:
        raise PredictionEngineUnavailableError(
            "Post-match analysis providers are currently unavailable or rate-limited. Please retry."
        )

    report, evidence_log, model_used = result
    data_as_of = match_fact.fetched_at or datetime.now(timezone.utc)
    return {
        "fixture_id": fixture.id,
        "report_type": "POST_MATCH",
        "data_fingerprint": fingerprint,
        "model_used": model_used,
        "data_as_of": data_as_of,
        "report": report.model_dump(),
        "evidence": evidence_log,
    }
