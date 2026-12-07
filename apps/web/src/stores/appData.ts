import type { Agent, AppSettingsPublic, ModelProviderPublic, WorkflowSummary } from '@agentweave/shared';
import { create } from 'zustand';
import { api } from '../api';

interface AppDataState {
  providers: ModelProviderPublic[];
  agents: Agent[];
  workflows: WorkflowSummary[];
  settings: AppSettingsPublic | null;
  loaded: boolean;
  loading: boolean;
  error: string | null;

  loadAll: () => Promise<void>;
  reloadProviders: () => Promise<void>;
  reloadAgents: () => Promise<void>;
  reloadWorkflows: () => Promise<void>;
  reloadSettings: () => Promise<void>;
}

export const useAppDataStore = create<AppDataState>((set) => ({
  providers: [],
  agents: [],
  workflows: [],
  settings: null,
  loaded: false,
  loading: false,
  error: null,

  async loadAll() {
    set({ loading: true, error: null });
    try {
      const [providers, agents, workflows, settings] = await Promise.all([
        api.listProviders(),
        api.listAgents(),
        api.listWorkflows(),
        api.getSettings(),
      ]);
      set({ providers, agents, workflows, settings, loaded: true, loading: false });
    } catch (e) {
      set({ loading: false, error: e instanceof Error ? e.message : '加载基础数据失败' });
    }
  },

  async reloadProviders() {
    const providers = await api.listProviders();
    set({ providers });
  },

  async reloadAgents() {
    const agents = await api.listAgents();
    set({ agents });
  },

  async reloadWorkflows() {
    const workflows = await api.listWorkflows();
    set({ workflows });
  },

  async reloadSettings() {
    const settings = await api.getSettings();
    set({ settings });
  },
}));
