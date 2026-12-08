import { and, desc, eq, inArray } from 'drizzle-orm';
import {
  WorkflowGraphSchema,
  type AgentSnapshot,
  type CliSessionInfo,
  type NodeExecution,
  type NodeStatus,
  type RunDetail,
  type RunStatus,
  type ToolCallTrace,
  type WorkflowGraph,
  type WorkflowRun,
} from '@agentweave/shared';
import type { AppContext } from '../context';
import { nodeExecutions, workflowRuns } from '../db/schema';
import { HttpError, newId, nowIso, safeJsonParse } from '../util';

type RunRow = typeof workflowRuns.$inferSelect;
type NodeRow = typeof nodeExecutions.$inferSelect;

function rowToRun(row: RunRow): WorkflowRun {
  return {
    id: row.id,
    workflowId: row.workflowId,
    workflowNameSnapshot: row.workflowNameSnapshot,
    status: row.status,
    input: safeJsonParse<Record<string, string>>(row.inputJson, {}),
    finalOutput: row.finalOutput,
    totalPromptTokens: row.totalPromptTokens,
    totalCompletionTokens: row.totalCompletionTokens,
    durationMs: row.durationMs,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt,
    finishedAt: row.finishedAt,
  };
}

function rowToNode(row: NodeRow): NodeExecution {
  return {
    id: row.id,
    runId: row.runId,
    nodeId: row.nodeId,
    nodeType: row.nodeType,
    nodeLabel: row.nodeLabel,
    agentSnapshot: safeJsonParse<AgentSnapshot | null>(row.agentSnapshotJson, null),
    status: row.status,
    resolvedPrompt: row.resolvedPrompt,
    outputText: row.outputText,
    outputJson: safeJsonParse<unknown>(row.outputJson, null),
    toolCalls: safeJsonParse<ToolCallTrace[]>(row.toolCallsJson, []),
    cliSession: safeJsonParse<CliSessionInfo | null>(row.cliSessionJson, null),
    stderrLog: row.stderrLog,
    promptTokens: row.promptTokens,
    completionTokens: row.completionTokens,
    durationMs: row.durationMs,
    errorMessage: row.errorMessage,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
  };
}

export function createRunRecord(
  ctx: AppContext,
  params: { workflowId: string; workflowName: string; graph: WorkflowGraph; input: Record<string, string> },
): string {
  const runId = newId('run');
  const ts = nowIso();
  const tx = ctx.sqlite.transaction(() => {
    ctx.db
      .insert(workflowRuns)
      .values({
        id: runId,
        workflowId: params.workflowId,
        workflowNameSnapshot: params.workflowName,
        graphSnapshotJson: JSON.stringify(params.graph),
        status: 'running',
        inputJson: JSON.stringify(params.input),
        createdAt: ts,
      })
      .run();
    for (const n of params.graph.nodes) {
      ctx.db
        .insert(nodeExecutions)
        .values({
          id: newId('ne'),
          runId,
          nodeId: n.id,
          nodeType: n.type,
          nodeLabel: ('label' in n.data && n.data.label) || n.id,
          status: 'pending',
        })
        .run();
    }
  });
  tx();
  return runId;
}

export interface NodeExecutionPatch {
  status?: NodeStatus;
  agentSnapshot?: AgentSnapshot | null;
  resolvedPrompt?: string;
  outputText?: string;
  outputJson?: unknown;
  toolCalls?: ToolCallTrace[];
  cliSession?: CliSessionInfo | null;
  stderrLog?: string;
  promptTokens?: number;
  completionTokens?: number;
  durationMs?: number;
  errorMessage?: string | null;
  startedAt?: string;
  finishedAt?: string;
}

