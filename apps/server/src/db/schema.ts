import { integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const modelProviders = sqliteTable('model_providers', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  type: text('type', { enum: ['openai_compatible', 'google_gemini', 'ollama', 'local_cli', 'mock'] }).notNull(),
  baseUrl: text('base_url').notNull().default(''),
  apiKeyEncrypted: text('api_key_encrypted').notNull().default(''),
  defaultModel: text('default_model').notNull().default(''),
  cliPreset: text('cli_preset').notNull().default(''),
  cliArgsJson: text('cli_args_json').notNull().default('[]'),
  isBuiltin: integer('is_builtin', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const agents = sqliteTable('agents', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  roleType: text('role_type', { enum: ['master', 'worker'] }).notNull(),
  description: text('description').notNull().default(''),
  avatarColor: text('avatar_color').notNull().default('#6366f1'),
  providerId: text('provider_id').notNull(),
  modelName: text('model_name').notNull().default(''),
  temperature: real('temperature').notNull().default(0.7),
  systemPrompt: text('system_prompt').notNull().default(''),
  outputMode: text('output_mode', { enum: ['text', 'json'] }).notNull().default('text'),
  outputSchemaJson: text('output_schema_json').notNull().default(''),
  enabledToolsJson: text('enabled_tools_json').notNull().default('[]'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const workflows = sqliteTable('workflows', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  graphJson: text('graph_json').notNull(),
  isPreset: integer('is_preset', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const workflowRuns = sqliteTable('workflow_runs', {
  id: text('id').primaryKey(),
  workflowId: text('workflow_id').notNull(),
  workflowNameSnapshot: text('workflow_name_snapshot').notNull(),
  /** 运行时的画布快照（用于历史回放） */
  graphSnapshotJson: text('graph_snapshot_json').notNull().default(''),
  status: text('status', { enum: ['running', 'completed', 'failed', 'cancelled'] }).notNull(),
  inputJson: text('input_json').notNull().default('{}'),
  finalOutput: text('final_output').notNull().default(''),
  totalPromptTokens: integer('total_prompt_tokens').notNull().default(0),
  totalCompletionTokens: integer('total_completion_tokens').notNull().default(0),
  durationMs: integer('duration_ms'),
  errorMessage: text('error_message'),
  createdAt: text('created_at').notNull(),
  finishedAt: text('finished_at'),
});

export const nodeExecutions = sqliteTable('node_executions', {
  id: text('id').primaryKey(),
  runId: text('run_id').notNull(),
  nodeId: text('node_id').notNull(),
  nodeType: text('node_type', { enum: ['start', 'master_agent', 'worker_agent', 'condition_gate', 'end'] }).notNull(),
  nodeLabel: text('node_label').notNull().default(''),
  agentSnapshotJson: text('agent_snapshot_json'),
  status: text('status', { enum: ['pending', 'running', 'completed', 'skipped', 'failed', 'cancelled'] }).notNull(),
  resolvedPrompt: text('resolved_prompt').notNull().default(''),
  outputText: text('output_text').notNull().default(''),
  outputJson: text('output_json'),
  toolCallsJson: text('tool_calls_json').notNull().default('[]'),
  cliSessionJson: text('cli_session_json'),
  stderrLog: text('stderr_log').notNull().default(''),
  promptTokens: integer('prompt_tokens').notNull().default(0),
  completionTokens: integer('completion_tokens').notNull().default(0),
  durationMs: integer('duration_ms'),
  errorMessage: text('error_message'),
  startedAt: text('started_at'),
  finishedAt: text('finished_at'),
});

export const appSettings = sqliteTable('app_settings', {
  id: integer('id').primaryKey(),
  workspaceRoot: text('workspace_root').notNull().default(''),
  searchProvider: text('search_provider', { enum: ['none', 'tavily', 'brave', 'custom_webhook'] }).notNull().default('none'),
  searchApiKey: text('search_api_key').notNull().default(''),
  searchEndpoint: text('search_endpoint').notNull().default(''),
  maxConcurrency: integer('max_concurrency').notNull().default(4),
  nodeTimeoutMs: integer('node_timeout_ms').notNull().default(120000),
  maxToolSteps: integer('max_tool_steps').notNull().default(5),
  maxRetries: integer('max_retries').notNull().default(0),
  updatedAt: text('updated_at').notNull(),
});

export const appMeta = sqliteTable('app_meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

export const chatSessions = sqliteTable('chat_sessions', {
  id: text('id').primaryKey(),
  title: text('title').notNull().default('新对话'),
  targetType: text('target_type', { enum: ['agent', 'workflow'] }).notNull(),
  targetId: text('target_id').notNull(),
  mode: text('mode', { enum: ['chat', 'plan', 'goal'] }).notNull().default('chat'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const chatMessages = sqliteTable('chat_messages', {
  id: text('id').primaryKey(),
  sessionId: text('session_id').notNull(),
  role: text('role', { enum: ['user', 'assistant'] }).notNull(),
  mode: text('mode', { enum: ['chat', 'plan', 'goal'] }).notNull().default('chat'),
  content: text('content').notNull().default(''),
  attachmentsJson: text('attachments_json').notNull().default('[]'),
  toolCallsJson: text('tool_calls_json').notNull().default('[]'),
  metaJson: text('meta_json').notNull().default('{}'),
  cliSessionJson: text('cli_session_json'),
  stderrLog: text('stderr_log').notNull().default(''),
  runId: text('run_id'),
  status: text('status', { enum: ['streaming', 'completed', 'failed', 'cancelled'] }).notNull().default('completed'),
  promptTokens: integer('prompt_tokens').notNull().default(0),
  completionTokens: integer('completion_tokens').notNull().default(0),
  durationMs: integer('duration_ms'),
  errorMessage: text('error_message'),
  createdAt: text('created_at').notNull(),
});

export const chatAttachments = sqliteTable('chat_attachments', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  mimeType: text('mime_type').notNull().default('application/octet-stream'),
  size: integer('size').notNull().default(0),
  storedPath: text('stored_path').notNull(),
  textContent: text('text_content').notNull().default(''),
  truncated: integer('truncated', { mode: 'boolean' }).notNull().default(false),
  isImage: integer('is_image', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
});

export const schema = {
  modelProviders,
  agents,
  workflows,
  workflowRuns,
  nodeExecutions,
  appSettings,
  appMeta,
  chatSessions,
  chatMessages,
  chatAttachments,
};
