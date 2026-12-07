import { AlertCircle, ChevronRight, Cpu, FileText, Wrench } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { NodeRunView } from '../../stores/run';
import { NODE_STATUS_META, NodeStatusIcon, formatDuration } from '../StatusBadge';

interface NodeTracePanelProps {
  nodeId: string;
  nodeLabel: string;
  run: NodeRunView | undefined;
}

export function NodeTracePanel({ nodeId, nodeLabel, run }: NodeTracePanelProps) {
  if (!run) {
    return (
      <div className="rounded-lg border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
        当前工作流尚未运行，或节点 <code className="rounded bg-slate-100 px-1">{nodeId}</code> 暂无执行记录。点击顶部「运行」后可在此实时查看流式输出与 Trace。
      </div>
    );
  }

  const meta = NODE_STATUS_META[run.status];

  return (
    <div className="space-y-4">
      {/* 头部状态与指标 */}
      <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-slate-900">{nodeLabel || nodeId}</div>
            <div className="text-[10px] text-slate-400">{nodeId}</div>
          </div>
          <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${meta.badgeClass}`}>
            <NodeStatusIcon status={run.status} className="h-3.5 w-3.5" />
            {meta.label}
          </span>
        </div>

        <div className="mt-2.5 grid grid-cols-3 gap-2 border-t border-slate-200/80 pt-2 text-[11px]">
          <div>
            <div className="text-slate-400">耗时</div>
            <div className="font-mono font-semibold text-slate-800">{formatDuration(run.durationMs)}</div>
          </div>
          <div>
            <div className="text-slate-400">输入 Token</div>
            <div className="font-mono font-semibold text-slate-800">{run.promptTokens}</div>
          </div>
          <div>
            <div className="text-slate-400">输出 Token</div>
            <div className="font-mono font-semibold text-slate-800">{run.completionTokens}</div>
          </div>
        </div>
      </div>

      {/* 错误或跳过说明 */}
      {run.errorMessage && (
        <div
          className={`flex items-start gap-2 rounded-lg border p-2.5 text-xs ${
            run.status === 'skipped'
              ? 'border-amber-200 bg-amber-50 text-amber-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="break-words">{run.errorMessage}</div>
        </div>
      )}

      {/* Agent 运行快照（脱敏不可变） */}
      {run.agentSnapshot && (
        <details className="group rounded-lg border border-slate-200 bg-white">
          <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50">
            <span className="flex items-center gap-1.5">
              <Cpu className="h-3.5 w-3.5 text-indigo-500" />
              运行快照：{run.agentSnapshot.agentName} · {run.agentSnapshot.modelName}
            </span>
            <ChevronRight className="h-3.5 w-3.5 text-slate-400 transition group-open:rotate-90" />
          </summary>
          <div className="space-y-1.5 border-t border-slate-100 px-3 py-2.5 text-[11px] text-slate-600">
            <div>提供方：{run.agentSnapshot.providerName} ({run.agentSnapshot.providerType})</div>
            <div>模型：{run.agentSnapshot.modelName} · 温度：{run.agentSnapshot.temperature} · 输出：{run.agentSnapshot.outputMode}</div>
            {run.agentSnapshot.overriddenFields.length > 0 && (
              <div>局部覆写字段：{run.agentSnapshot.overriddenFields.join(', ')}</div>
            )}
            {run.agentSnapshot.enabledTools.length > 0 && (
              <div>授权工具：{run.agentSnapshot.enabledTools.join(', ')}</div>
            )}
            {run.agentSnapshot.systemPrompt && (
              <div className="mt-1">
                <div className="text-[10px] font-semibold text-slate-500">System Prompt</div>
                <pre className="mt-0.5 max-h-36 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-2 font-mono text-[10px] text-slate-700">
                  {run.agentSnapshot.systemPrompt}
                </pre>
              </div>
            )}
          </div>
        </details>
      )}

      {/* 解析后的完整 Prompt */}
      {run.resolvedPrompt && (
        <details open className="group rounded-lg border border-slate-200 bg-white">
          <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50">
            <span className="flex items-center gap-1.5">
              <FileText className="h-3.5 w-3.5 text-slate-500" />
              解析后的完整 Prompt
            </span>
            <ChevronRight className="h-3.5 w-3.5 text-slate-400 transition group-open:rotate-90" />
          </summary>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap border-t border-slate-100 bg-slate-50/70 p-3 font-mono text-[11px] leading-relaxed text-slate-700">
            {run.resolvedPrompt}
          </pre>
        </details>
      )}

      {/* 工具调用 Trace */}
      {run.toolCalls.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
            <Wrench className="h-3.5 w-3.5 text-teal-600" />
            工具调用记录（{run.toolCalls.length}）
          </div>
          {run.toolCalls.map((tc) => (
            <details key={tc.id} open className="group rounded-lg border border-teal-200 bg-white">
              <summary className="flex cursor-pointer list-none items-center justify-between bg-teal-50/60 px-3 py-2 text-xs font-medium text-teal-900">
                <span>
                  <code>{tc.toolName}</code>
                  {tc.error ? (
                    <span className="ml-2 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] text-rose-700">失败</span>
                  ) : tc.finishedAt ? (
                    <span className="ml-2 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] text-emerald-700">成功</span>
                  ) : (
                    <span className="ml-2 rounded bg-blue-100 px-1.5 py-0.5 text-[10px] text-blue-700">执行中</span>
                  )}
                </span>
                <ChevronRight className="h-3.5 w-3.5 text-teal-600 transition group-open:rotate-90" />
              </summary>
              <div className="space-y-2 border-t border-teal-100 p-2.5 text-[11px]">
                <div>
                  <div className="mb-0.5 text-[10px] font-semibold text-slate-500">入参</div>
                  <pre className="max-h-36 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-2 font-mono text-[10px] text-slate-700">
                    {JSON.stringify(tc.input, null, 2)}
                  </pre>
                </div>
                {tc.output !== undefined && (
                  <div>
                    <div className="mb-0.5 text-[10px] font-semibold text-slate-500">出参</div>
                    <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded bg-slate-900 p-2 font-mono text-[10px] text-slate-100">
                      {JSON.stringify(tc.output, null, 2)}
                    </pre>
                  </div>
                )}
                {tc.error && (
                  <div className="rounded bg-rose-50 p-2 text-rose-700">错误：{tc.error}</div>
                )}
              </div>
            </details>
          ))}
        </div>
      )}

      {/* 结构化 JSON 结果 */}
      {run.outputJson !== null && run.outputJson !== undefined && (
        <div className="space-y-1">
          <div className="text-xs font-semibold text-slate-700">结构化 JSON 结果</div>
          <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-900 p-3 font-mono text-[11px] text-emerald-300">
            {JSON.stringify(run.outputJson, null, 2)}
          </pre>
        </div>
      )}

      {/* 流式输出正文 */}
      <div className="space-y-1">
        <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
          <span>输出内容</span>
          {run.status === 'running' && <span className="text-[10px] font-normal text-blue-600">正在流式生成...</span>}
        </div>
        {run.outputText ? (
          <div className="aw-markdown max-h-96 overflow-y-auto rounded-lg border border-slate-200 bg-white p-3">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{run.outputText}</ReactMarkdown>
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-slate-200 p-4 text-center text-xs text-slate-400">
            {run.status === 'running' ? '等待首字输出...' : '无输出内容'}
          </div>
        )}
      </div>
    </div>
  );
}
