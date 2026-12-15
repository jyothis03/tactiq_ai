# Tactiq — Premier League Match Analysis

A pre-match and post-match football analysis app for the 2026/27 Premier League.

- **Live App:** https://tactiq-pl.netlify.app
- **API:** https://tactiqai-worldcup-api.onrender.com

---

## Features

- **Fixtures & Matchday Browser**
  - Switch between **Upcoming**, **Results**, and full **Season** schedules with matchday pagination and a windowed matchday stepper (`1–38`).
  - Search by club or stadium, jump to any matchday, and view finished match scores alongside upcoming kickoffs.
  - Shows live scores during active games with a **2-hour live guard** (matches past 2 hours without full-time confirmation transition to `Awaiting FT` instead of staying stuck on `LIVE`).

- **League Standings**
  - Full 20-club Premier League table with Champions League, Europa League, and Relegation zone markers, goal difference, and 5-match form chips.
  - Clicking any club opens its full-season schedule.

- **Pre-Match Analysis (Before Kickoff)**
  - Dedicated shareable match pages (`/matches/:matchId`) showing league standings, 5-match form, home/away splits, recent fixtures, cross-season head-to-head history, and season stats comparison (`xG`, `xGA`, shots, possession, pass accuracy, clean sheets).
  - Saved **Pre-Match Outlooks** display immediately; missing reports are generated on demand via **Analyze match** (locked automatically once a match kicks off or finishes).

- **Post-Match Review (After Full Time)**
  - Completed fixtures display a **Match Events** timeline (goals, cards, substitutions), side-by-side **Match Stats** box score, starting **Lineups & Formations**, and an on-demand **Post-Match Review** summarizing turning points and tactical takeaways grounded strictly in match events and stats.

- **Pipeline Status (`/status`)**
  - Displays dataset counts, freshness timestamps, and the audit history of scheduled ingestion and pre-analysis runs.

---

## Technical Implementation

### Architecture
- **Frontend:** React 19, Vite 8, React Router, Tailwind CSS v4 (deployed on Netlify).
- **Backend API:** FastAPI + Uvicorn (deployed on Render).
- **Database:** Neon PostgreSQL with SQLAlchemy 2.0 (`psycopg` v3) and Alembic migrations.
- **Scheduled Pipelines:** GitHub Actions cron workflows running standalone Python CLI jobs directly against PostgreSQL.

### Data Providers & Ingestion
- **Football-Data.org (`sync-primary`):** Primary source for league fixtures, verified standings (`is_complete_table`), and cached cross-season head-to-head meetings (`head_to_head_cache`). Validates full payloads and publishes atomically under Postgres advisory locks (`pg_advisory_xact_lock`); failed or partial backups never overwrite verified standings.
- **ESPN Public Scoreboard & Summary (`sync-live` + lazy match facts):** Supplies live/FT scores during active kickoff windows (automatically polled on-demand with a 45s cooldown and lag-protected against delayed upstream updates) plus cached post-match box scores, key events, and starting lineups (`match_facts`).
- **StrikerAPI (`sync-stats`):** Optional season-level team aggregates (`xG`, shots, possession) synced twice weekly into `team_stats`.

### PostgreSQL Schema (`11` Tables)
- `competition_seasons`, `teams`, `team_provider_ids`, `fixtures`, `fixture_provider_ids` — stable app-owned club and match IDs decoupled from external provider IDs.
- `standings`, `team_stats` — latest verified league table and optional team aggregates.
- `match_facts`, `head_to_head_cache` — lazily fetched post-match box-score/timeline facts and cross-season head-to-head history.
- `match_reports` — persisted `PRE_MATCH` and `POST_MATCH` reports keyed by `(fixture_id, report_type, data_fingerprint)`.
- `ingestion_runs` — execution status, row counts, timestamps, and error summaries for every job run.

### Tool-Calling LLM Reports & Caching
- **Pre-Match & Post-Match Agents ([ai_service.py](backend/app/services/ai_service.py)):** Native Gemini function calling (`gemini-2.5-flash` / `gemini-3-flash-preview`) with Groq JSON fallback (`PreMatchReport` and `PostMatchReport` Pydantic schemas). All insights come strictly from read-only Postgres tools (standings, form & splits, H2H, optional season stats, and cached post-match facts).
- **Invalidation:** Each match computes a deterministic `SHA-256` fingerprint from kickoff time, status, scores, latest club results, standings run ID, and team stats run ID. Reports are cached in PostgreSQL and Redis (with in-memory fallback) and regenerate only when inputs change before kickoff.

### Scheduled Workflows (`.github/workflows/`)
- `sync-primary.yml` (`17 */6 * * *`) — Football-Data.org fixtures and standings sync.
- `sync-live.yml` (`7,22,37,52 * * * *`) — ESPN live scoreboard score sync (skips HTTP calls when no match is in an open kickoff window).
- `analyze-upcoming.yml` (`32 */6 * * *`) — Pre-generates outlooks for fixtures within 24 hours of kickoff.
- `sync-stats.yml` (`0 11 * * 1,4`) — StrikerAPI team statistics enrichment.

---

## Local Development

### Backend
```bash
pip install -r requirements.txt
alembic upgrade head

# Sync data & run local jobs
python -m backend.jobs.refresh sync-primary --season 2026
python -m backend.jobs.refresh sync-live --season 2026
python -m backend.jobs.refresh analyze-upcoming --season 2026

# Run API server
uvicorn backend.app.main:app --reload
```

### Frontend
```bash
cd frontend
npm install
npm run dev
```

### Tests & Build Verification
```bash
python -m unittest backend.tests.test_acceptance -v
cd frontend && npm run lint && npm run build
```
