import { z } from 'zod';
import { ToolError, errorMessage, type ToolDefinition } from '../types';

export const HTTP_TIMEOUT_MS = 15_000;
export const HTTP_MAX_BYTES = 1024 * 1024;
export const HTTP_MAX_CHARS = 12_000;

async function readLimited(res: Response, maxBytes: number): Promise<{ text: string; bytes: number; hitLimit: boolean }> {
  if (!res.body) return { text: '', bytes: 0, hitLimit: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  let hitLimit = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (bytes + value.byteLength > maxBytes) {
      chunks.push(value.subarray(0, maxBytes - bytes));
      bytes = maxBytes;
      hitLimit = true;
      await reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(value);
    bytes += value.byteLength;
  }
  return { text: new TextDecoder('utf-8', { fatal: false }).decode(Buffer.concat(chunks)), bytes, hitLimit };
}

export const httpRequestInputSchema = z.object({
  url: z.string().min(1).max(4000).describe('完整的 http:// 或 https:// 地址'),
  method: z.enum(['GET', 'POST', 'PUT']).default('GET'),
  headers: z.record(z.string(), z.string().max(4000)).optional().describe('自定义请求头'),
  body: z.string().max(200_000).optional().describe('请求体（POST / PUT）'),
});

export async function performHttpRequest(input: z.infer<typeof httpRequestInputSchema>, signal: AbortSignal) {
  let url: URL;
  try {
    url = new URL(input.url);
  } catch {
    throw new ToolError(`URL 格式非法：${input.url}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ToolError(`仅允许 http:// 与 https:// 协议，已拒绝：${url.protocol}`);
  }
  const timeout = AbortSignal.timeout(HTTP_TIMEOUT_MS);
  const combined = AbortSignal.any([signal, timeout]);
  let res: Response;
  try {
    res = await fetch(url, {
      method: input.method,
      headers: input.headers,
      body: input.method === 'GET' ? undefined : input.body,
      signal: combined,
      redirect: 'follow',
    });
  } catch (e) {
    if (signal.aborted) throw e;
    if (timeout.aborted) throw new ToolError(`HTTP 请求超时（${HTTP_TIMEOUT_MS / 1000}s）：${url.href}`);
    throw new ToolError(`HTTP 请求失败：${errorMessage(e)}`);
  }
  const { text, bytes, hitLimit } = await readLimited(res, HTTP_MAX_BYTES).catch((e: unknown) => {
    if (signal.aborted) throw e;
    throw new ToolError(`读取响应失败：${errorMessage(e)}`);
  });
  const truncated = hitLimit || text.length > HTTP_MAX_CHARS;
  const body = text.length > HTTP_MAX_CHARS ? `${text.slice(0, HTTP_MAX_CHARS)}\n…[响应正文已截断，原始长度 ${text.length} 字符]` : text;
  return {
    url: url.href,
    status: res.status,
    statusText: res.statusText,
    contentType: res.headers.get('content-type') ?? '',
    bytesRead: bytes,
    truncated,
    body,
  };
}

export const httpRequestTool: ToolDefinition<z.infer<typeof httpRequestInputSchema>> = {
  name: 'http_request',
  description: '发起 HTTP 请求（GET/POST/PUT），仅支持 http/https，15 秒超时，响应最多读取 1MB 且正文截断至 12000 字符。',
  inputSchema: httpRequestInputSchema,
  execute: (input, ctx) => {
    let targetUrl = input.url;
    // 兼容桌面端动态端口：指向本机 /api/mock/ 的地址自动对齐到当前运行实例端口
    if (targetUrl.startsWith('/api/mock/')) {
      targetUrl = `${ctx.selfBaseUrl}${targetUrl}`;
    } else if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/api\/mock\//i.test(targetUrl)) {
      try {
        const parsed = new URL(targetUrl);
        targetUrl = `${ctx.selfBaseUrl}${parsed.pathname}${parsed.search}`;
      } catch {
        /* keep original */
      }
    }
    return performHttpRequest({ ...input, url: targetUrl }, ctx.signal);
  },
};
