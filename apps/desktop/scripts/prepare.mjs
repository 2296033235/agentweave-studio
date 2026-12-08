import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopDir, '../..');
const stageDir = path.join(desktopDir, 'stage');
const webDistDir = path.join(repoRoot, 'apps/web/dist');

const desktopPkg = JSON.parse(fs.readFileSync(path.join(desktopDir, 'package.json'), 'utf8'));
const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const serverPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'apps/server/package.json'), 'utf8'));

const electronVersion = String(desktopPkg.devDependencies.electron).replace(/^[^\d]*/, '');
const installedSqlitePkgPath = path.join(repoRoot, 'node_modules/better-sqlite3/package.json');
const betterSqliteVersion = fs.existsSync(installedSqlitePkgPath)
  ? JSON.parse(fs.readFileSync(installedSqlitePkgPath, 'utf8')).version
  : String(serverPkg.dependencies['better-sqlite3']).replace(/^[^\d]*/, '');
const targetArch = process.env.DESKTOP_ARCH || process.arch;
const targetPlatform = process.env.DESKTOP_PLATFORM || process.platform;
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function run(cmd, args, cwd, extraEnv = {}) {
  console.log(`> ${cmd} ${args.join(' ')}`);
  const useShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd);
  execFileSync(cmd, args, {
    cwd,
    stdio: 'inherit',
    shell: useShell,
    env: { ...process.env, ...extraEnv },
  });
}

// 1. 生成应用图标（若不存在）
if (!fs.existsSync(path.join(desktopDir, 'build/icon.ico')) || !fs.existsSync(path.join(desktopDir, 'build/icon.png'))) {
  run(process.execPath, [path.join(__dirname, 'generate-icon.mjs')], desktopDir);
}

// 2. 构建最新前端静态产物
run(npmCmd, ['run', 'build', '-w', '@agentweave/web'], repoRoot);
if (!fs.existsSync(path.join(webDistDir, 'index.html'))) {
  throw new Error(`未找到前端构建产物：${webDistDir}`);
}

// 3. 准备干净的 stage 目录（供 electron-builder 直接打包）
fs.rmSync(stageDir, { recursive: true, force: true });
fs.mkdirSync(stageDir, { recursive: true });
fs.cpSync(webDistDir, path.join(stageDir, 'web'), { recursive: true });

// 4. 用 esbuild 将服务端与共享包打成单文件 server.mjs（仅将原生模块 better-sqlite3 留作外部依赖）
console.log('> 打包内置服务端 stage/server.mjs ...');
await esbuild.build({
  entryPoints: [path.join(repoRoot, 'apps/server/src/server.ts')],
  outfile: path.join(stageDir, 'server.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  external: ['better-sqlite3'],
  banner: {
    js: `import { createRequire as __awCreateRequire } from 'node:module'; const require = __awCreateRequire(import.meta.url);`,
  },
  logLevel: 'info',
});

// 5. 用 esbuild 编译 Electron 主进程 stage/main.mjs 与沙箱预加载脚本 stage/preload.cjs
console.log('> 编译 Electron 主进程 stage/main.mjs ...');
await esbuild.build({
  entryPoints: [path.join(desktopDir, 'src/main.ts')],
  outfile: path.join(stageDir, 'main.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  external: ['electron', './server.mjs'],
  logLevel: 'info',
});

console.log('> 编译 Electron 预加载脚本 stage/preload.cjs ...');
await esbuild.build({
  entryPoints: [path.join(desktopDir, 'src/preload.ts')],
  outfile: path.join(stageDir, 'preload.cjs'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  external: ['electron'],
  logLevel: 'info',
});

// 6. 写入最小化 stage/package.json（只含 better-sqlite3 一个运行时依赖）
const stagePkg = {
  name: 'agentweave-studio',
  productName: 'AgentWeave Studio',
  version: rootPkg.version || '0.1.0',
  description: 'AgentWeave Studio — 纯本地多 Agent 协作工作台',
  homepage: 'https://github.com/2296033235/agentweave-studio',
  author: {
    name: 'Masen',
    email: '2296033235@qq.com',
  },
  type: 'module',
  main: 'main.mjs',
  dependencies: {
    'better-sqlite3': betterSqliteVersion,
  },
};
fs.writeFileSync(path.join(stageDir, 'package.json'), JSON.stringify(stagePkg, null, 2));

// 7. 仅安装 better-sqlite3 的 JS 封装，再用 prebuild-install 下载匹配 Electron 40 ABI 的预编译 .node 二进制
run(npmCmd, ['install', '--omit=dev', '--ignore-scripts', '--no-package-lock', '--no-audit', '--no-fund'], stageDir);

const sqliteDir = path.join(stageDir, 'node_modules/better-sqlite3');
const prebuildBin = path.join(desktopDir, 'node_modules/prebuild-install/bin.js');
const prebuildArgs = [
  prebuildBin,
  '--runtime=electron',
  `--target=${electronVersion}`,
  `--platform=${targetPlatform}`,
  `--arch=${targetArch}`,
  '--force',
];

try {
  run(process.execPath, prebuildArgs, sqliteDir);
} catch {
  console.log('> 默认源下载失败，回退至 npmmirror 镜像拉取 better-sqlite3 Electron 预编译二进制...');
  run(process.execPath, prebuildArgs, sqliteDir, {
    npm_config_better_sqlite3_binary_host_mirror: 'https://registry.npmmirror.com/-/binary/better-sqlite3',
  });
}

const nativeAddon = path.join(sqliteDir, 'build/Release/better_sqlite3.node');
if (!fs.existsSync(nativeAddon)) {
  throw new Error(`未找到 Electron 原生模块：${nativeAddon}`);
}
console.log(`✓ stage 准备完成（Electron ${electronVersion} / ${targetPlatform}-${targetArch}，原生模块就绪）`);
