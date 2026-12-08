import { desc, eq } from 'drizzle-orm';
import {
  isAgentNode,
  validateWorkflowGraph,
  WorkflowGraphSchema,
  WorkflowInputSchema,
  type AgentLookupItem,
  type ExportedAgent,
  type GraphValidationResult,
  type ModelProviderPublic,
  type Workflow,
  type WorkflowExportBundle,
  type WorkflowGraph,
  type WorkflowImportResult,
  type WorkflowSummary,
} from '@agentweave/shared';
import type { z } from 'zod';
import type { AppContext } from '../context';
import { agents, workflows } from '../db/schema';
import { HttpError, newId, nowIso, safeJsonParse } from '../util';
import { createAgent, listAgents } from './agents';
import { listProviderIds, listProviders } from './providers';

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

/** 导出脱敏后的工作流 JSON 包（附带所引用角色，绝不含 API Key 或本机私有路径） */
export function exportWorkflowBundle(ctx: AppContext, workflowId: string): WorkflowExportBundle {
  const wf = getWorkflow(ctx, workflowId);
  const allAgents = new Map(listAgents(ctx, false).map((a) => [a.id, a]));
  const allProviders = new Map(listProviders(ctx).map((p) => [p.id, p]));

  const referencedIds = new Set<string>();
  const sanitizedNodes = wf.graph.nodes.map((node) => {
    if (!isAgentNode(node)) return structuredClone(node);
    const cloned = structuredClone(node);
    if (cloned.data.agentId) {
      referencedIds.add(cloned.data.agentId);
    }
    // 剥离本机私有 providerId 覆写，避免跨设备导出泄漏或指向失效 ID
    if (cloned.data.overrides && 'providerId' in cloned.data.overrides) {
      delete cloned.data.overrides.providerId;
    }
    return cloned;
  });

  const exportedAgents: ExportedAgent[] = [];
  for (const agentId of referencedIds) {
    const a = allAgents.get(agentId);
    if (!a) continue;
    const prov = allProviders.get(a.providerId);
    exportedAgents.push({
      id: a.id,
      name: a.name,
      roleType: a.roleType,
      description: a.description,
      avatarColor: a.avatarColor,
      modelName: a.modelName,
      temperature: a.temperature,
      systemPrompt: a.systemPrompt,
      outputMode: a.outputMode,
      outputSchemaJson: a.outputSchemaJson,
      enabledTools: [...a.enabledTools],
      ...(prov
        ? {
            providerHint: {
              type: prov.type,
              name: prov.name,
              defaultModel: prov.defaultModel,
              cliPreset: prov.cliPreset,
            },
          }
        : {}),
    });
  }

  return {
    schema: 'agentweave.workflow.v1',
    exportedAt: nowIso(),
    workflow: {
      name: wf.name,
      description: wf.description,
      graph: {
        nodes: sanitizedNodes,
        edges: structuredClone(wf.graph.edges),
        viewport: { ...wf.graph.viewport },
      },
    },
    agents: exportedAgents,
  };
}

function pickLocalProvider(
  hint: ExportedAgent['providerHint'],
  providers: ModelProviderPublic[],
): { provider: ModelProviderPublic; matched: boolean } {
  const fallback = providers.find((p) => p.id === 'prov_mock') ?? providers[0];
  if (!fallback) {
    throw new HttpError(500, '本机未配置任何模型提供方，无法导入工作流');
  }
  if (!hint) return { provider: fallback, matched: true };

  if (hint.type === 'local_cli' && hint.cliPreset) {
    const cliExact = providers.find((p) => p.type === 'local_cli' && p.cliPreset === hint.cliPreset);
    if (cliExact) return { provider: cliExact, matched: true };
  }
  const sameTypeAndName = providers.find((p) => p.type === hint.type && p.name === hint.name);
  if (sameTypeAndName) return { provider: sameTypeAndName, matched: true };

  const sameType = providers.find((p) => p.type === hint.type);
  if (sameType) return { provider: sameType, matched: true };

  return { provider: fallback, matched: false };
}

