import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('detail', {
  ready: () => ipcRenderer.send('detail:ready'),
  print: () => ipcRenderer.send('detail:print'),
  read: () => ipcRenderer.invoke('detail:read'),
  receipt: (id: string) => ipcRenderer.invoke('detail:receipt', id),
});
