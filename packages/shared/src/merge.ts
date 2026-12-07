import type { Agent, AgentNodeData, AgentRoleType, OutputMode, OverridableField, ToolName } from './schemas';
import { OVERRIDABLE_FIELDS } from './schemas';

export interface EffectiveAgentConfig {
  agentId: string | null;
  agentName: string;
  roleType: AgentRoleType;
  avatarColor: string;
  providerId: string;
  modelName: string;
  temperature: number;
  systemPrompt: string;
  outputMode: OutputMode;
  outputSchemaJson: string;
  enabledTools: ToolName[];
  overriddenFields: OverridableField[];
}

export type MergeResult = { ok: true; config: EffectiveAgentConfig } | { ok: false; error: string };

/** 节点是否处于局部覆写状态（逐字段） */
export function getOverriddenFields(data: AgentNodeData): OverridableField[] {
  return OVERRIDABLE_FIELDS.filter((f) => data.overrides[f] !== undefined);
}

/**
 * effectiveConfig = merge(agentFromDb, node.overrides)
 * - 联动模式（agentId 非空）：以角色库 Agent 为基础，覆写字段优先
 * - 解除联动（agentId 为 null）：overrides 必须包含完整配置
 */
export function mergeAgentConfig(agent: Agent | null | undefined, data: AgentNodeData, nodeRole: AgentRoleType): MergeResult {
  const o = data.overrides;
  if (data.agentId) {
    if (!agent) return { ok: false, error: `引用的 Agent（${data.agentId}）不存在` };
    return {
      ok: true,
      config: {
        agentId: agent.id,
        agentName: agent.name,
        roleType: agent.roleType,
        avatarColor: agent.avatarColor,
        providerId: o.providerId ?? agent.providerId,
        modelName: o.modelName ?? agent.modelName,
        temperature: o.temperature ?? agent.temperature,
        systemPrompt: o.systemPrompt ?? agent.systemPrompt,
        outputMode: o.outputMode ?? agent.outputMode,
        outputSchemaJson: o.outputSchemaJson ?? agent.outputSchemaJson,
        enabledTools: o.enabledTools ?? agent.enabledTools,
        overriddenFields: getOverriddenFields(data),
      },
    };
  }
  if (!o.providerId) return { ok: false, error: '节点已解除联动，但未配置模型提供方' };
  return {
    ok: true,
    config: {
      agentId: null,
      agentName: data.detachedName || data.label || '独立 Agent',
      roleType: nodeRole,
      avatarColor: data.detachedColor || '#64748b',
      providerId: o.providerId,
      modelName: o.modelName ?? '',
      temperature: o.temperature ?? 0.7,
      systemPrompt: o.systemPrompt ?? '',
      outputMode: o.outputMode ?? 'text',
      outputSchemaJson: o.outputSchemaJson ?? '',
      enabledTools: o.enabledTools ?? [],
      overriddenFields: [...OVERRIDABLE_FIELDS],
    },
  };
}

/** 解除联动：把当前合并后的生效配置固化为节点独立配置 */
export function detachAgentNode(agent: Agent, data: AgentNodeData): AgentNodeData {
  const merged = mergeAgentConfig(agent, data, agent.roleType);
  if (!merged.ok) return data;
  const c = merged.config;
  return {
    ...data,
    agentId: null,
    detachedName: c.agentName,
    detachedColor: c.avatarColor,
    overrides: {
      providerId: c.providerId,
      modelName: c.modelName,
      temperature: c.temperature,
      systemPrompt: c.systemPrompt,
      outputMode: c.outputMode,
      outputSchemaJson: c.outputSchemaJson,
      enabledTools: [...c.enabledTools],
    },
  };
}