/** 导入脱敏工作流包：自动匹配本机 Provider、复用或创建角色，并重写图中的 agentId 引用 */
export function importWorkflowBundle(ctx: AppContext, bundle: WorkflowExportBundle): WorkflowImportResult {
  const localProviders = listProviders(ctx);
  const localProviderIds = new Set(localProviders.map((p) => p.id));
  const fallbackProvider = localProviders.find((p) => p.id === 'prov_mock') ?? localProviders[0];
  if (!fallbackProvider) {
    throw new HttpError(500, '本机未配置任何模型提供方，无法导入工作流');
  }

  const existingAgents = listAgents(ctx, false);
  const warnings: string[] = [];
  const agentIdMap = new Map<string, string>();
  let createdAgents = 0;
  let reusedAgents = 0;

  for (const ea of bundle.agents) {
    const exactMatch = existingAgents.find(
      (a) =>
        a.name === ea.name &&
        a.roleType === ea.roleType &&
        a.systemPrompt === ea.systemPrompt &&
        a.outputMode === ea.outputMode,
    );
    if (exactMatch) {
      agentIdMap.set(ea.id, exactMatch.id);
      reusedAgents++;
      continue;
    }

    const { provider, matched } = pickLocalProvider(ea.providerHint, localProviders);
    if (!matched && ea.providerHint) {
      warnings.push(
        `角色「${ea.name}」原使用 ${ea.providerHint.type}（${ea.providerHint.name || '未命名'}），本机未找到同类提供方，已自动回退到「${provider.name}」`,
      );
    }

    const nameTaken = existingAgents.some((a) => a.name === ea.name);
    const newName = nameTaken ? `${ea.name}（导入）`.slice(0, 80) : ea.name;
    const created = createAgent(ctx, {
      name: newName,
      roleType: ea.roleType,
      description: ea.description,
      avatarColor: ea.avatarColor,
      providerId: provider.id,
      modelName: matched ? ea.modelName : provider.defaultModel,
      temperature: ea.temperature,
      systemPrompt: ea.systemPrompt,
      outputMode: ea.outputMode,
      outputSchemaJson: ea.outputSchemaJson,
      enabledTools: ea.enabledTools,
    });
    existingAgents.push(created);
    agentIdMap.set(ea.id, created.id);
    createdAgents++;
  }

  const localAgentIds = new Set(existingAgents.map((a) => a.id));
  const remappedNodes = bundle.workflow.graph.nodes.map((node) => {
    if (!isAgentNode(node)) return structuredClone(node);
    const cloned = structuredClone(node);
    const overrides = { ...cloned.data.overrides };

    if (cloned.data.agentId) {
      const mapped = agentIdMap.get(cloned.data.agentId);
      if (mapped) {
        cloned.data.agentId = mapped;
      } else if (!localAgentIds.has(cloned.data.agentId)) {
        warnings.push(`节点「${cloned.data.label || cloned.id}」引用的角色未包含在导入包中，已转为独立节点并使用「${fallbackProvider.name}」`);
        cloned.data.agentId = null;
        overrides.providerId = fallbackProvider.id;
        overrides.modelName = overrides.modelName || fallbackProvider.defaultModel;
      }
    }

    // 校验节点覆写的 providerId 是否存在于本机
    if (overrides.providerId && !localProviderIds.has(overrides.providerId)) {
      if (cloned.data.agentId) {
        delete overrides.providerId;
      } else {
        overrides.providerId = fallbackProvider.id;
        warnings.push(`独立节点「${cloned.data.label || cloned.id}」的模型提供方已回退为「${fallbackProvider.name}」`);
      }
    } else if (!cloned.data.agentId && !overrides.providerId) {
      overrides.providerId = fallbackProvider.id;
      overrides.modelName = overrides.modelName || fallbackProvider.defaultModel;
      warnings.push(`独立节点「${cloned.data.label || cloned.id}」已绑定到「${fallbackProvider.name}」`);
    }

    cloned.data.overrides = overrides;
    return cloned;
  });

  const existingWorkflows = listWorkflows(ctx);
  const nameExists = existingWorkflows.some((w) => w.name === bundle.workflow.name);
  const wfName = nameExists ? `${bundle.workflow.name}（导入）`.slice(0, 120) : bundle.workflow.name;

  const workflow = createWorkflow(ctx, {
    name: wfName,
    description: bundle.workflow.description,
    graph: {
      nodes: remappedNodes,
      edges: structuredClone(bundle.workflow.graph.edges),
      viewport: { ...bundle.workflow.graph.viewport },
    },
  });

  return { workflow, createdAgents, reusedAgents, warnings };
}
