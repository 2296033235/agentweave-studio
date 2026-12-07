import { afterEach, describe, expect, it } from 'vitest';
import { MOCK_PROVIDER_ID } from '../src/db/seed';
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

describe('API 契约、脱敏、引用保护与开箱模板实测', () => {
  it('8a. 首次初始化自动 Seed 2 套预设工作流与内置 Mock Provider', async () => {
    const { app } = setup();
    const wfRes = await app.request('/api/workflows');
    expect(wfRes.status).toBe(200);
    const { workflows } = (await wfRes.json()) as { workflows: { id: string; isPreset: boolean }[] };
    expect(workflows.filter((w) => w.isPreset).length).toBe(2);

    const pRes = await app.request('/api/providers');
    const { providers } = (await pRes.json()) as { providers: { id: string; type: string; isBuiltin: boolean }[] };
    expect(providers.some((p) => p.id === MOCK_PROVIDER_ID && p.type === 'mock' && p.isBuiltin)).toBe(true);
  });

  it('8b. Provider API Key 密文保存，接口永不返回明文', async () => {
    const { app } = setup();
    const secret = 'sk-super-secret-value-987654321';
    const createRes = await app.request('/api/providers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'My OpenAI',
        type: 'openai_compatible',
        baseUrl: 'https://api.example.com/v1',
        apiKey: secret,
        defaultModel: 'gpt-4o-mini',
      }),
    });
    expect(createRes.status).toBe(201);
    const createdText = await createRes.text();
    expect(createdText).not.toContain(secret);

    const listRes = await app.request('/api/providers');
    const listText = await listRes.text();
    expect(listText).not.toContain(secret);
    const { providers } = JSON.parse(listText) as { providers: { name: string; hasApiKey: boolean; apiKeyMasked: string }[] };
    const found = providers.find((p) => p.name === 'My OpenAI');
    expect(found?.hasApiKey).toBe(true);
    expect(found?.apiKeyMasked).toBe('sk-****4321');
  });

  it('8c. 删除正被工作流引用的 Agent 返回 409 引用保护，未引用 Agent 允许删除', async () => {
    const { app } = setup();
    const delBusy = await app.request('/api/agents/agent_planner', { method: 'DELETE' });
    expect(delBusy.status).toBe(409);
    const body = (await delBusy.json()) as { code: string; details: { workflows: { workflowName: string }[] } };
    expect(body.code).toBe('agent_in_use');
    expect(body.details.workflows.some((w) => w.workflowName.includes('竞品并行调研'))).toBe(true);

    // 新建未被引用的 Agent 可正常删除
    const createRes = await app.request('/api/agents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '临时子助手',
        roleType: 'worker',
        providerId: MOCK_PROVIDER_ID,
        modelName: 'mock-fast',
      }),
    });
    expect(createRes.status).toBe(201);
    const { agent } = (await createRes.json()) as { agent: { id: string } };
    const delFree = await app.request(`/api/agents/${agent.id}`, { method: 'DELETE' });
    expect(delFree.status).toBe(200);
  });

  it('8d. 零配置端到端跑通两套预设模板', async () => {
    const { app, runManager } = setup({
      tools: {
        http_request: {
          name: 'http_request',
          description: 'mock http',
          inputSchema: (await import('zod')).z.object({ url: (await import('zod')).z.string(), method: (await import('zod')).z.string().default('GET') }),
          async execute(input) {
            return { url: input.url, status: 200, statusText: 'OK', body: JSON.stringify({ products: [{ name: 'CodeCraft Pro', share: '28.4%' }] }) };
          },
        },
      },
    });

    // 预设 1：竞品并行调研小组
    const r1 = await app.request('/api/workflows/wf_preset_research/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: {} }),
    });
    expect(r1.status).toBe(201);
    const { runId: runId1 } = (await r1.json()) as { runId: string };
    await runManager.waitForRun(runId1);
    const d1 = runManager.getDetail(runId1);
    expect(d1.status).toBe('completed');
    expect(d1.finalOutput).toContain('竞品调研报告');
    const researcher = d1.nodes.find((n) => n.nodeId === 'researcher');
    const apiAgent = d1.nodes.find((n) => n.nodeId === 'api_agent');
    expect(researcher?.status).toBe('completed');
    expect(researcher?.toolCalls.some((c) => c.toolName === 'web_search')).toBe(true);
    expect(apiAgent?.status).toBe('completed');
    expect(apiAgent?.toolCalls.some((c) => c.toolName === 'http_request')).toBe(true);

    // 预设 2：任务复杂度条件分流（默认深问题走 deep，quick 跳过）
    const r2 = await app.request('/api/workflows/wf_preset_triage/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: {} }),
    });
    expect(r2.status).toBe(201);
    const { runId: runId2 } = (await r2.json()) as { runId: string };
    await runManager.waitForRun(runId2);
    const d2 = runManager.getDetail(runId2);
    expect(d2.status).toBe('completed');
    expect(d2.finalOutput.length).toBeGreaterThan(20);
    expect(d2.nodes.find((n) => n.nodeId === 'quick')?.status).toBe('skipped');
    expect(d2.nodes.find((n) => n.nodeId === 'deep')?.status).toBe('completed');
    expect(d2.nodes.find((n) => n.nodeId === 'qa')?.status).toBe('completed');
  });
});
