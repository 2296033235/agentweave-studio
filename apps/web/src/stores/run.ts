import {
  RUN_EVENT_TYPES,
  type AgentSnapshot,
  type CliSessionInfo,
  type NodeExecution,
  type NodeStatus,
  type RunDetail,
  type RunEvent,
  type RunStatus,
  type ToolCallTrace,
} from '@agentweave/shared';
import { create } from 'zustand';
import { api } from '../api';

export interface NodeRunView {
  nodeId: string;
  status: NodeStatus;
  resolvedPrompt: string;
  outputText: string;
  outputJson: unknown;
  toolCalls: ToolCallTrace[];
  cliSession?: CliSessionInfo | null;
  stderrLog: string;
  agentSnapshot: AgentSnapshot | null;
  promptTokens: number;
  completionTokens: number;
  durationMs: number | null;
  errorMessage: string | null;
  matchedHandle?: string;
}

function emptyNodeView(nodeId: string): NodeRunView {
  return {
    nodeId,
    status: 'pending',
    resolvedPrompt: '',
    outputText: '',
    outputJson: null,
    toolCalls: [],
    stderrLog: '',
    agentSnapshot: null,
    promptTokens: 0,
    completionTokens: 0,
    durationMs: null,
    errorMessage: null,
  };
}

function nodeExecutionToView(n: NodeExecution): NodeRunView {
  const matched =
    n.nodeType === 'condition_gate' && typeof n.outputJson === 'object' && n.outputJson !== null && 'matched' in n.outputJson
      ? String((n.outputJson as { matched?: unknown }).matched ?? '')
      : undefined;
  return {
    nodeId: n.nodeId,
    status: n.status,
    resolvedPrompt: n.resolvedPrompt,
    outputText: n.outputText,
    outputJson: n.outputJson,
    toolCalls: n.toolCalls,
    cliSession: n.cliSession ?? null,
    stderrLog: n.stderrLog ?? '',
    agentSnapshot: n.agentSnapshot,
    promptTokens: n.promptTokens,
    completionTokens: n.completionTokens,
    durationMs: n.durationMs,
    errorMessage: n.errorMessage,
    matchedHandle: matched,
  };
}

interface RunState {
  runId: string | null;
  workflowId: string | null;
  status: RunStatus | null;
  nodes: Record<string, NodeRunView>;
  finalOutput: string;
  error: string | null;
  durationMs: number | null;
  promptTokens: number;
  completionTokens: number;
  showOutputModal: boolean;

  applyEvent: (ev: RunEvent) => void;
  loadSnapshot: (detail: RunDetail) => void;
  attach: (runId: string, workflowId?: string | null, opts?: { hydrateSnapshot?: boolean }) => void;
  detach: () => void;
  clear: () => void;
  setShowOutputModal: (open: boolean) => void;
  cancelActiveRun: () => Promise<void>;
}

let activeSource: EventSource | null = null;

function closeSource() {
  if (activeSource) {
    activeSource.close();
    activeSource = null;
  }
}

