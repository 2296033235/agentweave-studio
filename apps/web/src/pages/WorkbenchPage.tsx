import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from '@xyflow/react';
import type { Agent, AgentOverrides, StartField, StartNodeData } from '@agentweave/shared';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  FileOutput,
  FolderOpen,
  LayoutGrid,
  Play,
  Plus,
  Redo2,
  RotateCw,
  Save,
  Sliders,
  Square,
  Terminal,
  Trash2,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, ApiError } from '../api';
import { OutputModal } from '../components/OutputModal';
import { ResizeHandle, usePersistedPanelWidth } from '../components/ResizeHandle';
import { RunStatusBadge, formatDuration } from '../components/StatusBadge';
import { decorateEdgesWithRun } from '../components/canvas/edgeStyles';
import { CanvasRuntimeContext, FLOW_NODE_TYPES } from '../components/canvas/FlowNodes';
import { NodeConfigPanel } from '../components/canvas/NodeConfigPanel';
import { NodeContextMenu } from '../components/canvas/NodeContextMenu';
import { NodeTracePanel } from '../components/canvas/NodeTracePanel';
import { DRAG_MIME, PaletteSidebar, type DragPayload } from '../components/canvas/PaletteSidebar';
import { RunInputModal } from '../components/canvas/RunInputModal';
import { useAppDataStore } from '../stores/appData';
import { useEditorStore } from '../stores/editor';
import { useRunStore } from '../stores/run';

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function WorkbenchInner() {
  const { id: routeId } = useParams<{ id?: string }>();
  const navigate = useNavigate();
  const rf = useReactFlow();

  const { agents, providers, workflows, settings, loaded, reloadWorkflows, reloadAgents } = useAppDataStore();
  const editor = useEditorStore();
  const run = useRunStore();

  const [drawerTab, setDrawerTab] = useState<'config' | 'trace'>('config');
  const [issuesOpen, setIssuesOpen] = useState(false);
  const workspaceRowRef = useRef<HTMLDivElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const leftPanel = usePersistedPanelWidth('aw_workbench_left_width', 260, 200, 480);
  const rightPanel = usePersistedPanelWidth('aw_workbench_right_width', 384, 300, 720);
  const [runModalOpen, setRunModalOpen] = useState(false);
  const [runStarting, setRunStarting] = useState(false);
  const [runStartError, setRunStartError] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{ nodeId: string; x: number; y: number } | null>(null);
  const [importWarnings, setImportWarnings] = useState<string[]>([]);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const showToast = useCallback((kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
    setTimeout(() => setToast((cur) => (cur?.text === text ? null : cur)), 3200);
  }, []);

  // 加载工作流
  useEffect(() => {
    if (!loaded) return;
    const targetId = routeId ?? workflows[0]?.id;
    if (!targetId) return;
    if (!routeId) {
      navigate(`/workflows/${targetId}`, { replace: true });
      return;
    }
    if (editor.workflowId !== targetId && !editor.loading) {
      void editor
        .loadWorkflow(targetId)
        .then(() => {
          // 切换工作流时清理不属于当前工作流的运行态
          if (useRunStore.getState().workflowId !== targetId) {
            useRunStore.getState().clear();
          }
        })
        .catch((e: unknown) => {
          showToast('err', e instanceof Error ? e.message : '加载工作流失败');
        });
    }
  }, [loaded, routeId, workflows, editor.workflowId, editor.loading, navigate, showToast]);

  // Agent / Provider 变化时重新校验
  useEffect(() => {
    if (editor.workflowId) editor.revalidate();
  }, [agents, providers]);

  // 键盘快捷键：Ctrl+S 保存、Ctrl+Z 撤销、Ctrl+Y / Ctrl+Shift+Z 重做
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (key === 's') {
        e.preventDefault();
        void handleSave();
        return;
      }
      if (isEditableTarget(e.target)) return;
      if (key === 'z' && !e.shiftKey) {
        if (editor.undo()) {
          e.preventDefault();
          showToast('ok', '已撤销上一步画布操作');
        }
      } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
        if (editor.redo()) {
          e.preventDefault();
          showToast('ok', '已重做画布操作');
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const agentsById = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
  const providersById = useMemo(() => new Map(providers.map((p) => [p.id, p])), [providers]);

  const errorIssues = useMemo(() => editor.validation.issues.filter((i) => i.level === 'error'), [editor.validation.issues]);
  const warnIssues = useMemo(() => editor.validation.issues.filter((i) => i.level === 'warning'), [editor.validation.issues]);
  const errorNodeIds = useMemo(
    () => new Set(errorIssues.map((i) => i.nodeId).filter((x): x is string => Boolean(x))),
    [errorIssues],
  );

  // 仅当运行归属于当前工作流时才在画布叠加运行态
  const activeNodeRuns = useMemo(
    () => (run.workflowId === editor.workflowId ? run.nodes : {}),
    [run.workflowId, editor.workflowId, run.nodes],
  );
  const activeRunStatus = run.workflowId === editor.workflowId ? run.status : null;

  const decoratedEdges = useMemo(
    () => decorateEdgesWithRun(editor.edges, editor.nodes, activeNodeRuns),
    [editor.edges, editor.nodes, activeNodeRuns],
  );

  const selectedNode = useMemo(
    () => editor.nodes.find((n) => n.id === editor.selectedNodeId) ?? null,
    [editor.nodes, editor.selectedNodeId],
  );

  const startFields = useMemo<StartField[]>(() => {
    const startNode = editor.nodes.find((n) => n.type === 'start');
    if (!startNode) return [];
    const data = startNode.data as unknown as StartNodeData;
    return Array.isArray(data.fields) ? data.fields : [];
  }, [editor.nodes]);

  const currentGraph = useMemo(
    () => editor.getCurrentGraph(),
    [editor.nodes, editor.edges, editor.viewport],
  );

  const handleSave = async () => {
    try {
      const wf = await editor.save();
      showToast('ok', `已保存「${wf.name}」`);
      return wf;
    } catch (e) {
      showToast('err', e instanceof Error ? e.message : '保存失败');
      return null;
    }
  };

  const handleCreateWorkflow = async () => {
    try {
      const wf = await editor.createNewWorkflow(`新工作流 ${workflows.length + 1}`);
      run.clear();
      navigate(`/workflows/${wf.id}`);
      showToast('ok', `已新建工作流「${wf.name}」`);
    } catch (e) {
      showToast('err', e instanceof Error ? e.message : '新建失败');
    }
  };

  const handleDuplicateWorkflow = async () => {
    if (!editor.workflowId) return;
    try {
      if (editor.dirty) await editor.save();
      const dup = await api.duplicateWorkflow(editor.workflowId);
      await reloadWorkflows();
      navigate(`/workflows/${dup.id}`);
      showToast('ok', `已复制为「${dup.name}」`);
    } catch (e) {
      showToast('err', e instanceof Error ? e.message : '复制失败');
    }
  };

  const handleDeleteWorkflow = async () => {
    if (!editor.workflowId) return;
    if (!window.confirm(`确定删除工作流「${editor.name}」吗？此操作不可撤销。`)) return;
    try {
      await api.deleteWorkflow(editor.workflowId);
      await reloadWorkflows();
      const rest = useAppDataStore.getState().workflows;
      if (rest[0]) navigate(`/workflows/${rest[0].id}`, { replace: true });
      else {
        const fresh = await editor.createNewWorkflow('新建工作流');
        navigate(`/workflows/${fresh.id}`, { replace: true });
      }
      showToast('ok', '工作流已删除');
    } catch (e) {
      showToast('err', e instanceof Error ? e.message : '删除失败');
    }
  };

  const handleClickRun = async () => {
    if (!editor.validation.valid) {
      setIssuesOpen(true);
      showToast('err', `画布存在 ${errorIssues.length} 个校验错误，请先修复`);
      return;
    }
    if (editor.dirty) {
      const saved = await handleSave();
      if (!saved) return;
    }
    setRunStartError(null);
    setRunModalOpen(true);
  };

  const handleSubmitRun = async (input: Record<string, string>) => {
    if (!editor.workflowId) return;
    setRunStarting(true);
    setRunStartError(null);
    try {
      const { runId } = await api.startRun(editor.workflowId, input);
      setRunModalOpen(false);
      setDrawerTab('trace');
      run.attach(runId, editor.workflowId);
    } catch (e) {
      setRunStartError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : '启动运行失败');
    } finally {
      setRunStarting(false);
    }
  };

  const handleCancelRun = async () => {
    try {
      await run.cancelActiveRun();
      showToast('ok', '已发送中止信号');
    } catch (e) {
      showToast('err', e instanceof Error ? e.message : '中止失败');
    }
  };

  const handleAutoLayout = () => {
    editor.autoLayout();
    requestAnimationFrame(() => {
      void rf.fitView({ padding: 0.2, duration: 260 });
    });
    showToast('ok', '已完成自动拓扑排版（可按 Ctrl+Z 撤销）');
  };

  const handleOpenWorkspaceDir = async () => {
    try {
      const configured = settings?.workspaceRoot.trim();
      if (configured && window.agentweaveDesktop?.openPath) {
        const res = await window.agentweaveDesktop.openPath(configured);
        if (res.ok) {
          showToast('ok', `已打开工作目录：${configured}`);
          return;
        }
      }
      const res = await api.openWorkspace();
      showToast('ok', res.usingDefault ? `已打开 AW 默认工作目录：${res.path}` : `已打开工作目录：${res.path}`);
    } catch (e) {
      showToast('err', e instanceof Error ? e.message : '打开工作目录失败');
    }
  };

  const handleExportWorkflow = async () => {
    if (!editor.workflowId) return;
    try {
      if (editor.dirty) {
        const saved = await handleSave();
        if (!saved) return;
      }
      const bundle = await api.exportWorkflow(editor.workflowId);
      const safeName = (bundle.workflow.name || 'workflow').replace(/[\\/:*?"<>|]+/g, '_');
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${safeName}.agentweave.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast('ok', `已导出脱敏工作流包（含 ${bundle.agents.length} 个角色，不含任何 API Key）`);
    } catch (e) {
      showToast('err', e instanceof Error ? e.message : '导出工作流失败');
    }
  };

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        showToast('err', '导入失败：所选文件不是合法的 JSON');
        return;
      }
      const res = await api.importWorkflow(parsed);
      await Promise.all([reloadWorkflows(), reloadAgents()]);
      setImportWarnings(res.warnings);
      run.clear();
      navigate(`/workflows/${res.workflow.id}`);
      showToast('ok', `已导入「${res.workflow.name}」（新建 ${res.createdAgents} 个角色，复用 ${res.reusedAgents} 个）`);
    } catch (err) {
      showToast('err', err instanceof ApiError ? err.message : err instanceof Error ? err.message : '导入工作流失败');
    }
  };

  const handleDebugNode = async (nodeId: string) => {
    if (!editor.workflowId) return;
    if (activeRunStatus === 'running') {
      showToast('err', '当前有运行正在执行，请等待完成或中止后再单节点调试');
      return;
    }
    try {
      let wfId = editor.workflowId;
      if (editor.dirty) {
        const saved = await handleSave();
        if (!saved) return;
        wfId = saved.id;
      }
      const baseRunId = run.workflowId === wfId && run.runId ? run.runId : undefined;
      const res = await api.debugNode(wfId, nodeId, baseRunId ? { baseRunId } : {});
      editor.setSelectedNodeId(nodeId);
      setDrawerTab('trace');
      run.attach(res.runId, wfId, { hydrateSnapshot: true });
      showToast(
        'ok',
        res.reusedFromRunId ? '已启动单节点调试（已复用历史运行上游输出）' : '已启动单节点调试（使用默认开始输入）',
      );
    } catch (err) {
      showToast('err', err instanceof ApiError ? err.message : err instanceof Error ? err.message : '启动单节点调试失败');
    }
  };

  const handleDrop = useCallback(
    (e: DragEvent) => {
      e.preventDefault();
      const raw = e.dataTransfer.getData(DRAG_MIME);
      if (!raw) return;
      let payload: DragPayload;
      try {
        payload = JSON.parse(raw) as DragPayload;
      } catch {
        return;
      }
      const pos = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      if (payload.kind === 'primitive') {
        const added = editor.addPrimitiveNode(payload.nodeType, pos);
        if (!added) showToast('err', '工作流只能包含 1 个开始节点');
      } else {
        const agent = agentsById.get(payload.agentId);
        if (agent) editor.addAgentNode(agent, pos);
      }
      setDrawerTab('config');
    },
    [rf, editor, agentsById, showToast],
  );

  const quickPosition = () => {
    const offset = (editor.nodes.length % 6) * 32;
    return rf.screenToFlowPosition({ x: window.innerWidth * 0.45 + offset, y: window.innerHeight * 0.35 + offset });
  };

  const handleQuickAddPrimitive = (type: 'start' | 'condition_gate' | 'end') => {
    const added = editor.addPrimitiveNode(type, quickPosition());
    if (!added) showToast('err', '工作流只能包含 1 个开始节点');
    else setDrawerTab('config');
  };

  const handleQuickAddAgent = (agent: Agent) => {
    editor.addAgentNode(agent, quickPosition());
    setDrawerTab('config');
  };

  const focusNode = (nodeId: string) => {
    editor.setSelectedNodeId(nodeId);
    const target = editor.nodes.find((n) => n.id === nodeId);
    if (target) {
      void rf.setCenter(target.position.x + 120, target.position.y + 40, { zoom: 1, duration: 300 });
    }
  };

  const runtimeCtx = useMemo(
    () => ({
      nodeRuns: activeNodeRuns,
      errorNodeIds,
      agentsById,
      providersById,
    }),
    [activeNodeRuns, errorNodeIds, agentsById, providersById],
  );

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* 顶栏 */}
      <header className="flex h-13 shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <select
            aria-label="切换工作流"
            value={editor.workflowId ?? ''}
            onChange={(e) => {
              const nextId = e.target.value;
              if (nextId) navigate(`/workflows/${nextId}`);
            }}
            className="max-w-[175px] rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs font-medium text-slate-800 focus:border-indigo-500 focus:outline-none"
          >
            {workflows.map((w) => (
              <option key={w.id} value={w.id}>
                {w.isPreset ? '★ ' : ''}
                {w.name}
              </option>
            ))}
          </select>

          <input
            type="text"
            aria-label="工作流名称"
            value={editor.name}
            onChange={(e) => editor.setName(e.target.value)}
            placeholder="工作流名称"
            className="w-36 rounded-lg border border-transparent px-2 py-1 text-sm font-semibold text-slate-900 hover:border-slate-200 focus:border-indigo-500 focus:bg-white focus:outline-none xl:w-44"
          />

          {editor.dirty && (
            <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800">未保存</span>
          )}

          <button
            type="button"
            onClick={handleCreateWorkflow}
            title="新建空白工作流"
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 px-2 py-1.5 text-xs text-slate-600 hover:bg-slate-50"
          >
            <Plus className="h-3.5 w-3.5" />
            <span className="hidden xl:inline">新建</span>
          </button>
          <button
            type="button"
            onClick={handleDuplicateWorkflow}
            title="复制当前工作流"
            className="shrink-0 rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 hover:text-slate-800"
          >
            <Copy className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void handleExportWorkflow()}
            title="导出工作流 JSON（已自动脱敏，不含 API Key）"
            className="shrink-0 rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 hover:text-indigo-700"
          >
            <Download className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => importInputRef.current?.click()}
            title="导入工作流 JSON 文件（.agentweave.json）"
            className="shrink-0 rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 hover:text-indigo-700"
          >
            <Upload className="h-3.5 w-3.5" />
          </button>
          <input
            ref={importInputRef}
            type="file"
            accept=".json,.agentweave.json,application/json"
            onChange={(e) => void handleImportFile(e)}
            className="hidden"
          />
          <button
            type="button"
            onClick={handleDeleteWorkflow}
            title="删除当前工作流"
            className="shrink-0 rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {/* 画布效率工具：撤销 / 重做 / 自动排版 / 打开工作目录 */}
          <div className="flex items-center rounded-lg border border-slate-200 bg-slate-50/70 p-0.5">
            <button
              type="button"
              onClick={() => {
                if (editor.undo()) showToast('ok', '已撤销上一步画布操作');
              }}
              disabled={editor.past.length === 0}
              title="撤销 (Ctrl+Z)"
              aria-label="撤销"
              className="rounded-md p-1 text-slate-600 hover:bg-white hover:text-slate-900 disabled:opacity-35"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                if (editor.redo()) showToast('ok', '已重做画布操作');
              }}
              disabled={editor.future.length === 0}
              title="重做 (Ctrl+Y)"
              aria-label="重做"
              className="rounded-md p-1 text-slate-600 hover:bg-white hover:text-slate-900 disabled:opacity-35"
            >
              <Redo2 className="h-3.5 w-3.5" />
            </button>
            <div className="mx-0.5 h-3.5 w-px bg-slate-200" />
            <button
              type="button"
              onClick={handleAutoLayout}
              title="一键自动拓扑排版"
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium text-slate-600 hover:bg-white hover:text-indigo-700"
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              <span className="hidden 2xl:inline">自动排版</span>
            </button>
            <button
              type="button"
              onClick={() => void handleOpenWorkspaceDir()}
              title={`打开工作目录：${settings?.workspaceRoot || 'AW 默认工作目录'}`}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium text-slate-600 hover:bg-white hover:text-teal-700"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              <span className="hidden 2xl:inline">工作目录</span>
            </button>
          </div>

          {/* 校验状态徽章 */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setIssuesOpen((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                errorIssues.length > 0
                  ? 'border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100'
                  : warnIssues.length > 0
                    ? 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100'
                    : 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
              }`}
            >
              {errorIssues.length > 0 ? (
                <>
                  <AlertCircle className="h-3.5 w-3.5" />
                  {errorIssues.length} 错误
                </>
              ) : warnIssues.length > 0 ? (
                <>
                  <AlertTriangle className="h-3.5 w-3.5" />
                  {warnIssues.length} 提示
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  DAG 校验通过
                </>
              )}
            </button>

            {issuesOpen && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setIssuesOpen(false)} />
                <div className="absolute right-0 z-40 mt-1.5 max-h-80 w-96 overflow-y-auto rounded-xl border border-slate-200 bg-white p-2 shadow-xl">
                  <div className="mb-1.5 flex items-center justify-between px-2 py-1">
                    <span className="text-xs font-semibold text-slate-800">静态拓扑与变量校验结果</span>
                    <span className="text-[11px] text-slate-400">点击条目定位节点</span>
                  </div>
                  {editor.validation.issues.length === 0 ? (
                    <div className="px-3 py-4 text-center text-xs text-emerald-700">无环路、变量与配置均校验通过，可安全运行。</div>
                  ) : (
                    <div className="space-y-1">
                      {editor.validation.issues.map((iss, i) => (
                        <button
                          key={i}
                          type="button"
                          onClick={() => {
                            if (iss.nodeId) focusNode(iss.nodeId);
                            setIssuesOpen(false);
                          }}
                          className={`flex w-full items-start gap-2 rounded-lg p-2 text-left text-xs transition ${
                            iss.level === 'error' ? 'bg-rose-50/70 text-rose-800 hover:bg-rose-100/70' : 'bg-amber-50/70 text-amber-900 hover:bg-amber-100/70'
                          }`}
                        >
                          {iss.level === 'error' ? (
                            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600" />
                          ) : (
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                          )}
                          <span>{iss.message}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>

          {/* 运行状态摘要 */}
          {activeRunStatus && (
            <div className="flex items-center gap-1.5">
              <RunStatusBadge status={activeRunStatus} />
              {run.durationMs !== null && <span className="font-mono text-[11px] text-slate-500">{formatDuration(run.durationMs)}</span>}
              {activeRunStatus === 'completed' && run.finalOutput && (
                <button
                  type="button"
                  onClick={() => run.setShowOutputModal(true)}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-100"
                >
                  <FileOutput className="h-3.5 w-3.5" />
                  最终产物
                </button>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={editor.saving}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            {editor.saving ? '保存中...' : '保存'}
          </button>

          {activeRunStatus === 'running' ? (
            <button
              type="button"
              onClick={() => void handleCancelRun()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              中止运行
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleClickRun()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700"
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              运行
            </button>
          )}
        </div>
      </header>

      {/* 导入提示横幅 */}
      {importWarnings.length > 0 && (
        <div className="flex items-start justify-between gap-3 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <div className="space-y-0.5">
              <div className="font-semibold">导入工作流已完成，以下提供方映射提示供留意：</div>
              {importWarnings.map((w, i) => (
                <div key={i}>• {w}</div>
              ))}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setImportWarnings([])}
            aria-label="关闭导入提示"
            className="rounded p-0.5 text-amber-700 hover:bg-amber-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* 运行失败错误横幅 */}
      {activeRunStatus === 'failed' && run.error && (
        <div className="flex items-center justify-between border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-800">
          <span className="flex items-center gap-1.5">
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
            运行失败：{run.error}
          </span>
          <button type="button" onClick={() => run.clear()} className="text-rose-600 hover:underline">
            清除状态
          </button>
        </div>
      )}

      {/* 主三栏区域（支持左右边框拖拽调宽） */}
      <div ref={workspaceRowRef} className="relative flex flex-1 overflow-hidden">
        <PaletteSidebar
          agents={agents}
          width={leftPanel.width}
          hasStartNode={editor.nodes.some((n) => n.type === 'start')}
          onQuickAddPrimitive={handleQuickAddPrimitive}
          onQuickAddAgent={handleQuickAddAgent}
        />

        <ResizeHandle
          side="left"
          width={leftPanel.width}
          min={200}
          max={480}
          getMaxWidth={() => {
            const total = workspaceRowRef.current?.clientWidth ?? window.innerWidth;
            return Math.max(200, total - rightPanel.width - 320);
          }}
          onChange={leftPanel.setWidth}
          onCommit={leftPanel.persist}
          onReset={leftPanel.reset}
          ariaLabel="调整左侧角色资产栏宽度"
        />

        {/* 中央 React Flow 画布 */}
        <div
          className="relative min-w-0 flex-1 bg-slate-50"
          onDragOver={(e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
          }}
          onDrop={handleDrop}
        >
          <CanvasRuntimeContext.Provider value={runtimeCtx}>
            <ReactFlow
              nodes={editor.nodes}
              edges={decoratedEdges}
              nodeTypes={FLOW_NODE_TYPES}
              onNodesChange={editor.onNodesChange}
              onEdgesChange={editor.onEdgesChange}
              onConnect={editor.onConnect}
              onNodeDragStart={() => editor.pushHistory()}
              onNodeClick={(_e, node) => {
                setContextMenu(null);
                editor.setSelectedNodeId(node.id);
                if (activeRunStatus) setDrawerTab('trace');
              }}
              onNodeContextMenu={(e, node) => {
                e.preventDefault();
                editor.setSelectedNodeId(node.id);
                setContextMenu({ nodeId: node.id, x: e.clientX, y: e.clientY });
              }}
              onPaneClick={() => {
                setContextMenu(null);
                editor.setSelectedNodeId(null);
              }}
              onMoveStart={() => setContextMenu(null)}
              onMoveEnd={(_e, vp) => editor.setViewport(vp)}
              fitView
              fitViewOptions={{ padding: 0.2 }}
              deleteKeyCode={['Backspace', 'Delete']}
            >
              <Background variant={BackgroundVariant.Dots} gap={18} size={1} color="#cbd5e1" />
              <Controls position="top-left" />
              <MiniMap
                position="bottom-right"
                style={{ width: 150, height: 96 }}
                pannable
                zoomable
                nodeColor={(n) => {
                  const r = activeNodeRuns[n.id];
                  if (r?.status === 'running') return '#3b82f6';
                  if (r?.status === 'completed') return '#10b981';
                  if (r?.status === 'skipped') return '#f59e0b';
                  if (r?.status === 'failed') return '#ef4444';
                  if (n.type === 'master_agent') return '#7c3aed';
                  if (n.type === 'worker_agent') return '#0ea5e9';
                  if (n.type === 'condition_gate') return '#f59e0b';
                  return '#94a3b8';
                }}
              />
            </ReactFlow>
          </CanvasRuntimeContext.Provider>

          {toast && (
            <div
              className={`pointer-events-none absolute bottom-4 left-1/2 z-40 -translate-x-1/2 rounded-lg px-3.5 py-2 text-xs font-medium shadow-lg ${
                toast.kind === 'ok' ? 'bg-slate-900 text-white' : 'bg-rose-600 text-white'
              }`}
            >
              {toast.text}
            </div>
          )}
        </div>

        <ResizeHandle
          side="right"
          width={rightPanel.width}
          min={300}
          max={720}
          getMaxWidth={() => {
            const total = workspaceRowRef.current?.clientWidth ?? window.innerWidth;
            return Math.max(300, total - leftPanel.width - 320);
          }}
          onChange={rightPanel.setWidth}
          onCommit={rightPanel.persist}
          onReset={rightPanel.reset}
          ariaLabel="调整右侧节点配置与 Trace 面板宽度"
        />

        {/* 右侧属性 / Trace 抽屉 */}
        <aside
          style={{ width: rightPanel.width }}
          className="flex h-full shrink-0 flex-col bg-white"
        >
          <div className="flex border-b border-slate-200 px-2 pt-2">
            <button
              type="button"
              onClick={() => setDrawerTab('config')}
              className={`flex flex-1 items-center justify-center gap-1.5 border-b-2 pb-2 text-xs font-semibold transition ${
                drawerTab === 'config' ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <Sliders className="h-3.5 w-3.5" />
              节点配置
            </button>
            <button
              type="button"
              onClick={() => setDrawerTab('trace')}
              className={`flex flex-1 items-center justify-center gap-1.5 border-b-2 pb-2 text-xs font-semibold transition ${
                drawerTab === 'trace' ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <Terminal className="h-3.5 w-3.5" />
              运行 Trace
              {activeRunStatus === 'running' && <span className="h-2 w-2 rounded-full bg-blue-500" />}
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-4">
            {selectedNode ? (
              drawerTab === 'config' ? (
                <NodeConfigPanel
                  node={selectedNode}
                  graph={currentGraph}
                  agents={agents}
                  providers={providers}
                  issues={editor.validation.issues}
                  onUpdateData={(updater) => editor.updateNodeData(selectedNode.id, updater)}
                  onDeleteNode={() => editor.deleteNode(selectedNode.id)}
                />
              ) : (
                <div className="space-y-3">
                  {selectedNode.type !== 'start' && (
                    <div className="flex items-center justify-between rounded-lg border border-indigo-100 bg-indigo-50/50 px-3 py-2">
                      <span className="text-[11px] text-indigo-900">快速调试此节点（复用上次上游输出）</span>
                      <button
                        type="button"
                        disabled={activeRunStatus === 'running'}
                        onClick={() => void handleDebugNode(selectedNode.id)}
                        className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-45"
                      >
                        <RotateCw className="h-3 w-3" />
                        单节点重跑
                      </button>
                    </div>
                  )}
                  <NodeTracePanel
                    nodeId={selectedNode.id}
                    nodeLabel={String(selectedNode.data.label ?? selectedNode.id)}
                    run={activeNodeRuns[selectedNode.id]}
                  />
                </div>
              )
            ) : (
              <div className="space-y-4">
                <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 p-4 text-center text-xs text-slate-500">
                  点击画布中的任意节点以{drawerTab === 'config' ? '编辑配置' : '查看运行 Trace'}
                </div>

                {drawerTab === 'trace' && Object.keys(activeNodeRuns).length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-slate-700">本次运行节点总览（点击查看详情）</div>
                    {editor.nodes.map((n) => {
                      const nr = activeNodeRuns[n.id];
                      return (
                        <button
                          key={n.id}
                          type="button"
                          onClick={() => editor.setSelectedNodeId(n.id)}
                          className="flex w-full items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-left text-xs hover:border-indigo-300 hover:bg-indigo-50/40"
                        >
                          <span className="truncate font-medium text-slate-800">
                            {String(n.data.label ?? n.id)} <span className="text-slate-400">({n.id})</span>
                          </span>
                          <span className="shrink-0 text-[11px] text-slate-500">
                            {nr ? `${nr.status}${nr.durationMs !== null ? ` · ${formatDuration(nr.durationMs)}` : ''}` : 'pending'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {drawerTab === 'config' && (
                  <label className="block">
                    <span className="text-xs font-medium text-slate-700">工作流描述</span>
                    <textarea
                      rows={4}
                      value={editor.description}
                      onChange={(e) => editor.setDescription(e.target.value)}
                      placeholder="补充说明当前多 Agent 工作流的用途与协作流程..."
                      className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                    />
                  </label>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>

      <RunInputModal
        open={runModalOpen}
        workflowName={editor.name}
        fields={startFields}
        submitting={runStarting}
        error={runStartError}
        onClose={() => setRunModalOpen(false)}
        onSubmit={(vals) => void handleSubmitRun(vals)}
      />

      <OutputModal
        open={run.showOutputModal && run.workflowId === editor.workflowId}
        title={editor.name}
        markdown={run.finalOutput}
        onClose={() => run.setShowOutputModal(false)}
      />

      {contextMenu &&
        (() => {
          const ctxNode = editor.nodes.find((n) => n.id === contextMenu.nodeId);
          if (!ctxNode) return null;
          const edgeCount = editor.edges.filter((e) => e.source === ctxNode.id || e.target === ctxNode.id).length;
          const isAgent = ctxNode.type === 'master_agent' || ctxNode.type === 'worker_agent';
          const agentId = isAgent && typeof ctxNode.data.agentId === 'string' ? ctxNode.data.agentId : null;
          const linkedAgent = agentId ? agentsById.get(agentId) : undefined;
          const overrides = (isAgent ? (ctxNode.data.overrides as AgentOverrides | undefined) : undefined) ?? {};
          const hasOverrides = Object.keys(overrides).length > 0;
          return (
            <NodeContextMenu
              x={contextMenu.x}
              y={contextMenu.y}
              node={ctxNode}
              edgeCount={edgeCount}
              isLinkedAgent={Boolean(linkedAgent)}
              hasOverrides={hasOverrides}
              isRunning={activeRunStatus === 'running'}
              onClose={() => setContextMenu(null)}
              onEdit={() => {
                editor.setSelectedNodeId(ctxNode.id);
                setDrawerTab('config');
              }}
              onInspectTrace={() => {
                editor.setSelectedNodeId(ctxNode.id);
                setDrawerTab('trace');
              }}
              onDebugNode={() => void handleDebugNode(ctxNode.id)}
              onDuplicate={() => {
                const newId = editor.duplicateNode(ctxNode.id);
                if (newId) showToast('ok', '已复制节点');
              }}
              onResetOverrides={() => {
                editor.resetNodeOverrides(ctxNode.id);
                showToast('ok', '已重置为继承角色库配置');
              }}
              onDetach={() => {
                if (linkedAgent) {
                  editor.detachNode(ctxNode.id, linkedAgent);
                  showToast('ok', '已解除与角色库的联动，转为独立配置');
                }
              }}
              onDisconnectEdges={() => {
                const removed = editor.disconnectNodeEdges(ctxNode.id);
                if (removed > 0) showToast('ok', `已断开 ${removed} 条连线`);
              }}
              onDelete={() => {
                editor.deleteNode(ctxNode.id);
                showToast('ok', '已删除节点（可按 Ctrl+Z 撤销）');
              }}
            />
          );
        })()}
    </div>
  );
}

export function WorkbenchPage() {
  return (
    <ReactFlowProvider>
      <WorkbenchInner />
    </ReactFlowProvider>
  );
}
