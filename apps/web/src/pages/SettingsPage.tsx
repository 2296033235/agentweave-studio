import { useEffect, useState, type FormEvent } from 'react';
import type {
  CliPresetId,
  DetectedCliAgent,
  ModelProviderPublic,
  ProviderTestResult,
  ProviderType,
  SearchProvider,
} from '@agentweave/shared';
import {
  CheckCircle2,
  Cpu,
  FolderCheck,
  FolderOpen,
  FolderSearch,
  Globe,
  Loader2,
  Pencil,
  Plus,
  Radar,
  Save,
  Server,
  Terminal,
  Trash2,
  XCircle,
  Zap,
} from 'lucide-react';
import { api } from '../api';
import { Modal } from '../components/Modal';
import { ModelPickerField } from '../components/ModelPickerField';
import { useAppDataStore } from '../stores/appData';

const PROVIDER_TYPE_LABELS: Record<ProviderType, string> = {
  openai_compatible: 'OpenAI 兼容接口',
  google_gemini: 'Google Gemini',
  ollama: '本地 Ollama',
  local_cli: '本机 CLI Agent',
  mock: '内置 Mock Provider',
};

const CLI_PRESET_OPTIONS: { id: CliPresetId; label: string; cmd: string }[] = [
  { id: 'claude', label: 'Claude Code CLI (claude)', cmd: 'claude' },
  { id: 'codex', label: 'OpenAI Codex CLI (codex)', cmd: 'codex' },
  { id: 'gemini', label: 'Gemini CLI (gemini)', cmd: 'gemini' },
  { id: 'openclaw', label: 'OpenClaw CLI (openclaw)', cmd: 'openclaw' },
  { id: 'opencode', label: 'OpenCode CLI (opencode)', cmd: 'opencode' },
  { id: 'aider', label: 'Aider CLI (aider)', cmd: 'aider' },
  { id: 'agy', label: 'Antigravity CLI (agy)', cmd: 'agy' },
  { id: 'custom', label: '自定义本机 CLI / 脚本', cmd: '' },
];

interface ProviderFormState {
  name: string;
  type: ProviderType;
  baseUrl: string;
  apiKey: string;
  clearApiKey: boolean;
  defaultModel: string;
  cliPreset: CliPresetId;
  cliArgsText: string;
}

