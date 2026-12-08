import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fsReadTool, fsWriteTool, httpRequestTool } from '../src/engine/tools';
import { ToolError, type ToolExecContext } from '../src/engine/types';

const tmpDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agentweave-sandbox-'));
  tmpDirs.push(dir);
  return dir;
}

function makeToolCtx(workspaceRoot: string): ToolExecContext {
  return {
    settings: {
      workspaceRoot,
      searchProvider: 'none',
      searchApiKey: '',
      searchEndpoint: '',
      maxConcurrency: 4,
      nodeTimeoutMs: 120000,
      maxToolSteps: 5,
      maxRetries: 0,
    },
    providerType: 'mock',
    signal: new AbortController().signal,
    selfBaseUrl: 'http://127.0.0.1:8787',
  };
}

afterEach(async () => {
  while (tmpDirs.length) {
    const dir = tmpDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('内置工具安全护栏', () => {
  it('7a. 未配置 workspace_root 时拒绝 fs_read 与 fs_write', async () => {
    const ctx = makeToolCtx('');
    await expect(fsReadTool.execute({ path: 'a.txt' }, ctx)).rejects.toThrow(/未配置/);
    await expect(fsWriteTool.execute({ path: 'a.txt', content: 'hi', mode: 'overwrite' }, ctx)).rejects.toThrow(ToolError);
  });

  it('7b. 拒绝 ../ 路径穿越与沙箱外绝对路径', async () => {
    const root = await makeTempDir();
    const ctx = makeToolCtx(root);
    const outsideAbs = path.resolve(root, '..', 'outside.txt');

    await expect(fsReadTool.execute({ path: '../outside.txt' }, ctx)).rejects.toThrow(/越界/);
    await expect(fsWriteTool.execute({ path: '../outside.txt', content: 'x', mode: 'overwrite' }, ctx)).rejects.toThrow(/越界/);
    await expect(fsReadTool.execute({ path: 'sub/../../outside.txt' }, ctx)).rejects.toThrow(/越界/);
    await expect(fsWriteTool.execute({ path: outsideAbs, content: 'x', mode: 'overwrite' }, ctx)).rejects.toThrow(/越界/);
  });

  it('7c. 沙箱内正常自动建目录写入并读取成功', async () => {
    const root = await makeTempDir();
    const ctx = makeToolCtx(root);

    const w = (await fsWriteTool.execute({ path: 'notes/sub/report.md', content: '# 报告\n内容', mode: 'overwrite' }, ctx)) as {
      path: string;
      bytesWritten: number;
    };
    expect(w.path).toBe('notes/sub/report.md');
    expect(w.bytesWritten).toBeGreaterThan(0);

    const r = (await fsReadTool.execute({ path: 'notes/sub/report.md' }, ctx)) as { content: string };
    expect(r.content).toBe('# 报告\n内容');
  });

  it('7d. http_request 拒绝 file:// 等非 http(s) 协议', async () => {
    const ctx = makeToolCtx('');
    await expect(httpRequestTool.execute({ url: 'file:///C:/Windows/win.ini', method: 'GET' }, ctx)).rejects.toThrow(/仅允许 http/);
  });
});
