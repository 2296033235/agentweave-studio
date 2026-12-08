import {
  buildAdjacency,
  evaluateConditionRules,
  extractJsonFromText,
  formatZodError,
  isAgentNode,
  parseOutputSchema,
  renderTemplate,
  validateWithJsonSchema,
  type AgentNode,
  type AgentSnapshot,
  type CliSessionInfo,
  type EffectiveAgentConfig,
  type NodeStatus,
  type RunEvent,
  type RunStatus,
  type TemplateContext,
  type ToolCallTrace,
  type WorkflowGraph,
  type WorkflowNode,
} from '@agentweave/shared';
import { redactSecrets } from '../crypto';
import type { ProviderSecretConfig } from '../services/providers';
import type { EffectiveSettings } from '../services/settings';
import { newId, nowIso } from '../util';
import { errorMessage, sleep, ToolError, type LlmResolver, type LlmToolHandle, type ToolRegistry } from './types';

export interface ResolvedAgentRuntime {
  config: EffectiveAgentConfig;
  provider: ProviderSecretConfig;
  model: string;
}

export interface NodeRuntime {
  nodeId: string;
  status: NodeStatus;
  outputText: string;
  outputJson: unknown;
  matchedHandle?: string;
  cliSession?: CliSessionInfo;
  promptTokens: number;
  completionTokens: number;
  durationMs: number;
  errorMessage?: string;
}

export interface SchedulerOptions {
  runId: string;
  graph: WorkflowGraph;
  input: Record<string, string>;
  limits: {
    maxConcurrency: number;
    nodeTimeoutMs: number;
    maxToolSteps: number;
    /** 单节点失败自动退避重试次数（0 表示不重试） */
    maxRetries?: number;
    /** 退避重试基础等待毫秒（默认 1000ms，按 2^attempt 指数退避） */
    retryBaseDelayMs?: number;
  };
  /** 单节点调试模式：复用历史运行的上游节点输出，仅执行目标节点且不触发下游 */
  singleNodeMode?: {
    targetNodeId: string;
    prefilledNodes: Record<
      string,
      {
        status: NodeStatus;
        outputText: string;
        outputJson: unknown;
      }
    >;
  };
  resolveAgentNode: (node: AgentNode) => ResolvedAgentRuntime | { error: string };
  getAdapter: LlmResolver;
  tools: ToolRegistry;
  toolSettings: EffectiveSettings;
  defaultCliWorkspace?: string;
  selfBaseUrl: string;
  emit: (ev: RunEvent) => void;
  signal: AbortSignal;
  secrets: string[];
}

export interface SchedulerResult {
  status: RunStatus;
  finalOutput: string;
  error?: string;
  promptTokens: number;
  completionTokens: number;
  durationMs: number;
  nodeStates: Map<string, NodeRuntime>;
}

type InternalNodeState = NodeStatus | 'queued';
type EdgeState = 'pending' | 'active' | 'skipped';

function nodeLabelOf(node: WorkflowNode): string {
  return ('label' in node.data && node.data.label) || node.id;
}

export class DagScheduler {
  private readonly opts: SchedulerOptions;
  private readonly nodesById = new Map<string, WorkflowNode>();
  private readonly internalState = new Map<string, InternalNodeState>();
  private readonly runtimes = new Map<string, NodeRuntime>();
  private readonly edgeState = new Map<string, EdgeState>();
  private readonly adj: ReturnType<typeof buildAdjacency>;
  private readonly ready: string[] = [];
  private readonly activeControllers = new Map<string, AbortController>();

  private running = 0;
  private stopped = false;
  private cancelled = false;
  private failError: string | null = null;
  private resolveIdle: (() => void) | null = null;

  constructor(opts: SchedulerOptions) {
    this.opts = opts;
    for (const n of opts.graph.nodes) {
      this.nodesById.set(n.id, n);
      this.internalState.set(n.id, 'pending');
      this.runtimes.set(n.id, {
        nodeId: n.id,
        status: 'pending',
        outputText: '',
        outputJson: null,
        promptTokens: 0,
        completionTokens: 0,
        durationMs: 0,
      });
    }
    for (const e of opts.graph.edges) {
      this.edgeState.set(e.id, 'pending');
    }
    this.adj = buildAdjacency(opts.graph.nodes, opts.graph.edges);

    if (opts.singleNodeMode) {
      const { targetNodeId, prefilledNodes } = opts.singleNodeMode;
      for (const [nodeId, pre] of Object.entries(prefilledNodes)) {
        if (nodeId === targetNodeId) continue;
        const rt = this.runtimes.get(nodeId);
        if (!rt) continue;
        rt.status = pre.status;
        rt.outputText = pre.outputText;
        rt.outputJson = pre.outputJson;
        this.internalState.set(nodeId, pre.status);
        if (pre.status === 'skipped') {
          for (const edge of this.adj.outgoing.get(nodeId) ?? []) {
            this.edgeState.set(edge.id, 'skipped');
          }
        }
      }
    }
  }

