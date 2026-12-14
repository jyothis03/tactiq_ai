"""Phase 1 provider & Neon verification script.

Verifies live 2026/27 Premier League coverage across:
1. Football-Data.org (matches + standings)
2. StrikerAPI (league-wide get_team_stats)
3. Neon PostgreSQL connectivity
And writes a sanitized reference snapshot for Phase 2/3 tests & recovery demos.
"""

from __future__ import annotations

import json
import re
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx
import psycopg

project_root = Path(__file__).resolve().parent.parent.parent
sys.path.append(str(project_root))

from backend.app.core.config import settings

FOOTBALL_DATA_BASE = "https://api.football-data.org/v4"
STRIKER_STATS_URL = "https://mcp.strikerapi.com/v1/get_team_stats"
SNAPSHOT_PATH = project_root / "backend" / "tests" / "fixtures" / "pl_2026_snapshot.json"


def _normalize_name(name: str) -> str:
    cleaned = re.sub(r"\b(fc|afc|cf)\b", "", name.lower())
    return re.sub(r"[^a-z0-9]+", " ", cleaned).strip()


def fetch_football_data(season: int = 2026) -> tuple[dict[str, Any], dict[str, Any]]:
    if not settings.football_data_api_key:
        raise RuntimeError("FOOTBALL_DATA_API_KEY is missing in .env")

    headers = {"X-Auth-Token": settings.football_data_api_key}
    with httpx.Client(timeout=20) as client:
        matches_resp = client.get(
            f"{FOOTBALL_DATA_BASE}/competitions/PL/matches",
            params={"season": season},
            headers=headers,
        )
        matches_resp.raise_for_status()

        standings_resp = client.get(
            f"{FOOTBALL_DATA_BASE}/competitions/PL/standings",
            params={"season": season},
            headers=headers,
        )
        standings_resp.raise_for_status()

    return matches_resp.json(), standings_resp.json()


def fetch_striker_team_stats(season: int = 2026) -> dict[str, Any] | list[Any] | None:
    if not settings.striker_api_key:
        print("[StrikerAPI] STRIKER_API_KEY missing; skipping optional stats check.")
        return None

    headers = {
        "Content-Type": "application/json",
        "x-api-key": settings.striker_api_key,
    }
    payload = {"league": "soccer", "season": season}
    with httpx.Client(timeout=25) as client:
        resp = client.post(STRIKER_STATS_URL, headers=headers, json=payload)
        if resp.status_code != 200:
            print(f"[StrikerAPI] HTTP {resp.status_code}: {resp.text[:250]}")
            return None
        return resp.json()


def _extract_striker_rows(striker_payload: Any) -> list[dict[str, Any]]:
    if isinstance(striker_payload, list):
        return [r for r in striker_payload if isinstance(r, dict)]
    if isinstance(striker_payload, dict):
        # StrikerAPI /v1/get_team_stats nests teams under data.teams
        data_node = striker_payload.get("data")
        if isinstance(data_node, dict) and isinstance(data_node.get("teams"), list):
            return [r for r in data_node["teams"] if isinstance(r, dict)]
        for key in ("teams", "data", "results", "stats"):
            val = striker_payload.get(key)
            if isinstance(val, list):
                return [r for r in val if isinstance(r, dict)]
    return []


