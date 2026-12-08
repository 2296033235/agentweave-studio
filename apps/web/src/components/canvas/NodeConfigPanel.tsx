import { useRef } from 'react';
import {
  detachAgentNode,
  mergeAgentConfig,
  OPERATOR_LABELS,
  TOOL_META,
  type Agent,
  type AgentNodeData,
  type AgentOverrides,
  type ConditionGateData,
  type ConditionOperator,
  type ConditionRule,
  type EndNodeData,
  type ModelProviderPublic,
  type OverridableField,
  type StartField,
  type StartNodeData,
  type ToolName,
  type ValidationIssue,
  type WorkflowGraph,
} from '@agentweave/shared';
import { AlertCircle, AlertTriangle, ArrowDown, ArrowUp, Plus, RotateCcw, Trash2, Unlink } from 'lucide-react';
import type { FlowNode } from '../../stores/editor';
import { ModelPickerField } from '../ModelPickerField';
import { VariableInserter } from '../VariableInserter';

interface NodeConfigPanelProps {
  node: FlowNode;
  graph: WorkflowGraph;
  agents: Agent[];
  providers: ModelProviderPublic[];
  issues: ValidationIssue[];
  onUpdateData: (updater: (prev: Record<string, unknown>) => Record<string, unknown>) => void;
  onDeleteNode: () => void;
}

function insertAtCursor(el: HTMLTextAreaElement | HTMLInputElement | null, current: string, token: string): string {
  if (!el) return current + token;
  const start = el.selectionStart ?? current.length;
  const end = el.selectionEnd ?? current.length;
  const next = current.slice(0, start) + token + current.slice(end);
  requestAnimationFrame(() => {
    el.focus();
    const pos = start + token.length;
    el.setSelectionRange(pos, pos);
  });
  return next;
}

export function NodeConfigPanel({
  node,
  graph,
  agents,
  providers,
  issues,
  onUpdateData,
  onDeleteNode,
}: NodeConfigPanelProps) {
  const agentsById = new Map(agents.map((a) => [a.id, a]));
  const nodeIssues = issues.filter((i) => i.nodeId === node.id);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
        <div>
          <div className="text-xs font-semibold text-slate-900">节点 ID：{node.id}</div>
          <div className="text-[11px] text-slate-400">类型：{node.type}</div>
        </div>
        {node.type !== 'start' && (
          <button
            type="button"
            onClick={onDeleteNode}
            className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100"
          >
            <Trash2 className="h-3 w-3" />
            删除节点
          </button>
        )}
      </div>

      {nodeIssues.length > 0 && (
        <div className="space-y-1.5 rounded-lg border border-rose-200 bg-rose-50/70 p-2.5 text-xs">
          {nodeIssues.map((iss, idx) => (
            <div key={idx} className={`flex items-start gap-1.5 ${iss.level === 'error' ? 'text-rose-700' : 'text-amber-700'}`}>
              {iss.level === 'error' ? <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
              <span>{iss.message}</span>
            </div>
          ))}
        </div>
      )}

      {node.type === 'start' && (
        <StartConfigEditor data={node.data as unknown as StartNodeData} onUpdate={onUpdateData} />
      )}
      {(node.type === 'master_agent' || node.type === 'worker_agent') && (
        <AgentConfigEditor
          nodeId={node.id}
          role={node.type === 'master_agent' ? 'master' : 'worker'}
          data={node.data as unknown as AgentNodeData}
          graph={graph}
          agents={agents}
          agentsById={agentsById}
          providers={providers}
          onUpdate={onUpdateData}
        />
      )}
      {node.type === 'condition_gate' && (
        <ConditionConfigEditor
          nodeId={node.id}
          data={node.data as unknown as ConditionGateData}
          graph={graph}
          agentsById={agentsById}
          onUpdate={onUpdateData}
        />
      )}
      {node.type === 'end' && (
        <EndConfigEditor
          nodeId={node.id}
          data={node.data as unknown as EndNodeData}
          graph={graph}
          agentsById={agentsById}
          onUpdate={onUpdateData}
        />
      )}
    </div>
  );
}

