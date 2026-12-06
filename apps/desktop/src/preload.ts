import { contextBridge, ipcRenderer } from 'electron';
import type { Intent, ViewState } from '@maclab/core';

contextBridge.exposeInMainWorld('maclab', {
  subscribe(cb: (v: ViewState) => void): () => void {
    const h = (_e: unknown, v: ViewState) => cb(v);
    ipcRenderer.on('maclab:view', h);
    void ipcRenderer.invoke('maclab:view').then(cb);
    return () => ipcRenderer.removeListener('maclab:view', h);
  },
  dispatch: (i: Intent) => ipcRenderer.invoke('maclab:dispatch', i),
});
