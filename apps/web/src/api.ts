import type {
  Agent,
  AgentInput,
  AppSettingsPublic,
  ChatAttachment,
  ChatMessage,
  ChatSendMessageInput,
  ChatSession,
  ChatSessionCreateInput,
  ChatSessionDetail,
  ChatSessionUpdateInput,
  DebugNodeInput,
  DetectedCliAgent,
  GraphValidationResult,
  ModelProviderPublic,
  ProviderInput,
  ProviderModelsInput,
  ProviderModelsResult,
  ProviderTestInput,
  ProviderTestResult,
  RunDetail,
  SettingsInput,
  ToolMeta,
  Workflow,
  WorkflowExportBundle,
  WorkflowGraph,
  WorkflowImportResult,
  WorkflowInput,
  WorkflowRun,
  WorkflowSummary,
} from '@agentweave/shared';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: {
      ...(init?.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  let json: unknown = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  if (!res.ok) {
    const obj = typeof json === 'object' && json !== null ? (json as Record<string, unknown>) : {};
    throw new ApiError(
      res.status,
      typeof obj.error === 'string' ? obj.error : `请求失败（HTTP ${res.status}）`,
      typeof obj.code === 'string' ? obj.code : undefined,
      obj.details,
    );
  }
  return json as T;
}

export const api = {
  health: () => request<{ ok: boolean; time: string }>('/health'),

  /* 提供方 */
  listProviders: () => request<{ providers: ModelProviderPublic[] }>('/providers').then((r) => r.providers),
  createProvider: (input: ProviderInput) =>
    request<{ provider: ModelProviderPublic }>('/providers', { method: 'POST', body: JSON.stringify(input) }).then((r) => r.provider),
  updateProvider: (id: string, input: ProviderInput) =>
    request<{ provider: ModelProviderPublic }>(`/providers/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(input) }).then((r) => r.provider),
  deleteProvider: (id: string) => request<{ ok: boolean }>(`/providers/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testProvider: (input: ProviderTestInput) =>
    request<{ result: ProviderTestResult }>('/providers/test', { method: 'POST', body: JSON.stringify(input) }).then((r) => r.result),
  fetchProviderModels: (input: ProviderModelsInput) =>
    request<{ result: ProviderModelsResult }>('/providers/models', { method: 'POST', body: JSON.stringify(input) }).then((r) => r.result),
  detectLocalCliAgents: () => request<{ agents: DetectedCliAgent[] }>('/cli-agents/detect').then((r) => r.agents),

  /* Agent 角色库 */
  listAgents: () => request<{ agents: Agent[] }>('/agents').then((r) => r.agents),
  getAgent: (id: string) => request<{ agent: Agent }>(`/agents/${encodeURIComponent(id)}`).then((r) => r.agent),
  createAgent: (input: AgentInput) =>
    request<{ agent: Agent }>('/agents', { method: 'POST', body: JSON.stringify(input) }).then((r) => r.agent),
  updateAgent: (id: string, input: AgentInput) =>
    request<{ agent: Agent }>(`/agents/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(input) }).then((r) => r.agent),
  deleteAgent: (id: string) => request<{ ok: boolean }>(`/agents/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  cloneAgent: (id: string) =>
    request<{ agent: Agent }>(`/agents/${encodeURIComponent(id)}/clone`, { method: 'POST' }).then((r) => r.agent),

  /* 工作流 */
  listWorkflows: () => request<{ workflows: WorkflowSummary[] }>('/workflows').then((r) => r.workflows),
  getWorkflow: (id: string) => request<{ workflow: Workflow }>(`/workflows/${encodeURIComponent(id)}`).then((r) => r.workflow),
  createWorkflow: (input: WorkflowInput) =>
    request<{ workflow: Workflow }>('/workflows', { method: 'POST', body: JSON.stringify(input) }).then((r) => r.workflow),
  updateWorkflow: (id: string, input: WorkflowInput) =>
    request<{ workflow: Workflow }>(`/workflows/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(input) }).then((r) => r.workflow),
  deleteWorkflow: (id: string) => request<{ ok: boolean }>(`/workflows/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  duplicateWorkflow: (id: string) =>
    request<{ workflow: Workflow }>(`/workflows/${encodeURIComponent(id)}/duplicate`, { method: 'POST' }).then((r) => r.workflow),
  validateWorkflow: (graph: WorkflowGraph) =>
    request<GraphValidationResult>('/workflows/validate', { method: 'POST', body: JSON.stringify({ graph }) }),
  exportWorkflow: (id: string) => request<WorkflowExportBundle>(`/workflows/${encodeURIComponent(id)}/export`),
  importWorkflow: (bundle: unknown) =>
    request<WorkflowImportResult>('/workflows/import', { method: 'POST', body: JSON.stringify(bundle) }),
  startRun: (workflowId: string, input: Record<string, string>) =>
    request<{ runId: string }>(`/workflows/${encodeURIComponent(workflowId)}/runs`, { method: 'POST', body: JSON.stringify({ input }) }),
  debugNode: (workflowId: string, nodeId: string, body: DebugNodeInput = {}) =>
    request<{ runId: string; reusedFromRunId: string | null }>(
      `/workflows/${encodeURIComponent(workflowId)}/nodes/${encodeURIComponent(nodeId)}/debug`,
      { method: 'POST', body: JSON.stringify(body) },
    ),

  /* 运行 */
  listRuns: (opts?: { workflowId?: string; limit?: number }) => {
    const params = new URLSearchParams();
    if (opts?.workflowId) params.set('workflowId', opts.workflowId);
    if (opts?.limit) params.set('limit', String(opts.limit));
    const q = params.toString();
    return request<{ runs: WorkflowRun[] }>(`/runs${q ? `?${q}` : ''}`).then((r) => r.runs);
  },
  getRun: (id: string) => request<{ run: RunDetail }>(`/runs/${encodeURIComponent(id)}`).then((r) => r.run),
  cancelRun: (id: string) => request<{ ok: boolean; cancelled: boolean }>(`/runs/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  deleteRun: (id: string) => request<{ ok: boolean }>(`/runs/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  /* 设置与工具 */
  getSettings: () => request<{ settings: AppSettingsPublic }>('/settings').then((r) => r.settings),
  updateSettings: (input: SettingsInput) =>
    request<{ settings: AppSettingsPublic }>('/settings', { method: 'PUT', body: JSON.stringify(input) }).then((r) => r.settings),
  checkWorkspace: (path: string) =>
    request<{ ok: boolean; resolvedPath: string; message: string }>('/settings/check-workspace', { method: 'POST', body: JSON.stringify({ path }) }),
  openWorkspace: () => request<{ ok: boolean; path: string; usingDefault: boolean }>('/settings/open-workspace', { method: 'POST' }),
  listTools: () => request<{ tools: ToolMeta[] }>('/tools').then((r) => r.tools),

  /* 多功能 Agent 对话台 */
  listChatSessions: () => request<{ sessions: ChatSession[] }>('/chat/sessions').then((r) => r.sessions),
  createChatSession: (input: ChatSessionCreateInput) =>
    request<{ session: ChatSession }>('/chat/sessions', { method: 'POST', body: JSON.stringify(input) }).then((r) => r.session),
  getChatSession: (id: string) => request<{ session: ChatSessionDetail }>(`/chat/sessions/${encodeURIComponent(id)}`).then((r) => r.session),
  updateChatSession: (id: string, input: ChatSessionUpdateInput) =>
    request<{ session: ChatSession }>(`/chat/sessions/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }).then(
      (r) => r.session,
    ),
  deleteChatSession: (id: string) => request<{ ok: boolean }>(`/chat/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  sendChatMessage: (sessionId: string, input: ChatSendMessageInput) =>
    request<{ session: ChatSession; userMessage: ChatMessage; assistantMessage: ChatMessage }>(
      `/chat/sessions/${encodeURIComponent(sessionId)}/messages`,
      { method: 'POST', body: JSON.stringify(input) },
    ),
  cancelChatStream: (messageId: string) =>
    request<{ ok: boolean; cancelled: boolean }>(`/chat/streams/${encodeURIComponent(messageId)}/cancel`, { method: 'POST' }),
  uploadChatAttachment: async (file: File): Promise<ChatAttachment> => {
    const form = new FormData();
    form.append('file', file);
    const res = await fetch('/api/chat/attachments', { method: 'POST', body: form });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      json = {};
    }
    if (!res.ok) {
      throw new ApiError(res.status, typeof json.error === 'string' ? json.error : `上传失败（HTTP ${res.status}）`);
    }
    return json.attachment as ChatAttachment;
  },
};
