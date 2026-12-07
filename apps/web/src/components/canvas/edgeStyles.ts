import type { ConditionGateData } from '@agentweave/shared';
import type { FlowEdge, FlowNode } from '../../stores/editor';
import type { NodeRunView } from '../../stores/run';

/** 根据节点运行状态计算画布连线的动态样式（流动 / 橙色虚线跳过 / 绿完成） */
export function decorateEdgesWithRun(
  edges: FlowEdge[],
  nodes: FlowNode[],
  nodeRuns: Record<string, NodeRunView>,
): FlowEdge[] {
  const nodesById = new Map(nodes.map((n) => [n.id, n]));
  const hasRun = Object.keys(nodeRuns).length > 0;

  return edges.map((e) => {
    const srcNode = nodesById.get(e.source);
    let label = e.label;
    if (!label && srcNode?.type === 'condition_gate' && e.sourceHandle) {
      const data = srcNode.data as unknown as ConditionGateData;
      if (e.sourceHandle === 'default') {
        label = data.defaultLabel || '默认';
      } else {
        const rule = (data.rules ?? []).find((r) => r.id === e.sourceHandle);
        if (rule) label = rule.label || rule.id;
      }
    }

    if (!hasRun) {
      return {
        ...e,
        label,
        animated: false,
        className: undefined,
        style: { stroke: '#94a3b8', strokeWidth: 1.8 },
      };
    }

    const srcRun = nodeRuns[e.source];
    const tgtRun = nodeRuns[e.target];
    const gateMissed =
      srcNode?.type === 'condition_gate' &&
      Boolean(srcRun?.matchedHandle) &&
      Boolean(e.sourceHandle) &&
      e.sourceHandle !== srcRun?.matchedHandle;

    if (srcRun?.status === 'skipped' || gateMissed) {
      return {
        ...e,
        label,
        animated: false,
        className: 'aw-edge-skipped',
        style: { stroke: '#f59e0b', strokeWidth: 2, strokeDasharray: '5 5' },
      };
    }

    if (tgtRun?.status === 'running') {
      return {
        ...e,
        label,
        animated: true,
        className: 'aw-edge-running',
        style: { stroke: '#3b82f6', strokeWidth: 2.5 },
      };
    }

    if (srcRun?.status === 'completed' && tgtRun?.status === 'completed') {
      return {
        ...e,
        label,
        animated: false,
        className: 'aw-edge-completed',
        style: { stroke: '#10b981', strokeWidth: 2.2 },
      };
    }

    return {
      ...e,
      label,
      animated: false,
      className: undefined,
      style: { stroke: '#94a3b8', strokeWidth: 1.8 },
    };
  });
}
