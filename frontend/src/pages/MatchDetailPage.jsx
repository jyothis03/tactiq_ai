import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { motion } from 'motion/react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Database,
  Loader2,
  RefreshCw,
  Share2,
  ShieldAlert,
  Sparkles,
  Swords,
} from 'lucide-react';
import { analyzeMatch, fetchMatchDetail } from '../services/api';
import { TeamCrest } from '../components/ui/TeamCrest';
import { BorderBeam } from '../components/ui/BorderBeam';

const OUTCOME_LABEL = {
  HOME_WIN: 'Home Win Lean',
  DRAW: 'Draw Lean',
  AWAY_WIN: 'Away Win Lean',
};

const CONFIDENCE_STYLE = {
  HIGH: 'border-amber-300/40 bg-amber-300/15 text-amber-200',
  MEDIUM: 'border-sky-400/35 bg-sky-400/15 text-sky-200',
  LOW: 'border-zinc-500/35 bg-zinc-500/15 text-zinc-300',
};

const FormStrip = ({ letters = [] }) => {
  if (!letters.length) return <span className="text-xs text-zinc-500">No recent results</span>;
  return (
    <div className="flex items-center gap-1.5">
      {letters.map((res, idx) => {
        const cls =
          res === 'W'
            ? 'border-emerald-400/35 bg-emerald-400/10 text-emerald-300'
            : res === 'D'
              ? 'border-zinc-500/35 bg-zinc-500/15 text-zinc-300'
              : 'border-rose-400/35 bg-rose-400/10 text-rose-300';
        return (
          <span
            key={idx}
            className={`flex h-6 w-6 items-center justify-center rounded-md border font-mono text-xs font-bold ${cls}`}
          >
            {res}
          </span>
        );
      })}
    </div>
  );
};

