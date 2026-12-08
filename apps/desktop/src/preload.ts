import { contextBridge, ipcRenderer } from 'electron';

export interface AgentWeaveDesktopBridge {
  readonly isDesktop: true;
  pickDirectory(defaultPath?: string): Promise<string | null>;
  openPath(dirPath: string): Promise<{ ok: boolean; error?: string }>;
}

const bridge: AgentWeaveDesktopBridge = {
  isDesktop: true,
  pickDirectory: (defaultPath?: string) => ipcRenderer.invoke('aw:pick-directory', defaultPath),
  openPath: (dirPath: string) => ipcRenderer.invoke('aw:open-path', dirPath),
};

contextBridge.exposeInMainWorld('agentweaveDesktop', bridge);
