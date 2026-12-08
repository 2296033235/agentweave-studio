import {
  CHAT_EVENT_TYPES,
  type ChatEvent,
  type ChatMessage,
  type ChatSendMessageInput,
  type ChatSession,
  type ChatSessionCreateInput,
  type ChatSessionDetail,
  type ChatSessionUpdateInput,
} from '@agentweave/shared';
import { create } from 'zustand';
import { api } from '../api';

interface ChatState {
  sessions: ChatSession[];
  activeSessionId: string | null;
  activeSession: ChatSessionDetail | null;
  loadingList: boolean;
  loadingSession: boolean;
  streamingMessageId: string | null;
  error: string | null;

  loadSessions: () => Promise<ChatSession[]>;
  selectSession: (id: string) => Promise<ChatSessionDetail>;
  createSession: (input: ChatSessionCreateInput) => Promise<ChatSession>;
  updateSession: (id: string, input: ChatSessionUpdateInput) => Promise<ChatSession>;
  deleteSession: (id: string) => Promise<void>;
  sendMessage: (sessionId: string, input: ChatSendMessageInput) => Promise<void>;
  cancelStreaming: () => Promise<void>;
  attachStream: (messageId: string) => void;
  detachStream: () => void;
  clearError: () => void;
}

let activeSource: EventSource | null = null;

function closeChatSource() {
  if (activeSource) {
    activeSource.close();
    activeSource = null;
  }
}

function patchMessageInDetail(
  detail: ChatSessionDetail | null,
  messageId: string,
  updater: (msg: ChatMessage) => ChatMessage,
): ChatSessionDetail | null {
  if (!detail) return detail;
  const idx = detail.messages.findIndex((m) => m.id === messageId);
  if (idx < 0) return detail;
  const nextMessages = [...detail.messages];
  nextMessages[idx] = updater(nextMessages[idx]!);
  return { ...detail, messages: nextMessages };
}