def build_team_mapping(
    standings_table: list[dict[str, Any]],
    striker_rows: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    striker_by_abbr: dict[str, dict[str, Any]] = {}
    striker_by_norm: dict[str, dict[str, Any]] = {}

    for row in striker_rows:
        abbr = str(row.get("abbrev") or row.get("abbreviation") or row.get("tla") or "").upper()
        name = str(
            row.get("display_name")
            or row.get("team_name")
            or row.get("team")
            or row.get("name")
            or ""
        )
        short_name = str(row.get("short_name") or "")
        if abbr:
            striker_by_abbr[abbr] = row
        if name:
            striker_by_norm[_normalize_name(name)] = row
        if short_name:
            striker_by_norm[_normalize_name(short_name)] = row

    mappings: list[dict[str, Any]] = []
    for entry in standings_table:
        team = entry.get("team", {})
        tla = str(team.get("tla") or "").upper()
        fd_name = str(team.get("name") or "")
        fd_short = str(team.get("shortName") or "")

        # Prefer normalized full/short name match first because TLAs can differ (e.g. MCI vs MNC)
        matched = (
            striker_by_norm.get(_normalize_name(fd_name))
            or striker_by_norm.get(_normalize_name(fd_short))
            or striker_by_abbr.get(tla)
        )

        mappings.append(
            {
                "football_data_id": team.get("id"),
                "name": fd_name,
                "short_name": fd_short,
                "tla": tla,
                "crest_url": team.get("crest"),
                "striker_match": (
                    {
                        "id": str(matched.get("team_id") or matched.get("id")),
                        "abbreviation": matched.get("abbrev") or matched.get("abbreviation"),
                        "name": matched.get("display_name")
                        or matched.get("team_name")
                        or matched.get("name"),
                    }
                    if matched
                    else None
                ),
            }
        )

    return mappings


def verify_neon_connection() -> str:
    if not settings.database_url:
        return "SKIPPED (DATABASE_URL not set)"
    with psycopg.connect(settings.database_url, connect_timeout=10) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT current_database(), version()")
            db_name, version = cur.fetchone()
            return f"OK ({db_name} | {version.split(',')[0]})"


def main() -> None:
    print("=== Phase 1 Provider & Database Verification ===")

    neon_status = verify_neon_connection()
    print(f"[Neon Postgres] {neon_status}")

    matches_payload, standings_payload = fetch_football_data(season=2026)
    matches = matches_payload.get("matches", [])
    standings_groups = standings_payload.get("standings", [])
    total_table = next(
        (s.get("table", []) for s in standings_groups if s.get("type") == "TOTAL"),
        standings_groups[0].get("table", []) if standings_groups else [],
    )

    status_counts = Counter(m.get("status") for m in matches)
    zero_zero_finished = sum(
        1
        for m in matches
        if m.get("status") == "FINISHED"
        and (m.get("score", {}).get("fullTime") or {}).get("home") == 0
        and (m.get("score", {}).get("fullTime") or {}).get("away") == 0
    )
    print(f"[Football-Data.org] Matches: {len(matches)} | Statuses: {dict(status_counts)}")
    print(f"[Football-Data.org] Standings rows: {len(total_table)} | Finished 0-0 draws: {zero_zero_finished}")
    if matches:
        sample = matches[0]
        print(
            "[Football-Data.org] Sample match:",
            {
                "id": sample.get("id"),
                "matchday": sample.get("matchday"),
                "utcDate": sample.get("utcDate"),
                "status": sample.get("status"),
                "home": sample.get("homeTeam", {}).get("name"),
                "away": sample.get("awayTeam", {}).get("name"),
                "fullTime": sample.get("score", {}).get("fullTime"),
            },
        )

    striker_payload = fetch_striker_team_stats(season=2026)
    striker_rows = _extract_striker_rows(striker_payload)
    print(f"[StrikerAPI] Extracted team stat rows: {len(striker_rows)}")
    if striker_rows:
        print(f"[StrikerAPI] Sample keys: {list(striker_rows[0].keys())[:15]}")

    team_mapping = build_team_mapping(total_table, striker_rows)
    mapped_count = sum(1 for m in team_mapping if m["striker_match"] is not None)
    unmapped = [m["name"] for m in team_mapping if m["striker_match"] is None]
    print(f"[Team Mapping] Mapped {mapped_count}/{len(team_mapping)} teams to StrikerAPI")
    if unmapped:
        print(f"[Team Mapping] Unmapped clubs: {unmapped}")

    SNAPSHOT_PATH.parent.mkdir(parents=True, exist_ok=True)
    snapshot = {
        "season": 2026,
        "competition": "PL",
        "fetched_at_utc": datetime.now(timezone.utc).isoformat(),
        "attribution": "Football data provided by the Football-Data.org API",
        "team_mapping": team_mapping,
        "standings": total_table,
        "matches": matches,
        "striker_stats": striker_rows,
    }
    SNAPSHOT_PATH.write_text(json.dumps(snapshot, indent=2), encoding="utf-8")
    print(f"[Snapshot] Saved sanitized verification snapshot to {SNAPSHOT_PATH.relative_to(project_root)}")


if __name__ == "__main__":
    main()
