import { createContext, useContext } from 'react';
import { Handle, Position, type NodeProps, type NodeTypes } from '@xyflow/react';
import {
  DEFAULT_BRANCH_HANDLE,
  getOverriddenFields,
  mergeAgentConfig,
  type Agent,
  type AgentNodeData,
  type ConditionGateData,
  type EndNodeData,
  type ModelProviderPublic,
  type StartNodeData,
} from '@agentweave/shared';
import { AlertTriangle, Crown, Flag, GitBranch, Play, Sparkles, Unlink, Wrench } from 'lucide-react';
import type { NodeRunView } from '../../stores/run';
import { NODE_STATUS_META, NodeStatusIcon, formatDuration } from '../StatusBadge';

export interface CanvasRuntimeContextValue {
  nodeRuns: Record<string, NodeRunView>;
  errorNodeIds: Set<string>;
  agentsById: Map<string, Agent>;
  providersById: Map<string, ModelProviderPublic>;
}

export const CanvasRuntimeContext = createContext<CanvasRuntimeContextValue>({
  nodeRuns: {},
  errorNodeIds: new Set(),
  agentsById: new Map(),
  providersById: new Map(),
});

function useNodeVisual(nodeId: string, selected?: boolean) {
  const ctx = useContext(CanvasRuntimeContext);
  const run = ctx.nodeRuns[nodeId];
  const hasError = ctx.errorNodeIds.has(nodeId);
  const statusMeta = run ? NODE_STATUS_META[run.status] : null;

  let ring = '';
  if (hasError) ring = 'ring-2 ring-rose-500 border-rose-500';
  else if (selected) ring = 'ring-2 ring-indigo-500';

  const baseCard = statusMeta ? statusMeta.cardClass : 'border-slate-200 bg-white';
  return { ctx, run, hasError, cardClass: `${baseCard} ${ring}` };
}

