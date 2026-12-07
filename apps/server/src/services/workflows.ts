import { desc, eq } from 'drizzle-orm';
import {
  validateWorkflowGraph,
  WorkflowGraphSchema,
  WorkflowInputSchema,
  type AgentLookupItem,
  type GraphValidationResult,
  type Workflow,
  type WorkflowGraph,
  type WorkflowSummary,
} from '@agentweave/shared';
import type { z } from 'zod';
import type { AppContext } from '../context';
import { agents, workflows } from '../db/schema';
import { HttpError, newId, nowIso, safeJsonParse } from '../util';
import { listProviderIds } from './providers';

type WorkflowRow = typeof workflows.$inferSelect;

function parseGraph(json: string): WorkflowGraph {
  const parsed = WorkflowGraphSchema.safeParse(safeJsonParse<unknown>(json, {}));
  return parsed.success ? parsed.data : { nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } };
}

function toSummary(row: WorkflowRow, graph?: WorkflowGraph): WorkflowSummary {
  const g = graph ?? parseGraph(row.graphJson);
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    isPreset: row.isPreset,
    nodeCount: g.nodes.length,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function listWorkflows(ctx: AppContext): WorkflowSummary[] {
  return ctx.db
    .select()
    .from(workflows)
    .orderBy(desc(workflows.isPreset), desc(workflows.updatedAt))
    .all()
    .map((r) => toSummary(r));
}

export function getWorkflow(ctx: AppContext, id: string): Workflow {
  const row = ctx.db.select().from(workflows).where(eq(workflows.id, id)).get();
  if (!row) throw new HttpError(404, '工作流不存在');
  const graph = parseGraph(row.graphJson);
  return { ...toSummary(row, graph), graph };
}

export function createWorkflow(ctx: AppContext, input: z.infer<typeof WorkflowInputSchema>, opts: { id?: string; preset?: boolean } = {}): Workflow {
  const ts = nowIso();
  const id = opts.id ?? newId('wf');
  ctx.db
    .insert(workflows)
    .values({
      id,
      name: input.name,
      description: input.description,
      graphJson: JSON.stringify(input.graph),
      isPreset: opts.preset ?? false,
      createdAt: ts,
      updatedAt: ts,
    })
    .run();
  return getWorkflow(ctx, id);
}

export function updateWorkflow(ctx: AppContext, id: string, input: z.infer<typeof WorkflowInputSchema>): Workflow {
  getWorkflow(ctx, id);
  ctx.db
    .update(workflows)
    .set({ name: input.name, description: input.description, graphJson: JSON.stringify(input.graph), updatedAt: nowIso() })
    .where(eq(workflows.id, id))
    .run();
  return getWorkflow(ctx, id);
}

export function deleteWorkflow(ctx: AppContext, id: string): void {
  getWorkflow(ctx, id);
  ctx.db.delete(workflows).where(eq(workflows.id, id)).run();
}

export function duplicateWorkflow(ctx: AppContext, id: string): Workflow {
  const wf = getWorkflow(ctx, id);
  return createWorkflow(ctx, { name: `${wf.name}（副本）`.slice(0, 120), description: wf.description, graph: wf.graph });
}

export function agentLookup(ctx: AppContext): Map<string, AgentLookupItem> {
  return new Map(
    ctx.db
      .select({ id: agents.id, name: agents.name, roleType: agents.roleType, outputMode: agents.outputMode, providerId: agents.providerId })
      .from(agents)
      .all()
      .map((a) => [a.id, a]),
  );
}

/** 结合数据库中的 Agent / Provider 做完整静态校验 */
export function validateGraphWithDb(ctx: AppContext, graph: WorkflowGraph): GraphValidationResult {
  return validateWorkflowGraph(graph, { agents: agentLookup(ctx), providerIds: listProviderIds(ctx) });
}
