import { useMemo, useState, type FormEvent } from 'react';
import {
  TOOL_META,
  type Agent,
  type AgentInput,
  type AgentReference,
  type AgentRoleType,
  type OutputMode,
  type ToolName,
} from '@agentweave/shared';
import { AlertTriangle, Copy, Crown, ExternalLink, Pencil, Plus, Search, Sparkles, Trash2, Wrench } from 'lucide-react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../api';
import { Modal } from '../components/Modal';
import { ModelPickerField } from '../components/ModelPickerField';
import { useAppDataStore } from '../stores/appData';

const PRESET_COLORS = ['#7c3aed', '#6366f1', '#2563eb', '#0ea5e9', '#14b8a6', '#22c55e', '#ea580c', '#db2777', '#9333ea', '#475569'];

interface AgentFormState {
  name: string;
  roleType: AgentRoleType;
  description: string;
  avatarColor: string;
  providerId: string;
  modelName: string;
  temperature: number;
  systemPrompt: string;
  outputMode: OutputMode;
  outputSchemaJson: string;
  enabledTools: ToolName[];
}

export function AgentsPage() {
  const { agents, providers, reloadAgents } = useAppDataStore();
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<Agent | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictModal, setConflictModal] = useState<{ agentName: string; message: string; workflows: AgentReference[] } | null>(null);

  const [form, setForm] = useState<AgentFormState>({
    name: '',
    roleType: 'worker',
    description: '',
    avatarColor: '#0ea5e9',
    providerId: '',
    modelName: '',
    temperature: 0.7,
    systemPrompt: '',
    outputMode: 'text',
    outputSchemaJson: '',
    enabledTools: [],
  });

  const providersById = useMemo(() => new Map(providers.map((p) => [p.id, p])), [providers]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return agents;
    return agents.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        a.description.toLowerCase().includes(q) ||
        a.systemPrompt.toLowerCase().includes(q),
    );
  }, [agents, query]);

  const masters = useMemo(() => filtered.filter((a) => a.roleType === 'master'), [filtered]);
  const workers = useMemo(() => filtered.filter((a) => a.roleType === 'worker'), [filtered]);

  const openCreate = (roleType: AgentRoleType) => {
    const defaultProv = providers[0];
    setEditing(null);
    setFormError(null);
    setForm({
      name: '',
      roleType,
      description: '',
      avatarColor: roleType === 'master' ? '#7c3aed' : '#0ea5e9',
      providerId: defaultProv?.id ?? '',
      modelName: defaultProv?.defaultModel ?? '',
      temperature: 0.7,
      systemPrompt: '',
      outputMode: 'text',
      outputSchemaJson: '',
      enabledTools: [],
    });
    setModalOpen(true);
  };

  const openEdit = (a: Agent) => {
    setEditing(a);
    setFormError(null);
    setForm({
      name: a.name,
      roleType: a.roleType,
      description: a.description,
      avatarColor: a.avatarColor,
      providerId: a.providerId,
      modelName: a.modelName,
      temperature: a.temperature,
      systemPrompt: a.systemPrompt,
      outputMode: a.outputMode,
      outputSchemaJson: a.outputSchemaJson,
      enabledTools: [...a.enabledTools],
    });
    setModalOpen(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    try {
      const payload: AgentInput = {
        name: form.name,
        roleType: form.roleType,
        description: form.description,
        avatarColor: form.avatarColor,
        providerId: form.providerId,
        modelName: form.modelName,
        temperature: form.temperature,
        systemPrompt: form.systemPrompt,
        outputMode: form.outputMode,
        outputSchemaJson: form.outputMode === 'json' ? form.outputSchemaJson : '',
        enabledTools: form.enabledTools,
      };
      if (editing) await api.updateAgent(editing.id, payload);
      else await api.createAgent(payload);
      await reloadAgents();
      setModalOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleClone = async (a: Agent) => {
    await api.cloneAgent(a.id);
    await reloadAgents();
  };

  const handleDelete = async (a: Agent) => {
    try {
      await api.deleteAgent(a.id);
      await reloadAgents();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const details = err.details as { workflows?: AgentReference[] } | undefined;
        setConflictModal({
          agentName: a.name,
          message: err.message,
          workflows: details?.workflows ?? [],
        });
      } else {
        window.alert(err instanceof Error ? err.message : '删除失败');
      }
    }
  };

  const renderGrid = (list: Agent[], emptyText: string) =>
    list.length === 0 ? (
      <div className="rounded-xl border border-dashed border-slate-200 bg-white p-8 text-center text-xs text-slate-400">{emptyText}</div>
    ) : (
      <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
        {list.map((a) => {
          const prov = providersById.get(a.providerId);
          const refs = a.references ?? [];
          return (
            <div key={a.id} className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-4 shadow-2xs transition hover:border-indigo-200">
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <span
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-white shadow-xs"
                      style={{ backgroundColor: a.avatarColor }}
                    >
                      {a.roleType === 'master' ? <Crown className="h-4 w-4" /> : <Sparkles className="h-4 w-4" />}
                    </span>
                    <div>
                      <div className="flex items-center gap-1.5">
                        <h3 className="text-sm font-semibold text-slate-900">{a.name}</h3>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                            a.roleType === 'master' ? 'bg-violet-100 text-violet-700' : 'bg-sky-100 text-sky-700'
                          }`}
                        >
                          {a.roleType === 'master' ? '主 Agent' : '子 Agent'}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-400">
                        {prov?.name ?? '未知提供方'} · <code className="text-slate-600">{a.modelName || prov?.defaultModel || '默认'}</code>
                      </div>
                    </div>
                  </div>
                </div>

                {a.description && <p className="mt-2.5 line-clamp-2 text-xs leading-relaxed text-slate-600">{a.description}</p>}

                <div className="mt-3 flex flex-wrap gap-1.5 text-[11px]">
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600">温度 {a.temperature}</span>
                  <span className={`rounded px-1.5 py-0.5 ${a.outputMode === 'json' ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-600'}`}>
                    {a.outputMode === 'json' ? 'JSON 输出' : '文本输出'}
                  </span>
                  {a.enabledTools.length > 0 && (
                    <span className="inline-flex items-center gap-1 rounded bg-teal-50 px-1.5 py-0.5 text-teal-700">
                      <Wrench className="h-3 w-3" />
                      {a.enabledTools.join(', ')}
                    </span>
                  )}
                </div>

                {/* 工作流引用列表 */}
                <div className="mt-3 border-t border-slate-100 pt-2.5">
                  <div className="text-[11px] font-medium text-slate-500">
                    被工作流引用（{refs.length}）
                  </div>
                  {refs.length === 0 ? (
                    <div className="mt-1 text-[11px] text-slate-400">暂未被任何工作流引用</div>
                  ) : (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {refs.map((r) => (
                        <Link
                          key={r.workflowId}
                          to={`/workflows/${r.workflowId}`}
                          className="inline-flex items-center gap-1 rounded-md border border-indigo-100 bg-indigo-50/70 px-1.5 py-0.5 text-[11px] text-indigo-700 hover:bg-indigo-100"
                        >
                          {r.workflowName}
                          <ExternalLink className="h-2.5 w-2.5" />
                        </Link>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="mt-3.5 flex items-center justify-end gap-1.5 border-t border-slate-100 pt-2.5">
                <button
                  type="button"
                  onClick={() => openEdit(a)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-50"
                >
                  <Pencil className="h-3 w-3" />
                  编辑
                </button>
                <button
                  type="button"
                  onClick={() => void handleClone(a)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-50"
                >
                  <Copy className="h-3 w-3" />
                  克隆
                </button>
                <button
                  type="button"
                  onClick={() => void handleDelete(a)}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-2.5 py-1 text-xs text-rose-700 hover:bg-rose-50"
                >
                  <Trash2 className="h-3 w-3" />
                  删除
                </button>
              </div>
            </div>
          );
        })}
      </div>
    );

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center justify-between gap-4 border-b border-slate-200 bg-white px-6 py-4">
        <div>
          <h1 className="text-lg font-bold text-slate-900">Agent 角色资产库</h1>
          <p className="mt-0.5 text-xs text-slate-500">
            管理可复用的主 Agent 与子 Agent 角色；修改角色参数会自动同步影响所有未覆写对应字段的画布节点。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索角色..."
              className="w-52 rounded-lg border border-slate-200 bg-slate-50 py-1.5 pr-3 pl-8 text-xs focus:border-indigo-500 focus:bg-white focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={() => openCreate('master')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-700"
          >
            <Plus className="h-3.5 w-3.5" />
            新建主 Agent
          </button>
          <button
            type="button"
            onClick={() => openCreate('worker')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
          >
            <Plus className="h-3.5 w-3.5" />
            新建子 Agent
          </button>
        </div>
      </header>

      <main className="flex-1 space-y-6 overflow-y-auto p-6">
        <section>
          <div className="mb-3 flex items-center gap-2">
            <Crown className="h-4 w-4 text-violet-600" />
            <h2 className="text-sm font-bold text-slate-800">主 Agent（规划、分诊路由、汇总质检）</h2>
            <span className="rounded-full bg-violet-100 px-2 py-0.5 text-xs font-semibold text-violet-700">{masters.length}</span>
          </div>
          {renderGrid(masters, '暂无主 Agent，点击右上角创建')}
        </section>

        <section>
          <div className="mb-3 flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-sky-600" />
            <h2 className="text-sm font-bold text-slate-800">子 Agent（专项执行、工具调用）</h2>
            <span className="rounded-full bg-sky-100 px-2 py-0.5 text-xs font-semibold text-sky-700">{workers.length}</span>
          </div>
          {renderGrid(workers, '暂无子 Agent，点击右上角创建')}
        </section>
      </main>

      {/* 新建 / 编辑 Agent 弹窗 */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? `编辑角色：${editing.name}` : '新建 Agent 角色'}
        widthClass="max-w-2xl"
        footer={
          <>
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              取消
            </button>
            <button
              type="submit"
              form="aw-agent-form"
              disabled={saving}
              className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {saving ? '保存中...' : '保存角色'}
            </button>
          </>
        }
      >
        <form id="aw-agent-form" onSubmit={handleSubmit} className="space-y-3.5">
          {formError && <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{formError}</div>}

          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="text-xs font-medium text-slate-700">角色名称 *</span>
              <input
                type="text"
                required
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="如：技术调研专家"
                className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
              />
            </label>

            <label className="block">
              <span className="text-xs font-medium text-slate-700">角色类型</span>
              <select
                value={form.roleType}
                onChange={(e) => setForm((f) => ({ ...f, roleType: e.target.value as AgentRoleType }))}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
              >
                <option value="master">主 Agent（规划 / 路由 / 汇总）</option>
                <option value="worker">子 Agent（专项执行）</option>
              </select>
            </label>
          </div>

          <label className="block">
            <span className="text-xs font-medium text-slate-700">职责简介</span>
            <input
              type="text"
              value={form.description}
              onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
              placeholder="简要说明该角色的职责边界"
              className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
            />
          </label>

          <div>
            <span className="text-xs font-medium text-slate-700">主题色</span>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              {PRESET_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setForm((f) => ({ ...f, avatarColor: c }))}
                  style={{ backgroundColor: c }}
                  className={`h-6 w-6 rounded-full transition ${form.avatarColor === c ? 'ring-2 ring-slate-900 ring-offset-2' : ''}`}
                  aria-label={`选择颜色 ${c}`}
                />
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="block sm:col-span-2">
              <span className="text-xs font-medium text-slate-700">模型提供方 *</span>
              <select
                required
                value={form.providerId}
                onChange={(e) => setForm((f) => ({ ...f, providerId: e.target.value }))}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
              >
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="text-xs font-medium text-slate-700">温度 (0–2)</span>
              <input
                type="number"
                min={0}
                max={2}
                step={0.1}
                value={form.temperature}
                onChange={(e) => setForm((f) => ({ ...f, temperature: Number(e.target.value) || 0 }))}
                className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
              />
            </label>
          </div>

          <div className="space-y-1">
            <span className="block text-xs font-medium text-slate-700">模型名称</span>
            <ModelPickerField
              value={form.modelName}
              onChange={(modelId) => setForm((f) => ({ ...f, modelName: modelId }))}
              placeholder="留空使用提供方默认模型，或点右侧获取上游模型列表"
              resetKey={form.providerId}
              getFetchInput={() => {
                const prov = providersById.get(form.providerId);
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

          <label className="block">
            <span className="text-xs font-medium text-slate-700">System Prompt</span>
            <textarea
              rows={4}
              value={form.systemPrompt}
              onChange={(e) => setForm((f) => ({ ...f, systemPrompt: e.target.value }))}
              placeholder="定义该 Agent 的人设、规则和输出风格..."
              className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-xs leading-relaxed focus:border-indigo-500 focus:outline-none"
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <span className="text-xs font-medium text-slate-700">输出模式</span>
              <div className="mt-1 grid grid-cols-2 gap-1.5">
                {(['text', 'json'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setForm((f) => ({ ...f, outputMode: m }))}
                    className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                      form.outputMode === m ? 'border-indigo-500 bg-indigo-50 text-indigo-700' : 'border-slate-200 text-slate-600'
                    }`}
                  >
                    {m === 'text' ? '自由文本' : '结构化 JSON'}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {form.outputMode === 'json' && (
            <label className="block">
              <span className="text-xs font-medium text-slate-700">输出 JSON Schema（可选，运行时 Zod 强校验）</span>
              <textarea
                rows={5}
                value={form.outputSchemaJson}
                onChange={(e) => setForm((f) => ({ ...f, outputSchemaJson: e.target.value }))}
                placeholder='{"type":"object","properties":{"route":{"type":"string","enum":["fast","deep"]}},"required":["route"]}'
                className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-[11px] focus:border-indigo-500 focus:outline-none"
              />
            </label>
          )}

          <div>
            <span className="text-xs font-medium text-slate-700">挂载内置工具（最小权限）</span>
            <div className="mt-1.5 grid grid-cols-2 gap-2">
              {TOOL_META.map((t) => {
                const checked = form.enabledTools.includes(t.name);
                return (
                  <label key={t.name} className="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-200 p-2 hover:bg-slate-50">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          enabledTools: e.target.checked
                            ? [...new Set([...f.enabledTools, t.name])]
                            : f.enabledTools.filter((x) => x !== t.name),
                        }))
                      }
                      className="mt-0.5"
                    />
                    <div>
                      <div className="text-xs font-medium text-slate-800">{t.label}</div>
                      <div className="text-[10px] text-slate-500">{t.name}</div>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>
        </form>
      </Modal>

      {/* 409 删除引用保护提示弹窗 */}
      <Modal
        open={Boolean(conflictModal)}
        onClose={() => setConflictModal(null)}
        title="无法删除：该角色正被工作流引用"
        footer={
          <button
            type="button"
            onClick={() => setConflictModal(null)}
            className="rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
          >
            知道了
          </button>
        }
      >
        {conflictModal && (
          <div className="space-y-3">
            <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <div>{conflictModal.message}</div>
            </div>
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-slate-700">受影响的工作流：</div>
              {conflictModal.workflows.map((w) => (
                <Link
                  key={w.workflowId}
                  to={`/workflows/${w.workflowId}`}
                  onClick={() => setConflictModal(null)}
                  className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-800 hover:border-indigo-300 hover:bg-indigo-50/40"
                >
                  <div>
                    <div className="font-medium">{w.workflowName}</div>
                    <div className="text-[11px] text-slate-500">引用节点：{w.nodeIds.join(', ')}</div>
                  </div>
                  <span className="inline-flex items-center gap-1 text-indigo-600">
                    前往调整
                    <ExternalLink className="h-3.5 w-3.5" />
                  </span>
                </Link>
              ))}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
