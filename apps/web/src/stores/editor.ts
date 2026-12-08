import {
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  type Connection,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
  type Viewport,
} from '@xyflow/react';
import {
  autoLayoutGraph,
  detachAgentNode,
  validateWorkflowGraph,
  type Agent,
  type AgentNodeData,
  type GraphValidationResult,
  type NodeType,
  type Workflow,
  type WorkflowEdge,
  type WorkflowGraph,
  type WorkflowNode,
} from '@agentweave/shared';
import { create } from 'zustand';
import { api } from '../api';
import { useAppDataStore } from './appData';

export type FlowNode = Node<Record<string, unknown>, NodeType>;
export type FlowEdge = Edge;

export function workflowToFlow(graph: WorkflowGraph): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const nodes: FlowNode[] = graph.nodes.map((n) => ({
    id: n.id,
    type: n.type,
    position: { x: n.position.x, y: n.position.y },
    data: { ...(n.data as Record<string, unknown>) },
  }));
  const edges: FlowEdge[] = graph.edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    sourceHandle: e.sourceHandle ?? undefined,
    targetHandle: e.targetHandle ?? undefined,
    type: 'smoothstep',
  }));
  return { nodes, edges };
}

export function flowToWorkflowGraph(nodes: FlowNode[], edges: FlowEdge[], viewport: Viewport): WorkflowGraph {
  const wfNodes = nodes.map((n) => ({
    id: n.id,
    type: (n.type ?? 'worker_agent') as NodeType,
    position: { x: Math.round(n.position.x), y: Math.round(n.position.y) },
    data: n.data,
  })) as unknown as WorkflowNode[];

  const wfEdges: WorkflowEdge[] = edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    ...(e.sourceHandle ? { sourceHandle: e.sourceHandle } : {}),
    ...(e.targetHandle ? { targetHandle: e.targetHandle } : {}),
  }));

  return {
    nodes: wfNodes,
    edges: wfEdges,
    viewport: { x: viewport.x, y: viewport.y, zoom: viewport.zoom > 0 ? viewport.zoom : 1 },
  };
}

function runValidation(nodes: FlowNode[], edges: FlowEdge[], viewport: Viewport): GraphValidationResult {
  const { agents, providers } = useAppDataStore.getState();
  const agentMap = new Map(agents.map((a) => [a.id, a]));
  const providerIds = new Set(providers.map((p) => p.id));
  const graph = flowToWorkflowGraph(nodes, edges, viewport);
  return validateWorkflowGraph(graph, { agents: agentMap, providerIds });
}

function nextNodeId(nodes: FlowNode[], prefix: string): string {
  const existing = new Set(nodes.map((n) => n.id));
  if (prefix === 'start' && !existing.has('start')) return 'start';
  let idx = 1;
  while (existing.has(`${prefix}_${idx}`)) idx++;
  return `${prefix}_${idx}`;
}

export function makeEmptyGraph(): WorkflowGraph {
  return {
    viewport: { x: 80, y: 120, zoom: 0.9 },
    nodes: [
      {
        id: 'start',
        type: 'start',
        position: { x: 40, y: 160 },
        data: {
          label: '开始',
          fields: [{ name: 'input', label: '任务输入', required: true, defaultValue: '', multiline: true }],
        },
      },
      {
        id: 'end_1',
        type: 'end',
        position: { x: 640, y: 160 },
        data: { label: '最终输出', outputTemplate: '{{start.input}}' },
      },
    ],
    edges: [],
  };
}

const MAX_HISTORY = 50;

interface HistorySnapshot {
  nodes: FlowNode[];
  edges: FlowEdge[];
}

function cloneSnapshot(nodes: FlowNode[], edges: FlowEdge[]): HistorySnapshot {
  return {
    nodes: nodes.map((n) => ({
      id: n.id,
      type: n.type,
      position: { x: n.position.x, y: n.position.y },
      data: structuredClone(n.data),
    })),
    edges: edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      ...(e.sourceHandle ? { sourceHandle: e.sourceHandle } : {}),
      ...(e.targetHandle ? { targetHandle: e.targetHandle } : {}),
      type: e.type ?? 'smoothstep',
    })),
  };
}

