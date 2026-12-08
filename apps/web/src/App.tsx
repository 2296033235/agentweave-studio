import { useEffect } from 'react';
import { Bot, History, MessageSquare, Settings, Workflow } from 'lucide-react';
import { BrowserRouter, NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { AgentsPage } from './pages/AgentsPage';
import { ChatPage } from './pages/ChatPage';
import { RunDetailPage } from './pages/RunDetailPage';
import { RunsPage } from './pages/RunsPage';
import { SettingsPage } from './pages/SettingsPage';
import { WorkbenchPage } from './pages/WorkbenchPage';
import { useAppDataStore } from './stores/appData';

const NAV_ITEMS = [
  { to: '/workflows', label: '工作流画布', shortLabel: '画布', icon: Workflow },
  { to: '/chat', label: 'Agent 对话台', shortLabel: '对话', icon: MessageSquare },
  { to: '/agents', label: 'Agent 角色库', shortLabel: '角色库', icon: Bot },
  { to: '/runs', label: '运行历史', shortLabel: '历史', icon: History },
  { to: '/settings', label: '本地设置', shortLabel: '设置', icon: Settings },
] as const;

function AppShell() {
  const { loadAll, error } = useAppDataStore();

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-slate-50 text-slate-900">
      {/* 左侧主导航栏（图标 + 中文标签） */}
      <nav aria-label="主导航" className="flex w-[72px] shrink-0 flex-col items-center border-r border-slate-800 bg-slate-950 py-3 text-slate-400">
        <div
          className="mb-4 flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 text-sm font-black text-white shadow-md"
          title="AgentWeave Studio"
        >
          AW
        </div>

        <div className="flex flex-1 flex-col items-center gap-1.5 px-1.5">
          {NAV_ITEMS.map(({ to, label, shortLabel, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              title={label}
              className={({ isActive }) =>
                `group flex w-14 flex-col items-center justify-center gap-1 rounded-xl py-2 text-[11px] font-medium leading-none transition ${
                  isActive
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
                }`
              }
            >
              <Icon className="h-[18px] w-[18px]" />
              <span>{shortLabel}</span>
            </NavLink>
          ))}
        </div>

        <div className="text-[9px] font-semibold tracking-wider text-slate-600">LOCAL</div>
      </nav>

      {/* 主视图区域 */}
      <div className="flex flex-1 flex-col overflow-hidden">
        {error && (
          <div className="border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-700">
            无法连接本地后端服务：{error}
          </div>
        )}
        <div className="flex-1 overflow-hidden">
          <Routes>
            <Route path="/" element={<Navigate to="/workflows" replace />} />
            <Route path="/workflows" element={<WorkbenchPage />} />
            <Route path="/workflows/:id" element={<WorkbenchPage />} />
            <Route path="/chat" element={<ChatPage />} />
            <Route path="/chat/:id" element={<ChatPage />} />
            <Route path="/agents" element={<AgentsPage />} />
            <Route path="/runs" element={<RunsPage />} />
            <Route path="/runs/:id" element={<RunDetailPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/workflows" replace />} />
          </Routes>
        </div>
      </div>
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AppShell />
    </BrowserRouter>
  );
}
