import path from 'node:path';
import { Hono } from 'hono';
import type { ServerConfig } from './config';
import type { AppContext } from './context';
import { redactSecrets, SecretBox } from './crypto';
import { openDatabase } from './db/client';
import { seedIfNeeded } from './db/seed';
import { ChatManager } from './engine/chat-manager';
import type { RunManager } from './engine/run-manager';
import { createApiRouter } from './routes/api';
import { recoverStaleChatMessages } from './services/chat';
import { getProviderSecretConfig, listProviders } from './services/providers';
import { recoverStaleRuns } from './services/runs';
import { getEffectiveSettings } from './services/settings';
import { HttpError } from './util';

export function createServerContext(config: ServerConfig, opts: { skipSeed?: boolean } = {}): AppContext {
  const { sqlite, db } = openDatabase(config.dbPath);
  const secrets = config.secret
    ? SecretBox.fromPassphrase(config.secret)
    : config.dbPath === ':memory:'
      ? SecretBox.random()
      : SecretBox.fromKeyFile(path.join(config.dataDir, '.secret.key'));

  const ctx: AppContext = { db, sqlite, secrets, config };
  if (!opts.skipSeed) seedIfNeeded(ctx);
  recoverStaleRuns(ctx);
  recoverStaleChatMessages(ctx);
  return ctx;
}

function collectKnownSecrets(ctx: AppContext): string[] {
  const out: string[] = [];
  try {
    for (const p of listProviders(ctx)) {
      const cfg = getProviderSecretConfig(ctx, p.id);
      if (cfg?.apiKey) out.push(cfg.apiKey);
    }
    const s = getEffectiveSettings(ctx);
    if (s.searchApiKey) out.push(s.searchApiKey);
  } catch {
    /* ignore */
  }
  return out;
}

export function createApp(ctx: AppContext, runManager: RunManager, chatManager?: ChatManager): Hono {
  const app = new Hono();
  const chats = chatManager ?? new ChatManager(ctx, runManager);

  app.onError((err, c) => {
    if (err instanceof HttpError) {
      return c.json(
        {
          error: err.message,
          ...(err.code ? { code: err.code } : {}),
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
        err.status,
      );
    }
    const secrets = collectKnownSecrets(ctx);
    const raw = err instanceof Error ? (err.stack ?? err.message) : String(err);
    console.error('[AgentWeave Server Error]', redactSecrets(raw, secrets));
    return c.json({ error: '服务器内部错误', code: 'internal_error' }, 500);
  });

  app.route('/api', createApiRouter(ctx, runManager, chats));
  return app;
}
