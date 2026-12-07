import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ServerConfig {
  port: number;
  host: string;
  dbPath: string;
  dataDir: string;
  webDistDir: string;
  secret?: string;
  /** Mock Provider 流式吐字间隔（毫秒） */
  mockTokenDelayMs: number;
}

/** 向上查找 monorepo 根目录（含 workspaces 的 package.json） */
export function findRepoRoot(from: string = process.cwd()): string {
  let dir = path.resolve(from);
  for (;;) {
    const pkg = path.join(dir, 'package.json');
    if (fs.existsSync(pkg)) {
      try {
        const json = JSON.parse(fs.readFileSync(pkg, 'utf8')) as { workspaces?: unknown };
        if (json.workspaces) return dir;
      } catch {
        /* ignore */
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(from);
    dir = parent;
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const root = findRepoRoot();
  const dbPath = env.AGENTWEAVE_DB_PATH ? path.resolve(root, env.AGENTWEAVE_DB_PATH) : path.join(root, 'data', 'agentweave.db');
  const here = path.dirname(fileURLToPath(import.meta.url));
  // src/ 与 dist/ 均位于 apps/server 下一级，web 产物在 apps/web/dist
  const webDistDir = env.AGENTWEAVE_WEB_DIST ? path.resolve(root, env.AGENTWEAVE_WEB_DIST) : path.resolve(here, '../../web/dist');
  return {
    port: Number(env.PORT ?? env.AGENTWEAVE_PORT ?? 8787),
    host: env.HOST ?? '127.0.0.1',
    dbPath,
    dataDir: path.dirname(dbPath),
    webDistDir,
    secret: env.AGENTWEAVE_SECRET || undefined,
    mockTokenDelayMs: Number(env.AGENTWEAVE_MOCK_DELAY_MS ?? 18),
  };
}
