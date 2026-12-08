import fs from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import type { AppSettingsPublic, SearchProvider, SettingsInput } from '@agentweave/shared';
import type { AppContext } from '../context';
import { maskSecret } from '../crypto';
import { appSettings } from '../db/schema';
import { HttpError, nowIso } from '../util';

/** 服务端内部生效设置（含解密后的搜索 Key） */
export interface EffectiveSettings {
  workspaceRoot: string;
  searchProvider: SearchProvider;
  searchApiKey: string;
  searchEndpoint: string;
  maxConcurrency: number;
  nodeTimeoutMs: number;
  maxToolSteps: number;
  maxRetries: number;
}

function ensureRow(ctx: AppContext) {
  let row = ctx.db.select().from(appSettings).where(eq(appSettings.id, 1)).get();
  if (!row) {
    ctx.db.insert(appSettings).values({ id: 1, updatedAt: nowIso() }).run();
    row = ctx.db.select().from(appSettings).where(eq(appSettings.id, 1)).get()!;
  }
  return row;
}

export function getEffectiveSettings(ctx: AppContext): EffectiveSettings {
  const row = ensureRow(ctx);
  return {
    workspaceRoot: row.workspaceRoot,
    searchProvider: row.searchProvider,
    searchApiKey: ctx.secrets.decrypt(row.searchApiKey),
    searchEndpoint: row.searchEndpoint,
    maxConcurrency: row.maxConcurrency,
    nodeTimeoutMs: row.nodeTimeoutMs,
    maxToolSteps: row.maxToolSteps,
    maxRetries: row.maxRetries,
  };
}

export function getPublicSettings(ctx: AppContext): AppSettingsPublic {
  const s = getEffectiveSettings(ctx);
  return {
    workspaceRoot: s.workspaceRoot,
    searchProvider: s.searchProvider,
    hasSearchApiKey: s.searchApiKey.length > 0,
    searchApiKeyMasked: maskSecret(s.searchApiKey),
    searchEndpoint: s.searchEndpoint,
    maxConcurrency: s.maxConcurrency,
    nodeTimeoutMs: s.nodeTimeoutMs,
    maxToolSteps: s.maxToolSteps,
    maxRetries: s.maxRetries,
  };
}

export interface WorkspaceCheck {
  ok: boolean;
  resolvedPath: string;
  message: string;
}

export function checkWorkspaceRoot(p: string): WorkspaceCheck {
  if (!p.trim()) return { ok: true, resolvedPath: '', message: '未配置沙箱目录：fs_read / fs_write 工具将被禁用' };
  if (!path.isAbsolute(p)) return { ok: false, resolvedPath: p, message: '请填写绝对路径' };
  const resolved = path.resolve(p);
  try {
    const real = fs.realpathSync(resolved);
    const st = fs.statSync(real);
    if (!st.isDirectory()) return { ok: false, resolvedPath: real, message: '路径不是目录' };
    fs.accessSync(real, fs.constants.R_OK | fs.constants.W_OK);
    return { ok: true, resolvedPath: real, message: '目录可读写，沙箱已启用' };
  } catch {
    return { ok: false, resolvedPath: resolved, message: '目录不存在或无读写权限' };
  }
}

export function updateSettings(ctx: AppContext, input: SettingsInput): AppSettingsPublic {
  ensureRow(ctx);
  if (input.workspaceRoot !== undefined && input.workspaceRoot !== '') {
    const check = checkWorkspaceRoot(input.workspaceRoot);
    if (!check.ok) throw new HttpError(400, `沙箱目录无效：${check.message}`);
  }
  ctx.db
    .update(appSettings)
    .set({
      ...(input.workspaceRoot !== undefined ? { workspaceRoot: input.workspaceRoot } : {}),
      ...(input.searchProvider !== undefined ? { searchProvider: input.searchProvider } : {}),
      ...(input.searchApiKey !== undefined ? { searchApiKey: ctx.secrets.encrypt(input.searchApiKey) } : {}),
      ...(input.searchEndpoint !== undefined ? { searchEndpoint: input.searchEndpoint } : {}),
      ...(input.maxConcurrency !== undefined ? { maxConcurrency: input.maxConcurrency } : {}),
      ...(input.nodeTimeoutMs !== undefined ? { nodeTimeoutMs: input.nodeTimeoutMs } : {}),
      ...(input.maxToolSteps !== undefined ? { maxToolSteps: input.maxToolSteps } : {}),
      ...(input.maxRetries !== undefined ? { maxRetries: input.maxRetries } : {}),
      updatedAt: nowIso(),
    })
    .where(eq(appSettings.id, 1))
    .run();
  return getPublicSettings(ctx);
}
