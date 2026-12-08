import { z } from 'zod';

/* ------------------------------------------------------------------ */
/* 基础枚举                                                             */
/* ------------------------------------------------------------------ */

export const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const ProviderTypeSchema = z.enum(['openai_compatible', 'google_gemini', 'ollama', 'local_cli', 'mock']);
export type ProviderType = z.infer<typeof ProviderTypeSchema>;

export const CLI_PRESET_IDS = ['claude', 'codex', 'gemini', 'openclaw', 'opencode', 'aider', 'agy', 'custom'] as const;
export const CliPresetIdSchema = z.enum(CLI_PRESET_IDS);
export type CliPresetId = z.infer<typeof CliPresetIdSchema>;

export const AgentRoleTypeSchema = z.enum(['master', 'worker']);
export type AgentRoleType = z.infer<typeof AgentRoleTypeSchema>;

export const OutputModeSchema = z.enum(['text', 'json']);
export type OutputMode = z.infer<typeof OutputModeSchema>;

export const TOOL_NAMES = ['web_search', 'http_request', 'fs_read', 'fs_write'] as const;
export const ToolNameSchema = z.enum(TOOL_NAMES);
export type ToolName = z.infer<typeof ToolNameSchema>;

export const SearchProviderSchema = z.enum(['none', 'tavily', 'brave', 'custom_webhook']);
export type SearchProvider = z.infer<typeof SearchProviderSchema>;

export const NodeTypeSchema = z.enum(['start', 'master_agent', 'worker_agent', 'condition_gate', 'end']);
export type NodeType = z.infer<typeof NodeTypeSchema>;

export const ConditionOperatorSchema = z.enum(['equals', 'not_equals', 'contains', 'regex', 'exists']);
export type ConditionOperator = z.infer<typeof ConditionOperatorSchema>;

export const RunStatusSchema = z.enum(['running', 'completed', 'failed', 'cancelled']);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const NodeStatusSchema = z.enum(['pending', 'running', 'completed', 'skipped', 'failed', 'cancelled']);
export type NodeStatus = z.infer<typeof NodeStatusSchema>;

/* ------------------------------------------------------------------ */
/* JSON 输出 Schema（JSON Schema 子集，运行时转换为 Zod 校验）           */
/* ------------------------------------------------------------------ */

/** 校验 output_schema_json 是否为合法 JSON 且为对象 */
export const OutputSchemaJsonSchema = z
  .string()
  .max(20000)
  .refine(
    (s) => {
      if (s.trim() === '') return true;
      try {
        const v: unknown = JSON.parse(s);
        return typeof v === 'object' && v !== null && !Array.isArray(v);
      } catch {
        return false;
      }
    },
    { message: '输出 Schema 必须是合法的 JSON 对象（JSON Schema 子集）' },
  );

/* ------------------------------------------------------------------ */
/* 模型提供方                                                           */
/* ------------------------------------------------------------------ */

export const ProviderInputSchema = z.object({
  name: z.string().trim().min(1, '名称不能为空').max(80),
  type: ProviderTypeSchema,
  baseUrl: z.string().trim().max(500).default(''),
  /** 未传或为 undefined 表示保持原值；空字符串表示清除 */
  apiKey: z.string().max(4000).optional(),
  defaultModel: z.string().trim().max(200).default(''),
  /** 仅 type='local_cli' 时有效：内置 CLI 预设标识 */
  cliPreset: CliPresetIdSchema.optional(),
  /** 仅 type='local_cli' 时有效：自定义附加参数列表 */
  cliArgs: z.array(z.string().max(1000)).max(50).optional(),
});
export type ProviderInput = z.input<typeof ProviderInputSchema>;

