import { contextBridge, ipcRenderer } from 'electron';
import type { AgyCliStatus, QuotaSnapshot, ViewRequestPayload, WidgetApi, WidgetSettings } from './shared/types';

const api: WidgetApi = {
  getSnapshot: () => ipcRenderer.invoke('quota:get'),
  refresh: () => ipcRenderer.invoke('quota:refresh'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  setView: (mode) => ipcRenderer.invoke('view:set', mode),
  minimize: () => ipcRenderer.invoke('window:minimize'),
  hide: () => ipcRenderer.invoke('window:hide'),
  quit: () => ipcRenderer.invoke('app:quit'),
  dock: () => ipcRenderer.invoke('window:dock'),
  moveDocked: (payload) => ipcRenderer.send('window:move-docked', payload),
  showContextMenu: (view) => ipcRenderer.invoke('window:show-context-menu', view),
  resizeCompact: (width: number, persist = false, mode: 'scale' | 'horizontal' = 'scale') =>
    ipcRenderer.invoke('window:resize-compact', width, persist, mode),
  getDeepSeekKeyStatus: () => ipcRenderer.invoke('deepseek:key:status'),
  setDeepSeekApiKey: (key: string) => ipcRenderer.invoke('deepseek:key:set', key),
  clearDeepSeekApiKey: () => ipcRenderer.invoke('deepseek:key:clear'),
  getAgyCliStatus: (): Promise<AgyCliStatus> => ipcRenderer.invoke('agy:cli:status'),
  setAgyCliPath: (cliPath: string): Promise<AgyCliStatus> => ipcRenderer.invoke('agy:cli:set-path', cliPath),
  onSnapshot: (callback: (snapshot: QuotaSnapshot) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, snapshot: QuotaSnapshot) => callback(snapshot);
    ipcRenderer.on('quota:update', listener);
    return () => ipcRenderer.removeListener('quota:update', listener);
  },
  onSettings: (callback: (settings: WidgetSettings) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, settings: WidgetSettings) => callback(settings);
    ipcRenderer.on('settings:update', listener);
    return () => ipcRenderer.removeListener('settings:update', listener);
  },
  onViewRequest: (callback: (payload: ViewRequestPayload) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: ViewRequestPayload) => callback(payload);
    ipcRenderer.on('view:request', listener);
    return () => ipcRenderer.removeListener('view:request', listener);
  },
};

contextBridge.exposeInMainWorld('codexQuota', api);
