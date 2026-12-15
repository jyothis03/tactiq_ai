"""Standalone CLI for scheduled and manual database refresh & analysis jobs.

Usage:
  python -m backend.jobs.refresh sync-primary [--season 2026]
  python -m backend.jobs.refresh sync-stats [--season 2026]
  python -m backend.jobs.refresh analyze-upcoming [--window-hours 24] [--max-matches 12]
  python -m backend.jobs.refresh recover-backup --file path/to/snapshot.json
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy.orm import sessionmaker

project_root = Path(__file__).resolve().parent.parent.parent
if str(project_root) not in sys.path:
    sys.path.insert(0, str(project_root))

from backend.app.db.session import make_engine
from backend.jobs.ingestion import (
    fetch_and_sync_espn_live,
    fetch_and_sync_primary,
    fetch_and_sync_stats,
    record_failed_run,
    recover_backup_snapshot,
    run_upcoming_analysis_job,
)


def main() -> int:
    parser = argparse.ArgumentParser(description="TactiqAI Football Data Refresh & Analysis CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    p_primary = sub.add_parser("sync-primary", help="Sync fixtures and standings from Football-Data.org")
    p_primary.add_argument("--season", type=int, default=2026)

    p_live = sub.add_parser("sync-live", help="Sync live and recently completed scores from ESPN scoreboard")
    p_live.add_argument("--season", type=int, default=2026)
    p_live.add_argument("--force", action="store_true", help="Fetch ESPN even if no open kickoff window exists")

    p_stats = sub.add_parser("sync-stats", help="Sync optional team stats from StrikerAPI")
    p_stats.add_argument("--season", type=int, default=2026)

    p_analyze = sub.add_parser(
        "analyze-upcoming",
        help="Pre-generate AI reports for matches kicking off within the next N hours",
    )
    p_analyze.add_argument("--season", type=int, default=2026)
    p_analyze.add_argument("--window-hours", type=int, default=24)
    p_analyze.add_argument("--max-matches", type=int, default=12)
    p_analyze.add_argument("--delay-seconds", type=float, default=1.5)

    p_backup = sub.add_parser("recover-backup", help="Manually recover fixtures from a validated JSON snapshot")
    p_backup.add_argument("--file", required=True, help="Path to backup snapshot JSON")
    p_backup.add_argument("--season", type=int, default=2026)

    args = parser.parse_args()
    engine = make_engine(direct=True)
    session_factory = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)

    if args.command == "sync-primary":
        result = fetch_and_sync_primary(session_factory, season=args.season)
        print(json.dumps(result, indent=2))
        return 0

    if args.command == "sync-live":
        result = fetch_and_sync_espn_live(session_factory, season=args.season, record_noop=True, force=args.force)
        print(json.dumps(result, indent=2))
        return 0

    if args.command == "sync-stats":
        result = fetch_and_sync_stats(session_factory, season=args.season)
        print(json.dumps(result, indent=2))
        return 0

    if args.command == "analyze-upcoming":
        result = run_upcoming_analysis_job(
            session_factory,
            window_hours=args.window_hours,
            max_matches=args.max_matches,
            delay_seconds=args.delay_seconds,
            season_year=args.season,
        )
        print(json.dumps(result, indent=2))
        return 0 if result["status"] != "FAILED" else 1

    if args.command == "recover-backup":
        path = Path(args.file)
        try:
            with session_factory() as session:
                result = recover_backup_snapshot(
                    session,
                    path,
                    expected_code="PL",
                    expected_season=args.season,
                )
            print(json.dumps(result, indent=2))
            return 0
        except Exception as exc:
            record_failed_run(
                session_factory,
                provider="manual_backup",
                job_name="recover-backup",
                error_summary=str(exc),
                started_at=datetime.now(timezone.utc),
                code="PL",
                season_year=args.season,
            )
            raise

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
