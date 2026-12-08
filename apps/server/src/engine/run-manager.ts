import path from 'node:path';
import {
  isAgentNode,
  mergeAgentConfig,
  type Agent,
  type AgentNode,
  type NodeStatus,
  type RunDetail,
  type RunEvent,
  type ToolCallTrace,
  type WorkflowGraph,
} from '@agentweave/shared';
import type { AppContext } from '../context';
import { listAgents } from '../services/agents';
import { getProviderSecretConfig, listProviders, type ProviderSecretConfig } from '../services/providers';
import { createRunRecord, finishRunRecord, getRunDetail, listRuns, updateNodeExecution } from '../services/runs';
import { getEffectiveSettings } from '../services/settings';
import { getWorkflow, validateGraphWithDb } from '../services/workflows';
import { HttpError } from '../util';
import { DagScheduler, type ResolvedAgentRuntime, type SchedulerResult } from './scheduler';
import type { LlmResolver, ToolRegistry } from './types';

const MAX_STDERR_LOG_CHARS = 64 * 1024;

interface LiveNodeBuffer {
  text: string;
  stderrLog: string;
  toolCalls: ToolCallTrace[];
}

interface ActiveRun {
  controller: AbortController;
  events: RunEvent[];
  listeners: Set<(ev: RunEvent) => void>;
  live: Map<string, LiveNodeBuffer>;
  done: boolean;
  promise: Promise<SchedulerResult>;
  promptTokens: number;
  completionTokens: number;
}

export interface RunManagerDeps {
  getAdapter: LlmResolver;
  tools: ToolRegistry;
  selfBaseUrl: string;
}

export class RunManager {
  private readonly ctx: AppContext;
  private readonly deps: RunManagerDeps;
  private readonly active = new Map<string, ActiveRun>();

  constructor(ctx: AppContext, deps: RunManagerDeps) {
    this.ctx = ctx;
    this.deps = deps;
  }

  getDeps(): RunManagerDeps {
    return this.deps;
  }

  private loadExecutionResources() {
    const agentsById = new Map<string, Agent>(listAgents(this.ctx, false).map((a) => [a.id, a]));
    const providersById = new Map<string, ProviderSecretConfig>();
    const secrets: string[] = [];
    for (const p of listProviders(this.ctx)) {
      const secretCfg = getProviderSecretConfig(this.ctx, p.id);
      if (secretCfg) {
        providersById.set(p.id, secretCfg);
        if (secretCfg.apiKey) secrets.push(secretCfg.apiKey);
      }
    }
    const settings = getEffectiveSettings(this.ctx);
    if (settings.searchApiKey) secrets.push(settings.searchApiKey);

    const resolveAgentNode = (node: AgentNode): ResolvedAgentRuntime | { error: string } => {
      const role = node.type === 'master_agent' ? 'master' : 'worker';
      const baseAgent = node.data.agentId ? agentsById.get(node.data.agentId) : null;
      const merged = mergeAgentConfig(baseAgent, node.data, role);
      if (!merged.ok) return { error: merged.error };
      const provider = providersById.get(merged.config.providerId);
      if (!provider) return { error: `模型提供方（${merged.config.providerId}）不存在` };
      const model = (merged.config.modelName || provider.defaultModel).trim();
      if (!model && provider.type !== 'local_cli') {
        return { error: `节点「${node.data.label || node.id}」未指定模型名称，且提供方未配置默认模型` };
      }
      return { config: merged.config, provider, model };
    };

    return { settings, secrets, resolveAgentNode };
  }

