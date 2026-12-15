import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  Calendar,
  Check,
  CheckCircle2,
  ClipboardList,
  Clock,
  Compass,
  Info,
  Loader2,
  MapPin,
  RefreshCw,
  Share2,
  Swords,
  TrendingUp,
} from 'lucide-react';
import { analyzeMatch, fetchMatchDetail } from '../services/api';
import { isFixtureAwaitingFt, isFixtureInActiveWindow, isFixtureLive } from '../lib/utils';
import { TeamCrest } from '../components/ui/TeamCrest';

const OUTCOME_LABEL = {
  HOME_WIN: 'Home Win Lean',
  DRAW: 'Draw Lean',
  AWAY_WIN: 'Away Win Lean',
};

const CONFIDENCE_STYLE = {
  HIGH: 'border-amber-300/35 bg-amber-300/12 text-amber-200',
  MEDIUM: 'border-sky-400/30 bg-sky-400/10 text-sky-200',
  LOW: 'border-zinc-500/35 bg-zinc-500/12 text-zinc-300',
};

const SOURCE_LABEL = {
  get_fixture_details: 'Fixture Context',
  get_standings_snapshot: 'League Table',
  get_team_form_and_splits: 'Form & Splits',
  get_head_to_head: 'Head-to-Head',
  get_team_season_stats: 'Season Metrics',
  get_player_availability: 'Squad Availability',
};

const FormDots = ({ letters = [], align = 'left' }) => {
  if (!letters.length) {
    return <span className="text-[11px] text-zinc-500">No recent form</span>;
  }
  return (
    <div className={`flex items-center gap-1 ${align === 'right' ? 'justify-end' : ''}`}>
      {letters.map((res, idx) => {
        const cls =
          res === 'W'
            ? 'bg-emerald-400/15 text-emerald-300 border-emerald-400/30'
            : res === 'D'
              ? 'bg-zinc-500/15 text-zinc-300 border-zinc-500/30'
              : 'bg-rose-400/15 text-rose-300 border-rose-400/30';
        return (
          <span
            key={idx}
            className={`flex h-5 w-5 items-center justify-center rounded border font-mono text-[10px] font-bold ${cls}`}
          >
            {res}
          </span>
        );
      })}
    </div>
  );
};

const StatCompareRow = ({ label, homeVal, awayVal, suffix = '', lowerIsBetter = false }) => {
  const hNum = Number(homeVal);
  const aNum = Number(awayVal);
  const valid = Number.isFinite(hNum) && Number.isFinite(aNum);
  const total = valid && hNum + aNum > 0 ? hNum + aNum : 1;
  const homePct = valid ? Math.max(8, Math.min(92, (hNum / total) * 100)) : 50;
  const awayPct = 100 - homePct;

  const homeBetter = valid && (lowerIsBetter ? hNum < aNum : hNum > aNum);
  const awayBetter = valid && (lowerIsBetter ? aNum < hNum : aNum > hNum);

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-xs">
        <span
          className={`tabular-nums font-mono font-semibold ${
            homeBetter ? 'text-amber-200' : 'text-zinc-300'
          }`}
        >
          {homeVal ?? '—'}
          {homeVal != null ? suffix : ''}
        </span>
        <span className="text-[11px] font-medium text-zinc-400">{label}</span>
        <span
          className={`tabular-nums font-mono font-semibold ${
            awayBetter ? 'text-white' : 'text-zinc-300'
          }`}
        >
          {awayVal ?? '—'}
          {awayVal != null ? suffix : ''}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <div className="flex h-1.5 justify-end overflow-hidden rounded-full bg-white/[0.06]">
          <div
            className={`h-full rounded-full ${homeBetter ? 'bg-amber-300' : 'bg-zinc-500/70'}`}
            style={{ width: `${homePct}%` }}
          />
        </div>
        <div className="flex h-1.5 justify-start overflow-hidden rounded-full bg-white/[0.06]">
          <div
            className={`h-full rounded-full ${awayBetter ? 'bg-zinc-100' : 'bg-zinc-500/70'}`}
            style={{ width: `${awayPct}%` }}
          />
        </div>
      </div>
    </div>
  );
};