/* ---------- 1. Start 配置 ---------- */
function StartConfigEditor({
  data,
  onUpdate,
}: {
  data: StartNodeData;
  onUpdate: (u: (p: Record<string, unknown>) => Record<string, unknown>) => void;
}) {
  const fields: StartField[] = Array.isArray(data.fields) ? data.fields : [];

  const updateFields = (next: StartField[]) => onUpdate((p) => ({ ...p, fields: next }));

  const addField = () => {
    let idx = fields.length + 1;
    const names = new Set(fields.map((f) => f.name));
    while (names.has(`field_${idx}`)) idx++;
    updateFields([...fields, { name: `field_${idx}`, label: `参数 ${idx}`, required: false, defaultValue: '', multiline: false }]);
  };

  return (
    <div className="space-y-3">
      <label className="block">
        <span className="text-xs font-medium text-slate-700">节点展示名</span>
        <input
          type="text"
          value={data.label ?? ''}
          onChange={(e) => onUpdate((p) => ({ ...p, label: e.target.value }))}
          className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
        />
      </label>

      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-slate-700">运行输入字段</span>
        <button
          type="button"
          onClick={addField}
          className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <Plus className="h-3 w-3" />
          新增字段
        </button>
      </div>

      <div className="space-y-2.5">
        {fields.map((f, i) => (
          <div key={i} className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/70 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <input
                type="text"
                value={f.name}
                onChange={(e) => updateFields(fields.map((x, idx) => (idx === i ? { ...x, name: e.target.value } : x)))}
                placeholder="字段名（英文标识，如 topic）"
                className="w-full rounded border border-slate-200 bg-white px-2 py-1 font-mono text-xs focus:border-indigo-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => updateFields(fields.filter((_, idx) => idx !== i))}
                className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                title="删除字段"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
            <input
              type="text"
              value={f.label}
              onChange={(e) => updateFields(fields.map((x, idx) => (idx === i ? { ...x, label: e.target.value } : x)))}
              placeholder="展示标签（如 调研主题）"
              className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs focus:border-indigo-500 focus:outline-none"
            />
            <input
              type="text"
              value={f.defaultValue}
              onChange={(e) => updateFields(fields.map((x, idx) => (idx === i ? { ...x, defaultValue: e.target.value } : x)))}
              placeholder="默认值（可选）"
              className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs focus:border-indigo-500 focus:outline-none"
            />
            <div className="flex items-center gap-4 text-xs text-slate-600">
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={f.required}
                  onChange={(e) => updateFields(fields.map((x, idx) => (idx === i ? { ...x, required: e.target.checked } : x)))}
                />
                必填
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={f.multiline}
                  onChange={(e) => updateFields(fields.map((x, idx) => (idx === i ? { ...x, multiline: e.target.checked } : x)))}
                />
                多行文本框
              </label>
            </div>
          </div>
        ))}
        {fields.length === 0 && <p className="text-xs text-slate-400">暂无输入参数，可直接运行工作流。</p>}
      </div>
    </div>
  );
}

