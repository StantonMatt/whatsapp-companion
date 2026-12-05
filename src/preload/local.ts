import { contextBridge, ipcRenderer } from 'electron';
import { panelSchema } from '../shared/model';
import { StatusCache } from '../core/status';
import type { DesktopAPI, StatusUpdate } from '../shared/model';
const api: DesktopAPI = {
  voiceRecording: request => ipcRenderer.invoke('companion:voice-recording', request),
  voiceChunk: request => { if (request.bytes.byteLength > 1024*1024) return Promise.resolve({ok:false,error:'Recording chunk too large.'}); return ipcRenderer.invoke('companion:voice-chunk', request); },
  scheduleFile: async (file, nonce) => { if (file.size > 100 * 1024 * 1024) return { ok: false, error: 'Choose one file up to 100 MB.' }; return ipcRenderer.invoke('companion:schedule-file', { bytes: new Uint8Array(await file.arrayBuffer()), name: file.name, mime: file.type || 'application/octet-stream', nonce }); },
  subscribePanelNavigation: fn => {
    const listener = (_event: Electron.IpcRendererEvent, raw: unknown) => {
      const panel = panelSchema.safeParse(raw);
      if (panel.success) fn(panel.data);
    };
    ipcRenderer.on('companion:panel-navigation', listener);
    return () => ipcRenderer.removeListener('companion:panel-navigation', listener);
  },
  shieldReady: (nonce, reducedMotion) => ipcRenderer.invoke('companion:shield-ready', { nonce, reducedMotion }),
  shieldFaded: nonce => ipcRenderer.invoke('companion:shield-faded', nonce),
  status: async () => {
    const initial = new StatusCache().accept(await ipcRenderer.invoke('companion:status'));
    if (!initial) throw new Error('Incomplete controls status.');
    return initial;
  },
  models: (provider, refresh = false) => ipcRenderer.invoke('companion:models', provider, refresh),
  action: action => ipcRenderer.invoke('companion:action', action),
  subscribe: fn => {
    const listener = (_event: Electron.IpcRendererEvent, update: StatusUpdate) => fn(update);
    ipcRenderer.on('companion:status', listener);
    ipcRenderer.send('companion:subscribe');
    return () => { ipcRenderer.removeListener('companion:status', listener); };
  }
};
contextBridge.exposeInMainWorld('companion', api);