let lastDataEditPushTs = 0;
let lastDataEditNodeId: string | null = null;

interface EditorState {
  workflowId: string | null;
  name: string;
  description: string;
  isPreset: boolean;
  nodes: FlowNode[];
  edges: FlowEdge[];
  viewport: Viewport;
  dirty: boolean;
  saving: boolean;
  loading: boolean;
  selectedNodeId: string | null;
  validation: GraphValidationResult;
  past: HistorySnapshot[];
  future: HistorySnapshot[];

  loadWorkflow: (id: string) => Promise<Workflow>;
  createNewWorkflow: (name?: string) => Promise<Workflow>;
  setName: (name: string) => void;
  setDescription: (desc: string) => void;
  setViewport: (vp: Viewport) => void;
  setSelectedNodeId: (id: string | null) => void;

  pushHistory: () => void;
  undo: () => boolean;
  redo: () => boolean;
  autoLayout: () => void;

  onNodesChange: (changes: NodeChange<FlowNode>[]) => void;
  onEdgesChange: (changes: EdgeChange<FlowEdge>[]) => void;
  onConnect: (connection: Connection) => void;

  addPrimitiveNode: (type: 'start' | 'condition_gate' | 'end', position: { x: number; y: number }) => string | null;
  addAgentNode: (agent: Agent, position: { x: number; y: number }) => string;
  updateNodeData: (nodeId: string, updater: (prev: Record<string, unknown>) => Record<string, unknown>) => void;
  duplicateNode: (nodeId: string) => string | null;
  disconnectNodeEdges: (nodeId: string) => number;
  resetNodeOverrides: (nodeId: string) => void;
  detachNode: (nodeId: string, agent: Agent) => void;
  deleteNode: (nodeId: string) => void;
  deleteEdge: (edgeId: string) => void;
  revalidate: () => void;
  save: () => Promise<Workflow>;
  getCurrentGraph: () => WorkflowGraph;
}

const EMPTY_VALIDATION: GraphValidationResult = { valid: true, issues: [], order: [], cycleNodeIds: [] };