  private emit(ev: RunEvent): void {
    const secrets = this.opts.secrets;
    if (secrets.length > 0) {
      const sanitized = JSON.parse(redactSecrets(JSON.stringify(ev), secrets)) as RunEvent;
      this.opts.emit(sanitized);
    } else {
      this.opts.emit(ev);
    }
  }

  private abortAllRunning(reason: string): void {
    for (const ctrl of this.activeControllers.values()) {
      if (!ctrl.signal.aborted) ctrl.abort(new Error(reason));
    }
  }

  private buildTemplateContext(): TemplateContext {
    const nodes: TemplateContext['nodes'] = {};
    for (const [id, rt] of this.runtimes) {
      nodes[id] = {
        output: rt.outputText,
        json: rt.outputJson,
        skipped: rt.status === 'skipped',
      };
    }
    return { start: this.opts.input, nodes };
  }

  private setState(nodeId: string, state: InternalNodeState): void {
    this.internalState.set(nodeId, state);
    if (state !== 'queued') {
      const rt = this.runtimes.get(nodeId);
      if (rt) rt.status = state;
    }
  }

  private checkIdle(): void {
    if (this.running === 0 && (this.ready.length === 0 || this.stopped)) {
      this.resolveIdle?.();
    }
  }

  private pump(): void {
    const maxConc = Math.max(1, this.opts.limits.maxConcurrency);
    while (!this.stopped && this.running < maxConc && this.ready.length > 0) {
      const nodeId = this.ready.shift()!;
      if (this.internalState.get(nodeId) !== 'queued') continue;
      this.running++;
      this.setState(nodeId, 'running');
      void this.runNode(nodeId).finally(() => {
        this.running--;
        this.pump();
        this.checkIdle();
      });
    }
    this.checkIdle();
  }

  private onTerminal(nodeId: string, terminal: 'completed' | 'skipped', matchedHandle?: string): void {
    if (this.stopped) return;
    const node = this.nodesById.get(nodeId);
    if (!node) return;
    const outgoing = this.adj.outgoing.get(nodeId) ?? [];
    for (const edge of outgoing) {
      if (terminal === 'skipped') {
        this.edgeState.set(edge.id, 'skipped');
      } else if (node.type === 'condition_gate') {
        this.edgeState.set(edge.id, edge.sourceHandle === matchedHandle ? 'active' : 'skipped');
      } else {
        this.edgeState.set(edge.id, 'active');
      }
    }
    const targets = new Set(outgoing.map((e) => e.target));
    for (const targetId of targets) {
      this.evaluateTarget(targetId);
    }
  }

  private evaluateTarget(nodeId: string): void {
    if (this.stopped) return;
    if (this.internalState.get(nodeId) !== 'pending') return;
    const incoming = this.adj.incoming.get(nodeId) ?? [];
    if (incoming.length === 0) return;

    let anyPending = false;
    let anyActive = false;
    for (const edge of incoming) {
      const st = this.edgeState.get(edge.id) ?? 'pending';
      if (st === 'pending') anyPending = true;
      else if (st === 'active') anyActive = true;
    }
    if (anyPending) return;

    if (!anyActive) {
      // 全部前驱边均处于 skipped 状态 → 本节点直接跳过并继续传播
      this.setState(nodeId, 'skipped');
      this.emit({
        type: 'node:skip',
        runId: this.opts.runId,
        ts: nowIso(),
        nodeId,
        reason: '所有上游分支均未命中，已跳过',
      });
      this.onTerminal(nodeId, 'skipped');
      return;
    }

    this.setState(nodeId, 'queued');
    this.ready.push(nodeId);
  }

