import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { dynamicTool, generateText, stepCountIs, streamText, type LanguageModel, type ToolSet } from 'ai';
import type { ProviderTestResult, ProviderType } from '@agentweave/shared';
import { redactSecrets } from '../../crypto';
import type { ProviderSecretConfig } from '../../services/providers';
import { errorMessage, type LlmAdapter, type LlmRequest, type LlmResult } from '../types';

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
}): Promise<ProviderTestResult> {
  const started = Date.now();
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
