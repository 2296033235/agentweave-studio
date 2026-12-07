import type { ToolRegistry } from '../types';
import { fsReadTool, fsWriteTool } from './fs-tools';
import { httpRequestTool } from './http-tool';
import { webSearchTool } from './web-search';

export function createToolRegistry(overrides: Partial<ToolRegistry> = {}): ToolRegistry {
  return {
    web_search: webSearchTool,
    http_request: httpRequestTool,
    fs_read: fsReadTool,
    fs_write: fsWriteTool,
    ...overrides,
  };
}

export { fsReadTool, fsWriteTool, resolveSandboxPath } from './fs-tools';
export { httpRequestTool } from './http-tool';
export { webSearchTool, mockSearchResults } from './web-search';
