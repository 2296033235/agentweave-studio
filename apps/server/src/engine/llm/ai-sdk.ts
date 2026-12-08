import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { dynamicTool, generateText, stepCountIs, streamText, type LanguageModel, type ToolSet } from 'ai';
import type { CliPresetId, ProviderModelItem, ProviderModelsResult, ProviderTestResult, ProviderType } from '@agentweave/shared';
import { redactSecrets } from '../../crypto';
import type { ProviderSecretConfig } from '../../services/providers';
import { errorMessage, type LlmAdapter, type LlmRequest, type LlmResult } from '../types';
import { listLocalCliModels, testLocalCliProvider } from './local-cli';

function normalizeOllamaBaseUrl(raw: string): string {
  const base = (raw.trim() || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  return base.endsWith('/v1') ? base : `${base}/v1`;
}

export function createLanguageModel(provider: Pick<ProviderSecretConfig, 'type' | 'baseUrl' | 'apiKey'>, model: string): LanguageModel {
  switch (provider.type) {
    case 'openai_compatible': {
      const base = provider.baseUrl.trim();
      if (!base) {
        return createOpenAI({ apiKey: provider.apiKey }).chat(model);
      }
      return createOpenAICompatible({
        name: 'openai-compatible',
        baseURL: base.replace(/\/+$/, ''),
        apiKey: provider.apiKey || undefined,
      })(model);
    }
    case 'google_gemini':
      return createGoogleGenerativeAI({
        apiKey: provider.apiKey,
        baseURL: provider.baseUrl.trim() || undefined,
      })(model);
    case 'ollama':
      return createOpenAICompatible({
        name: 'ollama',
        baseURL: normalizeOllamaBaseUrl(provider.baseUrl),
        apiKey: provider.apiKey || 'ollama',
      })(model);
    case 'local_cli':
      throw new Error('本机 CLI Agent 不应走 AiSdkAdapter');
    case 'mock':
      throw new Error('Mock Provider 不应走 AiSdkAdapter');
  }
}

export class AiSdkAdapter implements LlmAdapter {
  async generate(req: LlmRequest): Promise<LlmResult> {
    if (req.signal.aborted) throw req.signal.reason ?? new Error('aborted');
    const model = createLanguageModel(req.provider, req.model);

    let tools: ToolSet | undefined;
    if (req.tools.length > 0) {
      tools = {};
      for (const handle of req.tools) {
        tools[handle.name] = dynamicTool({
          description: handle.description,
          inputSchema: handle.inputSchema,
          execute: async (input) => handle.execute(input),
        });
      }
    }

    const result = streamText({
      model,
      system: req.system || undefined,
      prompt: req.prompt,
      temperature: req.temperature,
      tools,
      stopWhen: stepCountIs(req.maxToolSteps + 1),
      abortSignal: req.signal,
      maxRetries: 1,
    });

    let text = '';
    let streamErr: unknown = null;
    for await (const part of result.fullStream) {
      if (part.type === 'text-delta') {
        text += part.text;
        req.onToken(part.text);
      } else if (part.type === 'error') {
        streamErr = part.error;
      }
    }
    if (req.signal.aborted) throw req.signal.reason ?? new Error('aborted');
    if (streamErr) {
      throw streamErr instanceof Error ? streamErr : new Error(errorMessage(streamErr));
    }

    const usage = await result.totalUsage;
    return {
      text,
      promptTokens: usage.inputTokens ?? 0,
      completionTokens: usage.outputTokens ?? 0,
    };
  }
}

export async function testProviderConnection(cfg: {
  type: ProviderType;
  baseUrl: string;
  apiKey: string;
  model: string;
  cliPreset?: CliPresetId | '';
}): Promise<ProviderTestResult> {
  const started = Date.now();
  if (cfg.type === 'local_cli') {
    return testLocalCliProvider({ baseUrl: cfg.baseUrl, cliPreset: cfg.cliPreset });
  }
  if (cfg.type === 'mock') {
    return {
      ok: true,
      latencyMs: Date.now() - started,
      message: '内置 Mock Provider 就绪（本地零依赖模拟）',
      sample: 'pong',
    };
  }
  if (!cfg.model.trim()) {
    return { ok: false, latencyMs: 0, message: '请填写模型名称后再测试连通性' };
  }
  if ((cfg.type === 'google_gemini' || (cfg.type === 'openai_compatible' && !cfg.baseUrl.trim())) && !cfg.apiKey.trim()) {
    return { ok: false, latencyMs: 0, message: '请填写 API Key 后再测试连通性' };
  }
  try {
    const model = createLanguageModel(cfg, cfg.model.trim());
    const res = await generateText({
      model,
      prompt: 'Reply with the single word: pong',
      maxOutputTokens: 64,
      abortSignal: AbortSignal.timeout(20_000),
      maxRetries: 0,
    });
    return {
      ok: true,
      latencyMs: Date.now() - started,
      message: '连通性测试通过',
      sample: res.text.trim().slice(0, 120),
    };
  } catch (err) {
    const rawMsg = errorMessage(err);
    const safeMsg = redactSecrets(rawMsg, cfg.apiKey ? [cfg.apiKey] : []);
    return {
      ok: false,
      latencyMs: Date.now() - started,
      message: `连接失败：${safeMsg}`,
    };
  }
}

const MODELS_FETCH_TIMEOUT_MS = 15_000;

function normalizeHttpUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  const u = new URL(trimmed);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error(`仅支持 http:// 或 https:// 地址，已拒绝：${u.protocol}`);
  }
  return trimmed;
}

