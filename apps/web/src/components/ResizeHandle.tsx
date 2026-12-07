import { useCallback, useEffect, useRef, useState } from 'react';

function clamp(v: number, min: number, max: number): number {
  const safeMax = Math.max(min, max);
  return Math.min(safeMax, Math.max(min, v));
}

function readStoredWidth(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const num = Number(raw);
    if (Number.isFinite(num)) return clamp(Math.round(num), min, max);
  } catch {
    /* ignore */
  }
  return fallback;
}

export function usePersistedPanelWidth(storageKey: string, defaultWidth: number, min: number, max: number) {
  const [width, setWidth] = useState<number>(() => readStoredWidth(storageKey, defaultWidth, min, max));

  const persist = useCallback(
    (next: number) => {
      try {
        window.localStorage.setItem(storageKey, String(Math.round(next)));
      } catch {
        /* ignore */
      }
    },
    [storageKey],
  );

  const reset = useCallback(() => {
    setWidth(defaultWidth);
    persist(defaultWidth);
  }, [defaultWidth, persist]);

  return { width, setWidth, persist, reset };
}

interface ResizeHandleProps {
  /** 'left' 表示左侧栏的右边界（向右拖增大）；'right' 表示右侧栏的左边界（向左拖增大） */
  side: 'left' | 'right';
  width: number;
  min: number;
  max: number;
  /** 动态上限（如保证中间画布保留最小宽度） */
  getMaxWidth?: () => number;
  onChange: (nextWidth: number) => void;
  onCommit: (finalWidth: number) => void;
  onReset: () => void;
  ariaLabel: string;
}

export function ResizeHandle({
  side,
  width,
  min,
  max,
  getMaxWidth,
  onChange,
  onCommit,
  onReset,
  ariaLabel,
}: ResizeHandleProps) {
  const [dragging, setDragging] = useState(false);
  const startRef = useRef<{ x: number; w: number; latest: number } | null>(null);

  useEffect(() => {
    if (!dragging) return;

    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    let rafId = 0;
    const onMove = (e: PointerEvent) => {
      const s = startRef.current;
      if (!s) return;
      const dx = e.clientX - s.x;
      const raw = side === 'left' ? s.w + dx : s.w - dx;
      const dynamicMax = getMaxWidth ? Math.min(max, getMaxWidth()) : max;
      const next = Math.round(clamp(raw, min, dynamicMax));
      if (next === s.latest) return;
      s.latest = next;
      if (!rafId) {
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          if (startRef.current) onChange(startRef.current.latest);
        });
      }
    };

    const onUp = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      const latest = startRef.current?.latest;
      startRef.current = null;
      setDragging(false);
      if (latest !== undefined) {
        onChange(latest);
        onCommit(latest);
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [dragging, side, min, max, getMaxWidth, onChange, onCommit]);

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      title="左右拖拽调整面板宽度（双击恢复默认）"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        startRef.current = { x: e.clientX, w: width, latest: width };
        setDragging(true);
      }}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        const step = e.shiftKey ? 40 : 16;
        const dir = e.key === 'ArrowRight' ? 1 : -1;
        const delta = side === 'left' ? dir * step : -dir * step;
        const dynamicMax = getMaxWidth ? Math.min(max, getMaxWidth()) : max;
        const next = Math.round(clamp(width + delta, min, dynamicMax));
        onChange(next);
        onCommit(next);
      }}
      className="group relative z-20 flex w-1.5 shrink-0 cursor-col-resize select-none items-center justify-center bg-slate-200/80 transition-colors hover:bg-indigo-400/80 focus:bg-indigo-500 focus:outline-none"
      data-dragging={dragging ? 'true' : undefined}
    >
      <div
        className={`h-8 w-0.5 rounded-full transition-all ${
          dragging ? 'h-16 bg-indigo-600' : 'bg-slate-400/70 group-hover:h-12 group-hover:bg-white'
        }`}
      />
      {dragging && <div className="pointer-events-none absolute inset-y-0 left-0 right-0 bg-indigo-500" />}
    </div>
  );
}
