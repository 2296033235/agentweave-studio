import type { LlmResolver } from '../types';
import { AiSdkAdapter } from './ai-sdk';
import { LocalCliAdapter } from './local-cli';
import { MockAdapter } from './mock';

export function createLlmResolver(opts: { tokenDelayMs: number; selfBaseUrl: string }): LlmResolver {
  const mockAdapter = new MockAdapter(opts);
  const localCliAdapter = new LocalCliAdapter();
  const aiSdkAdapter = new AiSdkAdapter();
  return (type) => {
    if (type === 'mock') return mockAdapter;
    if (type === 'local_cli') return localCliAdapter;
    return aiSdkAdapter;
  };
}

export { AiSdkAdapter, createLanguageModel, fetchProviderModels, testProviderConnection } from './ai-sdk';
export { detectLocalCliAgents, LocalCliAdapter, listLocalCliModels, testLocalCliProvider } from './local-cli';
export { MockAdapter } from './mock';
