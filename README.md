# AgentWeave Studio

纯本地单机多 Agent 协作工作台：通过「Agent 角色资产库 + 极简 5 原语拖拽画布 + 自研确定性 DAG 并发调度引擎」，零外部运维成本在本地编排、运行与回放多角色、多模型协同流水线。

## 下载与安装（推荐 · 零环境依赖）

无需安装 Node.js 或配置命令行，直接前往 **[GitHub Releases](https://github.com/2296033235/agentweave-studio/releases/latest)** 下载桌面客户端：

| 平台 | 文件 | 说明 |
| --- | --- | --- |
| **Windows (x64)** | `AgentWeave-Studio-Setup-x.y.z-x64.exe` | 标准安装向导（支持自选路径、桌面与开始菜单快捷方式） |
| **Windows (x64)** | `AgentWeave-Studio-Portable-x.y.z-x64.exe` | 绿色免安装单文件，下载后双击直接启动 |
| **macOS / Linux** | 推送 `v*` 标签后由 GitHub Actions 自动构建 `.dmg` / `.AppImage` / `.deb` | 见 `.github/workflows/release.yml` |

> **桌面版数据目录**：桌面端默认将 SQLite 数据库与本地密钥保存在系统应用数据目录（Windows 下为 `%APPDATA%\AgentWeave Studio\data\agentweave.db`），可在应用顶部菜单 **文件 → 打开本地数据目录** 快速定位与备份，升级软件不丢数据。

---

## 核心特性

- **多功能 Agent 对话台（`/chat`）**：内置可持久化历史会话与多轮上下文记忆的聊天工作台，支持**直连单个 Agent 角色（含本机 Codex CLI / Ollama / 云端模型）**或**绑定任意 DAG 工作流**连续对话；底部多功能输入座舱支持 **`对话` / `Plan 规划`（只读屏蔽写入 + 一键批准执行）/ `Goal 目标`（最多 5 轮自主执行与自检闭环）** 三模式切换（兼容 `/plan`、`/goal` 快捷指令），并支持点击、拖拽或 `Ctrl+V` 粘贴添加代码、文档与图片附件。
- **极简 5 类画布节点原语与高效编辑体验**：`start`（动态运行参数）、`master_agent`（主控规划 / 路由 / 汇总）、`worker_agent`（专项执行）、`condition_gate`（多分支条件分流 + `default` 兜底）、`end`（Markdown 最终产物）；内置**一键自动拓扑排版**、`Ctrl+Z`/`Ctrl+Y` 50 步撤销重做、**画布节点右键上下文菜单**、左右边框拖拽调宽，以及**单节点调试重跑**（自动复用上次运行的上游输出）。
- **工作流脱敏导入导出（`.agentweave.json`）**：支持连同关联角色一键导出为 JSON 包（自动剥离 API Key 与本机私有提供方 ID），跨设备导入时智能匹配同类提供方并支持兜底回退提示。
- **角色资产池与实时联动**：默认实时继承角色库参数，支持单节点逐字段局部覆写、一键重置继承与「解除联动」固化配置；删除正被工作流引用的 Agent 触发 `409 Conflict` 引用保护。
- **自研纯确定性 DAG 并发引擎**：
  - Kahn 算法前后端共用静态校验（有向环路拦截、孤立节点检查、祖先变量合法性检查）；
  - 动态入度并发调度池（受 `max_concurrency` 控制，不粗糙按层阻塞）；
  - 条件分叉与菱形汇合跳过传播（单路跳过不阻塞汇合，全路跳过自动向下传播）；
  - 单节点失败默认 fail-fast 熔断，支持按需开启 **0–3 次指数退避自动重试**（`ToolError` 保持即时熔断）+ `AbortController` 实时取消 + SSE 流式推送。
- **多模型与本机 CLI Agent 统一适配**：支持 OpenAI 兼容接口（自定义 Base URL + 一键拉取上游模型列表）、Google Gemini、本地 Ollama、开箱即用的 **Mock Provider**，以及 **本机 CLI Agent 自动扫描与一键接入**（Claude Code / Codex / Gemini CLI / OpenClaw / OpenCode / Aider / Antigravity CLI / 自定义 CLI），复用本机登录态、流式吐字，在 Trace 面板提供实时 `stderr` 终端日志与终端 `resume` 接管命令。
- **AW 平台统一工作目录与内置安全工具**：所有模型的 `fs_read` / `fs_write`（经 `path.resolve` + `path.relative` + `fs.realpath` 三重防穿越校验）以及本机 CLI Agent 产生的文件统一保存在全局 `workspace_root` 目录内（桌面端支持原生系统文件夹选择框与一键打开目录）；另内置 `web_search`（Tavily / Brave / 自定义 Webhook）与 `http_request`（仅 http/https、15s 超时、1MB 上限、正文截断）。
- **单文件本地持久化**：SQLite（`better-sqlite3` + Drizzle ORM），API Key 本地 AES-256-GCM 密文存储，接口仅返回脱敏掩码。

---

## 开发者从源码运行与打包

需要 **Node.js >= 20**。

### 1. 安装依赖

```bash
npm install
```

> **提示（npm 11 用户）**：若安装时 `npm` 拦截了 `better-sqlite3` 或 `esbuild` 的原生构建脚本，执行以下命令放行并重建：
>
> ```bash
> npm install-scripts approve better-sqlite3 esbuild
> npm rebuild better-sqlite3 esbuild
> ```

### 2. Web 开发模式与单进程模式

```bash
# 开发模式（前端 http://127.0.0.1:5173 + 后端 http://127.0.0.1:8787）
npm run dev

# 生产构建与单端口启动（访问 http://127.0.0.1:8787）
npm run build
npm start

# 类型检查与单元测试
npm run typecheck
npm run test
```

### 3. 本地打包桌面客户端（Electron）

```bash
# 首次安装桌面打包依赖（apps/desktop 独立于根 workspaces，不污染根 Node ABI）
npm run desktop:install

# 本地直接启动桌面端窗口预览
npm run desktop:start

# 打包当前平台安装包（产物输出至 apps/desktop/release/）
npm run desktop:dist:win   # Windows NSIS 安装包 + Portable 便携版
npm --prefix apps/desktop run dist:mac    # macOS .dmg + .zip
npm --prefix apps/desktop run dist:linux  # Linux .AppImage + .deb
```

### 4. 发布新版本（GitHub Actions 自动构建三端）

推送形如 `v0.2.0` 的标签即可触发 [.github/workflows/release.yml](.github/workflows/release.yml)，自动在 Windows / macOS / Linux 三端完成校验、打包并发布至 GitHub Releases：

```bash
git tag v0.2.0
git push origin v0.2.0
```

---

## 环境变量说明（Web / 自托管模式）

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` / `AGENTWEAVE_PORT` | `8787` | 后端监听端口 |
| `HOST` | `127.0.0.1` | 后端绑定地址 |
| `AGENTWEAVE_DB_PATH` | `./data/agentweave.db` | SQLite 数据库文件路径（相对仓库根目录或绝对路径） |
| `AGENTWEAVE_SECRET` | （自动生成 `./data/.secret.key`） | API Key 本地 AES-256-GCM 加密口令 |
| `AGENTWEAVE_MOCK_DELAY_MS` | `18` | 内置 Mock Provider 流式吐字块间隔（毫秒） |
| `AGENTWEAVE_WEB_DIST` | `apps/web/dist` | 生产模式托管的前端静态目录 |

## 变量模板语法

在节点提示词模板、条件门控表达式与结束节点输出模板中，支持统一变量语法（面板内置「插入上游变量」可视化选择器）：

- `{{start.<fieldName>}}`：引用开始节点的运行输入字段；
- `{{<nodeId>.output}}`：引用上游祖先节点的最终文本输出；
- `{{<nodeId>.json.<dot.path>}}`：引用上游 JSON 模式祖先节点的嵌套字段（支持数组下标如 `.items.0`）。

当某个上游分支因条件门控未命中而被跳过时，汇合节点中引用该前驱的变量会自动安全降级为空字符串，并在 System Prompt 附带上下文说明。

## 内置 Mock Provider 与开箱模板

首次启动时自动初始化内置 `Mock Provider`、8 个示例主/子 Agent 以及 2 套预设模板：

1. **竞品并行调研小组**：`Start → 调研规划师（JSON） → 并行（资料研究员 [web_search] + 接口数据专员 [http_request]） → 总编汇总师 → End`
2. **任务复杂度条件分流流水线**：`Start → 分诊路由官（JSON） → 条件门控 → 分流（快速回复 / 深度分析） → 菱形汇合至质检整理官 → End`

Mock Provider 支持通过模型名称控制行为，便于联调与故障演练：

- `mock-stream`（默认）：按 `AGENTWEAVE_MOCK_DELAY_MS` 流式吐字；
- `mock-fast`：零延迟即时返回；
- `mock-slow`：5 倍延迟（用于测试并行与运行中手动取消）；
- `mock-fail`：主动抛出模拟失败（用于测试 fail-fast 熔断）。

## 安全底线

- 跨边界数据（API 入参、工作流图 JSON、工具入参、模型 JSON 结构化输出）均经过 Zod 严格校验；
- API Key 仅存放在本地服务端密文列中，绝不通过 API 明文返回，也不会写入 `node_executions` 快照或 SSE 事件流；
- `fs_read` / `fs_write` 默认禁用，必须由用户在「设置」页显式配置本地目录并校验通过后启用；
- `web_search` 仅接入标准搜索 API，不包含任何网页抓取或绕过反爬脚本。

## 目录结构

```text
agentweave-studio/
├── package.json              # npm workspaces 根配置（dev / build / start / test / typecheck / desktop:*）
├── .github/workflows/        # CI 与多平台桌面端自动发布 GitHub Actions
├── packages/
│   └── shared/               # 前后端共享 Zod Schema、Kahn DAG 校验器、变量模板与条件求值器
└── apps/
    ├── server/               # Hono + SQLite (better-sqlite3 + Drizzle) + DAG 调度引擎 + Vercel AI SDK
    ├── web/                  # React 19 + Vite + @xyflow/react + Tailwind CSS v4 + Zustand
    └── desktop/              # Electron 40 桌面客户端封装与 electron-builder 多平台打包配置
```

## License

[MIT](./LICENSE)
