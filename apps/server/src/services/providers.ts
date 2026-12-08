import { asc, eq } from 'drizzle-orm';
import { ProviderInputSchema, type CliPresetId, type ModelProviderPublic, type ProviderType } from '@agentweave/shared';
import type { z } from 'zod';
import type { AppContext } from '../context';
import { maskSecret } from '../crypto';
import { agents, modelProviders, workflows } from '../db/schema';
import { HttpError, newId, nowIso, safeJsonParse } from '../util';

type ProviderRow = typeof modelProviders.$inferSelect;

/** 服务端内部使用的提供方配置（含解密后的 API Key，绝不可返回前端） */
export interface ProviderSecretConfig {
  id: string;
  name: string;
  type: ProviderType;
  baseUrl: string;
  apiKey: string;
  defaultModel: string;
  cliPreset: CliPresetId | '';
  cliArgs: string[];
}

export function toPublicProvider(ctx: AppContext, row: ProviderRow): ModelProviderPublic {
  const key = ctx.secrets.decrypt(row.apiKeyEncrypted);
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    baseUrl: row.baseUrl,
    defaultModel: row.defaultModel,
    cliPreset: (row.cliPreset || '') as CliPresetId | '',
    cliArgs: safeJsonParse<string[]>(row.cliArgsJson, []),
    isBuiltin: row.isBuiltin,
    hasApiKey: key.length > 0,
    apiKeyMasked: maskSecret(key),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function listProviders(ctx: AppContext): ModelProviderPublic[] {
  return ctx.db
    .select()
    .from(modelProviders)
    .orderBy(asc(modelProviders.createdAt))
    .all()
    .map((r) => toPublicProvider(ctx, r));
}

function getRow(ctx: AppContext, id: string): ProviderRow {
  const row = ctx.db.select().from(modelProviders).where(eq(modelProviders.id, id)).get();
  if (!row) throw new HttpError(404, '模型提供方不存在');
  return row;
}

export function getProviderSecretConfig(ctx: AppContext, id: string): ProviderSecretConfig | null {
  const row = ctx.db.select().from(modelProviders).where(eq(modelProviders.id, id)).get();
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    baseUrl: row.baseUrl,
    apiKey: ctx.secrets.decrypt(row.apiKeyEncrypted),
    defaultModel: row.defaultModel,
    cliPreset: (row.cliPreset || '') as CliPresetId | '',
    cliArgs: safeJsonParse<string[]>(row.cliArgsJson, []),
  };
}

export function listProviderIds(ctx: AppContext): Set<string> {
  return new Set(ctx.db.select({ id: modelProviders.id }).from(modelProviders).all().map((r) => r.id));
}

export function createProvider(ctx: AppContext, input: z.infer<typeof ProviderInputSchema>, opts: { id?: string; builtin?: boolean } = {}): ModelProviderPublic {
  const ts = nowIso();
  const id = opts.id ?? newId('prov');
  ctx.db
    .insert(modelProviders)
    .values({
      id,
      name: input.name,
      type: input.type,
      baseUrl: input.baseUrl,
      apiKeyEncrypted: ctx.secrets.encrypt(input.apiKey ?? ''),
      defaultModel: input.defaultModel,
      cliPreset: input.type === 'local_cli' ? (input.cliPreset ?? 'custom') : '',
      cliArgsJson: JSON.stringify(input.type === 'local_cli' ? (input.cliArgs ?? []) : []),
      isBuiltin: opts.builtin ?? false,
      createdAt: ts,
      updatedAt: ts,
    })
    .run();
  return toPublicProvider(ctx, getRow(ctx, id));
}

export function updateProvider(ctx: AppContext, id: string, input: z.infer<typeof ProviderInputSchema>): ModelProviderPublic {
  const row = getRow(ctx, id);
  if (row.isBuiltin && input.type !== row.type) throw new HttpError(400, '内置提供方不允许修改类型');
  ctx.db
    .update(modelProviders)
    .set({
      name: input.name,
      type: input.type,
      baseUrl: input.baseUrl,
      defaultModel: input.defaultModel,
      cliPreset: input.type === 'local_cli' ? (input.cliPreset ?? (row.cliPreset || 'custom')) : '',
      ...(input.type === 'local_cli'
        ? input.cliArgs !== undefined
          ? { cliArgsJson: JSON.stringify(input.cliArgs) }
          : {}
        : { cliArgsJson: '[]' }),
      // apiKey 未提供时保持原值；提供空串表示清除
      ...(input.apiKey !== undefined ? { apiKeyEncrypted: ctx.secrets.encrypt(input.apiKey) } : {}),
      updatedAt: nowIso(),
    })
    .where(eq(modelProviders.id, id))
    .run();
  return toPublicProvider(ctx, getRow(ctx, id));
}

export function deleteProvider(ctx: AppContext, id: string): void {
  const row = getRow(ctx, id);
  if (row.isBuiltin) throw new HttpError(400, '内置 Mock Provider 不可删除');
  const usedByAgents = ctx.db.select({ id: agents.id, name: agents.name }).from(agents).where(eq(agents.providerId, id)).all();
  const usedByWorkflows = ctx.db
    .select({ id: workflows.id, name: workflows.name, graphJson: workflows.graphJson })
    .from(workflows)
    .all()
    .filter((w) => {
      const g = safeJsonParse<{ nodes?: { data?: { overrides?: { providerId?: string } } }[] }>(w.graphJson, {});
      return (g.nodes ?? []).some((n) => n.data?.overrides?.providerId === id);
    });
  if (usedByAgents.length || usedByWorkflows.length) {
    throw new HttpError(409, '该模型提供方仍被 Agent 或工作流节点引用，无法删除', 'provider_in_use', {
      agents: usedByAgents,
      workflows: usedByWorkflows.map((w) => ({ id: w.id, name: w.name })),
    });
  }
  ctx.db.delete(modelProviders).where(eq(modelProviders.id, id)).run();
}
