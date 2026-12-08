import { buildAdjacency, topologicalSort } from './dag';
import type { WorkflowEdge, WorkflowNode } from './schemas';

export interface AutoLayoutOptions {
  xGap?: number;
  yGap?: number;
  originX?: number;
  originY?: number;
}

/**
 * 基于拓扑最长路径分层的 DAG 自动排版（纯函数，无三方依赖）：
 * - 按上游最长依赖深度确定列（layer），start 置第 0 列，end 推至最末列；
 * - 同列节点按上游前驱的平均 y 坐标（重心启发式）排序，减少边交叉；
 * - 各列垂直居中对齐，输出清爽、均匀的画布坐标。
 */
export function autoLayoutGraph(
  nodes: Pick<WorkflowNode, 'id' | 'type' | 'position'>[],
  edges: WorkflowEdge[],
  opts: AutoLayoutOptions = {},
): Map<string, { x: number; y: number }> {
  const xGap = opts.xGap ?? 330;
  const yGap = opts.yGap ?? 195;
  const originX = opts.originX ?? 40;
  const originY = opts.originY ?? 180;

  const result = new Map<string, { x: number; y: number }>();
  if (nodes.length === 0) return result;

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const adj = buildAdjacency(nodes, edges);
  const { order } = topologicalSort(
    nodes.map((n) => n.id),
    edges,
  );
  // 若存在环导致部分节点不在拓扑序中，也一并追加保证全部节点都能排版
  const orderedIds = [...order];
  const inOrder = new Set(orderedIds);
  for (const n of nodes) {
    if (!inOrder.has(n.id)) orderedIds.push(n.id);
  }

  const layerOf = new Map<string, number>();
  for (const id of orderedIds) {
    const node = nodeMap.get(id);
    if (node?.type === 'start') {
      layerOf.set(id, 0);
      continue;
    }
    const preds = (adj.incoming.get(id) ?? []).map((e) => e.source).filter((s) => layerOf.has(s));
    if (preds.length === 0) {
      layerOf.set(id, 0);
    } else {
      let maxPred = 0;
      for (const p of preds) maxPred = Math.max(maxPred, layerOf.get(p) ?? 0);
      layerOf.set(id, maxPred + 1);
    }
  }

  // 把无出边的 end 节点推到最右侧列，视觉终点对齐
  let maxLayer = 0;
  for (const l of layerOf.values()) maxLayer = Math.max(maxLayer, l);
  if (maxLayer > 0) {
    for (const n of nodes) {
      if (n.type === 'end' && (adj.outgoing.get(n.id)?.length ?? 0) === 0) {
        layerOf.set(n.id, maxLayer);
      }
    }
  }

  // 按列分组
  const columns = new Map<number, string[]>();
  for (const id of orderedIds) {
    const l = layerOf.get(id) ?? 0;
    const arr = columns.get(l) ?? [];
    arr.push(id);
    columns.set(l, arr);
  }

  const sortedLayers = [...columns.keys()].sort((a, b) => a - b);
  const yAssigned = new Map<string, number>();

  for (const layer of sortedLayers) {
    const col = columns.get(layer) ?? [];
    // 按前驱已分配 y 的平均值排序（保留原 y 作为同重心稳定兜底）
    col.sort((a, b) => {
      const avgY = (id: string) => {
        const preds = (adj.incoming.get(id) ?? [])
          .map((e) => yAssigned.get(e.source))
          .filter((v): v is number => v !== undefined);
        if (preds.length > 0) return preds.reduce((acc, v) => acc + v, 0) / preds.length;
        return nodeMap.get(id)?.position.y ?? 0;
      };
      return avgY(a) - avgY(b);
    });

    const totalHeight = (col.length - 1) * yGap;
    const startY = originY - totalHeight / 2;
    col.forEach((id, idx) => {
      const y = Math.round(startY + idx * yGap);
      const x = Math.round(originX + layer * xGap);
      yAssigned.set(id, y);
      result.set(id, { x, y });
    });
  }

  // 平移保证最小 y >= 40
  let minY = Infinity;
  for (const pos of result.values()) minY = Math.min(minY, pos.y);
  if (minY < 40) {
    const shift = Math.round(40 - minY);
    for (const [id, pos] of result) {
      result.set(id, { x: pos.x, y: pos.y + shift });
    }
  }

  return result;
}
