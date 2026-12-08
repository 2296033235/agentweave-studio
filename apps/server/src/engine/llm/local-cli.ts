import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  CliPresetId,
  CliSessionInfo,
  DetectedCliAgent,
  ProviderModelItem,
  ProviderModelsResult,
  ProviderTestResult,
} from '@agentweave/shared';
import { errorMessage, type LlmAdapter, type LlmRequest, type LlmResult } from '../types';

export interface CliPresetMeta {
  presetId: CliPresetId;
  name: string;
  command: string;
  description: string;
  defaultModel: string;
  supportsResume: boolean;
  recommendedModels: ProviderModelItem[];
}

export const CLI_PRESET_LIST: CliPresetMeta[] = [
  {
    presetId: 'claude',
    name: 'Claude Code CLI',
    command: 'claude',
    description: 'Anthropic 官方编码 Agent CLI（复用本机登录态，支持流式 JSON 与 session 接管）',
    defaultModel: '',
    supportsResume: true,
    recommendedModels: [
      { id: '', label: '（留空：使用 Claude Code 默认模型）' },
      { id: 'sonnet', label: 'sonnet（默认均衡）' },
      { id: 'opus', label: 'opus（高阶推理）' },
      { id: 'haiku', label: 'haiku（快速轻量）' },
    ],
  },
  {
    presetId: 'codex',
    name: 'OpenAI Codex CLI',
    command: 'codex',
    description: 'OpenAI 官方编码 Agent CLI（workspace-write 安全沙箱，支持 codex resume 接管对话）',
    defaultModel: '',
    supportsResume: true,
    recommendedModels: [
      { id: '', label: '（留空：使用 Codex 本机默认模型）' },
      { id: 'gpt-5-codex', label: 'gpt-5-codex' },
      { id: 'o4-mini', label: 'o4-mini' },
      { id: 'o3', label: 'o3' },
    ],
  },
  {
    presetId: 'gemini',
    name: 'Gemini CLI',
    command: 'gemini',
    description: 'Google 官方 Gemini 终端 Agent（支持流式输出与会话恢复）',
    defaultModel: '',
    supportsResume: true,
    recommendedModels: [
      { id: '', label: '（留空：使用 Gemini CLI 默认模型）' },
      { id: 'gemini-2.5-pro', label: 'gemini-2.5-pro' },
      { id: 'gemini-2.5-flash', label: 'gemini-2.5-flash' },
    ],
  },
  {
    presetId: 'openclaw',
    name: 'OpenClaw CLI',
    command: 'openclaw',
    description: '本机 OpenClaw 多渠道 Agent 网关命令行（openclaw agent）',
    defaultModel: '',
    supportsResume: true,
    recommendedModels: [{ id: '', label: '（留空：使用 OpenClaw 默认 Agent）' }],
  },
  {
    presetId: 'opencode',
    name: 'OpenCode CLI',
    command: 'opencode',
    description: '开源终端编码 Agent（opencode run）',
    defaultModel: '',
    supportsResume: false,
    recommendedModels: [{ id: '', label: '（留空：使用 OpenCode 默认模型）' }],
  },
  {
    presetId: 'aider',
    name: 'Aider CLI',
    command: 'aider',
    description: 'Git 结对编程命令行 Agent（自动非交互模式，不自动提交）',
    defaultModel: '',
    supportsResume: false,
    recommendedModels: [{ id: '', label: '（留空：使用 Aider 默认配置）' }],
  },
  {
    presetId: 'agy',
    name: 'Antigravity CLI',
    command: 'agy',
    description: 'Antigravity 本地命令行 Agent',
    defaultModel: '',
    supportsResume: false,
    recommendedModels: [{ id: '', label: '（留空：使用默认配置）' }],
  },
];

export function getCliPresetMeta(presetId: CliPresetId): CliPresetMeta | undefined {
  return CLI_PRESET_LIST.find((p) => p.presetId === presetId);
}

