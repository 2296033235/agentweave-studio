import http from 'node:http';
import type { AddressInfo } from 'node:net';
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

  it('8e. POST /api/providers/models 支持 Mock / OpenAI 兼容 / Ollama / Gemini 上游模型拉取与 Key 脱敏', async () => {
    const { app } = setup();

    // 1) Mock 提供方
    const mockRes = await app.request('/api/providers/models', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'mock' }),
    });
    expect(mockRes.status).toBe(200);
    const mockBody = (await mockRes.json()) as { result: { ok: boolean; models: { id: string }[] } };
    expect(mockBody.result.ok).toBe(true);
    expect(mockBody.result.models.map((m) => m.id)).toContain('mock-stream');

    // 启动本地模拟上游服务
    let receivedAuth = '';
    const srv = http.createServer((req, res) => {
      receivedAuth = req.headers.authorization ?? '';
      res.setHeader('content-type', 'application/json');
      if (req.url === '/v1/models') {
        res.end(JSON.stringify({ data: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }] }));
        return;
      }
      if (req.url === '/api/tags') {
        res.end(JSON.stringify({ models: [{ name: 'qwen2.5:7b' }, { name: 'llama3.2:3b' }] }));
        return;
      }
      if (req.url?.startsWith('/v1beta/models')) {
        res.end(
          JSON.stringify({
            models: [
              { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'] },
              { name: 'models/embedding-001', supportedGenerationMethods: ['embedContent'] },
            ],
          }),
        );
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'not found' }));
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const port = (srv.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      // 2) OpenAI 兼容：填入未带 /v1 的域名根地址，自动回退 /v1/models 并携带 Bearer Key
      const oaRes = await app.request('/api/providers/models', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'openai_compatible', baseUrl: base, apiKey: 'sk-test-token' }),
      });
      const oaBody = (await oaRes.json()) as { result: { ok: boolean; models: { id: string }[] } };
      expect(oaBody.result.ok).toBe(true);
      expect(oaBody.result.models.map((m) => m.id)).toEqual(['deepseek-chat', 'deepseek-reasoner']);
      expect(receivedAuth).toBe('Bearer sk-test-token');

      // 3) Ollama 原生 /api/tags
      const olRes = await app.request('/api/providers/models', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'ollama', baseUrl: base }),
      });
      const olBody = (await olRes.json()) as { result: { ok: boolean; models: { id: string }[] } };
      expect(olBody.result.ok).toBe(true);
      expect(olBody.result.models.map((m) => m.id)).toEqual(['llama3.2:3b', 'qwen2.5:7b']);

      // 4) Gemini /v1beta/models（过滤非 generateContent 模型并去掉 models/ 前缀）
      const gmRes = await app.request('/api/providers/models', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'google_gemini', baseUrl: `${base}/v1beta`, apiKey: 'AIza-demo' }),
      });
      const gmBody = (await gmRes.json()) as { result: { ok: boolean; models: { id: string }[] } };
      expect(gmBody.result.ok).toBe(true);
      expect(gmBody.result.models.map((m) => m.id)).toEqual(['gemini-2.5-flash']);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('8f. 工作流脱敏导出（绝不含 API Key）与跨环境导入自动角色映射及回退提示', async () => {
    const { app } = setup();
    const secretKey = 'sk-super-secret-export-check-999';

    // 创建带真实密钥的提供方、引用它的角色与工作流
    const pRes = await app.request('/api/providers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '私有 DeepSeek',
        type: 'openai_compatible',
        baseUrl: 'https://api.example.invalid/v1',
        apiKey: secretKey,
        defaultModel: 'deepseek-chat',
      }),
    });
    expect(pRes.status).toBe(201);
    const { provider } = (await pRes.json()) as { provider: { id: string } };

    const aRes = await app.request('/api/agents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '导出专用分析师',
        roleType: 'worker',
        providerId: provider.id,
        modelName: 'deepseek-chat',
        temperature: 0.4,
        systemPrompt: '只输出精炼结论',
        outputMode: 'text',
        enabledTools: [],
      }),
    });
    expect(aRes.status).toBe(201);
    const { agent } = (await aRes.json()) as { agent: { id: string } };

    const wRes = await app.request('/api/workflows', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '待导出工作流',
        description: '测试脱敏导出',
        graph: {
          viewport: { x: 0, y: 0, zoom: 1 },
          nodes: [
            { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: '开始', fields: [{ name: 'q', label: '问题', required: true, defaultValue: 'hi', multiline: false }] } },
            { id: 'w1', type: 'worker_agent', position: { x: 200, y: 0 }, data: { label: '分析师', agentId: agent.id, overrides: { providerId: provider.id }, promptTemplate: '{{start.q}}' } },
            { id: 'end', type: 'end', position: { x: 400, y: 0 }, data: { label: '结束', outputTemplate: '{{w1.output}}' } },
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'w1' },
            { id: 'e2', source: 'w1', target: 'end' },
          ],
        },
      }),
    });
    expect(wRes.status).toBe(201);
    const { workflow } = (await wRes.json()) as { workflow: { id: string } };

    // 1) 导出：严禁包含 API Key，且剥离节点局部 providerId
    const expRes = await app.request(`/api/workflows/${workflow.id}/export`);
    expect(expRes.status).toBe(200);
    const expText = await expRes.text();
    expect(expText).not.toContain(secretKey);
    expect(expText).not.toContain(provider.id);
    const bundle = JSON.parse(expText) as { schema: string; agents: { name: string }[] };
    expect(bundle.schema).toBe('agentweave.workflow.v1');
    expect(bundle.agents.map((a) => a.name)).toContain('导出专用分析师');

    // 2) 删除原工作流、原角色、原提供方，模拟导入到一台没有 DeepSeek 的全新机器
    await app.request(`/api/workflows/${workflow.id}`, { method: 'DELETE' });
    await app.request(`/api/agents/${agent.id}`, { method: 'DELETE' });
    await app.request(`/api/providers/${provider.id}`, { method: 'DELETE' });

    const impRes = await app.request('/api/workflows/import', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: expText,
    });
    expect(impRes.status).toBe(201);
    const impBody = (await impRes.json()) as {
      workflow: { id: string; name: string; graph: unknown };
      createdAgents: number;
      reusedAgents: number;
      warnings: string[];
    };
    expect(impBody.createdAgents).toBe(1);
    expect(impBody.reusedAgents).toBe(0);
    expect(impBody.warnings.length).toBeGreaterThan(0);
    expect(impBody.warnings[0]).toContain('Mock');

    // 导入后的图必须 100% 通过校验
    const valRes = await app.request('/api/workflows/validate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ graph: impBody.workflow.graph }),
    });
    const valBody = (await valRes.json()) as { valid: boolean };
    expect(valBody.valid).toBe(true);
  });
});