export const useChatStore = create<ChatState>((set, get) => ({
  sessions: [],
  activeSessionId: null,
  activeSession: null,
  loadingList: false,
  loadingSession: false,
  streamingMessageId: null,
  error: null,

  async loadSessions() {
    set({ loadingList: true, error: null });
    try {
      const sessions = await api.listChatSessions();
      set({ sessions, loadingList: false });
      return sessions;
    } catch (e) {
      set({ loadingList: false, error: e instanceof Error ? e.message : '加载会话列表失败' });
      return [];
    }
  },

  async selectSession(id) {
    closeChatSource();
    set({ activeSessionId: id, loadingSession: true, streamingMessageId: null, error: null });
    try {
      const detail = await api.getChatSession(id);
      set({ activeSession: detail, loadingSession: false });
      const liveMsg = [...detail.messages].reverse().find((m) => m.status === 'streaming');
      if (liveMsg) {
        get().attachStream(liveMsg.id);
      }
      return detail;
    } catch (e) {
      set({ loadingSession: false, error: e instanceof Error ? e.message : '加载对话详情失败' });
      throw e;
    }
  },

  async createSession(input) {
    closeChatSource();
    const session = await api.createChatSession(input);
    const detail: ChatSessionDetail = { ...session, messageCount: 0, messages: [] };
    set((s) => ({
      sessions: [session, ...s.sessions.filter((x) => x.id !== session.id)],
      activeSessionId: session.id,
      activeSession: detail,
      streamingMessageId: null,
      error: null,
    }));
    return session;
  },

  async updateSession(id, input) {
    const updated = await api.updateChatSession(id, input);
    set((s) => ({
      sessions: s.sessions.map((x) => (x.id === id ? { ...x, ...updated } : x)),
      activeSession: s.activeSession && s.activeSession.id === id ? { ...s.activeSession, ...updated } : s.activeSession,
    }));
    return updated;
  },

  async deleteSession(id) {
    await api.deleteChatSession(id);
    const remaining = get().sessions.filter((x) => x.id !== id);
    const wasActive = get().activeSessionId === id;
    if (wasActive) closeChatSource();
    set({
      sessions: remaining,
      ...(wasActive ? { activeSessionId: null, activeSession: null, streamingMessageId: null } : {}),
    });
  },

  async sendMessage(sessionId, input) {
    set({ error: null });
    const res = await api.sendChatMessage(sessionId, input);
    set((s) => {
      const cur = s.activeSession && s.activeSession.id === sessionId ? s.activeSession : null;
      const nextMessages = cur
        ? [
            ...cur.messages.map((m) =>
              input.executePlanMessageId && m.id === input.executePlanMessageId
                ? { ...m, meta: { ...m.meta, planApproved: true } }
                : m,
            ),
            res.userMessage,
            res.assistantMessage,
          ]
        : [res.userMessage, res.assistantMessage];
      return {
        sessions: [res.session, ...s.sessions.filter((x) => x.id !== res.session.id)],
        activeSession: cur ? { ...cur, ...res.session, messages: nextMessages } : s.activeSession,
      };
    });
    get().attachStream(res.assistantMessage.id);
  },

  async cancelStreaming() {
    const id = get().streamingMessageId;
    if (!id) return;
    await api.cancelChatStream(id);
  },

  attachStream(messageId) {
    closeChatSource();
    set({ streamingMessageId: messageId });

    const es = new EventSource(`/api/chat/streams/${encodeURIComponent(messageId)}`);
    activeSource = es;

    const finishStream = () => {
      es.close();
      if (activeSource === es) activeSource = null;
      set((s) => (s.streamingMessageId === messageId ? { streamingMessageId: null } : s));
      void get().loadSessions();
    };

    const applyEvent = (ev: ChatEvent) => {
      set((state) => {
        const nextDetail = patchMessageInDetail(state.activeSession, ev.messageId, (msg) => {
          switch (ev.type) {
            case 'chat:start':
              return {
                ...msg,
                status: 'streaming',
                content: '',
                stderrLog: '',
                toolCalls: [],
                runId: ev.runId ?? msg.runId,
                meta: {
                  ...msg.meta,
                  ...(ev.targetName ? { targetName: ev.targetName } : {}),
                  ...(ev.modelName ? { modelName: ev.modelName } : {}),
                },
              };
            case 'chat:step': {
              const prevSteps = msg.meta.goalSteps ?? [];
              const idx = prevSteps.findIndex((x) => x.index === ev.step.index);
              const nextSteps = idx >= 0 ? prevSteps.map((x, i) => (i === idx ? ev.step : x)) : [...prevSteps, ev.step];
              return { ...msg, meta: { ...msg.meta, goalSteps: nextSteps } };
            }
            case 'chat:node': {
              const prevNodes = msg.meta.workflowNodes ?? [];
              const idx = prevNodes.findIndex((x) => x.nodeId === ev.node.nodeId);
              const nextNodes = idx >= 0 ? prevNodes.map((x, i) => (i === idx ? ev.node : x)) : [...prevNodes, ev.node];
              return { ...msg, runId: ev.runId ?? msg.runId, meta: { ...msg.meta, workflowNodes: nextNodes } };
            }
            case 'chat:token':
              return { ...msg, content: msg.content + ev.delta };
            case 'chat:log':
              return { ...msg, stderrLog: msg.stderrLog + ev.text };
            case 'chat:tool_call':
            case 'chat:tool_result': {
              const exists = msg.toolCalls.some((c) => c.id === ev.call.id);
              const nextCalls = exists ? msg.toolCalls.map((c) => (c.id === ev.call.id ? ev.call : c)) : [...msg.toolCalls, ev.call];
              return { ...msg, toolCalls: nextCalls };
            }
            case 'chat:complete':
              return {
                ...msg,
                status: 'completed',
                content: ev.content,
                promptTokens: ev.promptTokens,
                completionTokens: ev.completionTokens,
                durationMs: ev.durationMs,
                ...(ev.cliSession !== undefined ? { cliSession: ev.cliSession } : {}),
                ...(ev.runId !== undefined ? { runId: ev.runId } : {}),
                ...(ev.meta ? { meta: { ...msg.meta, ...ev.meta } } : {}),
              };
            case 'chat:error':
              return { ...msg, status: 'failed', errorMessage: ev.error, durationMs: ev.durationMs };
            case 'chat:cancelled':
              return { ...msg, status: 'cancelled', errorMessage: '对话生成已手动中止', durationMs: ev.durationMs };
            default:
              return msg;
          }
        });
        return { ...state, activeSession: nextDetail };
      });
    };

    for (const evType of CHAT_EVENT_TYPES) {
      es.addEventListener(evType, (raw) => {
        try {
          const ev = JSON.parse((raw as MessageEvent).data) as ChatEvent;
          applyEvent(ev);
          if (ev.type === 'chat:complete' || ev.type === 'chat:error' || ev.type === 'chat:cancelled') {
            finishStream();
          }
        } catch {
          /* ignore malformed event */
        }
      });
    }

    es.addEventListener('chat:snapshot', (raw) => {
      try {
        const snapshot = JSON.parse((raw as MessageEvent).data) as ChatMessage;
        set((s) => ({
          activeSession: patchMessageInDetail(s.activeSession, snapshot.id, () => snapshot),
        }));
      } catch {
        /* ignore */
      }
      finishStream();
    });

    es.onerror = () => {
      finishStream();
      const sid = get().activeSessionId;
      if (sid) {
        void api
          .getChatSession(sid)
          .then((detail) => {
            if (get().activeSessionId === sid) set({ activeSession: detail });
          })
          .catch(() => undefined);
      }
    };
  },

  detachStream() {
    closeChatSource();
    set({ streamingMessageId: null });
  },

  clearError() {
    set({ error: null });
  },
}));