function StatusPill({ run }: { run: NodeRunView | undefined }) {
  if (!run) return null;
  const meta = NODE_STATUS_META[run.status];
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${meta.badgeClass}`}>
      <NodeStatusIcon status={run.status} className="h-3 w-3" />
      {meta.label}
      {run.durationMs !== null && run.status === 'completed' && <span className="opacity-75">· {formatDuration(run.durationMs)}</span>}
    </span>
  );
}

/* ---------- 1. 开始节点 ---------- */
function StartFlowNode({ id, data, selected }: NodeProps) {
  const d = data as unknown as StartNodeData;
  const { run, hasError, cardClass } = useNodeVisual(id, selected);
  const fields = Array.isArray(d.fields) ? d.fields : [];

  return (
    <div className={`min-w-[200px] max-w-[250px] rounded-xl border-2 px-3.5 py-2.5 shadow-sm transition ${cardClass}`}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-emerald-100 text-emerald-700">
            <Play className="h-3.5 w-3.5 fill-current" />
          </span>
          <div>
            <div className="text-xs font-semibold text-slate-900">{d.label || '开始'}</div>
            <div className="text-[10px] text-slate-400">{id}</div>
          </div>
        </div>
        {hasError ? <AlertTriangle className="h-4 w-4 text-rose-500" /> : <StatusPill run={run} />}
      </div>
      <div className="mt-2 flex flex-wrap gap-1">
        {fields.length === 0 ? (
          <span className="text-[11px] text-slate-400">无输入参数</span>
        ) : (
          fields.map((f) => (
            <span key={f.name} className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
              {f.name}
              {f.required ? '*' : ''}
            </span>
          ))
        )}
      </div>
      <Handle type="source" position={Position.Right} className="!h-3 !w-3 !border-2 !border-white !bg-emerald-500" />
    </div>
  );
}

/* ---------- 2 & 3. 主 / 子 Agent 节点 ---------- */
function AgentFlowNode({ id, data, selected, role }: NodeProps & { role: 'master' | 'worker' }) {
  const d = data as unknown as AgentNodeData;
  const { ctx, run, hasError, cardClass } = useNodeVisual(id, selected);
  const linkedAgent = d.agentId ? ctx.agentsById.get(d.agentId) : undefined;
  const merged = mergeAgentConfig(linkedAgent, { ...d, overrides: d.overrides ?? {} }, role);
  const overridden = d.agentId ? getOverriddenFields({ ...d, overrides: d.overrides ?? {} }) : [];
  const cfg = merged.ok ? merged.config : null;
  const provider = cfg ? ctx.providersById.get(cfg.providerId) : undefined;
  const modelLabel = cfg
    ? cfg.modelName || provider?.defaultModel || (provider?.type === 'local_cli' ? `${provider.cliPreset || 'CLI'}（默认）` : '未选模型')
    : '配置缺失';
  const toolCount = cfg ? cfg.enabledTools.length : 0;
  const accentColor = cfg?.avatarColor ?? (role === 'master' ? '#7c3aed' : '#0ea5e9');
  const isMaster = role === 'master';

  return (
    <div className={`min-w-[240px] max-w-[280px] overflow-hidden rounded-xl border-2 shadow-sm transition ${cardClass}`}>
      <div
        className={`flex items-center justify-between gap-2 px-3 py-2 ${isMaster ? 'bg-gradient-to-r from-violet-50 to-fuchsia-50' : 'bg-slate-50/80'}`}
        style={{ borderTop: `3px solid ${accentColor}` }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-white shadow-xs"
            style={{ backgroundColor: accentColor }}
          >
            {isMaster ? <Crown className="h-3.5 w-3.5" /> : <Sparkles className="h-3.5 w-3.5" />}
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1">
              <span className="truncate text-xs font-semibold text-slate-900">{d.label || cfg?.agentName || id}</span>
              <span
                className={`shrink-0 rounded px-1 py-0.2 text-[9px] font-bold uppercase ${
                  isMaster ? 'bg-violet-600 text-white' : 'bg-sky-100 text-sky-700'
                }`}
              >
                {isMaster ? '主控' : '子 Agent'}
              </span>
            </div>
            <div className="truncate text-[10px] text-slate-400">
              {id}
              {linkedAgent ? ` · ${linkedAgent.name}` : ''}
            </div>
          </div>
        </div>
        {hasError && <AlertTriangle className="h-4 w-4 shrink-0 text-rose-500" />}
      </div>

      <div className="space-y-1.5 px-3 py-2">
        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
          <span className="max-w-[140px] truncate rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-slate-600" title={modelLabel}>
            {modelLabel}
          </span>
          {cfg?.outputMode === 'json' && (
            <span className="rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-800">JSON</span>
          )}
          {toolCount > 0 && (
            <span className="inline-flex items-center gap-0.5 rounded bg-teal-50 px-1.5 py-0.5 font-medium text-teal-700">
              <Wrench className="h-2.5 w-2.5" />
              {toolCount}
            </span>
          )}
          {d.agentId === null && (
            <span className="inline-flex items-center gap-0.5 rounded bg-slate-200 px-1.5 py-0.5 text-slate-700" title="已解除与角色库联动">
              <Unlink className="h-2.5 w-2.5" />
              独立
            </span>
          )}
          {d.agentId && overridden.length > 0 && (
            <span className="rounded bg-indigo-100 px-1.5 py-0.5 font-medium text-indigo-700" title={`已局部覆写：${overridden.join(', ')}`}>
              覆写×{overridden.length}
            </span>
          )}
        </div>

        {run && (
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <StatusPill run={run} />
            {run.toolCalls.length > 0 && (
              <span className="text-[10px] text-teal-600">工具调用 {run.toolCalls.length} 次</span>
            )}
          </div>
        )}
        {run?.status === 'running' && run.outputText && (
          <div className="line-clamp-2 rounded bg-blue-50/70 px-2 py-1 text-[10px] text-blue-900">
            {run.outputText.slice(-120)}
          </div>
        )}
      </div>

      <Handle type="target" position={Position.Left} className="!h-3 !w-3 !border-2 !border-white !bg-slate-400" />
      <Handle
        type="source"
        position={Position.Right}
        className={`!h-3 !w-3 !border-2 !border-white ${isMaster ? '!bg-violet-500' : '!bg-sky-500'}`}
      />
    </div>
  );
}

function MasterAgentFlowNode(props: NodeProps) {
  return <AgentFlowNode {...props} role="master" />;
}

function WorkerAgentFlowNode(props: NodeProps) {
  return <AgentFlowNode {...props} role="worker" />;
}

/* ---------- 4. 条件门控节点 ---------- */
function ConditionGateFlowNode({ id, data, selected }: NodeProps) {
  const d = data as unknown as ConditionGateData;
  const { run, hasError, cardClass } = useNodeVisual(id, selected);
  const rules = Array.isArray(d.rules) ? d.rules : [];

  const branches = [
    ...rules.map((r) => ({ id: r.id, label: r.label || r.id, isDefault: false })),
    { id: DEFAULT_BRANCH_HANDLE, label: d.defaultLabel || '默认', isDefault: true },
  ];

  return (
    <div className={`min-w-[220px] max-w-[260px] rounded-xl border-2 shadow-sm transition ${cardClass}`}>
      <div className="flex items-center justify-between gap-2 border-b border-amber-100 bg-amber-50/80 px-3 py-2">
        <div className="flex items-center gap-1.5">
          <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-amber-500 text-white">
            <GitBranch className="h-3.5 w-3.5" />
          </span>
          <div>
            <div className="text-xs font-semibold text-slate-900">{d.label || '条件门控'}</div>
            <div className="text-[10px] text-slate-400">{id}</div>
          </div>
        </div>
        {hasError ? <AlertTriangle className="h-4 w-4 text-rose-500" /> : <StatusPill run={run} />}
      </div>

      <div className="divide-y divide-slate-100 py-1">
        {branches.map((b) => {
          const matched = run?.matchedHandle === b.id;
          const missed = Boolean(run?.matchedHandle && run.matchedHandle !== b.id);
          return (
            <div
              key={b.id}
              className={`relative flex items-center justify-between px-3 py-1.5 text-xs ${
                matched ? 'bg-emerald-50/70 font-semibold text-emerald-800' : missed ? 'text-slate-400 line-through' : 'text-slate-700'
              }`}
            >
              <span className="truncate pr-3">
                {b.isDefault ? `兜底：${b.label}` : b.label}
              </span>
              <Handle
                type="source"
                id={b.id}
                position={Position.Right}
                style={{ top: '50%' }}
                className={`!h-3 !w-3 !border-2 !border-white ${
                  matched ? '!bg-emerald-500' : b.isDefault ? '!bg-slate-400' : '!bg-amber-500'
                }`}
              />
            </div>
          );
        })}
      </div>

      <Handle type="target" position={Position.Left} className="!h-3 !w-3 !border-2 !border-white !bg-amber-500" />
    </div>
  );
}

/* ---------- 5. 结束节点 ---------- */
function EndFlowNode({ id, data, selected }: NodeProps) {
  const d = data as unknown as EndNodeData;
  const { run, hasError, cardClass } = useNodeVisual(id, selected);

  return (
    <div className={`min-w-[190px] max-w-[240px] rounded-xl border-2 px-3.5 py-2.5 shadow-sm transition ${cardClass}`}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-rose-100 text-rose-700">
            <Flag className="h-3.5 w-3.5" />
          </span>
          <div>
            <div className="text-xs font-semibold text-slate-900">{d.label || '结束'}</div>
            <div className="text-[10px] text-slate-400">{id}</div>
          </div>
        </div>
        {hasError ? <AlertTriangle className="h-4 w-4 text-rose-500" /> : <StatusPill run={run} />}
      </div>
      <div className="mt-1.5 truncate text-[10px] text-slate-500">{d.outputTemplate || '未配置输出模板'}</div>
      <Handle type="target" position={Position.Left} className="!h-3 !w-3 !border-2 !border-white !bg-rose-500" />
    </div>
  );
}

export const FLOW_NODE_TYPES: NodeTypes = {
  start: StartFlowNode,
  master_agent: MasterAgentFlowNode,
  worker_agent: WorkerAgentFlowNode,
  condition_gate: ConditionGateFlowNode,
  end: EndFlowNode,
};
