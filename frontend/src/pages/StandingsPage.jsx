import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, Clock, RefreshCw, Trophy } from 'lucide-react';
import { fetchStandings } from '../services/api';
import { TeamCrest } from '../components/ui/TeamCrest';

const FormChips = ({ rawForm }) => {
  if (!rawForm) return <span className="text-[11px] text-zinc-600">—</span>;
  const items = rawForm
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean)
    .slice(-5);

  return (
    <div className="inline-flex items-center gap-1">
      {items.map((res, i) => {
        const cls =
          res === 'W'
            ? 'bg-emerald-400/15 text-emerald-300 border-emerald-400/30'
            : res === 'D'
              ? 'bg-zinc-500/15 text-zinc-300 border-zinc-500/30'
              : 'bg-rose-400/15 text-rose-300 border-rose-400/30';
        return (
          <span
            key={i}
            className={`flex h-5 w-5 items-center justify-center rounded border font-mono text-[10px] font-bold ${cls}`}
          >
            {res}
          </span>
        );
      })}
    </div>
  );
};

export const StandingsPage = () => {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    document.title = 'Standings — Tactiq';
  }, []);

  const reload = async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await fetchStandings());
    } catch (err) {
      setError(err.message || 'Unable to load standings.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    fetchStandings()
      .then((res) => {
        if (cancelled) return;
        setData(res);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err.message || 'Unable to load standings.');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const rows = data?.standings || [];
  const freshness = data?.freshness;
  const leader = rows.find((row) => row.rank === 1);

  return (
    <div className="page-shell page-content">
      <div className="screen-intro">
        <div>
          <p className="eyebrow"><Trophy aria-hidden="true" size={15} /> Premier League · 2026/27</p>
          <h1>Standings</h1>
        </div>
        {!loading && !error && leader && (
          <div className="flex items-center gap-3 rounded-lg border border-white/15 bg-black/20 px-3.5 py-2.5">
            <TeamCrest team={leader.team} size="md" />
            <div>
              <p className="text-xs text-zinc-400">League leader · {leader.points} pts</p>
              <p className="font-bold text-white">{leader.team.name}</p>
            </div>
          </div>
        )}
      </div>

      {loading ? (
        <div className="h-96 animate-pulse rounded-2xl border border-white/[0.07] bg-[var(--panel)]" />
      ) : error ? (
        <div className="empty-panel" role="alert">
          <AlertCircle className="text-rose-300" size={25} aria-hidden="true" />
          <h3>Unable to load standings</h3>
          <p>{error}</p>
          <button
            type="button"
            onClick={reload}
            className="button-primary"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Retry
          </button>
        </div>
      ) : rows.length === 0 ? (
        <div className="empty-panel">
          <Trophy size={25} aria-hidden="true" />
          <h3>Standings not available yet</h3>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="data-panel overflow-hidden rounded-xl border">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-4 py-3.5 sm:px-5">
              <h2 id="standings-table-title" className="text-base font-bold">League table</h2>
              {freshness?.standings_published_at && (
                <span className="freshness-badge"><Clock size={14} aria-hidden="true" /> Updated {new Date(freshness.standings_published_at).toLocaleDateString()}</span>
              )}
            </div>
            <div className="overflow-x-auto" tabIndex={0} role="region" aria-labelledby="standings-table-title">
              <table className="data-table standings-table w-full min-w-[280px] text-left text-sm" aria-labelledby="standings-table-title">
                <thead className="border-b border-white/[0.07] bg-white/[0.02] font-mono text-[11px] uppercase text-zinc-500">
                  <tr>
                    <th className="w-12 px-4 py-3">#</th>
                    <th className="px-4 py-3">Club</th>
                    <th className="px-3 py-3 text-center">PL</th>
                    <th className="px-3 py-3 text-center">W</th>
                    <th className="px-3 py-3 text-center">D</th>
                    <th className="px-3 py-3 text-center">L</th>
                    <th className="hidden px-3 py-3 text-center sm:table-cell">GF</th>
                    <th className="hidden px-3 py-3 text-center sm:table-cell">GA</th>
                    <th className="px-3 py-3 text-center">GD</th>
                    <th className="hidden px-4 py-3 text-center md:table-cell">Form</th>
                    <th className="px-4 py-3 text-right">PTS</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.045]">
                  {rows.map((row) => {
                    const zoneBar =
                      row.rank <= 4
                        ? 'border-l-2 border-l-lime-300'
                        : row.rank === 5
                          ? 'border-l-2 border-l-sky-400/75'
                          : row.rank >= 18
                            ? 'border-l-2 border-l-rose-400/75'
                            : 'border-l-2 border-l-transparent';

                    const gdColor =
                      row.gd > 0
                        ? 'text-emerald-300'
                        : row.gd < 0
                          ? 'text-rose-300'
                          : 'text-zinc-400';

                    const fixturePath = `/?view=all&search=${encodeURIComponent(row.team.short_name || row.team.name)}`;

                    return (
                      <tr
                        key={row.team_id}
                        onClick={() => navigate(fixturePath)}
                        title={`View ${row.team.short_name} fixtures`}
                        className={`cursor-pointer transition-colors hover:bg-white/[0.03] ${zoneBar}`}
                      >
                        <td className="tabular-nums px-4 py-3 font-mono text-xs font-semibold text-zinc-400">
                          {row.rank}
                        </td>
                        <td className="px-4 py-3">
                          <Link to={fixturePath} className="standings-club" aria-label={row.team.name} onClick={(event) => event.stopPropagation()}>
                            <TeamCrest team={row.team} size="sm" />
                            <span className="standings-full-name">{row.team.name}</span>
                            <span className="standings-short-name" aria-hidden="true">{row.team.short_name || row.team.name}</span>
                          </Link>
                        </td>
                        <td className="tabular-nums px-3 py-3 text-center font-mono text-xs text-zinc-300">
                          {row.played}
                        </td>
                        <td className="tabular-nums px-3 py-3 text-center font-mono text-xs text-zinc-300">
                          {row.won}
                        </td>
                        <td className="tabular-nums px-3 py-3 text-center font-mono text-xs text-zinc-400">
                          {row.drawn}
                        </td>
                        <td className="tabular-nums px-3 py-3 text-center font-mono text-xs text-zinc-400">
                          {row.lost}
                        </td>
                        <td className="tabular-nums hidden px-3 py-3 text-center font-mono text-xs text-zinc-400 sm:table-cell">
                          {row.gf}
                        </td>
                        <td className="tabular-nums hidden px-3 py-3 text-center font-mono text-xs text-zinc-400 sm:table-cell">
                          {row.ga}
                        </td>
                        <td className={`tabular-nums px-3 py-3 text-center font-mono text-xs ${gdColor}`}>
                          {row.gd > 0 ? `+${row.gd}` : row.gd}
                        </td>
                        <td className="hidden px-4 py-3 text-center md:table-cell">
                          <FormChips rawForm={row.form} />
                        </td>
                        <td className="standings-points tabular-nums px-4 py-3 text-right font-mono text-sm">
                          {row.points}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 px-1 text-[11px] text-zinc-500">
            <div className="flex flex-wrap items-center gap-4">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-0.5 rounded-full bg-lime-300" />
                Champions League (1–4)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-0.5 rounded-full bg-sky-400" />
                Europa League (5)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-0.5 rounded-full bg-rose-400" />
                Relegation (18–20)
              </span>
            </div>
            <span>Select any club to view its full-season schedule</span>
          </div>
        </div>
      )}
    </div>
  );
};
