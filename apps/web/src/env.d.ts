/// <reference types="vite/client" />

interface AgentWeaveDesktopBridge {
  readonly isDesktop: true;
  pickDirectory(defaultPath?: string): Promise<string | null>;
  openPath(dirPath: string): Promise<{ ok: boolean; error?: string }>;
}

interface Window {
  agentweaveDesktop?: AgentWeaveDesktopBridge;
}
