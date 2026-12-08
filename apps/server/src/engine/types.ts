import type { CliSessionInfo, JsonSchemaLike, OutputMode, ProviderType, ToolName } from '@agentweave/shared';
import type { z } from 'zod';
import type { ProviderSecretConfig } from '../services/providers';
import type { EffectiveSettings } from '../services/settings';

/** 工具执行期间可感知的错误：会导致节点失败（fail-fast） */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolError';
  }
}

export interface ToolExecContext {
  settings: EffectiveSettings;
  providerType: ProviderType;
  signal: AbortSignal;
  /** 本地服务端口（Mock 回退地址使用） */
  selfBaseUrl: string;
}

export interface ToolDefinition<I = unknown> {
  name: ToolName;
  description: string;
  inputSchema: z.ZodType<I>;
  execute(input: I, ctx: ToolExecContext): Promise<unknown>;
}

export type ToolRegistry = Record<ToolName, ToolDefinition<any>>;

/** 已绑定追踪、权限与步数限制的工具句柄，交给模型适配器调用 */
export interface LlmToolHandle {
  name: ToolName;
  description: string;
  inputSchema: z.ZodType;
  execute(input: unknown): Promise<unknown>;
}

export interface LlmRequest {
  provider: ProviderSecretConfig;
  model: string;
  temperature: number;
  system: string;
  prompt: string;
  agentName: string;
  outputMode: OutputMode;
  outputSchema: JsonSchemaLike | null;
  tools: LlmToolHandle[];
  maxToolSteps: number;
  /** AW 平台全局统一工作目录（未配置时为空串） */
  workspaceRoot: string;
  /** 未配置 workspaceRoot 时的默认本机 CLI 工作目录 */
  defaultCliWorkspace: string;
  signal: AbortSignal;
  onToken(delta: string): void;
  onLog?: (stream: 'stderr' | 'info', text: string) => void;
}

export interface LlmResult {
  text: string;
  promptTokens: number;
  completionTokens: number;
  cliSession?: CliSessionInfo;
}

export interface LlmAdapter {
  generate(req: LlmRequest): Promise<LlmResult>;
}

export type LlmResolver = (type: ProviderType) => LlmAdapter;

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('aborted'));
      return;
    }
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal?.reason ?? new Error('aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