  private launchScheduler(params: {
    runId: string;
    workflowName: string;
    graph: WorkflowGraph;
    input: Record<string, string>;
    singleNodeMode?: {
      targetNodeId: string;
      prefilledNodes: Record<string, { status: NodeStatus; outputText: string; outputJson: unknown }>;
    };
    resources: ReturnType<RunManager['loadExecutionResources']>;
  }): void {
    const { runId, workflowName, graph, input, singleNodeMode, resources } = params;
    const { settings, secrets, resolveAgentNode } = resources;

    const controller = new AbortController();
    const record: ActiveRun = {
      controller,
      events: [],
      listeners: new Set(),
      live: new Map(),
      done: false,
      promise: Promise.resolve({
        status: 'completed',
        finalOutput: '',
        promptTokens: 0,
        completionTokens: 0,
        durationMs: 0,
        nodeStates: new Map(),
      }),
      promptTokens: 0,
      completionTokens: 0,
    };
    this.active.set(runId, record);

    const handleEvent = (rawEv: RunEvent) => {
      const ev: RunEvent = rawEv.type === 'run:start' ? { ...rawEv, workflowName } : rawEv;
      record.events.push(ev);
      this.persistEvent(runId, record, ev);
      for (const listener of record.listeners) {
        try {
          listener(ev);
        } catch {
          /* ignore subscriber errors */
        }
      }
    };

    const scheduler = new DagScheduler({
      runId,
      graph,
      input,
      limits: {
        maxConcurrency: settings.maxConcurrency,
        nodeTimeoutMs: settings.nodeTimeoutMs,
        maxToolSteps: settings.maxToolSteps,
        maxRetries: settings.maxRetries,
      },
      ...(singleNodeMode ? { singleNodeMode } : {}),
      resolveAgentNode,
      getAdapter: this.deps.getAdapter,
      tools: this.deps.tools,
      toolSettings: settings,
      defaultCliWorkspace: path.join(this.ctx.config.dataDir, 'cli-workspaces'),
      selfBaseUrl: this.deps.selfBaseUrl,
      emit: handleEvent,
      signal: controller.signal,
      secrets,
    });

    record.promise = scheduler.run().finally(() => {
      record.done = true;
      const cleanup = setTimeout(() => {
        this.active.delete(runId);
      }, 5 * 60 * 1000);
      cleanup.unref();
    });
  }

  startRun(workflowId: string, rawInput: Record<string, string>): { runId: string } {
    const wf = getWorkflow(this.ctx, workflowId);
    const validation = validateGraphWithDb(this.ctx, wf.graph);
    if (!validation.valid) {
      throw new HttpError(400, '工作流校验未通过，请先修复画布中的错误', 'graph_invalid', { issues: validation.issues });
    }

    // 校验并合并 start 节点字段
    const startNode = wf.graph.nodes.find((n) => n.type === 'start');
    const mergedInput: Record<string, string> = { ...rawInput };
    if (startNode && startNode.type === 'start') {
      for (const f of startNode.data.fields) {
        const val = rawInput[f.name] !== undefined && rawInput[f.name] !== '' ? rawInput[f.name]! : f.defaultValue;
        mergedInput[f.name] = val;
        if (f.required && !val.trim()) {
          throw new HttpError(400, `开始参数「${f.label || f.name}」为必填项`, 'missing_input', { field: f.name });
        }
      }
    }

    const resources = this.loadExecutionResources();
    const runId = createRunRecord(this.ctx, {
      workflowId: wf.id,
      workflowName: wf.name,
      graph: wf.graph,
      input: mergedInput,
    });

    this.launchScheduler({
      runId,
      workflowName: wf.name,
      graph: wf.graph,
      input: mergedInput,
      resources,
    });

    return { runId };
  }

