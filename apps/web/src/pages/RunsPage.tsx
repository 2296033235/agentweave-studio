import { useEffect, useState } from 'react';
import type { WorkflowRun } from '@agentweave/shared';
import { ExternalLink, RefreshCw, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { RunStatusBadge, formatDuration, formatTime } from '../components/StatusBadge';
import { useAppDataStore } from '../stores/appData';

export function RunsPage() {
  const { workflows } = useAppDataStore();
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [workflowFilter, setWorkflowFilter] = useState('');
  const [loading, setLoading] = useState(false);

  const load = async (wfId = workflowFilter) => {
    setLoading(true);
    try {
      const list = await api.listRuns({ workflowId: wfId || undefined, limit: 100 });
      setRuns(list);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(workflowFilter);
  }, [workflowFilter]);

  const handleDelete = async (id: string) => {
    if (!window.confirm('确定删除该运行记录吗？')) return;
    await api.deleteRun(id);
    await load();
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center justify-between gap-4 border-b border-slate-200 bg-white px-6 py-4">
        <div>
          <h1 className="text-lg font-bold text-slate-900">运行历史与 Trace 回放</h1>
          <p className="mt-0.5 text-xs text-slate-500">按时间倒序查看每次工作流执行记录，点击进入可回放当时的画布节点状态与完整执行快照。</p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={workflowFilter}
            onChange={(e) => setWorkflowFilter(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-indigo-500 focus:outline-none"
          >
            <option value="">全部工作流</option>
            {workflows.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </button>
        </div>
      </header>

      <main className="flex-1 overflow-y-auto p-6">
        {runs.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 bg-white p-12 text-center text-sm text-slate-400">
            {loading ? '加载中...' : '暂无运行记录，前往画布点击「运行」开始第一次执行。'}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-2xs">
            <table className="w-full min-w-[780px] border-collapse text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500">
                <tr>
                  <th className="whitespace-nowrap px-4 py-3">工作流</th>
                  <th className="whitespace-nowrap px-4 py-3">状态</th>
                  <th className="whitespace-nowrap px-4 py-3">耗时</th>
                  <th className="whitespace-nowrap px-4 py-3">Token（入 / 出）</th>
                  <th className="whitespace-nowrap px-4 py-3">开始时间</th>
                  <th className="px-4 py-3">结果摘要</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {runs.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50/70">
                    <td className="whitespace-nowrap px-4 py-3">
                      <Link to={`/runs/${r.id}`} className="font-semibold text-indigo-700 hover:underline">
                        {r.workflowNameSnapshot}
                      </Link>
                      <div className="font-mono text-[10px] text-slate-400">{r.id}</div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3">
                      <RunStatusBadge status={r.status} />
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 font-mono text-slate-700">{formatDuration(r.durationMs)}</td>
                    <td className="whitespace-nowrap px-4 py-3 font-mono text-slate-600">
                      {r.totalPromptTokens} / {r.totalCompletionTokens}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-600">{formatTime(r.createdAt)}</td>
                    <td className="max-w-[200px] truncate px-4 py-3 text-slate-500">
                      {r.errorMessage ? <span className="text-rose-600">{r.errorMessage}</span> : r.finalOutput.slice(0, 80) || '-'}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <Link
                          to={`/runs/${r.id}`}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-slate-700 hover:border-indigo-300 hover:text-indigo-700"
                        >
                          回放
                          <ExternalLink className="h-3 w-3" />
                        </Link>
                        <button
                          type="button"
                          onClick={() => void handleDelete(r.id)}
                          className="rounded-md border border-slate-200 p-1 text-slate-400 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600"
                          title="删除记录"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </main>
    </div>
  );
}
