import type { Agent, WorkflowEdge, WorkflowGraph, WorkflowNode } from './schemas';
import { DEFAULT_BRANCH_HANDLE, isAgentNode } from './schemas';
import { extractTemplateRefs, type TemplateRef } from './template';

export interface ValidationIssue {
  level: 'error' | 'warning';
  code: string;
  message: string;
  nodeId?: string;
  edgeId?: string;
}

export interface GraphValidationResult {
  valid: boolean;
  issues: ValidationIssue[];
  /** Kahn 拓扑序（有环时仅包含可排序部分） */
  order: string[];
  /** 处于环中的节点 */
  cycleNodeIds: string[];
}

export type AgentLookupItem = Pick<Agent, 'id' | 'name' | 'roleType' | 'outputMode' | 'providerId'>;

export interface ValidateOptions {
  /** 提供时校验 agentId 是否有效 */
  agents?: Map<string, AgentLookupItem>;
  /** 提供时校验 providerId 是否有效 */
  providerIds?: Set<string>;
}

export interface Adjacency {
  incoming: Map<string, WorkflowEdge[]>;
  outgoing: Map<string, WorkflowEdge[]>;
}

export function buildAdjacency(nodes: Pick<WorkflowNode, 'id'>[], edges: WorkflowEdge[]): Adjacency {
  const incoming = new Map<string, WorkflowEdge[]>();
  const outgoing = new Map<string, WorkflowEdge[]>();
  for (const n of nodes) {
    incoming.set(n.id, []);
    outgoing.set(n.id, []);
  }
  for (const e of edges) {
    if (!incoming.has(e.target) || !outgoing.has(e.source)) continue;
    incoming.get(e.target)!.push(e);
    outgoing.get(e.source)!.push(e);
  }
  return { incoming, outgoing };
}

/** Kahn 算法拓扑排序；返回排序结果与成环节点 */
export function topologicalSort(nodeIds: string[], edges: Pick<WorkflowEdge, 'source' | 'target'>[]): { order: string[]; cycleNodeIds: string[] } {
  const ids = new Set(nodeIds);
  const indeg = new Map<string, number>();
  const out = new Map<string, string[]>();
  for (const id of nodeIds) {
    indeg.set(id, 0);
    out.set(id, []);
  }
  for (const e of edges) {
    if (!ids.has(e.source) || !ids.has(e.target)) continue;
    indeg.set(e.target, (indeg.get(e.target) ?? 0) + 1);
    out.get(e.source)!.push(e.target);
  }
  const queue = nodeIds.filter((id) => indeg.get(id) === 0);
  const order: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    order.push(id);
    for (const t of out.get(id) ?? []) {
      const d = (indeg.get(t) ?? 0) - 1;
      indeg.set(t, d);
      if (d === 0) queue.push(t);
    }
  }
  const sorted = new Set(order);
  const remaining = nodeIds.filter((id) => !sorted.has(id));
  // 剩余节点中可能包含“环的下游”节点：只保留真正处于环上的节点（可从自身出发回到自身）
  const remainingSet = new Set(remaining);
  const cycleNodeIds = remaining.filter((start) => {
    const stack = [...(out.get(start) ?? [])].filter((t) => remainingSet.has(t));
    const seen = new Set<string>();
    while (stack.length) {
      const cur = stack.pop()!;
      if (cur === start) return true;
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const t of out.get(cur) ?? []) if (remainingSet.has(t)) stack.push(t);
    }
    return false;
  });
  return { order, cycleNodeIds };
}

/** 计算某节点的全部祖先节点 */
export function getAncestors(graph: Pick<WorkflowGraph, 'nodes' | 'edges'>, nodeId: string): Set<string> {
  const incoming = new Map<string, string[]>();
  for (const e of graph.edges) {
    const arr = incoming.get(e.target) ?? [];
    arr.push(e.source);
    incoming.set(e.target, arr);
  }
  const result = new Set<string>();
  const stack = [...(incoming.get(nodeId) ?? [])];
  while (stack.length) {
    const cur = stack.pop()!;
    if (result.has(cur) || cur === nodeId) continue;
    result.add(cur);
    for (const p of incoming.get(cur) ?? []) stack.push(p);
  }
  return result;
}

/** 收集节点中所有含模板变量的文本 */
export function collectNodeTemplates(node: WorkflowNode): { field: string; template: string }[] {
  switch (node.type) {
    case 'master_agent':
    case 'worker_agent':
      return [{ field: 'promptTemplate', template: node.data.promptTemplate }];
    case 'condition_gate':
      return node.data.rules.map((r) => ({ field: `rules.${r.id}.expression`, template: r.expression }));
    case 'end':
      return [{ field: 'outputTemplate', template: node.data.outputTemplate }];
    default:
      return [];
  }
}

const NODE_TYPE_LABEL: Record<WorkflowNode['type'], string> = {
  start: '开始',
  master_agent: '主 Agent',
  worker_agent: '子 Agent',
  condition_gate: '条件门控',
  end: '结束',
};

