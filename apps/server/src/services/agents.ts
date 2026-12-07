import { asc, eq } from 'drizzle-orm';
import { AgentInputSchema, isAgentNode, type Agent, type AgentReference, type ToolName, type WorkflowGraph } from '@agentweave/shared';
import type { z } from 'zod';
import type { AppContext } from '../context';
import { agents, modelProviders, workflows } from '../db/schema';
import { HttpError, newId, nowIso, safeJsonParse } from '../util';

type AgentRow = typeof agents.$inferSelect;

export function rowToAgent(row: AgentRow): Agent {
  return {
    id: row.id,
    name: row.name,
    roleType: row.roleType,
    description: row.description,
    avatarColor: row.avatarColor,
    providerId: row.providerId,
    modelName: row.modelName,
    temperature: row.temperature,
    systemPrompt: row.systemPrompt,
    outputMode: row.outputMode,
    outputSchemaJson: row.outputSchemaJson,
    enabledTools: safeJsonParse<ToolName[]>(row.enabledToolsJson, []),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** 扫描全部工作流图，计算每个 Agent 被哪些工作流的哪些节点引用 */
export function computeAgentReferences(ctx: AppContext): Map<string, AgentReference[]> {
  const map = new Map<string, AgentReference[]>();
  const rows = ctx.db.select({ id: workflows.id, name: workflows.name, graphJson: workflows.graphJson }).from(workflows).all();
  for (const w of rows) {
    const graph = safeJsonParse<Partial<WorkflowGraph>>(w.graphJson, {});
    const perAgent = new Map<string, string[]>();
    for (const n of graph.nodes ?? []) {
      if (!isAgentNode(n) || !n.data?.agentId) continue;
      const arr = perAgent.get(n.data.agentId) ?? [];
      arr.push(n.id);
      perAgent.set(n.data.agentId, arr);
    }
    for (const [agentId, nodeIds] of perAgent) {
      const list = map.get(agentId) ?? [];
      list.push({ workflowId: w.id, workflowName: w.name, nodeIds });
      map.set(agentId, list);
    }
  }
  return map;
}

export function listAgents(ctx: AppContext, withRefs = true): Agent[] {
  const refs = withRefs ? computeAgentReferences(ctx) : null;
  return ctx.db
    .select()
    .from(agents)
    .orderBy(asc(agents.createdAt))
    .all()
    .map((r) => ({ ...rowToAgent(r), ...(refs ? { references: refs.get(r.id) ?? [] } : {}) }));
}

export function getAgent(ctx: AppContext, id: string): Agent | null {
  const row = ctx.db.select().from(agents).where(eq(agents.id, id)).get();
  return row ? rowToAgent(row) : null;
}

export function getAgentOrThrow(ctx: AppContext, id: string): Agent {
  const a = getAgent(ctx, id);
  if (!a) throw new HttpError(404, 'Agent 不存在');
  return { ...a, references: computeAgentReferences(ctx).get(id) ?? [] };
}

function assertProvider(ctx: AppContext, providerId: string) {
  const p = ctx.db.select({ id: modelProviders.id }).from(modelProviders).where(eq(modelProviders.id, providerId)).get();
  if (!p) throw new HttpError(400, '所选模型提供方不存在');
}

function assertJsonSchema(input: z.infer<typeof AgentInputSchema>) {
  if (input.outputMode === 'json' && input.outputSchemaJson.trim() === '') return; // 允许无 Schema 的自由 JSON
}

export function createAgent(ctx: AppContext, input: z.infer<typeof AgentInputSchema>, id?: string): Agent {
  assertProvider(ctx, input.providerId);
  assertJsonSchema(input);
  const ts = nowIso();
  const agentId = id ?? newId('agent');
  ctx.db
    .insert(agents)
    .values({
      id: agentId,
      name: input.name,
      roleType: input.roleType,
      description: input.description,
      avatarColor: input.avatarColor,
      providerId: input.providerId,
      modelName: input.modelName,
      temperature: input.temperature,
      systemPrompt: input.systemPrompt,
      outputMode: input.outputMode,
      outputSchemaJson: input.outputSchemaJson,
      enabledToolsJson: JSON.stringify([...new Set(input.enabledTools)]),
      createdAt: ts,
      updatedAt: ts,
    })
    .run();
  return getAgentOrThrow(ctx, agentId);
}

export function updateAgent(ctx: AppContext, id: string, input: z.infer<typeof AgentInputSchema>): Agent {
  const existing = getAgent(ctx, id);
  if (!existing) throw new HttpError(404, 'Agent 不存在');
  assertProvider(ctx, input.providerId);
  if (existing.roleType !== input.roleType) {
    const refs = computeAgentReferences(ctx).get(id) ?? [];
    if (refs.length) {
      throw new HttpError(409, '该 Agent 正被工作流引用，不能修改主/子角色类型', 'agent_in_use', { workflows: refs });
    }
  }
  ctx.db
    .update(agents)
    .set({
      name: input.name,
      roleType: input.roleType,
      description: input.description,
      avatarColor: input.avatarColor,
      providerId: input.providerId,
      modelName: input.modelName,
      temperature: input.temperature,
      systemPrompt: input.systemPrompt,
      outputMode: input.outputMode,
      outputSchemaJson: input.outputSchemaJson,
      enabledToolsJson: JSON.stringify([...new Set(input.enabledTools)]),
      updatedAt: nowIso(),
    })
    .where(eq(agents.id, id))
    .run();
  return getAgentOrThrow(ctx, id);
}

export function cloneAgent(ctx: AppContext, id: string): Agent {
  const a = getAgent(ctx, id);
  if (!a) throw new HttpError(404, 'Agent 不存在');
  return createAgent(ctx, {
    name: `${a.name}（副本）`.slice(0, 80),
    roleType: a.roleType,
    description: a.description,
    avatarColor: a.avatarColor,
    providerId: a.providerId,
    modelName: a.modelName,
    temperature: a.temperature,
    systemPrompt: a.systemPrompt,
    outputMode: a.outputMode,
    outputSchemaJson: a.outputSchemaJson,
    enabledTools: a.enabledTools,
  });
}

/** 带引用保护的删除：被工作流引用时返回 409 及受影响工作流列表 */
export function deleteAgent(ctx: AppContext, id: string): void {
  const a = getAgent(ctx, id);
  if (!a) throw new HttpError(404, 'Agent 不存在');
  const refs = computeAgentReferences(ctx).get(id) ?? [];
  if (refs.length > 0) {
    throw new HttpError(
      409,
      `Agent「${a.name}」正被 ${refs.length} 个工作流引用：${refs.map((r) => r.workflowName).join('、')}。请先调整这些工作流或将对应节点“解除联动”。`,
      'agent_in_use',
      { workflows: refs },
    );
  }
  ctx.db.delete(agents).where(eq(agents.id, id)).run();
}
