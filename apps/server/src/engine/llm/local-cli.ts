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

/** 收集系统 PATH 与跨平台常见 CLI / 版本管理器安装目录 */
function getSearchDirs(): string[] {
  const dirs: string[] = [];
  const seen = new Set<string>();
  const add = (dir: string | undefined) => {
    if (!dir) return;
    const norm = path.resolve(dir);
    const key = process.platform === 'win32' ? norm.toLowerCase() : norm;
    try {
      if (!seen.has(key) && fs.existsSync(norm) && fs.statSync(norm).isDirectory()) {
        seen.add(key);
        dirs.push(norm);
      }
    } catch {
      /* ignore inaccessible directory */
    }
  };

  /** 安全展开单层版本号子目录（如 nvm / fnm / Python*）并倒序优先最新版 */
  const addVersionedSubdirs = (parentDir: string, suffix: string[], nameFilter?: RegExp) => {
    try {
      if (!fs.existsSync(parentDir)) return;
      const entries = fs
        .readdirSync(parentDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && (!nameFilter || nameFilter.test(d.name)))
        .map((d) => d.name)
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true, sensitivity: 'base' }));
      for (const name of entries.slice(0, 6)) {
        add(path.join(parentDir, name, ...suffix));
      }
    } catch {
      /* ignore */
    }
  };

  for (const part of (process.env.PATH ?? '').split(path.delimiter)) {
    if (part.trim()) add(part.trim());
  }

  const home = os.homedir();
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    add(process.env.NPM_CONFIG_PREFIX);
    add(process.env.NVM_SYMLINK);
    add(process.env.NODE_HOME);
    add(process.env.FNM_MULTISHELL_PATH);
    add(path.join(appData, 'npm'));
    add(path.join(localAppData, 'pnpm'));
    add(path.join(localAppData, 'Yarn', 'bin'));
    add(path.join(home, '.volta', 'bin'));
    add(path.join(home, 'scoop', 'shims'));
    add(path.join(home, '.local', 'bin'));
    add(path.join(home, '.claude', 'local'));
    add(path.join(home, '.claude', 'bin'));
    add(path.join(home, '.bun', 'bin'));
    add(path.join(home, '.cargo', 'bin'));
    add(path.join(home, '.opencode', 'bin'));
    add(path.join(home, '.antigravity', 'bin'));
    add(path.join(localAppData, 'Programs', 'Antigravity', 'bin'));
    add(path.join(localAppData, 'Programs', 'antigravity', 'bin'));
    add(path.join(localAppData, 'Programs', 'Antigravity', 'resources', 'bin'));
    add(path.join(localAppData, 'Programs', 'cursor', 'resources', 'app', 'bin'));
    // Python pip / uv 安装的 CLI（如 aider）
    addVersionedSubdirs(path.join(localAppData, 'Programs', 'Python'), ['Scripts'], /^Python/i);
    addVersionedSubdirs(path.join(appData, 'Python'), ['Scripts'], /^Python/i);
  } else {
    add(process.env.NPM_CONFIG_PREFIX ? path.join(process.env.NPM_CONFIG_PREFIX, 'bin') : undefined);
    add(path.join(home, '.local', 'bin'));
    add(path.join(home, '.npm-global', 'bin'));
    add(path.join(home, '.volta', 'bin'));
    add(path.join(home, '.bun', 'bin'));
    add(path.join(home, '.cargo', 'bin'));
    add(path.join(home, '.opencode', 'bin'));
    add(path.join(home, '.claude', 'local'));
    add(path.join(home, '.claude', 'bin'));
    add(path.join(home, '.pnpm-global', 'bin'));
    add(path.join(home, '.local', 'share', 'pnpm'));
    add(path.join(home, 'Library', 'pnpm'));
    add(path.join(home, '.asdf', 'shims'));
    add(path.join(home, '.mise', 'shims'));
    addVersionedSubdirs(path.join(home, '.nvm', 'versions', 'node'), ['bin']);
    addVersionedSubdirs(path.join(home, '.fnm', 'node-versions'), ['installation', 'bin']);
    add('/opt/homebrew/bin');
    add('/opt/homebrew/sbin');
    add('/usr/local/bin');
    add('/usr/bin');
    if (process.platform === 'darwin') {
      add('/Applications/Codex.app/Contents/Resources');
      add('/Applications/Antigravity.app/Contents/Resources/app/bin');
      add('/Applications/Cursor.app/Contents/Resources/app/bin');
    }
  }
  return dirs;
}