export function SettingsPage() {
  const { providers, settings, reloadProviders, reloadSettings } = useAppDataStore();

  /* ---------- 本机 CLI 自动扫描 ---------- */
  const [scanningCli, setScanningCli] = useState(false);
  const [detectedClis, setDetectedClis] = useState<DetectedCliAgent[] | null>(null);
  const [addingCliPreset, setAddingCliPreset] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);

  /* ---------- Provider 表单弹窗 ---------- */
  const [provModalOpen, setProvModalOpen] = useState(false);
  const [editingProv, setEditingProv] = useState<ModelProviderPublic | null>(null);
  const [provForm, setProvForm] = useState<ProviderFormState>({
    name: '',
    type: 'openai_compatible',
    baseUrl: '',
    apiKey: '',
    clearApiKey: false,
    defaultModel: '',
    cliPreset: 'codex',
    cliArgsText: '',
  });
  const [provSaving, setProvSaving] = useState(false);
  const [provError, setProvError] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, ProviderTestResult>>({});
  const [modalTesting, setModalTesting] = useState(false);
  const [modalTestResult, setModalTestResult] = useState<ProviderTestResult | null>(null);

  /* ---------- 全局工具与引擎设置 ---------- */
  const [workspaceRoot, setWorkspaceRoot] = useState('');
  const [workspaceCheck, setWorkspaceCheck] = useState<{ ok: boolean; resolvedPath: string; message: string } | null>(null);
  const [searchProvider, setSearchProvider] = useState<SearchProvider>('none');
  const [searchApiKey, setSearchApiKey] = useState('');
  const [clearSearchKey, setClearSearchKey] = useState(false);
  const [searchEndpoint, setSearchEndpoint] = useState('');
  const [maxConcurrency, setMaxConcurrency] = useState(4);
  const [nodeTimeoutMs, setNodeTimeoutMs] = useState(120000);
  const [maxToolSteps, setMaxToolSteps] = useState(5);
  const [maxRetries, setMaxRetries] = useState(0);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [settingsMsg, setSettingsMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const hasDesktopPicker = Boolean(window.agentweaveDesktop?.pickDirectory);

  useEffect(() => {
    if (!settings) return;
    setWorkspaceRoot(settings.workspaceRoot);
    setSearchProvider(settings.searchProvider);
    setSearchEndpoint(settings.searchEndpoint);
    setMaxConcurrency(settings.maxConcurrency);
    setNodeTimeoutMs(settings.nodeTimeoutMs);
    setMaxToolSteps(settings.maxToolSteps);
    setMaxRetries(settings.maxRetries ?? 0);
    setSearchApiKey('');
    setClearSearchKey(false);
  }, [settings]);

  const handleScanCli = async () => {
    setScanningCli(true);
    setScanError(null);
    try {
      const list = await api.detectLocalCliAgents();
      setDetectedClis(list);
    } catch (err) {
      setScanError(err instanceof Error ? err.message : '扫描本机 CLI 失败');
    } finally {
      setScanningCli(false);
    }
  };

  const isCliAlreadyAdded = (cli: DetectedCliAgent) =>
    providers.some(
      (p) =>
        p.type === 'local_cli' &&
        (p.cliPreset === cli.presetId || (cli.executablePath && p.baseUrl.toLowerCase() === cli.executablePath.toLowerCase())),
    );

  const handleQuickAddCli = async (cli: DetectedCliAgent) => {
    setAddingCliPreset(cli.presetId);
    try {
      await api.createProvider({
        name: cli.name,
        type: 'local_cli',
        baseUrl: cli.executablePath || cli.command,
        defaultModel: cli.defaultModel,
        cliPreset: cli.presetId,
        cliArgs: [],
      });
      await reloadProviders();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : '添加 CLI 提供方失败');
    } finally {
      setAddingCliPreset(null);
    }
  };

  const openCreateProvider = () => {
    setEditingProv(null);
    setProvError(null);
    setModalTestResult(null);
    setProvForm({
      name: '',
      type: 'openai_compatible',
      baseUrl: '',
      apiKey: '',
      clearApiKey: false,
      defaultModel: 'gpt-4o-mini',
      cliPreset: 'codex',
      cliArgsText: '',
    });
    setProvModalOpen(true);
  };

  const openEditProvider = (p: ModelProviderPublic) => {
    setEditingProv(p);
    setProvError(null);
    setModalTestResult(null);
    setProvForm({
      name: p.name,
      type: p.type,
      baseUrl: p.baseUrl,
      apiKey: '',
      clearApiKey: false,
      defaultModel: p.defaultModel,
      cliPreset: (p.cliPreset || 'custom') as CliPresetId,
      cliArgsText: (p.cliArgs ?? []).join('\n'),
    });
    setProvModalOpen(true);
  };

  const parseCliArgs = (text: string): string[] =>
    text
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

  const handleSaveProvider = async (e: FormEvent) => {
    e.preventDefault();
    setProvSaving(true);
    setProvError(null);
    try {
      const apiKeyPayload = provForm.clearApiKey ? '' : provForm.apiKey !== '' ? provForm.apiKey : undefined;
      const payload = {
        name: provForm.name,
        type: provForm.type,
        baseUrl: provForm.baseUrl,
        defaultModel: provForm.defaultModel,
        ...(provForm.type === 'local_cli'
          ? { cliPreset: provForm.cliPreset, cliArgs: parseCliArgs(provForm.cliArgsText) }
          : {}),
        ...(apiKeyPayload !== undefined && provForm.type !== 'local_cli' ? { apiKey: apiKeyPayload } : {}),
      };
      if (editingProv) await api.updateProvider(editingProv.id, payload);
      else await api.createProvider(payload);
      await reloadProviders();
      setProvModalOpen(false);
    } catch (err) {
      setProvError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setProvSaving(false);
    }
  };

  const handleDeleteProvider = async (p: ModelProviderPublic) => {
    if (!window.confirm(`确定删除模型提供方「${p.name}」吗？`)) return;
    try {
      await api.deleteProvider(p.id);
      await reloadProviders();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : '删除失败');
    }
  };

  const handleTestCard = async (p: ModelProviderPublic) => {
    setTestingId(p.id);
    try {
      const res = await api.testProvider({
        id: p.id,
        type: p.type,
        baseUrl: p.baseUrl,
        model: p.defaultModel,
        ...(p.cliPreset ? { cliPreset: p.cliPreset } : {}),
      });
      setTestResults((m) => ({ ...m, [p.id]: res }));
    } finally {
      setTestingId(null);
    }
  };

  const handleTestModal = async () => {
    setModalTesting(true);
    setModalTestResult(null);
    try {
      const res = await api.testProvider({
        ...(editingProv ? { id: editingProv.id } : {}),
        type: provForm.type,
        baseUrl: provForm.baseUrl,
        ...(provForm.type === 'local_cli' ? { cliPreset: provForm.cliPreset } : {}),
        ...(provForm.apiKey ? { apiKey: provForm.apiKey } : provForm.clearApiKey ? { apiKey: '' } : {}),
        model: provForm.defaultModel,
      });
      setModalTestResult(res);
    } finally {
      setModalTesting(false);
    }
  };

  const handleCheckWorkspace = async (overridePath?: string) => {
    const res = await api.checkWorkspace(overridePath ?? workspaceRoot);
    setWorkspaceCheck(res);
  };

  const handlePickWorkspace = async () => {
    if (!window.agentweaveDesktop?.pickDirectory) return;
    try {
      const picked = await window.agentweaveDesktop.pickDirectory(workspaceRoot);
      if (!picked) return;
      setWorkspaceRoot(picked);
      setWorkspaceCheck(null);
      await handleCheckWorkspace(picked);
    } catch (err) {
      setWorkspaceCheck({ ok: false, resolvedPath: '', message: err instanceof Error ? err.message : '选择文件夹失败' });
    }
  };

  const handleOpenWorkspace = async () => {
    try {
      const configured = workspaceRoot.trim();
      if (configured && window.agentweaveDesktop?.openPath) {
        const res = await window.agentweaveDesktop.openPath(configured);
        if (res.ok) {
          setWorkspaceCheck({ ok: true, resolvedPath: configured, message: '已在系统文件管理器中打开目录' });
          return;
        }
      }
      const res = await api.openWorkspace();
      setWorkspaceCheck({
        ok: true,
        resolvedPath: res.path,
        message: res.usingDefault ? '已在文件管理器中打开 AW 默认工作目录' : '已在文件管理器中打开当前工作目录',
      });
    } catch (err) {
      setWorkspaceCheck({ ok: false, resolvedPath: '', message: err instanceof Error ? err.message : '打开目录失败' });
    }
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    setSettingsSaving(true);
    setSettingsMsg(null);
    try {
      const keyPayload = clearSearchKey ? '' : searchApiKey !== '' ? searchApiKey : undefined;
      await api.updateSettings({
        workspaceRoot,
        searchProvider,
        ...(keyPayload !== undefined ? { searchApiKey: keyPayload } : {}),
        searchEndpoint,
        maxConcurrency,
        nodeTimeoutMs,
        maxToolSteps,
        maxRetries,
      });
      await reloadSettings();
      setSettingsMsg({ ok: true, text: '本地设置已保存' });
    } catch (err) {
      setSettingsMsg({ ok: false, text: err instanceof Error ? err.message : '保存设置失败' });
    } finally {
      setSettingsSaving(false);
    }
  };

  const foundClis = detectedClis?.filter((c) => c.found) ?? [];
  const missingClis = detectedClis?.filter((c) => !c.found) ?? [];

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <header className="shrink-0 border-b border-slate-200 bg-white px-6 py-4">
        <h1 className="text-lg font-bold text-slate-900">本地设置与模型接入</h1>
        <p className="mt-0.5 text-xs text-slate-500">
          支持云端 API、本地 Ollama 与本机 CLI Agent（复用本机登录态）；所有 API Key 均在本地服务端密文存储，绝不向前端明文回传。
        </p>
      </header>

      <main className="flex-1 space-y-6 overflow-y-auto p-6">
        {/* 1. 模型提供方 + 本机 CLI 自动扫描 */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Server className="h-4 w-4 text-indigo-600" />
              <h2 className="text-sm font-bold text-slate-900">模型提供方（API 与本机 CLI Agent）</h2>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleScanCli()}
                disabled={scanningCli}
                className="inline-flex items-center gap-1.5 rounded-lg border border-violet-200 bg-violet-50 px-3 py-1.5 text-xs font-semibold text-violet-700 hover:bg-violet-100 disabled:opacity-50"
              >
                {scanningCli ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Radar className="h-3.5 w-3.5" />}
                {scanningCli ? '扫描中...' : '扫描本机 CLI Agent'}
              </button>
              <button
                type="button"
                onClick={openCreateProvider}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
              >
                <Plus className="h-3.5 w-3.5" />
                新增提供方
              </button>
            </div>
          </div>

          {/* 扫描结果面板 */}
          {scanError && (
            <div className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{scanError}</div>
          )}

          {detectedClis && (
            <div className="mb-4 space-y-3 rounded-xl border border-violet-200 bg-violet-50/40 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-violet-900">
                  <Terminal className="h-4 w-4 text-violet-600" />
                  <span>
                    本机 CLI 自动扫描完成：发现 <strong className="text-emerald-700">{foundClis.length}</strong> 个已安装 CLI（扫描范围：系统 PATH + npm / pnpm / nvm / Volta / Python / Homebrew / 桌面端与 IDE 扩展内置 CLI）
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setDetectedClis(null)}
                  className="text-xs text-slate-400 hover:text-slate-700"
                >
                  收起
                </button>
              </div>

              {foundClis.length === 0 ? (
                <div className="rounded-lg border border-dashed border-violet-200 bg-white px-3 py-3 text-xs text-slate-500">
                  暂未在常见目录检测到内置 CLI（Claude Code / Codex / Gemini / OpenClaw / OpenCode / Aider / Antigravity）。你也可以点「新增提供方 → 本机 CLI Agent」手动指定任意本地可执行路径。
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                  {foundClis.map((cli) => {
                    const added = isCliAlreadyAdded(cli);
                    return (
                      <div key={cli.presetId} className="flex items-start justify-between gap-3 rounded-lg border border-emerald-200 bg-white p-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-semibold text-slate-900">{cli.name}</span>
                            <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800">已安装</span>
                            {/WindowsApps|\.app\/Contents\//i.test(cli.executablePath) && (
                              <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-medium text-sky-800">桌面版内置</span>
                            )}
                            {/[/\\]extensions[/\\]/i.test(cli.executablePath) && (
                              <span className="rounded bg-teal-100 px-1.5 py-0.5 text-[10px] font-medium text-teal-800">扩展内置</span>
                            )}
                            {cli.supportsResume && (
                              <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] text-indigo-700">支持终端接管</span>
                            )}
                          </div>
                          {cli.version && <div className="mt-0.5 text-[11px] text-slate-600">{cli.version}</div>}
                          <div className="mt-1 truncate font-mono text-[10px] text-slate-400" title={cli.executablePath}>
                            {cli.executablePath}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={added || addingCliPreset === cli.presetId}
                          onClick={() => void handleQuickAddCli(cli)}
                          className={`shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                            added
                              ? 'border border-emerald-200 bg-emerald-50 text-emerald-700'
                              : 'bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-50'
                          }`}
                        >
                          {added ? '已接入' : addingCliPreset === cli.presetId ? '接入中...' : '一键接入'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {missingClis.length > 0 && (
                <details className="text-xs text-slate-500">
                  <summary className="cursor-pointer select-none hover:text-slate-800">
                    查看未在本机检测到的其他支持 CLI（{missingClis.length} 个）
                  </summary>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {missingClis.map((cli) => (
                      <span
                        key={cli.presetId}
                        title={cli.description}
                        className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-500"
                      >
                        {cli.name} (<code>{cli.command}</code>)
                      </span>
                    ))}
                  </div>
                </details>
              )}
            </div>
          )}

          <div className="space-y-2.5">
            {providers.map((p) => {
              const tr = testResults[p.id];
              return (
                <div key={p.id} className="rounded-lg border border-slate-200 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-slate-900">{p.name}</span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                            p.type === 'local_cli' ? 'bg-violet-100 text-violet-700' : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {PROVIDER_TYPE_LABELS[p.type]}
                        </span>
                        {p.type === 'local_cli' && p.cliPreset && (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">{p.cliPreset}</span>
                        )}
                        {p.isBuiltin && <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">内置</span>}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
                        <span>
                          默认模型：<code className="text-slate-700">{p.defaultModel || (p.type === 'local_cli' ? '使用 CLI 默认' : '未填')}</code>
                        </span>
                        {p.baseUrl && (
                          <span>
                            {p.type === 'local_cli' ? '可执行路径：' : 'Base URL：'}
                            <code className="text-slate-700">{p.baseUrl}</code>
                          </span>
                        )}
                        {p.type !== 'mock' && p.type !== 'local_cli' && (
                          <span>API Key：{p.hasApiKey ? <code className="text-emerald-700">{p.apiKeyMasked}</code> : <span className="text-slate-400">未配置</span>}</span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleTestCard(p)}
                        disabled={testingId === p.id}
                        className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
                      >
                        {testingId === p.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}
                        连通性测试
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditProvider(p)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-50"
                      >
                        <Pencil className="h-3 w-3" />
                        编辑
                      </button>
                      {!p.isBuiltin && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteProvider(p)}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-2.5 py-1 text-xs text-rose-700 hover:bg-rose-50"
                        >
                          <Trash2 className="h-3 w-3" />
                          删除
                        </button>
                      )}
                    </div>
                  </div>

                  {tr && (
                    <div
                      className={`mt-2.5 flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs ${
                        tr.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-rose-200 bg-rose-50 text-rose-800'
                      }`}
                    >
                      {tr.ok ? <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" /> : <XCircle className="h-4 w-4 shrink-0 text-rose-600" />}
                      <span>
                        {tr.message}（{tr.latencyMs}ms）
                        {tr.sample ? ` · 返回示例：${tr.sample}` : ''}
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* 2. 统一工作目录、内置工具与引擎参数 */}
        <form onSubmit={handleSaveSettings} className="space-y-6">
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs space-y-4">
            <div className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-teal-600" />
              <h2 className="text-sm font-bold text-slate-900">AW 平台统一工作目录与内置工具</h2>
            </div>

            {/* AW 统一工作目录 */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-700">AW 平台统一工作目录（workspace_root）</label>
              <div className="flex flex-wrap gap-2">
                <input
                  type="text"
                  value={workspaceRoot}
                  onChange={(e) => {
                    setWorkspaceRoot(e.target.value);
                    setWorkspaceCheck(null);
                  }}
                  placeholder="例如 E:\AI\my-workspace（留空时：fs 工具禁用，本机 CLI 使用 AW 默认目录）"
                  className="min-w-[260px] flex-1 rounded-lg border border-slate-200 px-3 py-1.5 font-mono text-xs focus:border-indigo-500 focus:outline-none"
                />
                {hasDesktopPicker && (
                  <button
                    type="button"
                    onClick={() => void handlePickWorkspace()}
                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100"
                  >
                    <FolderSearch className="h-3.5 w-3.5" />
                    选择文件夹
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleCheckWorkspace()}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  <FolderCheck className="h-3.5 w-3.5" />
                  校验目录
                </button>
                <button
                  type="button"
                  onClick={() => void handleOpenWorkspace()}
                  className="inline-flex items-center gap-1 rounded-lg border border-teal-200 bg-teal-50 px-3 py-1.5 text-xs font-medium text-teal-700 hover:bg-teal-100"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  打开目录
                </button>
              </div>
              <p className="text-[11px] text-slate-500">
                所有模型（通过 <code>fs_read / fs_write</code> 工具）以及 <strong>本机 CLI Agent</strong> 产生的文件全部统一保存在此目录内；<code>fs</code> 工具经过三重防穿越校验，未配置时本机 CLI 会自动使用 AW 默认工作目录并在 Trace 中显示路径。
              </p>
              {workspaceCheck && (
                <div
                  className={`rounded-lg border px-3 py-1.5 text-xs ${
                    workspaceCheck.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-rose-200 bg-rose-50 text-rose-800'
                  }`}
                >
                  {workspaceCheck.message}
                  {workspaceCheck.resolvedPath && <span className="ml-2 font-mono opacity-80">({workspaceCheck.resolvedPath})</span>}
                </div>
              )}
            </div>

            {/* 联网搜索 Provider */}
            <div className="grid grid-cols-1 gap-3 border-t border-slate-100 pt-4 md:grid-cols-3">
              <label className="block">
                <span className="text-xs font-medium text-slate-700">联网搜索提供方（web_search）</span>
                <select
                  value={searchProvider}
                  onChange={(e) => setSearchProvider(e.target.value as SearchProvider)}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
                >
                  <option value="none">未配置（仅 Mock 模式可用）</option>
                  <option value="tavily">Tavily Search API</option>
                  <option value="brave">Brave Search API</option>
                  <option value="custom_webhook">自定义 JSON 搜索 Webhook</option>
                </select>
              </label>

              <label className="block">
                <span className="text-xs font-medium text-slate-700">
                  搜索 API Key
                  {settings?.hasSearchApiKey && <code className="ml-1.5 text-[10px] text-emerald-700">{settings.searchApiKeyMasked}</code>}
                </span>
                <input
                  type="password"
                  value={searchApiKey}
                  disabled={clearSearchKey}
                  onChange={(e) => setSearchApiKey(e.target.value)}
                  placeholder={settings?.hasSearchApiKey ? '留空保持原 Key' : '输入搜索 API Key'}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs disabled:bg-slate-100 focus:border-indigo-500 focus:outline-none"
                />
                {settings?.hasSearchApiKey && (
                  <label className="mt-1 inline-flex items-center gap-1 text-[11px] text-slate-500">
                    <input type="checkbox" checked={clearSearchKey} onChange={(e) => setClearSearchKey(e.target.checked)} />
                    清除已保存的搜索 Key
                  </label>
                )}
              </label>

              <label className="block">
                <span className="text-xs font-medium text-slate-700">自定义 Webhook 地址</span>
                <input
                  type="url"
                  value={searchEndpoint}
                  disabled={searchProvider !== 'custom_webhook'}
                  onChange={(e) => setSearchEndpoint(e.target.value)}
                  placeholder="https://your-search-endpoint/search"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-xs disabled:bg-slate-100 focus:border-indigo-500 focus:outline-none"
                />
              </label>
            </div>
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs space-y-4">
            <div className="flex items-center gap-2">
              <Cpu className="h-4 w-4 text-violet-600" />
              <h2 className="text-sm font-bold text-slate-900">DAG 调度引擎参数</h2>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
              <label className="block">
                <span className="text-xs font-medium text-slate-700">最大并发节点数（1–32）</span>
                <input
                  type="number"
                  min={1}
                  max={32}
                  value={maxConcurrency}
                  onChange={(e) => setMaxConcurrency(Number(e.target.value) || 4)}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
                />
              </label>

              <label className="block">
                <span className="text-xs font-medium text-slate-700">单节点超时时间（毫秒）</span>
                <input
                  type="number"
                  min={1000}
                  max={3600000}
                  step={1000}
                  value={nodeTimeoutMs}
                  onChange={(e) => setNodeTimeoutMs(Number(e.target.value) || 120000)}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
                />
              </label>

              <label className="block">
                <span className="text-xs font-medium text-slate-700">单节点最大工具步数（1–50）</span>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={maxToolSteps}
                  onChange={(e) => setMaxToolSteps(Number(e.target.value) || 5)}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
                />
              </label>

              <label className="block">
                <span className="text-xs font-medium text-slate-700">失败自动重试次数（0–3 次）</span>
                <input
                  type="number"
                  min={0}
                  max={3}
                  value={maxRetries}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    setMaxRetries(Number.isFinite(n) ? Math.max(0, Math.min(3, Math.trunc(n))) : 0);
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
                />
                <span className="mt-1 block text-[10px] text-slate-400">
                  API/CLI 瞬时失败时按 1s→2s→4s 指数退避重试（安全工具越界不重试）
                </span>
              </label>
            </div>

            <div className="flex items-center justify-between pt-2">
              <div>
                {settingsMsg && (
                  <span className={`text-xs font-medium ${settingsMsg.ok ? 'text-emerald-700' : 'text-rose-700'}`}>
                    {settingsMsg.text}
                  </span>
                )}
              </div>
              <button
                type="submit"
                disabled={settingsSaving}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                {settingsSaving ? '保存中...' : '保存全局设置'}
              </button>
            </div>
          </section>
        </form>
      </main>

      {/* 新增 / 编辑模型提供方弹窗 */}
      <Modal
        open={provModalOpen}
        onClose={() => setProvModalOpen(false)}
        title={editingProv ? `编辑提供方：${editingProv.name}` : '新增模型提供方'}
        footer={
          <>
            <button
              type="button"
              onClick={() => void handleTestModal()}
              disabled={modalTesting}
              className="mr-auto inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
            >
              {modalTesting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}
              测试连通性
            </button>
            <button
              type="button"
              onClick={() => setProvModalOpen(false)}
              className="rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              取消
            </button>
            <button
              type="submit"
              form="aw-provider-form"
              disabled={provSaving}
              className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {provSaving ? '保存中...' : '保存'}
            </button>
          </>
        }
      >
        <form id="aw-provider-form" onSubmit={handleSaveProvider} className="space-y-3.5">
          {provError && <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{provError}</div>}

          <label className="block">
            <span className="text-xs font-medium text-slate-700">展示名称 *</span>
            <input
              type="text"
              required
              value={provForm.name}
              onChange={(e) => setProvForm((f) => ({ ...f, name: e.target.value }))}
              placeholder="如：OpenAI / DeepSeek / Codex CLI / 本地 Ollama"
              className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
            />
          </label>

          <label className="block">
            <span className="text-xs font-medium text-slate-700">接口协议类型</span>
            <select
              value={provForm.type}
              disabled={editingProv?.isBuiltin}
              onChange={(e) => {
                const nextType = e.target.value as ProviderType;
                setProvForm((f) => ({
                  ...f,
                  type: nextType,
                  baseUrl:
                    nextType === 'ollama' && !f.baseUrl
                      ? 'http://127.0.0.1:11434'
                      : nextType === 'local_cli'
                        ? CLI_PRESET_OPTIONS.find((o) => o.id === f.cliPreset)?.cmd ?? ''
                        : f.baseUrl,
                  defaultModel:
                    nextType === 'google_gemini'
                      ? 'gemini-2.5-flash'
                      : nextType === 'ollama'
                        ? 'qwen2.5:7b'
                        : nextType === 'local_cli'
                          ? ''
                          : f.defaultModel || 'gpt-4o-mini',
                }));
              }}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs disabled:bg-slate-100 focus:border-indigo-500 focus:outline-none"
            >
              <option value="openai_compatible">OpenAI 兼容接口（OpenAI / DeepSeek / OpenRouter / vLLM 等）</option>
              <option value="google_gemini">Google Gemini</option>
              <option value="ollama">本地 Ollama</option>
              <option value="local_cli">本机 CLI Agent（Claude Code / Codex / Gemini / OpenClaw 等）</option>
              {editingProv?.isBuiltin && <option value="mock">内置 Mock Provider</option>}
            </select>
          </label>

          {provForm.type === 'local_cli' ? (
            <>
              <label className="block">
                <span className="text-xs font-medium text-slate-700">CLI 预设适配器</span>
                <select
                  value={provForm.cliPreset}
                  onChange={(e) => {
                    const preset = e.target.value as CliPresetId;
                    const opt = CLI_PRESET_OPTIONS.find((o) => o.id === preset);
                    setProvForm((f) => ({
                      ...f,
                      cliPreset: preset,
                      baseUrl: opt?.cmd || f.baseUrl,
                      name: f.name || (opt && preset !== 'custom' ? opt.label.split(' (')[0]! : f.name),
                    }));
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
                >
                  {CLI_PRESET_OPTIONS.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block">
                <span className="text-xs font-medium text-slate-700">
                  CLI 命令或绝对路径 *
                  <span className="ml-1 font-normal text-slate-400">（建议先点外侧「扫描本机 CLI Agent」一键带入）</span>
                </span>
                <input
                  type="text"
                  required
                  value={provForm.baseUrl}
                  onChange={(e) => setProvForm((f) => ({ ...f, baseUrl: e.target.value }))}
                  placeholder="如 codex / claude / C:\Users\...\openclaw.cmd"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-xs focus:border-indigo-500 focus:outline-none"
                />
              </label>

              <label className="block">
                <span className="text-xs font-medium text-slate-700">
                  附加命令行参数（可选，每行一个参数）
                </span>
                <textarea
                  rows={3}
                  value={provForm.cliArgsText}
                  onChange={(e) => setProvForm((f) => ({ ...f, cliArgsText: e.target.value }))}
                  placeholder={
                    provForm.cliPreset === 'custom'
                      ? '例如：\nmy_agent.py\n--cwd\n{{cwd}}\n（未写 {{prompt}} 时自动通过 stdin 传入）'
                      : '留空使用内置安全默认参数，如需附加 flag 请每行填一个'
                  }
                  className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-xs focus:border-indigo-500 focus:outline-none"
                />
              </label>
            </>
          ) : (
            provForm.type !== 'mock' && (
              <>
                <label className="block">
                  <span className="text-xs font-medium text-slate-700">
                    Base URL
                    <span className="ml-1 font-normal text-slate-400">
                      {provForm.type === 'ollama' ? '（默认 http://127.0.0.1:11434）' : '（留空使用官方默认地址）'}
                    </span>
                  </span>
                  <input
                    type="text"
                    value={provForm.baseUrl}
                    onChange={(e) => setProvForm((f) => ({ ...f, baseUrl: e.target.value }))}
                    placeholder={provForm.type === 'ollama' ? 'http://127.0.0.1:11434' : 'https://api.openai.com/v1'}
                    className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-xs focus:border-indigo-500 focus:outline-none"
                  />
                </label>

                <label className="block">
                  <span className="text-xs font-medium text-slate-700">
                    API Key
                    {editingProv?.hasApiKey && <code className="ml-1.5 text-[10px] text-emerald-700">{editingProv.apiKeyMasked}</code>}
                  </span>
                  <input
                    type="password"
                    value={provForm.apiKey}
                    disabled={provForm.clearApiKey}
                    onChange={(e) => setProvForm((f) => ({ ...f, apiKey: e.target.value }))}
                    placeholder={editingProv?.hasApiKey ? '留空表示保持原有 Key 不变' : provForm.type === 'ollama' ? '本地 Ollama 通常无需填写' : 'sk-...'}
                    className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs disabled:bg-slate-100 focus:border-indigo-500 focus:outline-none"
                  />
                  {editingProv?.hasApiKey && (
                    <label className="mt-1 inline-flex items-center gap-1 text-[11px] text-slate-500">
                      <input
                        type="checkbox"
                        checked={provForm.clearApiKey}
                        onChange={(e) => setProvForm((f) => ({ ...f, clearApiKey: e.target.checked }))}
                      />
                      清除已保存的 API Key
                    </label>
                  )}
                </label>
              </>
            )
          )}

          <div className="space-y-1">
            <span className="block text-xs font-medium text-slate-700">
              {provForm.type === 'local_cli' ? '默认模型名称（可选，留空用 CLI 本机默认）' : '默认模型名称'}
            </span>
            <ModelPickerField
              value={provForm.defaultModel}
              onChange={(modelId) => setProvForm((f) => ({ ...f, defaultModel: modelId }))}
              placeholder={
                provForm.type === 'local_cli'
                  ? '留空使用该 CLI 本机默认模型，或点右侧查看推荐项'
                  : '如 gpt-4o-mini / gemini-2.5-flash / qwen2.5:7b'
              }
              resetKey={`${editingProv?.id ?? 'new'}|${provForm.type}|${provForm.cliPreset}|${provForm.baseUrl}`}
              getFetchInput={() => ({
                ...(editingProv ? { id: editingProv.id } : {}),
                type: provForm.type,
                baseUrl: provForm.baseUrl,
                ...(provForm.type === 'local_cli' ? { cliPreset: provForm.cliPreset } : {}),
                ...(provForm.apiKey ? { apiKey: provForm.apiKey } : provForm.clearApiKey ? { apiKey: '' } : {}),
              })}
            />
          </div>

          {modalTestResult && (
            <div
              className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
                modalTestResult.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-rose-200 bg-rose-50 text-rose-800'
              }`}
            >
              {modalTestResult.ok ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <XCircle className="h-4 w-4 shrink-0" />}
              <span>
                {modalTestResult.message}（{modalTestResult.latencyMs}ms）
                {modalTestResult.sample ? ` · ${modalTestResult.sample}` : ''}
              </span>
            </div>
          )}
        </form>
      </Modal>
    </div>
  );
}
