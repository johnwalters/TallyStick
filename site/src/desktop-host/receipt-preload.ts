import { contextBridge, ipcRenderer } from 'electron';
contextBridge.exposeInMainWorld('receiveReceipt', (receive: (payload: unknown) => void) => {
  ipcRenderer.once('receipt', (_, payload) => receive(payload));
  ipcRenderer.send('receipt:ready');
});
contextBridge.exposeInMainWorld('sendThumbnail', (data: string) => ipcRenderer.send('receipt:thumbnail', data));
