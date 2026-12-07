import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { serve } from '@hono/node-server';
import type { Hono } from 'hono';
import { createApp, createServerContext } from './app';
import { loadConfig, type ServerConfig } from './config';
import { createLlmResolver } from './engine/llm/factory';
import { RunManager } from './engine/run-manager';
import { createToolRegistry } from './engine/tools';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
};

function attachStaticFrontend(app: Hono, distDir: string): boolean {
  const indexFile = path.join(distDir, 'index.html');
  if (!fs.existsSync(indexFile)) return false;

  const root = path.resolve(distDir);
  app.get('*', (c) => {
    if (c.req.path === '/api' || c.req.path.startsWith('/api/')) {
      return c.json({ error: '接口不存在' }, 404);
    }
    let reqPath = '/';
    try {
      reqPath = decodeURIComponent(c.req.path);
    } catch {
      return c.text('Bad Request', 400);
    }
    const relPath = reqPath.replace(/^\/+/, '');
    const candidate = path.resolve(root, relPath);
    const rel = path.relative(root, candidate);
    const safe = rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);

    let fileToServe = indexFile;
    if (safe && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      fileToServe = candidate;
    }
    const ext = path.extname(fileToServe).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
    const body = fs.readFileSync(fileToServe);
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': contentType,
        ...(fileToServe === indexFile ? { 'cache-control': 'no-cache' } : { 'cache-control': 'public, max-age=31536000, immutable' }),
      },
    });
  });

  return true;
}

/** 探测指定端口是否空闲；传 0 时由操作系统分配一个可用空闲端口 */
function probePort(host: string, preferredPort: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const tester = net.createServer();
    tester.unref();
    tester.once('error', reject);
    tester.listen(preferredPort, host, () => {
      const addr = tester.address();
      const port = typeof addr === 'object' && addr ? addr.port : preferredPort;
      tester.close(() => resolve(port));
    });
  });
}

async function resolveListenPort(host: string, port: number, fallbackToRandomPort: boolean): Promise<number> {
  if (port === 0) return probePort(host, 0);
  if (!fallbackToRandomPort) return port;
  try {
    return await probePort(host, port);
  } catch {
    return probePort(host, 0);
  }
}

export interface StartServerOptions extends Partial<ServerConfig> {
  /** 当首选端口被占用时自动改用系统分配的空闲端口（桌面端推荐开启） */
  fallbackToRandomPort?: boolean;
  /** 是否静默控制台启动日志 */
  quiet?: boolean;
}

export interface RunningServer {
  host: string;
  port: number;
  url: string;
  dbPath: string;
  hasStatic: boolean;
  close: () => Promise<void>;
}

export async function startServer(options: StartServerOptions = {}): Promise<RunningServer> {
  const base = loadConfig();
  const host = options.host ?? base.host;
  const preferredPort = options.port ?? base.port;
  const port = await resolveListenPort(host, preferredPort, Boolean(options.fallbackToRandomPort));
  const dbPath = options.dbPath ?? base.dbPath;

  const config: ServerConfig = {
    ...base,
    ...options,
    host,
    port,
    dbPath,
    dataDir: options.dataDir ?? (dbPath === ':memory:' ? base.dataDir : path.dirname(dbPath)),
  };

  const ctx = createServerContext(config);
  const selfBaseUrl = `http://127.0.0.1:${config.port}`;
  const runManager = new RunManager(ctx, {
    getAdapter: createLlmResolver({ tokenDelayMs: config.mockTokenDelayMs, selfBaseUrl }),
    tools: createToolRegistry(),
    selfBaseUrl,
  });

  const app = createApp(ctx, runManager);
  const hasStatic = attachStaticFrontend(app, config.webDistDir);

  const server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
    const s = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, () => {
      resolve(s);
    });
    s.once('error', reject);
  });

  const url = `http://${config.host}:${config.port}`;
  if (!options.quiet) {
    console.log(`AgentWeave Studio 服务已启动：${url}`);
    console.log(`SQLite 数据库：${config.dbPath}`);
    console.log(hasStatic ? `已托管前端静态产物：${config.webDistDir}` : '未检测到前端构建产物（开发模式请通过 Vite 访问）');
  }

  let closed = false;
  const close = () =>
    new Promise<void>((resolve) => {
      if (closed) {
        resolve();
        return;
      }
      closed = true;
      server.close(() => {
        try {
          ctx.sqlite.close();
        } catch {
          /* ignore */
        }
        resolve();
      });
    });

  return { host: config.host, port: config.port, url, dbPath: config.dbPath, hasStatic, close };
}
