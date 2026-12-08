import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from 'react';
import type { ChatAttachment, ChatMessage, ChatMode, ChatTargetType } from '@agentweave/shared';
import {
  Bot,
  Compass,
  ExternalLink,
  FileCode2,
  FileText,
  FolderOpen,
  Loader2,
  MessageSquare,
  Paperclip,
  Pencil,
  Plus,
  Search,
  Send,
  Sparkles,
  Square,
  Target,
  Trash2,
  UploadCloud,
  Workflow,
  X,
} from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { ResizeHandle, usePersistedPanelWidth } from '../components/ResizeHandle';
import { formatTime } from '../components/StatusBadge';
import { CHAT_MODE_META, ChatMessageCard } from '../components/chat/ChatMessageCard';
import { useAppDataStore } from '../stores/appData';
import { useChatStore } from '../stores/chat';

const QUICK_STARTERS: { mode: ChatMode; title: string; subtitle: string; prompt: string }[] = [
  {
    mode: 'plan',
    title: 'Plan 规划模式 · 先出方案再落地',
    subtitle: '只读分析需求与附件（自动屏蔽写入工具），产出可一键执行的分步计划',
    prompt: '请先帮我分析并规划一份完整的实施方案，列出关键步骤、潜在风险与验收标准。',
  },
  {
    mode: 'goal',
    title: 'Goal 目标模式 · 自主多轮推进',
    subtitle: '设定最终目标后由 Agent 自动拆解、调用工具/本机 CLI、每轮自检直到交付',
    prompt: '请围绕以下目标自主拆解并持续推进直至完成验收汇总：梳理当前方案的核心亮点并整理为结构化交付文档。',
  },
  {
    mode: 'chat',
    title: '对话模式 · 多轮上下文协作',
    subtitle: '像日常助手一样连续追问，可随时拖拽/粘贴代码、文档或图片作为上下文',
    prompt: '你好！请结合我接下来的上下文，协助我梳理并优化任务细节。',
  },
];

