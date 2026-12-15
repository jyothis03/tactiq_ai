import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileCheck2,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { fetchFixtures } from '../services/api';
import { isFixtureAwaitingFt, isFixtureInActiveWindow, isFixtureLive } from '../lib/utils';
import { TeamCrest } from '../components/ui/TeamCrest';
import { AnimatedTabs } from '../components/ui/AnimatedTabs';

const VIEW_TABS = [
  { id: 'upcoming', label: 'Upcoming' },
  { id: 'results', label: 'Results' },
  { id: 'all', label: 'Season' },
];

const TARGET_FIXTURES_PER_PAGE = 24;

const formatKickoff = (iso) => {
  const d = new Date(iso);
  return {
    shortDate: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
    time: d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false }),
  };
};

const formatRelative = (iso) => {
  if (!iso) return null;
  const diffMin = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const hrs = Math.round(diffMin / 60);
  if (hrs < 48) return `${hrs}h ago`;
  return new Date(iso).toLocaleDateString();
};

const buildPageRange = (current, total) => {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages = new Set([1, total, current, current - 1, current + 1]);
  const sorted = Array.from(pages)
    .filter((p) => p >= 1 && p <= total)
    .sort((a, b) => a - b);

  const out = [];
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0 && sorted[i] - sorted[i - 1] > 1) out.push('...');
    out.push(sorted[i]);
  }
  return out;
};

