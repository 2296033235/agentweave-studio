import { useState } from 'react';
import type { ChatAttachment, ChatMessage, ChatMode } from '@agentweave/shared';
import {
  AlertCircle,
  Bot,
  Check,
  CheckCircle2,
  ChevronRight,
  Compass,
  Copy,
  ExternalLink,
  FileCode2,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  Play,
  Target,
  Terminal,
  User,
  Workflow,
  Wrench,
} from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Link } from 'react-router-dom';
import { api } from '../../api';
import { NODE_STATUS_META, NodeStatusIcon, formatDuration } from '../StatusBadge';

export const CHAT_MODE_META: Record<
  ChatMode,
  { label: string; shortLabel: string; badgeClass: string; desc: string; icon: typeof MessageSquare }
> = {
  chat: {
    label: '对话模式',
    shortLabel: '对话',
    badgeClass: 'border-slate-200 bg-slate-100 text-slate-700',
    desc: '多轮直接对话，支持流式输出与工具调用',
    icon: MessageSquare,
  },
  plan: {
    label: 'Plan 规划模式',
    shortLabel: 'Plan',
    badgeClass: 'border-amber-200 bg-amber-50 text-amber-800',
    desc: '先分析拆解方案（只读屏蔽写入），确认后一键执行',
    icon: Compass,
  },
  goal: {
    label: 'Goal 目标模式',
    shortLabel: 'Goal',
    badgeClass: 'border-violet-200 bg-violet-50 text-violet-800',
    desc: '自主多轮拆解、执行、自检直至达成目标（最多 5 轮）',
    icon: Target,
  },
};

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function AttachmentChip({ att, inverted = false }: { att: ChatAttachment; inverted?: boolean }) {
  return (
    <a
      href={att.url}
      target="_blank"
      rel="noreferrer"
      title={`点击打开 ${att.name}`}
      className={`group inline-flex max-w-full items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition ${
        inverted
          ? 'border-white/25 bg-white/15 text-white hover:bg-white/25'
          : 'border-slate-200 bg-white text-slate-700 hover:border-indigo-300'
      }`}
    >
      {att.isImage ? (
        <img src={att.url} alt={att.name} className="h-7 w-7 shrink-0 rounded object-cover" />
      ) : att.textContent ? (
        <FileCode2 className={`h-4 w-4 shrink-0 ${inverted ? 'text-indigo-100' : 'text-indigo-500'}`} />
      ) : (
        <FileText className={`h-4 w-4 shrink-0 ${inverted ? 'text-indigo-100' : 'text-slate-400'}`} />
      )}
      <span className="min-w-0">
        <span className="block max-w-[200px] truncate font-medium">{att.name}</span>
        <span className={`block text-[10px] ${inverted ? 'text-indigo-100/80' : 'text-slate-400'}`}>
          {formatFileSize(att.size)}
          {att.isImage ? ' · 图片' : att.textContent ? (att.truncated ? ' · 文本(已截断)' : ' · 已解析文本') : ''}
        </span>
      </span>
      {att.isImage && <ImageIcon className="h-3 w-3 shrink-0 opacity-60" />}
    </a>
  );
}

interface ChatMessageCardProps {
  message: ChatMessage;
  targetType: 'agent' | 'workflow';
  disabledActions: boolean;
  onExecutePlan: (planMessage: ChatMessage, nextMode: 'goal' | 'chat') => void;
}