  private async runNode(nodeId: string): Promise<void> {
    const node = this.nodesById.get(nodeId);
    if (!node) return;

    const started = Date.now();
    const nodeCtrl = new AbortController();
    this.activeControllers.set(nodeId, nodeCtrl);

    let timedOut = false;
    let toolFailure: Error | null = null;
    const timer = setTimeout(() => {
      timedOut = true;
      if (!nodeCtrl.signal.aborted) {
        nodeCtrl.abort(new Error(`节点执行超时（${this.opts.limits.nodeTimeoutMs}ms）`));
      }
    }, this.opts.limits.nodeTimeoutMs);

    try {
      if (this.stopped || this.opts.signal.aborted) {
        throw new Error('运行已取消');
      }

      if (node.type === 'start') {
        const outputText = JSON.stringify(this.opts.input, null, 2);
        this.emit({
          type: 'node:start',
          runId: this.opts.runId,
          ts: nowIso(),
          nodeId,
          resolvedPrompt: outputText,
          agentSnapshot: null,
        });
        const durationMs = Date.now() - started;
        this.completeNode(nodeId, { outputText, outputJson: this.opts.input, promptTokens: 0, completionTokens: 0, durationMs });
        return;
      }

      if (node.type === 'condition_gate') {
        const ctx = this.buildTemplateContext();
        const evalRes = evaluateConditionRules(node.data.rules, node.data.defaultLabel, ctx);
        const detailLines = evalRes.details.map(
          (d, i) => `${i + 1}. [${d.label || d.ruleId}] "${d.left}" ${d.operator} "${d.right}" => ${d.matched ? '命中' : '未命中'}`,
        );
        const resolvedPrompt = detailLines.length > 0 ? detailLines.join('\n') : `无规则，直接命中默认分支（${node.data.defaultLabel || '默认'}）`;
        this.emit({
          type: 'node:start',
          runId: this.opts.runId,
          ts: nowIso(),
          nodeId,
          resolvedPrompt,
          agentSnapshot: null,
        });
        const durationMs = Date.now() - started;
        const outputText = `命中分支：${evalRes.matchedLabel}`;
        const outputJson = { matched: evalRes.matchedHandle, label: evalRes.matchedLabel, details: evalRes.details };
        this.completeNode(nodeId, {
          outputText,
          outputJson,
          promptTokens: 0,
          completionTokens: 0,
          durationMs,
          matchedHandle: evalRes.matchedHandle,
        });
        return;
      }

      if (node.type === 'end') {
        const ctx = this.buildTemplateContext();
        const outputText = renderTemplate(node.data.outputTemplate, ctx);
        this.emit({
          type: 'node:start',
          runId: this.opts.runId,
          ts: nowIso(),
          nodeId,
          resolvedPrompt: node.data.outputTemplate,
          agentSnapshot: null,
        });
        const durationMs = Date.now() - started;
        this.completeNode(nodeId, { outputText, outputJson: null, promptTokens: 0, completionTokens: 0, durationMs });
        return;
      }

      if (isAgentNode(node)) {
        const resolved = this.opts.resolveAgentNode(node);
        if ('error' in resolved) throw new Error(resolved.error);
        const { config, provider, model } = resolved;

        const ctx = this.buildTemplateContext();
        const resolvedPrompt = renderTemplate(node.data.promptTemplate, ctx);

        const snapshot: AgentSnapshot = {
          agentId: config.agentId,
          agentName: config.agentName,
          roleType: config.roleType,
          providerId: config.providerId,
          providerName: provider.name,
          providerType: provider.type,
          modelName: model,
          temperature: config.temperature,
          systemPrompt: config.systemPrompt,
          outputMode: config.outputMode,
          outputSchemaJson: config.outputSchemaJson,
          enabledTools: [...config.enabledTools],
          overriddenFields: [...config.overriddenFields],
        };

        this.emit({
          type: 'node:start',
          runId: this.opts.runId,
          ts: nowIso(),
          nodeId,
          resolvedPrompt,
          agentSnapshot: snapshot,
        });

        const systemParts: string[] = [];
        if (config.systemPrompt.trim()) systemParts.push(config.systemPrompt.trim());
        const outputSchema = config.outputMode === 'json' ? parseOutputSchema(config.outputSchemaJson) : null;
        if (config.outputMode === 'json') {
          systemParts.push(
            outputSchema
              ? `请只输出一个合法 JSON 对象，不要输出任何额外说明或 Markdown 围栏，且必须满足以下 JSON Schema：\n${config.outputSchemaJson}`
              : '请只输出一个合法 JSON 对象，不要输出任何额外说明。',
          );
        }

        // 检查直接前驱中被跳过的节点，向模型提示上下文辅助元数据
        const skippedPredecessors = (this.adj.incoming.get(nodeId) ?? [])
          .filter((e) => this.edgeState.get(e.id) === 'skipped')
          .map((e) => {
            const src = this.nodesById.get(e.source);
            return src ? `${nodeLabelOf(src)}（${src.id}）` : e.source;
          });
        const uniqueSkipped = [...new Set(skippedPredecessors)];
        if (uniqueSkipped.length > 0) {
          systemParts.push(`上下文说明：上游节点 ${uniqueSkipped.join('、')} 因条件分支未命中已跳过，其对应输入为空。`);
        }

        // 构建受权限与最大步数保护的工具句柄
        let toolSteps = 0;
        const maxToolSteps = Math.max(1, this.opts.limits.maxToolSteps);
        const toolHandles: LlmToolHandle[] = [];
        for (const toolName of config.enabledTools) {
          const def = this.opts.tools[toolName];
          if (!def) continue;
          toolHandles.push({
            name: def.name,
            description: def.description,
            inputSchema: def.inputSchema,
            execute: async (rawInput: unknown) => {
              if (nodeCtrl.signal.aborted) throw nodeCtrl.signal.reason ?? new Error('aborted');
              if (toolSteps >= maxToolSteps) {
                return { error: `已达到单节点最大工具调用步数（${maxToolSteps}）` };
              }
              toolSteps++;
              const parsed = def.inputSchema.safeParse(rawInput);
              if (!parsed.success) {
                return { error: `工具参数校验失败：${formatZodError(parsed.error)}` };
              }
              const call: ToolCallTrace = {
                id: newId('tc'),
                toolName: def.name,
                input: parsed.data,
                startedAt: nowIso(),
              };
              this.emit({ type: 'node:tool_call', runId: this.opts.runId, ts: call.startedAt, nodeId, call: { ...call } });
              try {
                const output = await def.execute(parsed.data, {
                  settings: this.opts.toolSettings,
                  providerType: provider.type,
                  signal: nodeCtrl.signal,
                  selfBaseUrl: this.opts.selfBaseUrl,
                });
                const doneCall: ToolCallTrace = { ...call, output, finishedAt: nowIso() };
                this.emit({ type: 'node:tool_result', runId: this.opts.runId, ts: doneCall.finishedAt!, nodeId, call: doneCall });
                return output;
              } catch (err) {
                const msg = errorMessage(err);
                const errCall: ToolCallTrace = { ...call, error: msg, finishedAt: nowIso() };
                this.emit({ type: 'node:tool_result', runId: this.opts.runId, ts: errCall.finishedAt!, nodeId, call: errCall });
                const failure = err instanceof Error ? err : new Error(msg);
                toolFailure = failure;
                if (!nodeCtrl.signal.aborted) nodeCtrl.abort(failure);
                throw failure;
              }
            },
          });
        }

        const adapter = this.opts.getAdapter(provider.type);
        const maxRetries = Math.max(0, Math.min(3, this.opts.limits.maxRetries ?? 0));
        const retryBaseDelayMs = Math.max(10, this.opts.limits.retryBaseDelayMs ?? 1000);

        let llmRes: Awaited<ReturnType<typeof adapter.generate>> | null = null;
        let outputJson: unknown = null;

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
          toolSteps = 0;
          try {
            const res = await adapter.generate({
              provider,
              model,
              temperature: config.temperature,
              system: systemParts.join('\n\n'),
              prompt: resolvedPrompt,
              agentName: config.agentName,
              outputMode: config.outputMode,
              outputSchema,
              tools: toolHandles,
              maxToolSteps,
              workspaceRoot: this.opts.toolSettings.workspaceRoot,
              defaultCliWorkspace: this.opts.defaultCliWorkspace ?? '',
              signal: nodeCtrl.signal,
              onToken: (delta) => {
                if (!delta || this.stopped) return;
                this.emit({ type: 'node:token', runId: this.opts.runId, ts: nowIso(), nodeId, delta });
              },
              onLog: (stream, text) => {
                if (!text || this.stopped) return;
                this.emit({ type: 'node:log', runId: this.opts.runId, ts: nowIso(), nodeId, stream, text });
              },
            });

            if (toolFailure) throw toolFailure;
            if (timedOut) throw new Error(`节点执行超时（${this.opts.limits.nodeTimeoutMs}ms）`);

            let parsedJson: unknown = null;
            if (config.outputMode === 'json') {
              const extracted = extractJsonFromText(res.text);
              if (!extracted.ok) {
                throw new Error(`JSON 输出校验失败：${extracted.error}`);
              }
              const checked = validateWithJsonSchema(extracted.value, outputSchema);
              if (!checked.ok) {
                throw new Error(`JSON 输出校验失败：${checked.error}`);
              }
              parsedJson = checked.value;
            }

            llmRes = res;
            outputJson = parsedJson;
            break;
          } catch (attemptErr) {
            const nonRetryable =
              attempt >= maxRetries ||
              this.cancelled ||
              this.stopped ||
              timedOut ||
              Boolean(toolFailure) ||
              attemptErr instanceof ToolError ||
              nodeCtrl.signal.aborted;
            if (nonRetryable) {
              throw attemptErr;
            }
            const delayMs = retryBaseDelayMs * Math.pow(2, attempt);
            this.emit({
              type: 'node:log',
              runId: this.opts.runId,
              ts: nowIso(),
              nodeId,
              stream: 'info',
              text: `[自动重试] 第 ${attempt + 1} 次执行失败（${errorMessage(attemptErr)}），将在 ${delayMs}ms 后进行第 ${attempt + 2} 次尝试...\n`,
            });
            await sleep(delayMs, nodeCtrl.signal);
            this.emit({
              type: 'node:log',
              runId: this.opts.runId,
              ts: nowIso(),
              nodeId,
              stream: 'info',
              text: `[自动重试] 开始第 ${attempt + 2} 次尝试...\n`,
            });
          }
        }

        if (!llmRes) {
          throw new Error('节点执行未返回结果');
        }

        const durationMs = Date.now() - started;
        this.completeNode(nodeId, {
          outputText: llmRes.text,
          outputJson,
          promptTokens: llmRes.promptTokens,
          completionTokens: llmRes.completionTokens,
          durationMs,
          ...(llmRes.cliSession ? { cliSession: llmRes.cliSession } : {}),
        });
      }
    } catch (err) {
      const durationMs = Date.now() - started;
      const rt = this.runtimes.get(nodeId);
      if (rt) rt.durationMs = durationMs;

      // 区分：节点自身真实失败（工具报错、超时、模型报错） vs 外部取消/其他节点 fail-fast 引发的终止
      const isSelfFailure = Boolean(toolFailure || timedOut) || !this.stopped;

      if (isSelfFailure && !this.cancelled) {
        const msg = timedOut
          ? `节点执行超时（${this.opts.limits.nodeTimeoutMs}ms）`
          : errorMessage(toolFailure ?? err);
        this.setState(nodeId, 'failed');
        if (rt) rt.errorMessage = msg;
        this.emit({
          type: 'node:error',
          runId: this.opts.runId,
          ts: nowIso(),
          nodeId,
          error: msg,
          status: 'failed',
        });
        if (!this.stopped) {
          this.stopped = true;
          this.failError = `节点「${nodeLabelOf(node)}」失败：${msg}`;
          this.abortAllRunning(this.failError);
        }
      } else {
        const cancelMsg = this.cancelled ? '运行已手动取消' : '因其他节点失败触发熔断中止';
        this.setState(nodeId, 'cancelled');
        if (rt) rt.errorMessage = cancelMsg;
        this.emit({
          type: 'node:error',
          runId: this.opts.runId,
          ts: nowIso(),
          nodeId,
          error: cancelMsg,
          status: 'cancelled',
        });
      }
    } finally {
      clearTimeout(timer);
      this.activeControllers.delete(nodeId);
    }
  }

  private completeNode(
    nodeId: string,
    res: {
      outputText: string;
      outputJson: unknown;
      promptTokens: number;
      completionTokens: number;
      durationMs: number;
      matchedHandle?: string;
      cliSession?: CliSessionInfo;
    },
  ): void {
    const rt = this.runtimes.get(nodeId);
    if (rt) {
      rt.status = 'completed';
      rt.outputText = res.outputText;
      rt.outputJson = res.outputJson;
      rt.promptTokens = res.promptTokens;
      rt.completionTokens = res.completionTokens;
      rt.durationMs = res.durationMs;
      rt.matchedHandle = res.matchedHandle;
      rt.cliSession = res.cliSession;
    }
    this.internalState.set(nodeId, 'completed');
    this.emit({
      type: 'node:complete',
      runId: this.opts.runId,
      ts: nowIso(),
      nodeId,
      outputText: res.outputText,
      outputJson: res.outputJson,
      promptTokens: res.promptTokens,
      completionTokens: res.completionTokens,
      durationMs: res.durationMs,
      ...(res.matchedHandle !== undefined ? { matchedHandle: res.matchedHandle } : {}),
      ...(res.cliSession !== undefined ? { cliSession: res.cliSession } : {}),
    });
    // 已停止或处于单节点调试模式时不再继续传播下游
    if (!this.stopped && !this.opts.singleNodeMode) {
      this.onTerminal(nodeId, 'completed', res.matchedHandle);
    }
  }

  async run(): Promise<SchedulerResult> {
    const runStarted = Date.now();
    const onExternalAbort = () => {
      if (this.stopped) return;
      this.stopped = true;
      this.cancelled = true;
      this.abortAllRunning('运行已手动取消');
    };
    if (this.opts.signal.aborted) {
      onExternalAbort();
    } else {
      this.opts.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    this.emit({
      type: 'run:start',
      runId: this.opts.runId,
      ts: nowIso(),
      workflowName: '',
      nodeIds: this.opts.graph.nodes.map((n) => n.id),
    });

    if (this.opts.singleNodeMode) {
      const targetId = this.opts.singleNodeMode.targetNodeId;
      if (this.nodesById.has(targetId) && !this.stopped) {
        this.setState(targetId, 'queued');
        this.ready.push(targetId);
      }
    } else {
      const startNode = this.opts.graph.nodes.find((n) => n.type === 'start');
      if (startNode && !this.stopped) {
        this.setState(startNode.id, 'queued');
        this.ready.push(startNode.id);
      }
    }

    await new Promise<void>((resolve) => {
      this.resolveIdle = resolve;
      this.pump();
    });

    this.opts.signal.removeEventListener('abort', onExternalAbort);

    // 清理尚未开始的 pending / queued 节点（单节点调试模式下仅处理目标节点本身）
    const singleTargetId = this.opts.singleNodeMode?.targetNodeId;
    for (const [nodeId, st] of this.internalState) {
      if (singleTargetId && nodeId !== singleTargetId) continue;
      if (st === 'pending' || st === 'queued') {
        const msg = '运行已终止，节点未执行';
        this.setState(nodeId, 'cancelled');
        const rt = this.runtimes.get(nodeId);
        if (rt) rt.errorMessage = msg;
        this.emit({
          type: 'node:error',
          runId: this.opts.runId,
          ts: nowIso(),
          nodeId,
          error: msg,
          status: 'cancelled',
        });
      }
    }

    let promptTokens = 0;
    let completionTokens = 0;
    for (const rt of this.runtimes.values()) {
      promptTokens += rt.promptTokens;
      completionTokens += rt.completionTokens;
    }
    const durationMs = Date.now() - runStarted;

    if (this.cancelled) {
      this.emit({ type: 'run:cancelled', runId: this.opts.runId, ts: nowIso(), durationMs });
      return {
        status: 'cancelled',
        finalOutput: '',
        promptTokens,
        completionTokens,
        durationMs,
        nodeStates: this.runtimes,
      };
    }

    if (this.failError) {
      this.emit({ type: 'run:error', runId: this.opts.runId, ts: nowIso(), error: this.failError, durationMs });
      return {
        status: 'failed',
        finalOutput: '',
        error: this.failError,
        promptTokens,
        completionTokens,
        durationMs,
        nodeStates: this.runtimes,
      };
    }

    let finalOutput = '';
    if (this.opts.singleNodeMode) {
      const targetRt = this.runtimes.get(this.opts.singleNodeMode.targetNodeId);
      finalOutput = targetRt?.outputText ?? '';
    } else {
      const endOutputs = this.opts.graph.nodes
        .filter((n) => n.type === 'end')
        .map((n) => this.runtimes.get(n.id))
        .filter((rt): rt is NodeRuntime => Boolean(rt && rt.status === 'completed'))
        .map((rt) => rt.outputText);
      finalOutput = endOutputs.join('\n\n---\n\n');
    }

    this.emit({
      type: 'run:complete',
      runId: this.opts.runId,
      ts: nowIso(),
      finalOutput,
      durationMs,
      promptTokens,
      completionTokens,
    });

    return {
      status: 'completed',
      finalOutput,
      promptTokens,
      completionTokens,
      durationMs,
      nodeStates: this.runtimes,
    };
  }
}