export const ProviderTestInputSchema = z.object({
  id: z.string().optional(),
  type: ProviderTypeSchema,
  baseUrl: z.string().trim().max(500).default(''),
  apiKey: z.string().max(4000).optional(),
  model: z.string().trim().max(200).default(''),
  cliPreset: CliPresetIdSchema.optional(),
  cliArgs: z.array(z.string().max(1000)).max(50).optional(),
});
export type ProviderTestInput = z.input<typeof ProviderTestInputSchema>;

export interface ModelProviderPublic {
  id: string;
  name: string;
  type: ProviderType;
  baseUrl: string;
  defaultModel: string;
  cliPreset: CliPresetId | '';
  cliArgs: string[];
  isBuiltin: boolean;
  hasApiKey: boolean;
  apiKeyMasked: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
  sample?: string;
}

export const ProviderModelsInputSchema = z.object({
  id: z.string().optional(),
  type: ProviderTypeSchema,
  baseUrl: z.string().trim().max(500).default(''),
  apiKey: z.string().max(4000).optional(),
  cliPreset: CliPresetIdSchema.optional(),
});
export type ProviderModelsInput = z.input<typeof ProviderModelsInputSchema>;

export interface ProviderModelItem {
  id: string;
  label?: string;
}

export interface ProviderModelsResult {
  ok: boolean;
  latencyMs: number;
  message: string;
  models: ProviderModelItem[];
}

export interface DetectedCliAgent {
  presetId: CliPresetId;
  name: string;
  command: string;
  found: boolean;
  executablePath: string;
  version: string;
  description: string;
  defaultModel: string;
  supportsResume: boolean;
}

export interface CliSessionInfo {
  presetId: CliPresetId;
  executablePath: string;
  cwd: string;
  usingDefaultWorkspace: boolean;
  sessionId?: string;
  resumeCommand?: string;
}

/* ------------------------------------------------------------------ */
/* Agent 角色资产                                                       */
/* ------------------------------------------------------------------ */

export const AgentInputSchema = z.object({
  name: z.string().trim().min(1, '名称不能为空').max(80),
  roleType: AgentRoleTypeSchema,
  description: z.string().max(2000).default(''),
  avatarColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, '颜色需为 #RRGGBB 格式')
    .default('#6366f1'),
  providerId: z.string().min(1, '请选择模型提供方'),
  modelName: z.string().trim().max(200).default(''),
  temperature: z.number().min(0).max(2).default(0.7),
  systemPrompt: z.string().max(50000).default(''),
  outputMode: OutputModeSchema.default('text'),
  outputSchemaJson: OutputSchemaJsonSchema.default(''),
  enabledTools: z.array(ToolNameSchema).max(TOOL_NAMES.length).default([]),
});
export type AgentInput = z.input<typeof AgentInputSchema>;

export interface AgentReference {
  workflowId: string;
  workflowName: string;
  nodeIds: string[];
}

export interface Agent {
  id: string;
  name: string;
  roleType: AgentRoleType;
  description: string;
  avatarColor: string;
  providerId: string;
  modelName: string;
  temperature: number;
  systemPrompt: string;
  outputMode: OutputMode;
  outputSchemaJson: string;
  enabledTools: ToolName[];
  createdAt: string;
  updatedAt: string;
  references?: AgentReference[];
}

/* ------------------------------------------------------------------ */
/* 画布节点                                                             */
/* ------------------------------------------------------------------ */

const NodeIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(IDENTIFIER_RE, '节点 ID 仅允许字母、数字与下划线，且不能以数字开头');

const PositionSchema = z.object({ x: z.number(), y: z.number() });

export const StartFieldSchema = z.object({
  name: z.string().min(1).max(64).regex(IDENTIFIER_RE, '字段名仅允许字母、数字与下划线，且不能以数字开头'),
  label: z.string().max(120).default(''),
  required: z.boolean().default(false),
  defaultValue: z.string().max(20000).default(''),
  multiline: z.boolean().default(false),
});
export type StartField = z.infer<typeof StartFieldSchema>;