/**
 * Windows 下尝试解析 npm / pnpm 生成的 .cmd shim，提取其底层 JS 入口：
 * - 返回 `{ foundRef: true, scriptPath }` 表示解析出明确引用的 JS 入口（scriptPath 为 null 代表目标已丢失，属卸载残留空壳）
 * - 返回 `{ foundRef: false, scriptPath: null }` 表示普通批处理脚本
 */
export function inspectNpmCmdShim(cmdFile: string): { foundRef: boolean; scriptPath: string | null } {
  if (process.platform !== 'win32' || !/\.cmd$/i.test(cmdFile)) {
    return { foundRef: false, scriptPath: null };
  }
  try {
    const content = fs.readFileSync(cmdFile, 'utf8');
    const patterns = [
      /"%dp0%\\([^"\r\n]+\.(?:m?js|cjs))"/i,
      /"%~dp0\\([^"\r\n]+\.(?:m?js|cjs))"/i,
      /"%basedir%\\([^"\r\n]+\.(?:m?js|cjs))"/i,
    ];
    for (const re of patterns) {
      const m = re.exec(content);
      if (m?.[1]) {
        const scriptPath = path.resolve(path.dirname(cmdFile), m[1]);
        return { foundRef: true, scriptPath: fs.existsSync(scriptPath) ? scriptPath : null };
      }
    }
    return { foundRef: false, scriptPath: null };
  } catch {
    return { foundRef: false, scriptPath: null };
  }
}

function isUsableExecutableFile(fullPath: string): boolean {
  try {
    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) return false;
    // 过滤卸载不干净残留的悬空 npm .cmd 壳文件
    const shim = inspectNpmCmdShim(fullPath);
    if (shim.foundRef && !shim.scriptPath) return false;
    return true;
  } catch {
    return false;
  }
}

/** 在指定目录列表和直接路径中定位可执行文件（同步快速路径） */
export function resolveCliExecutable(commandOrPath: string): string | null {
  const raw = commandOrPath.trim();
  if (!raw) return null;

  // 若用户传入的是含路径分隔符的绝对/相对路径，直接校验文件存在性
  if (raw.includes('/') || raw.includes('\\') || path.isAbsolute(raw)) {
    const resolved = path.resolve(raw);
    if (isUsableExecutableFile(resolved)) return resolved;
    if (process.platform === 'win32') {
      for (const ext of ['.exe', '.cmd', '.bat']) {
        if (isUsableExecutableFile(resolved + ext)) return resolved + ext;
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
      if (isUsableExecutableFile(full)) return full;
    }
  }
  return null;
}

/** 扫描 VS Code / Cursor / Antigravity 扩展目录下内置的原生 CLI 二进制（仅作后备发现） */
function findIdeExtensionCli(presetId: CliPresetId): string | null {
  const home = os.homedir();
  const extRoots = [
    path.join(home, '.vscode', 'extensions'),
    path.join(home, '.cursor', 'extensions'),
    path.join(home, '.antigravity', 'extensions'),
  ];
  const isWin = process.platform === 'win32';
  const isMac = process.platform === 'darwin';
  const arch = process.arch;

  let dirPrefix: RegExp | null = null;
  let relCandidates: string[] = [];

  if (presetId === 'codex') {
    dirPrefix = /^openai\.chatgpt-/i;
    if (isWin) {
      relCandidates = [
        path.join('bin', 'windows-x86_64', 'codex.exe'),
        path.join('bin', 'windows-arm64', 'codex.exe'),
        path.join('resources', 'codex.exe'),
      ];
    } else if (isMac) {
      relCandidates = [
        path.join('bin', arch === 'arm64' ? 'macos-aarch64' : 'macos-x86_64', 'codex'),
        path.join('bin', 'macos-aarch64', 'codex'),
        path.join('bin', 'macos-x86_64', 'codex'),
      ];
    } else {
      relCandidates = [
        path.join('bin', arch === 'arm64' ? 'linux-aarch64' : 'linux-x86_64', 'codex'),
        path.join('bin', 'linux-x86_64', 'codex'),
      ];
    }
  } else if (presetId === 'claude') {
    dirPrefix = /^anthropic\.claude-code-/i;
    const binName = isWin ? 'claude.exe' : 'claude';
    relCandidates = [path.join('resources', 'native-binary', binName), path.join('bin', binName)];
  }

  if (!dirPrefix) return null;

  for (const root of extRoots) {
    try {
      if (!fs.existsSync(root)) continue;
      const dirs = fs
        .readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory() && dirPrefix!.test(d.name))
        .map((d) => d.name)
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true, sensitivity: 'base' }));
      for (const name of dirs.slice(0, 3)) {
        for (const rel of relCandidates) {
          const full = path.join(root, name, rel);
          if (isUsableExecutableFile(full)) return full;
        }
      }
    } catch {
      /* ignore */
    }
  }
  return null;
}

