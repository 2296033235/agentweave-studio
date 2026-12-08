import { useEffect, useMemo, useRef, useState } from 'react';
import { Background, BackgroundVariant, Controls, MiniMap, ReactFlow, ReactFlowProvider } from '@xyflow/react';
import type { RunDetail } from '@agentweave/shared';
import { AlertCircle, ArrowLeft, FileOutput, Square } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api';
import { OutputModal } from '../components/OutputModal';
import { ResizeHandle, usePersistedPanelWidth } from '../components/ResizeHandle';
import { RunStatusBadge, formatDuration, formatTime } from '../components/StatusBadge';
import { decorateEdgesWithRun } from '../components/canvas/edgeStyles';
import { CanvasRuntimeContext, FLOW_NODE_TYPES } from '../components/canvas/FlowNodes';
import { NodeTracePanel } from '../components/canvas/NodeTracePanel';
import { useAppDataStore } from '../stores/appData';
import { workflowToFlow } from '../stores/editor';
import { useRunStore, type NodeRunView } from '../stores/run';

function RunDetailInner() {
  const { id } = useParams<{ id: string }>();
  const { agents, providers } = useAppDataStore();
  const runStore = useRunStore();

  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [outputOpen, setOutputOpen] = useState(false);
  const bodyRowRef = useRef<HTMLDivElement>(null);
  const rightPanel = usePersistedPanelWidth('aw_workbench_right_width', 384, 300, 720);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    setError(null);
    let active = true;
    void api
      .getRun(id)
      .then((d) => {
        if (!active) return;
        setDetail(d);
        setLoading(false);
        if (d.status === 'running') {
          runStore.attach(d.id, d.workflowId);
        }
      })
      .catch((e: unknown) => {
        if (!active) return;
        setError(e instanceof Error ? e.message : '加载运行详情失败');
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [id]);

  // 当实时流驱动当前 run 时，合并实时状态
  const isLive = Boolean(detail && runStore.runId === detail.id);
  const liveStatus = isLive && runStore.status ? runStore.status : detail?.status ?? null;
  const finalOutput = isLive && runStore.finalOutput ? runStore.finalOutput : detail?.finalOutput ?? '';
  const durationMs = isLive && runStore.durationMs !== null ? runStore.durationMs : detail?.durationMs ?? null;
  const runError = isLive ? runStore.error : detail?.errorMessage ?? null;

  const nodeRuns = useMemo<Record<string, NodeRunView>>(() => {
    if (isLive && Object.keys(runStore.nodes).length > 0) return runStore.nodes;
    const map: Record<string, NodeRunView> = {};
    for (const n of detail?.nodes ?? []) {
      const matched =
        n.nodeType === 'condition_gate' && typeof n.outputJson === 'object' && n.outputJson !== null && 'matched' in n.outputJson
          ? String((n.outputJson as { matched?: unknown }).matched ?? '')
          : undefined;
      map[n.nodeId] = {
        nodeId: n.nodeId,
        status: n.status,
        resolvedPrompt: n.resolvedPrompt,
        outputText: n.outputText,
        outputJson: n.outputJson,
        toolCalls: n.toolCalls,
        cliSession: n.cliSession ?? null,
        stderrLog: n.stderrLog ?? '',
        agentSnapshot: n.agentSnapshot,
        promptTokens: n.promptTokens,
        completionTokens: n.completionTokens,
        durationMs: n.durationMs,
        errorMessage: n.errorMessage,
        matchedHandle: matched,
      };
    }
    return map;
  }, [isLive, runStore.nodes, detail]);

  const flowData = useMemo(() => {
    if (!detail?.graph) return { nodes: [], edges: [] };
    return workflowToFlow(detail.graph);
  }, [detail?.graph]);

  const decoratedEdges = useMemo(
    () => decorateEdgesWithRun(flowData.edges, flowData.nodes, nodeRuns),
    [flowData.edges, flowData.nodes, nodeRuns],
  );

  const agentsById = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
  const providersById = useMemo(() => new Map(providers.map((p) => [p.id, p])), [providers]);

  const runtimeCtx = useMemo(
    () => ({
      nodeRuns,
      errorNodeIds: new Set<string>(),
      agentsById,
      providersById,
    }),
    [nodeRuns, agentsById, providersById],
  );

  if (loading) {
    return <div className="flex h-full items-center justify-center text-sm text-slate-400">正在加载运行回放...</div>;
  }

  if (error || !detail) {
    return (
      <div className="p-8">
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">{error ?? '运行记录不存在'}</div>
        <Link to="/runs" className="mt-4 inline-flex items-center gap-1 text-xs text-indigo-600 hover:underline">
          <ArrowLeft className="h-3.5 w-3.5" />
          返回运行历史
        </Link>
      </div>
    );
  }

  const selectedNode = flowData.nodes.find((n) => n.id === selectedNodeId);

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <header className="flex h-13 shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4">
        <div className="flex items-center gap-3">
          <Link to="/runs" className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50" title="返回运行历史">
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-bold text-slate-900">{detail.workflowNameSnapshot}</h1>
              {liveStatus && <RunStatusBadge status={liveStatus} />}
            </div>
            <div className="text-[11px] text-slate-400">
              {detail.id} · 开始于 {formatTime(detail.createdAt)} · 耗时 {formatDuration(durationMs)}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {liveStatus === 'running' && (
            <button
              type="button"
              onClick={() => void api.cancelRun(detail.id)}
              className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              中止运行
            </button>
          )}
          {finalOutput && (
            <button
              type="button"
              onClick={() => setOutputOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              <FileOutput className="h-3.5 w-3.5" />
              查看最终产物
            </button>
          )}
        </div>
      </header>

      {runError && (
        <div className="flex items-center gap-2 border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-800">
          <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
          <span>{runError}</span>
        </div>
      )}

      <div ref={bodyRowRef} className="flex flex-1 overflow-hidden">
        <div className="relative min-w-0 flex-1 bg-slate-50">
          {detail.graph ? (
            <CanvasRuntimeContext.Provider value={runtimeCtx}>
              <ReactFlow
                nodes={flowData.nodes}
                edges={decoratedEdges}
                nodeTypes={FLOW_NODE_TYPES}
                nodesDraggable={false}
                nodesConnectable={false}
                elementsSelectable
                onNodeClick={(_e, n) => setSelectedNodeId(n.id)}
                fitView
                fitViewOptions={{ padding: 0.2 }}
              >
                <Background variant={BackgroundVariant.Dots} gap={18} size={1} color="#cbd5e1" />
                <Controls position="top-left" showInteractive={false} />
                <MiniMap position="bottom-right" style={{ width: 150, height: 96 }} pannable zoomable />
              </ReactFlow>
            </CanvasRuntimeContext.Provider>
          ) : (
            <div className="flex h-full items-center justify-center text-xs text-slate-400">该历史记录不包含画布快照</div>
          )}
        </div>

        <ResizeHandle
          side="right"
          width={rightPanel.width}
          min={300}
          max={720}
          getMaxWidth={() => {
            const total = bodyRowRef.current?.clientWidth ?? window.innerWidth;
            return Math.max(300, total - 320);
          }}
          onChange={rightPanel.setWidth}
          onCommit={rightPanel.persist}
          onReset={rightPanel.reset}
          ariaLabel="调整右侧 Trace 回放面板宽度"
        />

        <aside style={{ width: rightPanel.width }} className="flex h-full shrink-0 flex-col bg-white">
          <div className="border-b border-slate-200 px-4 py-3 text-xs font-semibold text-slate-800">节点执行 Trace 回放</div>
          <div className="flex-1 overflow-y-auto p-4">
            {selectedNodeId ? (
              <NodeTracePanel
                nodeId={selectedNodeId}
                nodeLabel={String(selectedNode?.data.label ?? selectedNodeId)}
                run={nodeRuns[selectedNodeId]}
              />
            ) : (
              <div className="space-y-2">
                <p className="mb-3 text-xs text-slate-500">点击左侧画布或下方列表中的节点查看完整 Prompt、工具调用与输出：</p>
                {detail.nodes.map((n) => {
                  const nr = nodeRuns[n.nodeId];
                  return (
                    <button
                      key={n.nodeId}
                      type="button"
                      onClick={() => setSelectedNodeId(n.nodeId)}
                      className="flex w-full items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-left text-xs hover:border-indigo-300 hover:bg-indigo-50/40"
                    >
                      <span className="truncate font-medium text-slate-800">
                        {n.nodeLabel || n.nodeId} <span className="text-slate-400">({n.nodeId})</span>
                      </span>
                      <span className="shrink-0 font-mono text-[11px] text-slate-500">
                        {nr?.status ?? n.status} · {formatDuration(nr?.durationMs ?? n.durationMs)}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </aside>
      </div>

      <OutputModal
        open={outputOpen}
        title={detail.workflowNameSnapshot}
        markdown={finalOutput}
        onClose={() => setOutputOpen(false)}
      />
    </div>
  );
}

export function RunDetailPage() {
  return (
    <ReactFlowProvider>
      <RunDetailInner />
    </ReactFlowProvider>
  );
}
