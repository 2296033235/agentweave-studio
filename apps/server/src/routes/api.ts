import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Hono, type Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import {
  AgentInputSchema,
  ChatSendMessageSchema,
  ChatSessionCreateSchema,
  ChatSessionUpdateSchema,
  DebugNodeInputSchema,
  formatZodError,
  ProviderInputSchema,
  ProviderModelsInputSchema,
  ProviderTestInputSchema,
  RunInputSchema,
  SettingsInputSchema,
  TOOL_META,
  WorkflowExportBundleSchema,
  WorkflowGraphSchema,
  WorkflowInputSchema,
  type ChatEvent,
  type RunEvent,
} from '@agentweave/shared';
import type { AppContext } from '../context';
import type { ChatManager } from '../engine/chat-manager';
import { fetchProviderModels, testProviderConnection } from '../engine/llm/ai-sdk';
import { detectLocalCliAgents } from '../engine/llm/local-cli';
import type { RunManager } from '../engine/run-manager';
import { cloneAgent, createAgent, deleteAgent, getAgentOrThrow, listAgents, updateAgent } from '../services/agents';
import {
  createChatSession,
  deleteChatSession,
  getChatAttachmentRecord,
  getChatMessageOrThrow,
  getChatSessionDetail,
  listChatSessions,
  saveUploadedAttachment,
  updateChatSession,
} from '../services/chat';
import { createProvider, deleteProvider, getProviderSecretConfig, listProviders, updateProvider } from '../services/providers';
import { deleteRun, listRuns } from '../services/runs';
import { checkWorkspaceRoot, getEffectiveSettings, getPublicSettings, updateSettings } from '../services/settings';
import {
  createWorkflow,
  deleteWorkflow,
  duplicateWorkflow,
  exportWorkflowBundle,
  getWorkflow,
  importWorkflowBundle,
  listWorkflows,
  updateWorkflow,
  validateGraphWithDb,
} from '../services/workflows';
import { HttpError, nowIso } from '../util';

async function parseJson<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new HttpError(400, '请求体不是合法的 JSON', 'invalid_json');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new HttpError(400, formatZodError(parsed.error), 'validation_error', parsed.error.issues);
  }
  return parsed.data;
}

function isTerminalRunEvent(ev: RunEvent): boolean {
  return ev.type === 'run:complete' || ev.type === 'run:error' || ev.type === 'run:cancelled';
}

function isTerminalChatEvent(ev: ChatEvent): boolean {
  return ev.type === 'chat:complete' || ev.type === 'chat:error' || ev.type === 'chat:cancelled';
}

const ValidateBodySchema = z.object({ graph: WorkflowGraphSchema });
const CheckWorkspaceBodySchema = z.object({ path: z.string().max(1000).default('') });

