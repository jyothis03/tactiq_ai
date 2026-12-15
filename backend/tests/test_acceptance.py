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
    MatchFact,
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
    ensure_head_to_head_cache,
    ensure_post_match_facts,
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

    def test_post_match_facts_and_post_match_review_flow(self) -> None:
        with self.SessionFactory() as s:
            publish_football_data(s, self.matches, self.standings)

        with self.SessionFactory() as s:
            finished_fx = s.scalar(
                select(Fixture).where(Fixture.status == "FINISHED").limit(1)
            )
            upcoming_fx = s.scalar(
                select(Fixture).where(Fixture.status == "TIMED").limit(1)
            )
            assert finished_fx is not None and upcoming_fx is not None
            fin_id = finished_fx.id
            up_id = upcoming_fx.id
            home_name = finished_fx.home_team.name
            away_name = finished_fx.away_team.name

        sample_summary = {
            "id": "401999777",
            "gameInfo": {"venue": {"fullName": "Emirates Stadium"}, "attendance": 60100},
            "boxscore": {
                "teams": [
                    {
                        "homeAway": "home",
                        "team": {"id": "359", "displayName": home_name},
                        "statistics": [
                            {"name": "possessionPct", "displayValue": "62.5"},
                            {"name": "totalShots", "displayValue": "16"},
                            {"name": "shotsOnTarget", "displayValue": "7"},
                            {"name": "wonCorners", "displayValue": "8"},
                            {"name": "accuratePasses", "displayValue": "510"},
                            {"name": "totalPasses", "displayValue": "580"},
                        ],
                    },
                    {
                        "homeAway": "away",
                        "team": {"id": "349", "displayName": away_name},
                        "statistics": [
                            {"name": "possessionPct", "displayValue": "37.5"},
                            {"name": "totalShots", "displayValue": "7"},
                            {"name": "shotsOnTarget", "displayValue": "2"},
                            {"name": "wonCorners", "displayValue": "3"},
                            {"name": "accuratePasses", "displayValue": "280"},
                            {"name": "totalPasses", "displayValue": "355"},
                        ],
                    },
                ]
            },
            "keyEvents": [
                {
                    "clock": {"displayValue": "24'"},
                    "type": {"text": "Goal"},
                    "scoringPlay": True,
                    "team": {"id": "359", "displayName": home_name},
                    "participants": [{"athlete": {"displayName": "Bukayo Saka"}}],
                    "text": "Goal! 1-0",
                }
            ],
            "rosters": [
                {
                    "homeAway": "home",
                    "formation": "4-3-3",
                    "roster": [
                        {"starter": True, "jersey": "7", "position": {"abbreviation": "RW"}, "athlete": {"displayName": "Bukayo Saka"}},
                    ],
                },
                {
                    "homeAway": "away",
                    "formation": "4-2-3-1",
                    "roster": [
                        {"starter": True, "jersey": "1", "position": {"abbreviation": "GK"}, "athlete": {"displayName": "Mark Travers"}},
                    ],
                },
            ],
        }

        with self.SessionFactory() as s:
            fx = s.get(Fixture, fin_id)
            fact = ensure_post_match_facts(s, fx, summary_override=sample_summary)
            self.assertIsNotNone(fact)
            self.assertEqual(fact.facts_json["boxscore"]["home"]["possession_pct"], 62.5)
            self.assertEqual(fact.facts_json["boxscore"]["home"]["pass_accuracy_pct"], 87.9)
            self.assertEqual(len(fact.facts_json["key_events"]), 1)

            # Seed an earlier pre-match report on the same fixture to verify PRE_MATCH + POST_MATCH coexistence
            fp = compute_match_data_fingerprint(s, fx)
            s.add(
                MatchReport(
                    fixture_id=fin_id,
                    report_type="PRE_MATCH",
                    data_fingerprint="pre_kickoff_fp",
                    status="READY",
                    report_json={"predicted_outcome": "HOME_WIN", "scoreline_lean": "2-0", "qualitative_confidence": "MEDIUM", "confidence_rationale": "r", "tactical_reasoning": "t", "key_factors": ["f"], "supporting_evidence": [], "caveats_and_gaps": ["c"]},
                    evidence_json=[],
                    model_used="test",
                )
            )
            s.commit()

            detail = get_match_detail_payload(s, fin_id)
            self.assertFalse(detail["can_analyze"])
            self.assertTrue(detail["can_post_match_analyze"])
            self.assertIsNotNone(detail["match_facts"])
            self.assertIsNotNone(detail["saved_report"])
            self.assertIsNone(detail["post_match_report"])

            from fastapi import HTTPException
            from backend.app.api.predict import analyze_post_match

            with self.assertRaises(HTTPException) as ctx:
                analyze_post_match(up_id, force=False, db=s)
            self.assertEqual(ctx.exception.status_code, 409)

            mock_post = {
                "fixture_id": fin_id,
                "report_type": "POST_MATCH",
                "data_fingerprint": fp,
                "model_used": "test-mock",
                "data_as_of": datetime.now(timezone.utc),
                "report": {
                    "headline": "Home side control possession in clinical win",
                    "match_story": "Grounded post-match review.",
                    "turning_points": ["24': Bukayo Saka opener"],
                    "tactical_takeaways": ["62.5% possession and 16 shots"],
                    "pre_match_comparison": "Aligned with Home Win Lean",
                    "supporting_evidence": [],
                    "caveats_and_gaps": ["Per-match xG unavailable"],
                },
                "evidence": [],
            }
            with patch("backend.app.api.predict.generate_post_match_report", return_value=mock_post):
                res_post = analyze_post_match(fin_id, force=False, db=s)
                self.assertEqual(res_post["report_type"], "POST_MATCH")
                self.assertEqual(res_post["report"]["headline"], "Home side control possession in clinical win")

            detail_after = get_match_detail_payload(s, fin_id)
            self.assertIsNotNone(detail_after["post_match_report"])
            self.assertIsNotNone(detail_after["saved_report"])

    def test_head_to_head_historical_cache_and_merge(self) -> None:
        with self.SessionFactory() as s:
            publish_football_data(s, self.matches, self.standings)

        with self.SessionFactory() as s:
            upcoming_fx = s.scalar(
                select(Fixture).where(Fixture.status == "TIMED").limit(1)
            )
            assert upcoming_fx is not None
            fx_id = upcoming_fx.id
            h_name = upcoming_fx.home_team.short_name
            a_name = upcoming_fx.away_team.short_name

            mock_fd_h2h = {
                "matches": [
                    {
                        "id": 999001,
                        "utcDate": "2025-11-08T15:00:00Z",
                        "status": "FINISHED",
                        "matchday": 11,
                        "competition": {"name": "Premier League"},
                        "homeTeam": {"shortName": a_name},
                        "awayTeam": {"shortName": h_name},
                        "score": {"fullTime": {"home": 1, "away": 2}},
                    },
                    {
                        "id": 999002,
                        "utcDate": "2025-03-01T15:00:00Z",
                        "status": "FINISHED",
                        "matchday": 28,
                        "competition": {"name": "FA Cup"},
                        "homeTeam": {"shortName": h_name},
                        "awayTeam": {"shortName": a_name},
                        "score": {"fullTime": {"home": 3, "away": 1}},
                    },
                ]
            }
            ensure_head_to_head_cache(s, upcoming_fx, payload_override=mock_fd_h2h)
            detail = get_match_detail_payload(s, fx_id)
            self.assertGreaterEqual(len(detail["head_to_head"]), 2)
            self.assertEqual(detail["head_to_head"][0]["competition"], "Premier League")
            self.assertEqual(detail["head_to_head"][1]["competition"], "FA Cup")


if __name__ == "__main__":
    unittest.main(verbosity=2)