export function updateNodeExecution(ctx: AppContext, runId: string, nodeId: string, p: NodeExecutionPatch): void {
  const set: Partial<typeof nodeExecutions.$inferInsert> = {};
  if (p.status !== undefined) set.status = p.status;
  if (p.agentSnapshot !== undefined) set.agentSnapshotJson = p.agentSnapshot ? JSON.stringify(p.agentSnapshot) : null;
  if (p.resolvedPrompt !== undefined) set.resolvedPrompt = p.resolvedPrompt;
  if (p.outputText !== undefined) set.outputText = p.outputText;
  if (p.outputJson !== undefined) set.outputJson = p.outputJson === null ? null : JSON.stringify(p.outputJson);
  if (p.toolCalls !== undefined) set.toolCallsJson = JSON.stringify(p.toolCalls);
  if (p.cliSession !== undefined) set.cliSessionJson = p.cliSession ? JSON.stringify(p.cliSession) : null;
  if (p.stderrLog !== undefined) set.stderrLog = p.stderrLog;
  if (p.promptTokens !== undefined) set.promptTokens = p.promptTokens;
  if (p.completionTokens !== undefined) set.completionTokens = p.completionTokens;
  if (p.durationMs !== undefined) set.durationMs = p.durationMs;
  if (p.errorMessage !== undefined) set.errorMessage = p.errorMessage;
  if (p.startedAt !== undefined) set.startedAt = p.startedAt;
  if (p.finishedAt !== undefined) set.finishedAt = p.finishedAt;
  if (Object.keys(set).length === 0) return;
  ctx.db
    .update(nodeExecutions)
    .set(set)
    .where(and(eq(nodeExecutions.runId, runId), eq(nodeExecutions.nodeId, nodeId)))
    .run();
}

export function finishRunRecord(
  ctx: AppContext,
  runId: string,
  p: { status: RunStatus; finalOutput?: string; promptTokens: number; completionTokens: number; durationMs: number; errorMessage?: string | null },
): void {
  ctx.db
    .update(workflowRuns)
    .set({
      status: p.status,
      finalOutput: p.finalOutput ?? '',
      totalPromptTokens: p.promptTokens,
      totalCompletionTokens: p.completionTokens,
      durationMs: p.durationMs,
      errorMessage: p.errorMessage ?? null,
      finishedAt: nowIso(),
    })
    .where(eq(workflowRuns.id, runId))
    .run();
}

export function listRuns(ctx: AppContext, opts: { workflowId?: string; limit?: number } = {}): WorkflowRun[] {
  const q = ctx.db.select().from(workflowRuns);
  const rows = (opts.workflowId ? q.where(eq(workflowRuns.workflowId, opts.workflowId)) : q)
    .orderBy(desc(workflowRuns.createdAt))
    .limit(Math.min(Math.max(opts.limit ?? 100, 1), 500))
    .all();
  return rows.map(rowToRun);
}

export function getRunDetail(ctx: AppContext, runId: string): RunDetail {
  const row = ctx.db.select().from(workflowRuns).where(eq(workflowRuns.id, runId)).get();
  if (!row) throw new HttpError(404, '运行记录不存在');
  const nodes = ctx.db.select().from(nodeExecutions).where(eq(nodeExecutions.runId, runId)).all().map(rowToNode);
  const g = WorkflowGraphSchema.safeParse(safeJsonParse<unknown>(row.graphSnapshotJson, null));
  return { ...rowToRun(row), graph: g.success ? g.data : null, nodes };
}

export function deleteRun(ctx: AppContext, runId: string): void {
  const row = ctx.db.select({ id: workflowRuns.id }).from(workflowRuns).where(eq(workflowRuns.id, runId)).get();
  if (!row) throw new HttpError(404, '运行记录不存在');
  ctx.db.delete(nodeExecutions).where(eq(nodeExecutions.runId, runId)).run();
  ctx.db.delete(workflowRuns).where(eq(workflowRuns.id, runId)).run();
}

/** 服务启动时把上次异常退出遗留的 running 记录标记为失败 */
export function recoverStaleRuns(ctx: AppContext): number {
  const stale = ctx.db.select({ id: workflowRuns.id }).from(workflowRuns).where(eq(workflowRuns.status, 'running')).all();
  if (!stale.length) return 0;
  const ids = stale.map((s) => s.id);
  ctx.db
    .update(workflowRuns)
    .set({ status: 'failed', errorMessage: '本地服务重启，运行被中断', finishedAt: nowIso() })
    .where(inArray(workflowRuns.id, ids))
    .run();
  ctx.db
    .update(nodeExecutions)
    .set({ status: 'cancelled' })
    .where(and(inArray(nodeExecutions.runId, ids), inArray(nodeExecutions.status, ['pending', 'running'])))
    .run();
  return ids.length;
}
