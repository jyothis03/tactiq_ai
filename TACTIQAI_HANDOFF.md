# TactiqAI rebuild handoff

Planning paused on 15 December 2026. The application changes below have not been implemented. The last open decision was whether the first scheduled refresh should run locally for the interview demo or on a hosted scheduler.

## Goal

Rebuild the one-off World Cup app into a club football pre-match analysis app for the Aptly Labs final technical and HR interview. Start with the 2026/27 Premier League, subject to data coverage. The demo should show that a reliable ingestion job and a tool-enabled LLM can share the same football data. Aptly Labs’ Wolves case study informed the emphasis on scheduled refreshes, data quality, visible run status, and manual recovery. [Wolves Project Research](https://chatgpt.com/c/6b1fc441-3cbc-83ee-a6fc-217d8418a588) · [Aptly Labs case study](https://aptlylabs.com/case-study/sports-01/)

## Product decisions

1. The homepage opens directly to upcoming fixtures.
2. Selecting a fixture opens a dedicated, shareable match page. Before analysis, it shows fixture details, recent form, and standings.
3. Display a current saved report when one exists. A missing report is generated only when the visitor selects **Analyze match**.
4. The report gives a predicted outcome, tactical reasoning, and supporting data. One LLM agent chooses tools that retrieve the ingested football data. The user chose LLM analysis with tool calling and ruled out a separate Poisson or trained ML prediction model.
5. Generate a report from sufficient available evidence when optional data is missing, and name the gaps. Missing injury data, for example, means player availability could not be verified.

The proposed error flow keeps the match preview visible during generation and offers a retry on that page. The proposed report uses qualitative confidence, evidence, and caveats in place of the old numeric probability display. The report layout and source display still need design. [App flow brief](https://chatgpt.com/space/page_0044f130e2a08191a1334d208134a329)

## Agreed provider roles

| Provider | Role and verification needed |
| --- | --- |
| **Football-Data.org** | Primary source for league fixtures, completed results, and standings. Its published free tier includes the Premier League at 10 calls per minute, with delayed scores and schedules. Verify that the actual free key returns usable 2026/27 fixtures, completed matches, and a current table. Include the provider credit. [Coverage](https://www.football-data.org/coverage) · [Pricing](https://www.football-data.org/pricing) · [Attribution](https://www.football-data.org/client/register) |
| **StrikerAPI** | Optional team statistics such as shots and expected goals. `get_team_stats` can return league-wide aggregates for five credits. The published free allowance is 500 credits per month. Verify current-season coverage and team ID mapping. Recent appearances alone do not establish injuries. [Endpoint](https://strikerapi.com/docs/get-team-stats) · [Pricing](https://strikerapi.com/pricing) |
| **ESPN** | The selected manual backup source. The public scoreboard was available in a sampled response, but date-range completeness and permitted use for a scripted backup fetch remain unverified. Use it as a manual reference in the meantime and test the backup import with a permitted snapshot. An incomplete match feed must preserve the last verified standings. [Scoreboard](https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/scoreboard) · [Disney terms](https://disneytermsofuse.com/english/) |

FootballAPI.org was an earlier backup candidate. OpenFootball is useful for fixed test snapshots. The 2026/27 OpenFootball file had missing full-time scores for December fixtures and missed a published kickoff change, so it is unsuitable as the sole live source for form and standings. API-Football’s standard free tier excludes the current season under its published 2026 rules. [Provider comparison](https://chatgpt.com/space/page_11decb43da448191a56fc815f2574411)

## Proposed refresh and PostgreSQL design

- Run one Python refresh command outside FastAPI. Use it for the initial Football-Data.org import, manual retries, and scheduling. Two league-wide requests per run are expected before retries or pagination. The proposed interval is six hours, about eight requests a day.
- Run StrikerAPI enrichment independently, with two pulls per week proposed. That uses about 40–50 credits a month at five credits per pull. A failed enrichment run leaves the core data available.
- Trigger backup recovery manually. Validate the competition, season, team and fixture mapping, statuses, and covered dates before publishing updates. A partial backup can update validated fixture records while keeping the previous complete table. Keep serving the last successful data during a failed refresh.
- Give clubs and fixtures stable app-owned IDs. Map provider IDs to those records so a kickoff change or provider switch keeps the match URL stable. Keep UTC kickoff times, explicit match status, and nullable scores. A completed 0–0 is distinct from an unknown result.
- Validate complete primary payloads before publishing. Upsert fixtures and publish the verified table and successful run record in one transaction. Serialize overlapping writes for the same competition and season. Record failed runs separately and show freshness based on the last successful refresh.
- FastAPI and Gemini tools read PostgreSQL. Compute recent form and home and away splits from completed fixtures. Fixture freshness and analysis generation time should remain distinct.

| Proposed table | Purpose |
| --- | --- |
| `competition_seasons`, `teams` | Competition and season scope, plus stable club identities. |
| `team_provider_ids`, `fixture_provider_ids` | Unique provider IDs mapped to internal club and fixture IDs. |
| `fixtures` | Clubs, season, kickoff, status, nullable full-time scores, and source run. |
| `standings` | Latest complete published table per season, with rank, played, points, goal difference, and source run. |
| `team_stats` | Optional team aggregates by season, provider, and stats window, with source freshness. |
| `ingestion_runs` | Provider, job and season, start and finish times, status, row counts, and concise error details. |

[Refresh jobs and PostgreSQL brief](https://chatgpt.com/space/page_4af143b4c5208191822fe6e734b23661)

## Current checkout and reuse

- `backend/app/services/data_service.py` reads local World Cup JSON. `backend/app/api/predict.py` serves the fixture and prediction routes. `backend/app/services/ai_service.py` contains the existing Gemini research and structured response flow, with a fallback. Reuse the FastAPI and structured-response pieces where they fit the new design.
- `frontend/src/App.jsx` routes to the World Cup landing, matches, groups, and venues pages. `frontend/src/pages/MatchesPage.jsx` and `frontend/src/components/PredictionOverlay.jsx` provide the existing match cards and report experience. The club rebuild needs a dedicated match route and the new report layout.
- Current Redis and browser caches are keyed by match ID. Refreshing source data alone will leave an existing report cached. Plan report persistence and invalidation using relevant data changes, with care for the existing in-memory fallback.
- `render.yaml` targets a free Uvicorn web service. The repo has no PostgreSQL or scheduler setup. On the last check, `requirements.txt` had an existing working-tree modification. Preserve it and recheck the diff before making changes.

## Decisions and checks still pending

1. **Scheduler and hosting.** Choose local scheduling for the interview demo or a hosted scheduler with shared PostgreSQL. Confirm cadence and freshness targets. Local first was recommended, but the user did not choose. A hosted job should run independently of Render web-service sleep. [Render free services](https://render.com/docs/free) · [Render cron jobs](https://render.com/docs/cronjobs)
2. **Provider verification.** Confirm the actual 2026/27 API key responses and map teams across providers. Confirm ESPN’s permitted use and date-range coverage before enabling direct backup requests. Keep a permitted snapshot for a repeatable recovery demo.
3. **Database implementation.** Choose the PostgreSQL host, migration approach, and precise validation criteria. Plan stable identities and overlap protection for manual and scheduled runs before applying writes.
4. **Analysis module.** Choose native Gemini function calling or LangChain. Candidate read-only tools include fixture details, recent form, standings, head-to-head, home and away splits, and optional team stats. Decide the first tool set, minimum evidence to generate a report, structured response, evidence references, storage, and when a saved report expires or needs regeneration.
5. **Frontend details.** Confirm analysis loading and retry states, what a new visitor sees when no valid fixture import exists, and how to show stale or missing data. The user-facing route and click-to-analyze behavior are settled.

## Demo acceptance checks

Import current-season data and open an upcoming fixture. Verify that fixture details, form, and standings appear before analysis starts. Generate a report on demand, verify its evidence and missing-data notice, and reopen the match to see the saved report. Rerun the import to prove it creates no duplicates. Verify that a changed kickoff keeps the same URL and that a failed or partial refresh preserves the last verified league table.