export const StartNodeDataSchema = z.object({
  label: z.string().max(120).default('开始'),
  fields: z.array(StartFieldSchema).max(50).default([]),
});
export type StartNodeData = z.infer<typeof StartNodeDataSchema>;

/** 可局部覆写的 Agent 字段 */
export const AgentOverridesSchema = z.object({
  providerId: z.string().min(1).optional(),
  modelName: z.string().max(200).optional(),
  temperature: z.number().min(0).max(2).optional(),
  systemPrompt: z.string().max(50000).optional(),
  outputMode: OutputModeSchema.optional(),
  outputSchemaJson: OutputSchemaJsonSchema.optional(),
  enabledTools: z.array(ToolNameSchema).optional(),
});
export type AgentOverrides = z.infer<typeof AgentOverridesSchema>;
export const OVERRIDABLE_FIELDS = [
  'providerId',
  'modelName',
  'temperature',
  'systemPrompt',
  'outputMode',
  'outputSchemaJson',
  'enabledTools',
] as const satisfies readonly (keyof AgentOverrides)[];
export type OverridableField = (typeof OVERRIDABLE_FIELDS)[number];

export const AgentNodeDataSchema = z.object({
  label: z.string().max(120).default(''),
  /** 关联的角色库 Agent；为 null 表示已解除联动（固化为节点独立配置） */
  agentId: z.string().nullable().default(null),
  /** 解除联动后保留的角色名称（用于展示） */
  detachedName: z.string().max(120).optional(),
  detachedColor: z.string().max(20).optional(),
  overrides: AgentOverridesSchema.default({}),
  /** 节点级用户提示词模板（支持 {{变量}}） */
  promptTemplate: z.string().max(50000).default(''),
});
export type AgentNodeData = z.infer<typeof AgentNodeDataSchema>;

export const ConditionRuleSchema = z.object({
  id: z.string().min(1).max(64).regex(IDENTIFIER_RE),
  label: z.string().max(120).default(''),
  expression: z.string().max(2000).default(''),
  operator: ConditionOperatorSchema.default('equals'),
  value: z.string().max(2000).default(''),
});
export type ConditionRule = z.infer<typeof ConditionRuleSchema>;

export const ConditionGateDataSchema = z.object({
  label: z.string().max(120).default('条件门控'),
  rules: z.array(ConditionRuleSchema).max(20).default([]),
  defaultLabel: z.string().max(120).default('默认'),
});
export type ConditionGateData = z.infer<typeof ConditionGateDataSchema>;

export const EndNodeDataSchema = z.object({
  label: z.string().max(120).default('结束'),
  outputTemplate: z.string().max(50000).default(''),
});
export type EndNodeData = z.infer<typeof EndNodeDataSchema>;

export const DEFAULT_BRANCH_HANDLE = 'default';

export const StartNodeSchema = z.object({
  id: NodeIdSchema,
  type: z.literal('start'),
  position: PositionSchema,
  data: StartNodeDataSchema,
});
export const MasterAgentNodeSchema = z.object({
  id: NodeIdSchema,
  type: z.literal('master_agent'),
  position: PositionSchema,
  data: AgentNodeDataSchema,
});
export const WorkerAgentNodeSchema = z.object({
  id: NodeIdSchema,
  type: z.literal('worker_agent'),
  position: PositionSchema,
  data: AgentNodeDataSchema,
});
export const ConditionGateNodeSchema = z.object({
  id: NodeIdSchema,
  type: z.literal('condition_gate'),
  position: PositionSchema,
  data: ConditionGateDataSchema,
});
export const EndNodeSchema = z.object({
  id: NodeIdSchema,
  type: z.literal('end'),
  position: PositionSchema,
  data: EndNodeDataSchema,
});

