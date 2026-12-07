import type { NodeStatus, RunStatus } from '@agentweave/shared';
import { AlertCircle, CheckCircle2, Clock, FastForward, Loader2, Slash } from 'lucide-react';

export const NODE_STATUS_META: Record<
  NodeStatus,
  { label: string; badgeClass: string; cardClass: string }
> = {
  pending: {
    label: '等待中',
    badgeClass: 'bg-slate-100 text-slate-600 border-slate-200',
    cardClass: 'border-slate-300 bg-white',
  },
  running: {
    label: '运行中',
    badgeClass: 'bg-blue-50 text-blue-700 border-blue-200',
    cardClass: 'border-blue-500 bg-white aw-node-running',
  },
  completed: {
    label: '已完成',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    cardClass: 'border-emerald-500 bg-white',
  },
  skipped: {
    label: '已跳过',
    badgeClass: 'bg-amber-50 text-amber-700 border-amber-300',
    cardClass: 'border-amber-400 border-dashed bg-amber-50/40 opacity-65',
  },
  failed: {
    label: '失败',
    badgeClass: 'bg-rose-50 text-rose-700 border-rose-200',
    cardClass: 'border-rose-500 bg-rose-50/30',
  },
  cancelled: {
    label: '已取消',
    badgeClass: 'bg-slate-100 text-slate-500 border-slate-200 line-through',
    cardClass: 'border-slate-300 bg-slate-50 opacity-65',
  },
};

export const RUN_STATUS_META: Record<RunStatus, { label: string; className: string }> = {
  running: { label: '运行中', className: 'bg-blue-50 text-blue-700 border-blue-200' },
  completed: { label: '已完成', className: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  failed: { label: '执行失败', className: 'bg-rose-50 text-rose-700 border-rose-200' },
  cancelled: { label: '已取消', className: 'bg-slate-100 text-slate-600 border-slate-200' },
};

export function NodeStatusIcon({ status, className = 'h-3.5 w-3.5' }: { status: NodeStatus; className?: string }) {
  switch (status) {
    case 'running':
      return <Loader2 className={`${className} animate-spin text-blue-600`} />;
    case 'completed':
      return <CheckCircle2 className={`${className} text-emerald-600`} />;
    case 'skipped':
      return <FastForward className={`${className} text-amber-600`} />;
    case 'failed':
      return <AlertCircle className={`${className} text-rose-600`} />;
    case 'cancelled':
      return <Slash className={`${className} text-slate-400`} />;
    default:
      return <Clock className={`${className} text-slate-400`} />;
  }
}

export function RunStatusBadge({ status }: { status: RunStatus }) {
  const m = RUN_STATUS_META[status];
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${m.className}`}>
      {status === 'running' && <Loader2 className="h-3 w-3 animate-spin" />}
      {status === 'completed' && <CheckCircle2 className="h-3 w-3" />}
      {status === 'failed' && <AlertCircle className="h-3 w-3" />}
      {status === 'cancelled' && <Slash className="h-3 w-3" />}
      {m.label}
    </span>
  );
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '-';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

export function formatTime(iso: string | null | undefined): string {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleString('zh-CN', { hour12: false });
  } catch {
    return iso;
  }
}
