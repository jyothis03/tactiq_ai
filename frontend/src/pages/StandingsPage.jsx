import { useEffect, useState } from 'react';
import { AlertCircle, Clock, RefreshCw } from 'lucide-react';
import { fetchStandings } from '../services/api';
import { TeamCrest } from '../components/ui/TeamCrest';

export const StandingsPage = () => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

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

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 pb-16 sm:px-6">
      <div className="mb-6 flex flex-col justify-between gap-4 md:flex-row md:items-end">
        <div>
          <span className="font-mono text-xs font-semibold uppercase tracking-widest text-amber-300">
            2026/27 Premier League Table
          </span>
          <h1 className="mt-1 font-display text-3xl font-bold text-white sm:text-4xl">
            Verified League Standings
          </h1>
        </div>
        {freshness?.standings_published_at && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-zinc-900/80 px-3.5 py-1.5 font-mono text-xs text-zinc-300">
            <Clock className="h-3.5 w-3.5 text-amber-300" />
            Published {new Date(freshness.standings_published_at).toLocaleString()}
          </span>
        )}
      </div>

      {loading ? (
        <div className="h-96 animate-pulse rounded-2xl border border-white/10 bg-zinc-900/60" />
      ) : error ? (
        <div className="mx-auto max-w-lg rounded-2xl border border-rose-500/30 bg-zinc-900/90 p-8 text-center">
          <AlertCircle className="mx-auto mb-3 h-8 w-8 text-rose-400" />
          <p className="text-sm text-zinc-300">{error}</p>
          <button
            type="button"
            onClick={reload}
            className="mt-4 inline-flex cursor-pointer items-center gap-2 rounded-xl bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Retry
          </button>
        </div>
      ) : rows.length === 0 ? (
        <div className="rounded-2xl border border-white/10 bg-zinc-900/60 p-10 text-center text-sm text-zinc-400">
          No published standings snapshot yet. Run <code className="text-amber-200">sync-primary</code>.
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-zinc-900/75 backdrop-blur-xl">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-white/[0.08] bg-zinc-950/60 font-mono text-[11px] uppercase text-zinc-400">
                <tr>
                  <th className="px-4 py-3.5 w-12">#</th>
                  <th className="px-4 py-3.5">Club</th>
                  <th className="px-3 py-3.5 text-center">P</th>
                  <th className="px-3 py-3.5 text-center">W</th>
                  <th className="px-3 py-3.5 text-center">D</th>
                  <th className="px-3 py-3.5 text-center">L</th>
                  <th className="px-3 py-3.5 text-center hidden sm:table-cell">GF</th>
                  <th className="px-3 py-3.5 text-center hidden sm:table-cell">GA</th>
                  <th className="px-3 py-3.5 text-center">GD</th>
                  <th className="px-4 py-3.5 text-right">Pts</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {rows.map((row) => {
                  const zoneColor =
                    row.rank <= 4
                      ? 'border-l-2 border-l-amber-300'
                      : row.rank >= 18
                        ? 'border-l-2 border-l-rose-400/70'
                        : '';
                  return (
                    <tr
                      key={row.team_id}
                      className={`transition-colors hover:bg-white/[0.03] ${zoneColor}`}
                    >
                      <td className="px-4 py-3 font-mono text-xs font-bold text-zinc-300">
                        {row.rank}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2.5">
                          <TeamCrest team={row.team} size="xs" />
                          <span className="font-display font-semibold text-white">
                            {row.team.name}
                          </span>
                        </div>
                      </td>
                      <td className="px-3 py-3 text-center font-mono text-xs text-zinc-300">
                        {row.played}
                      </td>
                      <td className="px-3 py-3 text-center font-mono text-xs text-zinc-300">
                        {row.won}
                      </td>
                      <td className="px-3 py-3 text-center font-mono text-xs text-zinc-400">
                        {row.drawn}
                      </td>
                      <td className="px-3 py-3 text-center font-mono text-xs text-zinc-400">
                        {row.lost}
                      </td>
                      <td className="px-3 py-3 text-center font-mono text-xs text-zinc-400 hidden sm:table-cell">
                        {row.gf}
                      </td>
                      <td className="px-3 py-3 text-center font-mono text-xs text-zinc-400 hidden sm:table-cell">
                        {row.ga}
                      </td>
                      <td className="px-3 py-3 text-center font-mono text-xs text-zinc-300">
                        {row.gd > 0 ? `+${row.gd}` : row.gd}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-sm font-bold text-amber-200">
                        {row.points}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