export const MatchDetailPage = () => {
  const { matchId } = useParams();
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);

  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState(null);
  const [copied, setCopied] = useState(false);

  const loadDetail = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetchMatchDetail(matchId);
      setDetail(res);
    } catch (err) {
      setLoadError(err.message || 'Unable to load match.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    fetchMatchDetail(matchId)
      .then((res) => {
        if (cancelled) return;
        setDetail(res);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err.message || 'Unable to load match.');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [matchId]);

  const handleAnalyze = async (force = false) => {
    setAnalyzing(true);
    setAnalyzeError(null);
    try {
      const reportPayload = await analyzeMatch(matchId, force);
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              saved_report: reportPayload,
              stale_report_exists: false,
            }
          : prev
      );
    } catch (err) {
      setAnalyzeError(err.message || 'Failed to generate pre-match report.');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleShare = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-5xl space-y-4 px-4 py-8 sm:px-6">
        <div className="h-44 animate-pulse rounded-2xl border border-white/10 bg-zinc-900/60" />
        <div className="h-64 animate-pulse rounded-2xl border border-white/10 bg-zinc-900/60" />
      </div>
    );
  }

  if (loadError || !detail) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center">
        <div className="rounded-2xl border border-rose-500/30 bg-zinc-900/90 p-8">
          <AlertCircle className="mx-auto mb-3 h-8 w-8 text-rose-400" />
          <h2 className="font-display text-lg font-bold text-white">Match Unavailable</h2>
          <p className="mt-1.5 text-sm text-zinc-400">{loadError || 'Fixture not found.'}</p>
          <div className="mt-5 flex justify-center gap-3">
            <button
              type="button"
              onClick={loadDetail}
              className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Retry
            </button>
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 px-4 py-2 text-xs font-semibold text-zinc-200"
            >
              Back to Fixtures
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const { fixture, standings, form_and_splits, head_to_head, team_stats, freshness, saved_report } =
    detail;
  const ko = new Date(fixture.utc_kickoff);
  const report = saved_report?.report;

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-8 pb-20 sm:px-6">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 transition-colors hover:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Fixtures
        </Link>

        <div className="flex items-center gap-2">
          {freshness?.last_successful_refresh && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-zinc-900/80 px-3 py-1 font-mono text-[11px] text-zinc-400">
              <Clock className="h-3 w-3 text-amber-300" />
              Data as of {new Date(freshness.last_successful_refresh).toLocaleString()}
            </span>
          )}
          <button
            type="button"
            onClick={handleShare}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-white/10 bg-zinc-900/80 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-white/25"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Share2 className="h-3.5 w-3.5" />}
            {copied ? 'Link Copied' : 'Share Match'}
          </button>
        </div>
      </div>

      {/* Hero Matchup Card (always visible before, during, and after analysis) */}
      <div className="relative overflow-hidden rounded-2xl border border-white/10 bg-zinc-900/75 p-6 backdrop-blur-xl">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
          <div className="flex items-center gap-2">
            <span className="font-mono font-semibold text-amber-300">
              {fixture.competition_name} • Matchday {fixture.matchday ?? '-'}
            </span>
            <span className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] text-zinc-300">
              {fixture.status}
            </span>
          </div>
          <div className="flex items-center gap-1.5 font-mono">
            <Calendar className="h-3.5 w-3.5 text-amber-300" />
            <span>{ko.toLocaleString()}</span>
            <span className="text-zinc-600">|</span>
            <span className="text-zinc-500">UTC {ko.toISOString().slice(11, 16)}Z</span>
          </div>
        </div>

        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-4 sm:gap-8">
          <div className="flex flex-col items-center gap-2.5 text-center sm:flex-row sm:text-left">
            <TeamCrest team={fixture.home_team} size="lg" />
            <div>
              <h1 className="font-display text-xl font-bold text-white sm:text-2xl">
                {fixture.home_team.name}
              </h1>
              <p className="mt-0.5 font-mono text-xs text-zinc-400">
                {standings.home ? `Rank #${standings.home.rank} • ${standings.home.points} pts` : 'Unranked'}
              </p>
            </div>
          </div>

          <div className="flex flex-col items-center">
            {fixture.status === 'FINISHED' && fixture.home_score !== null ? (
              <div className="rounded-xl border border-white/15 bg-zinc-950/90 px-4 py-2 font-mono text-3xl font-bold text-white">
                {fixture.home_score} - {fixture.away_score}
              </div>
            ) : (
              <div className="rounded-xl border border-amber-300/25 bg-amber-300/10 px-4 py-2 font-mono text-sm font-bold text-amber-200">
                PRE-MATCH
              </div>
            )}
          </div>

          <div className="flex flex-col-reverse items-center gap-2.5 text-center sm:flex-row sm:justify-end sm:text-right">
            <div>
              <h1 className="font-display text-xl font-bold text-white sm:text-2xl">
                {fixture.away_team.name}
              </h1>
              <p className="mt-0.5 font-mono text-xs text-zinc-400">
                {standings.away ? `Rank #${standings.away.rank} • ${standings.away.points} pts` : 'Unranked'}
              </p>
            </div>
            <TeamCrest team={fixture.away_team} size="lg" />
          </div>
        </div>
      </div>

      {/* Analysis Action / Saved Report Section */}
      <section className="relative overflow-hidden rounded-2xl border border-white/10 bg-zinc-900/75 p-6">
        {saved_report && <BorderBeam size={200} duration={9} />}

        <div className="relative z-10">
          {!saved_report && !analyzing && (
            <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
              <div>
                <h2 className="font-display text-lg font-bold text-white">
                  AI Pre-Match Tactical Report
                </h2>
                <p className="mt-1 text-sm text-zinc-400">
                  {detail.stale_report_exists
                    ? 'Fixture or standings data refreshed since the last analysis. Generate an updated report on demand.'
                    : 'No saved report for the current match data. Run the tool-calling analyst to generate a grounded prediction.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleAnalyze(detail.stale_report_exists)}
                className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-xl bg-zinc-100 px-5 py-2.5 font-display text-sm font-bold text-zinc-950 transition-colors hover:bg-white"
              >
                <Sparkles className="h-4 w-4 text-amber-600" />
                Analyze match
              </button>
            </div>
          )}

          {analyzing && (
            <div className="flex flex-col items-center justify-center py-6 text-center">
              <Loader2 className="mb-3 h-7 w-7 animate-spin text-amber-300" />
              <h3 className="font-display text-base font-bold text-white">
                Analyzing match with PostgreSQL tools...
              </h3>
              <p className="mt-1 max-w-md text-xs text-zinc-400">
                Querying standings, recent form splits, head-to-head history, optional team stats,
                and availability checks before synthesizing the report.
              </p>
            </div>
          )}

          {analyzeError && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/35 bg-rose-950/35 px-4 py-3 text-sm text-rose-200">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
                <span>{analyzeError}</span>
              </div>
              <button
                type="button"
                onClick={() => handleAnalyze(false)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-rose-400/35 bg-rose-400/15 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-400/25"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Retry Analysis
              </button>
            </div>
          )}

          {saved_report && report && !analyzing && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              className="space-y-6"
            >
              {/* Report Header */}
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/10 pb-5">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full border border-amber-300/30 bg-amber-300/10 px-3 py-1 font-mono text-xs font-bold text-amber-200">
                      {OUTCOME_LABEL[report.predicted_outcome] || report.predicted_outcome}
                    </span>
                    <span className="rounded-full border border-white/15 bg-zinc-950 px-3 py-1 font-mono text-xs font-semibold text-white">
                      Scoreline lean: {report.scoreline_lean}
                    </span>
                    <span
                      className={`rounded-full border px-3 py-1 font-mono text-xs font-semibold ${
                        CONFIDENCE_STYLE[report.qualitative_confidence] || CONFIDENCE_STYLE.MEDIUM
                      }`}
                    >
                      Confidence: {report.qualitative_confidence}
                    </span>
                  </div>
                  <p className="mt-2.5 text-sm text-zinc-300">{report.confidence_rationale}</p>
                </div>

                <div className="flex flex-col items-start gap-1.5 text-right sm:items-end">
                  <button
                    type="button"
                    onClick={() => handleAnalyze(true)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-zinc-300 hover:border-white/25 hover:text-white"
                  >
                    <RefreshCw className="h-3.5 w-3.5" /> Regenerate
                  </button>
                  <div className="font-mono text-[10px] text-zinc-500">
                    Generated {new Date(saved_report.generated_at).toLocaleString()} • Model:{' '}
                    {saved_report.model_used}
                  </div>
                </div>
              </div>

              {/* Tactical Reasoning & Key Factors */}
              <div className="grid grid-cols-1 gap-5 md:grid-cols-5">
                <div className="md:col-span-3 rounded-xl border border-white/[0.08] bg-zinc-950/60 p-4">
                  <h3 className="mb-2 font-display text-xs font-bold uppercase tracking-wider text-amber-200">
                    Tactical Reasoning
                  </h3>
                  <p className="text-sm leading-relaxed text-zinc-200">
                    {report.tactical_reasoning}
                  </p>
                </div>

                <div className="md:col-span-2 rounded-xl border border-white/[0.08] bg-zinc-950/60 p-4">
                  <h3 className="mb-2 font-display text-xs font-bold uppercase tracking-wider text-zinc-300">
                    Key Factors
                  </h3>
                  <ul className="space-y-2 text-xs text-zinc-300">
                    {(report.key_factors || []).map((factor, i) => (
                      <li key={i} className="flex items-start gap-2">
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />
                        <span>{factor}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              {/* Supporting Evidence */}
              <div>
                <h3 className="mb-2.5 flex items-center gap-1.5 font-display text-xs font-bold uppercase tracking-wider text-zinc-300">
                  <Database className="h-3.5 w-3.5 text-sky-300" />
                  Supporting Evidence (PostgreSQL Tool Outputs)
                </h3>
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                  {(report.supporting_evidence || []).map((ev, i) => (
                    <div
                      key={i}
                      className="rounded-xl border border-white/[0.07] bg-zinc-950/70 p-3.5"
                    >
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] font-semibold text-sky-300">
                          {ev.tool_name}
                        </span>
                        <span className="font-mono text-[10px] text-zinc-500">{ev.as_of}</span>
                      </div>
                      <p className="text-xs leading-relaxed text-zinc-300">{ev.summary}</p>
                    </div>
                  ))}
                </div>
              </div>

              {/* Caveats & Missing Data Gaps */}
              <div className="rounded-xl border border-amber-300/30 bg-amber-300/[0.06] p-4">
                <h3 className="mb-2 flex items-center gap-1.5 font-display text-xs font-bold uppercase tracking-wider text-amber-200">
                  <ShieldAlert className="h-4 w-4 text-amber-300" />
                  Caveats &amp; Unverified Data Gaps
                </h3>
                <ul className="space-y-1.5 text-xs text-amber-100/90">
                  {(report.caveats_and_gaps || []).map((gap, i) => (
                    <li key={i} className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />
                      <span>{gap}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </motion.div>
          )}
        </div>
      </section>

      {/* Pre-Analysis Data Grid (Standings, Recent Form & Splits, H2H, Optional Stats) */}
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
        {[
          {
            side: 'Home',
            team: fixture.home_team,
            standing: standings.home,
            form: form_and_splits.home,
            stats: team_stats.home,
          },
          {
            side: 'Away',
            team: fixture.away_team,
            standing: standings.away,
            form: form_and_splits.away,
            stats: team_stats.away,
          },
        ].map(({ side, team, standing, form, stats }) => (
          <div
            key={side}
            className="space-y-4 rounded-2xl border border-white/[0.08] bg-zinc-900/70 p-5"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <TeamCrest team={team} size="sm" />
                <div>
                  <span className="font-mono text-[10px] uppercase text-zinc-500">{side}</span>
                  <h3 className="font-display text-base font-bold text-white">{team.name}</h3>
                </div>
              </div>
              {standing && (
                <span className="rounded-lg border border-white/10 bg-zinc-950 px-2.5 py-1 font-mono text-xs text-amber-200">
                  #{standing.rank} • {standing.points} pts (GD {standing.gd >= 0 ? `+${standing.gd}` : standing.gd})
                </span>
              )}
            </div>

            <div>
              <span className="mb-1.5 block font-mono text-[10px] uppercase text-zinc-400">
                Recent 5 Results
              </span>
              <FormStrip letters={form?.form} />
            </div>

            {/* Home / Away Splits */}
            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="rounded-xl border border-white/[0.07] bg-zinc-950/60 p-3">
                <span className="font-mono text-[10px] uppercase text-zinc-500">Home Split</span>
                <p className="mt-1 font-mono font-semibold text-zinc-200">
                  {form.home_split.won}W-{form.home_split.drawn}D-{form.home_split.lost}L
                </p>
                <p className="font-mono text-[10px] text-zinc-400">
                  GF {form.home_split.gf} / GA {form.home_split.ga}
                </p>
              </div>
              <div className="rounded-xl border border-white/[0.07] bg-zinc-950/60 p-3">
                <span className="font-mono text-[10px] uppercase text-zinc-500">Away Split</span>
                <p className="mt-1 font-mono font-semibold text-zinc-200">
                  {form.away_split.won}W-{form.away_split.drawn}D-{form.away_split.lost}L
                </p>
                <p className="font-mono text-[10px] text-zinc-400">
                  GF {form.away_split.gf} / GA {form.away_split.ga}
                </p>
              </div>
            </div>

            {/* Recent Match List */}
            <div>
              <span className="mb-2 block font-mono text-[10px] uppercase text-zinc-400">
                Last 5 Completed Fixtures
              </span>
              <div className="space-y-1.5">
                {(form?.recent_matches || []).map((rm) => (
                  <Link
                    key={rm.fixture_id}
                    to={`/matches/${rm.fixture_id}`}
                    className="flex items-center justify-between rounded-lg border border-white/[0.05] bg-zinc-950/50 px-3 py-1.5 text-xs hover:border-white/15"
                  >
                    <span className="truncate text-zinc-300">
                      <span className="font-mono text-[10px] text-zinc-500">{rm.venue}</span> vs{' '}
                      {rm.opponent.short_name}
                    </span>
                    <span className="font-mono font-semibold text-white">
                      {rm.goals_for}-{rm.goals_against}{' '}
                      <span className="text-zinc-400">({rm.result})</span>
                    </span>
                  </Link>
                ))}
              </div>
            </div>

            {/* Optional StrikerAPI Stats */}
            <div className="border-t border-white/[0.06] pt-3">
              <span className="mb-2 block font-mono text-[10px] uppercase text-zinc-400">
                Optional Season Team Stats (StrikerAPI)
              </span>
              {stats ? (
                <div className="grid grid-cols-3 gap-2 font-mono text-xs">
                  <div className="rounded-lg bg-zinc-950/60 p-2">
                    <span className="block text-[10px] text-zinc-500">xG / match</span>
                    <span className="font-bold text-amber-200">{stats.xg_for ?? '-'}</span>
                  </div>
                  <div className="rounded-lg bg-zinc-950/60 p-2">
                    <span className="block text-[10px] text-zinc-500">xGA / match</span>
                    <span className="font-bold text-sky-300">{stats.xg_against ?? '-'}</span>
                  </div>
                  <div className="rounded-lg bg-zinc-950/60 p-2">
                    <span className="block text-[10px] text-zinc-500">Possession</span>
                    <span className="font-bold text-white">
                      {stats.possession_pct ? `${stats.possession_pct}%` : '-'}
                    </span>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-zinc-500">
                  Optional team stats unavailable for this club.
                </p>
              )}
            </div>
          </div>
        ))}
      </div>

      {/* Head to Head */}
      <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/70 p-5">
        <h3 className="mb-3 flex items-center gap-2 font-display text-sm font-bold text-white">
          <Swords className="h-4 w-4 text-amber-300" />
          2026/27 Head-to-Head Meetings
        </h3>
        {head_to_head && head_to_head.length > 0 ? (
          <div className="space-y-2">
            {head_to_head.map((m) => (
              <div
                key={m.fixture_id}
                className="flex items-center justify-between rounded-xl border border-white/[0.06] bg-zinc-950/60 px-4 py-2.5 text-xs"
              >
                <span className="font-mono text-zinc-500">MD {m.matchday}</span>
                <span className="font-semibold text-white">
                  {m.home_team} {m.home_score} - {m.away_score} {m.away_team}
                </span>
                <span className="font-mono text-zinc-500">
                  {new Date(m.utc_kickoff).toLocaleDateString()}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-zinc-400">
            No completed head-to-head fixtures recorded between these clubs in the 2026/27 season prior to this match.
          </p>
        )}
      </div>
    </div>
  );
};