function dedupeAndSortModels(items: ProviderModelItem[]): ProviderModelItem[] {
  const map = new Map<string, ProviderModelItem>();
  for (const item of items) {
    const id = item.id.trim();
    if (!id) continue;
    if (!map.has(id)) map.set(id, { id, ...(item.label && item.label !== id ? { label: item.label } : {}) });
  }
  return [...map.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function extractOpenAiModels(payload: unknown): ProviderModelItem[] {
  const list = Array.isArray(payload)
    ? payload
    : typeof payload === 'object' && payload !== null
      ? ((payload as Record<string, unknown>).data ?? (payload as Record<string, unknown>).models)
      : null;
  if (!Array.isArray(list)) return [];
  const out: ProviderModelItem[] = [];
  for (const entry of list) {
    if (typeof entry === 'string') {
      out.push({ id: entry });
    } else if (typeof entry === 'object' && entry !== null) {
      const rec = entry as Record<string, unknown>;
      const rawId = typeof rec.id === 'string' ? rec.id : typeof rec.name === 'string' ? rec.name : '';
      const label = typeof rec.display_name === 'string' ? rec.display_name : typeof rec.displayName === 'string' ? rec.displayName : undefined;
      if (rawId) out.push({ id: rawId, label });
    }
  }
  return dedupeAndSortModels(out);
}

async function fetchJsonChecked(url: string, headers: Record<string, string>): Promise<{ status: number; ok: boolean; json: unknown; text: string }> {
  const res = await fetch(url, {
    method: 'GET',
    headers: { accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(MODELS_FETCH_TIMEOUT_MS),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, ok: res.ok, json, text };
}

/** 从上游提供方获取可用模型列表（OpenAI 兼容 / Google Gemini / Ollama / 本机 CLI / Mock） */
export async function fetchProviderModels(cfg: {
  type: ProviderType;
  baseUrl: string;
  apiKey: string;
  cliPreset?: CliPresetId | '';
}): Promise<ProviderModelsResult> {
  const started = Date.now();
  const secrets = cfg.apiKey ? [cfg.apiKey] : [];

  if (cfg.type === 'local_cli') {
    return listLocalCliModels(cfg.cliPreset ?? '');
  }

  if (cfg.type === 'mock') {
    return {
      ok: true,
      latencyMs: Date.now() - started,
      message: '已加载内置 Mock 模型列表',
      models: [
        { id: 'mock-stream', label: 'mock-stream（流式默认）' },
        { id: 'mock-fast', label: 'mock-fast（零延迟）' },
        { id: 'mock-slow', label: 'mock-slow（5 倍延迟，测试取消/并发）' },
        { id: 'mock-fail', label: 'mock-fail（模拟报错，测试熔断）' },
      ],
    };
  }

  try {
    if (cfg.type === 'openai_compatible') {
      const base = normalizeHttpUrl(cfg.baseUrl.trim() || 'https://api.openai.com/v1');
      if (!cfg.baseUrl.trim() && !cfg.apiKey.trim()) {
        return { ok: false, latencyMs: 0, message: '使用 OpenAI 官方地址时请先填写 API Key', models: [] };
      }
      const headers: Record<string, string> = {};
      if (cfg.apiKey.trim()) headers.authorization = `Bearer ${cfg.apiKey.trim()}`;

      // 优先尝试 <base>/models；若 404 且 URL 不含 /v1，自动补 /v1/models 回退一次
      const primaryUrl = base.endsWith('/models') ? base : `${base}/models`;
      let resp = await fetchJsonChecked(primaryUrl, headers);
      if (!resp.ok && resp.status === 404 && !/\/v\d+(\/|$)/i.test(new URL(base).pathname) && !base.endsWith('/models')) {
        resp = await fetchJsonChecked(`${base}/v1/models`, headers);
      }
      if (!resp.ok) {
        const snippet = redactSecrets(resp.text.slice(0, 240), secrets);
        return {
          ok: false,
          latencyMs: Date.now() - started,
          message: `获取模型失败（HTTP ${resp.status}）：${snippet || '请检查 Base URL 与 API Key'}`,
          models: [],
        };
      }
      const models = extractOpenAiModels(resp.json);
      if (models.length === 0) {
        return {
          ok: false,
          latencyMs: Date.now() - started,
          message: '上游返回成功，但未解析到任何模型 ID（请确认接口支持 OpenAI /models 格式）',
          models: [],
        };
      }
      return {
        ok: true,
        latencyMs: Date.now() - started,
        message: `已获取 ${models.length} 个模型`,
        models,
      };
    }

    if (cfg.type === 'google_gemini') {
      const base = normalizeHttpUrl(cfg.baseUrl.trim() || 'https://generativelanguage.googleapis.com/v1beta');
      if (!cfg.apiKey.trim()) {
        return { ok: false, latencyMs: 0, message: '获取 Google Gemini 模型列表前请先填写 API Key', models: [] };
      }
      const endpoint = base.endsWith('/models') ? base : `${base}/models`;
      const url = `${endpoint}${endpoint.includes('?') ? '&' : '?'}key=${encodeURIComponent(cfg.apiKey.trim())}&pageSize=200`;
      const resp = await fetchJsonChecked(url, { 'x-goog-api-key': cfg.apiKey.trim() });
      if (!resp.ok) {
        const snippet = redactSecrets(resp.text.slice(0, 240), secrets);
        return {
          ok: false,
          latencyMs: Date.now() - started,
          message: `获取 Gemini 模型失败（HTTP ${resp.status}）：${snippet || '请检查 Base URL 与 API Key'}`,
          models: [],
        };
      }
      const rawModels =
        typeof resp.json === 'object' && resp.json !== null && Array.isArray((resp.json as Record<string, unknown>).models)
          ? ((resp.json as Record<string, unknown>).models as Record<string, unknown>[])
          : [];
      const items: ProviderModelItem[] = [];
      for (const m of rawModels) {
        const methods = Array.isArray(m.supportedGenerationMethods) ? (m.supportedGenerationMethods as unknown[]) : null;
        if (methods && methods.length > 0 && !methods.includes('generateContent')) continue;
        const rawName = typeof m.name === 'string' ? m.name : '';
        const id = rawName.replace(/^models\//, '').trim();
        const displayName = typeof m.displayName === 'string' ? m.displayName.trim() : undefined;
        if (id) items.push({ id, label: displayName && displayName !== id ? `${id} (${displayName})` : undefined });
      }
      const models = dedupeAndSortModels(items);
      if (models.length === 0) {
        return { ok: false, latencyMs: Date.now() - started, message: '未找到支持 generateContent 的 Gemini 模型', models: [] };
      }
      return { ok: true, latencyMs: Date.now() - started, message: `已获取 ${models.length} 个 Gemini 模型`, models };
    }

    // ollama
    const rawBase = normalizeHttpUrl(cfg.baseUrl.trim() || 'http://127.0.0.1:11434');
    const ollamaRoot = rawBase.replace(/\/v1$/i, '');
    const headers: Record<string, string> = {};
    if (cfg.apiKey.trim()) headers.authorization = `Bearer ${cfg.apiKey.trim()}`;

    const tagsResp = await fetchJsonChecked(`${ollamaRoot}/api/tags`, headers).catch(() => null);
    if (tagsResp?.ok && typeof tagsResp.json === 'object' && tagsResp.json !== null) {
      const arr = (tagsResp.json as Record<string, unknown>).models;
      if (Array.isArray(arr)) {
        const models = dedupeAndSortModels(
          arr
            .map((m) => (typeof m === 'object' && m !== null && typeof (m as Record<string, unknown>).name === 'string' ? { id: (m as Record<string, unknown>).name as string } : null))
            .filter((x): x is ProviderModelItem => x !== null),
        );
        return {
          ok: models.length > 0,
          latencyMs: Date.now() - started,
          message: models.length > 0 ? `已从本地 Ollama 获取 ${models.length} 个模型` : 'Ollama 服务在线，但尚未拉取任何本地模型（可运行 ollama pull）',
          models,
        };
      }
    }

    // 回退到 Ollama OpenAI 兼容 /v1/models
    const v1Resp = await fetchJsonChecked(`${ollamaRoot}/v1/models`, headers);
    if (!v1Resp.ok) {
      const snippet = redactSecrets(v1Resp.text.slice(0, 240), secrets);
      return {
        ok: false,
        latencyMs: Date.now() - started,
        message: `获取 Ollama 模型失败（HTTP ${v1Resp.status}）：${snippet || '请确认 Ollama 已启动'}`,
        models: [],
      };
    }
    const models = extractOpenAiModels(v1Resp.json);
    return {
      ok: models.length > 0,
      latencyMs: Date.now() - started,
      message: models.length > 0 ? `已获取 ${models.length} 个模型` : 'Ollama 未返回任何可用模型',
      models,
    };
  } catch (err) {
    const safeMsg = redactSecrets(errorMessage(err), secrets);
    return {
      ok: false,
      latencyMs: Date.now() - started,
      message: `获取模型失败：${safeMsg}`,
      models: [],
    };
  }
}