export const WorkflowNodeSchema = z.discriminatedUnion('type', [
  StartNodeSchema,
  MasterAgentNodeSchema,
  WorkerAgentNodeSchema,
  ConditionGateNodeSchema,
  EndNodeSchema,
]);
export type WorkflowNode = z.infer<typeof WorkflowNodeSchema>;
export type StartNode = z.infer<typeof StartNodeSchema>;
export type AgentNode = z.infer<typeof MasterAgentNodeSchema> | z.infer<typeof WorkerAgentNodeSchema>;
export type ConditionGateNode = z.infer<typeof ConditionGateNodeSchema>;
export type EndNode = z.infer<typeof EndNodeSchema>;

export function isAgentNode(n: WorkflowNode): n is AgentNode {
  return n.type === 'master_agent' || n.type === 'worker_agent';
}

export const WorkflowEdgeSchema = z.object({
  id: z.string().min(1).max(200),
  source: z.string().min(1),
  target: z.string().min(1),
  sourceHandle: z.string().nullish(),
  targetHandle: z.string().nullish(),
});
export type WorkflowEdge = z.infer<typeof WorkflowEdgeSchema>;

export const ViewportSchema = z.object({ x: z.number(), y: z.number(), zoom: z.number().positive() });

export const WorkflowGraphSchema = z.object({
  nodes: z.array(WorkflowNodeSchema).max(500),
  edges: z.array(WorkflowEdgeSchema).max(2000),
  viewport: ViewportSchema.default({ x: 0, y: 0, zoom: 1 }),
});
export type WorkflowGraph = z.infer<typeof WorkflowGraphSchema>;

export const WorkflowInputSchema = z.object({
  name: z.string().trim().min(1, '名称不能为空').max(120),
  description: z.string().max(2000).default(''),
  graph: WorkflowGraphSchema,
});
export type WorkflowInput = z.input<typeof WorkflowInputSchema>;

export interface WorkflowSummary {
  id: string;
  name: string;
  description: string;
  isPreset: boolean;
  nodeCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface Workflow extends WorkflowSummary {
  graph: WorkflowGraph;
}

/* ------------------------------------------------------------------ */
/* 本地设置                                                             */
/* ------------------------------------------------------------------ */

export const SettingsInputSchema = z.object({
  workspaceRoot: z.string().trim().max(1000).optional(),
  searchProvider: SearchProviderSchema.optional(),
  /** undefined 保持原值，空字符串清除 */
  searchApiKey: z.string().max(4000).optional(),
  searchEndpoint: z.string().trim().max(1000).optional(),
  maxConcurrency: z.number().int().min(1).max(32).optional(),
  nodeTimeoutMs: z.number().int().min(1000).max(3_600_000).optional(),
  maxToolSteps: z.number().int().min(1).max(50).optional(),
  /** 单节点失败自动退避重试次数（0 表示不重试，默认 fail-fast） */
  maxRetries: z.number().int().min(0).max(3).optional(),
});
export type SettingsInput = z.infer<typeof SettingsInputSchema>;

export interface AppSettingsPublic {
  workspaceRoot: string;
  searchProvider: SearchProvider;
  hasSearchApiKey: boolean;
  searchApiKeyMasked: string;
  searchEndpoint: string;
  maxConcurrency: number;
  nodeTimeoutMs: number;
  maxToolSteps: number;
  maxRetries: number;
}

/* ------------------------------------------------------------------ */
/* 工作流脱敏导出 / 导入包                                               */
/* ------------------------------------------------------------------ */

export const ExportedAgentSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(80),
  roleType: AgentRoleTypeSchema,
  description: z.string().max(2000).default(''),
  avatarColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#6366f1'),
  modelName: z.string().max(200).default(''),
  temperature: z.number().min(0).max(2).default(0.7),
  systemPrompt: z.string().max(50000).default(''),
  outputMode: OutputModeSchema.default('text'),
  outputSchemaJson: OutputSchemaJsonSchema.default(''),
  enabledTools: z.array(ToolNameSchema).default([]),
  /** 仅用于导入时匹配本机同类提供方，不含任何 API Key 或本地密钥 */
  providerHint: z
    .object({
      type: ProviderTypeSchema,
      name: z.string().max(120).default(''),
      defaultModel: z.string().max(200).default(''),
      cliPreset: CliPresetIdSchema.or(z.literal('')).default(''),
    })
    .optional(),
});
export type ExportedAgent = z.infer<typeof ExportedAgentSchema>;