export function createApiRouter(ctx: AppContext, runManager: RunManager, chatManager?: ChatManager): Hono {
  const api = new Hono();

  api.get('/health', (c) => c.json({ ok: true, time: nowIso() }));

  /* ---------- 模型提供方 ---------- */
  api.get('/providers', (c) => c.json({ providers: listProviders(ctx) }));

  api.post('/providers', async (c) => {
    const input = await parseJson(c, ProviderInputSchema);
    const provider = createProvider(ctx, input);
    return c.json({ provider }, 201);
  });

  api.put('/providers/:id', async (c) => {
    const input = await parseJson(c, ProviderInputSchema);
    const provider = updateProvider(ctx, c.req.param('id'), input);
    return c.json({ provider });
  });

  api.delete('/providers/:id', (c) => {
    deleteProvider(ctx, c.req.param('id'));
    return c.json({ ok: true });
  });

  api.post('/providers/test', async (c) => {
    const input = await parseJson(c, ProviderTestInputSchema);
    const saved = input.id ? getProviderSecretConfig(ctx, input.id) : null;
    const apiKey = input.apiKey !== undefined ? input.apiKey : (saved?.apiKey ?? '');
    const baseUrl = input.baseUrl.trim() || saved?.baseUrl || '';
    const model = input.model.trim() || saved?.defaultModel || '';
    const cliPreset = input.cliPreset ?? saved?.cliPreset ?? '';
    const result = await testProviderConnection({
      type: input.type,
      baseUrl,
      apiKey,
      model,
      cliPreset,
    });
    return c.json({ result });
  });

  api.post('/providers/models', async (c) => {
    const input = await parseJson(c, ProviderModelsInputSchema);
    const saved = input.id ? getProviderSecretConfig(ctx, input.id) : null;
    const apiKey = input.apiKey !== undefined ? input.apiKey : (saved?.apiKey ?? '');
    const baseUrl = input.baseUrl.trim() || saved?.baseUrl || '';
    const cliPreset = input.cliPreset ?? saved?.cliPreset ?? '';
    const result = await fetchProviderModels({
      type: input.type,
      baseUrl,
      apiKey,
      cliPreset,
    });
    return c.json({ result });
  });

  /* ---------- 本机 CLI Agent 自动探测 ---------- */
  api.get('/cli-agents/detect', async (c) => {
    const agents = await detectLocalCliAgents();
    return c.json({ agents });
  });

  /* ---------- Agent 角色资产 ---------- */
  api.get('/agents', (c) => c.json({ agents: listAgents(ctx, true) }));

  api.get('/agents/:id', (c) => c.json({ agent: getAgentOrThrow(ctx, c.req.param('id')) }));

  api.post('/agents', async (c) => {
    const input = await parseJson(c, AgentInputSchema);
    const agent = createAgent(ctx, input);
    return c.json({ agent }, 201);
  });

  api.put('/agents/:id', async (c) => {
    const input = await parseJson(c, AgentInputSchema);
    const agent = updateAgent(ctx, c.req.param('id'), input);
    return c.json({ agent });
  });

  api.delete('/agents/:id', (c) => {
    deleteAgent(ctx, c.req.param('id'));
    return c.json({ ok: true });
  });

  api.post('/agents/:id/clone', (c) => {
    const agent = cloneAgent(ctx, c.req.param('id'));
    return c.json({ agent }, 201);
  });

  /* ---------- 工作流 ---------- */
  api.get('/workflows', (c) => c.json({ workflows: listWorkflows(ctx) }));

  api.get('/workflows/:id', (c) => c.json({ workflow: getWorkflow(ctx, c.req.param('id')) }));

  api.post('/workflows', async (c) => {
    const input = await parseJson(c, WorkflowInputSchema);
    const workflow = createWorkflow(ctx, input);
    return c.json({ workflow }, 201);
  });

  api.put('/workflows/:id', async (c) => {
    const input = await parseJson(c, WorkflowInputSchema);
    const workflow = updateWorkflow(ctx, c.req.param('id'), input);
    return c.json({ workflow });
  });

  api.delete('/workflows/:id', (c) => {
    deleteWorkflow(ctx, c.req.param('id'));
    return c.json({ ok: true });
  });

  api.post('/workflows/:id/duplicate', (c) => {
    const workflow = duplicateWorkflow(ctx, c.req.param('id'));
    return c.json({ workflow }, 201);
  });

  api.post('/workflows/validate', async (c) => {
    const { graph } = await parseJson(c, ValidateBodySchema);
    return c.json(validateGraphWithDb(ctx, graph));
  });

  api.get('/workflows/:id/export', (c) => {
    const bundle = exportWorkflowBundle(ctx, c.req.param('id'));
    return c.json(bundle);
  });

  api.post('/workflows/import', async (c) => {
    const bundle = await parseJson(c, WorkflowExportBundleSchema);
    const result = importWorkflowBundle(ctx, bundle);
    return c.json(result, 201);
  });

  api.post('/workflows/:id/runs', async (c) => {
    const body = await parseJson(c, RunInputSchema);
    const res = runManager.startRun(c.req.param('id'), body.input);
    return c.json(res, 201);
  });

  api.post('/workflows/:id/nodes/:nodeId/debug', async (c) => {
    const body = await parseJson(c, DebugNodeInputSchema);
    const res = runManager.startSingleNodeRun(c.req.param('id'), c.req.param('nodeId'), body);
    return c.json(res, 201);
  });

  /* ---------- 运行与 SSE 流 ---------- */
  api.get('/runs', (c) => {
    const workflowId = c.req.query('workflowId') || undefined;
    const rawLimit = c.req.query('limit');
    const limit = rawLimit ? Number(rawLimit) : undefined;
    return c.json({ runs: listRuns(ctx, { workflowId, limit: Number.isFinite(limit) ? limit : undefined }) });
  });

  api.get('/runs/:id', (c) => c.json({ run: runManager.getDetail(c.req.param('id')) }));

  api.post('/runs/:id/cancel', (c) => {
    const runId = c.req.param('id');
    const cancelled = runManager.cancel(runId);
    return c.json({ ok: true, cancelled });
  });

  api.delete('/runs/:id', (c) => {
    const runId = c.req.param('id');
    if (runManager.isActive(runId)) runManager.cancel(runId);
    deleteRun(ctx, runId);
    return c.json({ ok: true });
  });

  api.get('/runs/:id/stream', (c) => {
    const runId = c.req.param('id');
    c.header('Cache-Control', 'no-cache, no-transform');
    c.header('X-Accel-Buffering', 'no');

    return streamSSE(c, async (stream) => {
      let seq = 1;
      const queue: RunEvent[] = [];
      let notify: (() => void) | null = null;
      let aborted = false;

      const sub = runManager.subscribe(runId, (ev) => {
        queue.push(ev);
        if (notify) {
          const fn = notify;
          notify = null;
          fn();
        }
      });

      if (!sub) {
        try {
          const detail = runManager.getDetail(runId);
          await stream.writeSSE({
            id: String(seq++),
            event: 'run:snapshot',
            data: JSON.stringify(detail),
          });
        } catch (err) {
          const msg = err instanceof HttpError ? err.message : '运行记录不存在';
          await stream.writeSSE({
            id: String(seq++),
            event: 'error',
            data: JSON.stringify({ error: msg }),
          });
        }
        return;
      }

      stream.onAbort(() => {
        aborted = true;
        sub.unsubscribe();
        if (notify) {
          const fn = notify;
          notify = null;
          fn();
        }
      });

      try {
        // 先发送已产生的历史事件
        for (const ev of sub.replay) {
          if (aborted) return;
          await stream.writeSSE({
            id: String(seq++),
            event: ev.type,
            data: JSON.stringify(ev),
          });
          if (isTerminalRunEvent(ev)) return;
        }

        while (!aborted) {
          while (queue.length > 0) {
            const ev = queue.shift()!;
            if (aborted) return;
            await stream.writeSSE({
              id: String(seq++),
              event: ev.type,
              data: JSON.stringify(ev),
            });
            if (isTerminalRunEvent(ev)) return;
          }

          if (aborted) return;
          let pingTimer: ReturnType<typeof setTimeout> | undefined;
          const gotEvent = await new Promise<boolean>((resolve) => {
            notify = () => {
              if (pingTimer) clearTimeout(pingTimer);
              resolve(true);
            };
            pingTimer = setTimeout(() => {
              notify = null;
              resolve(false);
            }, 15_000);
          });

          if (!gotEvent && !aborted) {
            await stream.writeSSE({ event: 'ping', data: nowIso() });
          }
        }
      } finally {
        sub.unsubscribe();
      }
    });
  });

  /* ---------- 多功能 Agent 对话台（Chat / Plan / Goal + 附件） ---------- */
  api.get('/chat/sessions', (c) => c.json({ sessions: listChatSessions(ctx) }));

  api.post('/chat/sessions', async (c) => {
    const input = await parseJson(c, ChatSessionCreateSchema);
    const session = createChatSession(ctx, input);
    return c.json({ session }, 201);
  });

  api.get('/chat/sessions/:id', (c) => c.json({ session: getChatSessionDetail(ctx, c.req.param('id')) }));

  api.patch('/chat/sessions/:id', async (c) => {
    const input = await parseJson(c, ChatSessionUpdateSchema);
    const session = updateChatSession(ctx, c.req.param('id'), input);
    return c.json({ session });
  });

  api.delete('/chat/sessions/:id', (c) => {
    deleteChatSession(ctx, c.req.param('id'));
    return c.json({ ok: true });
  });

  api.post('/chat/attachments', async (c) => {
    let form: FormData;
    try {
      form = await c.req.formData();
    } catch {
      throw new HttpError(400, '请使用 multipart/form-data 上传文件');
    }
    const rawFile = form.get('file');
    if (!(rawFile instanceof File)) {
      throw new HttpError(400, '未找到上传文件字段 file');
    }
    const ab = await rawFile.arrayBuffer();
    const attachment = await saveUploadedAttachment(ctx, {
      name: rawFile.name || 'attachment',
      type: rawFile.type || 'application/octet-stream',
      buffer: Buffer.from(ab),
    });
    return c.json({ attachment }, 201);
  });

  api.get('/chat/attachments/:id', (c) => {
    const rec = getChatAttachmentRecord(ctx, c.req.param('id'));
    if (!fs.existsSync(rec.storedPath) || !fs.statSync(rec.storedPath).isFile()) {
      throw new HttpError(404, '附件文件已不存在');
    }
    const body = fs.readFileSync(rec.storedPath);
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': rec.mimeType || 'application/octet-stream',
        'x-content-type-options': 'nosniff',
        'content-disposition': `${rec.isImage ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(rec.name)}`,
      },
    });
  });

  api.post('/chat/sessions/:id/messages', async (c) => {
    if (!chatManager) throw new HttpError(500, '对话引擎未初始化');
    const body = await parseJson(c, ChatSendMessageSchema);
    const res = chatManager.sendMessage(c.req.param('id'), body);
    return c.json(res, 201);
  });

  api.post('/chat/streams/:messageId/cancel', (c) => {
    if (!chatManager) throw new HttpError(500, '对话引擎未初始化');
    const cancelled = chatManager.cancel(c.req.param('messageId'));
    return c.json({ ok: true, cancelled });
  });

  api.get('/chat/streams/:messageId', (c) => {
    if (!chatManager) throw new HttpError(500, '对话引擎未初始化');
    const messageId = c.req.param('messageId');
    c.header('Cache-Control', 'no-cache, no-transform');
    c.header('X-Accel-Buffering', 'no');

    return streamSSE(c, async (stream) => {
      let seq = 1;
      const queue: ChatEvent[] = [];
      let notify: (() => void) | null = null;
      let aborted = false;

      const sub = chatManager.subscribe(messageId, (ev) => {
        queue.push(ev);
        if (notify) {
          const fn = notify;
          notify = null;
          fn();
        }
      });

      if (!sub) {
        try {
          const message = getChatMessageOrThrow(ctx, messageId);
          await stream.writeSSE({
            id: String(seq++),
            event: 'chat:snapshot',
            data: JSON.stringify(message),
          });
        } catch (err) {
          const msg = err instanceof HttpError ? err.message : '消息不存在';
          await stream.writeSSE({
            id: String(seq++),
            event: 'error',
            data: JSON.stringify({ error: msg }),
          });
        }
        return;
      }

      stream.onAbort(() => {
        aborted = true;
        sub.unsubscribe();
        if (notify) {
          const fn = notify;
          notify = null;
          fn();
        }
      });

      try {
        for (const ev of sub.replay) {
          if (aborted) return;
          await stream.writeSSE({ id: String(seq++), event: ev.type, data: JSON.stringify(ev) });
          if (isTerminalChatEvent(ev)) return;
        }
        while (!aborted) {
          while (queue.length > 0) {
            const ev = queue.shift()!;
            if (aborted) return;
            await stream.writeSSE({ id: String(seq++), event: ev.type, data: JSON.stringify(ev) });
            if (isTerminalChatEvent(ev)) return;
          }
          if (aborted) return;
          let pingTimer: ReturnType<typeof setTimeout> | undefined;
          const gotEvent = await new Promise<boolean>((resolve) => {
            notify = () => {
              if (pingTimer) clearTimeout(pingTimer);
              resolve(true);
            };
            pingTimer = setTimeout(() => {
              notify = null;
              resolve(false);
            }, 15_000);
          });
          if (!gotEvent && !aborted) {
            await stream.writeSSE({ event: 'ping', data: nowIso() });
          }
        }
      } finally {
        sub.unsubscribe();
      }
    });
  });

  /* ---------- 本地设置与工具 ---------- */
  api.get('/settings', (c) => c.json({ settings: getPublicSettings(ctx) }));

  api.put('/settings', async (c) => {
    const input = await parseJson(c, SettingsInputSchema);
    const settings = updateSettings(ctx, input);
    return c.json({ settings });
  });

  api.post('/settings/check-workspace', async (c) => {
    const { path: targetPath } = await parseJson(c, CheckWorkspaceBodySchema);
    return c.json(checkWorkspaceRoot(targetPath));
  });

  api.post('/settings/open-workspace', (c) => {
    const settings = getEffectiveSettings(ctx);
    const configured = settings.workspaceRoot.trim();
    let targetDir: string;
    let usingDefault = false;

    if (configured) {
      targetDir = path.resolve(configured);
      if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
        throw new HttpError(400, `工作目录不存在或不是有效文件夹：${targetDir}`);
      }
    } else {
      targetDir = path.resolve(path.join(ctx.config.dataDir, 'cli-workspaces'));
      fs.mkdirSync(targetDir, { recursive: true });
      usingDefault = true;
    }

    const cmd = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    try {
      const child = spawn(cmd, [targetDir], { detached: true, stdio: 'ignore' });
      child.on('error', () => {
        /* 忽略无图形环境时的打开失败 */
      });
      child.unref();
    } catch {
      /* 忽略环境不支持 */
    }
    return c.json({ ok: true, path: targetDir, usingDefault });
  });

  api.get('/tools', (c) => c.json({ tools: TOOL_META }));

  /* ---------- 内置确定性模拟市场数据接口（供预设模板 http_request 演示） ---------- */
  api.get('/mock/market-data', (c) =>
    c.json({
      source: 'AgentWeave Local Mock Market Feed',
      updatedAt: '2026-Q4',
      currency: 'USD',
      products: [
        { name: 'CodeCraft Pro', marketShare: '28.4%', monthlyActiveUsers: 4200000, pricePerSeatUsd: 19, growthQoQ: '+14.2%' },
        { name: 'DevPilot AI', marketShare: '21.7%', monthlyActiveUsers: 3150000, pricePerSeatUsd: 15, growthQoQ: '+18.9%' },
        { name: 'LingMa Studio', marketShare: '17.3%', monthlyActiveUsers: 2480000, pricePerSeatUsd: 12, growthQoQ: '+26.5%' },
        { name: 'OpenCoder Local', marketShare: '12.6%', monthlyActiveUsers: 1850000, pricePerSeatUsd: 0, growthQoQ: '+41.0%' },
        { name: 'EnterpriseForge', marketShare: '9.8%', monthlyActiveUsers: 960000, pricePerSeatUsd: 39, growthQoQ: '+9.4%' },
      ],
    }),
  );

  return api;
}
