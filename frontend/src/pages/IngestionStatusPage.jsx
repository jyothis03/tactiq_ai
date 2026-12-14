import { useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Database,
  RefreshCw,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { fetchIngestionStatus } from '../services/api';

const STATUS_BADGE = {
  SUCCESS: 'border-emerald-400/35 bg-emerald-400/10 text-emerald-300',
  PARTIAL: 'border-amber-300/35 bg-amber-300/10 text-amber-200',
  FAILED: 'border-rose-400/35 bg-rose-400/10 text-rose-300',
  RUNNING: 'border-sky-400/35 bg-sky-400/10 text-sky-200',
};

export const IngestionStatusPage = () => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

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
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-8 pb-16 sm:px-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <span className="font-mono text-xs font-semibold uppercase tracking-widest text-amber-300">
            Data Quality &amp; Observability
          </span>
          <h1 className="mt-1 font-display text-3xl font-bold text-white sm:text-4xl">
            Ingestion Pipeline Status
          </h1>
        </div>
        <button
          type="button"
          onClick={reload}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-white/10 bg-zinc-900/80 px-3.5 py-2 text-xs font-semibold text-zinc-200 hover:border-white/25"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh Status
        </button>
      </div>

      {loading ? (
        <div className="h-64 animate-pulse rounded-2xl border border-white/10 bg-zinc-900/60" />
      ) : error ? (
        <div className="rounded-2xl border border-rose-500/30 bg-zinc-900/90 p-8 text-center">
          <AlertCircle className="mx-auto mb-3 h-8 w-8 text-rose-400" />
          <p className="text-sm text-zinc-300">{error}</p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/75 p-5">
              <span className="flex items-center gap-1.5 font-mono text-[11px] uppercase text-zinc-400">
                <Database className="h-3.5 w-3.5 text-amber-300" />
                Published Dataset
              </span>
              <p className="mt-2 font-mono text-xl font-bold text-white">
                {freshness?.fixtures_count ?? 0} fixtures • {freshness?.standings_count ?? 0} clubs
              </p>
            </div>

            <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/75 p-5">
              <span className="flex items-center gap-1.5 font-mono text-[11px] uppercase text-zinc-400">
                <Activity className="h-3.5 w-3.5 text-amber-300" />
                Primary Refresh (6h)
              </span>
              <p className="mt-2 font-mono text-sm font-semibold text-zinc-200">
                {freshness?.last_successful_refresh
                  ? new Date(freshness.last_successful_refresh).toLocaleString()
                  : 'None yet'}
              </p>
              <span className="mt-1 inline-block font-mono text-[11px] text-zinc-500">
                Status: {freshness?.is_stale ? 'Stale (>12h)' : 'Fresh'}
              </span>
            </div>

            <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/75 p-5">
              <span className="flex items-center gap-1.5 font-mono text-[11px] uppercase text-zinc-400">
                <CheckCircle2 className="h-3.5 w-3.5 text-sky-300" />
                StrikerAPI Stats (2x/wk)
              </span>
              <p className="mt-2 font-mono text-sm font-semibold text-zinc-200">
                {freshness?.last_stats_refresh
                  ? new Date(freshness.last_stats_refresh).toLocaleString()
                  : 'Not run yet'}
              </p>
              <span className="mt-1 inline-block font-mono text-[11px] text-zinc-500">
                Optional xG &amp; shots
              </span>
            </div>

            <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/75 p-5">
              <span className="flex items-center gap-1.5 font-mono text-[11px] uppercase text-zinc-400">
                <Sparkles className="h-3.5 w-3.5 text-amber-300" />
                24h Auto-Analysis (6h)
              </span>
              <p className="mt-2 font-mono text-sm font-semibold text-zinc-200">
                {freshness?.last_analysis_run
                  ? new Date(freshness.last_analysis_run).toLocaleString()
                  : 'Not run yet'}
              </p>
              <span className="mt-1 inline-block font-mono text-[11px] text-zinc-500">
                Pre-analyzes &le;24h kickoffs
              </span>
            </div>
          </div>

          <div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-zinc-900/75">
            <div className="border-b border-white/[0.08] px-5 py-3.5">
              <h2 className="font-display text-sm font-bold text-white">Recent Ingestion Runs</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/[0.06] bg-zinc-950/60 font-mono text-[11px] uppercase text-zinc-400">
                  <tr>
                    <th className="px-4 py-3">Run</th>
                    <th className="px-4 py-3">Provider</th>
                    <th className="px-4 py-3">Job</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Rows</th>
                    <th className="px-4 py-3">Full Table</th>
                    <th className="px-4 py-3">Finished</th>
                    <th className="px-4 py-3">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05]">
                  {runs.map((r) => (
                    <tr key={r.id} className="hover:bg-white/[0.02]">
                      <td className="px-4 py-3 font-mono text-zinc-400">#{r.id}</td>
                      <td className="px-4 py-3 font-mono text-zinc-200">{r.provider}</td>
                      <td className="px-4 py-3 font-mono text-zinc-300">{r.job_name}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-semibold ${
                            STATUS_BADGE[r.status] || STATUS_BADGE.RUNNING
                          }`}
                        >
                          {r.status === 'FAILED' && <XCircle className="h-3 w-3" />}
                          {r.status === 'PARTIAL' && <AlertTriangle className="h-3 w-3" />}
                          {r.status === 'SUCCESS' && <CheckCircle2 className="h-3 w-3" />}
                          {r.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono text-zinc-300">{r.rows_upserted}</td>
                      <td className="px-4 py-3 font-mono text-zinc-400">
                        {r.is_complete_table ? 'Yes' : 'No'}
                      </td>
                      <td className="px-4 py-3 font-mono text-zinc-400">
                        {r.finished_at ? new Date(r.finished_at).toLocaleString() : '-'}
                      </td>
                      <td className="max-w-xs truncate px-4 py-3 text-zinc-400">
                        {r.error_summary || 'OK'}
                      </td>
                    </tr>
                  ))}
                  {runs.length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-zinc-500">
                        No ingestion runs recorded yet.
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