export const WorkflowExportBundleSchema = z.object({
  schema: z.literal('agentweave.workflow.v1'),
  exportedAt: z.string(),
  workflow: z.object({
    name: z.string().trim().min(1).max(120),
    description: z.string().max(2000).default(''),
    graph: WorkflowGraphSchema,
  }),
  agents: z.array(ExportedAgentSchema).max(200).default([]),
});
export type WorkflowExportBundle = z.infer<typeof WorkflowExportBundleSchema>;

export interface WorkflowImportResult {
  workflow: Workflow;
  createdAgents: number;
  reusedAgents: number;
  warnings: string[];
}

/* ------------------------------------------------------------------ */
/* 运行与单节点调试                                                     */
/* ------------------------------------------------------------------ */

export const RunInputSchema = z.object({
  input: z.record(z.string(), z.string().max(100000)).default({}),
});

export const DebugNodeInputSchema = z.object({
  baseRunId: z.string().optional(),
  input: z.record(z.string(), z.string().max(100000)).optional(),
});
export type DebugNodeInput = z.input<typeof DebugNodeInputSchema>;

export interface ToolCallTrace {
  id: string;
  toolName: string;
  input: unknown;
  output?: unknown;
  error?: string;
  startedAt: string;
  finishedAt?: string;
}

export interface AgentSnapshot {
  agentId: string | null;
  agentName: string;
  roleType: AgentRoleType;
  providerId: string;
  providerName: string;
  providerType: ProviderType | 'unknown';
  modelName: string;
  temperature: number;
  systemPrompt: string;
  outputMode: OutputMode;
  outputSchemaJson: string;
  enabledTools: ToolName[];
  overriddenFields: OverridableField[];
}

