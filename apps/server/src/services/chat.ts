import fs from 'node:fs';
import path from 'node:path';
import { asc, desc, eq, inArray } from 'drizzle-orm';
import type {
  ChatAttachment,
  ChatMessage,
  ChatMessageMeta,
  ChatMessageRole,
  ChatMessageStatus,
  ChatMode,
  ChatSession,
  ChatSessionCreateInput,
  ChatSessionDetail,
  ChatSessionUpdateInput,
  CliSessionInfo,
  ToolCallTrace,
} from '@agentweave/shared';
import type { AppContext } from '../context';
import { chatAttachments, chatMessages, chatSessions } from '../db/schema';
import { HttpError, newId, nowIso, safeJsonParse } from '../util';
import { getAgent } from './agents';
import { getWorkflow } from './workflows';

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10MB
const MAX_EXTRACTED_TEXT_CHARS = 40_000;

const TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.json', '.jsonl', '.csv', '.tsv', '.xml', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf',
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.java', '.kt', '.go', '.rs', '.c', '.cc', '.cpp', '.h', '.hpp',
  '.cs', '.rb', '.php', '.swift', '.dart', '.lua', '.r', '.sql', '.sh', '.bash', '.zsh', '.ps1', '.bat', '.cmd',
  '.html', '.htm', '.css', '.scss', '.less', '.vue', '.svelte', '.graphql', '.proto', '.dockerfile', '.env', '.log',
]);

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg']);

type SessionRow = typeof chatSessions.$inferSelect;
type MessageRow = typeof chatMessages.$inferSelect;
type AttachmentRow = typeof chatAttachments.$inferSelect;

function attachmentRowToPublic(row: AttachmentRow): ChatAttachment {
  return {
    id: row.id,
    name: row.name,
    mimeType: row.mimeType,
    size: row.size,
    textContent: row.textContent,
    truncated: row.truncated,
    isImage: row.isImage,
    url: `/api/chat/attachments/${encodeURIComponent(row.id)}`,
    localPath: row.storedPath,
  };
}

function messageRowToPublic(row: MessageRow): ChatMessage {
  return {
    id: row.id,
    sessionId: row.sessionId,
    role: row.role,
    mode: row.mode,
    content: row.content,
    attachments: safeJsonParse<ChatAttachment[]>(row.attachmentsJson, []),
    toolCalls: safeJsonParse<ToolCallTrace[]>(row.toolCallsJson, []),
    meta: safeJsonParse<ChatMessageMeta>(row.metaJson, {}),
    cliSession: safeJsonParse<CliSessionInfo | null>(row.cliSessionJson, null),
    stderrLog: row.stderrLog,
    runId: row.runId,
    status: row.status,
    promptTokens: row.promptTokens,
    completionTokens: row.completionTokens,
    durationMs: row.durationMs,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt,
  };
}

