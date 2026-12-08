import { describe, expect, it } from 'vitest';
import {
  autoLayoutGraph,
  evaluateConditionRules,
  extractJsonFromText,
  extractTemplateRefs,
  getAncestors,
  jsonSchemaToZod,
  listJsonSchemaPaths,
  mergeAgentConfig,
  detachAgentNode,
  renderTemplate,
  topologicalSort,
  validateWithJsonSchema,
  validateWorkflowGraph,
  WorkflowGraphSchema,
  type Agent,
  type WorkflowGraph,
} from '../src/index';

function graph(partial: unknown): WorkflowGraph {
  return WorkflowGraphSchema.parse(partial);
}

const start = { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: '开始', fields: [{ name: 'topic', label: '主题', required: true }] } };
const end = (id = 'end', tpl = '{{w1.output}}') => ({ id, type: 'end', position: { x: 0, y: 0 }, data: { outputTemplate: tpl } });
const worker = (id: string, tpl = '{{start.topic}}') => ({
  id,
  type: 'worker_agent',
  position: { x: 0, y: 0 },
  data: { agentId: 'a_worker', promptTemplate: tpl },
});
const e = (source: string, target: string, sourceHandle?: string) => ({ id: `${source}-${sourceHandle ?? ''}-${target}`, source, target, sourceHandle });

describe('模板变量解析器', () => {
  it('解析三类变量与非法变量', () => {
    const refs = extractTemplateRefs('A {{start.topic}} B {{ w1.output }} C {{m1.json.a.b}} D {{bad}} E {{start.x.y}}');
    expect(refs.map((r) => r.kind)).toEqual(['start', 'output', 'json', 'invalid', 'invalid']);
    expect(refs[2]).toMatchObject({ nodeId: 'm1', path: ['a', 'b'] });
  });

  it('渲染：支持 JSON 路径、数组下标，缺失与跳过节点降级为空字符串', () => {
    const out = renderTemplate('{{start.topic}}|{{m1.json.route}}|{{m1.json.items.1}}|{{w1.output}}|{{skip.output}}|{{nope.output}}', {
      start: { topic: 'AI' },
      nodes: {
        m1: { output: '{}', json: { route: 'deep', items: ['x', 'y'] } },
        w1: { output: 'hello' },
        skip: { output: 'should-not-show', skipped: true },
      },
    });
    expect(out).toBe('AI|deep|y|hello||');
  });

  it('对象值以 JSON 字符串渲染', () => {
    expect(renderTemplate('{{m.json.obj}}', { start: {}, nodes: { m: { json: { obj: { a: 1 } } } } })).toContain('"a": 1');
  });
});