let cachedWinCodexPath: { value: string | null; expiresAt: number } | null = null;

/** Windows 下探测微软商店 / MSIX 桌面版 OpenAI Codex 内置的 codex.exe（无需管理员权限） */
function findWindowsStoreCodexCli(): Promise<string | null> {
  if (process.platform !== 'win32') return Promise.resolve(null);
  const now = Date.now();
  if (cachedWinCodexPath && cachedWinCodexPath.expiresAt > now) {
    if (!cachedWinCodexPath.value || isUsableExecutableFile(cachedWinCodexPath.value)) {
      return Promise.resolve(cachedWinCodexPath.value);
    }
  }

  return new Promise((resolve) => {
    let out = '';
    let settled = false;
    const finish = (val: string | null) => {
      if (settled) return;
      settled = true;
      cachedWinCodexPath = { value: val, expiresAt: Date.now() + 60_000 };
      resolve(val);
    };

    let child: ChildProcess;
    try {
      child = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "(Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction SilentlyContinue | Sort-Object Version -Descending | Select-Object -First 1).InstallLocation",
        ],
        { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, shell: false },
      );
    } catch {
      finish(null);
      return;
    }

    const timer = setTimeout(() => {
      killProcessTree(child);
      finish(null);
    }, 3000);

    child.stdout?.on('data', (chunk: Buffer) => {
      if (out.length < 2048) out += chunk.toString('utf8');
    });
    child.on('error', () => {
      clearTimeout(timer);
      finish(null);
    });
    child.on('close', () => {
      clearTimeout(timer);
      const loc = out
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find((s) => s.length > 0);
      if (!loc) {
        finish(null);
        return;
      }
      const candidates = [
        path.join(loc, 'app', 'resources', 'codex.exe'),
        path.join(loc, 'resources', 'codex.exe'),
        path.join(loc, 'codex.exe'),
      ];
      const found = candidates.find((p) => isUsableExecutableFile(p)) ?? null;
      finish(found);
    });
  });
}

/** 异步补充探测桌面应用或 IDE 扩展内置的 CLI */
async function discoverBundledCli(presetId: CliPresetId): Promise<string | null> {
  if (presetId === 'codex') {
    const storeExe = await findWindowsStoreCodexCli();
    if (storeExe) return storeExe;
  }
  return findIdeExtensionCli(presetId);
}

/**
 * 综合定位 CLI 可执行文件：
 * 1) 优先直接路径 / 系统 PATH / 常见工具目录；
 * 2) 若为内置预设且常规位置未找到，进一步探测桌面端（如 Windows 商店版 Codex）及 IDE 扩展内置 CLI；
 * 3) 若之前保存的 WindowsApps / IDE 扩展绝对路径因软件自动更新版本号目录失效，自动自愈定位最新版本！
 */
export async function resolveCliExecutableAsync(commandOrPath: string, presetId?: CliPresetId | ''): Promise<string | null> {
  const direct = resolveCliExecutable(commandOrPath);
  if (direct) return direct;

  if (presetId && presetId !== 'custom') {
    const raw = commandOrPath.trim();
    const isShortName = !raw.includes('/') && !raw.includes('\\') && !path.isAbsolute(raw);
    const isVersionedBundlePath = /WindowsApps[/\\]OpenAI\.Codex_|[/\\]extensions[/\\](?:openai\.chatgpt-|anthropic\.claude-code-)/i.test(raw);
    if (isShortName || isVersionedBundlePath) {
      const meta = getCliPresetMeta(presetId);
      if (meta && isVersionedBundlePath) {
        // 先试系统 PATH 中是否新装了官方 CLI，再查新版桌面包/扩展
        const fromPath = resolveCliExecutable(meta.command);
        if (fromPath) return fromPath;
      }
      return discoverBundledCli(presetId);
    }
  }
  return null;
}

/**
 * 构造跨平台安全的子进程环境变量：
 * - 补充常见开发工具目录至 PATH（解决 macOS/Linux GUI 启动 Electron 时丢失 nvm/homebrew PATH 的问题）
 * - 运行 npm .cmd 的 JS 入口时，若处于 Electron 打包环境则注入 ELECTRON_RUN_AS_NODE=1
 */