/** 收集系统 PATH 与常见 CLI 安装目录（即使用户未将 npm/local 加入 PATH 也能自动探测） */
function getSearchDirs(): string[] {
  const dirs: string[] = [];
  const seen = new Set<string>();
  const add = (dir: string | undefined) => {
    if (!dir) return;
    const norm = path.resolve(dir);
    const key = process.platform === 'win32' ? norm.toLowerCase() : norm;
    if (!seen.has(key) && fs.existsSync(norm)) {
      seen.add(key);
      dirs.push(norm);
    }
  };

  for (const part of (process.env.PATH ?? '').split(path.delimiter)) {
    if (part.trim()) add(part.trim());
  }

  const home = os.homedir();
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    add(path.join(appData, 'npm'));
    add(path.join(localAppData, 'pnpm'));
    add(path.join(home, '.local', 'bin'));
    add(path.join(home, '.claude', 'local'));
    add(path.join(home, '.bun', 'bin'));
    add(path.join(home, '.cargo', 'bin'));
    add(path.join(home, '.opencode', 'bin'));
    add(path.join(home, '.antigravity', 'bin'));
    add(path.join(localAppData, 'Programs', 'Antigravity', 'bin'));
    add(path.join(localAppData, 'Programs', 'cursor', 'resources', 'app', 'bin'));
  } else {
    add(path.join(home, '.local', 'bin'));
    add(path.join(home, '.npm-global', 'bin'));
    add(path.join(home, '.claude', 'local'));
    add(path.join(home, '.bun', 'bin'));
    add(path.join(home, '.cargo', 'bin'));
    add(path.join(home, '.opencode', 'bin'));
    add('/opt/homebrew/bin');
    add('/usr/local/bin');
    add('/usr/bin');
  }
  return dirs;
}

/** 在指定目录列表和直接路径中定位可执行文件 */
export function resolveCliExecutable(commandOrPath: string): string | null {
  const raw = commandOrPath.trim();
  if (!raw) return null;

  // 若用户传入的是含路径分隔符的绝对/相对路径，直接校验文件存在性
  if (raw.includes('/') || raw.includes('\\') || path.isAbsolute(raw)) {
    const resolved = path.resolve(raw);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) return resolved;
    if (process.platform === 'win32') {
      for (const ext of ['.exe', '.cmd', '.bat']) {
        if (fs.existsSync(resolved + ext) && fs.statSync(resolved + ext).isFile()) return resolved + ext;
      }
    }
    return null;
  }

  const dirs = getSearchDirs();
  const candidates = process.platform === 'win32'
    ? (/\.(exe|cmd|bat|com)$/i.test(raw) ? [raw] : [`${raw}.exe`, `${raw}.cmd`, `${raw}.bat`, raw])
    : [raw];

  for (const dir of dirs) {
    for (const name of candidates) {
      const full = path.join(dir, name);
      try {
        if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
      } catch {
        /* ignore permission errors */
      }
    }
  }
  return null;
}

/**
 * Windows 下尝试解析 npm 生成的 .cmd shim，直接提取其底层 JS 入口并用 node 无 shell 启动，
 * 避免 cmd.exe 对换行符、引号、&、| 等字符的转义破坏。
 */
function resolveNpmCmdShim(cmdFile: string): string | null {
  if (process.platform !== 'win32' || !/\.cmd$/i.test(cmdFile)) return null;
  try {
    const content = fs.readFileSync(cmdFile, 'utf8');
    const m = /"%dp0%\\([^"\r\n]+\.(?:m?js|cjs))"/i.exec(content);
    if (!m?.[1]) return null;
    const scriptPath = path.resolve(path.dirname(cmdFile), m[1]);
    return fs.existsSync(scriptPath) ? scriptPath : null;
  } catch {
    return null;
  }
}

function spawnSafe(executable: string, args: string[], cwd: string): ChildProcess {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(executable)) {
    const shimJs = resolveNpmCmdShim(executable);
    if (shimJs) {
      return spawn(process.execPath, [shimJs, ...args], {
        cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false,
      });
    }
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', executable, ...args], {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
    });
  }
  return spawn(executable, args, {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    shell: false,
  });
}

function killProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      child.kill('SIGTERM');
      setTimeout(() => {
        try {
          if (!child.killed) child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }, 1500).unref();
    }
  } catch {
    /* ignore */
  }
}

