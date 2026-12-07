import { eq } from 'drizzle-orm';
import type { WorkflowGraph } from '@agentweave/shared';
import type { AppContext } from '../context';
import { createAgent } from '../services/agents';
import { createProvider } from '../services/providers';
import { createWorkflow } from '../services/workflows';
import { appMeta } from './schema';
import { nowIso } from '../util';

export const MOCK_PROVIDER_ID = 'prov_mock';

const PLANNER_SCHEMA = JSON.stringify(
  {
    type: 'object',
    properties: {
      dimensions: { type: 'array', items: { type: 'string' }, description: '调研维度' },
      search_query: { type: 'string', description: '联网检索关键词' },
      api_focus: { type: 'string', description: '接口数据关注点' },
    },
    required: ['dimensions', 'search_query', 'api_focus'],
  },
  null,
  2,
);

const TRIAGE_SCHEMA = JSON.stringify(
  {
    type: 'object',
    properties: {
      complexity: { type: 'string', enum: ['simple', 'deep'], description: '问题复杂度' },
      reason: { type: 'string', description: '判断理由' },
    },
    required: ['complexity', 'reason'],
  },
  null,
  2,
);

/** 数据库首次初始化时写入开箱即用的示例数据 */
export function seedIfNeeded(ctx: AppContext): boolean {
  const seeded = ctx.db.select().from(appMeta).where(eq(appMeta.key, 'seeded_at')).get();
  if (seeded) return false;

  const tx = ctx.sqlite.transaction(() => {
    createProvider(
      ctx,
      { name: 'Mock Provider（内置）', type: 'mock', baseUrl: '', apiKey: '', defaultModel: 'mock-stream' },
      { id: MOCK_PROVIDER_ID, builtin: true },
    );

    const base = { providerId: MOCK_PROVIDER_ID, modelName: 'mock-stream', outputSchemaJson: '', enabledTools: [] as never[] };

    createAgent(
      ctx,
      {
        ...base,
        name: '调研规划师',
        roleType: 'master',
        description: '把调研主题拆解为多个维度，并为下游子 Agent 分配检索关键词与接口关注点。',
        avatarColor: '#7c3aed',
        temperature: 0.4,
        systemPrompt: '你是资深行业研究总监，擅长把模糊的调研主题拆解为清晰、可执行的调研维度。请只输出符合 Schema 的 JSON。',
        outputMode: 'json',
        outputSchemaJson: PLANNER_SCHEMA,
      },
      'agent_planner',
    );
    createAgent(
      ctx,
      {
        ...base,
        name: '资料研究员',
        roleType: 'worker',
        description: '使用联网搜索收集公开资料并提炼关键发现。',
        avatarColor: '#0ea5e9',
        temperature: 0.5,
        systemPrompt: '你是严谨的资料研究员。必须先使用 web_search 工具检索，再基于检索结果给出要点式发现，并标注来源。',
        outputMode: 'text',
        enabledTools: ['web_search'],
      },
      'agent_researcher',
    );
    createAgent(
      ctx,
      {
        ...base,
        name: '接口数据专员',
        roleType: 'worker',
        description: '通过 HTTP 接口拉取结构化数据并提炼核心指标。',
        avatarColor: '#14b8a6',
        temperature: 0.2,
        systemPrompt: '你是数据工程师。请使用 http_request 工具获取接口数据，然后用表格提炼核心指标与异常点。',
        outputMode: 'text',
        enabledTools: ['http_request'],
      },
      'agent_api',
    );
    createAgent(
      ctx,
      {
        ...base,
        name: '总编汇总师',
        roleType: 'master',
        description: '汇总多个子 Agent 的产物，输出结构化报告。',
        avatarColor: '#db2777',
        temperature: 0.6,
        systemPrompt: '你是科技媒体总编，擅长把多源信息整合为结构清晰、有洞察的 Markdown 报告。',
        outputMode: 'text',
      },
      'agent_editor',
    );
    createAgent(
      ctx,
      {
        ...base,
        name: '分诊路由官',
        roleType: 'master',
        description: '判断任务复杂度，输出路由 JSON 供条件门控分流。',
        avatarColor: '#ea580c',
        temperature: 0,
        systemPrompt: '你是任务分诊官。简单事实性问题判定为 simple，需要多角度分析或方案权衡的问题判定为 deep。只输出 JSON。',
        outputMode: 'json',
        outputSchemaJson: TRIAGE_SCHEMA,
      },
      'agent_triage',
    );
    createAgent(
      ctx,
      {
        ...base,
        name: '快速回复专员',
        roleType: 'worker',
        description: '对简单问题给出简洁直接的回答。',
        avatarColor: '#22c55e',
        temperature: 0.3,
        systemPrompt: '你是高效助理，用不超过 5 句话直接回答问题。',
        outputMode: 'text',
      },
      'agent_quick',
    );
    createAgent(
      ctx,
      {
        ...base,
        name: '深度分析专家',
        roleType: 'worker',
        description: '对复杂问题进行多角度深度分析。',
        avatarColor: '#2563eb',
        temperature: 0.7,
        systemPrompt: '你是资深架构顾问，从背景、方案对比、风险与落地建议多个角度深入分析问题。',
        outputMode: 'text',
      },
      'agent_deep',
    );
    createAgent(
      ctx,
      {
        ...base,
        name: '最终质检整理官',
        roleType: 'master',
        description: '对上游产出做质检、去重与格式整理，输出最终答复。',
        avatarColor: '#9333ea',
        temperature: 0.3,
        systemPrompt: '你是质检主编。检查上游稿件的准确性与完整性，统一格式后输出最终答复。忽略为空的稿件。',
        outputMode: 'text',
      },
      'agent_qa',
    );

    const port = ctx.config.port;
    const researchGraph: WorkflowGraph = {
      viewport: { x: 40, y: 80, zoom: 0.85 },
      nodes: [
        {
          id: 'start',
          type: 'start',
          position: { x: 0, y: 160 },
          data: {
            label: '调研需求',
            fields: [
              { name: 'topic', label: '调研主题', required: true, defaultValue: '国产 AI 编程助手', multiline: false },
              { name: 'api_url', label: '市场数据接口', required: false, defaultValue: `http://127.0.0.1:${port}/api/mock/market-data`, multiline: false },
            ],
          },
        },
        {
          id: 'planner',
          type: 'master_agent',
          position: { x: 300, y: 140 },
          data: {
            label: '调研规划',
            agentId: 'agent_planner',
            overrides: {},
            promptTemplate: '请围绕主题「{{start.topic}}」拆解竞品调研维度，给出联网检索关键词与接口数据关注点。',
          },
        },
        {
          id: 'researcher',
          type: 'worker_agent',
          position: { x: 640, y: 20 },
          data: {
            label: '公开资料检索',
            agentId: 'agent_researcher',
            overrides: {},
            promptTemplate: '调研主题：{{start.topic}}\n检索关键词：{{planner.json.search_query}}\n调研维度：{{planner.json.dimensions}}\n\n请使用 web_search 检索并整理关键发现。',
          },
        },
        {
          id: 'api_agent',
          type: 'worker_agent',
          position: { x: 640, y: 280 },
          data: {
            label: '接口数据采集',
            agentId: 'agent_api',
            overrides: {},
            promptTemplate: '请调用 http_request 工具（GET）获取市场数据：{{start.api_url}}\n关注点：{{planner.json.api_focus}}\n\n请提炼关键指标。',
          },
        },
        {
          id: 'editor',
          type: 'master_agent',
          position: { x: 980, y: 140 },
          data: {
            label: '汇总成稿',
            agentId: 'agent_editor',
            overrides: {},
            promptTemplate: '主题：{{start.topic}}\n\n## 资料研究员发现\n{{researcher.output}}\n\n## 接口数据专员发现\n{{api_agent.output}}\n\n请汇总为结构化竞品调研报告。',
          },
        },
        {
          id: 'end',
          type: 'end',
          position: { x: 1300, y: 170 },
          data: { label: '调研报告', outputTemplate: '# 竞品调研报告：{{start.topic}}\n\n{{editor.output}}' },
        },
      ],
      edges: [
        { id: 'e_start_planner', source: 'start', target: 'planner' },
        { id: 'e_planner_researcher', source: 'planner', target: 'researcher' },
        { id: 'e_planner_api', source: 'planner', target: 'api_agent' },
        { id: 'e_researcher_editor', source: 'researcher', target: 'editor' },
        { id: 'e_api_editor', source: 'api_agent', target: 'editor' },
        { id: 'e_editor_end', source: 'editor', target: 'end' },
      ],
    };

    const triageGraph: WorkflowGraph = {
      viewport: { x: 40, y: 80, zoom: 0.85 },
      nodes: [
        {
          id: 'start',
          type: 'start',
          position: { x: 0, y: 160 },
          data: {
            label: '用户问题',
            fields: [
              {
                name: 'question',
                label: '问题描述（短问题走快速通道，含“分析/方案/风险”等走深度通道）',
                required: true,
                defaultValue: '请帮我深度分析：中小团队是否应该从单体架构迁移到微服务？需要考虑哪些风险？',
                multiline: true,
              },
            ],
          },
        },
        {
          id: 'triage',
          type: 'master_agent',
          position: { x: 300, y: 140 },
          data: { label: '复杂度分诊', agentId: 'agent_triage', overrides: {}, promptTemplate: '请判断以下用户问题的复杂度并输出 JSON：\n{{start.question}}' },
        },
        {
          id: 'gate',
          type: 'condition_gate',
          position: { x: 620, y: 150 },
          data: {
            label: '复杂度分流',
            rules: [{ id: 'r_simple', label: '简单问题', expression: '{{triage.json.complexity}}', operator: 'equals', value: 'simple' }],
            defaultLabel: '深度分析',
          },
        },
        {
          id: 'quick',
          type: 'worker_agent',
          position: { x: 920, y: 30 },
          data: { label: '快速回复', agentId: 'agent_quick', overrides: {}, promptTemplate: '请简洁直接地回答：{{start.question}}' },
        },
        {
          id: 'deep',
          type: 'worker_agent',
          position: { x: 920, y: 290 },
          data: {
            label: '深度分析',
            agentId: 'agent_deep',
            overrides: {},
            promptTemplate: '请对以下问题进行多角度深度分析（背景、方案对比、风险、建议）：\n{{start.question}}\n\n分诊理由：{{triage.json.reason}}',
          },
        },
        {
          id: 'qa',
          type: 'master_agent',
          position: { x: 1240, y: 150 },
          data: {
            label: '质检整理',
            agentId: 'agent_qa',
            overrides: {},
            promptTemplate:
              '用户问题：{{start.question}}\n分诊结果：{{triage.json.complexity}}\n\n快速回复稿：\n{{quick.output}}\n\n深度分析稿：\n{{deep.output}}\n\n请质检并整理为最终答复。',
          },
        },
        {
          id: 'end',
          type: 'end',
          position: { x: 1560, y: 180 },
          data: { label: '最终答复', outputTemplate: '{{qa.output}}' },
        },
      ],
      edges: [
        { id: 'e_start_triage', source: 'start', target: 'triage' },
        { id: 'e_triage_gate', source: 'triage', target: 'gate' },
        { id: 'e_gate_quick', source: 'gate', sourceHandle: 'r_simple', target: 'quick' },
        { id: 'e_gate_deep', source: 'gate', sourceHandle: 'default', target: 'deep' },
        { id: 'e_quick_qa', source: 'quick', target: 'qa' },
        { id: 'e_deep_qa', source: 'deep', target: 'qa' },
        { id: 'e_qa_end', source: 'qa', target: 'end' },
      ],
    };

    createWorkflow(
      ctx,
      { name: '竞品并行调研小组', description: '主 Agent 拆解维度 → 两个子 Agent 并行检索与取数 → 主 Agent 汇总成稿', graph: researchGraph },
      { id: 'wf_preset_research', preset: true },
    );
    createWorkflow(
      ctx,
      { name: '任务复杂度条件分流流水线', description: '分诊主 Agent 输出 JSON → 条件门控分流 → 菱形汇合至质检主 Agent', graph: triageGraph },
      { id: 'wf_preset_triage', preset: true },
    );

    ctx.db.insert(appMeta).values({ key: 'seeded_at', value: nowIso() }).run();
  });
  tx();
  return true;
}