export const useEditorStore = create<EditorState>((set, get) => ({
  workflowId: null,
  name: '',
  description: '',
  isPreset: false,
  nodes: [],
  edges: [],
  viewport: { x: 0, y: 0, zoom: 1 },
  dirty: false,
  saving: false,
  loading: false,
  selectedNodeId: null,
  validation: EMPTY_VALIDATION,
  past: [],
  future: [],

  async loadWorkflow(id: string) {
    set({ loading: true });
    try {
      const wf = await api.getWorkflow(id);
      const { nodes, edges } = workflowToFlow(wf.graph);
      const viewport = wf.graph.viewport ?? { x: 0, y: 0, zoom: 1 };
      const validation = runValidation(nodes, edges, viewport);
      set({
        workflowId: wf.id,
        name: wf.name,
        description: wf.description,
        isPreset: wf.isPreset,
        nodes,
        edges,
        viewport,
        dirty: false,
        loading: false,
        selectedNodeId: null,
        validation,
        past: [],
        future: [],
      });
      lastDataEditNodeId = null;
      return wf;
    } catch (e) {
      set({ loading: false });
      throw e;
    }
  },

  async createNewWorkflow(name = '未命名工作流') {
    const wf = await api.createWorkflow({ name, description: '', graph: makeEmptyGraph() });
    await useAppDataStore.getState().reloadWorkflows();
    const { nodes, edges } = workflowToFlow(wf.graph);
    const viewport = wf.graph.viewport;
    set({
      workflowId: wf.id,
      name: wf.name,
      description: wf.description,
      isPreset: wf.isPreset,
      nodes,
      edges,
      viewport,
      dirty: false,
      selectedNodeId: null,
      validation: runValidation(nodes, edges, viewport),
      past: [],
      future: [],
    });
    lastDataEditNodeId = null;
    return wf;
  },

  setName(name) {
    set({ name, dirty: true });
  },

  setDescription(description) {
    set({ description, dirty: true });
  },

  setViewport(viewport) {
    set({ viewport });
  },

  setSelectedNodeId(selectedNodeId) {
    set({ selectedNodeId });
  },

  pushHistory() {
    const s = get();
    const snap = cloneSnapshot(s.nodes, s.edges);
    const nextPast = s.past.length >= MAX_HISTORY ? [...s.past.slice(s.past.length - MAX_HISTORY + 1), snap] : [...s.past, snap];
    set({ past: nextPast, future: [] });
  },

  undo() {
    const s = get();
    if (s.past.length === 0) return false;
    const prev = s.past[s.past.length - 1]!;
    const current = cloneSnapshot(s.nodes, s.edges);
    const nextPast = s.past.slice(0, -1);
    const nextFuture = [current, ...s.future].slice(0, MAX_HISTORY);
    const selectedStillExists = s.selectedNodeId ? prev.nodes.some((n) => n.id === s.selectedNodeId) : false;
    lastDataEditNodeId = null;
    set({
      nodes: prev.nodes,
      edges: prev.edges,
      past: nextPast,
      future: nextFuture,
      selectedNodeId: selectedStillExists ? s.selectedNodeId : null,
      dirty: true,
      validation: runValidation(prev.nodes, prev.edges, s.viewport),
    });
    return true;
  },

  redo() {
    const s = get();
    if (s.future.length === 0) return false;
    const next = s.future[0]!;
    const current = cloneSnapshot(s.nodes, s.edges);
    const nextPast = [...s.past, current].slice(-MAX_HISTORY);
    const nextFuture = s.future.slice(1);
    const selectedStillExists = s.selectedNodeId ? next.nodes.some((n) => n.id === s.selectedNodeId) : false;
    lastDataEditNodeId = null;
    set({
      nodes: next.nodes,
      edges: next.edges,
      past: nextPast,
      future: nextFuture,
      selectedNodeId: selectedStillExists ? s.selectedNodeId : null,
      dirty: true,
      validation: runValidation(next.nodes, next.edges, s.viewport),
    });
    return true;
  },

  autoLayout() {
    const s = get();
    if (s.nodes.length === 0) return;
    get().pushHistory();
    const graph = flowToWorkflowGraph(s.nodes, s.edges, s.viewport);
    const positions = autoLayoutGraph(graph.nodes, graph.edges);
    const nextNodes = s.nodes.map((n) => {
      const pos = positions.get(n.id);
      return pos ? { ...n, position: { x: pos.x, y: pos.y } } : n;
    });
    set({
      nodes: nextNodes,
      dirty: true,
      validation: runValidation(nextNodes, s.edges, s.viewport),
    });
  },

  onNodesChange(changes) {
    const hasRemove = changes.some((c) => c.type === 'remove');
    if (hasRemove) get().pushHistory();
    const nextNodes = applyNodeChanges(changes, get().nodes);
    const meaningful = changes.some((c) => c.type !== 'select' && c.type !== 'dimensions');
    const selected = changes.find((c) => c.type === 'select' && c.selected);
    const removedSelected = changes.some((c) => c.type === 'remove' && c.id === get().selectedNodeId);
    const nextEdges = hasRemove
      ? get().edges.filter((e) => nextNodes.some((n) => n.id === e.source) && nextNodes.some((n) => n.id === e.target))
      : get().edges;

    set({
      nodes: nextNodes,
      edges: nextEdges,
      ...(meaningful ? { dirty: true, validation: runValidation(nextNodes, nextEdges, get().viewport) } : {}),
      ...(selected && 'id' in selected ? { selectedNodeId: selected.id } : {}),
      ...(removedSelected ? { selectedNodeId: null } : {}),
    });
  },

  onEdgesChange(changes) {
    if (changes.some((c) => c.type === 'remove')) get().pushHistory();
    const nextEdges = applyEdgeChanges(changes, get().edges);
    const meaningful = changes.some((c) => c.type !== 'select');
    set({
      edges: nextEdges,
      ...(meaningful ? { dirty: true, validation: runValidation(get().nodes, nextEdges, get().viewport) } : {}),
    });
  },

  onConnect(connection) {
    if (!connection.source || !connection.target || connection.source === connection.target) return;
    get().pushHistory();
    const id = `e_${connection.source}_${connection.sourceHandle ?? 'out'}_${connection.target}_${Date.now().toString(36).slice(-4)}`;
    const nextEdges = addEdge({ ...connection, id, type: 'smoothstep' }, get().edges);
    set({
      edges: nextEdges,
      dirty: true,
      validation: runValidation(get().nodes, nextEdges, get().viewport),
    });
  },

  addPrimitiveNode(type, position) {
    const nodes = get().nodes;
    if (type === 'start' && nodes.some((n) => n.type === 'start')) {
      return null;
    }
    get().pushHistory();
    const id = type === 'start' ? 'start' : type === 'condition_gate' ? nextNodeId(nodes, 'gate') : nextNodeId(nodes, 'end');
    let data: Record<string, unknown>;
    if (type === 'start') {
      data = { label: '开始', fields: [{ name: 'input', label: '任务输入', required: true, defaultValue: '', multiline: false }] };
    } else if (type === 'condition_gate') {
      data = {
        label: '条件门控',
        rules: [{ id: 'branch_1', label: '分支 1', expression: '', operator: 'equals', value: '' }],
        defaultLabel: '默认',
      };
    } else {
      data = { label: '结束', outputTemplate: '' };
    }
    const node: FlowNode = { id, type, position, data };
    const nextNodes = [...nodes, node];
    set({
      nodes: nextNodes,
      selectedNodeId: id,
      dirty: true,
      validation: runValidation(nextNodes, get().edges, get().viewport),
    });
    return id;
  },

  addAgentNode(agent, position) {
    get().pushHistory();
    const nodes = get().nodes;
    const type: NodeType = agent.roleType === 'master' ? 'master_agent' : 'worker_agent';
    const prefix = agent.roleType === 'master' ? 'master' : 'worker';
    const id = nextNodeId(nodes, prefix);
    const node: FlowNode = {
      id,
      type,
      position,
      data: {
        label: agent.name,
        agentId: agent.id,
        overrides: {},
        promptTemplate: '',
      },
    };
    const nextNodes = [...nodes, node];
    set({
      nodes: nextNodes,
      selectedNodeId: id,
      dirty: true,
      validation: runValidation(nextNodes, get().edges, get().viewport),
    });
    return id;
  },

  updateNodeData(nodeId, updater) {
    const now = Date.now();
    if (lastDataEditNodeId !== nodeId || now - lastDataEditPushTs > 800) {
      get().pushHistory();
      lastDataEditNodeId = nodeId;
      lastDataEditPushTs = now;
    }
    const nextNodes = get().nodes.map((n) => (n.id === nodeId ? { ...n, data: updater(n.data) } : n));
    // 若修改了条件门控的规则，同步移除指向已删除 handle 的边
    const targetNode = nextNodes.find((n) => n.id === nodeId);
    let nextEdges = get().edges;
    if (targetNode?.type === 'condition_gate') {
      const rules = Array.isArray(targetNode.data.rules) ? (targetNode.data.rules as { id: string }[]) : [];
      const validHandles = new Set([...rules.map((r) => r.id), 'default']);
      nextEdges = nextEdges.filter((e) => e.source !== nodeId || !e.sourceHandle || validHandles.has(e.sourceHandle));
    }
    set({
      nodes: nextNodes,
      edges: nextEdges,
      dirty: true,
      validation: runValidation(nextNodes, nextEdges, get().viewport),
    });
  },

  duplicateNode(nodeId) {
    const nodes = get().nodes;
    const target = nodes.find((n) => n.id === nodeId);
    if (!target || target.type === 'start') return null;
    get().pushHistory();
    const prefix =
      target.type === 'master_agent'
        ? 'master'
        : target.type === 'worker_agent'
          ? 'worker'
          : target.type === 'condition_gate'
            ? 'gate'
            : 'end';
    const newId = nextNodeId(nodes, prefix);
    const clonedData = structuredClone(target.data);
    const oldLabel = typeof clonedData.label === 'string' && clonedData.label.trim() ? clonedData.label.trim() : target.id;
    clonedData.label = `${oldLabel} 副本`.slice(0, 120);
    const copy: FlowNode = {
      id: newId,
      type: target.type,
      position: { x: Math.round(target.position.x + 44), y: Math.round(target.position.y + 44) },
      data: clonedData,
    };
    const nextNodes = [...nodes, copy];
    set({
      nodes: nextNodes,
      selectedNodeId: newId,
      dirty: true,
      validation: runValidation(nextNodes, get().edges, get().viewport),
    });
    return newId;
  },

  disconnectNodeEdges(nodeId) {
    const edges = get().edges;
    const nextEdges = edges.filter((e) => e.source !== nodeId && e.target !== nodeId);
    const removed = edges.length - nextEdges.length;
    if (removed === 0) return 0;
    get().pushHistory();
    set({
      edges: nextEdges,
      dirty: true,
      validation: runValidation(get().nodes, nextEdges, get().viewport),
    });
    return removed;
  },

  resetNodeOverrides(nodeId) {
    const target = get().nodes.find((n) => n.id === nodeId);
    if (!target || (target.type !== 'master_agent' && target.type !== 'worker_agent')) return;
    get().pushHistory();
    const nextNodes = get().nodes.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, overrides: {} } } : n));
    set({
      nodes: nextNodes,
      dirty: true,
      validation: runValidation(nextNodes, get().edges, get().viewport),
    });
  },

  detachNode(nodeId, agent) {
    const target = get().nodes.find((n) => n.id === nodeId);
    if (!target || (target.type !== 'master_agent' && target.type !== 'worker_agent')) return;
    get().pushHistory();
    const detached = detachAgentNode(agent, target.data as unknown as AgentNodeData);
    const nextNodes = get().nodes.map((n) =>
      n.id === nodeId ? { ...n, data: detached as unknown as Record<string, unknown> } : n,
    );
    set({
      nodes: nextNodes,
      dirty: true,
      validation: runValidation(nextNodes, get().edges, get().viewport),
    });
  },

  deleteNode(nodeId) {
    get().pushHistory();
    const nextNodes = get().nodes.filter((n) => n.id !== nodeId);
    const nextEdges = get().edges.filter((e) => e.source !== nodeId && e.target !== nodeId);
    set({
      nodes: nextNodes,
      edges: nextEdges,
      selectedNodeId: get().selectedNodeId === nodeId ? null : get().selectedNodeId,
      dirty: true,
      validation: runValidation(nextNodes, nextEdges, get().viewport),
    });
  },

  deleteEdge(edgeId) {
    get().pushHistory();
    const nextEdges = get().edges.filter((e) => e.id !== edgeId);
    set({
      edges: nextEdges,
      dirty: true,
      validation: runValidation(get().nodes, nextEdges, get().viewport),
    });
  },

  revalidate() {
    set({ validation: runValidation(get().nodes, get().edges, get().viewport) });
  },

  getCurrentGraph() {
    return flowToWorkflowGraph(get().nodes, get().edges, get().viewport);
  },

  async save() {
    const s = get();
    const graph = flowToWorkflowGraph(s.nodes, s.edges, s.viewport);
    const name = s.name.trim() || '未命名工作流';
    set({ saving: true });
    try {
      const wf = s.workflowId
        ? await api.updateWorkflow(s.workflowId, { name, description: s.description, graph })
        : await api.createWorkflow({ name, description: s.description, graph });
      set({
        workflowId: wf.id,
        name: wf.name,
        description: wf.description,
        isPreset: wf.isPreset,
        dirty: false,
        saving: false,
        validation: runValidation(s.nodes, s.edges, s.viewport),
      });
      await Promise.all([useAppDataStore.getState().reloadWorkflows(), useAppDataStore.getState().reloadAgents()]);
      return wf;
    } catch (e) {
      set({ saving: false });
      throw e;
    }
  },
}));
