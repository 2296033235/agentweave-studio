import path from 'node:path';
import {
  formatZodError,
  type ChatAttachment,
  type ChatEvent,
  type ChatGoalStep,
  type ChatMessage,
  type ChatMessageMeta,
  type ChatMode,
  type ChatSendMessageInput,
  type ChatSession,
  type ChatWorkflowNodeTrace,
  type CliSessionInfo,
  type ToolCallTrace,
  type ToolName,
} from '@agentweave/shared';
import type { AppContext } from '../context';
import { redactSecrets } from '../crypto';
import { getAgent } from '../services/agents';
import {
  createChatMessage,
  getChatAttachmentsByIds,
  getChatMessage,
  getChatSession,
  getChatSessionDetail,
  markPlanMessageApproved,
  touchChatSession,
  updateChatMessage,
} from '../services/chat';
import { getProviderSecretConfig, listProviders } from '../services/providers';
import { getEffectiveSettings } from '../services/settings';
import { getWorkflow } from '../services/workflows';
import { HttpError, newId, nowIso } from '../util';
import type { RunManager } from './run-manager';
import { errorMessage, sleep, ToolError, type LlmToolHandle } from './types';

const MAX_STDERR_CHARS = 64 * 1024;
const MAX_HISTORY_MESSAGES = 12;
const MAX_HISTORY_CHARS = 24_000;
const MAX_GOAL_ITERATIONS = 5;

interface ActiveChatStream {
  controller: AbortController;
  events: ChatEvent[];
  listeners: Set<(ev: ChatEvent) => void>;
  content: string;
  stderrLog: string;
  toolCalls: ToolCallTrace[];
  meta: ChatMessageMeta;
  runId: string | null;
  done: boolean;
  promise: Promise<void>;
}

function formatAttachmentsBlock(attachments: ChatAttachment[]): string {
  if (attachments.length === 0) return '';
  const blocks: string[] = ['### 用户附带的文件'];
  for (const att of attachments) {
    const sizeKb = (att.size / 1024).toFixed(1);
    if (att.textContent) {
      blocks.push(
        `#### 文件：${att.name}（${sizeKb} KB，本地路径：${att.localPath}${att.truncated ? '，内容已截断' : ''}）\n\`\`\`\n${att.textContent}\n\`\`\``,
      );
    } else if (att.isImage) {
      blocks.push(`- 图片附件：**${att.name}**（${att.mimeType}，${sizeKb} KB，本地路径：\`${att.localPath}\`）`);
    } else {
      blocks.push(`- 二进制附件：**${att.name}**（${att.mimeType}，${sizeKb} KB，本地路径：\`${att.localPath}\`）`);
    }
  }
  return blocks.join('\n\n');
}

function buildConversationHistoryText(messages: ChatMessage[]): string {
  const usable = messages.filter((m) => m.status === 'completed' && (m.content.trim() || m.attachments.length > 0));
  const recent = usable.slice(-MAX_HISTORY_MESSAGES);
  const parts: string[] = [];
  let total = 0;
  for (let i = recent.length - 1; i >= 0; i--) {
    const m = recent[i]!;
    const roleLabel = m.role === 'user' ? '用户' : '助手';
    const attNames = m.attachments.length > 0 ? ` [附件: ${m.attachments.map((a) => a.name).join(', ')}]` : '';
    const snippet = m.content.trim().slice(0, 4000);
    const block = `【${roleLabel}${attNames}】\n${snippet}`;
    if (total + block.length > MAX_HISTORY_CHARS && parts.length > 0) break;
    parts.unshift(block);
    total += block.length;
  }
  return parts.join('\n\n');
}

function buildUserTurnPrompt(params: {
  historyText: string;
  userText: string;
  attachments: ChatAttachment[];
  approvedPlanContent?: string;
}): string {
  const sections: string[] = [];
  if (params.historyText) {
    sections.push(`## 历史对话上下文\n${params.historyText}`);
  }
  if (params.approvedPlanContent) {
    sections.push(`## 已批准的执行计划（请严格按此计划逐步落实）\n${params.approvedPlanContent}`);
  }
  const attBlock = formatAttachmentsBlock(params.attachments);
  if (attBlock) sections.push(attBlock);
  sections.push(`## 当前用户指令\n${params.userText || '请结合附带文件进行处理。'}`);
  return sections.join('\n\n');
}