export const FixturesPage = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialSearch = searchParams.get('search') || '';
  const initialView = ['upcoming', 'results', 'all'].includes(searchParams.get('view'))
    ? searchParams.get('view')
    : 'upcoming';
  const initialMd = searchParams.get('md') || 'ALL';

  const [view, setView] = useState(initialView);
  const [selectedMatchday, setSelectedMatchday] = useState(initialMd);
  const [search, setSearch] = useState(initialSearch);
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    document.title = 'Fixtures — Tactiq';
  }, []);

  const reloadFixtures = async (nextView = view, nextMd = selectedMatchday, nextSearch = search) => {
    setLoading(true);
    setError(null);
    setPage(1);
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
    const effectiveView = initialMd !== 'ALL' && initialView === 'upcoming' ? 'all' : initialView;
    fetchFixtures({
      view: effectiveView,
      matchday: initialMd === 'ALL' ? null : Number(initialMd),
      search: initialSearch,
    })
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
  }, [initialView, initialMd, initialSearch]);

  // Auto-refresh silently every 60s whenever a match on screen is inside the active live window
  useEffect(() => {
    const items = data?.fixtures || [];
    if (!items.some((fx) => isFixtureLive(fx) || isFixtureInActiveWindow(fx))) return undefined;

    const timer = setInterval(() => {
      fetchFixtures({
        view,
        matchday: selectedMatchday === 'ALL' ? null : Number(selectedMatchday),
        search,
      })
        .then((res) => setData(res))
        .catch(() => {});
    }, 60000);

    return () => clearInterval(timer);
  }, [data, view, selectedMatchday, search]);

  const syncQueryParams = (nextView, nextMd, nextSearch) => {
    const next = {};
    if (nextView && nextView !== 'upcoming') next.view = nextView;
    if (nextMd && nextMd !== 'ALL') next.md = String(nextMd);
    if (nextSearch.trim()) next.search = nextSearch.trim();
    setSearchParams(next, { replace: true });
  };

  const handleViewChange = (nextView) => {
    setView(nextView);
    setSelectedMatchday('ALL');
    syncQueryParams(nextView, 'ALL', search);
    reloadFixtures(nextView, 'ALL', search);
  };

  const handleMatchdayChange = (md) => {
    // Selecting a specific Matchday in Upcoming switches to full Matchday view so finished scores appear too
    const nextView = md !== 'ALL' && view === 'upcoming' ? 'all' : view;
    setView(nextView);
    setSelectedMatchday(md);
    syncQueryParams(nextView, md, search);
    reloadFixtures(nextView, md, search);
  };

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    syncQueryParams(view, selectedMatchday, search);
    reloadFixtures(view, selectedMatchday, search);
  };

  const clearSearch = () => {
    setSearch('');
    syncQueryParams(view, selectedMatchday, '');
    reloadFixtures(view, selectedMatchday, '');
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

  // Paginate cleanly by whole Matchday groups targeting ~24 fixtures per page
  const pages = useMemo(() => {
    if (!groupedFixtures.length) return [];
    const chunks = [];
    let currentGroups = [];
    let currentCount = 0;

    groupedFixtures.forEach(([label, items]) => {
      if (currentGroups.length > 0 && currentCount + items.length > TARGET_FIXTURES_PER_PAGE) {
        chunks.push({ groups: currentGroups, count: currentCount });
        currentGroups = [];
        currentCount = 0;
      }
      currentGroups.push([label, items]);
      currentCount += items.length;
    });

    if (currentGroups.length > 0) {
      chunks.push({ groups: currentGroups, count: currentCount });
    }
    return chunks;
  }, [groupedFixtures]);

  const totalPages = Math.max(1, pages.length);
  const safePage = Math.min(page, totalPages);
  const activePageGroups = pages[safePage - 1]?.groups || [];
  const totalFixturesCount = data?.fixtures?.length || 0;

  const goToPage = (nextPage) => {
    const clamped = Math.max(1, Math.min(totalPages, nextPage));
    setPage(clamped);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const freshness = data?.freshness;
  const matchdays = data?.matchdays || [];
  const relativeUpdated = formatRelative(freshness?.last_successful_refresh);
  const pageNumbers = buildPageRange(safePage, totalPages);

  return (
    <div className="mx-auto max-w-6xl px-4 py-7 pb-16 sm:px-6">
      {/* Header */}
      <div className="mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div className="flex items-center gap-3.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-300/20 bg-amber-300/[0.08] text-amber-300">
            <CalendarDays className="h-5 w-5" />
          </div>
          <div>
            <p className="font-mono text-[11px] font-medium uppercase tracking-wider text-zinc-400">
              Premier League · 2026/27
            </p>
            <h1 className="font-display text-2xl font-bold text-white sm:text-3xl">Fixtures</h1>
          </div>
        </div>

        {freshness && (
          <Link
            to="/status"
            className={`inline-flex w-fit items-center gap-1.5 rounded-full border px-3 py-1 font-mono text-[11px] transition-colors ${
              freshness.is_stale
                ? 'border-amber-400/35 bg-amber-400/10 text-amber-200'
                : 'border-white/[0.08] bg-white/[0.02] text-zinc-400 hover:border-white/20 hover:text-zinc-200'
            }`}
          >
            {freshness.is_stale ? (
              <AlertTriangle className="h-3 w-3 text-amber-300" />
            ) : (
              <Clock className="h-3 w-3 text-zinc-500" />
            )}
            <span>{relativeUpdated ? `Updated ${relativeUpdated}` : 'No sync yet'}</span>
          </Link>
        )}
      </div>

      {/* Controls Bar */}
      <div className="mb-4 flex flex-col gap-3 rounded-2xl border border-white/[0.07] bg-[#0d0f14] p-3 sm:flex-row sm:items-center sm:justify-between">
        <AnimatedTabs
          tabs={VIEW_TABS}
          activeTab={view}
          onChange={handleViewChange}
          layoutId="fixtures-view-pill"
          size="sm"
        />

        <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
          <select
            value={selectedMatchday}
            onChange={(e) => handleMatchdayChange(e.target.value)}
            aria-label="Filter by matchday"
            className="cursor-pointer rounded-xl border border-white/[0.08] bg-[#08090c] px-3 py-1.5 text-xs font-medium text-zinc-200 focus:border-amber-300/40 focus:outline-none"
          >
            <option value="ALL">All Matchdays ({matchdays.length || 38})</option>
            {matchdays.map((md) => (
              <option key={md} value={String(md)}>
                Matchday {md}
              </option>
            ))}
          </select>

          <form onSubmit={handleSearchSubmit} className="relative min-w-[190px] flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search club or stadium..."
              className="w-full rounded-xl border border-white/[0.08] bg-[#08090c] py-1.5 pr-8 pl-8.5 text-xs text-white placeholder-zinc-500 focus:border-amber-300/40 focus:outline-none"
            />
            {search && (
              <button
                type="button"
                onClick={clearSearch}
                className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer text-zinc-500 hover:text-white"
                aria-label="Clear search"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </form>
        </div>
      </div>

      {/* Full Matchday Quick-Chips (MD 1–38) */}
      {matchdays.length > 1 && !loading && !error && (
        <div className="no-scrollbar mb-5 flex items-center gap-1.5 overflow-x-auto pb-1">
          <button
            type="button"
            onClick={() => handleMatchdayChange('ALL')}
            className={`shrink-0 cursor-pointer rounded-lg border px-2.5 py-1 font-mono text-[11px] font-medium transition-colors ${
              selectedMatchday === 'ALL'
                ? 'border-amber-300/40 bg-amber-300/15 text-amber-200'
                : 'border-white/[0.06] bg-white/[0.02] text-zinc-400 hover:border-white/15 hover:text-zinc-200'
            }`}
          >
            All
          </button>
          {matchdays.map((md) => {
            const active = String(selectedMatchday) === String(md);
            return (
              <button
                key={md}
                type="button"
                onClick={() => handleMatchdayChange(String(md))}
                className={`shrink-0 cursor-pointer rounded-lg border px-2.5 py-1 font-mono text-[11px] font-medium transition-colors ${
                  active
                    ? 'border-amber-300/40 bg-amber-300/15 text-amber-200'
                    : 'border-white/[0.06] bg-white/[0.02] text-zinc-400 hover:border-white/15 hover:text-zinc-200'
                }`}
              >
                MD {md}
              </button>
            );
          })}
        </div>
      )}

      {/* Body */}
      {loading ? (
        <div className="space-y-4">
          {Array.from({ length: 3 }).map((_, idx) => (
            <div
              key={idx}
              className="h-44 animate-pulse rounded-2xl border border-white/[0.07] bg-[#0d0f14]"
            />
          ))}
        </div>
      ) : error ? (
        <div className="mx-auto max-w-lg rounded-2xl border border-rose-500/25 bg-[#0d0f14] p-8 text-center">
          <AlertCircle className="mx-auto mb-3 h-7 w-7 text-rose-400" />
          <h2 className="font-display text-lg font-semibold text-white">Unable to load fixtures</h2>
          <p className="mt-1 text-xs text-zinc-400">{error}</p>
          <button
            type="button"
            onClick={() => reloadFixtures()}
            className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </button>
        </div>
      ) : !freshness?.has_data ? (
        <div className="mx-auto max-w-lg rounded-2xl border border-white/[0.08] bg-[#0d0f14] p-8 text-center">
          <CalendarDays className="mx-auto mb-3 h-7 w-7 text-amber-300" />
          <h2 className="font-display text-lg font-semibold text-white">No fixtures loaded yet</h2>
          <p className="mt-1 text-xs text-zinc-400">
            Waiting for the primary schedule sync to populate 2026/27 Premier League fixtures.
          </p>
          <Link
            to="/status"
            className="mt-4 inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.04] px-4 py-2 text-xs font-medium text-zinc-200 hover:bg-white/[0.08]"
          >
            View Ingestion Pipelines
          </Link>
        </div>
      ) : activePageGroups.length === 0 ? (
        <div className="rounded-2xl border border-white/[0.07] bg-[#0d0f14] py-12 text-center">
          <p className="font-display text-base font-semibold text-white">No fixtures match your filter</p>
          <p className="mt-1 text-xs text-zinc-500">Try clearing the search or choosing another matchday.</p>
        </div>
      ) : (
        <div className="space-y-6">
          {activePageGroups.map(([groupLabel, items]) => (
            <section
              key={groupLabel}
              className="overflow-hidden rounded-2xl border border-white/[0.07] bg-[#0d0f14]"
            >
              <div className="flex items-center justify-between border-b border-white/[0.06] bg-white/[0.015] px-4 py-2.5 sm:px-5">
                <h2 className="font-display text-xs font-semibold uppercase tracking-wider text-zinc-200">
                  {groupLabel}
                </h2>
                <span className="font-mono text-[11px] text-zinc-500">
                  {items.length} {items.length === 1 ? 'match' : 'matches'}
                </span>
              </div>

              <div className="grid grid-cols-1 divide-y divide-white/[0.05] lg:grid-cols-2 lg:divide-y-0">
                {items.map((fx, idx) => {
                  const ko = formatKickoff(fx.utc_kickoff);
                  const isFinished = fx.status === 'FINISHED' || fx.status === 'AWARDED';
                  const isLive = isFixtureLive(fx);
                  const isAwaitingFt = isFixtureAwaitingFt(fx);
                  const isPostponed = fx.status === 'POSTPONED' || fx.status === 'CANCELLED';
                  const hasScore = fx.home_score !== null && fx.away_score !== null;

                  const homeWon = isFinished && hasScore && fx.home_score > fx.away_score;
                  const awayWon = isFinished && hasScore && fx.away_score > fx.home_score;

                  const borderClasses = [
                    idx >= 2 ? 'lg:border-t lg:border-white/[0.05]' : '',
                    idx % 2 === 1 ? 'lg:border-l lg:border-white/[0.05]' : '',
                  ].join(' ');

                  return (
                    <button
                      key={fx.id}
                      type="button"
                      onClick={() => navigate(`/matches/${fx.id}`)}
                      className={`group flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3.5 text-left transition-colors hover:bg-white/[0.025] sm:px-5 ${borderClasses}`}
                    >
                      {/* Left: Time / Status */}
                      <div className="w-16 shrink-0">
                        {isLive ? (
                          <div className="inline-flex items-center gap-1.5 rounded-md border border-emerald-400/35 bg-emerald-400/10 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                            LIVE
                          </div>
                        ) : isAwaitingFt ? (
                          <div>
                            <span className="block font-mono text-[10px] font-semibold text-zinc-400">
                              Pending
                            </span>
                            <span className="block font-mono text-[10px] text-zinc-500">
                              {ko.shortDate}
                            </span>
                          </div>
                        ) : isFinished ? (
                          <div>
                            <span className="block font-mono text-[11px] font-semibold text-zinc-300">
                              FT
                            </span>
                            <span className="block font-mono text-[10px] text-zinc-500">
                              {ko.shortDate}
                            </span>
                          </div>
                        ) : isPostponed ? (
                          <div>
                            <span className="block font-mono text-[10px] font-semibold text-rose-300">
                              {fx.status.slice(0, 4)}
                            </span>
                            <span className="block font-mono text-[10px] text-zinc-500">
                              {ko.shortDate}
                            </span>
                          </div>
                        ) : (
                          <div>
                            <span className="block tabular-nums font-mono text-xs font-semibold text-zinc-200">
                              {ko.time}
                            </span>
                            <span className="block font-mono text-[10px] text-zinc-500">
                              {ko.shortDate}
                            </span>
                          </div>
                        )}
                      </div>

                      {/* Center: Matchup */}
                      <div className="grid min-w-0 flex-1 grid-cols-[1fr_auto_1fr] items-center gap-2.5 sm:gap-3">
                        <div className="flex min-w-0 items-center justify-end gap-2">
                          <div className="min-w-0 text-right">
                            <span
                              className={`block truncate text-xs sm:text-sm ${
                                awayWon
                                  ? 'font-medium text-zinc-400'
                                  : homeWon
                                    ? 'font-bold text-white'
                                    : 'font-semibold text-zinc-100 group-hover:text-white'
                              }`}
                            >
                              {fx.home_team.short_name}
                            </span>
                            {fx.home_team.rank && (
                              <span className="block font-mono text-[10px] text-zinc-500">
                                #{fx.home_team.rank}
                              </span>
                            )}
                          </div>
                          <TeamCrest team={fx.home_team} size="sm" />
                        </div>

                        <div className="flex shrink-0 items-center justify-center">
                          {hasScore ? (
                            <span
                              className={`tabular-nums rounded-lg border px-2.5 py-1 font-mono text-xs font-bold sm:text-sm ${
                                isLive
                                  ? 'border-emerald-400/35 bg-emerald-400/10 text-emerald-200'
                                  : 'border-white/10 bg-[#08090c] text-white'
                              }`}
                            >
                              {fx.home_score} - {fx.away_score}
                            </span>
                          ) : (
                            <span className="w-7 text-center font-mono text-[11px] font-medium text-zinc-500">
                              vs
                            </span>
                          )}
                        </div>

                        <div className="flex min-w-0 items-center gap-2">
                          <TeamCrest team={fx.away_team} size="sm" />
                          <div className="min-w-0 text-left">
                            <span
                              className={`block truncate text-xs sm:text-sm ${
                                homeWon
                                  ? 'font-medium text-zinc-400'
                                  : awayWon
                                    ? 'font-bold text-white'
                                    : 'font-semibold text-zinc-100 group-hover:text-white'
                              }`}
                            >
                              {fx.away_team.short_name}
                            </span>
                            {fx.away_team.rank && (
                              <span className="block font-mono text-[10px] text-zinc-500">
                                #{fx.away_team.rank}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Right: Saved Outlook / Chevron */}
                      <div className="flex w-10 shrink-0 items-center justify-end gap-1.5">
                        {fx.has_saved_report && (
                          <span
                            title="Match outlook saved"
                            className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-amber-300/25 bg-amber-300/10 text-amber-300"
                          >
                            <FileCheck2 className="h-3.5 w-3.5" />
                          </span>
                        )}
                        <ChevronRight className="h-4 w-4 text-zinc-600 transition-transform group-hover:translate-x-0.5 group-hover:text-zinc-300" />
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          ))}

          {/* Pagination Controls */}
          <div className="flex flex-col items-center justify-between gap-3 rounded-2xl border border-white/[0.07] bg-[#0d0f14] px-4 py-3 sm:flex-row">
            <span className="tabular-nums font-mono text-xs text-zinc-400">
              Page {safePage} of {totalPages} · {totalFixturesCount}{' '}
              {totalFixturesCount === 1 ? 'fixture' : 'fixtures'}
            </span>

            {totalPages > 1 && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => goToPage(safePage - 1)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-white/[0.08] bg-[#08090c] px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-white/20 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  Prev
                </button>

                {pageNumbers.map((item, idx) =>
                  item === '...' ? (
                    <span key={`dots-${idx}`} className="px-1.5 font-mono text-xs text-zinc-500">
                      ...
                    </span>
                  ) : (
                    <button
                      key={item}
                      type="button"
                      onClick={() => goToPage(item)}
                      className={`tabular-nums min-w-[30px] cursor-pointer rounded-lg border px-2 py-1.5 font-mono text-xs font-semibold transition-colors ${
                        item === safePage
                          ? 'border-amber-300/40 bg-amber-300/15 text-amber-200'
                          : 'border-white/[0.06] bg-transparent text-zinc-400 hover:border-white/15 hover:text-zinc-200'
                      }`}
                    >
                      {item}
                    </button>
                  )
                )}

                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => goToPage(safePage + 1)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-white/[0.08] bg-[#08090c] px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-white/20 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Next
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
