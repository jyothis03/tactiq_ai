import { useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  BarChart2,
  CalendarClock,
  CheckCircle2,
  Database,
  GitBranch,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import { fetchIngestionStatus } from '../services/api';

const STATUS_BADGE = {
  SUCCESS: 'border-emerald-400/30 bg-emerald-400/10 text-emerald-300',
  PARTIAL: 'border-amber-300/30 bg-amber-300/10 text-amber-200',
  FAILED: 'border-rose-400/30 bg-rose-400/10 text-rose-300',
  RUNNING: 'border-sky-400/30 bg-sky-400/10 text-sky-200',
};

export const IngestionStatusPage = () => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    document.title = 'Ingestion Pipelines — Tactiq';
  }, []);

  const reload = async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await fetchIngestionStatus());
    } catch (err) {
      setError(err.message || 'Unable to load pipeline status.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    fetchIngestionStatus()
      .then((res) => {
        if (cancelled) return;
        setData(res);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err.message || 'Unable to load pipeline status.');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const freshness = data?.freshness;
  const runs = data?.runs || [];

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-7 pb-16 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-300/20 bg-amber-300/[0.08] text-amber-300">
            <GitBranch className="h-5 w-5" />
          </div>
          <div>
            <p className="font-mono text-[11px] font-medium uppercase tracking-wider text-zinc-400">
              Scheduled Jobs &amp; Data Health
            </p>
            <h1 className="font-display text-2xl font-bold text-white sm:text-3xl">
              Ingestion Pipelines
            </h1>
          </div>
        </div>

        <button
          type="button"
          onClick={reload}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-white/[0.09] bg-[#0d0f14] px-3.5 py-2 text-xs font-medium text-zinc-200 transition-colors hover:border-white/20"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      {loading ? (
        <div className="h-64 animate-pulse rounded-2xl border border-white/[0.07] bg-[#0d0f14]" />
      ) : error ? (
        <div className="rounded-2xl border border-rose-500/25 bg-[#0d0f14] p-8 text-center">
          <AlertCircle className="mx-auto mb-3 h-7 w-7 text-rose-400" />
          <p className="text-xs text-zinc-300">{error}</p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-2xl border border-white/[0.07] bg-[#0d0f14] p-4">
              <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                <Database className="h-3.5 w-3.5 text-amber-300" />
                Active Dataset
              </span>
              <p className="mt-2 tabular-nums font-mono text-lg font-bold text-white">
                {freshness?.fixtures_count ?? 0} fixtures · {freshness?.standings_count ?? 0} clubs
              </p>
              <span className="mt-1 inline-block font-mono text-[11px] text-zinc-500">
                2026/27 Premier League
              </span>
            </div>

            <div className="rounded-2xl border border-white/[0.07] bg-[#0d0f14] p-4">
              <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                <Activity className="h-3.5 w-3.5 text-amber-300" />
                Schedule Sync (6h)
              </span>
              <p className="mt-2 tabular-nums font-mono text-xs font-semibold text-zinc-200">
                {freshness?.last_successful_refresh
                  ? new Date(freshness.last_successful_refresh).toLocaleString()
                  : 'None yet'}
              </p>
              <span className="mt-1 inline-block font-mono text-[11px] text-zinc-500">
                {freshness?.is_stale ? 'Stale (>12h)' : 'Healthy'}
              </span>
            </div>

            <div className="rounded-2xl border border-white/[0.07] bg-[#0d0f14] p-4">
              <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                <BarChart2 className="h-3.5 w-3.5 text-sky-300" />
                Team Stats (2x/wk)
              </span>
              <p className="mt-2 tabular-nums font-mono text-xs font-semibold text-zinc-200">
                {freshness?.last_stats_refresh
                  ? new Date(freshness.last_stats_refresh).toLocaleString()
                  : 'Not run yet'}
              </p>
              <span className="mt-1 inline-block font-mono text-[11px] text-zinc-500">
                xG, shots &amp; possession
              </span>
            </div>

            <div className="rounded-2xl border border-white/[0.07] bg-[#0d0f14] p-4">
              <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                <CalendarClock className="h-3.5 w-3.5 text-amber-300" />
                24h Match Prep (6h)
              </span>
              <p className="mt-2 tabular-nums font-mono text-xs font-semibold text-zinc-200">
                {freshness?.last_analysis_run
                  ? new Date(freshness.last_analysis_run).toLocaleString()
                  : 'Not run yet'}
              </p>
              <span className="mt-1 inline-block font-mono text-[11px] text-zinc-500">
                Pre-builds &le;24h kickoffs
              </span>
            </div>
          </div>

          <div className="overflow-hidden rounded-2xl border border-white/[0.07] bg-[#0d0f14]">
            <div className="border-b border-white/[0.06] px-5 py-3">
              <h2 className="font-display text-sm font-semibold text-white">Recent Pipeline Runs</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/[0.06] bg-white/[0.02] font-mono text-[11px] uppercase text-zinc-500">
                  <tr>
                    <th className="px-4 py-3">Run</th>
                    <th className="px-4 py-3">Source</th>
                    <th className="px-4 py-3">Job</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Rows</th>
                    <th className="px-4 py-3">Full Table</th>
                    <th className="px-4 py-3">Completed</th>
                    <th className="px-4 py-3">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.045]">
                  {runs.map((r) => (
                    <tr key={r.id} className="hover:bg-white/[0.02]">
                      <td className="tabular-nums px-4 py-3 font-mono text-zinc-500">#{r.id}</td>
                      <td className="px-4 py-3 font-mono text-zinc-200">{r.provider}</td>
                      <td className="px-4 py-3 font-mono text-zinc-300">{r.job_name}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                            STATUS_BADGE[r.status] || STATUS_BADGE.RUNNING
                          }`}
                        >
                          {r.status === 'FAILED' && <XCircle className="h-3 w-3" />}
                          {r.status === 'PARTIAL' && <AlertTriangle className="h-3 w-3" />}
                          {r.status === 'SUCCESS' && <CheckCircle2 className="h-3 w-3" />}
                          {r.status}
                        </span>
                      </td>
                      <td className="tabular-nums px-4 py-3 font-mono text-zinc-300">
                        {r.rows_upserted}
                      </td>
                      <td className="px-4 py-3 font-mono text-zinc-400">
                        {r.is_complete_table ? 'Yes' : 'No'}
                      </td>
                      <td className="tabular-nums px-4 py-3 font-mono text-zinc-400">
                        {r.finished_at ? new Date(r.finished_at).toLocaleString() : '—'}
                      </td>
                      <td className="max-w-xs truncate px-4 py-3 text-zinc-400">
                        {r.error_summary || 'OK'}
                      </td>
                    </tr>
                  ))}
                  {runs.length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-zinc-500">
                        No pipeline runs recorded yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