describe('Kahn DAG 校验器', () => {
  it('合法线性图通过校验并给出拓扑序', () => {
    const r = validateWorkflowGraph(graph({ nodes: [start, worker('w1'), end()], edges: [e('start', 'w1'), e('w1', 'end')] }));
    expect(r.valid).toBe(true);
    expect(r.order).toEqual(['start', 'w1', 'end']);
  });

  it('拦截有向环并指出成环节点', () => {
    const g = graph({
      nodes: [start, worker('w1'), worker('w2', '{{start.topic}}'), worker('w3'), end('end', '{{w3.output}}')],
      edges: [e('start', 'w1'), e('w1', 'w2'), e('w2', 'w3'), e('w3', 'w1'), e('w3', 'end')],
    });
    const r = validateWorkflowGraph(g);
    expect(r.valid).toBe(false);
    expect(r.cycleNodeIds.sort()).toEqual(['w1', 'w2', 'w3']);
    expect(r.issues.some((i) => i.code === 'cycle')).toBe(true);
  });

  it('topologicalSort 只报告真正在环上的节点（不含环下游）', () => {
    const r = topologicalSort(['a', 'b', 'c', 'd'], [
      { source: 'a', target: 'b' },
      { source: 'b', target: 'a' },
      { source: 'b', target: 'c' },
      { source: 'c', target: 'd' },
    ]);
    expect(r.cycleNodeIds.sort()).toEqual(['a', 'b']);
  });

  it('要求恰好 1 个开始节点、至少 1 个结束节点', () => {
    const r = validateWorkflowGraph(graph({ nodes: [worker('w1')], edges: [] }));
    const codes = r.issues.map((i) => i.code);
    expect(codes).toContain('start_count');
    expect(codes).toContain('end_count');
  });

  it('校验 agentId 有效性与角色类型', () => {
    const g = graph({ nodes: [start, worker('w1'), end()], edges: [e('start', 'w1'), e('w1', 'end')] });
    const missing = validateWorkflowGraph(g, { agents: new Map() });
    expect(missing.issues.map((i) => i.code)).toContain('agent_missing');
    const mismatch = validateWorkflowGraph(g, {
      agents: new Map([['a_worker', { id: 'a_worker', name: 'X', roleType: 'master', outputMode: 'text', providerId: 'p' }]]),
    });
    expect(mismatch.issues.map((i) => i.code)).toContain('agent_role_mismatch');
  });

  it('条件门控必须配置分支或 default 出边，且连线需绑定有效分支', () => {
    const gate = { id: 'g1', type: 'condition_gate', position: { x: 0, y: 0 }, data: { rules: [] } };
    const r = validateWorkflowGraph(graph({ nodes: [start, gate, worker('w1'), end()], edges: [e('start', 'g1'), e('g1', 'w1', 'nope'), e('w1', 'end')] }));
    const codes = r.issues.map((i) => i.code);
    expect(codes).toContain('gate_no_branch');
    expect(codes).toContain('invalid_branch_handle');
  });

  it('拦截悬空变量与非祖先变量', () => {
    const g = graph({
      nodes: [start, worker('w1', '{{w2.output}} {{ghost.output}} {{start.unknown}}'), worker('w2'), end('end', '{{w1.output}}{{w2.output}}')],
      edges: [e('start', 'w1'), e('start', 'w2'), e('w1', 'end'), e('w2', 'end')],
    });
    const r = validateWorkflowGraph(g);
    const msgs = r.issues.filter((i) => i.code === 'bad_variable').map((i) => i.message);
    expect(msgs.some((m) => m.includes('不是当前节点的上游祖先'))).toBe(true);
    expect(msgs.some((m) => m.includes('不存在的节点'))).toBe(true);
    expect(msgs.some((m) => m.includes('不存在的字段'))).toBe(true);
    expect(r.valid).toBe(false);
  });

  it('getAncestors 返回全部上游祖先', () => {
    const g = graph({ nodes: [start, worker('w1'), worker('w2'), end()], edges: [e('start', 'w1'), e('w1', 'w2'), e('w2', 'end')] });
    expect([...getAncestors(g, 'end')].sort()).toEqual(['start', 'w1', 'w2']);
  });
});

describe('条件门控规则', () => {
  it('按顺序命中首条规则，否则命中 default', () => {
    const rules = [
      { id: 'r1', label: '简单', expression: '{{m.json.c}}', operator: 'equals' as const, value: 'simple' },
      { id: 'r2', label: '深度', expression: '{{m.json.c}}', operator: 'regex' as const, value: '^de' },
    ];
    expect(evaluateConditionRules(rules, '默认', { start: {}, nodes: { m: { json: { c: 'deep' } } } }).matchedHandle).toBe('r2');
    expect(evaluateConditionRules(rules, '默认', { start: {}, nodes: { m: { json: { c: 'simple' } } } }).matchedHandle).toBe('r1');
    expect(evaluateConditionRules(rules, '默认', { start: {}, nodes: { m: { json: { c: 'x' } } } }).matchedHandle).toBe('default');
  });
});