export function ChatPage() {
  const { id: routeId } = useParams<{ id?: string }>();
  const navigate = useNavigate();

  const { agents, providers, workflows, settings, loaded } = useAppDataStore();
  const chat = useChatStore();

  const rowRef = useRef<HTMLDivElement>(null);
  const leftPanel = usePersistedPanelWidth('aw_chat_sidebar_width', 264, 210, 420);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [draftTargetType, setDraftTargetType] = useState<ChatTargetType>('agent');
  const [draftTargetId, setDraftTargetId] = useState<string>('');
  const [mode, setMode] = useState<ChatMode>('chat');
  const [inputText, setInputText] = useState('');
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachment[]>([]);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const [sending, setSending] = useState(false);
  const [editingTitleId, setEditingTitleId] = useState<string | null>(null);
  const [editingTitleVal, setEditingTitleVal] = useState('');
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const showToast = useCallback((kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
    setTimeout(() => setToast((cur) => (cur?.text === text ? null : cur)), 3200);
  }, []);

  const providersById = useMemo(() => new Map(providers.map((p) => [p.id, p])), [providers]);

  // 初始加载会话列表
  useEffect(() => {
    void chat.loadSessions();
    return () => {
      chat.detachStream();
    };
  }, []);

  // 默认目标兜底：优先选首个 Agent（若用户接入了 local_cli 或真实模型角色也方便一键选）
  useEffect(() => {
    if (!loaded) return;
    if (!draftTargetId) {
      if (draftTargetType === 'agent' && agents[0]) {
        setDraftTargetId(agents[0].id);
      } else if (draftTargetType === 'workflow' && workflows[0]) {
        setDraftTargetId(workflows[0].id);
      }
    }
  }, [loaded, draftTargetType, draftTargetId, agents, workflows]);

  // 根据 URL 路由加载会话详情
  useEffect(() => {
    if (routeId) {
      if (chat.activeSessionId !== routeId) {
        void chat
          .selectSession(routeId)
          .then((detail) => {
            setDraftTargetType(detail.targetType);
            setDraftTargetId(detail.targetId);
            setMode(detail.mode);
          })
          .catch((e: unknown) => {
            showToast('err', e instanceof Error ? e.message : '加载对话失败');
            navigate('/chat', { replace: true });
          });
      }
    }
  }, [routeId]);

  // 同步当前会话配置到顶栏控件
  const activeSession = routeId && chat.activeSession?.id === routeId ? chat.activeSession : null;
  const currentTargetType = activeSession ? activeSession.targetType : draftTargetType;
  const currentTargetId = activeSession ? activeSession.targetId : draftTargetId;

  useEffect(() => {
    if (activeSession) {
      setMode(activeSession.mode);
    }
  }, [activeSession?.id, activeSession?.mode]);

  // 消息更新时自动滚动到底部
  const lastMsg = activeSession?.messages[activeSession.messages.length - 1];
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [activeSession?.messages.length, lastMsg?.content.length, lastMsg?.meta.goalSteps?.length, lastMsg?.meta.workflowNodes?.length]);

  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return chat.sessions;
    return chat.sessions.filter(
      (s) => s.title.toLowerCase().includes(q) || (s.lastMessagePreview ?? '').toLowerCase().includes(q),
    );
  }, [chat.sessions, searchQuery]);

  const isBusy = Boolean(chat.streamingMessageId) || sending;

  const handleNewChat = () => {
    chat.detachStream();
    setPendingAttachments([]);
    setInputText('');
    navigate('/chat');
    setTimeout(() => textareaRef.current?.focus(), 50);
  };

  const handleSwitchTargetType = async (nextType: ChatTargetType) => {
    const nextId = nextType === 'agent' ? (agents[0]?.id ?? '') : (workflows[0]?.id ?? '');
    setDraftTargetType(nextType);
    setDraftTargetId(nextId);
    if (activeSession && nextId) {
      try {
        await chat.updateSession(activeSession.id, { targetType: nextType, targetId: nextId });
      } catch (e) {
        showToast('err', e instanceof Error ? e.message : '切换目标失败');
      }
    }
  };

  const handleSwitchTargetId = async (nextId: string) => {
    setDraftTargetId(nextId);
    if (activeSession && nextId) {
      try {
        await chat.updateSession(activeSession.id, { targetType: currentTargetType, targetId: nextId });
      } catch (e) {
        showToast('err', e instanceof Error ? e.message : '切换目标失败');
      }
    }
  };

  const handleModeChange = async (nextMode: ChatMode) => {
    setMode(nextMode);
    if (activeSession) {
      try {
        await chat.updateSession(activeSession.id, { mode: nextMode });
      } catch {
        /* ignore */
      }
    }
  };

  const uploadFiles = async (files: File[]) => {
    if (files.length === 0) return;
    const room = 10 - pendingAttachments.length;
    if (room <= 0) {
      showToast('err', '单条消息最多添加 10 个附件');
      return;
    }
    const batch = files.slice(0, room);
    setUploadingCount((c) => c + batch.length);
    try {
      const uploaded: ChatAttachment[] = [];
      for (const f of batch) {
        try {
          const att = await api.uploadChatAttachment(f);
          uploaded.push(att);
        } catch (err) {
          showToast('err', `文件「${f.name}」上传失败：${err instanceof Error ? err.message : '未知错误'}`);
        }
      }
      if (uploaded.length > 0) {
        setPendingAttachments((prev) => [...prev, ...uploaded]);
        showToast('ok', `已添加 ${uploaded.length} 个文件`);
      }
    } finally {
      setUploadingCount((c) => Math.max(0, c - batch.length));
    }
  };

  const handleFileInput = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    void uploadFiles(files);
  };

  const handleDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    void uploadFiles(files);
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData.items ?? []);
    const pastedFiles = items
      .filter((it) => it.kind === 'file')
      .map((it) => it.getAsFile())
      .filter((f): f is File => Boolean(f));
    if (pastedFiles.length > 0) {
      e.preventDefault();
      void uploadFiles(pastedFiles);
    }
  };

  // 支持输入 /plan、/goal、/chat 快捷切换模式
  const handleInputChange = (val: string) => {
    const slashMatch = /^\/(plan|goal|chat)\s+(.*)$/is.exec(val);
    if (slashMatch) {
      const nextMode = slashMatch[1]!.toLowerCase() as ChatMode;
      void handleModeChange(nextMode);
      setInputText(slashMatch[2] ?? '');
      showToast('ok', `已切换为 ${CHAT_MODE_META[nextMode].label}`);
      return;
    }
    setInputText(val);
  };

  const handleSend = async (override?: { content?: string; mode?: ChatMode; executePlanMessageId?: string }) => {
    if (isBusy) return;
    const text = (override?.content ?? inputText).trim();
    const sendMode = override?.mode ?? mode;
    const attachIds = override?.executePlanMessageId ? [] : pendingAttachments.map((a) => a.id);

    if (!text && attachIds.length === 0) return;

    const targetId = currentTargetId || (currentTargetType === 'agent' ? agents[0]?.id : workflows[0]?.id);
    if (!targetId) {
      showToast('err', currentTargetType === 'agent' ? '请先在「角色库」创建一个 Agent 角色' : '请先创建一个工作流');
      return;
    }

    setSending(true);
    try {
      let sid = activeSession?.id;
      if (!sid) {
        const created = await chat.createSession({
          title: '新对话',
          targetType: currentTargetType,
          targetId,
          mode: sendMode,
        });
        sid = created.id;
        navigate(`/chat/${sid}`, { replace: true });
      } else if (sendMode !== activeSession?.mode) {
        await chat.updateSession(sid, { mode: sendMode });
      }

      if (!override?.executePlanMessageId) {
        setInputText('');
        setPendingAttachments([]);
      }
      setMode(sendMode);

      await chat.sendMessage(sid, {
        content: text,
        mode: sendMode,
        attachmentIds: attachIds,
        ...(override?.executePlanMessageId ? { executePlanMessageId: override.executePlanMessageId } : {}),
      });
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : '发送消息失败');
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSend();
    }
  };

  const handleExecutePlan = (planMsg: ChatMessage, nextMode: 'goal' | 'chat') => {
    void handleSend({
      content: '已批准上述规划方案，请严格按计划逐步落地执行并汇报验收结果。',
      mode: nextMode,
      executePlanMessageId: planMsg.id,
    });
  };

  const handleSaveRename = async (id: string) => {
    const trimmed = editingTitleVal.trim();
    setEditingTitleId(null);
    if (!trimmed) return;
    try {
      await chat.updateSession(id, { title: trimmed });
    } catch (e) {
      showToast('err', e instanceof Error ? e.message : '重命名失败');
    }
  };

  const handleDeleteSession = async (id: string, title: string) => {
    if (!window.confirm(`确定删除对话「${title}」吗？该会话的全部消息记录将被永久清除。`)) return;
    try {
      await chat.deleteSession(id);
      if (routeId === id) {
        navigate('/chat', { replace: true });
      }
      showToast('ok', '已删除对话');
    } catch (e) {
      showToast('err', e instanceof Error ? e.message : '删除失败');
    }
  };

  const handleOpenWorkspace = async () => {
    try {
      const configured = settings?.workspaceRoot.trim();
      if (configured && window.agentweaveDesktop?.openPath) {
        const res = await window.agentweaveDesktop.openPath(configured);
        if (res.ok) {
          showToast('ok', `已打开工作目录：${configured}`);
          return;
        }
      }
      const res = await api.openWorkspace();
      showToast('ok', res.usingDefault ? `已打开 AW 默认工作目录：${res.path}` : `已打开工作目录：${res.path}`);
    } catch (e) {
      showToast('err', e instanceof Error ? e.message : '打开工作目录失败');
    }
  };

  const selectedAgent = currentTargetType === 'agent' ? agents.find((a) => a.id === currentTargetId) : undefined;
  const selectedAgentProvider = selectedAgent ? providersById.get(selectedAgent.providerId) : undefined;
  const selectedWorkflow = currentTargetType === 'workflow' ? workflows.find((w) => w.id === currentTargetId) : undefined;

  return (
    <div ref={rowRef} className="relative flex h-full overflow-hidden bg-slate-50">
      {/* 左侧历史会话栏 */}
      <aside style={{ width: leftPanel.width }} className="flex h-full shrink-0 flex-col border-r border-slate-200 bg-white">
        <div className="space-y-2.5 border-b border-slate-100 p-3">
          <button
            type="button"
            onClick={handleNewChat}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700"
          >
            <Plus className="h-4 w-4" />
            新建对话
          </button>

          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索历史会话..."
              className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-2.5 text-xs text-slate-700 focus:border-indigo-500 focus:bg-white focus:outline-none"
            />
          </div>
        </div>

        <div className="flex-1 space-y-1 overflow-y-auto p-2">
          {filteredSessions.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-200 p-4 text-center text-xs text-slate-400">
              {searchQuery ? '无匹配的历史会话' : '暂无历史对话，在右侧直接发消息即可开始'}
            </div>
          ) : (
            filteredSessions.map((s) => {
              const isActive = routeId === s.id;
              const mMeta = CHAT_MODE_META[s.mode];
              return (
                <div
                  key={s.id}
                  onClick={() => navigate(`/chat/${s.id}`)}
                  className={`group cursor-pointer rounded-xl border p-2.5 transition ${
                    isActive
                      ? 'border-indigo-200 bg-indigo-50/70'
                      : 'border-transparent hover:border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-1.5">
                    <div className="min-w-0 flex-1">
                      {editingTitleId === s.id ? (
                        <input
                          autoFocus
                          type="text"
                          value={editingTitleVal}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => setEditingTitleVal(e.target.value)}
                          onBlur={() => void handleSaveRename(s.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void handleSaveRename(s.id);
                            if (e.key === 'Escape') setEditingTitleId(null);
                          }}
                          className="w-full rounded border border-indigo-400 bg-white px-1.5 py-0.5 text-xs font-medium text-slate-900 focus:outline-none"
                        />
                      ) : (
                        <div className="flex items-center gap-1.5">
                          {s.targetType === 'workflow' ? (
                            <Workflow className="h-3.5 w-3.5 shrink-0 text-teal-600" />
                          ) : (
                            <Bot className="h-3.5 w-3.5 shrink-0 text-indigo-600" />
                          )}
                          <span className="truncate text-xs font-semibold text-slate-800">{s.title}</span>
                        </div>
                      )}
                      {s.lastMessagePreview && (
                        <p className="mt-1 truncate text-[11px] text-slate-400">{s.lastMessagePreview}</p>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
                      <button
                        type="button"
                        title="重命名"
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditingTitleId(s.id);
                          setEditingTitleVal(s.title);
                        }}
                        className="rounded p-1 text-slate-400 hover:bg-white hover:text-slate-700"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        title="删除会话"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeleteSession(s.id, s.title);
                        }}
                        className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>

                  <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px] text-slate-400">
                    <span className={`rounded border px-1.5 py-0.5 font-medium ${mMeta.badgeClass}`}>{mMeta.shortLabel}</span>
                    <span>{formatTime(s.updatedAt)}</span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>

      <ResizeHandle
        side="left"
        width={leftPanel.width}
        min={210}
        max={420}
        getMaxWidth={() => Math.max(210, (rowRef.current?.clientWidth ?? window.innerWidth) - 480)}
        onChange={leftPanel.setWidth}
        onCommit={leftPanel.persist}
        onReset={leftPanel.reset}
        ariaLabel="调整左侧对话列表宽度"
      />

      {/* 右侧主对话区域（整区支持文件拖拽） */}
      <main
        className="relative flex min-w-0 flex-1 flex-col overflow-hidden"
        onDragOver={(e) => {
          e.preventDefault();
          if (e.dataTransfer.types.includes('Files')) setDragOver(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDragOver(false);
        }}
        onDrop={handleDrop}
      >
        {/* 顶栏：对话目标选择器 + 工作目录 */}
        <header className="flex h-13 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4">
          <div className="flex min-w-0 items-center gap-2">
            {/* 目标类型切换 */}
            <div className="flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleSwitchTargetType('agent')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
                  currentTargetType === 'agent' ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                <Bot className="h-3.5 w-3.5" />
                Agent 角色
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleSwitchTargetType('workflow')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
                  currentTargetType === 'workflow' ? 'bg-white text-teal-700 shadow-2xs' : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                <Workflow className="h-3.5 w-3.5" />
                DAG 工作流
              </button>
            </div>

            {/* 具体角色 / 工作流选择 */}
            {currentTargetType === 'agent' ? (
              <select
                aria-label="选择对话 Agent 角色"
                value={currentTargetId}
                disabled={isBusy}
                onChange={(e) => void handleSwitchTargetId(e.target.value)}
                className="max-w-[300px] rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 focus:border-indigo-500 focus:outline-none"
              >
                {agents.map((a) => {
                  const p = providersById.get(a.providerId);
                  return (
                    <option key={a.id} value={a.id}>
                      {a.name} · {p?.name ?? a.providerId}
                      {a.modelName ? ` (${a.modelName})` : ''}
                    </option>
                  );
                })}
              </select>
            ) : (
              <select
                aria-label="选择对话工作流"
                value={currentTargetId}
                disabled={isBusy}
                onChange={(e) => void handleSwitchTargetId(e.target.value)}
                className="max-w-[300px] rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 focus:border-indigo-500 focus:outline-none"
              >
                {workflows.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.isPreset ? '★ ' : ''}
                    {w.name}（{w.nodeCount} 节点）
                  </option>
                ))}
              </select>
            )}

            {/* 角色或工作流补充信息 */}
            {selectedAgent && (
              <span className="hidden items-center gap-1.5 text-[11px] text-slate-500 xl:inline-flex">
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600">
                  {selectedAgentProvider?.type === 'local_cli' ? '本机 CLI' : selectedAgentProvider?.name ?? '提供方'}
                </span>
                {selectedAgent.enabledTools.length > 0 && (
                  <span className="rounded bg-teal-50 px-1.5 py-0.5 text-teal-700">
                    已授权 {selectedAgent.enabledTools.length} 项工具
                  </span>
                )}
              </span>
            )}
            {selectedWorkflow && (
              <Link
                to={`/workflows/${selectedWorkflow.id}`}
                className="hidden items-center gap-1 text-[11px] font-medium text-indigo-600 hover:underline lg:inline-flex"
              >
                打开画布
                <ExternalLink className="h-3 w-3" />
              </Link>
            )}
          </div>

          <button
            type="button"
            onClick={() => void handleOpenWorkspace()}
            title={`打开 AW 统一工作目录：${settings?.workspaceRoot || '默认目录'}`}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-teal-700"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            <span>工作目录</span>
          </button>
        </header>

        {/* 消息流主体 */}
        <div className="flex-1 overflow-y-auto px-4 py-6">
          <div className="mx-auto max-w-4xl space-y-5">
            {chat.loadingSession ? (
              <div className="flex items-center justify-center gap-2 py-16 text-xs text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />
                正在加载对话记录...
              </div>
            ) : !activeSession || activeSession.messages.length === 0 ? (
              <div className="space-y-6 py-8">
                <div className="text-center">
                  <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white shadow-md">
                    <Sparkles className="h-6 w-6" />
                  </div>
                  <h1 className="text-xl font-bold text-slate-900">AgentWeave 多功能对话台</h1>
                  <p className="mt-1.5 text-xs text-slate-500">
                    支持 <strong>对话 / Plan 规划 / Goal 目标推进</strong> 三种模式，支持拖拽或粘贴添加文件，既可直连单个 Agent（含本机 Codex CLI），也可直接驱动整条多 Agent 工作流。
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                  {QUICK_STARTERS.map((item) => {
                    const meta = CHAT_MODE_META[item.mode];
                    const Icon = meta.icon;
                    return (
                      <button
                        key={item.mode}
                        type="button"
                        onClick={() => {
                          void handleModeChange(item.mode);
                          setInputText(item.prompt);
                          textareaRef.current?.focus();
                        }}
                        className="group rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-2xs transition hover:border-indigo-300 hover:shadow-sm"
                      >
                        <div className="flex items-center gap-2">
                          <span className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-semibold ${meta.badgeClass}`}>
                            <Icon className="h-3.5 w-3.5" />
                            {meta.shortLabel}
                          </span>
                        </div>
                        <div className="mt-2.5 text-xs font-bold text-slate-900 group-hover:text-indigo-700">{item.title}</div>
                        <p className="mt-1 text-[11px] leading-relaxed text-slate-500">{item.subtitle}</p>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              activeSession.messages.map((msg) => (
                <ChatMessageCard
                  key={msg.id}
                  message={msg}
                  targetType={activeSession.targetType}
                  disabledActions={isBusy}
                  onExecutePlan={handleExecutePlan}
                />
              ))
            )}
            <div ref={messagesEndRef} />
          </div>
        </div>

        {/* 底部多功能输入座舱 */}
        <div className="shrink-0 border-t border-slate-200 bg-white/95 px-4 py-3 backdrop-blur-xs">
          <div className="mx-auto max-w-4xl">
            <div className="rounded-2xl border border-slate-300 bg-white shadow-xs transition focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-100">
              {/* 已添加附件栏 */}
              {(pendingAttachments.length > 0 || uploadingCount > 0) && (
                <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-3 py-2">
                  {pendingAttachments.map((att) => (
                    <div
                      key={att.id}
                      className="inline-flex max-w-[240px] items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-700"
                    >
                      {att.isImage ? (
                        <img src={att.url} alt={att.name} className="h-5 w-5 shrink-0 rounded object-cover" />
                      ) : att.textContent ? (
                        <FileCode2 className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
                      ) : (
                        <FileText className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      )}
                      <span className="truncate font-medium">{att.name}</span>
                      <button
                        type="button"
                        aria-label={`移除附件 ${att.name}`}
                        onClick={() => setPendingAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                        className="ml-0.5 rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                  {uploadingCount > 0 && (
                    <span className="inline-flex items-center gap-1 text-xs text-indigo-600">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      正在上传 {uploadingCount} 个文件...
                    </span>
                  )}
                </div>
              )}

              {/* 多行输入框 */}
              <textarea
                ref={textareaRef}
                rows={3}
                value={inputText}
                onChange={(e) => handleInputChange(e.target.value)}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                placeholder={
                  mode === 'plan'
                    ? '描述你想规划的任务或拖入参考文档（Plan 模式仅分析规划不写入，支持 /goal、/chat 快捷切换）...'
                    : mode === 'goal'
                      ? '输入你的最终目标，Agent 将自主多轮拆解、调用工具与自检直至交付（Enter 发送，Shift+Enter 换行）...'
                      : '输入指令，支持拖拽或 Ctrl+V 添加文件，输入 /plan 或 /goal 可快捷切换模式...'
                }
                className="max-h-48 min-h-[76px] w-full resize-none bg-transparent px-3.5 pt-3 pb-2 text-sm text-slate-800 placeholder:text-slate-400 focus:outline-none"
              />

              {/* 输入框底部工具栏：模式切换 + 添加文件 + 发送/中止 */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-3 py-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {/* 三模式胶囊切换 */}
                  <div role="radiogroup" aria-label="对话模式" className="flex items-center rounded-xl border border-slate-200 bg-slate-50 p-0.5">
                    {(
                      [
                        { id: 'chat', label: '对话', icon: MessageSquare, activeClass: 'bg-white text-indigo-700 shadow-2xs' },
                        { id: 'plan', label: 'Plan 规划', icon: Compass, activeClass: 'bg-amber-500 text-white shadow-2xs' },
                        { id: 'goal', label: 'Goal 目标', icon: Target, activeClass: 'bg-violet-600 text-white shadow-2xs' },
                      ] as const
                    ).map((m) => {
                      const Icon = m.icon;
                      const active = mode === m.id;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          disabled={isBusy}
                          title={CHAT_MODE_META[m.id].desc}
                          onClick={() => void handleModeChange(m.id)}
                          className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                            active ? m.activeClass : 'text-slate-500 hover:text-slate-800'
                          }`}
                        >
                          <Icon className="h-3.5 w-3.5" />
                          <span>{m.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  {/* 添加文件按钮 */}
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => fileInputRef.current?.click()}
                    title="添加文件（代码 / 文档 / 图片，单文件上限 10MB，也支持直接拖拽或 Ctrl+V 粘贴）"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:border-indigo-300 hover:bg-indigo-50/40 hover:text-indigo-700 disabled:opacity-45"
                  >
                    <Paperclip className="h-3.5 w-3.5" />
                    <span>添加文件</span>
                  </button>
                  <input ref={fileInputRef} type="file" multiple onChange={handleFileInput} className="hidden" />
                </div>

                <div className="flex items-center gap-2.5">
                  <span className="hidden text-[11px] text-slate-400 sm:inline">
                    {mode === 'plan'
                      ? '只读规划 · 自动屏蔽写入'
                      : mode === 'goal'
                        ? '自主多轮闭环 · 最多 5 轮'
                        : 'Enter 发送 · Shift+Enter 换行'}
                  </span>

                  {chat.streamingMessageId ? (
                    <button
                      type="button"
                      onClick={() => void chat.cancelStreaming()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-2xs hover:bg-rose-700"
                    >
                      <Square className="h-3.5 w-3.5 fill-current" />
                      中止
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={sending || uploadingCount > 0 || (!inputText.trim() && pendingAttachments.length === 0)}
                      onClick={() => void handleSend()}
                      className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-1.5 text-xs font-semibold text-white shadow-2xs transition disabled:opacity-40 ${
                        mode === 'plan'
                          ? 'bg-amber-600 hover:bg-amber-700'
                          : mode === 'goal'
                            ? 'bg-violet-600 hover:bg-violet-700'
                            : 'bg-indigo-600 hover:bg-indigo-700'
                      }`}
                    >
                      {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                      {mode === 'plan' ? '生成计划' : mode === 'goal' ? '启动目标' : '发送'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* 拖拽上传高亮遮罩 */}
        {dragOver && (
          <div
            onDragOver={(e) => e.preventDefault()}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDrop}
            className="absolute inset-0 z-30 flex items-center justify-center bg-indigo-950/20 p-8 backdrop-blur-[2px]"
          >
            <div className="flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-indigo-500 bg-white px-10 py-8 shadow-xl">
              <UploadCloud className="h-10 w-10 text-indigo-600" />
              <div className="text-sm font-bold text-slate-900">松开鼠标即可添加文件到当前对话</div>
              <div className="text-xs text-slate-500">自动提取代码与文本文档内容，图片将自动展示缩略图</div>
            </div>
          </div>
        )}

        {toast && (
          <div
            className={`pointer-events-none absolute bottom-28 left-1/2 z-40 -translate-x-1/2 rounded-lg px-3.5 py-2 text-xs font-medium shadow-lg ${
              toast.kind === 'ok' ? 'bg-slate-900 text-white' : 'bg-rose-600 text-white'
            }`}
          >
            {toast.text}
          </div>
        )}
      </main>
    </div>
  );
}
