import { useEffect } from 'react';
import { Copy, Link2Off, Play, RotateCcw, Sliders, Terminal, Trash2, Unlink } from 'lucide-react';
import type { FlowNode } from '../../stores/editor';

export interface NodeContextMenuProps {
  x: number;
  y: number;
  node: FlowNode;
  edgeCount: number;
  isLinkedAgent: boolean;
  hasOverrides: boolean;
  isRunning: boolean;
  onClose: () => void;
  onEdit: () => void;
  onInspectTrace: () => void;
  onDebugNode: () => void;
  onDuplicate: () => void;
  onResetOverrides: () => void;
  onDetach: () => void;
  onDisconnectEdges: () => void;
  onDelete: () => void;
}

export function NodeContextMenu({
  x,
  y,
  node,
  edgeCount,
  isLinkedAgent,
  hasOverrides,
  isRunning,
  onClose,
  onEdit,
  onInspectTrace,
  onDebugNode,
  onDuplicate,
  onResetOverrides,
  onDetach,
  onDisconnectEdges,
  onDelete,
}: NodeContextMenuProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const menuWidth = 224;
  const menuHeight = 340;
  const left = Math.max(8, Math.min(x, window.innerWidth - menuWidth - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - menuHeight - 8));

  const isStart = node.type === 'start';
  const label = String(node.data.label ?? node.id);

  const act = (fn: () => void) => {
    onClose();
    fn();
  };

  return (
    <>
      <div
        className="fixed inset-0 z-40"
        onClick={onClose}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />
      <div
        role="menu"
        aria-label={`节点 ${label} 快捷菜单`}
        style={{ left, top, width: menuWidth }}
        onContextMenu={(e) => e.preventDefault()}
        className="fixed z-50 overflow-hidden rounded-xl border border-slate-200 bg-white py-1.5 shadow-xl"
      >
        <div className="border-b border-slate-100 px-3 py-1.5">
          <div className="truncate text-xs font-semibold text-slate-900">{label}</div>
          <div className="truncate font-mono text-[10px] text-slate-400">{node.id}</div>
        </div>

        <div className="py-1">
          <button
            type="button"
            role="menuitem"
            onClick={() => act(onEdit)}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100"
          >
            <Sliders className="h-3.5 w-3.5 text-slate-500" />
            <span>编辑节点配置</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => act(onInspectTrace)}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100"
          >
            <Terminal className="h-3.5 w-3.5 text-slate-500" />
            <span>查看运行 Trace</span>
          </button>

          {!isStart && (
            <button
              type="button"
              role="menuitem"
              disabled={isRunning}
              onClick={() => act(onDebugNode)}
              className="flex w-full items-start gap-2 px-3 py-1.5 text-left text-xs text-indigo-700 hover:bg-indigo-50 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Play className="mt-0.5 h-3.5 w-3.5 shrink-0 fill-current text-indigo-600" />
              <span className="min-w-0">
                <span className="block font-medium">单节点调试重跑</span>
                <span className="block text-[10px] text-indigo-500/90">复用上次运行的上游输出</span>
              </span>
            </button>
          )}
        </div>

        <div className="my-0.5 border-t border-slate-100" />

        <div className="py-1">
          {!isStart && (
            <button
              type="button"
              role="menuitem"
              onClick={() => act(onDuplicate)}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100"
            >
              <Copy className="h-3.5 w-3.5 text-slate-500" />
              <span>复制节点</span>
            </button>
          )}

          {isLinkedAgent && hasOverrides && (
            <button
              type="button"
              role="menuitem"
              onClick={() => act(onResetOverrides)}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100"
            >
              <RotateCcw className="h-3.5 w-3.5 text-indigo-500" />
              <span>重置为角色库继承</span>
            </button>
          )}

          {isLinkedAgent && (
            <button
              type="button"
              role="menuitem"
              onClick={() => act(onDetach)}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100"
            >
              <Unlink className="h-3.5 w-3.5 text-amber-600" />
              <span>解除角色库联动</span>
            </button>
          )}

          {edgeCount > 0 && (
            <button
              type="button"
              role="menuitem"
              onClick={() => act(onDisconnectEdges)}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100"
            >
              <Link2Off className="h-3.5 w-3.5 text-slate-500" />
              <span>断开全部连线（{edgeCount}）</span>
            </button>
          )}
        </div>

        {!isStart && (
          <>
            <div className="my-0.5 border-t border-slate-100" />
            <div className="py-1">
              <button
                type="button"
                role="menuitem"
                onClick={() => act(onDelete)}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs font-medium text-rose-600 hover:bg-rose-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>删除节点</span>
              </button>
            </div>
          </>
        )}
      </div>
    </>
  );
}