const SectionTitle = ({ icon: Icon, title, right }) => (
  <div className="mb-3.5 flex items-center justify-between gap-2">
    <div className="flex items-center gap-2.5">
      <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.03] text-amber-300">
        <Icon className="h-3.5 w-3.5" />
      </span>
      <h2 className="font-display text-sm font-bold tracking-tight text-white sm:text-base">
        {title}
      </h2>
    </div>
    {right}
  </div>
);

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
        const h = res?.fixture?.home_team?.short_name;
        const a = res?.fixture?.away_team?.short_name;
        if (h && a) document.title = `${h} vs ${a} — Tactiq`;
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

  // Silent 60s refresh when the match is live or inside the active kickoff window
  useEffect(() => {
    const fx = detail?.fixture;
    if (!fx || (!isFixtureLive(fx) && !isFixtureInActiveWindow(fx))) return undefined;

    const timer = setInterval(() => {
      fetchMatchDetail(matchId)
        .then((res) => setDetail(res))
        .catch(() => {});
    }, 60000);

    return () => clearInterval(timer);
  }, [detail?.fixture, matchId]);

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
      setAnalyzeError(err.message || 'Unable to generate match outlook.');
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
      <div className="mx-auto max-w-5xl space-y-4 px-4 py-7 sm:px-6">
        <div className="h-44 animate-pulse rounded-2xl border border-white/[0.07] bg-[#0d0f14]" />
        <div className="h-56 animate-pulse rounded-2xl border border-white/[0.07] bg-[#0d0f14]" />
      </div>
    );
  }

  if (loadError || !detail) {
    return (
      <div className="mx-auto max-w-lg px-4 py-14 text-center">
        <div className="rounded-2xl border border-rose-500/25 bg-[#0d0f14] p-8">
          <AlertCircle className="mx-auto mb-3 h-7 w-7 text-rose-400" />
          <h2 className="font-display text-lg font-semibold text-white">Match unavailable</h2>
          <p className="mt-1 text-xs text-zinc-400">{loadError || 'Fixture not found.'}</p>
          <div className="mt-5 flex justify-center gap-2.5">
            <button
              type="button"
              onClick={loadDetail}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Retry
            </button>
            <Link
              to="/"
              className="inline-flex items-center rounded-xl border border-white/15 px-4 py-2 text-xs font-medium text-zinc-200 hover:bg-white/[0.04]"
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
  const isFinished = fixture.status === 'FINISHED' || fixture.status === 'AWARDED';
  const isLive = isFixtureLive(fixture);
  const isAwaitingFt = isFixtureAwaitingFt(fixture);
  const canAnalyze = detail.can_analyze ?? ['SCHEDULED', 'TIMED', 'POSTPONED'].includes(fixture.status);
  const hasStats = team_stats?.home || team_stats?.away;

  return (
    <div className="mx-auto max-w-5xl space-y-5 px-4 py-7 pb-16 sm:px-6">
      {/* Breadcrumb & Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 transition-colors hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Fixtures
        </Link>

        <div className="flex items-center gap-2">
          {freshness?.last_successful_refresh && (
            <span className="hidden items-center gap-1.5 rounded-full border border-white/[0.07] bg-white/[0.02] px-2.5 py-1 font-mono text-[11px] text-zinc-400 sm:inline-flex">
              <Clock className="h-3 w-3 text-zinc-500" />
              Updated {new Date(freshness.last_successful_refresh).toLocaleDateString()}
            </span>
          )}
          <button
            type="button"
            onClick={handleShare}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-white/[0.09] bg-[#0d0f14] px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-white/20"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Share2 className="h-3.5 w-3.5" />}
            {copied ? 'Copied' : 'Share'}
          </button>
        </div>
      </div>

      {/* Match Header Scoreboard */}
      <section className="rounded-2xl border border-white/[0.07] bg-[#0d0f14] p-5 sm:p-6">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-3.5 text-xs text-zinc-400">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-zinc-200">{fixture.competition_name}</span>
            <span className="text-zinc-600">•</span>
            <span className="font-mono text-[11px] text-zinc-400">
              Matchday {fixture.matchday ?? '-'}
            </span>
            {fixture.venue && (
              <>
                <span className="hidden text-zinc-600 sm:inline">•</span>
                <span className="hidden items-center gap-1 text-zinc-500 sm:inline-flex">
                  <MapPin className="h-3 w-3" />
                  {fixture.venue}
                </span>
              </>
            )}
          </div>

          <div className="flex items-center gap-2 font-mono text-[11px]">
            <Calendar className="h-3.5 w-3.5 text-amber-300" />
            <span>
              {ko.toLocaleDateString('en-US', {
                weekday: 'short',
                month: 'short',
                day: 'numeric',
              })}{' '}
              · {ko.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-4 sm:gap-8">
          {/* Home Team */}
          <div className="flex flex-col items-center gap-3 text-center sm:flex-row sm:text-left">
            <TeamCrest team={fixture.home_team} size="lg" />
            <div className="min-w-0">
              <h1 className="font-display text-lg font-bold text-white sm:text-2xl">
                {fixture.home_team.name}
              </h1>
              <p className="mt-0.5 font-mono text-xs text-zinc-400">
                {standings.home
                  ? `#${standings.home.rank} · ${standings.home.points} pts`
                  : 'Standings pending'}
              </p>
              <div className="mt-2 hidden sm:block">
                <FormDots letters={form_and_splits?.home?.form} align="left" />
              </div>
            </div>
          </div>

          {/* Center Score / Time */}
          <div className="flex flex-col items-center justify-center gap-1.5">
            {fixture.home_score !== null && fixture.away_score !== null ? (
              <>
                <div
                  className={`tabular-nums rounded-xl border px-4 py-2 font-mono text-2xl font-bold sm:text-3xl ${
                    isLive
                      ? 'border-emerald-400/35 bg-emerald-400/10 text-emerald-200'
                      : 'border-white/12 bg-[#08090c] text-white'
                  }`}
                >
                  {fixture.home_score} - {fixture.away_score}
                </div>
                <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                  {isLive ? 'Live' : isAwaitingFt ? 'Pending Result' : isFinished ? 'Full Time' : fixture.status}
                </span>
              </>
            ) : (
              <>
                <div className="tabular-nums rounded-xl border border-white/10 bg-[#08090c] px-4 py-2 font-mono text-lg font-bold text-white sm:text-xl">
                  {ko.toLocaleTimeString('en-US', {
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: false,
                  })}
                </div>
                <span className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                  {fixture.status === 'POSTPONED'
                    ? 'Postponed'
                    : isAwaitingFt
                      ? 'Awaiting Result'
                      : 'Kickoff'}
                </span>
              </>
            )}
          </div>

          {/* Away Team */}
          <div className="flex flex-col-reverse items-center gap-3 text-center sm:flex-row sm:justify-end sm:text-right">
            <div className="min-w-0">
              <h1 className="font-display text-lg font-bold text-white sm:text-2xl">
                {fixture.away_team.name}
              </h1>
              <p className="mt-0.5 font-mono text-xs text-zinc-400">
                {standings.away
                  ? `#${standings.away.rank} · ${standings.away.points} pts`
                  : 'Standings pending'}
              </p>
              <div className="mt-2 hidden sm:block">
                <FormDots letters={form_and_splits?.away?.form} align="right" />
              </div>
            </div>
            <TeamCrest team={fixture.away_team} size="lg" />
          </div>
        </div>
      </section>

      {/* Match Outlook */}
      <section className="rounded-2xl border border-white/[0.07] bg-[#0d0f14] p-5 sm:p-6">
        {!saved_report && !analyzing && (
          <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-amber-300/25 bg-amber-300/10 text-amber-300">
                <Compass className="h-4 w-4" />
              </span>
              <div>
                <h2 className="font-display text-base font-bold text-white">Pre-Match Outlook</h2>
                <p className="mt-0.5 text-xs text-zinc-400">
                  {!canAnalyze
                    ? isFinished
                      ? 'Match completed. Pre-match outlook generation is closed after kickoff.'
                      : 'Match already underway or closed. Pre-match outlook generation is only available before kickoff.'
                    : detail.stale_report_exists
                      ? 'Table or match results have updated since the previous brief. Generate an updated outlook before kickoff.'
                      : 'Generate a tactical preview from league position, recent form, home/away splits, and season stats.'}
                </p>
              </div>
            </div>

            {canAnalyze && (
              <button
                type="button"
                onClick={() => handleAnalyze(detail.stale_report_exists)}
                className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-xl bg-zinc-100 px-4 py-2.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-white"
              >
                <TrendingUp className="h-3.5 w-3.5" />
                Analyze match
              </button>
            )}
          </div>
        )}

        {analyzing && (
          <div className="flex flex-col items-center justify-center py-6 text-center">
            <Loader2 className="mb-2.5 h-6 w-6 animate-spin text-amber-300" />
            <h3 className="font-display text-sm font-semibold text-white">
              Building pre-match outlook...
            </h3>
            <p className="mt-1 max-w-md text-xs text-zinc-400">
              Reviewing standings, recent 5-match form, home/away splits, and head-to-head records.
            </p>
          </div>
        )}

        {analyzeError && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/30 bg-rose-950/30 px-4 py-3 text-xs text-rose-200">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
              <span>{analyzeError}</span>
            </div>
            <button
              type="button"
              onClick={() => handleAnalyze(false)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-rose-400/30 bg-rose-400/15 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-400/25"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Retry
            </button>
          </div>
        )}

        {saved_report && report && !analyzing && (
          <div className="space-y-5">
            <SectionTitle
              icon={Compass}
              title="Pre-Match Outlook"
              right={
                <span className="font-mono text-[11px] text-zinc-500">
                  Updated {new Date(saved_report.generated_at).toLocaleDateString()}
                </span>
              }
            />

            {/* Verdict Bar */}
            <div className="rounded-xl border border-white/[0.07] bg-[#08090c] p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-lg border border-amber-300/35 bg-amber-300/12 px-3 py-1 font-display text-xs font-bold text-amber-200">
                  {OUTCOME_LABEL[report.predicted_outcome] || report.predicted_outcome}
                </span>
                <span className="tabular-nums rounded-lg border border-white/12 bg-white/[0.04] px-3 py-1 font-mono text-xs font-semibold text-white">
                  Projected {report.scoreline_lean}
                </span>
                <span
                  className={`rounded-lg border px-2.5 py-1 font-mono text-[11px] font-semibold ${
                    CONFIDENCE_STYLE[report.qualitative_confidence] || CONFIDENCE_STYLE.MEDIUM
                  }`}
                >
                  {report.qualitative_confidence} Confidence
                </span>
              </div>
              <p className="mt-2.5 text-xs leading-relaxed text-zinc-300">
                {report.confidence_rationale}
              </p>
            </div>

            {/* Tactical Summary + Key Takeaways */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-5">
              <div className="md:col-span-3 rounded-xl border border-white/[0.06] bg-[#08090c]/70 p-4">
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Tactical Summary
                </h3>
                <p className="text-sm leading-relaxed text-zinc-200">
                  {report.tactical_reasoning}
                </p>
              </div>

              <div className="md:col-span-2 rounded-xl border border-white/[0.06] bg-[#08090c]/70 p-4">
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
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

            {/* Supporting Data */}
            {(report.supporting_evidence || []).length > 0 && (
              <div>
                <h3 className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  <ClipboardList className="h-3.5 w-3.5 text-zinc-400" />
                  Supporting Evidence
                </h3>
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                  {report.supporting_evidence.map((ev, i) => (
                    <div
                      key={i}
                      className="rounded-xl border border-white/[0.06] bg-[#08090c]/70 p-3.5"
                    >
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-amber-200">
                          {SOURCE_LABEL[ev.tool_name] || ev.tool_name}
                        </span>
                        <span className="font-mono text-[10px] text-zinc-500">{ev.as_of}</span>
                      </div>
                      <p className="text-xs leading-relaxed text-zinc-300">{ev.summary}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Missing Context & Notes */}
            {(report.caveats_and_gaps || []).length > 0 && (
              <div className="rounded-xl border border-amber-300/20 bg-amber-300/[0.04] p-3.5">
                <h3 className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-amber-200">
                  <Info className="h-3.5 w-3.5 text-amber-300" />
                  Missing Context &amp; Notes
                </h3>
                <ul className="space-y-1 text-xs text-zinc-300">
                  {report.caveats_and_gaps.map((gap, i) => (
                    <li key={i} className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-amber-300/80" />
                      <span>{gap}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Side-by-Side Season Stats Comparison */}
      {hasStats && (
        <section className="rounded-2xl border border-white/[0.07] bg-[#0d0f14] p-5 sm:p-6">
          <SectionTitle
            icon={BarChart3}
            title="Season Stats Comparison"
            right={
              <div className="flex items-center gap-3 text-[11px] font-medium">
                <span className="text-amber-200">{fixture.home_team.short_name}</span>
                <span className="text-zinc-600">vs</span>
                <span className="text-zinc-200">{fixture.away_team.short_name}</span>
              </div>
            }
          />
          <div className="grid grid-cols-1 gap-x-8 gap-y-4 md:grid-cols-2">
            <StatCompareRow
              label="Expected Goals (xG / match)"
              homeVal={team_stats?.home?.xg_for}
              awayVal={team_stats?.away?.xg_for}
            />
            <StatCompareRow
              label="Expected Goals Against (xGA)"
              homeVal={team_stats?.home?.xg_against}
              awayVal={team_stats?.away?.xg_against}
              lowerIsBetter
            />
            <StatCompareRow
              label="Shots / match"
              homeVal={team_stats?.home?.shots_for}
              awayVal={team_stats?.away?.shots_for}
            />
            <StatCompareRow
              label="Shots on Target / match"
              homeVal={team_stats?.home?.shots_on_target_for}
              awayVal={team_stats?.away?.shots_on_target_for}
            />
            <StatCompareRow
              label="Possession"
              homeVal={team_stats?.home?.possession_pct}
              awayVal={team_stats?.away?.possession_pct}
              suffix="%"
            />
            <StatCompareRow
              label="Pass Accuracy"
              homeVal={team_stats?.home?.pass_accuracy_pct}
              awayVal={team_stats?.away?.pass_accuracy_pct}
              suffix="%"
            />
            <StatCompareRow
              label="Goals Scored / match"
              homeVal={team_stats?.home?.goals_for}
              awayVal={team_stats?.away?.goals_for}
            />
            <StatCompareRow
              label="Clean Sheets"
              homeVal={team_stats?.home?.clean_sheets}
              awayVal={team_stats?.away?.clean_sheets}
            />
          </div>
        </section>
      )}

      {/* Home & Away Form + Recent Fixtures */}
      <section className="grid grid-cols-1 gap-5 md:grid-cols-2">
        {[
          {
            side: 'Home',
            team: fixture.home_team,
            standing: standings.home,
            form: form_and_splits.home,
          },
          {
            side: 'Away',
            team: fixture.away_team,
            standing: standings.away,
            form: form_and_splits.away,
          },
        ].map(({ side, team, standing, form }) => (
          <div
            key={side}
            className="space-y-4 rounded-2xl border border-white/[0.07] bg-[#0d0f14] p-5"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <TeamCrest team={team} size="sm" />
                <div>
                  <span className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                    {side}
                  </span>
                  <h3 className="font-display text-base font-bold text-white">{team.short_name}</h3>
                </div>
              </div>
              {standing && (
                <span className="tabular-nums rounded-lg border border-white/[0.08] bg-[#08090c] px-2.5 py-1 font-mono text-xs text-zinc-200">
                  #{standing.rank} · {standing.points} pts (GD{' '}
                  {standing.gd >= 0 ? `+${standing.gd}` : standing.gd})
                </span>
              )}
            </div>

            <div className="flex items-center justify-between rounded-xl border border-white/[0.06] bg-[#08090c] px-3.5 py-2.5">
              <span className="flex items-center gap-1.5 text-xs font-medium text-zinc-400">
                <Activity className="h-3.5 w-3.5 text-amber-300" />
                Last 5 Form
              </span>
              <FormDots letters={form?.form} align="right" />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="rounded-xl border border-white/[0.06] bg-[#08090c] p-3">
                <span className="font-mono text-[10px] uppercase text-zinc-500">Home Record</span>
                <p className="mt-1 tabular-nums font-mono text-xs font-semibold text-white">
                  {form.home_split.won}W-{form.home_split.drawn}D-{form.home_split.lost}L
                </p>
                <p className="tabular-nums font-mono text-[10px] text-zinc-400">
                  GF {form.home_split.gf} · GA {form.home_split.ga}
                </p>
              </div>
              <div className="rounded-xl border border-white/[0.06] bg-[#08090c] p-3">
                <span className="font-mono text-[10px] uppercase text-zinc-500">Away Record</span>
                <p className="mt-1 tabular-nums font-mono text-xs font-semibold text-white">
                  {form.away_split.won}W-{form.away_split.drawn}D-{form.away_split.lost}L
                </p>
                <p className="tabular-nums font-mono text-[10px] text-zinc-400">
                  GF {form.away_split.gf} · GA {form.away_split.ga}
                </p>
              </div>
            </div>

            <div>
              <span className="mb-2 block text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                Recent Results
              </span>
              <div className="space-y-1.5">
                {(form?.recent_matches || []).map((rm) => {
                  const resBadge =
                    rm.result === 'W'
                      ? 'text-emerald-300 bg-emerald-400/10 border-emerald-400/25'
                      : rm.result === 'D'
                        ? 'text-zinc-300 bg-zinc-500/10 border-zinc-500/25'
                        : 'text-rose-300 bg-rose-400/10 border-rose-400/25';
                  return (
                    <Link
                      key={rm.fixture_id}
                      to={`/matches/${rm.fixture_id}`}
                      className="flex items-center justify-between rounded-lg border border-white/[0.05] bg-[#08090c] px-3 py-2 text-xs transition-colors hover:border-white/15"
                    >
                      <span className="truncate text-zinc-300">
                        <span className="mr-1.5 font-mono text-[10px] text-zinc-500">
                          {rm.venue}
                        </span>
                        {rm.opponent.short_name}
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="tabular-nums font-mono font-semibold text-white">
                          {rm.goals_for} - {rm.goals_against}
                        </span>
                        <span
                          className={`flex h-5 w-5 items-center justify-center rounded border font-mono text-[10px] font-bold ${resBadge}`}
                        >
                          {rm.result}
                        </span>
                      </div>
                    </Link>
                  );
                })}
              </div>
            </div>
          </div>
        ))}
      </section>

      {/* Head-to-Head */}
      <section className="rounded-2xl border border-white/[0.07] bg-[#0d0f14] p-5">
        <SectionTitle icon={Swords} title="2026/27 Head-to-Head" />
        {head_to_head && head_to_head.length > 0 ? (
          <div className="space-y-2">
            {head_to_head.map((m) => (
              <div
                key={m.fixture_id}
                className="flex items-center justify-between rounded-xl border border-white/[0.06] bg-[#08090c] px-4 py-2.5 text-xs"
              >
                <span className="font-mono text-zinc-500">MD {m.matchday}</span>
                <span className="tabular-nums font-semibold text-white">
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
            No completed Premier League meetings between these clubs yet this season.
          </p>
        )}
      </section>
    </div>
  );
};