describe('JSON Schema → Zod 结构化输出校验', () => {
  const schema = {
    type: 'object',
    properties: { complexity: { type: 'string', enum: ['simple', 'deep'] }, reasons: { type: 'array', items: { type: 'string' } } },
    required: ['complexity'],
  };
  it('合法 / 非法输出', () => {
    expect(validateWithJsonSchema({ complexity: 'deep', reasons: ['a'] }, schema).ok).toBe(true);
    expect(validateWithJsonSchema({ complexity: 'medium' }, schema).ok).toBe(false);
    expect(validateWithJsonSchema({}, schema).ok).toBe(false);
    expect(jsonSchemaToZod({ type: 'integer' }).safeParse(1.5).success).toBe(false);
  });
  it('列出可引用路径', () => {
    expect(listJsonSchemaPaths(schema)).toEqual(['complexity', 'reasons']);
  });
  it('从带代码块的文本中提取 JSON', () => {
    const r = extractJsonFromText('好的：\n```json\n{"a":1}\n```');
    expect(r.ok && r.value).toEqual({ a: 1 });
  });
});

describe('角色继承与局部覆写合并', () => {
  const agent: Agent = {
    id: 'a1',
    name: '研究员',
    roleType: 'worker',
    description: '',
    avatarColor: '#000000',
    providerId: 'p1',
    modelName: 'm-1',
    temperature: 0.3,
    systemPrompt: 'SYS',
    outputMode: 'text',
    outputSchemaJson: '',
    enabledTools: ['web_search'],
    createdAt: '',
    updatedAt: '',
  };
  it('覆写字段优先，其余继承', () => {
    const r = mergeAgentConfig(agent, { label: '', agentId: 'a1', overrides: { temperature: 1.2 }, promptTemplate: '' }, 'worker');
    expect(r.ok && r.config).toMatchObject({ temperature: 1.2, systemPrompt: 'SYS', overriddenFields: ['temperature'] });
  });
  it('解除联动后固化完整配置', () => {
    const d = detachAgentNode(agent, { label: '', agentId: 'a1', overrides: { modelName: 'm-2' }, promptTemplate: 'x' });
    expect(d.agentId).toBeNull();
    const r = mergeAgentConfig(null, d, 'worker');
    expect(r.ok && r.config).toMatchObject({ modelName: 'm-2', providerId: 'p1', enabledTools: ['web_search'] });
  });
});

describe('DAG 自动拓扑排版', () => {
  it('按最长路径分层并将并行节点垂直分开、end 推至最末列', () => {
    const pos = autoLayoutGraph(
      [
        { id: 'start', type: 'start', position: { x: 500, y: 500 } },
        { id: 'w1', type: 'worker_agent', position: { x: 0, y: 10 } },
        { id: 'w2', type: 'worker_agent', position: { x: 0, y: 20 } },
        { id: 'merge', type: 'master_agent', position: { x: 0, y: 0 } },
        { id: 'end', type: 'end', position: { x: 0, y: 0 } },
      ],
      [
        { id: 'e1', source: 'start', target: 'w1' },
        { id: 'e2', source: 'start', target: 'w2' },
        { id: 'e3', source: 'w1', target: 'merge' },
        { id: 'e4', source: 'w2', target: 'merge' },
        { id: 'e5', source: 'merge', target: 'end' },
      ],
    );
    const pStart = pos.get('start')!;
    const pW1 = pos.get('w1')!;
    const pW2 = pos.get('w2')!;
    const pMerge = pos.get('merge')!;
    const pEnd = pos.get('end')!;
    expect(pStart.x).toBeLessThan(pW1.x);
    expect(pW1.x).toBe(pW2.x);
    expect(pW1.y).not.toBe(pW2.y);
    expect(pMerge.x).toBeGreaterThan(pW1.x);
    expect(pEnd.x).toBeGreaterThan(pMerge.x);
    for (const p of pos.values()) {
      expect(p.y).toBeGreaterThanOrEqual(40);
    }
  });
});