function probeVersion(executable: string, timeoutMs = 4000): Promise<string> {
  return new Promise((resolve) => {
    let out = '';
    let settled = false;
    const finish = (v: string) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };

    let child: ChildProcess;
    try {
      child = spawnSafe(executable, ['--version'], os.tmpdir());
    } catch {
      finish('');
      return;
    }

    const timer = setTimeout(() => {
      killProcessTree(child);
      finish('');
    }, timeoutMs);

    child.stdin?.end();
    child.stdout?.on('data', (chunk: Buffer) => {
      if (out.length < 512) out += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (out.length < 512) out += chunk.toString('utf8');
    });
    child.on('error', () => {
      clearTimeout(timer);
      finish('');
    });
    child.on('close', () => {
      clearTimeout(timer);
      const firstLine =
        out
          .split(/\r?\n/)
          .map((s) => s.trim())
          .find((s) => s.length > 0) ?? '';
      finish(firstLine.slice(0, 80));
    });
  });
}

/** 自动扫描本机已安装的常见 CLI Agent（覆盖 PATH 与常见全局安装目录） */
export async function detectLocalCliAgents(): Promise<DetectedCliAgent[]> {
  const results = await Promise.all(
    CLI_PRESET_LIST.map(async (preset): Promise<DetectedCliAgent> => {
      const exe = resolveCliExecutable(preset.command);
      if (!exe) {
        return {
          presetId: preset.presetId,
          name: preset.name,
          command: preset.command,
          found: false,
          executablePath: '',
          version: '',
          description: preset.description,
          defaultModel: preset.defaultModel,
          supportsResume: preset.supportsResume,
        };
      }
      const version = await probeVersion(exe);
      return {
        presetId: preset.presetId,
        name: preset.name,
        command: preset.command,
        found: true,
        executablePath: exe,
        version,
        description: preset.description,
        defaultModel: preset.defaultModel,
        supportsResume: preset.supportsResume,
      };
    }),
  );

  // 已安装的排在前面，方便用户一眼看到并一键添加
  return results.sort((a, b) => Number(b.found) - Number(a.found));
}

export function listLocalCliModels(presetId: CliPresetId | ''): ProviderModelsResult {
  const preset = presetId ? getCliPresetMeta(presetId) : undefined;
  const models: ProviderModelItem[] = preset
    ? preset.recommendedModels
    : [{ id: '', label: '（留空：使用自定义 CLI 默认配置）' }];
  return {
    ok: true,
    latencyMs: 0,
    message: preset ? `已加载 ${preset.name} 常用模型选项（留空将使用 CLI 默认模型）` : '自定义 CLI 无需拉取模型，可留空或手动填写',
    models,
  };
}

export async function testLocalCliProvider(cfg: {
  baseUrl: string;
  cliPreset?: CliPresetId | '';
}): Promise<ProviderTestResult> {
  const started = Date.now();
  const cmd = cfg.baseUrl.trim() || (cfg.cliPreset && cfg.cliPreset !== 'custom' ? getCliPresetMeta(cfg.cliPreset)?.command ?? '' : '');
  if (!cmd) {
    return { ok: false, latencyMs: 0, message: '请先填写 CLI 可执行命令或绝对路径，或点击「扫描本机 CLI Agent」自动填入' };
  }
  const exe = resolveCliExecutable(cmd);
  if (!exe) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      message: `未在本机找到可执行文件：${cmd}（请确认已安装或填入完整绝对路径）`,
    };
  }
  const version = await probeVersion(exe, 6000);
  return {
    ok: true,
    latencyMs: Date.now() - started,
    message: version ? `CLI 可执行文件就绪（${exe}）` : `已找到可执行文件（${exe}），可执行任务`,
    sample: version || path.basename(exe),
  };
}

/* ------------------------------------------------------------------ */
/* 命令构造与流式 JSON / 文本解析                                        */
/* ------------------------------------------------------------------ */

interface CliInvocation {
  args: string[];
  stdinText: string | null;
  parseJsonLines: boolean;
}

function buildCombinedPrompt(system: string, prompt: string): string {
  const s = system.trim();
  const p = prompt.trim();
  if (!s) return p;
  if (!p) return s;
  return `${s}\n\n---\n\n${p}`;
}

