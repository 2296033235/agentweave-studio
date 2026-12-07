import { useEffect, useMemo, useState } from 'react';
import type { ProviderModelItem, ProviderModelsInput } from '@agentweave/shared';
import { Check, ChevronDown, ChevronUp, Loader2, RefreshCw, Search, XCircle } from 'lucide-react';
import { api } from '../api';

interface ModelPickerFieldProps {
  value: string;
  onChange: (modelId: string) => void;
  placeholder?: string;
  /** 构造调用 /api/providers/models 的请求参数；返回 null 表示当前未选择提供方 */
  getFetchInput: () => ProviderModelsInput | null;
  /** 当依赖（如 providerId / type / baseUrl）变化时清空已拉取的列表 */
  resetKey?: string;
  compact?: boolean;
}

export function ModelPickerField({
  value,
  onChange,
  placeholder = '如 gpt-4o-mini / gemini-2.5-flash / qwen2.5:7b',
  getFetchInput,
  resetKey = '',
  compact = false,
}: ModelPickerFieldProps) {
  const [loading, setLoading] = useState(false);
  const [models, setModels] = useState<ProviderModelItem[]>([]);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setModels([]);
    setOpen(false);
    setSearch('');
    setStatus(null);
  }, [resetKey]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return models;
    return models.filter(
      (m) => m.id.toLowerCase().includes(q) || (m.label ? m.label.toLowerCase().includes(q) : false),
    );
  }, [models, search]);

  const handleFetch = async () => {
    const input = getFetchInput();
    if (!input) {
      setStatus({ ok: false, text: '请先选择或配置模型提供方' });
      return;
    }
    setLoading(true);
    setStatus(null);
    try {
      const res = await api.fetchProviderModels(input);
      if (res.ok) {
        setModels(res.models);
        setOpen(true);
        setSearch('');
        setStatus({ ok: true, text: `${res.message}（${res.latencyMs}ms）` });
      } else {
        setModels([]);
        setOpen(false);
        setStatus({ ok: false, text: res.message });
      }
    } catch (err) {
      setModels([]);
      setOpen(false);
      setStatus({ ok: false, text: err instanceof Error ? err.message : '获取模型列表失败' });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-stretch gap-1.5">
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="min-w-0 flex-1 rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-xs focus:border-indigo-500 focus:outline-none"
        />
        <button
          type="button"
          onClick={() => void handleFetch()}
          disabled={loading}
          title="从上游 URL 拉取可用模型列表"
          className={`inline-flex shrink-0 items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 font-medium text-indigo-700 transition hover:bg-indigo-100 disabled:opacity-50 ${
            compact ? 'px-2 py-1 text-[11px]' : 'px-2.5 py-1.5 text-xs'
          }`}
        >
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
          {loading ? '获取中...' : '获取模型'}
        </button>
        {models.length > 0 && (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            title={open ? '收起模型列表' : '展开已获取的模型列表'}
            className="inline-flex shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white px-2 text-slate-600 hover:bg-slate-50"
          >
            {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        )}
      </div>

      {status && !status.ok && (
        <div className="flex items-start gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700">
          <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="break-all">{status.text}</span>
        </div>
      )}

      {status?.ok && !open && models.length > 0 && (
        <div className="flex items-center justify-between text-[11px] text-emerald-700">
          <span>{status.text}</span>
          <button type="button" onClick={() => setOpen(true)} className="font-medium text-indigo-600 hover:underline">
            展开选择
          </button>
        </div>
      )}

      {open && models.length > 0 && (
        <div className="rounded-lg border border-indigo-200 bg-slate-50/80 p-2 shadow-xs">
          <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
            <span className="font-medium text-emerald-700">{status?.text ?? `共 ${models.length} 个模型`}</span>
            <button type="button" onClick={() => setOpen(false)} className="text-slate-400 hover:text-slate-700">
              收起
            </button>
          </div>
          {models.length > 6 && (
            <div className="relative mb-1.5">
              <Search className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="筛选模型名称..."
                className="w-full rounded-md border border-slate-200 bg-white py-1 pr-2 pl-6.5 text-xs focus:border-indigo-400 focus:outline-none"
              />
            </div>
          )}
          <div className="max-h-44 space-y-0.5 overflow-y-auto rounded-md border border-slate-200 bg-white p-1">
            {filtered.length === 0 ? (
              <div className="py-3 text-center text-[11px] text-slate-400">没有匹配的模型</div>
            ) : (
              filtered.map((m) => {
                const selected = value.trim() === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      onChange(m.id);
                      setOpen(false);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-xs transition ${
                      selected ? 'bg-indigo-50 font-semibold text-indigo-700' : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <div className="min-w-0 truncate">
                      <span className="font-mono">{m.id}</span>
                      {m.label && m.label !== m.id && <span className="ml-1.5 text-[10px] font-normal text-slate-400">{m.label}</span>}
                    </div>
                    {selected && <Check className="h-3.5 w-3.5 shrink-0 text-indigo-600" />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