export interface NodeExecution {
  id: string;
  runId: string;
  nodeId: string;
  nodeType: NodeType;
  nodeLabel: string;
  agentSnapshot: AgentSnapshot | null;
  status: NodeStatus;
  resolvedPrompt: string;
  outputText: string;
  outputJson: unknown;
  toolCalls: ToolCallTrace[];
  cliSession?: CliSessionInfo | null;
  stderrLog?: string;
  promptTokens: number;
  completionTokens: number;
  durationMs: number | null;
  errorMessage: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface WorkflowRun {
  id: string;
  workflowId: string;
  workflowNameSnapshot: string;
  status: RunStatus;
  input: Record<string, string>;
  finalOutput: string;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  durationMs: number | null;
  errorMessage: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface RunDetail extends WorkflowRun {
  graph: WorkflowGraph | null;
  nodes: NodeExecution[];
}

/* ------------------------------------------------------------------ */
/* SSE 事件                                                             */
/* ------------------------------------------------------------------ */

export type RunEvent =
  | { type: 'run:start'; runId: string; ts: string; workflowName: string; nodeIds: string[] }
  | {
      type: 'node:start';
      runId: string;
      ts: string;
      nodeId: string;
      resolvedPrompt: string;
      agentSnapshot: AgentSnapshot | null;
    }
  | { type: 'node:token'; runId: string; ts: string; nodeId: string; delta: string }
  | { type: 'node:log'; runId: string; ts: string; nodeId: string; stream: 'stderr' | 'info'; text: string }
  | { type: 'node:tool_call'; runId: string; ts: string; nodeId: string; call: ToolCallTrace }
  | { type: 'node:tool_result'; runId: string; ts: string; nodeId: string; call: ToolCallTrace }
  | {
      type: 'node:complete';
      runId: string;
      ts: string;
      nodeId: string;
      outputText: string;
      outputJson: unknown;
      promptTokens: number;
      completionTokens: number;
      durationMs: number;
      /** 条件门控命中的分支 handle */
      matchedHandle?: string;
      /** 本机 CLI Agent 执行元数据（工作目录与可接管会话） */
      cliSession?: CliSessionInfo | null;
    }
  | { type: 'node:skip'; runId: string; ts: string; nodeId: string; reason: string }
  | { type: 'node:error'; runId: string; ts: string; nodeId: string; error: string; status: 'failed' | 'cancelled' }
  | { type: 'run:complete'; runId: string; ts: string; finalOutput: string; durationMs: number; promptTokens: number; completionTokens: number }
  | { type: 'run:error'; runId: string; ts: string; error: string; durationMs: number }
  | { type: 'run:cancelled'; runId: string; ts: string; durationMs: number };

export type RunEventType = RunEvent['type'];

export const RUN_EVENT_TYPES: RunEventType[] = [
  'run:start',
  'node:start',
  'node:token',
  'node:log',
  'node:tool_call',
  'node:tool_result',
  'node:complete',
  'node:skip',
  'node:error',
  'run:complete',
  'run:error',
  'run:cancelled',
];

/* ------------------------------------------------------------------ */
/* 多功能 Agent 对话台（Chat / Plan / Goal + 附件 + 多轮上下文）          */
/* ------------------------------------------------------------------ */

export const ChatModeSchema = z.enum(['chat', 'plan', 'goal']);
export type ChatMode = z.infer<typeof ChatModeSchema>;

export const ChatTargetTypeSchema = z.enum(['agent', 'workflow']);
export type ChatTargetType = z.infer<typeof ChatTargetTypeSchema>;

export const ChatMessageRoleSchema = z.enum(['user', 'assistant']);
export type ChatMessageRole = z.infer<typeof ChatMessageRoleSchema>;

export const ChatMessageStatusSchema = z.enum(['streaming', 'completed', 'failed', 'cancelled']);
export type ChatMessageStatus = z.infer<typeof ChatMessageStatusSchema>;

export const ChatAttachmentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(260),
  mimeType: z.string().max(120).default('application/octet-stream'),
  size: z.number().int().nonnegative(),
  textContent: z.string().max(60000).default(''),
  truncated: z.boolean().default(false),
  isImage: z.boolean().default(false),
  url: z.string().default(''),
  localPath: z.string().default(''),
});
export type ChatAttachment = z.infer<typeof ChatAttachmentSchema>;

export interface ChatGoalStep {
  index: number;
  title: string;
  status: 'running' | 'completed' | 'failed';
  summary: string;
  toolCalls: ToolCallTrace[];
  startedAt: string;
  finishedAt?: string;
}

export interface ChatWorkflowNodeTrace {
  nodeId: string;
  nodeLabel: string;
  status: NodeStatus;
  durationMs: number | null;
  errorMessage?: string | null;
}

export interface ChatMessageMeta {
  goalSteps?: ChatGoalStep[];
  workflowNodes?: ChatWorkflowNodeTrace[];
  planApproved?: boolean;
  targetName?: string;
  modelName?: string;
}

export const ChatSessionCreateSchema = z.object({
  title: z.string().trim().max(120).default('新对话'),
  targetType: ChatTargetTypeSchema.default('agent'),
  targetId: z.string().min(1, '请选择对话目标'),
  mode: ChatModeSchema.default('chat'),
});
export type ChatSessionCreateInput = z.input<typeof ChatSessionCreateSchema>;

export const ChatSessionUpdateSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  targetType: ChatTargetTypeSchema.optional(),
  targetId: z.string().min(1).optional(),
  mode: ChatModeSchema.optional(),
});
export type ChatSessionUpdateInput = z.input<typeof ChatSessionUpdateSchema>;

