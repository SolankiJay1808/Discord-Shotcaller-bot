import { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, ScrollText, Search } from 'lucide-react';
import { api } from '../api/client';
import { DemoBadge } from '../components/DemoBadge';
import type { ActivityLogEntry } from '../types';

export function LogsPage({ latestLiveEventId }: { latestLiveEventId?: number }) {
  const [logs, setLogs] = useState<ActivityLogEntry[]>([]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');

  const loadPage = useCallback(async () => {
    const res = await api.listLogs({ page, pageSize, status: statusFilter, search });
    setLogs(res.logs);
    setTotal(res.total);
    setTotalPages(res.totalPages);
  }, [page, pageSize, statusFilter, search]);

  useEffect(() => {
    void loadPage();
  }, [loadPage, latestLiveEventId]);

  const badgeClass = (status: ActivityLogEntry['status']) => {
    switch (status) {
      case 'success':
        return 'bg-[#20C997]/15 text-[#20C997] border-[#20C997]/30';
      case 'warning':
        return 'bg-[#F5A623]/15 text-[#F5A623] border-[#F5A623]/30';
      case 'error':
        return 'bg-[#EF5350]/15 text-[#EF5350] border-[#EF5350]/30';
      default:
        return 'bg-[#398BE8]/15 text-[#398BE8] border-[#398BE8]/30';
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <ScrollText className="h-5 w-5 text-[#398BE8]" />
            <h2 className="text-lg font-bold text-white">Activity Logs ({total} events)</h2>
          </div>
          <p className="mt-0.5 text-xs text-slate-400">
            Persisted in SQLite, paginated across history, and updated in real time via Socket.IO.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search logs..."
              className="rounded-xl border border-white/10 bg-[#101522] py-1.5 pr-3 pl-8 text-xs text-white outline-none focus:border-[#398BE8]"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            className="rounded-xl border border-white/10 bg-[#101522] px-3 py-1.5 text-xs text-white outline-none"
          >
            <option value="all">All Severities</option>
            <option value="info">Info</option>
            <option value="success">Success</option>
            <option value="warning">Warning</option>
            <option value="error">Error</option>
          </select>
          <select
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              setPage(1);
            }}
            className="rounded-xl border border-white/10 bg-[#101522] px-3 py-1.5 text-xs text-white outline-none"
          >
            <option value={10}>10 / page</option>
            <option value={25}>25 / page</option>
            <option value={50}>50 / page</option>
          </select>
        </div>
      </div>

      <div className="card-surface overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-white/10 bg-[#101522] text-[11px] text-slate-400 uppercase">
            <tr>
              <th className="px-4 py-3">Time</th>
              <th className="px-4 py-3">Actor</th>
              <th className="px-4 py-3">Action</th>
              <th className="px-4 py-3">Severity</th>
              <th className="px-4 py-3">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/5">
            {logs.map((entry) => (
              <tr key={entry.id} className="hover:bg-white/[0.02]">
                <td className="px-4 py-2.5 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                  {new Date(entry.timestamp).toLocaleString()}
                </td>
                <td className="px-4 py-2.5 font-medium text-white">{entry.actorUsername}</td>
                <td className="px-4 py-2.5 font-mono text-[11px] text-[#398BE8]">
                  {entry.action}
                </td>
                <td className="px-4 py-2.5">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${badgeClass(entry.status)}`}
                    >
                      {entry.status}
                    </span>
                    {entry.isDemo && <DemoBadge label="DEMO" />}
                  </div>
                </td>
                <td className="px-4 py-2.5 text-slate-300">{entry.message}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between text-xs text-slate-400">
        <span>
          Page <strong className="text-white">{page}</strong> of{' '}
          <strong className="text-white">{totalPages}</strong> ({total} total logs)
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-[#101522] px-3 py-1.5 text-xs text-white disabled:opacity-40"
          >
            <ChevronLeft className="h-3.5 w-3.5" /> Older / Prev
          </button>
          <button
            type="button"
            disabled={page >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-[#101522] px-3 py-1.5 text-xs text-white disabled:opacity-40"
          >
            Next <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