export function ChatMessageCard({ message, targetType, disabledActions, onExecutePlan }: ChatMessageCardProps) {
  const [copiedKey, setCopiedKey] = useState<'content' | 'cwd' | 'resume' | 'stderr' | null>(null);

  const copyText = async (key: 'content' | 'cwd' | 'resume' | 'stderr', text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1800);
    } catch {
      /* ignore */
    }
  };

  const openDir = async (cwd: string) => {
    try {
      if (window.agentweaveDesktop?.openPath) {
        await window.agentweaveDesktop.openPath(cwd);
        return;
      }
      await api.openWorkspace();
    } catch {
      /* ignore */
    }
  };

  const modeMeta = CHAT_MODE_META[message.mode];
  const ModeIcon = modeMeta.icon;

  /* ---------- 用户消息 ---------- */
  if (message.role === 'user') {
    return (
      <div className="flex justify-end gap-3">
        <div className="max-w-[82%] space-y-2 rounded-2xl rounded-tr-sm bg-indigo-600 px-4 py-3 text-sm text-white shadow-xs">
          {message.mode !== 'chat' && (
            <div className="inline-flex items-center gap-1 rounded-full bg-white/15 px-2 py-0.5 text-[10px] font-semibold text-indigo-50">
              <ModeIcon className="h-3 w-3" />
              {modeMeta.label}
            </div>
          )}
          {message.attachments.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {message.attachments.map((att) => (
                <AttachmentChip key={att.id} att={att} inverted />
              ))}
            </div>
          )}
          {message.content && <div className="whitespace-pre-wrap break-words leading-relaxed">{message.content}</div>}
        </div>
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-indigo-100 text-indigo-700">
          <User className="h-4 w-4" />
        </div>
      </div>
    );
  }

  /* ---------- 助手消息 ---------- */
  const goalSteps = message.meta.goalSteps ?? [];
  const workflowNodes = message.meta.workflowNodes ?? [];
  const isStreaming = message.status === 'streaming';

  return (
    <div className="flex items-start gap-3">
      <div
        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${
          targetType === 'workflow' ? 'bg-teal-100 text-teal-700' : 'bg-violet-100 text-violet-700'
        }`}
      >
        {targetType === 'workflow' ? <Workflow className="h-4 w-4" /> : <Bot className="h-4 w-4" />}
      </div>

      <div className="min-w-0 flex-1 space-y-3 rounded-2xl rounded-tl-sm border border-slate-200 bg-white p-4 shadow-2xs">
        {/* 头部元信息 */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="font-semibold text-slate-900">{message.meta.targetName || 'AgentWeave 助手'}</span>
            {message.meta.modelName && (
              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">{message.meta.modelName}</span>
            )}
            <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${modeMeta.badgeClass}`}>
              <ModeIcon className="h-3 w-3" />
              {modeMeta.shortLabel}
            </span>
            {isStreaming && (
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600">
                <Loader2 className="h-3 w-3 animate-spin" />
                {message.mode === 'goal' ? '自主推进中...' : message.mode === 'plan' ? '规划方案中...' : '生成中...'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 text-[11px] text-slate-400">
            {message.durationMs !== null && <span className="font-mono">{formatDuration(message.durationMs)}</span>}
            {(message.promptTokens > 0 || message.completionTokens > 0) && (
              <span className="font-mono">
                {message.promptTokens + message.completionTokens} tok
              </span>
            )}
            {message.content && (
              <button
                type="button"
                onClick={() => void copyText('content', message.content)}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                title="复制回复 Markdown"
              >
                {copiedKey === 'content' ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                <span>{copiedKey === 'content' ? '已复制' : '复制'}</span>
              </button>
            )}
          </div>
        </div>

        {/* 工作流节点实时轨迹 */}
        {workflowNodes.length > 0 && (
          <div className="rounded-xl border border-teal-100 bg-teal-50/40 p-2.5">
            <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
              <span className="inline-flex items-center gap-1 font-semibold text-teal-900">
                <Workflow className="h-3.5 w-3.5 text-teal-600" />
                多 Agent 工作流节点进度
              </span>
              {message.runId && (
                <Link
                  to={`/runs/${message.runId}`}
                  className="inline-flex items-center gap-1 font-medium text-indigo-600 hover:underline"
                >
                  查看完整 DAG 回放
                  <ExternalLink className="h-3 w-3" />
                </Link>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {workflowNodes.map((n) => {
                const m = NODE_STATUS_META[n.status];
                return (
                  <span
                    key={n.nodeId}
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${m.badgeClass}`}
                  >
                    <NodeStatusIcon status={n.status} className="h-3 w-3" />
                    <span>{n.nodeLabel}</span>
                    {n.durationMs !== null && <span className="font-mono text-[10px] opacity-75">{formatDuration(n.durationMs)}</span>}
                  </span>
                );
              })}
            </div>
          </div>
        )}

        {/* Goal 模式多轮自主推进记录 */}
        {goalSteps.length > 0 && (
          <div className="space-y-1.5 rounded-xl border border-violet-200/80 bg-violet-50/40 p-3">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-violet-900">
              <Target className="h-3.5 w-3.5 text-violet-600" />
              Goal 自主推进步骤（共 {goalSteps.length} 轮）
            </div>
            {goalSteps.map((step) => (
              <details key={step.index} open={step.status === 'running'} className="group rounded-lg border border-violet-100 bg-white">
                <summary className="flex cursor-pointer list-none items-center justify-between px-2.5 py-1.5 text-xs text-slate-700 hover:bg-violet-50/50">
                  <span className="flex items-center gap-1.5 font-medium">
                    {step.status === 'running' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-600" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                    )}
                    <span>
                      第 {step.index} 轮：{step.title}
                    </span>
                    {step.toolCalls.length > 0 && (
                      <span className="rounded bg-teal-50 px-1.5 py-0.5 text-[10px] text-teal-700">
                        {step.toolCalls.length} 次工具调用
                      </span>
                    )}
                  </span>
                  <ChevronRight className="h-3.5 w-3.5 text-slate-400 transition group-open:rotate-90" />
                </summary>
                {step.summary && (
                  <div className="border-t border-slate-100 px-3 py-2 text-xs text-slate-600 whitespace-pre-wrap">
                    {step.summary}
                  </div>
                )}
              </details>
            ))}
          </div>
        )}

        {/* 工具调用折叠卡片 */}
        {message.toolCalls.length > 0 && (
          <details className="group rounded-lg border border-teal-200 bg-teal-50/30">
            <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-1.5 text-xs font-medium text-teal-900 hover:bg-teal-50/70">
              <span className="flex items-center gap-1.5">
                <Wrench className="h-3.5 w-3.5 text-teal-600" />
                工具调用记录（{message.toolCalls.length}）
              </span>
              <ChevronRight className="h-3.5 w-3.5 text-teal-600 transition group-open:rotate-90" />
            </summary>
            <div className="space-y-2 border-t border-teal-100 p-2.5 text-[11px]">
              {message.toolCalls.map((tc) => (
                <div key={tc.id} className="rounded border border-teal-100 bg-white p-2">
                  <div className="flex items-center justify-between font-medium text-slate-800">
                    <code>{tc.toolName}</code>
                    <span className={tc.error ? 'text-rose-600' : tc.finishedAt ? 'text-emerald-600' : 'text-blue-600'}>
                      {tc.error ? '失败' : tc.finishedAt ? '成功' : '执行中'}
                    </span>
                  </div>
                  <pre className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-1.5 font-mono text-[10px] text-slate-600">
                    {JSON.stringify(tc.input, null, 2)}
                  </pre>
                  {tc.output !== undefined && (
                    <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap rounded bg-slate-900 p-1.5 font-mono text-[10px] text-slate-100">
                      {JSON.stringify(tc.output, null, 2)}
                    </pre>
                  )}
                  {tc.error && <div className="mt-1 text-rose-600">错误：{tc.error}</div>}
                </div>
              ))}
            </div>
          </details>
        )}

        {/* 本机 CLI 会话信息（工作目录 + 终端接管） */}
        {message.cliSession && (
          <div className="space-y-2 rounded-lg border border-indigo-200 bg-indigo-50/40 p-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-semibold text-indigo-900">
                <Terminal className="h-3.5 w-3.5 text-indigo-600" />
                本机 CLI 执行（{message.cliSession.presetId}）
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void openDir(message.cliSession!.cwd)}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-700 hover:underline"
                >
                  <FolderOpen className="h-3 w-3" />
                  打开目录
                </button>
                <button
                  type="button"
                  onClick={() => void copyText('cwd', message.cliSession!.cwd)}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-700 hover:underline"
                >
                  {copiedKey === 'cwd' ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                  {copiedKey === 'cwd' ? '已复制' : '复制路径'}
                </button>
              </div>
            </div>
            <div className="break-all rounded border border-indigo-100 bg-white px-2 py-1 font-mono text-[10px] text-slate-700">
              {message.cliSession.cwd}
            </div>
            {message.cliSession.resumeCommand && (
              <div className="flex items-center justify-between gap-2 rounded bg-slate-900 px-2.5 py-1.5">
                <code className="truncate font-mono text-[11px] text-emerald-300">{message.cliSession.resumeCommand}</code>
                <button
                  type="button"
                  onClick={() => void copyText('resume', message.cliSession!.resumeCommand!)}
                  className="shrink-0 rounded bg-indigo-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-indigo-700"
                >
                  {copiedKey === 'resume' ? '已复制' : '复制接管命令'}
                </button>
              </div>
            )}
          </div>
        )}

        {/* 实时 CLI / 重试终端日志 */}
        {message.stderrLog && (
          <details className="group rounded-lg border border-slate-800 bg-slate-950 text-slate-200">
            <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-1.5 text-xs font-medium hover:bg-slate-900">
              <span className="flex items-center gap-1.5">
                <Terminal className="h-3.5 w-3.5 text-emerald-400" />
                CLI / 执行实时日志（{message.stderrLog.length} 字符）
              </span>
              <span className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    void copyText('stderr', message.stderrLog);
                  }}
                  className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-700"
                >
                  {copiedKey === 'stderr' ? '已复制' : '复制'}
                </button>
                <ChevronRight className="h-3.5 w-3.5 text-slate-400 transition group-open:rotate-90" />
              </span>
            </summary>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words border-t border-slate-800 p-2.5 font-mono text-[11px] text-emerald-200/95">
              {message.stderrLog}
            </pre>
          </details>
        )}

        {/* Markdown 回复正文 */}
        {message.content ? (
          <div className="aw-markdown text-sm leading-relaxed text-slate-800">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown>
          </div>
        ) : isStreaming ? (
          <div className="flex items-center gap-2 py-2 text-xs text-slate-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" />
            <span>正在思考并等待流式输出...</span>
          </div>
        ) : null}

        {/* 错误或取消提示 */}
        {message.errorMessage && (
          <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="break-words">{message.errorMessage}</span>
          </div>
        )}

        {/* Plan 模式专属「按此计划执行」操作栏 */}
        {message.mode === 'plan' && message.status === 'completed' && message.content && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2">
            {message.meta.planApproved ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                已批准并按此计划发起执行
              </span>
            ) : (
              <>
                <span className="text-xs font-medium text-amber-900">规划方案已就绪，确认无误可直接发起执行：</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={disabledActions}
                    onClick={() => onExecutePlan(message, 'chat')}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100/60 disabled:opacity-45"
                  >
                    <Play className="h-3 w-3" />
                    按计划直接执行
                  </button>
                  <button
                    type="button"
                    disabled={disabledActions}
                    onClick={() => onExecutePlan(message, 'goal')}
                    className="inline-flex items-center gap-1 rounded-lg bg-violet-600 px-3 py-1 text-xs font-semibold text-white shadow-2xs hover:bg-violet-700 disabled:opacity-45"
                  >
                    <Target className="h-3 w-3" />
                    用 Goal 模式自主落地
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