function modeSystemInstruction(mode: ChatMode, goalIter?: number, maxIter?: number): string {
  if (mode === 'plan') {
    return [
      '【当前处于 PLAN（规划）模式】',
      '你的职责是深度分析用户目标与附带文件，输出清晰、可执行的分步实施方案。',
      '要求：',
      '1. 本阶段仅做分析与规划，不执行破坏性写入操作；',
      '2. 使用规范 Markdown 输出，包含：需求拆解、关键风险与前置条件、编号执行步骤（Step 1 / Step 2 ...）、验收标准；',
      '3. 若存在关键歧义，在末尾列出 1–3 个最需要用户确认的问题。',
    ].join('\n');
  }
  if (mode === 'goal') {
    return [
      `【当前处于 GOAL（自主目标推进）模式 · 第 ${goalIter ?? 1}/${maxIter ?? MAX_GOAL_ITERATIONS} 轮】`,
      '你的职责是自主拆解并持续推进直到彻底达成用户目标。',
      '要求：',
      '1. 积极使用可用工具或工作目录落地实质进展，每次给出清晰进展与成果；',
      '2. 在本轮回复最后必须单独附带一行状态标记：',
      '   - 若目标已完整达成并完成自检，最后一行输出：`[GOAL_STATUS: DONE]`',
      '   - 若仍需下一轮继续推进剩余步骤，最后一行输出：`[GOAL_STATUS: CONTINUE]`',
    ].join('\n');
  }
  return '';
}

function stripGoalMarker(text: string): { cleanText: string; status: 'done' | 'continue' | 'unknown' } {
  const m = /\[GOAL_STATUS:\s*(DONE|CONTINUE)\s*\]/i.exec(text);
  const status = m ? (m[1]!.toUpperCase() === 'CONTINUE' ? 'continue' : 'done') : 'unknown';
  const cleanText = text.replace(/\n?\s*\[GOAL_STATUS:\s*(?:DONE|CONTINUE)\s*\]\s*/gi, '').trim();
  return { cleanText, status };
}

export class ChatManager {
  private readonly ctx: AppContext;
  private readonly runManager: RunManager;
  private readonly active = new Map<string, ActiveChatStream>();

  constructor(ctx: AppContext, runManager: RunManager) {
    this.ctx = ctx;
    this.runManager = runManager;
  }

  private collectSecrets(): string[] {
    const secrets: string[] = [];
    for (const p of listProviders(this.ctx)) {
      const cfg = getProviderSecretConfig(this.ctx, p.id);
      if (cfg?.apiKey) secrets.push(cfg.apiKey);
    }
    const settings = getEffectiveSettings(this.ctx);
    if (settings.searchApiKey) secrets.push(settings.searchApiKey);
    return secrets;
  }

  private emit(rec: ActiveChatStream, rawEv: ChatEvent, secrets: string[]): void {
    const ev = secrets.length > 0 ? (JSON.parse(redactSecrets(JSON.stringify(rawEv), secrets)) as ChatEvent) : rawEv;
    rec.events.push(ev);
    for (const fn of rec.listeners) {
      try {
        fn(ev);
      } catch {
        /* ignore subscriber error */
      }
    }
  }

