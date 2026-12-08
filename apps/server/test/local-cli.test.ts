import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildChildEnv,
  buildCliInvocation,
  buildResumeCommand,
  inspectNpmCmdShim,
  parseCliJsonLine,
  resolveCliExecutable,
} from '../src/engine/llm/local-cli';
import { createAgent } from '../src/services/agents';
import { createProvider } from '../src/services/providers';
import { updateSettings } from '../src/services/settings';
import { createWorkflow } from '../src/services/workflows';
import { makeTestEnv, type TestEnv } from './helpers';

const envs: TestEnv[] = [];
const tmpDirs: string[] = [];

function setup() {
  const env = makeTestEnv();
  envs.push(env);
  return env;
}

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agentweave-cli-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (envs.length) envs.pop()?.cleanup();
  while (tmpDirs.length) {
    const d = tmpDirs.pop()!;
    await fs.rm(d, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('本机 CLI Agent 自动检测与流式执行', () => {
  it('1. GET /api/cli-agents/detect 返回全部内置 CLI 检测清单', async () => {
    const { app } = setup();
    const res = await app.request('/api/cli-agents/detect');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { agents: { presetId: string; command: string; found: boolean }[] };
    const ids = body.agents.map((a) => a.presetId);
    expect(ids).toContain('claude');
    expect(ids).toContain('codex');
    expect(ids).toContain('gemini');
    expect(ids).toContain('openclaw');
    expect(ids).toContain('opencode');
    expect(ids).toContain('aider');
    expect(ids).toContain('agy');
  });

  it('2. Codex / Claude 流式 JSON 解析器提取文本、Token 与 resume 接管命令', () => {
    const codexState = { streamedText: '', finalResultText: '', sessionId: undefined as string | undefined, promptTokens: 0, completionTokens: 0 };
    expect(parseCliJsonLine('{"type":"thread.started","thread_id":"thr_01abc"}', codexState).delta).toBe('');
    const d1 = parseCliJsonLine('{"type":"item.completed","item":{"type":"agent_message","text":"代码审查完成"}}', codexState);
    expect(d1.delta).toBe('代码审查完成');
    parseCliJsonLine('{"type":"turn.completed","usage":{"input_tokens":120,"output_tokens":45}}', codexState);
    expect(codexState.sessionId).toBe('thr_01abc');
    expect(codexState.promptTokens).toBe(120);
    expect(codexState.completionTokens).toBe(45);
    expect(buildResumeCommand('codex', codexState.sessionId)).toBe('codex resume thr_01abc');

    const claudeState = { streamedText: '', finalResultText: '', sessionId: undefined as string | undefined, promptTokens: 0, completionTokens: 0 };
    parseCliJsonLine('{"type":"system","session_id":"sess_xyz99"}', claudeState);
    expect(parseCliJsonLine('{"type":"stream_event","event":{"type":"content_block_delta","delta":{"text":"你好"}}}', claudeState).delta).toBe('你好');
    expect(buildResumeCommand('claude', claudeState.sessionId)).toBe('claude --resume sess_xyz99');

    // 验证安全沙箱参数默认包含 workspace-write
    const inv = buildCliInvocation({ presetId: 'codex', model: 'o4-mini', system: 'SYS', prompt: 'Hi', extraArgs: [], cwd: '/tmp' });
    expect(inv.args).toContain('--sandbox');
    expect(inv.args).toContain('workspace-write');
    expect(inv.stdinText).toContain('Hi');
  });

  it('3. 端到端通过 custom 本机 CLI 执行工作流：接收 stdin、在 AW 统一工作目录产出文件并记录 cliSession', async () => {
    const env = setup();
    const workspace = await makeTempDir();
    updateSettings(env.ctx, { workspaceRoot: workspace });

    // 编写一个模拟本地 CLI 脚本：读取 stdin，向当前工作目录写文件，并流式输出到 stdout
    const scriptPath = path.join(workspace, 'mock-cli-agent.mjs');
    await fs.writeFile(
      scriptPath,
      `import fs from 'node:fs';
let input = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) input += chunk;
fs.writeFileSync('cli-artifact.txt', 'FROM_CLI:' + input.trim(), 'utf8');
process.stderr.write('CLI_DIAG:step-1-complete\\n');
process.stdout.write('CLI_REPLY:' + input.trim());
`,
      'utf8',
    );

    const prov = createProvider(env.ctx, {
      name: '测试本地脚本 CLI',
      type: 'local_cli',
      baseUrl: process.execPath,
      defaultModel: '',
      cliPreset: 'custom',
      cliArgs: [scriptPath],
    });

    // 连通性测试应通过
    const testRes = await env.app.request('/api/providers/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: prov.id, type: 'local_cli', baseUrl: prov.baseUrl, cliPreset: 'custom' }),
    });
    const testJson = (await testRes.json()) as { result: { ok: boolean } };
    expect(testJson.result.ok).toBe(true);

    const agent = createAgent(env.ctx, {
      name: '本机执行器',
      roleType: 'worker',
      description: '',
      avatarColor: '#7c3aed',
      providerId: prov.id,
      modelName: '', // local_cli 允许留空模型名
      temperature: 0.5,
      systemPrompt: '',
      outputMode: 'text',
      outputSchemaJson: '',
      enabledTools: [],
    });

    const wf = createWorkflow(env.ctx, {
      name: 'CLI 端到端测试',
      description: '',
      graph: {
        viewport: { x: 0, y: 0, zoom: 1 },
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: '开始', fields: [{ name: 'task', label: '任务', required: true, defaultValue: '', multiline: false }] } },
          { id: 'w1', type: 'worker_agent', position: { x: 150, y: 0 }, data: { label: 'CLI 节点', agentId: agent.id, overrides: {}, promptTemplate: '{{start.task}}' } },
          { id: 'end', type: 'end', position: { x: 300, y: 0 }, data: { label: '结束', outputTemplate: '{{w1.output}}' } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'w1' },
          { id: 'e2', source: 'w1', target: 'end' },
        ],
      },
    });

    const { runId } = env.runManager.startRun(wf.id, { task: '整理周报' });
    const res = await env.runManager.waitForRun(runId);
    expect(res?.status).toBe('completed');

    const detail = env.runManager.getDetail(runId);
    expect(detail.finalOutput).toBe('CLI_REPLY:整理周报');
    const w1 = detail.nodes.find((n) => n.nodeId === 'w1');
    expect(w1?.cliSession?.cwd).toBe(path.resolve(workspace));
    expect(w1?.cliSession?.usingDefaultWorkspace).toBe(false);
    expect(w1?.stderrLog).toContain('[CLI]');
    expect(w1?.stderrLog).toContain('CLI_DIAG:step-1-complete');

    // 验证 CLI 确实把文件写在了 AW 统一工作目录内
    const written = await fs.readFile(path.join(workspace, 'cli-artifact.txt'), 'utf8');
    expect(written).toBe('FROM_CLI:整理周报');
  });

  it('4. 跨平台适配：悬空 npm .cmd 自动过滤、子进程 PATH 补全与非 PATH 可执行文件接管命令', async () => {
    const dir = await makeTempDir();
    // 1) buildChildEnv 把可执行文件所在目录注入子进程 PATH（兼容 Windows Path 大小写）
    const fakeExe = path.join(dir, process.platform === 'win32' ? 'fake-agent.exe' : 'fake-agent');
    const env = buildChildEnv(fakeExe, false);
    const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
    expect(env[pathKey]).toContain(dir);

    // 2) 非系统 PATH 的带空格路径（如 WindowsApps Codex）生成可直接执行的接管命令
    const bundledResume = buildResumeCommand('codex', 'thr_99', path.join(dir, 'Program Files', 'codex.exe'));
    expect(bundledResume).toContain('thr_99');
    expect(bundledResume).toContain('codex.exe');

    // 3) Codex 参数自动携带 -C 工作目录
    const inv = buildCliInvocation({ presetId: 'codex', model: '', system: '', prompt: 'hi', extraArgs: [], cwd: dir });
    expect(inv.args).toContain('-C');
    expect(inv.args).toContain(dir);

    // 4) Windows 悬空 npm .cmd 壳（目标 JS 不存在）应被过滤，避免卸载残留误报
    if (process.platform === 'win32') {
      const danglingCmd = path.join(dir, 'dangling-tool.cmd');
      await fs.writeFile(
        danglingCmd,
        '@ECHO off\r\n"%_prog%" "%dp0%\\node_modules\\gone\\cli.mjs" %*\r\n',
        'utf8',
      );
      const inspected = inspectNpmCmdShim(danglingCmd);
      expect(inspected.foundRef).toBe(true);
      expect(inspected.scriptPath).toBeNull();
      expect(resolveCliExecutable(danglingCmd)).toBeNull();
    }
  });
});