export function nodeDisplayName(node: WorkflowNode): string {
  const label = 'label' in node.data && node.data.label ? node.data.label : NODE_TYPE_LABEL[node.type];
  return `${label}（${node.id}）`;
}

/** 校验单个变量引用是否合法 */
export function checkTemplateRef(
  ref: TemplateRef,
  ctx: { nodesById: Map<string, WorkflowNode>; ancestors: Set<string>; startFields: Set<string>; selfId: string },
): string | null {
  switch (ref.kind) {
    case 'invalid':
      return `变量 {{${ref.raw}}} 格式非法：${ref.reason}`;
    case 'start':
      return ctx.startFields.has(ref.field) ? null : `变量 {{${ref.raw}}} 引用了开始节点中不存在的字段 "${ref.field}"`;
    case 'output':
    case 'json': {
      if (!ctx.nodesById.has(ref.nodeId)) return `变量 {{${ref.raw}}} 引用了不存在的节点 "${ref.nodeId}"`;
      if (ref.nodeId === ctx.selfId) return `变量 {{${ref.raw}}} 不能引用节点自身`;
      if (!ctx.ancestors.has(ref.nodeId)) return `变量 {{${ref.raw}}} 引用的节点 "${ref.nodeId}" 不是当前节点的上游祖先`;
      return null;
    }
  }
}

