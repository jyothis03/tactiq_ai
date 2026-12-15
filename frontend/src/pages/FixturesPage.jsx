import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileCheck2,
  RefreshCw,
  Search,
  Trophy,
  X,
} from 'lucide-react';
import { fetchFixtures } from '../services/api';
import { isFixtureAwaitingFt, isFixtureInActiveWindow, isFixtureLive } from '../lib/utils';
import { TeamCrest } from '../components/ui/TeamCrest';
import { AnimatedTabs } from '../components/ui/AnimatedTabs';

const VIEW_TABS = [
  { id: 'upcoming', label: 'Upcoming', icon: CalendarDays },
  { id: 'results', label: 'Results', icon: FileCheck2 },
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

const formatRelative = (iso, relativeTo) => {
  if (!iso) return null;
  const diffMin = Math.round((relativeTo - new Date(iso).getTime()) / 60000);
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

const buildMatchdayWindow = (matchdays, anchorMd, windowSize = 9) => {
  if (!matchdays.length) return { items: [], hasStartGap: false, hasEndGap: false };
  if (matchdays.length <= windowSize) {
    return { items: matchdays, hasStartGap: false, hasEndGap: false };
  }

  const idx = Math.max(0, matchdays.indexOf(anchorMd));
  const half = Math.floor(windowSize / 2);
  let start = Math.max(0, idx - half);
  let end = start + windowSize;
  if (end > matchdays.length) {
    end = matchdays.length;
    start = Math.max(0, end - windowSize);
  }

  return {
    items: matchdays.slice(start, end),
    hasStartGap: start > 1,
    hasEndGap: end < matchdays.length - 1,
    showFirst: start > 0,
    showLast: end < matchdays.length,
  };
};

const FeaturedMatch = ({ fixture }) => {
  const kickoff = formatKickoff(fixture.utc_kickoff);

  return (
    <Link to={`/matches/${fixture.id}`} className="featured-match">
      <div className="featured-top">
        <span className="eyebrow"><span className="status-dot" /> Next kickoff</span>
        <span className="score-type">{kickoff.shortDate} · {kickoff.time}</span>
      </div>
      <div className="featured-teams">
        <div><TeamCrest team={fixture.home_team} size="md" /><span>{fixture.home_team.short_name}</span></div>
        <span className="featured-versus" aria-hidden="true">v</span>
        <div><TeamCrest team={fixture.away_team} size="md" /><span>{fixture.away_team.short_name}</span></div>
      </div>
      <span className="featured-link">Match centre <ArrowUpRight aria-hidden="true" size={15} /></span>
    </Link>
  );
};

const FixtureTile = ({ fixture }) => {
  const kickoff = formatKickoff(fixture.utc_kickoff);
  const finished = ['FINISHED', 'AWARDED'].includes(fixture.status);
  const live = isFixtureLive(fixture);
  const pending = isFixtureAwaitingFt(fixture);
  const postponed = ['POSTPONED', 'CANCELLED'].includes(fixture.status);
  const hasScore = fixture.home_score != null && fixture.away_score != null;
  const status = live ? 'Live' : pending ? 'Pending' : finished ? 'Full time'
    : postponed ? fixture.status.toLowerCase() : kickoff.time;

  return (
    <Link to={`/matches/${fixture.id}`} className="fixture-tile" data-live={live || undefined}>
      <span className="fixture-time">
        <span>{kickoff.shortDate}</span>
        <strong className={live ? 'live-label' : postponed ? 'text-rose-300' : undefined}>
          {live && <span className="status-dot" />}{status}
        </strong>
      </span>
      <span className="fixture-clubs">
        {[fixture.home_team, fixture.away_team].map((team, index) => {
          const score = index === 0 ? fixture.home_score : fixture.away_score;
          const other = index === 0 ? fixture.away_score : fixture.home_score;
          return (
            <span key={index} className="fixture-club">
              <TeamCrest team={team} size="sm" />
              <span className="fixture-name">{team.short_name}</span>
              {hasScore ? (
                <strong className={finished && score < other ? 'fixture-score score-muted' : 'fixture-score'}>{score}</strong>
              ) : team.rank ? <span className="fixture-rank">#{team.rank}</span> : null}
            </span>
          );
        })}
      </span>
      <span className="fixture-action">
        {fixture.has_saved_report && (
          <span className="saved-report-icon" title="Match outlook saved" aria-label="Match outlook saved">
            <FileCheck2 aria-hidden="true" size={15} />
          </span>
        )}
        <ChevronRight aria-hidden="true" size={17} />
      </span>
    </Link>
  );
};

export const FixturesPage = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialSearch = searchParams.get('search') || '';
  const initialView = ['upcoming', 'results', 'all'].includes(searchParams.get('view'))
    ? searchParams.get('view')
    : 'upcoming';
  const initialMd = searchParams.get('md') || 'ALL';

  const [view, setView] = useState(initialView);
  const [selectedMatchday, setSelectedMatchday] = useState(initialMd);
  const [railCenterMd, setRailCenterMd] = useState(null);
  const [search, setSearch] = useState(initialSearch);
  const [page, setPage] = useState(1);
  const [snapshot, setSnapshot] = useState(null);
  const data = snapshot?.payload;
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
      setSnapshot({ payload: res, receivedAt: Date.now() });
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
        setSnapshot({ payload: res, receivedAt: Date.now() });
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
        .then((res) => setSnapshot({ payload: res, receivedAt: Date.now() }))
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
  const relativeUpdated = formatRelative(freshness?.last_successful_refresh, snapshot?.receivedAt);
  const pageNumbers = buildPageRange(safePage, totalPages);

  const defaultAnchorMd =
    selectedMatchday !== 'ALL'
      ? Number(selectedMatchday)
      : railCenterMd ?? data?.fixtures?.[0]?.matchday ?? matchdays[0] ?? 1;
  const mdWindow = buildMatchdayWindow(matchdays, defaultAnchorMd, 9);

  const stepMatchdayRail = (delta) => {
    if (!matchdays.length) return;
    if (selectedMatchday !== 'ALL') {
      const idx = matchdays.indexOf(Number(selectedMatchday));
      const nextIdx = Math.max(0, Math.min(matchdays.length - 1, idx + delta));
      handleMatchdayChange(String(matchdays[nextIdx]));
      return;
    }
    const idx = Math.max(0, matchdays.indexOf(defaultAnchorMd));
    const nextIdx = Math.max(0, Math.min(matchdays.length - 1, idx + delta * 5));
    setRailCenterMd(matchdays[nextIdx]);
  };

  const featuredFixture = !loading && !error && view === 'upcoming' && initialMd === 'ALL' && !initialSearch
    ? data?.fixtures?.find((fixture) => ['TIMED', 'SCHEDULED'].includes(fixture.status)
      && new Date(fixture.utc_kickoff).getTime() > snapshot.receivedAt)
    : null;

  return (
    <div className="page-shell page-content">
      <section className="matchday-hero" aria-labelledby="matchday-title">
        <div className="matchday-intro">
          <p className="eyebrow hero-league"><Trophy aria-hidden="true" size={15} /> Premier League <span>2026/27</span></p>
          <h1 id="matchday-title">Matchday<span>.</span></h1>
          <p className="hero-description">Fixtures, scores and tactical analysis.</p>
        </div>
        {featuredFixture && <FeaturedMatch fixture={featuredFixture} />}
      </section>

      <section aria-labelledby="fixtures-title" className="fixture-section">
        <div className="section-heading">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 id="fixtures-title">Fixtures</h2>
            {!loading && !error && freshness?.has_data && (
              <span className="section-count">{totalFixturesCount} {totalFixturesCount === 1 ? 'match' : 'matches'}</span>
            )}
          </div>
          {freshness && (
            <Link to="/status" className="freshness-badge" data-stale={freshness.is_stale || undefined}>
              {freshness.is_stale ? <AlertTriangle size={14} aria-hidden="true" /> : <Clock size={14} aria-hidden="true" />}
              {relativeUpdated ? `Updated ${relativeUpdated}` : 'No sync yet'}
            </Link>
          )}
        </div>

        <div className="fixture-tools">
          <AnimatedTabs
            tabs={VIEW_TABS}
            activeTab={view}
            onChange={handleViewChange}
            size="sm"
            ariaLabel="Fixture view"
          />

          <div className="fixture-filters">
            <select
              value={selectedMatchday}
              onChange={(event) => handleMatchdayChange(event.target.value)}
              aria-label="Filter by matchday"
              className="matchday-select"
            >
              <option value="ALL">All matchdays</option>
              {matchdays.map((md) => <option key={md} value={String(md)}>Matchday {md}</option>)}
            </select>

            <form onSubmit={handleSearchSubmit} className="fixture-search" role="search">
              <button type="submit" aria-label="Search fixtures" className="search-submit">
                <Search size={17} aria-hidden="true" />
              </button>
              <input
                type="text"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search fixtures"
                aria-label="Search club or stadium"
              />
              {search && (
                <button type="button" onClick={clearSearch} aria-label="Clear search" className="search-clear">
                  <X size={16} aria-hidden="true" />
                </button>
              )}
            </form>
          </div>
        </div>

        {matchdays.length > 1 && !loading && !error && (
          <div className="matchday-rail" role="group" aria-label="Select a matchday">
            <span className="eyebrow rail-label">Matchday</span>
            <button
              type="button"
              className="rail-all-btn"
              onClick={() => {
                setRailCenterMd(null);
                handleMatchdayChange('ALL');
              }}
              aria-pressed={selectedMatchday === 'ALL'}
            >
              All
            </button>
            <span className="rail-divider" aria-hidden="true" />

            <div className="matchday-stepper">
              <button
                type="button"
                className="rail-nav-btn"
                onClick={() => stepMatchdayRail(-1)}
                disabled={
                  selectedMatchday !== 'ALL'
                    ? matchdays.indexOf(Number(selectedMatchday)) <= 0
                    : mdWindow.items[0] === matchdays[0]
                }
                aria-label="Previous matchdays"
              >
                <ChevronLeft size={15} aria-hidden="true" />
              </button>

              <div className="matchday-pills">
                {mdWindow.showFirst && (
                  <>
                    <button
                      type="button"
                      className="rail-edge-btn"
                      onClick={() => handleMatchdayChange(String(matchdays[0]))}
                      aria-label={`Matchday ${matchdays[0]}`}
                      aria-pressed={String(selectedMatchday) === String(matchdays[0])}
                    >
                      {matchdays[0]}
                    </button>
                    {mdWindow.hasStartGap && <span className="rail-ellipsis" aria-hidden="true">…</span>}
                  </>
                )}

                {mdWindow.items.map((md, idx) => {
                  const isActive = String(selectedMatchday) === String(md);
                  const isOuter = !isActive && (idx < 2 || idx >= mdWindow.items.length - 2);
                  return (
                    <button
                      key={md}
                      type="button"
                      className={isOuter ? 'rail-outer-pill' : undefined}
                      onClick={() => handleMatchdayChange(String(md))}
                      aria-label={`Matchday ${md}`}
                      aria-pressed={isActive}
                    >
                      {md}
                    </button>
                  );
                })}

                {mdWindow.showLast && (
                  <>
                    {mdWindow.hasEndGap && <span className="rail-ellipsis" aria-hidden="true">…</span>}
                    <button
                      type="button"
                      className="rail-edge-btn"
                      onClick={() => handleMatchdayChange(String(matchdays[matchdays.length - 1]))}
                      aria-label={`Matchday ${matchdays[matchdays.length - 1]}`}
                      aria-pressed={String(selectedMatchday) === String(matchdays[matchdays.length - 1])}
                    >
                      {matchdays[matchdays.length - 1]}
                    </button>
                  </>
                )}
              </div>

              <button
                type="button"
                className="rail-nav-btn"
                onClick={() => stepMatchdayRail(1)}
                disabled={
                  selectedMatchday !== 'ALL'
                    ? matchdays.indexOf(Number(selectedMatchday)) >= matchdays.length - 1
                    : mdWindow.items[mdWindow.items.length - 1] === matchdays[matchdays.length - 1]
                }
                aria-label="Next matchdays"
              >
                <ChevronRight size={15} aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {loading ? (
          <div className="fixture-grid" role="status" aria-label="Loading fixtures">
            {Array.from({ length: 6 }, (_, index) => (
              <div key={index} className="fixture-skeleton" aria-hidden="true" />
            ))}
          </div>
        ) : error ? (
          <div className="empty-panel" role="alert">
            <AlertCircle className="text-rose-300" size={25} aria-hidden="true" />
            <h3>Unable to load fixtures</h3>
            <p>{error}</p>
            <button type="button" onClick={() => reloadFixtures()} className="button-primary">
              <RefreshCw size={15} aria-hidden="true" /> Retry
            </button>
          </div>
        ) : !freshness?.has_data ? (
          <div className="empty-panel">
            <CalendarDays size={25} aria-hidden="true" />
            <h3>No fixtures loaded yet</h3>
            <p>Waiting for the first Premier League fixture sync.</p>
            <Link to="/status" className="button-secondary">View data status <ArrowUpRight size={15} aria-hidden="true" /></Link>
          </div>
        ) : activePageGroups.length === 0 ? (
          <div className="empty-panel">
            <Search size={25} aria-hidden="true" />
            <h3>No fixtures match your filters</h3>
            <p>Try a different club or matchday.</p>
          </div>
        ) : (
          <div className="fixture-groups">
            {activePageGroups.map(([groupLabel, items]) => (
              <section key={groupLabel} className="matchday-group">
                <div className="matchday-heading">
                  <h3>{groupLabel}</h3>
                  <span>{items.length} {items.length === 1 ? 'match' : 'matches'}</span>
                </div>
                <div className="fixture-grid">
                  {items.map((fixture) => <FixtureTile key={fixture.id} fixture={fixture} />)}
                </div>
              </section>
            ))}

            <div className="fixture-pagination">
              <span>Page {safePage} of {totalPages} · {totalFixturesCount} {totalFixturesCount === 1 ? 'fixture' : 'fixtures'}</span>
              {totalPages > 1 && (
                <nav aria-label="Fixture pages" className="page-buttons">
                  <button type="button" disabled={safePage <= 1} onClick={() => goToPage(safePage - 1)} aria-label="Previous page">
                    <ChevronLeft size={16} aria-hidden="true" />
                  </button>
                  {pageNumbers.map((item, index) => item === '...' ? (
                    <span key={`dots-${index}`} aria-hidden="true">…</span>
                  ) : (
                    <button type="button" key={item} onClick={() => goToPage(item)} aria-label={`Page ${item}`} aria-current={item === safePage ? 'page' : undefined}>
                      {item}
                    </button>
                  ))}
                  <button type="button" disabled={safePage >= totalPages} onClick={() => goToPage(safePage + 1)} aria-label="Next page">
                    <ChevronRight size={16} aria-hidden="true" />
                  </button>
                </nav>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