export const useRunStore = create<RunState>((set, get) => ({
  runId: null,
  workflowId: null,
  status: null,
  nodes: {},
  finalOutput: '',
  error: null,
  durationMs: null,
  promptTokens: 0,
  completionTokens: 0,
  showOutputModal: false,

  applyEvent(ev) {
    set((state) => {
      switch (ev.type) {
        case 'run:start': {
          // 收到 run:start 时初始化节点状态；若为单节点调试预加载的历史复用节点则保留
          const nodes: Record<string, NodeRunView> = {};
          for (const id of ev.nodeIds) {
            const existing = state.runId === ev.runId ? state.nodes[id] : undefined;
            nodes[id] = existing && (existing.status === 'completed' || existing.status === 'skipped') ? existing : emptyNodeView(id);
          }
          return {
            ...state,
            runId: ev.runId,
            status: 'running',
            nodes,
            finalOutput: '',
            error: null,
            durationMs: null,
            promptTokens: 0,
            completionTokens: 0,
            showOutputModal: false,
          };
        }
        case 'node:start': {
          const prev = state.nodes[ev.nodeId] ?? emptyNodeView(ev.nodeId);
          return {
            ...state,
            nodes: {
              ...state.nodes,
              [ev.nodeId]: {
                ...prev,
                status: 'running',
                resolvedPrompt: ev.resolvedPrompt,
                agentSnapshot: ev.agentSnapshot,
                outputText: '',
                stderrLog: '',
                toolCalls: [],
                errorMessage: null,
              },
            },
          };
        }
        case 'node:token': {
          const prev = state.nodes[ev.nodeId] ?? emptyNodeView(ev.nodeId);
          return {
            ...state,
            nodes: {
              ...state.nodes,
              [ev.nodeId]: {
                ...prev,
                outputText: prev.outputText + ev.delta,
              },
            },
          };
        }
        case 'node:log': {
          const prev = state.nodes[ev.nodeId] ?? emptyNodeView(ev.nodeId);
          return {
            ...state,
            nodes: {
              ...state.nodes,
              [ev.nodeId]: {
                ...prev,
                stderrLog: prev.stderrLog + ev.text,
              },
            },
          };
        }
        case 'node:tool_call': {
          const prev = state.nodes[ev.nodeId] ?? emptyNodeView(ev.nodeId);
          const exists = prev.toolCalls.some((c) => c.id === ev.call.id);
          const nextCalls = exists
            ? prev.toolCalls.map((c) => (c.id === ev.call.id ? ev.call : c))
            : [...prev.toolCalls, ev.call];
          return {
            ...state,
            nodes: { ...state.nodes, [ev.nodeId]: { ...prev, toolCalls: nextCalls } },
          };
        }
        case 'node:tool_result': {
          const prev = state.nodes[ev.nodeId] ?? emptyNodeView(ev.nodeId);
          const exists = prev.toolCalls.some((c) => c.id === ev.call.id);
          const nextCalls = exists
            ? prev.toolCalls.map((c) => (c.id === ev.call.id ? ev.call : c))
            : [...prev.toolCalls, ev.call];
          return {
            ...state,
            nodes: { ...state.nodes, [ev.nodeId]: { ...prev, toolCalls: nextCalls } },
          };
        }
        case 'node:complete': {
          const prev = state.nodes[ev.nodeId] ?? emptyNodeView(ev.nodeId);
          return {
            ...state,
            nodes: {
              ...state.nodes,
              [ev.nodeId]: {
                ...prev,
                status: 'completed',
                outputText: ev.outputText,
                outputJson: ev.outputJson,
                promptTokens: ev.promptTokens,
                completionTokens: ev.completionTokens,
                durationMs: ev.durationMs,
                matchedHandle: ev.matchedHandle,
                ...(ev.cliSession !== undefined ? { cliSession: ev.cliSession } : {}),
              },
            },
          };
        }
        case 'node:skip': {
          const prev = state.nodes[ev.nodeId] ?? emptyNodeView(ev.nodeId);
          return {
            ...state,
            nodes: {
              ...state.nodes,
              [ev.nodeId]: { ...prev, status: 'skipped', errorMessage: ev.reason },
            },
          };
        }
        case 'node:error': {
          const prev = state.nodes[ev.nodeId] ?? emptyNodeView(ev.nodeId);
          return {
            ...state,
            nodes: {
              ...state.nodes,
              [ev.nodeId]: { ...prev, status: ev.status, errorMessage: ev.error },
            },
          };
        }
        case 'run:complete':
          return {
            ...state,
            status: 'completed',
            finalOutput: ev.finalOutput,
            durationMs: ev.durationMs,
            promptTokens: ev.promptTokens,
            completionTokens: ev.completionTokens,
            showOutputModal: Boolean(ev.finalOutput.trim()),
          };
        case 'run:error':
          return {
            ...state,
            status: 'failed',
            error: ev.error,
            durationMs: ev.durationMs,
          };
        case 'run:cancelled':
          return {
            ...state,
            status: 'cancelled',
            error: '运行已手动取消',
            durationMs: ev.durationMs,
          };
        default:
          return state;
      }
    });
  },

  loadSnapshot(detail) {
    const nodes: Record<string, NodeRunView> = {};
    for (const n of detail.nodes) {
      nodes[n.nodeId] = nodeExecutionToView(n);
    }
    set({
      runId: detail.id,
      workflowId: detail.workflowId,
      status: detail.status,
      nodes,
      finalOutput: detail.finalOutput,
      error: detail.errorMessage,
      durationMs: detail.durationMs,
      promptTokens: detail.totalPromptTokens,
      completionTokens: detail.totalCompletionTokens,
    });
  },

  attach(runId, workflowId = null, opts) {
    closeSource();
    set({
      runId,
      workflowId: workflowId ?? get().workflowId,
      status: 'running',
      nodes: {},
      finalOutput: '',
      error: null,
      durationMs: null,
      promptTokens: 0,
      completionTokens: 0,
      showOutputModal: false,
    });

    // 单节点调试时并发拉取快照，将复用的历史节点状态补全到画布（仅填充当前仍为 pending 或尚未加载的节点）
    if (opts?.hydrateSnapshot) {
      void api
        .getRun(runId)
        .then((detail) => {
          set((state) => {
            if (state.runId !== runId) return state;
            const merged = { ...state.nodes };
            for (const n of detail.nodes) {
              const cur = merged[n.nodeId];
              if (!cur || cur.status === 'pending') {
                if (n.status === 'completed' || n.status === 'skipped') {
                  merged[n.nodeId] = nodeExecutionToView(n);
                }
              }
            }
            return { ...state, nodes: merged };
          });
        })
        .catch(() => undefined);
    }

    const es = new EventSource(`/api/runs/${encodeURIComponent(runId)}/stream`);
    activeSource = es;

    for (const evType of RUN_EVENT_TYPES) {
      es.addEventListener(evType, (raw) => {
        try {
          const ev = JSON.parse((raw as MessageEvent).data) as RunEvent;
          get().applyEvent(ev);
          if (ev.type === 'run:complete' || ev.type === 'run:error' || ev.type === 'run:cancelled') {
            es.close();
            if (activeSource === es) activeSource = null;
          }
        } catch {
          /* ignore malformed event */
        }
      });
    }

    es.addEventListener('run:snapshot', (raw) => {
      try {
        const detail = JSON.parse((raw as MessageEvent).data) as RunDetail;
        get().loadSnapshot(detail);
      } catch {
        /* ignore */
      }
      es.close();
      if (activeSource === es) activeSource = null;
    });

    es.onerror = () => {
      es.close();
      if (activeSource === es) activeSource = null;
      // 断线兜底：通过 GET /api/runs/:id 拉取完整快照恢复状态
      void api
        .getRun(runId)
        .then((detail) => {
          if (get().runId === runId) {
            get().loadSnapshot(detail);
          }
        })
        .catch(() => undefined);
    };
  },

  detach() {
    closeSource();
  },

  clear() {
    closeSource();
    set({
      runId: null,
      workflowId: null,
      status: null,
      nodes: {},
      finalOutput: '',
      error: null,
      durationMs: null,
      promptTokens: 0,
      completionTokens: 0,
      showOutputModal: false,
    });
  },

  setShowOutputModal(showOutputModal) {
    set({ showOutputModal });
  },

  async cancelActiveRun() {
    const id = get().runId;
    if (!id) return;
    await api.cancelRun(id);
  },
}));
