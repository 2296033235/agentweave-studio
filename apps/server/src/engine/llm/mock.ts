import type { JsonSchemaLike } from '@agentweave/shared';
import { sleep, type LlmAdapter, type LlmRequest, type LlmResult } from '../types';

export interface MockAdapterOptions {
  tokenDelayMs: number;
  selfBaseUrl: string;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function firstLineSummary(prompt: string, maxLen = 60): string {
  const line =
    prompt
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find((s) => s.length > 0 && !s.startsWith('#')) ?? '';
  return line.slice(0, maxLen) || '示例任务';
}

function extractSearchQuery(prompt: string): string {
  const m = /检索关键词[:：]\s*(.+)/.exec(prompt);
  if (m?.[1]?.trim()) return m[1].trim().slice(0, 80);
  const topic = /主题[「“"':：\s]+([^」”"\r\n]{2,60})/.exec(prompt);
  if (topic?.[1]?.trim()) return topic[1].trim();
  return firstLineSummary(prompt, 60);
}

function extractUrl(prompt: string, fallback: string): string {
  const m = /https?:\/\/[^\s"'<>）)]+/.exec(prompt);
  return m?.[0] ?? fallback;
}

function extractFilePath(prompt: string): string {
  const m = /[\w./-]+\.(md|txt|json|csv)/i.exec(prompt);
  return m?.[0] ?? 'README.md';
}

function pickEnumValue(values: unknown[], prompt: string): unknown {
  if (values.length === 0) return '';
  if (values.length === 1) return values[0];
  const deepHint = prompt.length > 60 || /深度|详细|全面|分析|对比|架构|方案|风险|deep|detail|analy/i.test(prompt);
  return deepHint ? values[values.length - 1] : values[0];
}

function synthesizeFromSchema(schema: JsonSchemaLike, key: string, prompt: string, summary: string, depth = 0): unknown {
  if (depth > 6) return summary;
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return pickEnumValue(schema.enum, prompt);
  }
  if ('const' in schema) return schema.const;

  const rawType = Array.isArray(schema.type) ? schema.type.find((t) => typeof t === 'string' && t !== 'null') : schema.type;
  const type = typeof rawType === 'string' ? rawType : isRecord(schema.properties) ? 'object' : 'string';

  switch (type) {
    case 'object': {
      const props = isRecord(schema.properties) ? schema.properties : {};
      const out: Record<string, unknown> = {};
      for (const [k, sub] of Object.entries(props)) {
        out[k] = isRecord(sub) ? synthesizeFromSchema(sub, k, prompt, summary, depth + 1) : `${k}：${summary.slice(0, 30)}`;
      }
      return out;
    }
    case 'array': {
      const itemSchema = isRecord(schema.items) ? schema.items : null;
      const itemType = itemSchema && typeof itemSchema.type === 'string' ? itemSchema.type : 'string';
      return [1, 2, 3].map((idx) => {
        if (itemType === 'string' && !itemSchema?.enum) return `${key || 'item'} #${idx}：${summary.slice(0, 30)}`;
        return itemSchema ? synthesizeFromSchema(itemSchema, `${key}_${idx}`, prompt, summary, depth + 1) : `${key} #${idx}`;
      });
    }
    case 'number':
    case 'integer':
      return 42;
    case 'boolean':
      return true;
    case 'string':
    default: {
      if (/query/i.test(key)) return extractSearchQuery(prompt);
      return `${key || 'value'}：${summary.slice(0, 30)}`;
    }
  }
}

interface ToolRunSummary {
  name: string;
  output: unknown;
}

