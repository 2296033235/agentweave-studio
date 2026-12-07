import { z } from 'zod';

/**
 * JSON Schema（常用子集）→ Zod 校验器转换。
 * 支持：type(string/number/integer/boolean/null/array/object 及数组联合)、enum、const、
 * properties、required、items、minLength/maxLength、minimum/maximum、minItems/maxItems。
 * 未声明 additionalProperties: false 时对象保持宽松（允许额外字段）。
 */
export type JsonSchemaLike = Record<string, unknown>;

function isObj(v: unknown): v is JsonSchemaLike {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function parseOutputSchema(json: string): JsonSchemaLike | null {
  if (!json || !json.trim()) return null;
  try {
    const v: unknown = JSON.parse(json);
    return isObj(v) ? v : null;
  } catch {
    return null;
  }
}

function literalUnion(values: unknown[]): z.ZodType {
  const lits = values
    .filter((v): v is string | number | boolean | null => v === null || ['string', 'number', 'boolean'].includes(typeof v))
    .map((v) => z.literal(v as string | number | boolean | null));
  if (lits.length === 0) return z.never();
  if (lits.length === 1) return lits[0]!;
  return z.union(lits as unknown as [z.ZodType, z.ZodType, ...z.ZodType[]]);
}

function forType(type: string, s: JsonSchemaLike, depth: number): z.ZodType {
  switch (type) {
    case 'string': {
      let t = z.string();
      if (typeof s.minLength === 'number') t = t.min(s.minLength);
      if (typeof s.maxLength === 'number') t = t.max(s.maxLength);
      return t;
    }
    case 'number':
    case 'integer': {
      let t = type === 'integer' ? z.number().int() : z.number();
      if (typeof s.minimum === 'number') t = t.min(s.minimum);
      if (typeof s.maximum === 'number') t = t.max(s.maximum);
      return t;
    }
    case 'boolean':
      return z.boolean();
    case 'null':
      return z.null();
    case 'array': {
      let t = z.array(isObj(s.items) ? jsonSchemaToZod(s.items, depth + 1) : z.unknown());
      if (typeof s.minItems === 'number') t = t.min(s.minItems);
      if (typeof s.maxItems === 'number') t = t.max(s.maxItems);
      return t;
    }
    case 'object': {
      const props = isObj(s.properties) ? s.properties : {};
      const required = Array.isArray(s.required) ? s.required.filter((r): r is string => typeof r === 'string') : [];
      const shape: Record<string, z.ZodType> = {};
      for (const [key, sub] of Object.entries(props)) {
        const zt = isObj(sub) ? jsonSchemaToZod(sub, depth + 1) : z.unknown();
        shape[key] = required.includes(key) ? zt : zt.optional();
      }
      return s.additionalProperties === false ? z.strictObject(shape) : z.looseObject(shape);
    }
    default:
      return z.unknown();
  }
}

export function jsonSchemaToZod(schema: JsonSchemaLike, depth = 0): z.ZodType {
  if (depth > 12) return z.unknown();
  if (Array.isArray(schema.enum)) return literalUnion(schema.enum);
  if ('const' in schema) return literalUnion([schema.const]);
  const type = schema.type;
  if (typeof type === 'string') return forType(type, schema, depth);
  if (Array.isArray(type)) {
    const members = type.filter((t): t is string => typeof t === 'string').map((t) => forType(t, schema, depth));
    if (members.length === 0) return z.unknown();
    if (members.length === 1) return members[0]!;
    return z.union(members as unknown as [z.ZodType, z.ZodType, ...z.ZodType[]]);
  }
  if (isObj(schema.properties)) return forType('object', schema, depth);
  return z.unknown();
}

/** 用 Zod 校验模型结构化输出；返回错误信息或 null */
export function validateWithJsonSchema(value: unknown, schema: JsonSchemaLike | null): { ok: true; value: unknown } | { ok: false; error: string } {
  if (!schema) return { ok: true, value };
  const res = jsonSchemaToZod(schema).safeParse(value);
  if (res.success) return { ok: true, value: res.data };
  return {
    ok: false,
    error: res.error.issues.map((i) => `${i.path.length ? i.path.join('.') : '(root)'}: ${i.message}`).join('; '),
  };
}

/** 列出 JSON Schema 中可引用的字段路径（用于可视化变量插入器） */
export function listJsonSchemaPaths(schema: JsonSchemaLike | null, maxDepth = 3): string[] {
  const out: string[] = [];
  const walk = (s: JsonSchemaLike, prefix: string, depth: number) => {
    if (depth > maxDepth) return;
    const props = isObj(s.properties) ? s.properties : null;
    if (!props) return;
    for (const [k, sub] of Object.entries(props)) {
      const p = prefix ? `${prefix}.${k}` : k;
      out.push(p);
      if (isObj(sub)) walk(sub, p, depth + 1);
    }
  };
  if (schema) walk(schema, '', 1);
  return out;
}

/** 从模型文本中提取 JSON（兼容 ```json 代码块与前后多余文字） */
export function extractJsonFromText(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const trimmed = text.trim();
  const candidates: string[] = [];
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fence?.[1]) candidates.push(fence[1].trim());
  candidates.push(trimmed);
  const firstObj = trimmed.indexOf('{');
  const lastObj = trimmed.lastIndexOf('}');
  if (firstObj >= 0 && lastObj > firstObj) candidates.push(trimmed.slice(firstObj, lastObj + 1));
  const firstArr = trimmed.indexOf('[');
  const lastArr = trimmed.lastIndexOf(']');
  if (firstArr >= 0 && lastArr > firstArr) candidates.push(trimmed.slice(firstArr, lastArr + 1));
  for (const c of candidates) {
    try {
      return { ok: true, value: JSON.parse(c) as unknown };
    } catch {
      /* try next */
    }
  }
  return { ok: false, error: '模型输出不是合法 JSON' };
}
