import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatAttachment, ChatMessage, ChatSession, ChatSessionDetail } from '@agentweave/shared';
import { MOCK_PROVIDER_ID } from '../src/db/seed';
import type { LlmAdapter } from '../src/engine/types';
import { createAgent } from '../src/services/agents';
import { makeTestEnv, type TestEnv } from './helpers';

const envs: TestEnv[] = [];
const tmpDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agentweave-chat-'));
  tmpDirs.push(dir);
  return dir;
}

async function setup(opts?: Parameters<typeof makeTestEnv>[0]) {
  const dir = await makeTempDir();
  const env = makeTestEnv({ ...opts, dataDir: dir });
  envs.push(env);
  return { ...env, dataDir: dir };
}

afterEach(async () => {
  while (envs.length) envs.pop()?.cleanup();
  while (tmpDirs.length) {
    const dir = tmpDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('多功能 Agent 对话台（Chat / Plan / Goal / 附件 / 工作流）', () => {
  it('1. 附件上传、文本提取、多轮上下文持久化与自动标题命名', async () => {
    const receivedPrompts: string[] = [];
    const adapter: LlmAdapter = {
      async generate(req) {
        receivedPrompts.push(req.prompt);
        const reply = `收到（第 ${receivedPrompts.length} 轮）`;
        req.onToken(reply);
        return { text: reply, promptTokens: 20, completionTokens: 10 };
      },
    };
    const { app, chatManager } = await setup({ getAdapter: () => adapter });

    // 1) 上传文本文件附件
    const form = new FormData();
    form.append('file', new File(['const version = "0.3.0";\nconsole.log("hello");'], 'demo.ts', { type: 'text/typescript' }));
    const upRes = await app.request('/api/chat/attachments', { method: 'POST', body: form });
    expect(upRes.status).toBe(201);
    const { attachment } = (await upRes.json()) as { attachment: ChatAttachment };
    expect(attachment.name).toBe('demo.ts');
    expect(attachment.textContent).toContain('version = "0.3.0"');
    expect(attachment.isImage).toBe(false);

    // 验证附件安全下载接口
    const dlRes = await app.request(attachment.url);
    expect(dlRes.status).toBe(200);
    expect(await dlRes.text()).toContain('hello');

    // 2) 创建会话并发送带附件的首条消息
    const sRes = await app.request('/api/chat/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ targetType: 'agent', targetId: 'agent_quick', mode: 'chat' }),
    });
    expect(sRes.status).toBe(201);
    const { session } = (await sRes.json()) as { session: ChatSession };

    const m1Res = await app.request(`/api/chat/sessions/${session.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '帮我看看这个 TypeScript 文件', mode: 'chat', attachmentIds: [attachment.id] }),
    });
    expect(m1Res.status).toBe(201);
    const m1Body = (await m1Res.json()) as { session: ChatSession; assistantMessage: ChatMessage };
    expect(m1Body.session.title).toContain('帮我看看这个 TypeScript 文件');
    await chatManager.waitForMessage(m1Body.assistantMessage.id);

    // 3) 发送第 2 轮追问，校验第 1 轮上下文已被带入
    const m2Res = await app.request(`/api/chat/sessions/${session.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '继续补充注释', mode: 'chat' }),
    });
    const m2Body = (await m2Res.json()) as { assistantMessage: ChatMessage };
    await chatManager.waitForMessage(m2Body.assistantMessage.id);

    expect(receivedPrompts[0]).toContain('demo.ts');
    expect(receivedPrompts[0]).toContain('version = "0.3.0"');
    expect(receivedPrompts[1]).toContain('历史对话上下文');
    expect(receivedPrompts[1]).toContain('收到（第 1 轮）');

    // 4) 查询会话详情确认已持久化 4 条消息
    const detailRes = await app.request(`/api/chat/sessions/${session.id}`);
    const { session: detail } = (await detailRes.json()) as { session: ChatSessionDetail };
    expect(detail.messages.length).toBe(4);
    expect(detail.messages[0]?.attachments[0]?.name).toBe('demo.ts');
  });

  it('2. Plan 模式自动屏蔽写入工具 + 批准计划后用 Goal 模式自主多轮推进闭环', async () => {
    const seenToolSets: string[][] = [];
    const adapter: LlmAdapter = {
      async generate(req) {
        seenToolSets.push(req.tools.map((t) => t.name));
        let text: string;
        if (req.system.includes('PLAN（规划）模式')) {
          text = '## 规划方案\n1. 分析需求\n2. 实施代码';
        } else if (req.system.includes('第 1/5 轮')) {
          text = '第一轮完成初稿\n[GOAL_STATUS: CONTINUE]';
        } else {
          text = '最终验收交付完成！\n[GOAL_STATUS: DONE]';
        }
        req.onToken(text);
        return { text, promptTokens: 15, completionTokens: 12 };
      },
    };
    const { ctx, app, chatManager } = await setup({ getAdapter: () => adapter });

    // 创建同时授权 fs_read 和 fs_write 的角色
    const agent = createAgent(ctx, {
      name: '全能工程师',
      roleType: 'worker',
      description: '测试用全能工程师',
      avatarColor: '#6366f1',
      providerId: MOCK_PROVIDER_ID,
      modelName: 'mock-fast',
      temperature: 0.3,
      systemPrompt: '你是工程师',
      outputMode: 'text',
      outputSchemaJson: '',
      enabledTools: ['fs_read', 'fs_write'],
    });

    const sRes = await app.request('/api/chat/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ targetType: 'agent', targetId: agent.id, mode: 'plan' }),
    });
    const { session } = (await sRes.json()) as { session: ChatSession };

    // 1) Plan 模式：必须自动屏蔽 fs_write，只留 fs_read
    const planRes = await app.request(`/api/chat/sessions/${session.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '规划重构任务', mode: 'plan' }),
    });
    const planBody = (await planRes.json()) as { assistantMessage: ChatMessage };
    await chatManager.waitForMessage(planBody.assistantMessage.id);
    expect(seenToolSets[0]).toEqual(['fs_read']);

    // 2) 点击「按此计划用 Goal 模式落地」
    const goalRes = await app.request(`/api/chat/sessions/${session.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        content: '按计划执行',
        mode: 'goal',
        executePlanMessageId: planBody.assistantMessage.id,
      }),
    });
    const goalBody = (await goalRes.json()) as { assistantMessage: ChatMessage };
    await chatManager.waitForMessage(goalBody.assistantMessage.id);

    // Goal 模式应恢复 fs_write，自动跑满 2 轮（CONTINUE -> DONE），并剥离内部标记
    expect(seenToolSets[1]).toEqual(['fs_read', 'fs_write']);
    const detailRes = await app.request(`/api/chat/sessions/${session.id}`);
    const { session: detail } = (await detailRes.json()) as { session: ChatSessionDetail };
    const savedPlan = detail.messages.find((m) => m.id === planBody.assistantMessage.id);
    const savedGoal = detail.messages.find((m) => m.id === goalBody.assistantMessage.id);
    expect(savedPlan?.meta.planApproved).toBe(true);
    expect(savedGoal?.status).toBe('completed');
    expect(savedGoal?.meta.goalSteps?.length).toBe(2);
    expect(savedGoal?.content).toBe('最终验收交付完成！');
    expect(savedGoal?.content).not.toContain('GOAL_STATUS');
  });

  it('3. 工作流对话模式：在对话框中驱动多 Agent DAG 工作流并记录节点轨迹与 runId', async () => {
    const { app, chatManager } = await setup({ mockTokenDelayMs: 0 });
    const sRes = await app.request('/api/chat/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ targetType: 'workflow', targetId: 'wf_preset_triage', mode: 'chat' }),
    });
    const { session } = (await sRes.json()) as { session: ChatSession };

    const mRes = await app.request(`/api/chat/sessions/${session.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '简单问候一下', mode: 'chat' }),
    });
    const mBody = (await mRes.json()) as { assistantMessage: ChatMessage };
    await chatManager.waitForMessage(mBody.assistantMessage.id);

    const detailRes = await app.request(`/api/chat/sessions/${session.id}`);
    const { session: detail } = (await detailRes.json()) as { session: ChatSessionDetail };
    const reply = detail.messages.find((m) => m.id === mBody.assistantMessage.id);
    expect(reply?.status).toBe('completed');
    expect(reply?.runId).toBeTruthy();
    expect(reply?.content.length).toBeGreaterThan(20);
    expect((reply?.meta.workflowNodes?.length ?? 0)).toBeGreaterThanOrEqual(5);
  });
});