function formatToolSummaries(runs: ToolRunSummary[]): string {
  const lines: string[] = [];
  for (const run of runs) {
    if (run.name === 'web_search' && isRecord(run.output) && Array.isArray(run.output.results)) {
      lines.push(`- **web_search**（命中 ${run.output.results.length} 条）：`);
      for (const item of run.output.results) {
        if (isRecord(item)) {
          lines.push(`  - [${String(item.title ?? '无标题')}](${String(item.url ?? '#')})：${String(item.snippet ?? '').slice(0, 80)}`);
        }
      }
    } else if (run.name === 'http_request' && isRecord(run.output)) {
      const bodyPreview = String(run.output.body ?? '').replace(/\s+/g, ' ').slice(0, 200);
      lines.push(`- **http_request**（HTTP ${String(run.output.status ?? '')}）：\`${bodyPreview}\``);
    } else {
      const preview = JSON.stringify(run.output)?.slice(0, 180) ?? '';
      lines.push(`- **${run.name}**：\`${preview}\``);
    }
  }
  return lines.join('\n');
}

function extractCurrentInstruction(prompt: string): string {
  const m = /## 当前用户指令\s*\n([\s\S]+)$/.exec(prompt);
  if (m?.[1]?.trim()) return m[1].trim();
  return prompt.trim();
}

function extractAttachedNames(prompt: string): string[] {
  const names: string[] = [];
  const re = /#### 文件：([^\n（(]+)|- (?:图片|二进制)附件：\*\*([^*]+)\*\*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(prompt)) !== null) {
    const name = (m[1] || m[2] || '').trim();
    if (name) names.push(name);
  }
  return names;
}

function buildTextOutput(req: LlmRequest, toolRuns: ToolRunSummary[]): string {
  const userInstruction = extractCurrentInstruction(req.prompt);
  const attachedFiles = extractAttachedNames(req.prompt);
  const fileNotice = attachedFiles.length > 0 ? `\n- **已读取附件**：${attachedFiles.map((f) => `\`${f}\``).join('、')}` : '';

  // 1) PLAN（规划）模式演示输出
  if (req.system.includes('【当前处于 PLAN（规划）模式】')) {
    const sections = [
      `### 执行方案规划（Plan 模式 · ${req.agentName}）`,
      `> 当前处于只读规划模式，已自动屏蔽写入操作。确认下方步骤后可点击 **「按此计划执行」** 直接落地。`,
      `**1. 目标拆解**\n- 核心需求：${userInstruction.slice(0, 140) || '按附件与要求推进'}${fileNotice}`,
      `**2. 建议执行步骤**\n1. **梳理输入与依赖**：核对当前上下文与工作目录环境，确认边界条件。\n2. **分模块落地实现**：按优先级逐步完成核心产出，并实时记录工具调用与中间结果。\n3. **自检与收尾验收**：校验产出完整性、修复异常并输出最终摘要报告。`,
      `**3. 关键风险与确认点**\n- 如涉及本地文件修改，建议在设置页确认 \`workspace_root\` 指向目标目录。`,
    ];
    if (toolRuns.length > 0) sections.push(`**参考工具检索**\n${formatToolSummaries(toolRuns)}`);
    return sections.join('\n\n');
  }

  // 2) GOAL（自主目标推进）模式多轮演示输出
  const goalMatch = /【当前处于 GOAL（自主目标推进）模式 · 第 (\d+)\/(\d+) 轮】/.exec(req.system);
  if (goalMatch) {
    const iter = Number(goalMatch[1] || '1');
    if (iter === 1) {
      const parts = [
        `#### 阶段 1：目标拆解与首轮推进`,
        `已针对「${userInstruction.slice(0, 100)}」完成拆解与首轮落地处理。${fileNotice}`,
        toolRuns.length > 0 ? `**本轮工具执行**\n${formatToolSummaries(toolRuns)}` : '- 已建立初始结构并准备进入自检与收尾阶段。',
        `[GOAL_STATUS: CONTINUE]`,
      ];
      return parts.join('\n\n');
    }
    const parts = [
      `### 目标交付汇总（Goal 模式 · ${req.agentName}）`,
      `> 已通过 **${iter} 轮自主迭代**完成目标拆解、执行落地与结果自检（内置 Mock 演练）。`,
      `**最终成果摘要**\n- 任务目标：${userInstruction.slice(0, 140)}${fileNotice}\n- 阶段 1：完成需求拆解、上下文收集与初稿构建。\n- 阶段 ${iter}：完成质量复核、细节补齐与最终交付整理。`,
      toolRuns.length > 0 ? `**工具执行记录**\n${formatToolSummaries(toolRuns)}` : '',
      `[GOAL_STATUS: DONE]`,
    ].filter(Boolean);
    return parts.join('\n\n');
  }

  const promptCompact = userInstruction.replace(/\s+/g, ' ').trim();
  const understanding = promptCompact.slice(0, 120) || '无输入提示词';
  const bulletLines = userInstruction
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !s.startsWith('#'))
    .slice(0, 3)
    .map((s, i) => `${i + 1}. ${s.slice(0, 60)}`);

  const sections: string[] = [
    `### ${req.agentName} · Mock 输出`,
    `> 模型：\`${req.model}\`（内置模拟，未调用外部 API）`,
    `**任务理解**：${understanding}${fileNotice}`,
  ];
  if (toolRuns.length > 0) {
    sections.push(`**工具结果摘要**\n${formatToolSummaries(toolRuns)}`);
  }
  sections.push(`**要点**\n${bulletLines.length > 0 ? bulletLines.join('\n') : '1. 已完成本地模拟处理并生成结果。'}`);
  return sections.join('\n\n');
}