export function buildCliInvocation(opts: {
  presetId: CliPresetId;
  model: string;
  system: string;
  prompt: string;
  extraArgs: string[];
  cwd: string;
}): CliInvocation {
  const model = opts.model.trim();
  const combined = buildCombinedPrompt(opts.system, opts.prompt);
  const extra = opts.extraArgs.filter((a) => a.length > 0);

  switch (opts.presetId) {
    case 'claude': {
      const args = ['-p', '--output-format', 'stream-json', '--verbose'];
      if (model) args.push('--model', model);
      if (opts.system.trim()) args.push('--append-system-prompt', opts.system.trim());
      args.push(...extra);
      return { args, stdinText: opts.prompt, parseJsonLines: true };
    }
    case 'codex': {
      const args = ['exec', '--json', '--sandbox', 'workspace-write', '--skip-git-repo-check'];
      if (model) args.push('-m', model);
      args.push(...extra, '-');
      return { args, stdinText: combined, parseJsonLines: true };
    }
    case 'gemini': {
      const args = ['-p', '', '--output-format', 'stream-json'];
      if (model) args.push('-m', model);
      args.push(...extra);
      return { args, stdinText: combined, parseJsonLines: true };
    }
    case 'openclaw': {
      const args = ['agent'];
      if (model) args.push('--agent', model);
      args.push('--message', combined, '--json', ...extra);
      return { args, stdinText: null, parseJsonLines: true };
    }
    case 'opencode': {
      const args = ['run', '--format', 'json'];
      if (model) args.push('-m', model);
      args.push(...extra);
      return { args, stdinText: combined, parseJsonLines: true };
    }
    case 'aider': {
      const args = ['--yes-always', '--no-auto-commits', '--message', combined];
      if (model) args.push('--model', model);
      args.push(...extra);
      return { args, stdinText: null, parseJsonLines: false };
    }
    case 'agy': {
      const args = ['--prompt', combined, ...extra];
      return { args, stdinText: null, parseJsonLines: false };
    }
    case 'custom':
    default: {
      let promptUsedInArgs = false;
      const args = extra.map((a) => {
        if (a.includes('{{prompt}}')) promptUsedInArgs = true;
        return a
          .replaceAll('{{prompt}}', combined)
          .replaceAll('{{system}}', opts.system)
          .replaceAll('{{model}}', model)
          .replaceAll('{{cwd}}', opts.cwd);
      });
      return { args, stdinText: promptUsedInArgs ? null : combined, parseJsonLines: false };
    }
  }
}

export function buildResumeCommand(presetId: CliPresetId, sessionId: string | undefined): string | undefined {
  if (!sessionId?.trim()) return undefined;
  const sid = sessionId.trim();
  switch (presetId) {
    case 'codex':
      return `codex resume ${sid}`;
    case 'claude':
      return `claude --resume ${sid}`;
    case 'gemini':
      return `gemini --resume ${sid}`;
    case 'openclaw':
      return `openclaw agent --session-id ${sid}`;
    default:
      return undefined;
  }
}

