"""Automated Phase 6 acceptance tests for ingestion, recovery, ID stability, and invalidation."""

from __future__ import annotations

import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from backend.app.db.models import (
    Fixture,
    IngestionRun,
    MatchReport,
    Standing,
    Team,
)
from backend.app.db.session import Base
from backend.app.services.football_service import (
    compute_match_data_fingerprint,
    get_match_detail_payload,
    is_fixture_live,
)
from backend.jobs.ingestion import (
    apply_espn_live_events,
    publish_football_data,
    record_failed_run,
    recover_backup_snapshot,
    run_upcoming_analysis_job,
)

SNAPSHOT_PATH = (
    Path(__file__).resolve().parent / "fixtures" / "pl_2026_snapshot.json"
)


class IngestionAcceptanceTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.SessionFactory = sessionmaker(
            bind=self.engine, autoflush=False, autocommit=False, expire_on_commit=False
        )
        raw = json.loads(SNAPSHOT_PATH.read_text(encoding="utf-8"))
        self.matches = raw["matches"]
        self.standings = raw["standings"]

    def tearDown(self) -> None:
        self.engine.dispose()

    def test_idempotent_reimport_and_zero_zero_semantics(self) -> None:
        with self.SessionFactory() as s:
            r1 = publish_football_data(s, self.matches, self.standings)
            self.assertEqual(r1["fixtures_upserted"], 380)
            self.assertEqual(r1["standings_rows"], 20)

        # Re-run identical import
        with self.SessionFactory() as s:
            publish_football_data(s, self.matches, self.standings)

        with self.SessionFactory() as s:
            self.assertEqual(len(s.scalars(select(Team)).all()), 20)
            self.assertEqual(len(s.scalars(select(Fixture)).all()), 380)
            self.assertEqual(len(s.scalars(select(Standing)).all()), 20)

            # Verify 0-0 FINISHED vs NULL TIMED
            zero_zero = s.scalars(
                select(Fixture).where(
                    Fixture.status == "FINISHED",
                    Fixture.home_score == 0,
                    Fixture.away_score == 0,
                )
            ).all()
            self.assertGreater(len(zero_zero), 0)

            timed = s.scalars(select(Fixture).where(Fixture.status == "TIMED")).all()
            self.assertTrue(all(fx.home_score is None and fx.away_score is None for fx in timed))

    def test_kickoff_change_keeps_stable_id_and_changes_fingerprint(self) -> None:
        with self.SessionFactory() as s:
            publish_football_data(s, self.matches, self.standings)

        with self.SessionFactory() as s:
            upcoming = s.scalar(
                select(Fixture).where(Fixture.status == "TIMED").limit(1)
            )
            assert upcoming is not None
            stable_id = upcoming.id
            fp_before = compute_match_data_fingerprint(s, upcoming)
            detail_before = get_match_detail_payload(s, stable_id)
            self.assertIsNotNone(detail_before)
            self.assertIsNotNone(detail_before["standings"]["home"])

        # Simulate rescheduled kickoff in provider feed
        modified = json.loads(json.dumps(self.matches))
        target_match = next(m for m in modified if m["status"] == "TIMED")
        target_match["utcDate"] = "2027-01-10T20:00:00Z"

        with self.SessionFactory() as s:
            publish_football_data(s, modified, self.standings)

        with self.SessionFactory() as s:
            reloaded = s.get(Fixture, stable_id)
            assert reloaded is not None
            self.assertEqual(reloaded.utc_kickoff.isoformat()[:19], "2027-01-10T20:00:00")
            fp_after = compute_match_data_fingerprint(s, reloaded)
            self.assertNotEqual(fp_before, fp_after)

    def test_failed_refresh_and_partial_backup_preserve_standings(self) -> None:
        with self.SessionFactory() as s:
            publish_football_data(s, self.matches, self.standings)

        # Simulate failed primary refresh (incomplete standings)
        with self.SessionFactory() as s:
            with self.assertRaises(ValueError):
                publish_football_data(s, self.matches, self.standings[:5])

        from datetime import datetime, timezone

        record_failed_run(
            self.SessionFactory,
            provider="football_data",
            job_name="sync-primary",
            error_summary="Expected 20 standings rows, got 5",
            started_at=datetime.now(timezone.utc),
        )

        # Apply partial manual backup (no standings included)
        sample_upcoming = next(m for m in self.matches if m["status"] == "TIMED")
        partial_snapshot = {
            "competition": "PL",
            "season": 2026,
            "matches": [
                {
                    "id": sample_upcoming["id"],
                    "matchday": sample_upcoming["matchday"],
                    "utcDate": "2027-02-01T19:45:00Z",
                    "status": "POSTPONED",
                    "homeTeam": {"name": sample_upcoming["homeTeam"]["name"]},
                    "awayTeam": {"name": sample_upcoming["awayTeam"]["name"]},
                    "score": {"fullTime": {"home": None, "away": None}},
                }
            ],
        }

        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as tmp:
            json.dump(partial_snapshot, tmp)
            tmp_path = Path(tmp.name)

        try:
            with self.SessionFactory() as s:
                res = recover_backup_snapshot(s, tmp_path)
                self.assertEqual(res["status"], "PARTIAL")
                self.assertFalse(res["standings_replaced"])
                self.assertEqual(res["fixtures_updated"], 1)
        finally:
            tmp_path.unlink(missing_ok=True)

        with self.SessionFactory() as s:
            # All 20 verified standings rows remain intact!
            self.assertEqual(len(s.scalars(select(Standing)).all()), 20)
            runs = s.scalars(select(IngestionRun).order_by(IngestionRun.id.asc())).all()
            self.assertEqual([r.status for r in runs], ["SUCCESS", "FAILED", "PARTIAL"])

    def test_upcoming_analysis_job_24h_window_and_idempotency(self) -> None:
        with self.SessionFactory() as s:
            publish_football_data(s, self.matches, self.standings)

        with self.SessionFactory() as s:
            upcoming = s.scalars(
                select(Fixture)
                .where(Fixture.status == "TIMED")
                .order_by(Fixture.utc_kickoff.asc())
                .limit(2)
            ).all()
            self.assertEqual(len(upcoming), 2)
            in_window_fx, outside_fx = upcoming[0], upcoming[1]
            # Anchor simulated current time 6h before the first fixture and ensure second is >48h away
            sim_now = in_window_fx.utc_kickoff - timedelta(hours=6)
            if outside_fx.utc_kickoff <= sim_now + timedelta(hours=24):
                outside_fx.utc_kickoff = sim_now + timedelta(hours=48)
                s.commit()

        def _fake_generate(db, match_id):
            fx = db.get(Fixture, match_id)
            return {
                "fixture_id": match_id,
                "data_fingerprint": compute_match_data_fingerprint(db, fx),
                "model_used": "test-mock",
                "data_as_of": sim_now,
                "report": {
                    "predicted_outcome": "HOME_WIN",
                    "scoreline_lean": "2-1",
                    "qualitative_confidence": "MEDIUM",
                    "confidence_rationale": "Mocked test rationale",
                    "tactical_reasoning": "Mocked tactical reasoning",
                    "key_factors": ["Home form"],
                    "supporting_evidence": [],
                    "caveats_and_gaps": ["Player availability unverified"],
                },
                "evidence": [],
            }

        with patch("backend.jobs.ingestion.generate_pre_match_report", side_effect=_fake_generate):
            first = run_upcoming_analysis_job(
                self.SessionFactory,
                window_hours=24,
                delay_seconds=0,
                now_utc=sim_now,
            )
            self.assertEqual(first["status"], "SUCCESS")
            self.assertEqual(first["candidates_in_window"], 1)
            self.assertEqual(first["reports_generated"], 1)
            self.assertEqual(first["skipped_already_current"], 0)

            # Second run within the same fingerprint skips already-analyzed match
            second = run_upcoming_analysis_job(
                self.SessionFactory,
                window_hours=24,
                delay_seconds=0,
                now_utc=sim_now,
            )
            self.assertEqual(second["status"], "SUCCESS")
            self.assertEqual(second["reports_generated"], 0)
            self.assertEqual(second["skipped_already_current"], 1)

            # Move kickoff inside window -> fingerprint changes -> regenerates automatically
            with self.SessionFactory() as s:
                fx = s.get(Fixture, in_window_fx.id)
                fx.utc_kickoff = fx.utc_kickoff + timedelta(hours=2)
                s.commit()

            third = run_upcoming_analysis_job(
                self.SessionFactory,
                window_hours=24,
                delay_seconds=0,
                now_utc=sim_now,
            )
            self.assertEqual(third["reports_generated"], 1)
            with self.SessionFactory() as s:
                self.assertEqual(len(s.scalars(select(MatchReport)).all()), 2)

    def test_espn_live_scores_and_two_hour_live_guard(self) -> None:
        with self.SessionFactory() as s:
            publish_football_data(s, self.matches, self.standings)

        with self.SessionFactory() as s:
            target = s.scalar(
                select(Fixture)
                .where(Fixture.status == "TIMED")
                .order_by(Fixture.utc_kickoff.asc())
                .limit(1)
            )
            self.assertIsNotNone(target)
            target_id = target.id
            ko = target.utc_kickoff
            home_name = target.home_team.name
            away_name = target.away_team.name

        # 1) ESPN pushes live 1-0 score while Football-Data still lags
        live_event = [
            {
                "id": "401999001",
                "date": ko.isoformat(),
                "status": {"type": {"name": "STATUS_IN_PROGRESS", "state": "in", "completed": False}},
                "competitions": [
                    {
                        "competitors": [
                            {"homeAway": "home", "score": "1", "team": {"id": "9001", "displayName": home_name}},
                            {"homeAway": "away", "score": "0", "team": {"id": "9002", "displayName": away_name}},
                        ]
                    }
                ],
            }
        ]
        with self.SessionFactory() as s:
            res = apply_espn_live_events(s, live_event, record_noop=True)
            self.assertEqual(res["fixtures_updated"], 1)

        with self.SessionFactory() as s:
            fx = s.get(Fixture, target_id)
            self.assertEqual(fx.status, "IN_PLAY")
            self.assertEqual((fx.home_score, fx.away_score), (1, 0))
            # 2-hour live guard: True at +1h, False at +2h05m
            self.assertTrue(is_fixture_live(fx, now_utc=ko + timedelta(hours=1)))
            self.assertFalse(is_fixture_live(fx, now_utc=ko + timedelta(hours=2, minutes=5)))

        # 2) ESPN pushes final 2-0 score, then lagged Football-Data re-import must NOT erase it
        ft_event = [
            {
                "id": "401999001",
                "date": ko.isoformat(),
                "status": {"type": {"name": "STATUS_FULL_TIME", "state": "post", "completed": True}},
                "competitions": [
                    {
                        "competitors": [
                            {"homeAway": "home", "score": "2", "team": {"id": "9001", "displayName": home_name}},
                            {"homeAway": "away", "score": "0", "team": {"id": "9002", "displayName": away_name}},
                        ]
                    }
                ],
            }
        ]
        with self.SessionFactory() as s:
            res_ft = apply_espn_live_events(s, ft_event, record_noop=True)
            self.assertEqual(res_ft["fixtures_updated"], 1)

        with self.SessionFactory() as s:
            publish_football_data(s, self.matches, self.standings)

        with self.SessionFactory() as s:
            fx = s.get(Fixture, target_id)
            self.assertEqual(fx.status, "FINISHED")
            self.assertEqual((fx.home_score, fx.away_score), (2, 0))
            self.assertFalse(is_fixture_live(fx, now_utc=ko + timedelta(hours=1)))
            detail_fin = get_match_detail_payload(s, target_id)
            self.assertFalse(detail_fin["can_analyze"])

            from fastapi import HTTPException
            from backend.app.api.predict import analyze_match

            with self.assertRaises(HTTPException) as ctx:
                analyze_match(target_id, force=False, db=s)
            self.assertEqual(ctx.exception.status_code, 409)


if __name__ == "__main__":
    unittest.main(verbosity=2)