  sendMessage(
    sessionId: string,
    rawInput: ChatSendMessageInput,
  ): { session: ChatSession; userMessage: ChatMessage; assistantMessage: ChatMessage } {
    const detail = getChatSessionDetail(this.ctx, sessionId);
    const mode: ChatMode = rawInput.mode ?? detail.mode;
    const attachments = getChatAttachmentsByIds(this.ctx, rawInput.attachmentIds ?? []);
    const userText = (rawInput.content ?? '').trim();
    if (!userText && attachments.length === 0) {
      throw new HttpError(400, '请输入消息内容或添加至少一个文件');
    }

    let approvedPlanContent: string | undefined;
    if (rawInput.executePlanMessageId) {
      const planMsg = getChatMessage(this.ctx, rawInput.executePlanMessageId);
      if (planMsg && planMsg.sessionId === sessionId) {
        approvedPlanContent = planMsg.content;
        markPlanMessageApproved(this.ctx, planMsg.id);
      }
    }

    const baseTs = Date.now();
    const userMsg = createChatMessage(this.ctx, {
      sessionId,
      role: 'user',
      mode,
      content: userText,
      attachments,
      status: 'completed',
      createdAt: new Date(baseTs).toISOString(),
    });

    const assistantMsg = createChatMessage(this.ctx, {
      sessionId,
      role: 'assistant',
      mode,
      content: '',
      status: 'streaming',
      createdAt: new Date(baseTs + 1).toISOString(),
    });

    // 若标题仍为默认名，自动以首条输入/首个文件名命名会话
    const autoTitle =
      detail.title === '新对话'
        ? (userText.replace(/\s+/g, ' ').slice(0, 28) || attachments[0]?.name || '新对话').slice(0, 120)
        : undefined;
    touchChatSession(this.ctx, sessionId, autoTitle);

    const controller = new AbortController();
    const rec: ActiveChatStream = {
      controller,
      events: [],
      listeners: new Set(),
      content: '',
      stderrLog: '',
      toolCalls: [],
      meta: {},
      runId: null,
      done: false,
      promise: Promise.resolve(),
    };
    this.active.set(assistantMsg.id, rec);

    const priorMessages = detail.messages;
    rec.promise = this.executeTurn({
      session: getChatSession(this.ctx, sessionId),
      mode,
      userText,
      attachments,
      priorMessages,
      assistantMsgId: assistantMsg.id,
      approvedPlanContent,
      rec,
    }).finally(() => {
      rec.done = true;
      const cleanup = setTimeout(() => {
        this.active.delete(assistantMsg.id);
      }, 5 * 60 * 1000);
      cleanup.unref();
    });

    return {
      session: getChatSession(this.ctx, sessionId),
      userMessage: userMsg,
      assistantMessage: assistantMsg,
    };
  }

  private async executeTurn(params: {
    session: ChatSession;
    mode: ChatMode;
    userText: string;
    attachments: ChatAttachment[];
    priorMessages: ChatMessage[];
    assistantMsgId: string;
    approvedPlanContent?: string;
    rec: ActiveChatStream;
  }): Promise<void> {
    const { session, mode, userText, attachments, priorMessages, assistantMsgId, approvedPlanContent, rec } = params;
    const secrets = this.collectSecrets();
    const started = Date.now();

    try {
      if (session.targetType === 'workflow') {
        await this.executeWorkflowTurn({
          session,
          mode,
          userText,
          attachments,
          priorMessages,
          assistantMsgId,
          approvedPlanContent,
          rec,
          secrets,
          started,
        });
      } else {
        await this.executeAgentTurn({
          session,
          mode,
          userText,
          attachments,
          priorMessages,
          assistantMsgId,
          approvedPlanContent,
          rec,
          secrets,
          started,
        });
      }
    } catch (err) {
      const durationMs = Date.now() - started;
      const cancelled = rec.controller.signal.aborted;
      const msg = cancelled ? '对话生成已手动中止' : errorMessage(err);
      updateChatMessage(this.ctx, assistantMsgId, {
        content: rec.content,
        toolCalls: rec.toolCalls,
        meta: rec.meta,
        stderrLog: rec.stderrLog,
        runId: rec.runId,
        status: cancelled ? 'cancelled' : 'failed',
        durationMs,
        errorMessage: msg,
      });
      touchChatSession(this.ctx, session.id);
      if (cancelled) {
        this.emit(rec, { type: 'chat:cancelled', messageId: assistantMsgId, ts: nowIso(), durationMs }, secrets);
      } else {
        this.emit(rec, { type: 'chat:error', messageId: assistantMsgId, ts: nowIso(), error: msg, durationMs }, secrets);
      }
    }
  }