export class MockAdapter implements LlmAdapter {
  private readonly tokenDelayMs: number;
  private readonly selfBaseUrl: string;

  constructor(opts: MockAdapterOptions) {
    this.tokenDelayMs = Math.max(0, opts.tokenDelayMs);
    this.selfBaseUrl = opts.selfBaseUrl;
  }

  async generate(req: LlmRequest): Promise<LlmResult> {
    if (req.signal.aborted) throw req.signal.reason ?? new Error('aborted');

    if (req.model === 'mock-fail') {
      await sleep(Math.min(this.tokenDelayMs * 2 || 20, 60), req.signal);
      throw new Error('Mock 模型模拟调用失败（model=mock-fail）');
    }

    const delay = req.model === 'mock-fast' ? 0 : req.model === 'mock-slow' ? this.tokenDelayMs * 5 : this.tokenDelayMs;
    const summary = firstLineSummary(req.prompt, 80);

    const toolRuns: ToolRunSummary[] = [];
    for (const handle of req.tools) {
      if (req.signal.aborted) throw req.signal.reason ?? new Error('aborted');
      let args: Record<string, unknown>;
      switch (handle.name) {
        case 'web_search':
          args = { query: extractSearchQuery(req.prompt), maxResults: 3 };
          break;
        case 'http_request':
          args = { method: 'GET', url: extractUrl(req.prompt, `${this.selfBaseUrl}/api/mock/market-data`) };
          break;
        case 'fs_read':
          args = { path: extractFilePath(req.prompt) };
          break;
        case 'fs_write':
          args = { path: 'agentweave-output/mock-output.md', content: `# Mock 输出\n\n${summary}\n`, mode: 'overwrite' };
          break;
      }
      const output = await handle.execute(args);
      toolRuns.push({ name: handle.name, output });
    }

    let text: string;
    if (req.outputMode === 'json') {
      const obj = req.outputSchema
        ? synthesizeFromSchema(req.outputSchema, '', req.prompt, summary)
        : { summary };
      text = JSON.stringify(obj, null, 2);
    } else {
      text = buildTextOutput(req, toolRuns);
    }

    // 按每 4 个字符分块流式输出
    const chunkSize = 4;
    for (let i = 0; i < text.length; i += chunkSize) {
      if (req.signal.aborted) throw req.signal.reason ?? new Error('aborted');
      const delta = text.slice(i, i + chunkSize);
      req.onToken(delta);
      if (delay > 0 && i + chunkSize < text.length) {
        await sleep(delay, req.signal);
      }
    }
    if (req.signal.aborted) throw req.signal.reason ?? new Error('aborted');

    return {
      text,
      promptTokens: Math.ceil((req.system.length + req.prompt.length) / 4),
      completionTokens: Math.ceil(text.length / 4),
    };
  }
}
