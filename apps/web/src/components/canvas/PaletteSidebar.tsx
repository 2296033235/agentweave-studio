import { useMemo, useState, type DragEvent } from 'react';
import type { Agent } from '@agentweave/shared';
import { Crown, Flag, GitBranch, GripVertical, Play, Search, Sparkles, Wrench } from 'lucide-react';

export const DRAG_MIME = 'application/agentweave';

export type DragPayload =
  | { kind: 'primitive'; nodeType: 'start' | 'condition_gate' | 'end' }
  | { kind: 'agent'; agentId: string };

interface PaletteSidebarProps {
  agents: Agent[];
  hasStartNode: boolean;
  width?: number;
  onQuickAddPrimitive: (type: 'start' | 'condition_gate' | 'end') => void;
  onQuickAddAgent: (agent: Agent) => void;
}

function setDragData(e: DragEvent, payload: DragPayload) {
  e.dataTransfer.setData(DRAG_MIME, JSON.stringify(payload));
  e.dataTransfer.effectAllowed = 'copy';
}

export function PaletteSidebar({ agents, hasStartNode, width = 260, onQuickAddPrimitive, onQuickAddAgent }: PaletteSidebarProps) {
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return agents;
    return agents.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        a.description.toLowerCase().includes(q) ||
        a.modelName.toLowerCase().includes(q),
    );
  }, [agents, query]);

  const masters = useMemo(() => filtered.filter((a) => a.roleType === 'master'), [filtered]);
  const workers = useMemo(() => filtered.filter((a) => a.roleType === 'worker'), [filtered]);

  return (
    <aside
      style={{ width }}
      className="flex h-full shrink-0 flex-col bg-white"
    >
      <div className="border-b border-slate-200 p-3">
        <div className="mb-2 text-[11px] font-semibold tracking-wider text-slate-500 uppercase">控制原语（拖拽或点击添加）</div>
        <div className="grid grid-cols-1 gap-1.5">
          <div
            draggable={!hasStartNode}
            onDragStart={(e) => !hasStartNode && setDragData(e, { kind: 'primitive', nodeType: 'start' })}
            onClick={() => !hasStartNode && onQuickAddPrimitive('start')}
            className={`flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-xs transition ${
              hasStartNode
                ? 'cursor-not-allowed border-slate-100 bg-slate-50 text-slate-400'
                : 'cursor-grab border-emerald-200 bg-emerald-50/50 text-emerald-900 hover:bg-emerald-50 active:cursor-grabbing'
            }`}
          >
            <span className="flex items-center gap-2 font-medium">
              <Play className="h-3.5 w-3.5 text-emerald-600" />
              开始节点
            </span>
            <span className="text-[10px] text-slate-400">{hasStartNode ? '已存在' : 'Start'}</span>
          </div>

          <div
            draggable
            onDragStart={(e) => setDragData(e, { kind: 'primitive', nodeType: 'condition_gate' })}
            onClick={() => onQuickAddPrimitive('condition_gate')}
            className="flex cursor-grab items-center justify-between rounded-lg border border-amber-200 bg-amber-50/50 px-2.5 py-1.5 text-xs text-amber-900 transition hover:bg-amber-50 active:cursor-grabbing"
          >
            <span className="flex items-center gap-2 font-medium">
              <GitBranch className="h-3.5 w-3.5 text-amber-600" />
              条件门控
            </span>
            <span className="text-[10px] text-amber-700/70">Gate</span>
          </div>

          <div
            draggable
            onDragStart={(e) => setDragData(e, { kind: 'primitive', nodeType: 'end' })}
            onClick={() => onQuickAddPrimitive('end')}
            className="flex cursor-grab items-center justify-between rounded-lg border border-rose-200 bg-rose-50/50 px-2.5 py-1.5 text-xs text-rose-900 transition hover:bg-rose-50 active:cursor-grabbing"
          >
            <span className="flex items-center gap-2 font-medium">
              <Flag className="h-3.5 w-3.5 text-rose-600" />
              结束节点
            </span>
            <span className="text-[10px] text-rose-700/70">End</span>
          </div>
        </div>
      </div>

      <div className="flex flex-1 flex-col overflow-hidden p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[11px] font-semibold tracking-wider text-slate-500 uppercase">Agent 角色资产库</span>
          <span className="text-[11px] text-slate-400">{agents.length} 个</span>
        </div>

        <div className="relative mb-2.5">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索角色名或描述..."
            className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pr-2.5 pl-8 text-xs text-slate-800 placeholder:text-slate-400 focus:border-indigo-400 focus:bg-white focus:outline-none"
          />
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto pr-0.5">
          <AgentGroup
            title="主 Agent（规划 / 路由 / 汇总）"
            badgeClass="bg-violet-100 text-violet-700"
            agents={masters}
            onQuickAdd={onQuickAddAgent}
          />
          <AgentGroup
            title="子 Agent（专项执行）"
            badgeClass="bg-sky-100 text-sky-700"
            agents={workers}
            onQuickAdd={onQuickAddAgent}
          />
          {filtered.length === 0 && (
            <p className="py-6 text-center text-xs text-slate-400">没有匹配的角色资产</p>
          )}
        </div>
      </div>
    </aside>
  );
}

function AgentGroup({
  title,
  badgeClass,
  agents,
  onQuickAdd,
}: {
  title: string;
  badgeClass: string;
  agents: Agent[];
  onQuickAdd: (agent: Agent) => void;
}) {
  if (agents.length === 0) return null;
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-[11px] font-medium text-slate-600">{title}</span>
        <span className={`rounded-full px-1.5 py-0.2 text-[10px] font-semibold ${badgeClass}`}>{agents.length}</span>
      </div>
      <div className="space-y-1.5">
        {agents.map((a) => (
          <div
            key={a.id}
            draggable
            onDragStart={(e) => setDragData(e, { kind: 'agent', agentId: a.id })}
            onClick={() => onQuickAdd(a)}
            className="group flex cursor-grab items-start gap-2 rounded-lg border border-slate-200 bg-white p-2 shadow-2xs transition hover:border-indigo-300 hover:bg-indigo-50/30 active:cursor-grabbing"
          >
            <span
              className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-white"
              style={{ backgroundColor: a.avatarColor }}
            >
              {a.roleType === 'master' ? <Crown className="h-3.5 w-3.5" /> : <Sparkles className="h-3.5 w-3.5" />}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-1">
                <span className="truncate text-xs font-medium text-slate-800">{a.name}</span>
                <GripVertical className="h-3.5 w-3.5 shrink-0 text-slate-300 group-hover:text-indigo-400" />
              </div>
              {a.description && <p className="mt-0.5 line-clamp-2 text-[10px] leading-snug text-slate-500">{a.description}</p>}
              <div className="mt-1 flex items-center gap-1.5 text-[10px] text-slate-400">
                {a.outputMode === 'json' && <span className="rounded bg-amber-100 px-1 text-amber-700">JSON</span>}
                {a.enabledTools.length > 0 && (
                  <span className="inline-flex items-center gap-0.5 text-teal-600">
                    <Wrench className="h-2.5 w-2.5" />
                    {a.enabledTools.length}
                  </span>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