/* ---------- 2. Agent 节点配置（继承 / 覆写 / 解除联动） ---------- */
function AgentConfigEditor({
  nodeId,
  role,
  data,
  graph,
  agents,
  agentsById,
  providers,
  onUpdate,
}: {
  nodeId: string;
  role: 'master' | 'worker';
  data: AgentNodeData;
  graph: WorkflowGraph;
  agents: Agent[];
  agentsById: Map<string, Agent>;
  providers: ModelProviderPublic[];
  onUpdate: (u: (p: Record<string, unknown>) => Record<string, unknown>) => void;
}) {
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const sameRoleAgents = agents.filter((a) => a.roleType === role);
  const linkedAgent = data.agentId ? agentsById.get(data.agentId) : undefined;
  const overrides: AgentOverrides = data.overrides ?? {};
  const merged = mergeAgentConfig(linkedAgent, { ...data, overrides }, role);
  const effective = merged.ok ? merged.config : null;
  const isLinked = Boolean(data.agentId);

  const setOverride = <K extends OverridableField>(field: K, value: AgentOverrides[K]) => {
    onUpdate((p) => ({ ...p, overrides: { ...(p.overrides as AgentOverrides), [field]: value } }));
  };

  const resetField = (field: OverridableField) => {
    onUpdate((p) => {
      const next = { ...(p.overrides as AgentOverrides) };
      delete next[field];
      return { ...p, overrides: next };
    });
  };

  const resetAllOverrides = () => {
    onUpdate((p) => ({ ...p, overrides: {} }));
  };

  const handleDetach = () => {
    if (!linkedAgent) return;
    const detached = detachAgentNode(linkedAgent, { ...data, overrides });
    onUpdate(() => detached as unknown as Record<string, unknown>);
  };

  const isOverridden = (f: OverridableField) => isLinked && overrides[f] !== undefined;

  const FieldHeader = ({ label, field }: { label: string; field: OverridableField }) => (
    <div className="mb-1 flex items-center justify-between gap-2">
      <span className="text-xs font-medium text-slate-700">{label}</span>
      {isLinked ? (
        isOverridden(field) ? (
          <div className="flex items-center gap-1.5">
            <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700">本节点覆写</span>
            <button
              type="button"
              onClick={() => resetField(field)}
              className="inline-flex items-center gap-0.5 text-[10px] text-slate-500 hover:text-indigo-600"
              title="重置为继承自角色库"
            >
              <RotateCcw className="h-2.5 w-2.5" />
              重置
            </button>
          </div>
        ) : (
          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">继承自角色库</span>
        )
      ) : (
        <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] text-slate-600">独立配置</span>
      )}
    </div>
  );

  const curProviderId = overrides.providerId ?? effective?.providerId ?? providers[0]?.id ?? '';
  const curModel = overrides.modelName ?? effective?.modelName ?? '';
  const curTemp = overrides.temperature ?? effective?.temperature ?? 0.7;
  const curSystem = overrides.systemPrompt ?? effective?.systemPrompt ?? '';
  const curOutputMode = overrides.outputMode ?? effective?.outputMode ?? 'text';
  const curOutputSchema = overrides.outputSchemaJson ?? effective?.outputSchemaJson ?? '';
  const curTools: ToolName[] = overrides.enabledTools ?? effective?.enabledTools ?? [];
  const overriddenCount = isLinked ? Object.keys(overrides).filter((k) => overrides[k as OverridableField] !== undefined).length : 0;

  return (
    <div className="space-y-3.5">
      <label className="block">
        <span className="text-xs font-medium text-slate-700">节点展示名</span>
        <input
          type="text"
          value={data.label ?? ''}
          onChange={(e) => onUpdate((p) => ({ ...p, label: e.target.value }))}
          className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
        />
      </label>

      {/* 绑定角色库 */}
      <div className="rounded-lg border border-slate-200 bg-slate-50/80 p-2.5 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-700">
            绑定{role === 'master' ? '主' : '子'} Agent 角色
          </span>
          {isLinked && linkedAgent && (
            <button
              type="button"
              onClick={handleDetach}
              className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:border-amber-400 hover:text-amber-700"
              title="将当前生效配置固化到节点自身，脱离角色库联动"
            >
              <Unlink className="h-3 w-3" />
              解除联动
            </button>
          )}
        </div>

        <select
          value={data.agentId ?? ''}
          onChange={(e) => {
            const nextId = e.target.value || null;
            const chosen = nextId ? agentsById.get(nextId) : null;
            onUpdate((p) => ({
              ...p,
              agentId: nextId,
              ...(chosen && !(p.label as string) ? { label: chosen.name } : {}),
              ...(nextId ? { overrides: {} } : {}),
            }));
          }}
          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
        >
          <option value="">（未联动 · 节点独立配置）</option>
          {sameRoleAgents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>

        {overriddenCount > 0 && (
          <div className="flex items-center justify-between pt-0.5 text-[11px]">
            <span className="text-indigo-700">已有 {overriddenCount} 个字段处于局部覆写状态</span>
            <button type="button" onClick={resetAllOverrides} className="font-medium text-indigo-600 hover:underline">
              一键全部重置为继承
            </button>
          </div>
        )}
      </div>

      {/* 节点提示词模板 + 变量插入器 */}
      <div>
        <div className="mb-1 flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-slate-700">用户提示词模板</span>
          <VariableInserter
            graph={graph}
            nodeId={nodeId}
            agentsById={agentsById}
            onInsert={(tok) =>
              onUpdate((p) => ({
                ...p,
                promptTemplate: insertAtCursor(promptRef.current, String(p.promptTemplate ?? ''), tok),
              }))
            }
          />
        </div>
        <textarea
          ref={promptRef}
          rows={5}
          value={data.promptTemplate ?? ''}
          onChange={(e) => onUpdate((p) => ({ ...p, promptTemplate: e.target.value }))}
          placeholder="输入发送给该 Agent 的任务说明，可插入 {{start.xxx}} 或上游节点输出..."
          className="w-full rounded-lg border border-slate-200 px-2.5 py-2 font-mono text-xs leading-relaxed focus:border-indigo-500 focus:outline-none"
        />
      </div>

      {/* 可继承/可覆写参数组 */}
      <div className="space-y-3 border-t border-slate-200 pt-3">
        <div className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">模型与角色参数</div>

        <div>
          <FieldHeader label="模型提供方" field="providerId" />
          <select
            value={curProviderId}
            onChange={(e) => setOverride('providerId', e.target.value)}
            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
          >
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.type})
              </option>
            ))}
          </select>
        </div>

        <div>
          <FieldHeader label="模型名称" field="modelName" />
          <ModelPickerField
            compact
            value={curModel}
            onChange={(modelId) => setOverride('modelName', modelId)}
            placeholder="留空用提供方默认模型"
            resetKey={`${nodeId}|${curProviderId}`}
            getFetchInput={() => {
              const prov = providers.find((p) => p.id === curProviderId);
              if (!prov) return null;
              return {
                id: prov.id,
                type: prov.type,
                baseUrl: prov.baseUrl,
                ...(prov.cliPreset ? { cliPreset: prov.cliPreset } : {}),
              };
            }}
          />
        </div>

        <div>
          <FieldHeader label="温度 (0–2)" field="temperature" />
          <input
            type="number"
            min={0}
            max={2}
            step={0.1}
            value={curTemp}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (!Number.isNaN(v)) setOverride('temperature', Math.max(0, Math.min(2, v)));
            }}
            className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
          />
        </div>

        <div>
          <FieldHeader label="System Prompt" field="systemPrompt" />
          <textarea
            rows={4}
            value={curSystem}
            onChange={(e) => setOverride('systemPrompt', e.target.value)}
            className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs leading-relaxed focus:border-indigo-500 focus:outline-none"
          />
        </div>

        <div>
          <FieldHeader label="输出模式" field="outputMode" />
          <div className="grid grid-cols-2 gap-1.5">
            {(['text', 'json'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setOverride('outputMode', m)}
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                  curOutputMode === m ? 'border-indigo-500 bg-indigo-50 text-indigo-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                }`}
              >
                {m === 'text' ? '自由文本 (Markdown)' : '结构化 JSON'}
              </button>
            ))}
          </div>
        </div>

        {curOutputMode === 'json' && (
          <div>
            <FieldHeader label="JSON Schema 约束（可选）" field="outputSchemaJson" />
            <textarea
              rows={5}
              value={curOutputSchema}
              onChange={(e) => setOverride('outputSchemaJson', e.target.value)}
              placeholder='{"type":"object","properties":{"route":{"type":"string"}},"required":["route"]}'
              className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-[11px] focus:border-indigo-500 focus:outline-none"
            />
          </div>
        )}

        <div>
          <FieldHeader label="挂载内置工具（最小权限）" field="enabledTools" />
          <div className="space-y-1.5 rounded-lg border border-slate-200 p-2">
            {TOOL_META.map((t) => {
              const checked = curTools.includes(t.name);
              return (
                <label key={t.name} className="flex cursor-pointer items-start gap-2 rounded p-1 hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => {
                      const next = e.target.checked
                        ? [...new Set([...curTools, t.name])]
                        : curTools.filter((x) => x !== t.name);
                      setOverride('enabledTools', next);
                    }}
                    className="mt-0.5"
                  />
                  <div>
                    <div className="text-xs font-medium text-slate-800">
                      {t.label} <code className="text-[10px] text-slate-400">{t.name}</code>
                    </div>
                    <div className="text-[10px] text-slate-500">{t.description}</div>
                  </div>
                </label>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------- 3. Condition Gate 配置 ---------- */
function ConditionConfigEditor({
  nodeId,
  data,
  graph,
  agentsById,
  onUpdate,
}: {
  nodeId: string;
  data: ConditionGateData;
  graph: WorkflowGraph;
  agentsById: Map<string, Agent>;
  onUpdate: (u: (p: Record<string, unknown>) => Record<string, unknown>) => void;
}) {
  const rules: ConditionRule[] = Array.isArray(data.rules) ? data.rules : [];
  const updateRules = (next: ConditionRule[]) => onUpdate((p) => ({ ...p, rules: next }));

  const addRule = () => {
    const ids = new Set(rules.map((r) => r.id));
    let idx = rules.length + 1;
    while (ids.has(`branch_${idx}`)) idx++;
    updateRules([
      ...rules,
      { id: `branch_${idx}`, label: `分支 ${idx}`, expression: '', operator: 'equals', value: '' },
    ]);
  };

  const moveRule = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= rules.length) return;
    const copy = [...rules];
    const tmp = copy[index]!;
    copy[index] = copy[target]!;
    copy[target] = tmp;
    updateRules(copy);
  };

  return (
    <div className="space-y-3">
      <label className="block">
        <span className="text-xs font-medium text-slate-700">节点展示名</span>
        <input
          type="text"
          value={data.label ?? ''}
          onChange={(e) => onUpdate((p) => ({ ...p, label: e.target.value }))}
          className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
        />
      </label>

      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-slate-700">有序条件分支（命中首条即停止）</span>
        <button
          type="button"
          onClick={addRule}
          className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <Plus className="h-3 w-3" />
          新增分支
        </button>
      </div>

      <div className="space-y-2.5">
        {rules.map((r, i) => (
          <div key={r.id} className="space-y-2 rounded-lg border border-amber-200 bg-amber-50/40 p-2.5">
            <div className="flex items-center justify-between gap-1.5">
              <input
                type="text"
                value={r.label}
                onChange={(e) => updateRules(rules.map((x, idx) => (idx === i ? { ...x, label: e.target.value } : x)))}
                placeholder="分支名称"
                className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs font-medium focus:border-indigo-500 focus:outline-none"
              />
              <button type="button" onClick={() => moveRule(i, -1)} disabled={i === 0} className="rounded p-1 text-slate-400 hover:bg-white disabled:opacity-30">
                <ArrowUp className="h-3 w-3" />
              </button>
              <button type="button" onClick={() => moveRule(i, 1)} disabled={i === rules.length - 1} className="rounded p-1 text-slate-400 hover:bg-white disabled:opacity-30">
                <ArrowDown className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => updateRules(rules.filter((_, idx) => idx !== i))}
                className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>

            <div className="flex items-center justify-between">
              <span className="text-[11px] text-slate-600">判断表达式</span>
              <VariableInserter
                graph={graph}
                nodeId={nodeId}
                agentsById={agentsById}
                onInsert={(tok) =>
                  updateRules(rules.map((x, idx) => (idx === i ? { ...x, expression: x.expression + tok } : x)))
                }
              />
            </div>
            <input
              type="text"
              value={r.expression}
              onChange={(e) => updateRules(rules.map((x, idx) => (idx === i ? { ...x, expression: e.target.value } : x)))}
              placeholder="{{triage.json.complexity}}"
              className="w-full rounded border border-slate-200 bg-white px-2 py-1 font-mono text-xs focus:border-indigo-500 focus:outline-none"
            />

            <div className="grid grid-cols-5 gap-1.5">
              <select
                value={r.operator}
                onChange={(e) =>
                  updateRules(rules.map((x, idx) => (idx === i ? { ...x, operator: e.target.value as ConditionOperator } : x)))
                }
                className="col-span-2 rounded border border-slate-200 bg-white px-1.5 py-1 text-xs focus:border-indigo-500 focus:outline-none"
              >
                {(Object.keys(OPERATOR_LABELS) as ConditionOperator[]).map((op) => (
                  <option key={op} value={op}>
                    {OPERATOR_LABELS[op]}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={r.value}
                disabled={r.operator === 'exists'}
                onChange={(e) => updateRules(rules.map((x, idx) => (idx === i ? { ...x, value: e.target.value } : x)))}
                placeholder={r.operator === 'exists' ? '无需比对值' : '比对值'}
                className="col-span-3 rounded border border-slate-200 bg-white px-2 py-1 text-xs disabled:bg-slate-100 focus:border-indigo-500 focus:outline-none"
              />
            </div>
          </div>
        ))}
      </div>

      <label className="block border-t border-slate-200 pt-2.5">
        <span className="text-xs font-medium text-slate-700">兜底（default）分支标签</span>
        <input
          type="text"
          value={data.defaultLabel ?? '默认'}
          onChange={(e) => onUpdate((p) => ({ ...p, defaultLabel: e.target.value }))}
          className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
        />
      </label>
    </div>
  );
}

/* ---------- 4. End 配置 ---------- */
function EndConfigEditor({
  nodeId,
  data,
  graph,
  agentsById,
  onUpdate,
}: {
  nodeId: string;
  data: EndNodeData;
  graph: WorkflowGraph;
  agentsById: Map<string, Agent>;
  onUpdate: (u: (p: Record<string, unknown>) => Record<string, unknown>) => void;
}) {
  const tplRef = useRef<HTMLTextAreaElement>(null);

  return (
    <div className="space-y-3">
      <label className="block">
        <span className="text-xs font-medium text-slate-700">节点展示名</span>
        <input
          type="text"
          value={data.label ?? ''}
          onChange={(e) => onUpdate((p) => ({ ...p, label: e.target.value }))}
          className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
        />
      </label>

      <div>
        <div className="mb-1 flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-slate-700">最终输出模板（Markdown）</span>
          <VariableInserter
            graph={graph}
            nodeId={nodeId}
            agentsById={agentsById}
            onInsert={(tok) =>
              onUpdate((p) => ({
                ...p,
                outputTemplate: insertAtCursor(tplRef.current, String(p.outputTemplate ?? ''), tok),
              }))
            }
          />
        </div>
        <textarea
          ref={tplRef}
          rows={8}
          value={data.outputTemplate ?? ''}
          onChange={(e) => onUpdate((p) => ({ ...p, outputTemplate: e.target.value }))}
          placeholder="使用上游变量拼接最终 Markdown 报告，如 {{editor.output}}"
          className="w-full rounded-lg border border-slate-200 px-2.5 py-2 font-mono text-xs leading-relaxed focus:border-indigo-500 focus:outline-none"
        />
      </div>
    </div>
  );
}