  /** 单节点重跑调试：复用历史运行的上游输出，仅执行目标节点 */
  startSingleNodeRun(
    workflowId: string,
    nodeId: string,
    opts: { baseRunId?: string; input?: Record<string, string> } = {},
  ): { runId: string; reusedFromRunId: string | null } {
    const wf = getWorkflow(this.ctx, workflowId);
    const targetNode = wf.graph.nodes.find((n) => n.id === nodeId);
    if (!targetNode) {
      throw new HttpError(404, `节点「${nodeId}」不存在`);
    }
    if (targetNode.type === 'start') {
      throw new HttpError(400, '开始节点仅负责提供初始输入，无需单独重跑');
    }

    const resources = this.loadExecutionResources();
    if (isAgentNode(targetNode)) {
      const resolved = resources.resolveAgentNode(targetNode);
      if ('error' in resolved) {
        throw new HttpError(400, resolved.error, 'node_config_invalid');
      }
    }

    // 查找可复用的历史运行记录（优先指定 baseRunId，否则取最近一次）
    let baseDetail: RunDetail | null = null;
    if (opts.baseRunId) {
      baseDetail = getRunDetail(this.ctx, opts.baseRunId);
    } else {
      const recent = listRuns(this.ctx, { workflowId, limit: 1 })[0];
      if (recent) {
        baseDetail = getRunDetail(this.ctx, recent.id);
      }
    }

    // 合并输入：start 默认值 < 历史运行输入 < 本次显式输入
    const mergedInput: Record<string, string> = {};
    const startNode = wf.graph.nodes.find((n) => n.type === 'start');
    if (startNode && startNode.type === 'start') {
      for (const f of startNode.data.fields) {
        mergedInput[f.name] = f.defaultValue;
      }
    }
    if (baseDetail?.input) {
      Object.assign(mergedInput, baseDetail.input);
    }
    if (opts.input) {
      for (const [k, v] of Object.entries(opts.input)) {
        if (v !== undefined) mergedInput[k] = v;
      }
    }

    const targetLabel = ('label' in targetNode.data && targetNode.data.label) || targetNode.id;
    const workflowName = `${wf.name} · 单节点调试（${targetLabel}）`.slice(0, 120);

    const runId = createRunRecord(this.ctx, {
      workflowId: wf.id,
      workflowName,
      graph: wf.graph,
      input: mergedInput,
    });

    const baseNodeMap = new Map((baseDetail?.nodes ?? []).map((n) => [n.nodeId, n]));
    const prefilledNodes: Record<string, { status: NodeStatus; outputText: string; outputJson: unknown }> = {};

    for (const n of wf.graph.nodes) {
      if (n.id === nodeId) continue;
      const prev = baseNodeMap.get(n.id);
      if (n.type === 'start') {
        const startText = JSON.stringify(mergedInput, null, 2);
        prefilledNodes[n.id] = { status: 'completed', outputText: startText, outputJson: mergedInput };
        updateNodeExecution(this.ctx, runId, n.id, {
          status: 'completed',
          resolvedPrompt: startText,
          outputText: startText,
          outputJson: mergedInput,
        });
        continue;
      }
      if (prev && (prev.status === 'completed' || prev.status === 'skipped')) {
        prefilledNodes[n.id] = {
          status: prev.status,
          outputText: prev.outputText,
          outputJson: prev.outputJson,
        };
        updateNodeExecution(this.ctx, runId, n.id, {
          status: prev.status,
          agentSnapshot: prev.agentSnapshot,
          resolvedPrompt: prev.resolvedPrompt,
          outputText: prev.outputText,
          outputJson: prev.outputJson,
          toolCalls: prev.toolCalls,
          cliSession: prev.cliSession ?? null,
          stderrLog: prev.stderrLog ?? '',
          promptTokens: 0,
          completionTokens: 0,
          durationMs: prev.durationMs ?? 0,
          errorMessage: prev.errorMessage,
        });
      }
    }

    this.launchScheduler({
      runId,
      workflowName,
      graph: wf.graph,
      input: mergedInput,
      singleNodeMode: {
        targetNodeId: nodeId,
        prefilledNodes,
      },
      resources,
    });

    return { runId, reusedFromRunId: baseDetail?.id ?? null };
  }

  private getLiveBuffer(record: ActiveRun, nodeId: string): LiveNodeBuffer {
    let buf = record.live.get(nodeId);
    if (!buf) {
      buf = { text: '', stderrLog: '', toolCalls: [] };
      record.live.set(nodeId, buf);
    }
    return buf;
  }

