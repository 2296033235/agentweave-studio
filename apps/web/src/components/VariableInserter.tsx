import { useMemo, useState } from 'react';
import {
  getAncestors,
  isAgentNode,
  listJsonSchemaPaths,
  makeVariable,
  parseOutputSchema,
  type Agent,
  type WorkflowGraph,
} from '@agentweave/shared';
import { Braces, ChevronDown } from 'lucide-react';

interface VariableOption {
  group: string;
  label: string;
  token: string;
  kind: 'start' | 'output' | 'json';
}

interface VariableInserterProps {
  graph: WorkflowGraph;
  nodeId: string;
  agentsById: Map<string, Agent>;
  onInsert: (token: string) => void;
}

export function VariableInserter({ graph, nodeId, agentsById, onInsert }: VariableInserterProps) {
  const [open, setOpen] = useState(false);

  const options = useMemo<VariableOption[]>(() => {
    const ancestors = getAncestors(graph, nodeId);
    const list: VariableOption[] = [];
    for (const n of graph.nodes) {
      if (!ancestors.has(n.id)) continue;
      if (n.type === 'start') {
        for (const f of n.data.fields) {
          list.push({
            group: `开始参数（${n.data.label || 'start'}）`,
            label: f.label ? `${f.label} (${f.name})` : f.name,
            token: makeVariable('start', 'start', f.name),
            kind: 'start',
          });
        }
        continue;
      }
      const groupName = `${('label' in n.data && n.data.label) || n.id}（${n.id}）`;
      list.push({
        group: groupName,
        label: '文本输出 (.output)',
        token: makeVariable(n.id, 'output'),
        kind: 'output',
      });

      if (isAgentNode(n)) {
        const base = n.data.agentId ? agentsById.get(n.data.agentId) : undefined;
        const outputMode = n.data.overrides.outputMode ?? base?.outputMode ?? 'text';
        const schemaJson = n.data.overrides.outputSchemaJson ?? base?.outputSchemaJson ?? '';
        if (outputMode === 'json') {
          const paths = listJsonSchemaPaths(parseOutputSchema(schemaJson));
          if (paths.length > 0) {
            for (const p of paths) {
              list.push({
                group: groupName,
                label: `JSON 字段 (.json.${p})`,
                token: makeVariable(n.id, 'json', p),
                kind: 'json',
              });
            }
          } else {
            list.push({
              group: groupName,
              label: 'JSON 对象 (.json)',
              token: makeVariable(n.id, 'json'),
              kind: 'json',
            });
          }
        }
      }
    }
    return list;
  }, [graph, nodeId, agentsById]);

  const grouped = useMemo(() => {
    const map = new Map<string, VariableOption[]>();
    for (const o of options) {
      const arr = map.get(o.group) ?? [];
      arr.push(o);
      map.set(o.group, arr);
    }
    return [...map.entries()];
  }, [options]);

  return (
    <div className="relative inline-block">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-1 text-xs font-medium text-indigo-700 transition hover:bg-indigo-100"
      >
        <Braces className="h-3 w-3" />
        插入上游变量
        <ChevronDown className="h-3 w-3" />
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="absolute right-0 z-40 mt-1 max-h-64 w-72 overflow-y-auto rounded-lg border border-slate-200 bg-white p-1.5 shadow-xl">
            {grouped.length === 0 ? (
              <div className="px-2.5 py-3 text-center text-xs text-slate-500">当前节点暂无可引用的上游祖先节点</div>
            ) : (
              grouped.map(([group, items]) => (
                <div key={group} className="mb-1.5 last:mb-0">
                  <div className="px-2 py-1 text-[11px] font-semibold text-slate-500">{group}</div>
                  {items.map((item) => (
                    <button
                      key={item.token}
                      type="button"
                      onClick={() => {
                        onInsert(item.token);
                        setOpen(false);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs text-slate-700 hover:bg-indigo-50 hover:text-indigo-800"
                    >
                      <span className="truncate">{item.label}</span>
                      <code className="shrink-0 rounded bg-slate-100 px-1 py-0.5 text-[10px] text-slate-600">{item.token}</code>
                    </button>
                  ))}
                </div>
              ))
            )}
          </div>
        </>
      )}
    </div>
  );
}
