import type { Hono } from 'hono';
import { createApp, createServerContext } from '../src/app';
import type { ServerConfig } from '../src/config';
import type { AppContext } from '../src/context';
import { ChatManager } from '../src/engine/chat-manager';
import { createLlmResolver } from '../src/engine/llm/factory';
import { RunManager } from '../src/engine/run-manager';
import { createToolRegistry } from '../src/engine/tools';
import type { LlmResolver, ToolRegistry } from '../src/engine/types';

export interface TestEnv {
  ctx: AppContext;
  runManager: RunManager;
  chatManager: ChatManager;
  app: Hono;
  cleanup: () => void;
}

export function makeTestEnv(
  opts: {
    getAdapter?: LlmResolver;
    tools?: Partial<ToolRegistry>;
    mockTokenDelayMs?: number;
    skipSeed?: boolean;
    dataDir?: string;
  } = {},
): TestEnv {
  const config: ServerConfig = {
    port: 18787,
    host: '127.0.0.1',
    dbPath: ':memory:',
    dataDir: opts.dataDir ?? '.',
    webDistDir: '.',
    mockTokenDelayMs: opts.mockTokenDelayMs ?? 0,
  };
  const ctx = createServerContext(config, { skipSeed: opts.skipSeed });
  const selfBaseUrl = `http://127.0.0.1:${config.port}`;
  const runManager = new RunManager(ctx, {
    getAdapter: opts.getAdapter ?? createLlmResolver({ tokenDelayMs: config.mockTokenDelayMs, selfBaseUrl }),
    tools: createToolRegistry(opts.tools),
    selfBaseUrl,
  });
  const chatManager = new ChatManager(ctx, runManager);
  const app = createApp(ctx, runManager, chatManager);
  return {
    ctx,
    runManager,
    chatManager,
    app,
    cleanup: () => {
      try {
        ctx.sqlite.close();
      } catch {
        /* ignore */
      }
    },
  };
}
