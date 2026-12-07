import { z } from 'zod';
import { ToolError, errorMessage, type ToolDefinition } from '../types';

export interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
}

const SEARCH_TIMEOUT_MS = 15_000;

const TavilyResponse = z.object({
  results: z.array(z.object({ title: z.string().default(''), url: z.string().default(''), content: z.string().default('') }).loose()).default([]),
}).loose();

const BraveResponse = z.object({
  web: z
    .object({
      results: z.array(z.object({ title: z.string().default(''), url: z.string().default(''), description: z.string().default('') }).loose()).default([]),
    })
    .loose()
    .optional(),
}).loose();

const WebhookResponse = z.object({
  results: z
    .array(
      z
        .object({
          title: z.string().default(''),
          url: z.string().default(''),
          snippet: z.string().optional(),
          content: z.string().optional(),
          description: z.string().optional(),
        })
        .loose(),
    )
    .default([]),
}).loose();

/** 确定性 Mock 检索结果（Mock Provider 专用，零外部依赖） */
export function mockSearchResults(query: string, max: number): SearchResultItem[] {
  const q = query.trim() || '示例主题';
  const items: SearchResultItem[] = [
    { title: `${q}：2025 年市场格局与主要玩家盘点`, url: 'https://example.com/mock/market-landscape', snippet: `围绕「${q}」的行业综述：头部厂商合计占据约 62% 份额，开源方案增长最快。` },
    { title: `${q} 产品功能横向对比评测`, url: 'https://example.com/mock/feature-compare', snippet: '评测覆盖代码补全准确率、上下文长度、IDE 集成度与私有化部署能力等 12 项指标。' },
    { title: `${q} 定价策略与商业模式分析`, url: 'https://example.com/mock/pricing', snippet: '主流产品采用“免费层 + 按席位订阅 + 企业私有化”三段式定价，企业版溢价约 3–5 倍。' },
    { title: `${q} 用户口碑与开发者调研`, url: 'https://example.com/mock/survey', snippet: '开发者最看重响应速度与准确率；隐私合规是企业采购的首要顾虑。' },
    { title: `${q} 未来趋势：Agent 化与多模型协同`, url: 'https://example.com/mock/trends', snippet: '多 Agent 协作与工具调用成为下一阶段竞争焦点。' },
  ];
  return items.slice(0, max);
}

async function fetchJson(url: string, init: RequestInit, signal: AbortSignal): Promise<unknown> {
  const timeout = AbortSignal.timeout(SEARCH_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.any([signal, timeout]) });
  } catch (e) {
    if (signal.aborted) throw e;
    if (timeout.aborted) throw new ToolError('搜索请求超时（15s）');
    throw new ToolError(`搜索请求失败：${errorMessage(e)}`);
  }
  const text = await res.text();
  if (!res.ok) throw new ToolError(`搜索服务返回错误 HTTP ${res.status}：${text.slice(0, 300)}`);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ToolError('搜索服务返回的不是合法 JSON');
  }
}

export const webSearchInputSchema = z.object({
  query: z.string().min(1).max(500).describe('搜索关键词'),
  maxResults: z.number().int().min(1).max(10).default(5).describe('返回结果数量'),
});

export const webSearchTool: ToolDefinition<z.infer<typeof webSearchInputSchema>> = {
  name: 'web_search',
  description: '联网搜索网页信息，返回标题、链接与摘要列表。',
  inputSchema: webSearchInputSchema,
  async execute(input, ctx) {
    if (ctx.providerType === 'mock') {
      return { provider: 'mock', query: input.query, results: mockSearchResults(input.query, input.maxResults) };
    }
    const s = ctx.settings;
    if (s.searchProvider === 'none') {
      throw new ToolError('联网搜索尚未配置：请前往「设置 → 内置工具」选择 Tavily / Brave Search / 自定义 Webhook 并填写 API Key。');
    }
    if ((s.searchProvider === 'tavily' || s.searchProvider === 'brave') && !s.searchApiKey) {
      throw new ToolError(`联网搜索（${s.searchProvider}）缺少 API Key：请前往「设置 → 内置工具」填写。`);
    }
    let results: SearchResultItem[] = [];
    if (s.searchProvider === 'tavily') {
      const raw = await fetchJson(
        'https://api.tavily.com/search',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${s.searchApiKey}` },
          body: JSON.stringify({ query: input.query, max_results: input.maxResults }),
        },
        ctx.signal,
      );
      const parsed = TavilyResponse.safeParse(raw);
      if (!parsed.success) throw new ToolError('Tavily 返回结构无法识别');
      results = parsed.data.results.map((r) => ({ title: r.title, url: r.url, snippet: r.content }));
    } else if (s.searchProvider === 'brave') {
      const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(input.query)}&count=${input.maxResults}`;
      const raw = await fetchJson(url, { headers: { accept: 'application/json', 'x-subscription-token': s.searchApiKey } }, ctx.signal);
      const parsed = BraveResponse.safeParse(raw);
      if (!parsed.success) throw new ToolError('Brave Search 返回结构无法识别');
      results = (parsed.data.web?.results ?? []).map((r) => ({ title: r.title, url: r.url, snippet: r.description }));
    } else {
      if (!s.searchEndpoint || !/^https?:\/\//.test(s.searchEndpoint)) {
        throw new ToolError('自定义搜索 Webhook 地址未配置或非法：请前往「设置 → 内置工具」填写 http(s) 地址。');
      }
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (s.searchApiKey) headers.authorization = `Bearer ${s.searchApiKey}`;
      const raw = await fetchJson(s.searchEndpoint, { method: 'POST', headers, body: JSON.stringify({ query: input.query, maxResults: input.maxResults }) }, ctx.signal);
      const parsed = WebhookResponse.safeParse(raw);
      if (!parsed.success) throw new ToolError('自定义 Webhook 返回结构需为 { results: [{ title, url, snippet }] }');
      results = parsed.data.results.map((r) => ({ title: r.title, url: r.url, snippet: r.snippet ?? r.content ?? r.description ?? '' }));
    }
    return { provider: s.searchProvider, query: input.query, results: results.slice(0, input.maxResults) };
  },
};
