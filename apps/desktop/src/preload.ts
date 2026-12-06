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
  dev: {
    info: () => ipcRenderer.invoke('maclab:dev'),
    setFact: (key: string, value: unknown) => ipcRenderer.invoke('maclab:setFact', key, value),
    setScenario: (name: string) => ipcRenderer.invoke('maclab:scenario', name),
    onFacts(cb: (facts: Record<string, unknown>) => void): () => void {
      const h = (_e: unknown, f: Record<string, unknown>) => cb(f);
      ipcRenderer.on('maclab:facts', h);
      return () => ipcRenderer.removeListener('maclab:facts', h);
    },
  },
});
