import { afterEach, describe, expect, it } from 'vitest';
import type { WorkflowGraph } from '@agentweave/shared';
import { MOCK_PROVIDER_ID } from '../src/db/seed';
import { sleep, ToolError, type LlmAdapter, type LlmRequest } from '../src/engine/types';
import { createAgent } from '../src/services/agents';
import { updateSettings } from '../src/services/settings';
import { createWorkflow } from '../src/services/workflows';
import { HttpError } from '../src/util';
import { makeTestEnv, type TestEnv } from './helpers';

const envs: TestEnv[] = [];
function setup(opts?: Parameters<typeof makeTestEnv>[0]) {
  const env = makeTestEnv(opts);
  envs.push(env);
  return env;
}

afterEach(() => {
  while (envs.length) envs.pop()?.cleanup();
});

function makeAdapter(fn: (req: LlmRequest) => Promise<string>): LlmAdapter {
  return {
    async generate(req) {
      const text = await fn(req);
      req.onToken(text);
      return { text, promptTokens: 10, completionTokens: 10 };
    },
  };
}

describe('DAG 调度引擎核心场景', () => {
  it('1. 拦截有向环并返回 graph_invalid（含 cycle）', () => {
    const env = setup();
    const graph: WorkflowGraph = {
      viewport: { x: 0, y: 0, zoom: 1 },
      nodes: [
        { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: '开始', fields: [{ name: 'q', label: 'q', required: false, defaultValue: 'hi', multiline: false }] } },
        { id: 'w1', type: 'worker_agent', position: { x: 100, y: 0 }, data: { label: 'W1', agentId: 'agent_quick', overrides: {}, promptTemplate: '{{start.q}}' } },
        { id: 'w2', type: 'worker_agent', position: { x: 200, y: 0 }, data: { label: 'W2', agentId: 'agent_deep', overrides: {}, promptTemplate: '{{start.q}}' } },
        { id: 'end', type: 'end', position: { x: 300, y: 0 }, data: { label: '结束', outputTemplate: '{{w2.output}}' } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'w1' },
        { id: 'e2', source: 'w1', target: 'w2' },
        { id: 'e3', source: 'w2', target: 'w1' },
        { id: 'e4', source: 'w2', target: 'end' },
      ],
    };
    const wf = createWorkflow(env.ctx, { name: '有环图', description: '', graph });
    let caught: unknown = null;
    try {
      env.runManager.startRun(wf.id, { q: 'test' });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(HttpError);
    const err = caught as HttpError;
    expect(err.status).toBe(400);
    expect(err.code).toBe('graph_invalid');
    const issues = (err.details as { issues: { code: string }[] }).issues;
    expect(issues.some((i) => i.code === 'cycle')).toBe(true);
  });

  it('2. 线性串行变量传递（含 json 嵌套路径取值）', async () => {
    const adapter = makeAdapter(async (req) => {
      if (req.outputMode === 'json') {
        return JSON.stringify({ meta: { keyword: '量子计算', score: 98 } });
      }
      return `已处理：${req.prompt}`;
    });
    const env = setup({ getAdapter: () => adapter });

    const jsonMaster = createAgent(env.ctx, {
      name: 'JSON 规划',
      roleType: 'master',
      description: '',
      avatarColor: '#6366f1',
      providerId: MOCK_PROVIDER_ID,
      modelName: 'mock-fast',
      temperature: 0,
      systemPrompt: '',
      outputMode: 'json',
      outputSchemaJson: JSON.stringify({
        type: 'object',
        properties: { meta: { type: 'object', properties: { keyword: { type: 'string' }, score: { type: 'number' } }, required: ['keyword'] } },
        required: ['meta'],
      }),
      enabledTools: [],
    });

    const wf = createWorkflow(env.ctx, {
      name: '线性变量传递',
      description: '',
      graph: {
        viewport: { x: 0, y: 0, zoom: 1 },
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: '开始', fields: [{ name: 'topic', label: '主题', required: true, defaultValue: '', multiline: false }] } },
          { id: 'm1', type: 'master_agent', position: { x: 100, y: 0 }, data: { label: 'M1', agentId: jsonMaster.id, overrides: {}, promptTemplate: '拆解：{{start.topic}}' } },
          { id: 'w1', type: 'worker_agent', position: { x: 200, y: 0 }, data: { label: 'W1', agentId: 'agent_quick', overrides: {}, promptTemplate: '关键词={{m1.json.meta.keyword}} 分数={{m1.json.meta.score}}' } },
          { id: 'end', type: 'end', position: { x: 300, y: 0 }, data: { label: '结束', outputTemplate: '{{w1.output}}' } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'm1' },
          { id: 'e2', source: 'm1', target: 'w1' },
          { id: 'e3', source: 'w1', target: 'end' },
        ],
      },
    });

    const { runId } = env.runManager.startRun(wf.id, { topic: '前沿技术' });
    const res = await env.runManager.waitForRun(runId);
    expect(res?.status).toBe('completed');
    const detail = env.runManager.getDetail(runId);
    const w1 = detail.nodes.find((n) => n.nodeId === 'w1');
    expect(w1?.resolvedPrompt).toBe('关键词=量子计算 分数=98');
    expect(detail.finalOutput).toContain('关键词=量子计算 分数=98');
  });

  it('3. 同级 3 个子 Agent 真实并发执行（耗时优于串行且并发峰值 >= 2）', async () => {
    let inflight = 0;
    let peak = 0;
    const adapter = makeAdapter(async (req) => {
      inflight++;
      peak = Math.max(peak, inflight);
      try {
        await sleep(150, req.signal);
        return `ok:${req.prompt}`;
      } finally {
        inflight--;
      }
    });
    const env = setup({ getAdapter: () => adapter });

    const wf = createWorkflow(env.ctx, {
      name: '三路并发',
      description: '',
      graph: {
        viewport: { x: 0, y: 0, zoom: 1 },
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: '开始', fields: [{ name: 'x', label: 'x', required: false, defaultValue: 'go', multiline: false }] } },
          { id: 'w1', type: 'worker_agent', position: { x: 100, y: 0 }, data: { label: 'W1', agentId: 'agent_quick', overrides: {}, promptTemplate: '1:{{start.x}}' } },
          { id: 'w2', type: 'worker_agent', position: { x: 100, y: 100 }, data: { label: 'W2', agentId: 'agent_quick', overrides: {}, promptTemplate: '2:{{start.x}}' } },
          { id: 'w3', type: 'worker_agent', position: { x: 100, y: 200 }, data: { label: 'W3', agentId: 'agent_quick', overrides: {}, promptTemplate: '3:{{start.x}}' } },
          { id: 'end', type: 'end', position: { x: 250, y: 100 }, data: { label: '结束', outputTemplate: '{{w1.output}}|{{w2.output}}|{{w3.output}}' } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'w1' },
          { id: 'e2', source: 'start', target: 'w2' },
          { id: 'e3', source: 'start', target: 'w3' },
          { id: 'e4', source: 'w1', target: 'end' },
          { id: 'e5', source: 'w2', target: 'end' },
          { id: 'e6', source: 'w3', target: 'end' },
        ],
      },
    });

    const t0 = Date.now();
    const { runId } = env.runManager.startRun(wf.id, { x: 'parallel' });
    const res = await env.runManager.waitForRun(runId);
    const elapsed = Date.now() - t0;

    expect(res?.status).toBe('completed');
    expect(peak).toBeGreaterThanOrEqual(2);
    expect(elapsed).toBeLessThan(300); // 串行需要 >= 450ms
  });

  it('4a. 菱形条件分叉再汇合：未命中分支 skipped，汇合主 Agent 正常激活且跳过占位符为空', async () => {
    const adapter = makeAdapter(async (req) => {
      if (req.outputMode === 'json') return JSON.stringify({ complexity: 'simple', reason: '短问题' });
      return `[${req.agentName}] ${req.prompt}`;
    });
    const env = setup({ getAdapter: () => adapter });

    const { runId } = env.runManager.startRun('wf_preset_triage', { question: '1+1等于几？' });
    const res = await env.runManager.waitForRun(runId);
    expect(res?.status).toBe('completed');

    const detail = env.runManager.getDetail(runId);
    const byId = new Map(detail.nodes.map((n) => [n.nodeId, n]));
    expect(byId.get('quick')?.status).toBe('completed');
    expect(byId.get('deep')?.status).toBe('skipped');
    expect(byId.get('qa')?.status).toBe('completed');
    expect(byId.get('end')?.status).toBe('completed');
    // 汇合节点提示词中：quick 有内容，deep 被跳过降级为空
    expect(byId.get('qa')?.resolvedPrompt).toContain('快速回复稿：\n[快速回复专员]');
    expect(byId.get('qa')?.resolvedPrompt).toContain('深度分析稿：\n\n\n请质检并整理为最终答复。');
  });

  it('4b. 全部入边均被跳过 → 汇合节点也 skipped 并继续向下游传播', async () => {
    const adapter = makeAdapter(async () => 'done');
    const env = setup({ getAdapter: () => adapter });

    const wf = createWorkflow(env.ctx, {
      name: '全跳过传播',
      description: '',
      graph: {
        viewport: { x: 0, y: 0, zoom: 1 },
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: '开始', fields: [{ name: 'flag', label: 'flag', required: false, defaultValue: 'go_default', multiline: false }] } },
          {
            id: 'gate',
            type: 'condition_gate',
            position: { x: 100, y: 0 },
            data: {
              label: '分流',
              rules: [
                { id: 'r_a', label: 'A', expression: '{{start.flag}}', operator: 'equals', value: 'A' },
                { id: 'r_b', label: 'B', expression: '{{start.flag}}', operator: 'equals', value: 'B' },
              ],
              defaultLabel: '默认',
            },
          },
          { id: 'wa', type: 'worker_agent', position: { x: 200, y: 0 }, data: { label: 'WA', agentId: 'agent_quick', overrides: {}, promptTemplate: 'A' } },
          { id: 'wb', type: 'worker_agent', position: { x: 200, y: 100 }, data: { label: 'WB', agentId: 'agent_quick', overrides: {}, promptTemplate: 'B' } },
          { id: 'merge_ab', type: 'master_agent', position: { x: 300, y: 50 }, data: { label: '汇合AB', agentId: 'agent_qa', overrides: {}, promptTemplate: '{{wa.output}}{{wb.output}}' } },
          { id: 'after_ab', type: 'worker_agent', position: { x: 400, y: 50 }, data: { label: 'AB下游', agentId: 'agent_quick', overrides: {}, promptTemplate: '{{merge_ab.output}}' } },
          { id: 'w_def', type: 'worker_agent', position: { x: 200, y: 220 }, data: { label: '默认执行', agentId: 'agent_quick', overrides: {}, promptTemplate: 'DEF' } },
          { id: 'end', type: 'end', position: { x: 500, y: 120 }, data: { label: '结束', outputTemplate: '{{after_ab.output}}{{w_def.output}}' } },
        ],
        edges: [
          { id: 'e0', source: 'start', target: 'gate' },
          { id: 'e1', source: 'gate', sourceHandle: 'r_a', target: 'wa' },
          { id: 'e2', source: 'gate', sourceHandle: 'r_b', target: 'wb' },
          { id: 'e3', source: 'gate', sourceHandle: 'default', target: 'w_def' },
          { id: 'e4', source: 'wa', target: 'merge_ab' },
          { id: 'e5', source: 'wb', target: 'merge_ab' },
          { id: 'e6', source: 'merge_ab', target: 'after_ab' },
          { id: 'e7', source: 'after_ab', target: 'end' },
          { id: 'e8', source: 'w_def', target: 'end' },
        ],
      },
    });

    const { runId } = env.runManager.startRun(wf.id, { flag: 'go_default' });
    const res = await env.runManager.waitForRun(runId);
    expect(res?.status).toBe('completed');
    const byId = new Map(env.runManager.getDetail(runId).nodes.map((n) => [n.nodeId, n]));
    expect(byId.get('wa')?.status).toBe('skipped');
    expect(byId.get('wb')?.status).toBe('skipped');
    expect(byId.get('merge_ab')?.status).toBe('skipped');
    expect(byId.get('after_ab')?.status).toBe('skipped');
    expect(byId.get('w_def')?.status).toBe('completed');
    expect(byId.get('end')?.status).toBe('completed');
  });

  it('5. 单节点失败触发 fail-fast 熔断：并发慢节点与下游均 cancelled', async () => {
    const adapter = makeAdapter(async (req) => {
      if (req.model === 'mock-fail') {
        await sleep(30, req.signal);
        throw new Error('模拟上游接口 500');
      }
      await sleep(1000, req.signal);
      return 'slow-done';
    });
    const env = setup({ getAdapter: () => adapter });

    const wf = createWorkflow(env.ctx, {
      name: '熔断测试',
      description: '',
      graph: {
        viewport: { x: 0, y: 0, zoom: 1 },
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: '开始', fields: [] } },
          { id: 'bad', type: 'worker_agent', position: { x: 100, y: 0 }, data: { label: '故障节点', agentId: 'agent_quick', overrides: { modelName: 'mock-fail' }, promptTemplate: 'boom' } },
          { id: 'slow', type: 'worker_agent', position: { x: 100, y: 120 }, data: { label: '慢节点', agentId: 'agent_quick', overrides: {}, promptTemplate: 'slow' } },
          { id: 'end', type: 'end', position: { x: 250, y: 60 }, data: { label: '结束', outputTemplate: '{{bad.output}}{{slow.output}}' } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'bad' },
          { id: 'e2', source: 'start', target: 'slow' },
          { id: 'e3', source: 'bad', target: 'end' },
          { id: 'e4', source: 'slow', target: 'end' },
        ],
      },
    });

    const t0 = Date.now();
    const { runId } = env.runManager.startRun(wf.id, {});
    const res = await env.runManager.waitForRun(runId);
    expect(Date.now() - t0).toBeLessThan(600);
    expect(res?.status).toBe('failed');
    expect(res?.error).toContain('故障节点');

    const detail = env.runManager.getDetail(runId);
    const byId = new Map(detail.nodes.map((n) => [n.nodeId, n]));
    expect(detail.status).toBe('failed');
    expect(byId.get('bad')?.status).toBe('failed');
    expect(byId.get('slow')?.status).toBe('cancelled');
    expect(byId.get('end')?.status).toBe('cancelled');
  });

  it('6. 运行中手动取消（cancel）立即中止运行中节点并将未开始节点置为 cancelled', async () => {
    const adapter = makeAdapter(async (req) => {
      await sleep(2000, req.signal);
      return 'never';
    });
    const env = setup({ getAdapter: () => adapter });

    const wf = createWorkflow(env.ctx, {
      name: '手动取消测试',
      description: '',
      graph: {
        viewport: { x: 0, y: 0, zoom: 1 },
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: '开始', fields: [] } },
          { id: 'w1', type: 'worker_agent', position: { x: 100, y: 0 }, data: { label: '长任务', agentId: 'agent_quick', overrides: {}, promptTemplate: 'wait' } },
          { id: 'w2', type: 'worker_agent', position: { x: 200, y: 0 }, data: { label: '后续任务', agentId: 'agent_quick', overrides: {}, promptTemplate: '{{w1.output}}' } },
          { id: 'end', type: 'end', position: { x: 300, y: 0 }, data: { label: '结束', outputTemplate: '{{w2.output}}' } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'w1' },
          { id: 'e2', source: 'w1', target: 'w2' },
          { id: 'e3', source: 'w2', target: 'end' },
        ],
      },
    });

    const { runId } = env.runManager.startRun(wf.id, {});
    await sleep(50);
    expect(env.runManager.cancel(runId)).toBe(true);
    const res = await env.runManager.waitForRun(runId);
    expect(res?.status).toBe('cancelled');

    const detail = env.runManager.getDetail(runId);
    const byId = new Map(detail.nodes.map((n) => [n.nodeId, n]));
    expect(detail.status).toBe('cancelled');
    expect(byId.get('w1')?.status).toBe('cancelled');
    expect(byId.get('w2')?.status).toBe('cancelled');
    expect(byId.get('end')?.status).toBe('cancelled');
  });

  it('7. API 瞬时失败自动指数退避重试并写入重试日志，ToolError 仍保持 fail-fast 不重试', async () => {
    let calls = 0;
    const adapter = makeAdapter(async (req) => {
      calls++;
      if (req.prompt === 'tool-err') {
        throw new ToolError('路径越界');
      }
      if (calls === 1) {
        throw new Error('429 Too Many Requests');
      }
      return '重试后成功输出';
    });
    const env = setup({ getAdapter: () => adapter });
    updateSettings(env.ctx, { maxRetries: 1 });

    const wf = createWorkflow(env.ctx, {
      name: '自动重试测试',
      description: '',
      graph: {
        viewport: { x: 0, y: 0, zoom: 1 },
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: '开始', fields: [{ name: 'mode', label: 'mode', required: false, defaultValue: 'ok', multiline: false }] } },
          { id: 'w1', type: 'worker_agent', position: { x: 150, y: 0 }, data: { label: '重试节点', agentId: 'agent_quick', overrides: {}, promptTemplate: '{{start.mode}}' } },
          { id: 'end', type: 'end', position: { x: 300, y: 0 }, data: { label: '结束', outputTemplate: '{{w1.output}}' } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'w1' },
          { id: 'e2', source: 'w1', target: 'end' },
        ],
      },
    });

    const { runId } = env.runManager.startRun(wf.id, { mode: 'retry-ok' });
    const res = await env.runManager.waitForRun(runId);
    expect(res?.status).toBe('completed');
    expect(res?.finalOutput).toBe('重试后成功输出');
    expect(calls).toBe(2);

    const detail = env.runManager.getDetail(runId);
    const w1 = detail.nodes.find((n) => n.nodeId === 'w1');
    expect(w1?.stderrLog).toContain('[自动重试]');
    expect(w1?.stderrLog).toContain('429 Too Many Requests');

    // 验证 ToolError 不会被重试
    const callsBefore = calls;
    const { runId: failRunId } = env.runManager.startRun(wf.id, { mode: 'tool-err' });
    const failRes = await env.runManager.waitForRun(failRunId);
    expect(failRes?.status).toBe('failed');
    expect(calls - callsBefore).toBe(1);
  });

  it('8. 单节点重跑调试：复用历史运行的上游输出，仅重跑目标节点且不触发下游', async () => {
    const executedPrompts: string[] = [];
    let w2Version = 1;
    const adapter = makeAdapter(async (req) => {
      executedPrompts.push(req.prompt);
      if (req.prompt.startsWith('STEP1:')) return '上游稳定结论-A';
      if (req.prompt.startsWith('STEP2:')) return `润色结果-V${w2Version}（基于：${req.prompt}）`;
      return 'other';
    });
    const env = setup({ getAdapter: () => adapter });

    const wf = createWorkflow(env.ctx, {
      name: '单节点调试流水线',
      description: '',
      graph: {
        viewport: { x: 0, y: 0, zoom: 1 },
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: '开始', fields: [{ name: 'topic', label: '主题', required: false, defaultValue: 'AI', multiline: false }] } },
          { id: 'w1', type: 'worker_agent', position: { x: 150, y: 0 }, data: { label: '上游采集', agentId: 'agent_quick', overrides: {}, promptTemplate: 'STEP1:{{start.topic}}' } },
          { id: 'w2', type: 'worker_agent', position: { x: 300, y: 0 }, data: { label: '目标加工', agentId: 'agent_quick', overrides: {}, promptTemplate: 'STEP2:{{w1.output}}' } },
          { id: 'end', type: 'end', position: { x: 450, y: 0 }, data: { label: '结束', outputTemplate: 'FINAL:{{w2.output}}' } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'w1' },
          { id: 'e2', source: 'w1', target: 'w2' },
          { id: 'e3', source: 'w2', target: 'end' },
        ],
      },
    });

    // 首次完整运行
    const { runId: fullRunId } = env.runManager.startRun(wf.id, { topic: 'AgentWeave' });
    const fullRes = await env.runManager.waitForRun(fullRunId);
    expect(fullRes?.status).toBe('completed');
    expect(executedPrompts.length).toBe(2);

    // 清空调用计数并更新 w2 版本，单节点重跑 w2
    executedPrompts.length = 0;
    w2Version = 2;
    const dbg = env.runManager.startSingleNodeRun(wf.id, 'w2', { baseRunId: fullRunId });
    expect(dbg.reusedFromRunId).toBe(fullRunId);
    const dbgRes = await env.runManager.waitForRun(dbg.runId);
    expect(dbgRes?.status).toBe('completed');
    // 仅调用了 w2 一次，未重跑 w1
    expect(executedPrompts).toEqual(['STEP2:上游稳定结论-A']);
    expect(dbgRes?.finalOutput).toContain('润色结果-V2');

    const dbgDetail = env.runManager.getDetail(dbg.runId);
    const byId = new Map(dbgDetail.nodes.map((n) => [n.nodeId, n]));
    expect(byId.get('w1')?.status).toBe('completed');
    expect(byId.get('w1')?.outputText).toBe('上游稳定结论-A');
    expect(byId.get('w2')?.status).toBe('completed');
    expect(byId.get('w2')?.outputText).toContain('润色结果-V2');
  });
});
