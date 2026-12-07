import type { LlmResolver } from '../types';
import { AiSdkAdapter } from './ai-sdk';
import { MockAdapter } from './mock';

export function createLlmResolver(opts: { tokenDelayMs: number; selfBaseUrl: string }): LlmResolver {
  const mockAdapter = new MockAdapter(opts);
  const aiSdkAdapter = new AiSdkAdapter();
  return (type) => (type === 'mock' ? mockAdapter : aiSdkAdapter);
}

export { AiSdkAdapter, createLanguageModel, fetchProviderModels, testProviderConnection } from './ai-sdk';
export { MockAdapter } from './mock';
