/**
 * 上下游变量模板协议：
 *   {{start.<fieldName>}}         引用开始节点输入
 *   {{<nodeId>.output}}           引用上游节点最终文本输出
 *   {{<nodeId>.json.<dot.path>}}  引用上游 JSON 节点的嵌套字段
 */

export type TemplateRef =
  | { kind: 'start'; raw: string; field: string }
  | { kind: 'output'; raw: string; nodeId: string }
  | { kind: 'json'; raw: string; nodeId: string; path: string[] }
  | { kind: 'invalid'; raw: string; reason: string };

const VAR_RE = /\{\{\s*([^{}]*?)\s*\}\}/g;
const SEGMENT_RE = /^[A-Za-z0-9_\-]+$/;
const ID_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function parseRefExpression(expr: string): TemplateRef {
  const raw = expr.trim();
  if (!raw) return { kind: 'invalid', raw, reason: '空变量' };
  const parts = raw.split('.');
  const head = parts[0] ?? '';
  if (!ID_RE.test(head)) return { kind: 'invalid', raw, reason: `非法节点标识 "${head}"` };
  if (head === 'start') {
    if (parts.length !== 2 || !parts[1] || !ID_RE.test(parts[1])) {
      return { kind: 'invalid', raw, reason: '开始节点变量格式应为 start.<字段名>' };
    }
    return { kind: 'start', raw, field: parts[1] };
  }
  const second = parts[1];
  if (second === 'output' && parts.length === 2) return { kind: 'output', raw, nodeId: head };
  if (second === 'json') {
    const path = parts.slice(2);
    if (path.some((p) => !SEGMENT_RE.test(p))) {
      return { kind: 'invalid', raw, reason: 'JSON 路径格式非法' };
    }
    return { kind: 'json', raw, nodeId: head, path };
  }
  return { kind: 'invalid', raw, reason: '变量格式应为 <节点ID>.output 或 <节点ID>.json.<路径>' };
}

/** 提取模板中的全部变量引用（按出现顺序，可能重复） */
export function extractTemplateRefs(template: string): TemplateRef[] {
  const refs: TemplateRef[] = [];
  if (!template) return refs;
  for (const m of template.matchAll(VAR_RE)) {
    refs.push(parseRefExpression(m[1] ?? ''));
  }
  return refs;
}

/** 引用指向的节点 ID（start 变量返回 'start' 关键字） */
export function refNodeId(ref: TemplateRef): string | null {
  switch (ref.kind) {
    case 'start':
      return 'start';
    case 'output':
    case 'json':
      return ref.nodeId;
    default:
      return null;
  }
}

export interface TemplateNodeValue {
  output?: string;
  json?: unknown;
  skipped?: boolean;
}

export interface TemplateContext {
  start: Record<string, unknown>;
  nodes: Record<string, TemplateNodeValue | undefined>;
}

export function getByPath(value: unknown, path: string[]): unknown {
  let cur: unknown = value;
  for (const seg of path) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) {
      const idx = Number(seg);
      if (!Number.isInteger(idx)) return undefined;
      cur = cur[idx];
    } else if (typeof cur === 'object') {
      cur = (cur as Record<string, unknown>)[seg];
    } else {
      return undefined;
    }
  }
  return cur;
}

export function stringifyValue(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return String(v);
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

/** 解析单个引用的原始值（不存在或被跳过时返回 undefined） */
export function resolveRef(ref: TemplateRef, ctx: TemplateContext): unknown {
  switch (ref.kind) {
    case 'start':
      return ctx.start[ref.field];
    case 'output': {
      const n = ctx.nodes[ref.nodeId];
      if (!n || n.skipped) return undefined;
      return n.output;
    }
    case 'json': {
      const n = ctx.nodes[ref.nodeId];
      if (!n || n.skipped) return undefined;
      return ref.path.length === 0 ? n.json : getByPath(n.json, ref.path);
    }
    default:
      return undefined;
  }
}

/** 渲染模板；未知 / 被跳过 / 不存在的变量安全降级为空字符串 */
export function renderTemplate(template: string, ctx: TemplateContext): string {
  if (!template) return '';
  return template.replace(VAR_RE, (_m, expr: string) => stringifyValue(resolveRef(parseRefExpression(expr), ctx)));
}

/** 生成变量占位符文本 */
export function makeVariable(nodeId: string, kind: 'output' | 'json' | 'start', pathOrField?: string): string {
  if (kind === 'start') return `{{start.${pathOrField ?? ''}}}`;
  if (kind === 'output') return `{{${nodeId}.output}}`;
  return `{{${nodeId}.json${pathOrField ? '.' + pathOrField : ''}}}`;
}
