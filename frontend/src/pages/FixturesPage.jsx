import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { motion } from 'motion/react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  Calendar,
  CheckCircle2,
  Clock,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { fetchFixtures } from '../services/api';
import { SpotlightCard } from '../components/ui/SpotlightCard';
import { BorderBeam } from '../components/ui/BorderBeam';
import { TeamCrest } from '../components/ui/TeamCrest';
import { AnimatedTabs } from '../components/ui/AnimatedTabs';

const VIEW_TABS = [
  { id: 'upcoming', label: 'Upcoming' },
  { id: 'results', label: 'Results' },
  { id: 'all', label: 'Full Season' },
];

const formatKickoff = (iso) => {
  const d = new Date(iso);
  return {
    date: d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }),
    time: d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }),
  };
};

const formatRelative = (iso) => {
  if (!iso) return 'Never';
  const diffMin = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const hrs = Math.round(diffMin / 60);
  if (hrs < 48) return `${hrs}h ago`;
  return new Date(iso).toLocaleDateString();
};

export const FixturesPage = () => {
  const navigate = useNavigate();
  const [view, setView] = useState('upcoming');
  const [selectedMatchday, setSelectedMatchday] = useState('ALL');
  const [search, setSearch] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const reloadFixtures = async (nextView = view, nextMd = selectedMatchday, nextSearch = search) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchFixtures({
        view: nextView,
        matchday: nextMd === 'ALL' ? null : Number(nextMd),
        search: nextSearch,
      });
      setData(res);
    } catch (err) {
      setError(err.message || 'Unable to load fixtures.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    fetchFixtures({ view: 'upcoming' })
      .then((res) => {
        if (cancelled) return;
        setData(res);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err.message || 'Unable to load fixtures.');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleViewChange = (nextView) => {
    setView(nextView);
    reloadFixtures(nextView, selectedMatchday, search);
  };

  const handleMatchdayChange = (md) => {
    setSelectedMatchday(md);
    reloadFixtures(view, md, search);
  };

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    reloadFixtures(view, selectedMatchday, search);
  };

  const groupedFixtures = useMemo(() => {
    const list = data?.fixtures || [];
    const groups = new Map();
    list.forEach((fx) => {
      const label = fx.matchday ? `Matchday ${fx.matchday}` : 'Scheduled';
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(fx);
    });
    return Array.from(groups.entries());
  }, [data]);

  const freshness = data?.freshness;
  const matchdays = data?.matchdays || [];

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 pb-16 sm:px-6">
      {/* Header & Freshness Strip */}
      <div className="mb-6 flex flex-col justify-between gap-4 md:flex-row md:items-end">
        <div>
          <span className="font-mono text-xs font-semibold uppercase tracking-widest text-amber-300">
            2026/27 Premier League
          </span>
          <h1 className="mt-1 font-display text-3xl font-bold text-white sm:text-4xl">
            Match Calendar &amp; Pre-Match Briefs
          </h1>
        </div>

        {freshness && (
          <Link
            to="/status"
            className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 font-mono text-xs transition-colors ${
              freshness.is_stale
                ? 'border-amber-400/35 bg-amber-400/10 text-amber-200 hover:bg-amber-400/20'
                : 'border-white/10 bg-zinc-900/80 text-zinc-300 hover:border-white/25'
            }`}
          >
            {freshness.is_stale ? (
              <AlertTriangle className="h-3.5 w-3.5 text-amber-300" />
            ) : (
              <Clock className="h-3.5 w-3.5 text-amber-300" />
            )}
            <span>
              {freshness.last_successful_refresh
                ? `Data refreshed ${formatRelative(freshness.last_successful_refresh)}`
                : 'No refresh recorded'}
            </span>
          </Link>
        )}
      </div>

      {/* Filter Bar */}
      <div className="mb-6 rounded-2xl border border-white/[0.08] bg-zinc-900/75 p-4 backdrop-blur-xl">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <AnimatedTabs
            tabs={VIEW_TABS}
            activeTab={view}
            onChange={handleViewChange}
            layoutId="fixtures-view-pill"
            size="sm"
          />

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              value={selectedMatchday}
              onChange={(e) => handleMatchdayChange(e.target.value)}
              aria-label="Filter by matchday"
              className="cursor-pointer rounded-xl border border-white/10 bg-zinc-950/80 px-3 py-2 text-xs font-medium text-zinc-200 focus:border-amber-300/50 focus:outline-none"
            >
              <option value="ALL">All Matchdays ({matchdays.length || 38})</option>
              {matchdays.map((md) => (
                <option key={md} value={String(md)}>
                  Matchday {md}
                </option>
              ))}
            </select>

            <form onSubmit={handleSearchSubmit} className="relative flex-1 min-w-[220px] sm:w-72">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-zinc-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter by club or venue..."
                className="w-full rounded-xl border border-white/10 bg-zinc-950/80 py-2 pr-8 pl-9 text-xs text-white placeholder-zinc-500 focus:border-amber-300/50 focus:outline-none"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    reloadFixtures(view, selectedMatchday, '');
                  }}
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer text-zinc-400 hover:text-white"
                  aria-label="Clear search"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </form>
          </div>
        </div>
      </div>

      {/* Content */}
      {loading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="h-48 animate-pulse rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-5"
            />
          ))}
        </div>
      ) : error ? (
        <div className="mx-auto max-w-xl rounded-2xl border border-rose-500/30 bg-zinc-900/90 p-8 text-center">
          <AlertCircle className="mx-auto mb-3 h-8 w-8 text-rose-400" />
          <h2 className="font-display text-lg font-bold text-white">Unable to Load Fixtures</h2>
          <p className="mt-1.5 text-sm text-zinc-400">{error}</p>
          <button
            type="button"
            onClick={() => reloadFixtures()}
            className="mt-5 inline-flex cursor-pointer items-center gap-2 rounded-xl bg-zinc-100 px-4 py-2 text-sm font-semibold text-zinc-950"
          >
            <RefreshCw className="h-4 w-4" />
            Retry
          </button>
        </div>
      ) : !freshness?.has_data ? (
        <div className="mx-auto max-w-2xl rounded-2xl border border-amber-300/25 bg-zinc-900/80 p-8 text-center">
          <AlertTriangle className="mx-auto mb-3 h-8 w-8 text-amber-300" />
          <h2 className="font-display text-xl font-bold text-white">
            No Valid Fixture Import Available Yet
          </h2>
          <p className="mt-2 text-sm text-zinc-400">
            Run the primary ingestion job to populate 2026/27 Premier League fixtures and verified
            standings in PostgreSQL:
          </p>
          <pre className="mt-4 overflow-x-auto rounded-xl border border-white/10 bg-zinc-950 px-4 py-2.5 font-mono text-xs text-amber-200">
            python -m backend.jobs.refresh sync-primary --season 2026
          </pre>
          <Link
            to="/status"
            className="mt-5 inline-flex items-center gap-2 rounded-xl bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950"
          >
            Inspect Pipeline Status
          </Link>
        </div>
      ) : groupedFixtures.length === 0 ? (
        <div className="rounded-2xl border border-white/10 bg-zinc-900/60 py-14 text-center">
          <p className="font-display text-lg font-semibold text-white">No matching fixtures found</p>
          <p className="mt-1 text-sm text-zinc-400">
            Try switching views or clearing your matchday/club filter.
          </p>
        </div>
      ) : (
        <div className="space-y-8">
          {groupedFixtures.map(([groupLabel, items]) => (
            <section key={groupLabel}>
              <div className="mb-3 flex items-center justify-between border-b border-white/[0.06] pb-2">
                <h2 className="font-display text-sm font-bold uppercase tracking-wider text-zinc-300">
                  {groupLabel}
                </h2>
                <span className="font-mono text-xs text-zinc-500">{items.length} matches</span>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                {items.map((fx, idx) => {
                  const ko = formatKickoff(fx.utc_kickoff);
                  const isFinished = fx.status === 'FINISHED';
                  const hasScore = fx.home_score !== null && fx.away_score !== null;

                  return (
                    <motion.div
                      key={fx.id}
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.2, delay: Math.min(idx * 0.02, 0.2) }}
                    >
                      <SpotlightCard
                        onClick={() => navigate(`/matches/${fx.id}`)}
                        className="flex h-full flex-col justify-between p-5"
                      >
                        {fx.has_saved_report && <BorderBeam size={150} duration={9} />}

                        {/* Top meta */}
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-1.5 text-zinc-300">
                            <Calendar className="h-3.5 w-3.5 text-amber-300" />
                            <span>{ko.date}</span>
                            <span className="text-zinc-600">•</span>
                            <span className="font-mono text-zinc-400">{ko.time}</span>
                          </div>

                          <span
                            className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                              isFinished
                                ? 'border-white/10 bg-white/[0.04] text-zinc-300'
                                : 'border-amber-300/25 bg-amber-300/10 text-amber-200'
                            }`}
                          >
                            {fx.status}
                          </span>
                        </div>

                        {/* Teams */}
                        <div className="my-5 grid grid-cols-[1fr_auto_1fr] items-center gap-3">
                          <div className="flex flex-col items-center gap-2 text-center">
                            <TeamCrest team={fx.home_team} size="md" />
                            <div className="w-full">
                              <p className="truncate font-display text-sm font-bold text-white sm:text-base">
                                {fx.home_team.short_name}
                              </p>
                              {fx.home_team.rank && (
                                <span className="font-mono text-[10px] text-zinc-500">
                                  #{fx.home_team.rank}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex flex-col items-center">
                            {isFinished && hasScore ? (
                              <div className="rounded-lg border border-white/15 bg-zinc-950/80 px-3 py-1 font-mono text-lg font-bold text-white">
                                {fx.home_score} - {fx.away_score}
                              </div>
                            ) : (
                              <div className="flex h-8 w-8 items-center justify-center rounded-full border border-white/10 bg-white/[0.03] font-mono text-[11px] font-semibold text-zinc-500">
                                VS
                              </div>
                            )}
                          </div>

                          <div className="flex flex-col items-center gap-2 text-center">
                            <TeamCrest team={fx.away_team} size="md" />
                            <div className="w-full">
                              <p className="truncate font-display text-sm font-bold text-white sm:text-base">
                                {fx.away_team.short_name}
                              </p>
                              {fx.away_team.rank && (
                                <span className="font-mono text-[10px] text-zinc-500">
                                  #{fx.away_team.rank}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Footer */}
                        <div className="flex items-center justify-between border-t border-white/[0.07] pt-3">
                          {fx.has_saved_report ? (
                            <span className="inline-flex items-center gap-1 font-mono text-[11px] text-amber-200">
                              <CheckCircle2 className="h-3.5 w-3.5 text-amber-300" />
                              Saved report ready
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 font-mono text-[11px] text-zinc-500">
                              <Sparkles className="h-3 w-3" />
                              Pre-match preview
                            </span>
                          )}

                          <span className="inline-flex items-center gap-1 font-display text-xs font-semibold text-zinc-200 group-hover:text-amber-200">
                            Open Match <ArrowUpRight className="h-3.5 w-3.5" />
                          </span>
                        </div>
                      </SpotlightCard>
                    </motion.div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
};
