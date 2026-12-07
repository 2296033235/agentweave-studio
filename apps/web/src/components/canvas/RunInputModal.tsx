import { useEffect, useState, type FormEvent } from 'react';
import type { StartField } from '@agentweave/shared';
import { Play } from 'lucide-react';
import { Modal } from '../Modal';

interface RunInputModalProps {
  open: boolean;
  workflowName: string;
  fields: StartField[];
  submitting: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (values: Record<string, string>) => void;
}

export function RunInputModal({
  open,
  workflowName,
  fields,
  submitting,
  error,
  onClose,
  onSubmit,
}: RunInputModalProps) {
  const [values, setValues] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    const init: Record<string, string> = {};
    for (const f of fields) init[f.name] = f.defaultValue ?? '';
    setValues(init);
  }, [open, fields]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit(values);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="运行工作流"
      subtitle={workflowName}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            取消
          </button>
          <button
            type="submit"
            form="aw-run-input-form"
            disabled={submitting}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5 fill-current" />
            {submitting ? '启动中...' : '立即运行'}
          </button>
        </>
      }
    >
      <form id="aw-run-input-form" onSubmit={handleSubmit} className="space-y-3.5">
        {error && <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}</div>}

        {fields.length === 0 ? (
          <p className="text-xs text-slate-600">当前工作流的开始节点没有定义输入参数，可直接启动运行。</p>
        ) : (
          fields.map((f) => (
            <label key={f.name} className="block">
              <span className="text-xs font-medium text-slate-700">
                {f.label || f.name}
                {f.required && <span className="ml-0.5 text-rose-500">*</span>}
                <code className="ml-1.5 text-[10px] font-normal text-slate-400">{f.name}</code>
              </span>
              {f.multiline ? (
                <textarea
                  rows={4}
                  required={f.required}
                  value={values[f.name] ?? ''}
                  onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs leading-relaxed focus:border-indigo-500 focus:outline-none"
                />
              ) : (
                <input
                  type="text"
                  required={f.required}
                  value={values[f.name] ?? ''}
                  onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
                />
              )}
            </label>
          ))
        )}
      </form>
    </Modal>
  );
}
