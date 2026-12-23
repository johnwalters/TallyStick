import { contextBridge, ipcRenderer } from 'electron';
import { LocalAccountingBridge } from './bridge/local-bridge.types';

type SyncWriteResult = { ok: true } | { ok: false; error: string };

const documents = (action: string, ...args: string[]) => ipcRenderer.invoke('documents', action, ...args);
const bridge: LocalAccountingBridge = {
  attachments: {
    session: '',
    pickImportPath: folder => documents(folder ? 'folder' : 'file'),
    prepareManual: (session,tokens) => documents('manual',session,JSON.stringify(tokens)),
    release: tokens => documents('release',JSON.stringify(tokens)),
    prepareBatch: (session, entries) => documents('batch', session, JSON.stringify(entries)),
    chooseFiles: () => documents('choose'),
    web: url => documents('web', url),
    copy: id => documents('copy', id),
    thumbnail: id => documents('thumbnail', id),
    view: (id, action) => documents('view', id, action),
    verify: (session, id) => documents('verify', session, id),
    prepare: (session, token, mode) => documents('prepare', session, token, mode),
    finish: (session, op) => documents('finish', session, op),
    start: () => documents('session'),
  },
  chooseAndReadFile: () => ipcRenderer.invoke('file:choose-and-read'),
  sqlite: {
    open: (databasePath?: string) => ipcRenderer.invoke('sqlite:open', databasePath),
    execute: (sql, params = []) => ipcRenderer.invoke('sqlite:execute', sql, params),
    export: (databasePath: string) => ipcRenderer.invoke('sqlite:export', databasePath),
    readSync: () => ipcRenderer.sendSync('sqlite:read-sync') as Uint8Array | undefined,
    writeSync: (bytes: Uint8Array) => {
      const result = ipcRenderer.sendSync('sqlite:write-sync', bytes) as SyncWriteResult;
      if (!result.ok) throw new Error(result.error);
    },
    close: () => ipcRenderer.invoke('sqlite:close'),
  },
  databaseLifecycle: {
    exportExpenses: input => ipcRenderer.invoke('expenses:export',input),
    createBook: input => ipcRenderer.invoke('database-lifecycle:create-book', input),
    getLocations: () => ipcRenderer.invoke('database-lifecycle:get-locations'),
    chooseBackupDirectory: () => ipcRenderer.invoke('database-lifecycle:choose-backup-directory'),
    cancelArchive: () => ipcRenderer.send('archive:cancel'),
    onArchiveProgress: handler => {
      const listener = (_: Electron.IpcRendererEvent, text: string) => handler(text);
      ipcRenderer.on('archive:progress', listener);
      return () => ipcRenderer.removeListener('archive:progress', listener);
    },
    backupNow: () => ipcRenderer.invoke('database-lifecycle:backup-now'),
    selectDatabase: recent => ipcRenderer.invoke('database-lifecycle:select', recent),
    relocateCurrentDatabase: () => ipcRenderer.invoke('database-lifecycle:relocate'),
    restoreDatabaseBackup: () => ipcRenderer.invoke('database-lifecycle:restore'),
  },
  reportFiles: {
    save: (suggestedFileName, bytes, fileType, reportTitle) => ipcRenderer.invoke('report-file:save', suggestedFileName, bytes, fileType, reportTitle),
  },
  reportPreview: {
    detail: report => ipcRenderer.invoke('report-preview:detail', report),
    open: (title, html) => ipcRenderer.invoke('report-preview:open', title, html),
    onPrintRequested: listener => {
      const handler = () => listener();
      ipcRenderer.on('report-preview:request-open', handler);
      return () => ipcRenderer.removeListener('report-preview:request-open', handler);
    },
  },
};

contextBridge.exposeInMainWorld('localAccounting', bridge);