interface ParsedStreamState {
  streamedText: string;
  finalResultText: string;
  sessionId: string | undefined;
  promptTokens: number;
  completionTokens: number;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 解析单行 CLI NDJSON 事件；返回应推送的增量文本（非 JSON 行回退为原文本） */
export function parseCliJsonLine(line: string, state: ParsedStreamState): { delta: string } {
  const trimmed = line.trim();
  if (!trimmed) return { delta: '' };

  let obj: unknown;
  try {
    obj = JSON.parse(trimmed);
  } catch {
    // 非 JSON 行：兼容不支持 JSON 模式的 CLI 版本，平滑回退为纯文本
    return { delta: `${line}\n` };
  }
  if (!isObj(obj)) return { delta: '' };

  // 1) 提取 session / thread ID（Claude / Codex / Gemini / OpenClaw）
  const sid =
    (typeof obj.session_id === 'string' && obj.session_id) ||
    (typeof obj.thread_id === 'string' && obj.thread_id) ||
    (typeof obj.sessionId === 'string' && obj.sessionId) ||
    (isObj(obj.meta) && typeof obj.meta.sessionId === 'string' && obj.meta.sessionId) ||
    '';
  if (sid && !state.sessionId) state.sessionId = sid;

  // 2) 提取 Token 统计
  const usage = isObj(obj.usage) ? obj.usage : isObj(obj.stats) ? obj.stats : null;
  if (usage) {
    if (typeof usage.input_tokens === 'number') state.promptTokens = Math.max(state.promptTokens, usage.input_tokens);
    if (typeof usage.output_tokens === 'number') state.completionTokens = Math.max(state.completionTokens, usage.output_tokens);
  }

  // 3) 提取流式文本或完整消息
  const type = typeof obj.type === 'string' ? obj.type : '';

  // Claude stream-json content_block_delta
  if (type === 'stream_event' && isObj(obj.event)) {
    const ev = obj.event;
    if (ev.type === 'content_block_delta' && isObj(ev.delta) && typeof ev.delta.text === 'string') {
      return { delta: ev.delta.text };
    }
    return { delta: '' };
  }

  // Claude assistant message
  if (type === 'assistant' && isObj(obj.message) && Array.isArray(obj.message.content)) {
    const texts = (obj.message.content as unknown[])
      .filter((b): b is { type: string; text: string } => isObj(b) && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('');
    if (texts && !state.streamedText.includes(texts)) {
      return { delta: texts };
    }
    return { delta: '' };
  }

  // Claude / Gemini 最终 result
  if (type === 'result') {
    const resText =
      (typeof obj.result === 'string' && obj.result) ||
      (typeof obj.response === 'string' && obj.response) ||
      '';
    if (resText) state.finalResultText = resText;
    return { delta: '' };
  }

  // Codex --json: item.completed / agent_message
  if ((type === 'item.completed' || type === 'item.updated') && isObj(obj.item)) {
    const item = obj.item;
    if (item.type === 'agent_message' && typeof item.text === 'string') {
      if (type === 'item.completed') {
        if (!state.streamedText.includes(item.text)) {
          return { delta: state.streamedText ? `\n${item.text}` : item.text };
        }
      }
    }
    return { delta: '' };
  }

  // Gemini stream-json message delta
  if (type === 'message' && obj.role === 'assistant' && typeof obj.content === 'string') {
    return { delta: obj.content };
  }

  // 通用 delta / text / reply / payloads
  if (typeof obj.delta === 'string') return { delta: obj.delta };
  if (typeof obj.text === 'string' && type !== 'system') return { delta: obj.text };
  if (typeof obj.reply === 'string') {
    state.finalResultText = obj.reply;
    return { delta: obj.reply };
  }
  if (Array.isArray(obj.payloads)) {
    const joined = (obj.payloads as unknown[])
      .filter((p): p is { text: string } => isObj(p) && typeof p.text === 'string')
      .map((p) => p.text)
      .join('\n');
    if (joined) {
      state.finalResultText = joined;
      return { delta: joined };
    }
  }

  return { delta: '' };
}

/** 确定本机 CLI 的统一工作目录：优先 AW 全局 workspace_root，未配则回退默认共享目录 */
function resolveCliWorkspace(req: LlmRequest): { cwd: string; usingDefaultWorkspace: boolean } {
  const configured = req.workspaceRoot.trim();
  if (configured) {
    const resolved = path.resolve(configured);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      return { cwd: resolved, usingDefaultWorkspace: false };
    }
  }
  const fallback = path.resolve(req.defaultCliWorkspace);
  fs.mkdirSync(fallback, { recursive: true });
  return { cwd: fallback, usingDefaultWorkspace: true };
}

export class LocalCliAdapter implements LlmAdapter {
  async generate(req: LlmRequest): Promise<LlmResult> {
    if (req.signal.aborted) throw req.signal.reason ?? new Error('aborted');

    const presetId: CliPresetId = (req.provider.cliPreset || 'custom') as CliPresetId;
    const rawCmd = req.provider.baseUrl.trim() || (presetId !== 'custom' ? getCliPresetMeta(presetId)?.command ?? '' : '');
    if (!rawCmd) {
      throw new Error(`本机 CLI 提供方「${req.provider.name}」未配置可执行命令或路径`);
    }

    const executablePath = resolveCliExecutable(rawCmd);
    if (!executablePath) {
      throw new Error(`未在本机找到 CLI 可执行文件：${rawCmd}。请前往「本地设置」重新扫描或修正路径。`);
    }

    const { cwd, usingDefaultWorkspace } = resolveCliWorkspace(req);
    const invocation = buildCliInvocation({
      presetId,
      model: req.model,
      system: req.system,
      prompt: req.prompt,
      extraArgs: req.provider.cliArgs ?? [],
      cwd,
    });

    const state: ParsedStreamState = {
      streamedText: '',
      finalResultText: '',
      sessionId: undefined,
      promptTokens: 0,
      completionTokens: 0,
    };

    const stderrChunks: string[] = [];
    let lineBuf = '';

    req.onLog?.('info', `[CLI] 启动 ${path.basename(executablePath)}（工作目录：${cwd}）\n`);

    await new Promise<void>((resolve, reject) => {
      let child: ChildProcess;
      try {
        child = spawnSafe(executablePath, invocation.args, cwd);
      } catch (err) {
        reject(new Error(`启动本机 CLI 失败：${errorMessage(err)}`));
        return;
      }

      const onAbort = () => {
        killProcessTree(child);
      };
      if (req.signal.aborted) {
        onAbort();
        reject(req.signal.reason ?? new Error('aborted'));
        return;
      }
      req.signal.addEventListener('abort', onAbort, { once: true });

      const emitDelta = (delta: string) => {
        if (!delta || req.signal.aborted) return;
        state.streamedText += delta;
        req.onToken(delta);
      };

      child.stdout?.on('data', (chunk: Buffer) => {
        const str = chunk.toString('utf8');
        if (!invocation.parseJsonLines) {
          emitDelta(str);
          return;
        }
        lineBuf += str;
        const lines = lineBuf.split(/\r?\n/);
        lineBuf = lines.pop() ?? '';
        for (const line of lines) {
          const { delta } = parseCliJsonLine(line, state);
          if (delta) emitDelta(delta);
        }
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        const str = chunk.toString('utf8');
        if (stderrChunks.length < 32) stderrChunks.push(str);
        if (str && !req.signal.aborted) {
          req.onLog?.('stderr', str);
        }
      });

      child.on('error', (err) => {
        req.signal.removeEventListener('abort', onAbort);
        reject(new Error(`CLI 进程启动异常：${errorMessage(err)}`));
      });

      child.on('close', (code) => {
        req.signal.removeEventListener('abort', onAbort);
        if (invocation.parseJsonLines && lineBuf.trim()) {
          const { delta } = parseCliJsonLine(lineBuf, state);
          if (delta) emitDelta(delta);
        }
        if (req.signal.aborted) {
          reject(req.signal.reason ?? new Error('aborted'));
          return;
        }
        if (code !== 0) {
          const errText = stderrChunks.join('').trim().slice(0, 600);
          reject(new Error(`本机 CLI（${path.basename(executablePath)}）退出异常（code=${code}）${errText ? `：${errText}` : ''}`));
          return;
        }
        resolve();
      });

      // 通过 stdin 安全输入 Prompt，避免 Windows 命令行转义和长度限制
      if (invocation.stdinText !== null) {
        child.stdin?.write(invocation.stdinText, 'utf8');
      }
      child.stdin?.end();
    });

    // 若 CLI 只通过 result 字段给出完整文本而未流式吐出，则补充推送一次
    let finalText = state.streamedText.trim();
    if (!finalText && state.finalResultText.trim()) {
      finalText = state.finalResultText.trim();
      req.onToken(finalText);
    }

    const cliSession: CliSessionInfo = {
      presetId,
      executablePath,
      cwd,
      usingDefaultWorkspace,
      ...(state.sessionId ? { sessionId: state.sessionId } : {}),
      ...(state.sessionId && buildResumeCommand(presetId, state.sessionId)
        ? { resumeCommand: buildResumeCommand(presetId, state.sessionId) }
        : {}),
    };

    return {
      text: finalText,
      promptTokens: state.promptTokens || Math.ceil((req.system.length + req.prompt.length) / 4),
      completionTokens: state.completionTokens || Math.ceil(finalText.length / 4),
      cliSession,
    };
  }
}