export const ChatSendMessageSchema = z.object({
  content: z.string().max(100000).default(''),
  mode: ChatModeSchema.optional(),
  attachmentIds: z.array(z.string().min(1)).max(10).default([]),
  executePlanMessageId: z.string().optional(),
});
export type ChatSendMessageInput = z.input<typeof ChatSendMessageSchema>;

export interface ChatSession {
  id: string;
  title: string;
  targetType: ChatTargetType;
  targetId: string;
  mode: ChatMode;
  messageCount?: number;
  lastMessagePreview?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessage {
  id: string;
  sessionId: string;
  role: ChatMessageRole;
  mode: ChatMode;
  content: string;
  attachments: ChatAttachment[];
  toolCalls: ToolCallTrace[];
  meta: ChatMessageMeta;
  cliSession: CliSessionInfo | null;
  stderrLog: string;
  runId: string | null;
  status: ChatMessageStatus;
  promptTokens: number;
  completionTokens: number;
  durationMs: number | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface ChatSessionDetail extends ChatSession {
  messages: ChatMessage[];
}

export type ChatEvent =
  | {
      type: 'chat:start';
      messageId: string;
      sessionId: string;
      mode: ChatMode;
      ts: string;
      targetName?: string;
      modelName?: string;
      runId?: string;
    }
  | { type: 'chat:step'; messageId: string; ts: string; step: ChatGoalStep }
  | { type: 'chat:node'; messageId: string; ts: string; node: ChatWorkflowNodeTrace; runId?: string }
  | { type: 'chat:token'; messageId: string; ts: string; delta: string }
  | { type: 'chat:log'; messageId: string; ts: string; stream: 'stderr' | 'info'; text: string }
  | { type: 'chat:tool_call'; messageId: string; ts: string; call: ToolCallTrace }
  | { type: 'chat:tool_result'; messageId: string; ts: string; call: ToolCallTrace }
  | {
      type: 'chat:complete';
      messageId: string;
      ts: string;
      content: string;
      promptTokens: number;
      completionTokens: number;
      durationMs: number;
      cliSession?: CliSessionInfo | null;
      runId?: string | null;
      meta?: ChatMessageMeta;
    }
  | { type: 'chat:error'; messageId: string; ts: string; error: string; durationMs: number }
  | { type: 'chat:cancelled'; messageId: string; ts: string; durationMs: number };

export type ChatEventType = ChatEvent['type'];

export const CHAT_EVENT_TYPES: ChatEventType[] = [
  'chat:start',
  'chat:step',
  'chat:node',
  'chat:token',
  'chat:log',
  'chat:tool_call',
  'chat:tool_result',
  'chat:complete',
  'chat:error',
  'chat:cancelled',
];

/* ------------------------------------------------------------------ */
/* 内置工具元数据                                                       */
/* ------------------------------------------------------------------ */

export interface ToolMeta {
  name: ToolName;
  label: string;
  description: string;
}

export const TOOL_META: ToolMeta[] = [
  { name: 'web_search', label: '联网搜索', description: '通过 Tavily / Brave / 自定义 Webhook 标准搜索 API 检索网页信息' },
  { name: 'http_request', label: 'HTTP 请求', description: '发起 GET / POST / PUT 请求（15s 超时，1MB 上限，正文截断）' },
  { name: 'fs_read', label: '读取本地文件', description: '读取沙箱目录 workspace_root 内的文本文件（512KB 上限）' },
  { name: 'fs_write', label: '写入本地文件', description: '写入沙箱目录 workspace_root 内的文本文件（自动建目录）' },
];

/** 统一 API 错误体 */
export interface ApiErrorBody {
  error: string;
  code?: string;
  details?: unknown;
}

/** 将 Zod 错误格式化为中文可读信息 */
export function formatZodError(err: z.ZodError): string {
  return err.issues
    .map((i) => {
      const path = i.path.length ? i.path.join('.') : '(root)';
      return `${path}: ${i.message}`;
    })
    .join('; ');
}