function sessionRowToPublic(row: SessionRow, extra?: { messageCount?: number; lastMessagePreview?: string }): ChatSession {
  return {
    id: row.id,
    title: row.title,
    targetType: row.targetType,
    targetId: row.targetId,
    mode: row.mode,
    ...(extra?.messageCount !== undefined ? { messageCount: extra.messageCount } : {}),
    ...(extra?.lastMessagePreview !== undefined ? { lastMessagePreview: extra.lastMessagePreview } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function assertChatTarget(ctx: AppContext, targetType: 'agent' | 'workflow', targetId: string): void {
  if (targetType === 'agent') {
    const a = getAgent(ctx, targetId);
    if (!a) throw new HttpError(400, '所选 Agent 角色不存在');
  } else {
    try {
      getWorkflow(ctx, targetId);
    } catch {
      throw new HttpError(400, '所选工作流不存在');
    }
  }
}

export function listChatSessions(ctx: AppContext): ChatSession[] {
  const rows = ctx.db.select().from(chatSessions).orderBy(desc(chatSessions.updatedAt)).all();
  if (rows.length === 0) return [];
  const msgRows = ctx.db
    .select({ sessionId: chatMessages.sessionId, content: chatMessages.content, createdAt: chatMessages.createdAt })
    .from(chatMessages)
    .orderBy(asc(chatMessages.createdAt))
    .all();

  const stats = new Map<string, { count: number; lastPreview: string }>();
  for (const m of msgRows) {
    const cur = stats.get(m.sessionId) ?? { count: 0, lastPreview: '' };
    cur.count++;
    const preview = m.content.replace(/\s+/g, ' ').trim().slice(0, 70);
    if (preview) cur.lastPreview = preview;
    stats.set(m.sessionId, cur);
  }

  return rows.map((r) => {
    const st = stats.get(r.id);
    return sessionRowToPublic(r, { messageCount: st?.count ?? 0, lastMessagePreview: st?.lastPreview ?? '' });
  });
}

export function getChatSession(ctx: AppContext, id: string): ChatSession {
  const row = ctx.db.select().from(chatSessions).where(eq(chatSessions.id, id)).get();
  if (!row) throw new HttpError(404, '对话会话不存在');
  return sessionRowToPublic(row);
}

export function getChatSessionDetail(ctx: AppContext, id: string): ChatSessionDetail {
  const session = getChatSession(ctx, id);
  const messages = ctx.db
    .select()
    .from(chatMessages)
    .where(eq(chatMessages.sessionId, id))
    .orderBy(asc(chatMessages.createdAt))
    .all()
    .map(messageRowToPublic);
  return { ...session, messageCount: messages.length, messages };
}

export function createChatSession(ctx: AppContext, input: ChatSessionCreateInput): ChatSession {
  const targetType = input.targetType ?? 'agent';
  assertChatTarget(ctx, targetType, input.targetId);
  const id = newId('chat');
  const ts = nowIso();
  const title = (input.title ?? '新对话').trim() || '新对话';
  ctx.db
    .insert(chatSessions)
    .values({
      id,
      title,
      targetType,
      targetId: input.targetId,
      mode: input.mode ?? 'chat',
      createdAt: ts,
      updatedAt: ts,
    })
    .run();
  return getChatSession(ctx, id);
}

export function updateChatSession(ctx: AppContext, id: string, input: ChatSessionUpdateInput): ChatSession {
  const existing = getChatSession(ctx, id);
  const nextTargetType = input.targetType ?? existing.targetType;
  const nextTargetId = input.targetId ?? existing.targetId;
  if (input.targetType !== undefined || input.targetId !== undefined) {
    assertChatTarget(ctx, nextTargetType, nextTargetId);
  }
  ctx.db
    .update(chatSessions)
    .set({
      ...(input.title !== undefined ? { title: input.title.trim() || existing.title } : {}),
      targetType: nextTargetType,
      targetId: nextTargetId,
      ...(input.mode !== undefined ? { mode: input.mode } : {}),
      updatedAt: nowIso(),
    })
    .where(eq(chatSessions.id, id))
    .run();
  return getChatSession(ctx, id);
}

export function touchChatSession(ctx: AppContext, id: string, title?: string): void {
  ctx.db
    .update(chatSessions)
    .set({
      ...(title !== undefined ? { title } : {}),
      updatedAt: nowIso(),
    })
    .where(eq(chatSessions.id, id))
    .run();
}

export function deleteChatSession(ctx: AppContext, id: string): void {
  getChatSession(ctx, id);
  ctx.db.delete(chatMessages).where(eq(chatMessages.sessionId, id)).run();
  ctx.db.delete(chatSessions).where(eq(chatSessions.id, id)).run();
}

export function createChatMessage(
  ctx: AppContext,
  params: {
    sessionId: string;
    role: ChatMessageRole;
    mode: ChatMode;
    content: string;
    attachments?: ChatAttachment[];
    meta?: ChatMessageMeta;
    status?: ChatMessageStatus;
    createdAt?: string;
  },
): ChatMessage {
  const id = newId('msg');
  const createdAt = params.createdAt ?? nowIso();
  ctx.db
    .insert(chatMessages)
    .values({
      id,
      sessionId: params.sessionId,
      role: params.role,
      mode: params.mode,
      content: params.content,
      attachmentsJson: JSON.stringify(params.attachments ?? []),
      toolCallsJson: '[]',
      metaJson: JSON.stringify(params.meta ?? {}),
      status: params.status ?? 'completed',
      createdAt,
    })
    .run();
  return getChatMessageOrThrow(ctx, id);
}

export function getChatMessage(ctx: AppContext, id: string): ChatMessage | null {
  const row = ctx.db.select().from(chatMessages).where(eq(chatMessages.id, id)).get();
  return row ? messageRowToPublic(row) : null;
}

export function getChatMessageOrThrow(ctx: AppContext, id: string): ChatMessage {
  const m = getChatMessage(ctx, id);
  if (!m) throw new HttpError(404, '消息不存在');
  return m;
}

export interface ChatMessagePatch {
  content?: string;
  toolCalls?: ToolCallTrace[];
  meta?: ChatMessageMeta;
  cliSession?: CliSessionInfo | null;
  stderrLog?: string;
  runId?: string | null;
  status?: ChatMessageStatus;
  promptTokens?: number;
  completionTokens?: number;
  durationMs?: number | null;
  errorMessage?: string | null;
}

export function updateChatMessage(ctx: AppContext, id: string, p: ChatMessagePatch): void {
  const set: Partial<typeof chatMessages.$inferInsert> = {};
  if (p.content !== undefined) set.content = p.content;
  if (p.toolCalls !== undefined) set.toolCallsJson = JSON.stringify(p.toolCalls);
  if (p.meta !== undefined) set.metaJson = JSON.stringify(p.meta);
  if (p.cliSession !== undefined) set.cliSessionJson = p.cliSession ? JSON.stringify(p.cliSession) : null;
  if (p.stderrLog !== undefined) set.stderrLog = p.stderrLog;
  if (p.runId !== undefined) set.runId = p.runId;
  if (p.status !== undefined) set.status = p.status;
  if (p.promptTokens !== undefined) set.promptTokens = p.promptTokens;
  if (p.completionTokens !== undefined) set.completionTokens = p.completionTokens;
  if (p.durationMs !== undefined) set.durationMs = p.durationMs;
  if (p.errorMessage !== undefined) set.errorMessage = p.errorMessage;
  if (Object.keys(set).length === 0) return;
  ctx.db.update(chatMessages).set(set).where(eq(chatMessages.id, id)).run();
}

export function markPlanMessageApproved(ctx: AppContext, messageId: string): void {
  const msg = getChatMessage(ctx, messageId);
  if (!msg) return;
  updateChatMessage(ctx, messageId, { meta: { ...msg.meta, planApproved: true } });
}

export function recoverStaleChatMessages(ctx: AppContext): number {
  const stale = ctx.db.select({ id: chatMessages.id }).from(chatMessages).where(eq(chatMessages.status, 'streaming')).all();
  if (stale.length === 0) return 0;
  ctx.db
    .update(chatMessages)
    .set({ status: 'failed', errorMessage: '本地服务重启，对话生成被中断' })
    .where(inArray(chatMessages.id, stale.map((s) => s.id)))
    .run();
  return stale.length;
}

/* ------------------------------------------------------------------ */
/* 附件上传、落盘与纯文本提取                                            */
/* ------------------------------------------------------------------ */

function sanitizeFilename(name: string): string {
  const base = path.basename(name || 'file').replace(/[\\/:*?"<>|\r\n\0]+/g, '_').trim();
  return (base || 'file').slice(0, 180);
}

function looksLikeText(buf: Buffer, ext: string, mimeType: string): boolean {
  if (IMAGE_EXTENSIONS.has(ext) || mimeType.startsWith('image/')) return false;
  if (TEXT_EXTENSIONS.has(ext)) return true;
  if (mimeType.startsWith('text/') || /json|xml|javascript|typescript|yaml|csv|x-sh/.test(mimeType)) return true;
  // 检测前 4KB 是否包含 NUL 字节，排除常见二进制文件
  const sampleLen = Math.min(buf.length, 4096);
  if (sampleLen === 0) return true;
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return false;
  }
  return true;
}

export async function saveUploadedAttachment(
  ctx: AppContext,
  file: { name: string; type: string; buffer: Buffer },
): Promise<ChatAttachment> {
  if (file.buffer.length > MAX_ATTACHMENT_BYTES) {
    throw new HttpError(400, `单个附件不能超过 ${Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024)}MB`);
  }
  const id = newId('att');
  const safeName = sanitizeFilename(file.name);
  const ext = path.extname(safeName).toLowerCase();
  const mimeType = (file.type || 'application/octet-stream').slice(0, 120);
  const isImage = IMAGE_EXTENSIONS.has(ext) || mimeType.startsWith('image/');

  const attachDir = path.resolve(ctx.config.dataDir, 'chat-attachments');
  fs.mkdirSync(attachDir, { recursive: true });
  const storedPath = path.join(attachDir, `${id}-${safeName}`);
  fs.writeFileSync(storedPath, file.buffer);

  let textContent = '';
  let truncated = false;
  if (looksLikeText(file.buffer, ext, mimeType)) {
    const raw = file.buffer.toString('utf8');
    if (raw.length > MAX_EXTRACTED_TEXT_CHARS) {
      textContent = raw.slice(0, MAX_EXTRACTED_TEXT_CHARS);
      truncated = true;
    } else {
      textContent = raw;
    }
  }

  ctx.db
    .insert(chatAttachments)
    .values({
      id,
      name: safeName,
      mimeType,
      size: file.buffer.length,
      storedPath,
      textContent,
      truncated,
      isImage,
      createdAt: nowIso(),
    })
    .run();

  const row = ctx.db.select().from(chatAttachments).where(eq(chatAttachments.id, id)).get()!;
  return attachmentRowToPublic(row);
}

export function getChatAttachmentRecord(ctx: AppContext, id: string): AttachmentRow {
  const row = ctx.db.select().from(chatAttachments).where(eq(chatAttachments.id, id)).get();
  if (!row) throw new HttpError(404, '附件不存在');
  return row;
}

export function getChatAttachmentsByIds(ctx: AppContext, ids: string[]): ChatAttachment[] {
  if (ids.length === 0) return [];
  const rows = ctx.db.select().from(chatAttachments).where(inArray(chatAttachments.id, ids)).all();
  const byId = new Map(rows.map((r) => [r.id, attachmentRowToPublic(r)]));
  return ids.map((id) => byId.get(id)).filter((a): a is ChatAttachment => Boolean(a));
}