  private persistEvent(runId: string, record: ActiveRun, ev: RunEvent): void {
    switch (ev.type) {
      case 'run:start':
        break;
      case 'node:start': {
        this.getLiveBuffer(record, ev.nodeId);
        updateNodeExecution(this.ctx, runId, ev.nodeId, {
          status: 'running',
          startedAt: ev.ts,
          resolvedPrompt: ev.resolvedPrompt,
          agentSnapshot: ev.agentSnapshot,
        });
        break;
      }
      case 'node:token': {
        const buf = this.getLiveBuffer(record, ev.nodeId);
        buf.text += ev.delta;
        break;
      }
      case 'node:log': {
        const buf = this.getLiveBuffer(record, ev.nodeId);
        if (buf.stderrLog.length < MAX_STDERR_LOG_CHARS) {
          buf.stderrLog = (buf.stderrLog + ev.text).slice(0, MAX_STDERR_LOG_CHARS);
          updateNodeExecution(this.ctx, runId, ev.nodeId, { stderrLog: buf.stderrLog });
        }
        break;
      }
      case 'node:tool_call': {
        const buf = this.getLiveBuffer(record, ev.nodeId);
        buf.toolCalls.push(ev.call);
        updateNodeExecution(this.ctx, runId, ev.nodeId, { toolCalls: buf.toolCalls });
        break;
      }
      case 'node:tool_result': {
        const buf = this.getLiveBuffer(record, ev.nodeId);
        const idx = buf.toolCalls.findIndex((c) => c.id === ev.call.id);
        if (idx >= 0) buf.toolCalls[idx] = ev.call;
        else buf.toolCalls.push(ev.call);
        updateNodeExecution(this.ctx, runId, ev.nodeId, { toolCalls: buf.toolCalls });
        break;
      }
      case 'node:complete': {
        record.promptTokens += ev.promptTokens;
        record.completionTokens += ev.completionTokens;
        const buf = record.live.get(ev.nodeId);
        updateNodeExecution(this.ctx, runId, ev.nodeId, {
          status: 'completed',
          outputText: ev.outputText,
          outputJson: ev.outputJson,
          ...(buf ? { toolCalls: buf.toolCalls } : {}),
          ...(buf && buf.stderrLog ? { stderrLog: buf.stderrLog } : {}),
          ...(ev.cliSession ? { cliSession: ev.cliSession } : {}),
          promptTokens: ev.promptTokens,
          completionTokens: ev.completionTokens,
          durationMs: ev.durationMs,
          finishedAt: ev.ts,
        });
        break;
      }
      case 'node:skip': {
        updateNodeExecution(this.ctx, runId, ev.nodeId, {
          status: 'skipped',
          errorMessage: ev.reason,
          finishedAt: ev.ts,
        });
        break;
      }
      case 'node:error': {
        const buf = record.live.get(ev.nodeId);
        updateNodeExecution(this.ctx, runId, ev.nodeId, {
          status: ev.status,
          errorMessage: ev.error,
          ...(buf && buf.text ? { outputText: buf.text } : {}),
          ...(buf && buf.stderrLog ? { stderrLog: buf.stderrLog } : {}),
          ...(buf && buf.toolCalls.length ? { toolCalls: buf.toolCalls } : {}),
          finishedAt: ev.ts,
        });
        break;
      }
      case 'run:complete': {
        finishRunRecord(this.ctx, runId, {
          status: 'completed',
          finalOutput: ev.finalOutput,
          promptTokens: ev.promptTokens,
          completionTokens: ev.completionTokens,
          durationMs: ev.durationMs,
        });
        break;
      }
      case 'run:error': {
        finishRunRecord(this.ctx, runId, {
          status: 'failed',
          promptTokens: record.promptTokens,
          completionTokens: record.completionTokens,
          durationMs: ev.durationMs,
          errorMessage: ev.error,
        });
        break;
      }
      case 'run:cancelled': {
        finishRunRecord(this.ctx, runId, {
          status: 'cancelled',
          promptTokens: record.promptTokens,
          completionTokens: record.completionTokens,
          durationMs: ev.durationMs,
          errorMessage: '运行已手动取消',
        });
        break;
      }
    }
  }

  cancel(runId: string): boolean {
    const rec = this.active.get(runId);
    if (!rec || rec.done) return false;
    if (!rec.controller.signal.aborted) {
      rec.controller.abort(new Error('运行已手动取消'));
    }
    return true;
  }

  isActive(runId: string): boolean {
    const rec = this.active.get(runId);
    return Boolean(rec && !rec.done);
  }

  subscribe(runId: string, fn: (ev: RunEvent) => void): { replay: RunEvent[]; unsubscribe: () => void } | null {
    const rec = this.active.get(runId);
    if (!rec) return null;
    const replay = [...rec.events];
    rec.listeners.add(fn);
    return {
      replay,
      unsubscribe: () => {
        rec.listeners.delete(fn);
      },
    };
  }

  getDetail(runId: string): RunDetail {
    const detail = getRunDetail(this.ctx, runId);
    const rec = this.active.get(runId);
    if (rec) {
      detail.nodes = detail.nodes.map((n) => {
        if (n.status !== 'running') return n;
        const buf = rec.live.get(n.nodeId);
        if (!buf) return n;
        return {
          ...n,
          outputText: buf.text || n.outputText,
          stderrLog: buf.stderrLog || n.stderrLog,
          toolCalls: buf.toolCalls.length ? [...buf.toolCalls] : n.toolCalls,
        };
      });
    }
    return detail;
  }

  waitForRun(runId: string): Promise<SchedulerResult | null> {
    const rec = this.active.get(runId);
    if (!rec) return Promise.resolve(null);
    return rec.promise;
  }
}
