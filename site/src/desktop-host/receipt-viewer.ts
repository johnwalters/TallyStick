import { BrowserWindow, dialog, shell } from 'electron';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { digest } from './archive-zip';
import { temporary } from './book-archive';
import { WebAttachmentProvider } from './attachment-providers';
import { inspectFile } from './attachment-files';
import { AttachmentStore } from './attachment-store';

let viewer: BrowserWindow | undefined;
let thumbnailWindow: BrowserWindow | undefined;
export function closeReceipt() {
  thumbnailWindow?.destroy();
  viewer?.destroy();
  viewer = undefined;
}

export function checkDimensions(data: Buffer, type: string) {
  if (type === 'application/pdf') return;
  let width = 0, height = 0;
  if (type === 'image/png' && data.length >= 24) {
    width = data.readUInt32BE(16);
    height = data.readUInt32BE(20);
  }
  if (type === 'image/jpeg') {
    for (let i = 2; i + 9 < data.length && data[i] === 255;) {
      const marker = data[i+1];
      if ([192,193,194].includes(marker)) {
        height = data.readUInt16BE(i+5);
        width = data.readUInt16BE(i+7);
        break;
      }
      i += 2 + data.readUInt16BE(i+2);
    }
  }
  if (!width || !height) throw new Error('Cannot read the image dimensions. Try Open externally.');
  // Admit full-resolution phone photos but bound both the input and the preview bitmap.
  const pixels = width * height;
  if (pixels > 50_000_000 || Math.max(width, height) > 16384) {
    throw new Error(`This image is ${width} × ${height} pixels. Preview supports up to 50 megapixels and 16,384 pixels per side. Choose Open externally to view the original.`);
  }
  const scale = Math.min(1, Math.sqrt(16_000_000 / pixels), 8192 / Math.max(width, height));
  return scale < 1 ? Math.max(1, Math.floor(width * scale)) : undefined;
}

async function receiptWindow(file: string, info: Awaited<ReturnType<typeof inspectFile>>, parent: BrowserWindow, thumbnail: boolean) {
  if (info.extension === 'xlsx') throw new Error('Choose Open externally for spreadsheets.');
  const bytes = await fs.readFile(file);
  if (digest(bytes) !== info.sha256) throw new Error('The document changed. Select it again.');
  const resizeWidth = checkDimensions(bytes, info.mediaType);
  if (parent.isDestroyed()) throw new Error('Book closed.');
  if (thumbnail) thumbnailWindow?.destroy();
  else viewer?.destroy();
  const win = new BrowserWindow({ parent, show: !thumbnail, width: 940, height: 850, webPreferences: {
    sandbox: true, contextIsolation: true, nodeIntegration: false, preload: join(__dirname, 'receipt-preload.js'),
  } });
  if (thumbnail) thumbnailWindow = win;
  else viewer = win;
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.ipc.once('receipt:ready', event => event.sender.send('receipt', { bytes, mediaType: info.mediaType, resizeWidth, thumbnail }));
  win.once('closed', () => {
    if (viewer === win) viewer = undefined;
    if (thumbnailWindow === win) thumbnailWindow = undefined;
  });
  return win;
}

const viewerPage = join(__dirname, '..', 'tallystick', 'browser', 'viewer', 'index.html');

export async function receiptThumbnail(store: AttachmentStore, id: string, parent: BrowserWindow) {
  const { file, info } = await store.resolve(store.session, id);
  if (!file || !info) throw new Error('Local file required.');
  const win = await receiptWindow(file, info, parent, true);
  // Only a bounded raster leaves the isolated viewer. The ledger never parses a PDF.
  try {
    return await new Promise<string>((resolve, reject) => {
      const fail = () => reject(new Error('Preview unavailable.'));
      const timeout = setTimeout(fail, 10000);
      win.once('closed', () => { clearTimeout(timeout); fail(); });
      win.webContents.ipc.once('receipt:thumbnail', (_, data) => {
        if (typeof data === 'string' && data.length < 4000000 && data.startsWith('data:image/jpeg;base64,')) resolve(data);
        else fail();
      });
      void win.loadFile(viewerPage).catch(fail);
    });
  } finally { if (!win.isDestroyed()) win.destroy(); }
}

export async function display(file: string, info: Awaited<ReturnType<typeof inspectFile>>, parent: BrowserWindow) {
  const win = await receiptWindow(file, info, parent, false);
  await win.loadFile(viewerPage);
  return win;
}

export async function viewReceipt(store: AttachmentStore, id: string, action: string, parent: BrowserWindow) {
  const { file, document, info } = await store.resolve(store.session, id);
  if (document.provider === 'web') {
    if (action === 'open') return shell.openExternal(document.url);
    if (action !== 'preview') throw new Error('Web links have no local file.');
    return temporary(async folder => {
      try {
        const local = await new WebAttachmentProvider(document.url).resolve(folder);
        await display(local, await inspectFile(local), parent);
      } catch { throw new Error('Preview unavailable. Check your connection or open the link in your browser to sign in.'); }
    });
  }
  if (!file || !info) throw new Error('File not available.');
  if (action === 'reveal') return shell.showItemInFolder(file);
  if (action === 'preview') { await display(file, info, parent); return; }
  if (action !== 'open') throw new Error('Unsupported action.');
  const answer = await dialog.showMessageBox(parent, { message: 'Open “' + document.originalName + '” in another app?', detail: 'Only open documents from a trusted source.', buttons: ['Open', 'Cancel'], defaultId: 1, cancelId: 1 });
  if (!answer.response && await shell.openPath(file)) throw new Error('No application could open this file.');
}
