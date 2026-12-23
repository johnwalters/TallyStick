import { BrowserWindow } from 'electron';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { DetailPrint } from '../shared/detail-print';
import type { databaseAttachments } from '../app/core/sqlite-gateway/schema-v9-migration';
import type { AttachmentStore } from './attachment-store';
import { digest } from './archive-zip';
import { checkDimensions } from './receipt-viewer';

const previews = new WeakMap<BrowserWindow, { ready: boolean }>();

export function printDetailWindow(win: BrowserWindow) {
  const state = previews.get(win);
  if (!state) return false;
  if (state.ready) win.webContents.print({ landscape: true, pageSize: 'Letter', printBackground: true, margins: { marginType: 'none' } });
  return true;
}

export function detailPdf(win: BrowserWindow) {
  return win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true,
    margins: { top: 0, bottom: 0, left: 0, right: 0 } });
}

export async function openDetailPreview(parent: BrowserWindow, report: DetailPrint,
  graph: ReturnType<typeof databaseAttachments>, store?: AttachmentStore) {
  const selected = new Set(report.rows.map(row => row.transactionId));
  const documents = new Map(graph.documents.map(doc => [doc.id, doc]));
  const links = graph.links.filter(link => selected.has(link.transactionId))
    .sort((a, b) => a.displayOrder - b.displayOrder)
    .map(({ transactionId, documentId: id }) => {
      const doc = documents.get(id);
      return { transactionId, id, name: doc?.provider === 'web' ? 'Web link' : doc?.originalName || 'Attachment' };
    });
  const allowed = new Set(links.map(link => link.id));
  const win = new BrowserWindow({ parent, width: 1150, height: 900, webPreferences: {
    sandbox: true, contextIsolation: true, nodeIntegration: false, preload: join(__dirname, 'detail-preload.js'),
  } });
  const contents = win.webContents;
  const state = { ready: false };
  previews.set(win, state);
  contents.ipc.on('detail:ready', () => { state.ready = true; });
  contents.ipc.on('detail:print', () => printDetailWindow(win));
  contents.on('did-start-loading', () => { state.ready = false; });
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', event => event.preventDefault());
  contents.ipc.handle('detail:read', () => ({ ...report, links }));
  contents.ipc.handle('detail:receipt', async (_, id: string) => {
    if (!store || !allowed.has(id)) return { error: 'Unavailable' };
    try {
      const { file, info } = await store.resolve(store.session, id);
      if (!file || !info) return { error: 'Link only' };
      if (info.extension === 'xlsx') return { error: 'Spreadsheet not shown' };
      const bytes = await fs.readFile(file);
      if (digest(bytes) !== info.sha256) return { error: 'File changed' };
      return { bytes, hash: info.sha256, mediaType: info.mediaType, resizeWidth: checkDimensions(bytes, info.mediaType) };
    } catch { return { error: 'File missing, changed or unreadable' }; }
  });
  try { await win.loadFile(join(__dirname, '..', 'tallystick', 'browser', 'viewer', 'detail.html')); }
  catch (error) { if (!win.isDestroyed()) win.destroy(); throw error; }
}
