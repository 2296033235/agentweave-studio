import type Database from 'better-sqlite3';

/**
 * 轻量自动迁移：按版本号顺序执行，记录于 schema_migrations。
 * 与 db/schema.ts 中的 Drizzle 表定义保持一致。
 */
const MIGRATIONS: { version: number; name: string; sql: string }[] = [
  {
    version: 1,
    name: 'init',
    sql: `
CREATE TABLE IF NOT EXISTS model_providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('openai_compatible','google_gemini','ollama','mock')),
  base_url TEXT NOT NULL DEFAULT '',
  api_key_encrypted TEXT NOT NULL DEFAULT '',
  default_model TEXT NOT NULL DEFAULT '',
  is_builtin INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role_type TEXT NOT NULL CHECK (role_type IN ('master','worker')),
  description TEXT NOT NULL DEFAULT '',
  avatar_color TEXT NOT NULL DEFAULT '#6366f1',
  provider_id TEXT NOT NULL,
  model_name TEXT NOT NULL DEFAULT '',
  temperature REAL NOT NULL DEFAULT 0.7,
  system_prompt TEXT NOT NULL DEFAULT '',
  output_mode TEXT NOT NULL DEFAULT 'text' CHECK (output_mode IN ('text','json')),
  output_schema_json TEXT NOT NULL DEFAULT '',
  enabled_tools_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workflows (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  graph_json TEXT NOT NULL,
  is_preset INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workflow_runs (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  workflow_name_snapshot TEXT NOT NULL,
  graph_snapshot_json TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('running','completed','failed','cancelled')),
  input_json TEXT NOT NULL DEFAULT '{}',
  final_output TEXT NOT NULL DEFAULT '',
  total_prompt_tokens INTEGER NOT NULL DEFAULT 0,
  total_completion_tokens INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER,
  error_message TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_runs_created ON workflow_runs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_runs_workflow ON workflow_runs (workflow_id);

CREATE TABLE IF NOT EXISTS node_executions (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  node_type TEXT NOT NULL,
  node_label TEXT NOT NULL DEFAULT '',
  agent_snapshot_json TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','running','completed','skipped','failed','cancelled')),
  resolved_prompt TEXT NOT NULL DEFAULT '',
  output_text TEXT NOT NULL DEFAULT '',
  output_json TEXT,
  tool_calls_json TEXT NOT NULL DEFAULT '[]',
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER,
  error_message TEXT,
  started_at TEXT,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_node_exec_run ON node_executions (run_id);

CREATE TABLE IF NOT EXISTS app_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  workspace_root TEXT NOT NULL DEFAULT '',
  search_provider TEXT NOT NULL DEFAULT 'none' CHECK (search_provider IN ('none','tavily','brave','custom_webhook')),
  search_api_key TEXT NOT NULL DEFAULT '',
  search_endpoint TEXT NOT NULL DEFAULT '',
  max_concurrency INTEGER NOT NULL DEFAULT 4,
  node_timeout_ms INTEGER NOT NULL DEFAULT 120000,
  max_tool_steps INTEGER NOT NULL DEFAULT 5,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`,
  },
  {
    version: 2,
    name: 'local_cli_support',
    sql: `
CREATE TABLE model_providers_v2 (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('openai_compatible','google_gemini','ollama','local_cli','mock')),
  base_url TEXT NOT NULL DEFAULT '',
  api_key_encrypted TEXT NOT NULL DEFAULT '',
  default_model TEXT NOT NULL DEFAULT '',
  cli_preset TEXT NOT NULL DEFAULT '',
  cli_args_json TEXT NOT NULL DEFAULT '[]',
  is_builtin INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
INSERT INTO model_providers_v2 (id, name, type, base_url, api_key_encrypted, default_model, is_builtin, created_at, updated_at)
  SELECT id, name, type, base_url, api_key_encrypted, default_model, is_builtin, created_at, updated_at FROM model_providers;
DROP TABLE model_providers;
ALTER TABLE model_providers_v2 RENAME TO model_providers;

ALTER TABLE node_executions ADD COLUMN cli_session_json TEXT;
`,
  },
  {
    version: 3,
    name: 'retries_and_stderr_log',
    sql: `
ALTER TABLE app_settings ADD COLUMN max_retries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE node_executions ADD COLUMN stderr_log TEXT NOT NULL DEFAULT '';
`,
  },
  {
    version: 4,
    name: 'chat_sessions_and_attachments',
    sql: `
CREATE TABLE IF NOT EXISTS chat_sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '新对话',
  target_type TEXT NOT NULL CHECK (target_type IN ('agent','workflow')),
  target_id TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'chat' CHECK (mode IN ('chat','plan','goal')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_updated ON chat_sessions (updated_at DESC);

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  mode TEXT NOT NULL DEFAULT 'chat' CHECK (mode IN ('chat','plan','goal')),
  content TEXT NOT NULL DEFAULT '',
  attachments_json TEXT NOT NULL DEFAULT '[]',
  tool_calls_json TEXT NOT NULL DEFAULT '[]',
  meta_json TEXT NOT NULL DEFAULT '{}',
  cli_session_json TEXT,
  stderr_log TEXT NOT NULL DEFAULT '',
  run_id TEXT,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('streaming','completed','failed','cancelled')),
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER,
  error_message TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_messages_session ON chat_messages (session_id, created_at ASC);

CREATE TABLE IF NOT EXISTS chat_attachments (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  size INTEGER NOT NULL DEFAULT 0,
  stored_path TEXT NOT NULL,
  text_content TEXT NOT NULL DEFAULT '',
  truncated INTEGER NOT NULL DEFAULT 0,
  is_image INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
`,
  },
];

export function runMigrations(sqlite: Database.Database): number[] {
  sqlite.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)`);
  const applied = new Set(
    (sqlite.prepare('SELECT version FROM schema_migrations').all() as { version: number }[]).map((r) => r.version),
  );
  const done: number[] = [];
  for (const m of MIGRATIONS) {
    if (applied.has(m.version)) continue;
    const tx = sqlite.transaction(() => {
      sqlite.exec(m.sql);
      sqlite.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(m.version, m.name, new Date().toISOString());
    });
    tx();
    done.push(m.version);
  }
  return done;
}
