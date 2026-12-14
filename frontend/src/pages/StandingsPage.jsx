import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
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

  return (
    <div className="mx-auto max-w-6xl px-4 py-7 pb-16 sm:px-6">
      {/* Header */}
      <div className="mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div className="flex items-center gap-3.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-300/20 bg-amber-300/[0.08] text-amber-300">
            <Trophy className="h-5 w-5" />
          </div>
          <div>
            <p className="font-mono text-[11px] font-medium uppercase tracking-wider text-zinc-400">
              Premier League · 2026/27
            </p>
            <h1 className="font-display text-2xl font-bold text-white sm:text-3xl">Standings</h1>
          </div>
        </div>

        {freshness?.standings_published_at && (
          <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.02] px-3 py-1 font-mono text-[11px] text-zinc-400">
            <Clock className="h-3 w-3 text-zinc-500" />
            Updated {new Date(freshness.standings_published_at).toLocaleDateString()}
          </span>
        )}
      </div>

      {loading ? (
        <div className="h-96 animate-pulse rounded-2xl border border-white/[0.07] bg-[#0d0f14]" />
      ) : error ? (
        <div className="mx-auto max-w-lg rounded-2xl border border-rose-500/25 bg-[#0d0f14] p-8 text-center">
          <AlertCircle className="mx-auto mb-3 h-7 w-7 text-rose-400" />
          <p className="text-xs text-zinc-300">{error}</p>
          <button
            type="button"
            onClick={reload}
            className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Retry
          </button>
        </div>
      ) : rows.length === 0 ? (
        <div className="rounded-2xl border border-white/[0.07] bg-[#0d0f14] p-10 text-center text-xs text-zinc-400">
          Standings table not yet populated.
        </div>
      ) : (
        <div className="space-y-3">
          <div className="overflow-hidden rounded-2xl border border-white/[0.07] bg-[#0d0f14]">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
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
                        ? 'border-l-2 border-l-amber-300'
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

                    return (
                      <tr
                        key={row.team_id}
                        onClick={() =>
                          navigate(
                            `/?view=all&search=${encodeURIComponent(row.team.short_name || row.team.name)}`
                          )
                        }
                        title={`View ${row.team.short_name} fixtures`}
                        className={`cursor-pointer transition-colors hover:bg-white/[0.03] ${zoneBar}`}
                      >
                        <td className="tabular-nums px-4 py-3 font-mono text-xs font-semibold text-zinc-400">
                          {row.rank}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2.5">
                            <TeamCrest team={row.team} size="xs" />
                            <span className="font-medium text-zinc-100">{row.team.name}</span>
                          </div>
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
                        <td className="tabular-nums px-4 py-3 text-right font-mono text-sm font-bold text-white">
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
                <span className="h-2.5 w-0.5 rounded-full bg-amber-300" />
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