  private async executeAgentTurn(params: {
    session: ChatSession;
    mode: ChatMode;
    userText: string;
    attachments: ChatAttachment[];
    priorMessages: ChatMessage[];
    assistantMsgId: string;
    approvedPlanContent?: string;
    rec: ActiveChatStream;
    secrets: string[];
    started: number;
  }): Promise<void> {
    const { session, mode, userText, attachments, priorMessages, assistantMsgId, approvedPlanContent, rec, secrets, started } = params;
    const agent = getAgent(this.ctx, session.targetId);
    if (!agent) throw new Error('绑定的 Agent 角色不存在，请在顶部重新选择对话目标');

    const provider = getProviderSecretConfig(this.ctx, agent.providerId);
    if (!provider) throw new Error(`模型提供方（${agent.providerId}）不存在`);
    const model = (agent.modelName || provider.defaultModel).trim();
    if (!model && provider.type !== 'local_cli') {
      throw new Error(`角色「${agent.name}」未配置模型名称`);
    }

    const settings = getEffectiveSettings(this.ctx);
    const deps = this.runManager.getDeps();
    const adapter = deps.getAdapter(provider.type);

    rec.meta = {
      ...rec.meta,
      targetName: agent.name,
      modelName: model || (provider.type === 'local_cli' ? `${provider.name} (CLI 默认)` : ''),
    };
    updateChatMessage(this.ctx, assistantMsgId, { meta: rec.meta });

    this.emit(
      rec,
      {
        type: 'chat:start',
        messageId: assistantMsgId,
        sessionId: session.id,
        mode,
        ts: nowIso(),
        targetName: rec.meta.targetName,
        modelName: rec.meta.modelName,
      },
      secrets,
    );

    // Plan 模式自动屏蔽 fs_write，保障规划阶段只读安全
    const allowedTools: ToolName[] =
      mode === 'plan' ? agent.enabledTools.filter((t) => t !== 'fs_write') : [...agent.enabledTools];

    const makeToolHandles = (stepToolBucket?: ToolCallTrace[]): LlmToolHandle[] => {
      let stepCount = 0;
      const maxSteps = Math.max(1, settings.maxToolSteps);
      const handles: LlmToolHandle[] = [];
      for (const toolName of allowedTools) {
        const def = deps.tools[toolName];
        if (!def) continue;
        handles.push({
          name: def.name,
          description: def.description,
          inputSchema: def.inputSchema,
          execute: async (rawInput: unknown) => {
            if (rec.controller.signal.aborted) throw rec.controller.signal.reason ?? new Error('aborted');
            if (stepCount >= maxSteps) {
              return { error: `已达到单轮最大工具调用步数（${maxSteps}）` };
            }
            stepCount++;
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
            rec.toolCalls.push(call);
            stepToolBucket?.push(call);
            this.emit(rec, { type: 'chat:tool_call', messageId: assistantMsgId, ts: call.startedAt, call: { ...call } }, secrets);
            try {
              const output = await def.execute(parsed.data, {
                settings,
                providerType: provider.type,
                signal: rec.controller.signal,
                selfBaseUrl: deps.selfBaseUrl,
              });
              const doneCall: ToolCallTrace = { ...call, output, finishedAt: nowIso() };
              const idx = rec.toolCalls.findIndex((c) => c.id === call.id);
              if (idx >= 0) rec.toolCalls[idx] = doneCall;
              if (stepToolBucket) {
                const sIdx = stepToolBucket.findIndex((c) => c.id === call.id);
                if (sIdx >= 0) stepToolBucket[sIdx] = doneCall;
              }
              this.emit(rec, { type: 'chat:tool_result', messageId: assistantMsgId, ts: doneCall.finishedAt!, call: doneCall }, secrets);
              return output;
            } catch (err) {
              const msg = errorMessage(err);
              const errCall: ToolCallTrace = { ...call, error: msg, finishedAt: nowIso() };
              const idx = rec.toolCalls.findIndex((c) => c.id === call.id);
              if (idx >= 0) rec.toolCalls[idx] = errCall;
              if (stepToolBucket) {
                const sIdx = stepToolBucket.findIndex((c) => c.id === call.id);
                if (sIdx >= 0) stepToolBucket[sIdx] = errCall;
              }
              this.emit(rec, { type: 'chat:tool_result', messageId: assistantMsgId, ts: errCall.finishedAt!, call: errCall }, secrets);
              throw err instanceof Error ? err : new Error(msg);
            }
          },
        });
      }
      return handles;
    };

    const callModelWithRetry = async (reqOpts: {
      system: string;
      prompt: string;
      tools: LlmToolHandle[];
      streamTokens: boolean;
    }) => {
      const maxRetries = Math.max(0, Math.min(3, settings.maxRetries));
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
          return await adapter.generate({
            provider,
            model,
            temperature: agent.temperature,
            system: reqOpts.system,
            prompt: reqOpts.prompt,
            agentName: agent.name,
            outputMode: 'text',
            outputSchema: null,
            tools: reqOpts.tools,
            maxToolSteps: settings.maxToolSteps,
            workspaceRoot: settings.workspaceRoot,
            defaultCliWorkspace: path.join(this.ctx.config.dataDir, 'cli-workspaces'),
            signal: rec.controller.signal,
            onToken: (delta) => {
              if (!delta || rec.controller.signal.aborted || !reqOpts.streamTokens) return;
              rec.content += delta;
              this.emit(rec, { type: 'chat:token', messageId: assistantMsgId, ts: nowIso(), delta }, secrets);
            },
            onLog: (stream, text) => {
              if (!text || rec.controller.signal.aborted) return;
              if (rec.stderrLog.length < MAX_STDERR_CHARS) {
                rec.stderrLog = (rec.stderrLog + text).slice(0, MAX_STDERR_CHARS);
              }
              this.emit(rec, { type: 'chat:log', messageId: assistantMsgId, ts: nowIso(), stream, text }, secrets);
            },
          });
        } catch (err) {
          const nonRetryable = attempt >= maxRetries || rec.controller.signal.aborted || err instanceof ToolError;
          if (nonRetryable) throw err;
          const delayMs = 1000 * Math.pow(2, attempt);
          const logLine = `[自动重试] 第 ${attempt + 1} 次失败（${errorMessage(err)}），${delayMs}ms 后重试...\n`;
          rec.stderrLog = (rec.stderrLog + logLine).slice(0, MAX_STDERR_CHARS);
          this.emit(rec, { type: 'chat:log', messageId: assistantMsgId, ts: nowIso(), stream: 'info', text: logLine }, secrets);
          await sleep(delayMs, rec.controller.signal);
        }
      }
      throw new Error('对话模型调用失败');
    };

    const historyText = buildConversationHistoryText(priorMessages);
    const basePrompt = buildUserTurnPrompt({ historyText, userText, attachments, approvedPlanContent });

    let promptTokens = 0;
    let completionTokens = 0;
    let lastCliSession: CliSessionInfo | null = null;

    if (mode !== 'goal') {
      const sysParts = [agent.systemPrompt.trim(), modeSystemInstruction(mode)].filter(Boolean);
      const res = await callModelWithRetry({
        system: sysParts.join('\n\n'),
        prompt: basePrompt,
        tools: makeToolHandles(),
        streamTokens: true,
      });
      rec.content = res.text;
      promptTokens = res.promptTokens;
      completionTokens = res.completionTokens;
      lastCliSession = res.cliSession ?? null;
    } else {
      // Goal 模式：自主多阶段闭环（最多 5 轮），实时向前端推送每轮 ChatGoalStep
      const goalSteps: ChatGoalStep[] = [];
      rec.meta = { ...rec.meta, goalSteps };
      const iterLogs: string[] = [];
      let finalDeliverable = '';

      for (let iter = 1; iter <= MAX_GOAL_ITERATIONS; iter++) {
        if (rec.controller.signal.aborted) throw rec.controller.signal.reason ?? new Error('aborted');

        const step: ChatGoalStep = {
          index: iter,
          title: iter === 1 ? '拆解目标并执行首轮推进' : `第 ${iter} 轮自主推进与验收`,
          status: 'running',
          summary: '',
          toolCalls: [],
          startedAt: nowIso(),
        };
        goalSteps.push(step);
        this.emit(rec, { type: 'chat:step', messageId: assistantMsgId, ts: step.startedAt, step: { ...step } }, secrets);

        const sysParts = [agent.systemPrompt.trim(), modeSystemInstruction('goal', iter, MAX_GOAL_ITERATIONS)].filter(Boolean);
        const iterPrompt =
          iter === 1
            ? basePrompt
            : `${basePrompt}\n\n## 前序推进记录\n${iterLogs.join('\n\n')}\n\n请基于以上进展继续完成尚未收尾的目标步骤，并在全部达成后完成最终验收汇总。`;

        const res = await callModelWithRetry({
          system: sysParts.join('\n\n'),
          prompt: iterPrompt,
          tools: makeToolHandles(step.toolCalls),
          streamTokens: false,
        });

        promptTokens += res.promptTokens;
        completionTokens += res.completionTokens;
        if (res.cliSession) lastCliSession = res.cliSession;

        const { cleanText, status } = stripGoalMarker(res.text);
        step.status = 'completed';
        step.finishedAt = nowIso();
        step.summary = cleanText.slice(0, 600);
        this.emit(rec, { type: 'chat:step', messageId: assistantMsgId, ts: step.finishedAt, step: { ...step, toolCalls: [...step.toolCalls] } }, secrets);

        iterLogs.push(`### 第 ${iter} 轮产出\n${cleanText}`);
        finalDeliverable = cleanText;

        // 达到 DONE 或模型未要求继续时收尾
        if (status !== 'continue' || iter === MAX_GOAL_ITERATIONS) {
          break;
        }
      }

      // 将最终交付成果推送给正文流
      rec.content = finalDeliverable;
      if (finalDeliverable) {
        this.emit(rec, { type: 'chat:token', messageId: assistantMsgId, ts: nowIso(), delta: finalDeliverable }, secrets);
      }
    }

    const durationMs = Date.now() - started;
    updateChatMessage(this.ctx, assistantMsgId, {
      content: rec.content,
      toolCalls: rec.toolCalls,
      meta: rec.meta,
      cliSession: lastCliSession,
      stderrLog: rec.stderrLog,
      status: 'completed',
      promptTokens,
      completionTokens,
      durationMs,
    });
    touchChatSession(this.ctx, session.id);

    this.emit(
      rec,
      {
        type: 'chat:complete',
        messageId: assistantMsgId,
        ts: nowIso(),
        content: rec.content,
        promptTokens,
        completionTokens,
        durationMs,
        cliSession: lastCliSession,
        meta: rec.meta,
      },
      secrets,
    );
  }

  private async executeWorkflowTurn(params: {
    session: ChatSession;
    mode: ChatMode;
    userText: string;
    attachments: ChatAttachment[];
    priorMessages: ChatMessage[];
    assistantMsgId: string;
    approvedPlanContent?: string;
    rec: ActiveChatStream;
    secrets: string[];
    started: number;
  }): Promise<void> {
    const { session, mode, userText, attachments, priorMessages, assistantMsgId, approvedPlanContent, rec, secrets, started } = params;
    const wf = getWorkflow(this.ctx, session.targetId);
    const historyText = buildConversationHistoryText(priorMessages);
    const modePrefix = mode === 'plan' ? '[规划模式：请输出分步执行计划]\n' : mode === 'goal' ? '[目标模式：请围绕最终目标全面交付]\n' : '';
    const fullTurnText = modePrefix + buildUserTurnPrompt({ historyText, userText, attachments, approvedPlanContent });

    // 自动填充工作流 Start 节点字段：主输入字段接收对话内容，其他字段沿用默认值
    const wfInput: Record<string, string> = {};
    const startNode = wf.graph.nodes.find((n) => n.type === 'start');
    if (startNode && startNode.type === 'start') {
      const fields = startNode.data.fields;
      const primaryField = fields.find((f) => f.required) ?? fields[0];
      for (const f of fields) {
        if (primaryField && f.name === primaryField.name) {
          wfInput[f.name] = fullTurnText;
        } else if (f.name === 'chat_history') {
          wfInput[f.name] = historyText;
        } else {
          wfInput[f.name] = f.defaultValue || fullTurnText;
        }
      }
    } else {
      wfInput.input = fullTurnText;
    }

    const { runId } = this.runManager.startRun(wf.id, wfInput);
    rec.runId = runId;
    const nodeLabelMap = new Map(wf.graph.nodes.map((n) => [n.id, ('label' in n.data && n.data.label) || n.id]));
    const wfNodes: ChatWorkflowNodeTrace[] = wf.graph.nodes.map((n) => ({
      nodeId: n.id,
      nodeLabel: nodeLabelMap.get(n.id) ?? n.id,
      status: 'pending',
      durationMs: null,
    }));
    rec.meta = { targetName: wf.name, modelName: `工作流 · ${wf.graph.nodes.length} 节点`, workflowNodes: wfNodes };
    updateChatMessage(this.ctx, assistantMsgId, { runId, meta: rec.meta });

    this.emit(
      rec,
      {
        type: 'chat:start',
        messageId: assistantMsgId,
        sessionId: session.id,
        mode,
        ts: nowIso(),
        targetName: wf.name,
        modelName: rec.meta.modelName,
        runId,
      },
      secrets,
    );

    const onAbort = () => {
      this.runManager.cancel(runId);
    };
    rec.controller.signal.addEventListener('abort', onAbort, { once: true });

    const sub = this.runManager.subscribe(runId, (ev) => {
      const updateNode = (nodeId: string, patch: Partial<ChatWorkflowNodeTrace>) => {
        const idx = wfNodes.findIndex((x) => x.nodeId === nodeId);
        if (idx >= 0) {
          wfNodes[idx] = { ...wfNodes[idx]!, ...patch };
          this.emit(rec, { type: 'chat:node', messageId: assistantMsgId, ts: nowIso(), node: { ...wfNodes[idx]! }, runId }, secrets);
        }
      };

      switch (ev.type) {
        case 'node:start':
          updateNode(ev.nodeId, { status: 'running' });
          break;
        case 'node:complete':
          updateNode(ev.nodeId, { status: 'completed', durationMs: ev.durationMs });
          break;
        case 'node:skip':
          updateNode(ev.nodeId, { status: 'skipped', errorMessage: ev.reason });
          break;
        case 'node:error':
          updateNode(ev.nodeId, { status: ev.status, errorMessage: ev.error });
          break;
        case 'node:tool_call':
          rec.toolCalls.push(ev.call);
          this.emit(rec, { type: 'chat:tool_call', messageId: assistantMsgId, ts: ev.ts, call: ev.call }, secrets);
          break;
        case 'node:tool_result': {
          const idx = rec.toolCalls.findIndex((c) => c.id === ev.call.id);
          if (idx >= 0) rec.toolCalls[idx] = ev.call;
          this.emit(rec, { type: 'chat:tool_result', messageId: assistantMsgId, ts: ev.ts, call: ev.call }, secrets);
          break;
        }
        case 'node:log':
          if (rec.stderrLog.length < MAX_STDERR_CHARS) {
            rec.stderrLog = (rec.stderrLog + ev.text).slice(0, MAX_STDERR_CHARS);
          }
          this.emit(rec, { type: 'chat:log', messageId: assistantMsgId, ts: ev.ts, stream: ev.stream, text: ev.text }, secrets);
          break;
        default:
          break;
      }
    });

    try {
      const res = await this.runManager.waitForRun(runId);
      sub?.unsubscribe();
      rec.controller.signal.removeEventListener('abort', onAbort);

      if (!res) throw new Error('工作流运行状态丢失');
      if (res.status === 'cancelled' || rec.controller.signal.aborted) {
        throw new Error('运行已手动取消');
      }
      if (res.status === 'failed') {
        throw new Error(res.error || '工作流执行失败');
      }

      rec.content = res.finalOutput || '（工作流已完成，未产生最终文本输出）';
      this.emit(rec, { type: 'chat:token', messageId: assistantMsgId, ts: nowIso(), delta: rec.content }, secrets);

      const durationMs = Date.now() - started;
      updateChatMessage(this.ctx, assistantMsgId, {
        content: rec.content,
        toolCalls: rec.toolCalls,
        meta: rec.meta,
        stderrLog: rec.stderrLog,
        runId,
        status: 'completed',
        promptTokens: res.promptTokens,
        completionTokens: res.completionTokens,
        durationMs,
      });
      touchChatSession(this.ctx, session.id);

      this.emit(
        rec,
        {
          type: 'chat:complete',
          messageId: assistantMsgId,
          ts: nowIso(),
          content: rec.content,
          promptTokens: res.promptTokens,
          completionTokens: res.completionTokens,
          durationMs,
          runId,
          meta: rec.meta,
        },
        secrets,
      );
    } finally {
      sub?.unsubscribe();
      rec.controller.signal.removeEventListener('abort', onAbort);
    }
  }

  cancel(messageId: string): boolean {
    const rec = this.active.get(messageId);
    if (!rec || rec.done) return false;
    if (!rec.controller.signal.aborted) {
      rec.controller.abort(new Error('对话生成已手动中止'));
    }
    if (rec.runId) {
      this.runManager.cancel(rec.runId);
    }
    return true;
  }

  subscribe(messageId: string, fn: (ev: ChatEvent) => void): { replay: ChatEvent[]; unsubscribe: () => void } | null {
    const rec = this.active.get(messageId);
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

  waitForMessage(messageId: string): Promise<void> {
    const rec = this.active.get(messageId);
    return rec ? rec.promise : Promise.resolve();
  }
}
