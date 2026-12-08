import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, shell, type MenuItemConstructorOptions } from 'electron';

interface RunningServer {
  host: string;
  port: number;
  url: string;
  dbPath: string;
  hasStatic: boolean;
  close: () => Promise<void>;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let mainWindow: BrowserWindow | null = null;
let runningServer: RunningServer | null = null;
let quitting = false;

// 强制单实例运行，防止重复打开锁死 SQLite 数据库
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function getDataDir(): string {
  return path.join(app.getPath('userData'), 'data');
}

function registerDesktopIpc() {
  ipcMain.handle('aw:pick-directory', async (_event, defaultPath?: unknown) => {
    const opts: Electron.OpenDialogOptions = {
      title: '选择 AgentWeave 统一工作目录',
      properties: ['openDirectory', 'createDirectory'],
    };
    if (typeof defaultPath === 'string' && defaultPath.trim()) {
      const resolved = path.resolve(defaultPath.trim());
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        opts.defaultPath = resolved;
      }
    }
    const res = mainWindow ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0] ?? null;
  });

  ipcMain.handle('aw:open-path', async (_event, rawPath?: unknown) => {
    if (typeof rawPath !== 'string' || !rawPath.trim()) {
      return { ok: false, error: '路径不能为空' };
    }
    const resolved = path.resolve(rawPath.trim());
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      return { ok: false, error: `目录不存在或不可访问：${resolved}` };
    }
    const errMsg = await shell.openPath(resolved);
    return errMsg ? { ok: false, error: errMsg } : { ok: true };
  });
}

function createAppMenu(serverUrl: string) {
  const isMac = process.platform === 'darwin';
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const, label: '关于 AgentWeave Studio' },
              { type: 'separator' as const },
              { role: 'hide' as const, label: '隐藏' },
              { role: 'hideOthers' as const, label: '隐藏其他' },
              { role: 'unhide' as const, label: '全部显示' },
              { type: 'separator' as const },
              { role: 'quit' as const, label: '退出' },
            ],
          },
        ]
      : []),
    {
      label: '文件',
      submenu: [
        {
          label: '打开本地数据目录（SQLite）',
          click: () => {
            const dir = getDataDir();
            fs.mkdirSync(dir, { recursive: true });
            void shell.openPath(dir);
          },
        },
        {
          label: '在系统浏览器中打开',
          click: () => {
            void shell.openExternal(serverUrl);
          },
        },
        { type: 'separator' },
        isMac ? { role: 'close', label: '关闭窗口' } : { role: 'quit', label: '退出' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'forceReload', label: '强制重新加载' },
        { role: 'toggleDevTools', label: '切换开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '切换全屏' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: 'GitHub 项目主页',
          click: () => {
            void shell.openExternal('https://github.com/2296033235/agentweave-studio');
          },
        },
        {
          label: '关于 AgentWeave Studio',
          click: () => {
            void dialog.showMessageBox({
              type: 'info',
              title: '关于 AgentWeave Studio',
              message: `AgentWeave Studio v${app.getVersion()}`,
              detail: `纯本地多 Agent 协作工作台\n\n本地服务地址：${serverUrl}\n数据存储目录：${getDataDir()}`,
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createMainWindow(serverUrl: string) {
  const smokeMode = process.env.AGENTWEAVE_DESKTOP_SMOKE === '1';

  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    title: 'AgentWeave Studio · 本地多 Agent 协作工作台',
    backgroundColor: '#f8fafc',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow = win;

  win.once('ready-to-show', () => {
    if (!smokeMode) win.show();
  });

  if (smokeMode) {
    win.webContents.once('did-finish-load', async () => {
      try {
        const res = await fetch(`${serverUrl}/api/workflows`);
        const json = (await res.json()) as { workflows?: unknown[] };
        console.log(`SMOKE_OK url=${serverUrl} workflows=${json.workflows?.length ?? 0}`);
        app.quit();
      } catch (err) {
        console.error('SMOKE_FAIL', err);
        process.exitCode = 1;
        app.quit();
      }
    });
  }

  // 非本机链接交给系统默认浏览器打开
  const localOrigin = new URL(serverUrl).origin;
  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      if (new URL(url).origin !== localOrigin) {
        void shell.openExternal(url);
        return { action: 'deny' };
      }
    } catch {
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  win.on('closed', () => {
    mainWindow = null;
  });

  return win.loadURL(serverUrl);
}

async function boot() {
  const dataDir = getDataDir();
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'agentweave.db');
  const webDistDir = path.join(__dirname, 'web');

  // 动态加载打包好的内置服务端模块
  const serverModuleUrl = new URL('./server.mjs', import.meta.url).href;
  const serverMod = (await import(serverModuleUrl)) as {
    startServer: (opts: Record<string, unknown>) => Promise<RunningServer>;
  };

  runningServer = await serverMod.startServer({
    host: '127.0.0.1',
    port: 18787,
    fallbackToRandomPort: true,
    dbPath,
    dataDir,
    webDistDir,
    quiet: true,
  });

  createAppMenu(runningServer.url);
  await createMainWindow(runningServer.url);
}

app.whenReady().then(() => {
  if (!gotLock) return;
  registerDesktopIpc();
  void boot().catch((err: unknown) => {
    const message = err instanceof Error ? err.stack || err.message : String(err);
    dialog.showErrorBox('AgentWeave Studio 启动失败', message);
    app.quit();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && runningServer) {
      void createMainWindow(runningServer.url);
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', (e) => {
  if (!quitting && runningServer) {
    e.preventDefault();
    quitting = true;
    const srv = runningServer;
    runningServer = null;
    void srv.close().finally(() => {
      app.quit();
    });
  }
});