/** 静态拓扑与配置校验（前后端共用） */
export function validateWorkflowGraph(graph: Pick<WorkflowGraph, 'nodes' | 'edges'>, opts: ValidateOptions = {}): GraphValidationResult {
  const issues: ValidationIssue[] = [];
  const err = (code: string, message: string, extra: Partial<ValidationIssue> = {}) => issues.push({ level: 'error', code, message, ...extra });
  const warn = (code: string, message: string, extra: Partial<ValidationIssue> = {}) => issues.push({ level: 'warning', code, message, ...extra });

  const nodesById = new Map<string, WorkflowNode>();
  for (const n of graph.nodes) {
    if (nodesById.has(n.id)) err('duplicate_node_id', `节点 ID "${n.id}" 重复`, { nodeId: n.id });
    nodesById.set(n.id, n);
  }

  // 节点数量约束
  const starts = graph.nodes.filter((n) => n.type === 'start');
  const ends = graph.nodes.filter((n) => n.type === 'end');
  if (starts.length !== 1) err('start_count', `工作流必须恰好包含 1 个开始节点（当前 ${starts.length} 个）`);
  if (ends.length < 1) err('end_count', '工作流至少需要 1 个结束节点');
  for (const n of graph.nodes) {
    if (n.id === 'start' && n.type !== 'start') err('reserved_id', '节点 ID "start" 为开始节点保留关键字', { nodeId: n.id });
  }

  // 边合法性
  const validEdges: WorkflowEdge[] = [];
  const edgeKeys = new Set<string>();
  for (const e of graph.edges) {
    const s = nodesById.get(e.source);
    const t = nodesById.get(e.target);
    if (!s || !t) {
      err('dangling_edge', `连线 ${e.id} 指向不存在的节点`, { edgeId: e.id });
      continue;
    }
    if (e.source === e.target) {
      err('self_loop', `节点 ${nodeDisplayName(s)} 存在自环连线`, { edgeId: e.id, nodeId: s.id });
      continue;
    }
    const key = `${e.source}|${e.sourceHandle ?? ''}|${e.target}`;
    if (edgeKeys.has(key)) warn('duplicate_edge', `存在重复连线 ${nodeDisplayName(s)} → ${nodeDisplayName(t)}`, { edgeId: e.id });
    edgeKeys.add(key);
    if (s.type === 'condition_gate') {
      const handles = new Set([...s.data.rules.map((r) => r.id), DEFAULT_BRANCH_HANDLE]);
      if (!e.sourceHandle || !handles.has(e.sourceHandle)) {
        err('invalid_branch_handle', `条件门控 ${nodeDisplayName(s)} 的连线未绑定到有效分支`, { edgeId: e.id, nodeId: s.id });
      }
    }
    validEdges.push(e);
  }

  const adj = buildAdjacency(graph.nodes, validEdges);

  // 有向环检测
  const { order, cycleNodeIds } = topologicalSort(
    graph.nodes.map((n) => n.id),
    validEdges,
  );
  if (cycleNodeIds.length > 0) {
    err('cycle', `检测到有向环，成环节点：${cycleNodeIds.map((id) => nodeDisplayName(nodesById.get(id)!)).join('、')}`);
    for (const id of cycleNodeIds) err('cycle_node', `节点 ${nodeDisplayName(nodesById.get(id)!)} 处于有向环中`, { nodeId: id });
  }

  const startFields = new Set<string>(starts[0]?.data.fields.map((f) => f.name) ?? []);
  const reachable = new Set<string>();
  if (starts[0]) {
    const stack = [starts[0].id];
    while (stack.length) {
      const cur = stack.pop()!;
      if (reachable.has(cur)) continue;
      reachable.add(cur);
      for (const e of adj.outgoing.get(cur) ?? []) stack.push(e.target);
    }
  }

  for (const node of graph.nodes) {
    const name = nodeDisplayName(node);
    const inc = adj.incoming.get(node.id) ?? [];
    const out = adj.outgoing.get(node.id) ?? [];

    if (node.type === 'start') {
      if (inc.length > 0) err('start_incoming', '开始节点不能有入边', { nodeId: node.id });
      if (out.length === 0) err('start_no_outgoing', '开始节点尚未连接任何下游节点', { nodeId: node.id });
      const seen = new Set<string>();
      for (const f of node.data.fields) {
        if (seen.has(f.name)) err('duplicate_field', `开始节点字段名 "${f.name}" 重复`, { nodeId: node.id });
        seen.add(f.name);
      }
      continue;
    }

    if (inc.length === 0) err('no_incoming', `节点 ${name} 没有任何上游连线`, { nodeId: node.id });
    else if (starts[0] && !reachable.has(node.id)) err('unreachable', `节点 ${name} 无法从开始节点到达`, { nodeId: node.id });

    if (node.type === 'end') {
      if (out.length > 0) err('end_outgoing', `结束节点 ${name} 不能有出边`, { nodeId: node.id });
    } else if (out.length === 0) {
      warn('dead_end', `节点 ${name} 没有下游连线，其输出不会流向结束节点`, { nodeId: node.id });
    }

    if (isAgentNode(node)) {
      const expectRole = node.type === 'master_agent' ? 'master' : 'worker';
      if (node.data.agentId) {
        if (opts.agents) {
          const a = opts.agents.get(node.data.agentId);
          if (!a) err('agent_missing', `节点 ${name} 引用的 Agent 不存在或已删除`, { nodeId: node.id });
          else if (a.roleType !== expectRole) {
            err('agent_role_mismatch', `节点 ${name} 需要引用${expectRole === 'master' ? '主' : '子'} Agent，但「${a.name}」不是`, { nodeId: node.id });
          }
        }
      } else if (!node.data.overrides.providerId) {
        err('detached_incomplete', `节点 ${name} 已解除联动但缺少模型提供方配置`, { nodeId: node.id });
      }
      const pid = node.data.overrides.providerId;
      if (pid && opts.providerIds && !opts.providerIds.has(pid)) {
        err('provider_missing', `节点 ${name} 覆写的模型提供方不存在`, { nodeId: node.id });
      }
      if (!node.data.promptTemplate.trim()) warn('empty_prompt', `节点 ${name} 的用户提示词模板为空`, { nodeId: node.id });
    }

    if (node.type === 'condition_gate') {
      const hasDefaultEdge = out.some((e) => e.sourceHandle === DEFAULT_BRANCH_HANDLE);
      if (node.data.rules.length === 0 && !hasDefaultEdge) {
        err('gate_no_branch', `条件门控 ${name} 至少需要 1 条分支规则或 default 出边`, { nodeId: node.id });
      }
      const ruleIds = new Set<string>();
      for (const r of node.data.rules) {
        if (ruleIds.has(r.id)) err('gate_duplicate_rule', `条件门控 ${name} 的分支 ID "${r.id}" 重复`, { nodeId: node.id });
        ruleIds.add(r.id);
        if (r.id === DEFAULT_BRANCH_HANDLE) err('gate_reserved_rule', `分支 ID "default" 为兜底分支保留`, { nodeId: node.id });
        if (!r.expression.trim()) err('gate_empty_expression', `条件门控 ${name} 的分支「${r.label || r.id}」未配置判断表达式`, { nodeId: node.id });
        if (r.operator === 'regex') {
          try {
            new RegExp(r.value);
          } catch {
            err('gate_bad_regex', `条件门控 ${name} 的分支「${r.label || r.id}」正则表达式非法`, { nodeId: node.id });
          }
        }
      }
      if (out.length === 0) err('gate_no_outgoing', `条件门控 ${name} 没有任何出边`, { nodeId: node.id });
    }

    // 模板变量：仅允许引用合法祖先
    const templates = collectNodeTemplates(node);
    if (templates.length) {
      const ancestors = getAncestors({ nodes: graph.nodes, edges: validEdges }, node.id);
      for (const { field, template } of templates) {
        for (const ref of extractTemplateRefs(template)) {
          const problem = checkTemplateRef(ref, { nodesById, ancestors, startFields, selfId: node.id });
          if (problem) {
            err('bad_variable', `节点 ${name} 的 ${field}：${problem}`, { nodeId: node.id });
            continue;
          }
          if (ref.kind === 'json' && opts.agents) {
            const target = nodesById.get(ref.nodeId);
            if (target && isAgentNode(target)) {
              const mode = target.data.overrides.outputMode ?? (target.data.agentId ? opts.agents.get(target.data.agentId)?.outputMode : 'text');
              if (mode === 'text') warn('json_ref_text_node', `节点 ${name} 引用了文本模式节点 "${ref.nodeId}" 的 JSON 字段`, { nodeId: node.id });
            }
          }
        }
      }
    }
  }

  return { valid: !issues.some((i) => i.level === 'error'), issues, order, cycleNodeIds };
}