export function buildChildEnv(executable: string, runAsNode = false): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  const currentParts = (env[pathKey] ?? '').split(path.delimiter).filter(Boolean);
  const seen = new Set(currentParts.map((p) => (process.platform === 'win32' ? p.toLowerCase() : p)));

  const extraDirs = [path.dirname(executable), ...getSearchDirs()];
  for (const dir of extraDirs) {
    const key = process.platform === 'win32' ? dir.toLowerCase() : dir;
    if (!seen.has(key)) {
      seen.add(key);
      currentParts.push(dir);
    }
  }
  env[pathKey] = currentParts.join(path.delimiter);

  if (runAsNode && process.versions.electron) {
    env.ELECTRON_RUN_AS_NODE = '1';
  }
  return env;
}

function quoteForCmd(arg: string): string {
  if (!arg) return '""';
  return `"${arg.replace(/"/g, '""')}"`;
}

function spawnSafe(executable: string, args: string[], cwd: string): ChildProcess {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(executable)) {
    const shim = inspectNpmCmdShim(executable);
    if (shim.scriptPath) {
      return spawn(process.execPath, [shim.scriptPath, ...args], {
        cwd,
        env: buildChildEnv(executable, true),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false,
      });
    }
    const cmdLine = [quoteForCmd(executable), ...args.map(quoteForCmd)].join(' ');
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${cmdLine}"`], {
      cwd,
      env: buildChildEnv(executable, false),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: true,
      shell: false,
    });
  }
  return spawn(executable, args, {
    cwd,
    env: buildChildEnv(executable, false),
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

function probeVersion(executable: string, timeoutMs = 6000): Promise<string> {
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

/** 自动扫描本机已安装的常见 CLI Agent（覆盖 PATH、常见包管理器、Windows 商店桌面版与 IDE 扩展内置 CLI） */
export async function detectLocalCliAgents(): Promise<DetectedCliAgent[]> {
  const results = await Promise.all(
    CLI_PRESET_LIST.map(async (preset): Promise<DetectedCliAgent> => {
      const exe = await resolveCliExecutableAsync(preset.command, preset.presetId);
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
  const exe = await resolveCliExecutableAsync(cmd, cfg.cliPreset);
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
      if (opts.cwd.trim()) args.push('-C', opts.cwd.trim());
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

function formatCliForShell(defaultCmd: string, executablePath?: string): string {
  if (!executablePath) return defaultCmd;
  // 若命令本身已在系统 PATH 中，直接使用简短命令名最清爽
  const pathParts = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const exeDir = path.dirname(path.resolve(executablePath));
  const inSystemPath = pathParts.some((p) => {
    const a = path.resolve(p);
    return process.platform === 'win32' ? a.toLowerCase() === exeDir.toLowerCase() : a === exeDir;
  });
  if (inSystemPath) return defaultCmd;
  if (process.platform === 'win32') {
    return executablePath.includes(' ') ? `& "${executablePath}"` : `"${executablePath}"`;
  }
  return executablePath.includes(' ') ? `"${executablePath}"` : executablePath;
}

export function buildResumeCommand(
  presetId: CliPresetId,
  sessionId: string | undefined,
  executablePath?: string,
): string | undefined {
  if (!sessionId?.trim()) return undefined;
  const sid = sessionId.trim();
  switch (presetId) {
    case 'codex':
      return `${formatCliForShell('codex', executablePath)} resume ${sid}`;
    case 'claude':
      return `${formatCliForShell('claude', executablePath)} --resume ${sid}`;
    case 'gemini':
      return `${formatCliForShell('gemini', executablePath)} --resume ${sid}`;
    case 'openclaw':
      return `${formatCliForShell('openclaw', executablePath)} agent --session-id ${sid}`;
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

    const executablePath = await resolveCliExecutableAsync(rawCmd, presetId);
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

    const resumeCmd = buildResumeCommand(presetId, state.sessionId, executablePath);
    const cliSession: CliSessionInfo = {
      presetId,
      executablePath,
      cwd,
      usingDefaultWorkspace,
      ...(state.sessionId ? { sessionId: state.sessionId } : {}),
      ...(resumeCmd ? { resumeCommand: resumeCmd } : {}),
    };

    return {
      text: finalText,
      promptTokens: state.promptTokens || Math.ceil((req.system.length + req.prompt.length) / 4),
      completionTokens: state.completionTokens || Math.ceil(finalText.length / 4),
      cliSession,
    };
  }
}
