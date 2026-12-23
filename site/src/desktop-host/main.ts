import { detailSmoke } from './detail-smoke';
import { openDetailPreview, printDetailWindow } from './detail-preview';
import type { DetailPrint } from '../shared/detail-print';
import { expenseSmoke } from './expense-smoke';
import { starterBook, validateBook, templates } from '../shared/book-templates';
import { writeExpenses } from './expense-export';
import { hashBytes } from '../shared/sqlite-revision';
import type { ExpenseExport } from '../app/core/application-interface/expenses';
import { removeDeletedCopies } from './deleted-attachments';
import { databaseAttachments } from '../app/core/sqlite-gateway/schema-v9-migration';
import { ATTACHMENTS_ENABLED } from '../shared/attachment-release';
import { inspectFile } from './attachment-files';
import { receiptThumbnail, viewReceipt, closeReceipt, display } from './receipt-viewer';
import { backupFilters, restoreWithApproval } from './archive-dialogs';
import type { Progress } from './archive-zip';
import { ImportAttachmentError } from '../shared/attachments';
import { AttachmentStore } from './attachment-store';
import { chooseBook, recoverDatabase } from './book-dialogs';
import { app, BrowserWindow, dialog, ipcMain, Menu, MenuItemConstructorOptions } from 'electron';
import { promises as fs } from 'node:fs';
import { closeSync, ftruncateSync, openSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import initSqlJs, { Database, SqlJsStatic } from 'sql.js';
import { DatabaseLifecycleManager } from './database-lifecycle';
import { saveReportFile } from './report-file-save';
import { routePrintCommand } from './report-preview-print-command';
import { SqliteHostStore } from './sqlite-host-store';
import { CURRENT_SQLITE_SCHEMA_VERSION } from '../shared/schema-version';

// Electron's accelerated compositor produces blank first frames on the target
// macOS build. This bookkeeping UI does not need GPU acceleration, so use the
// stable software-rendered path.
app.disableHardwareAcceleration();

// Rename the application without moving the existing Accounting user-data
// directory, which contains the configured live SQLite database location.
const existingUserDataPath = app.getPath('userData');
app.setName('TallyStick');
app.setPath('userData', existingUserDataPath);

const desktopSmokeMode = process.env['ACCOUNTING_DESKTOP_SMOKE'] === '1';
const desktopSmokeUserData = desktopSmokeMode ? mkdtempSync(path.join(tmpdir(), 'accounting-desktop-smoke-')) : undefined;
if (desktopSmokeUserData) app.setPath('userData', desktopSmokeUserData);

let sql: SqlJsStatic | undefined;
let databaseStore: SqliteHostStore | undefined;
let databaseLifecycle: DatabaseLifecycleManager | undefined;
let mainWindow: BrowserWindow | undefined;

function installApplicationMenu(): void {
  const template: MenuItemConstructorOptions[] = [];
  if (process.platform === 'darwin') template.push({ role: 'appMenu' });
  template.push(
    {
      label: 'File',
      submenu: [
        {
          id: 'print-report',
          label: 'Print…',
          accelerator: 'CmdOrCtrl+P',
          click: () => {
            const focusedWindow = BrowserWindow.getFocusedWindow();
            if (focusedWindow && printDetailWindow(focusedWindow)) return;
            routePrintCommand(focusedWindow ?? undefined, mainWindow);
          },
        },
        { type: 'separator' },
        { role: process.platform === 'darwin' ? 'close' : 'quit' },
      ],
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  );
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// The compiled desktop host lives in dist/desktop-host. Resolve resources from
// that stable location so launching Electron does not depend on process.cwd().
const siteRoot = path.resolve(__dirname, '..', '..');
const rendererIndexPath = path.join(__dirname, '..', 'tallystick', 'browser', 'index.html');
const sqlJsDirectory = path.join(siteRoot, 'node_modules', 'sql.js', 'dist');

let restarting = false;
let initializing = false;

async function openDatabase(): Promise<boolean> {
  sql ??= await initSqlJs({ locateFile: file => path.join(sqlJsDirectory, file) });
  databaseLifecycle ??= new DatabaseLifecycleManager(
    sql,
    path.join(app.getPath('userData'), 'database-locations.json'),
    path.join(app.getPath('userData'), 'tallystick.sqlite'),
  );
  let startup;
  for (;;) {
    try { startup = await databaseLifecycle.startup(); break; }
    catch (error) {
      if (desktopSmokeMode) throw error;
      if (!await recoverDatabase(databaseLifecycle, error, dialog, path.join(app.getPath('userData'), 'tallystick.sqlite'), app.getPath('documents'))) return false;
    }
  }
  const { file: selectedPath } = startup;
  let { bytes } = startup;
  initializing = !bytes;
  if (bytes) {
    databaseLifecycle.validateDatabase(bytes);
    if (databaseLifecycle.schemaVersion(bytes) < CURRENT_SQLITE_SCHEMA_VERSION) {
      const safetyBackup = await databaseLifecycle.backup(bytes, 'PRE_MIGRATION');
      // Re-read the committed safety copy before the renderer is allowed to
      // run a migration. This keeps the original bytes recoverable even if a
      // later migration or host write fails during startup.
      await databaseLifecycle.inspectArchive(safetyBackup.path);
      bytes = await databaseLifecycle.upgradeAttachments(bytes);
    }
  }
  databaseStore ??= new SqliteHostStore(sql, removeDeletedCopies);
  databaseStore.open(bytes, selectedPath);
  return true;
}

function requireDatabaseLifecycle(): DatabaseLifecycleManager {
  if (!databaseLifecycle) throw new Error('Database lifecycle service is not available.');
  return databaseLifecycle;
}

function requireDatabaseBytes(): Uint8Array {
  const bytes = databaseStore?.exportBytes();
  if (!bytes) throw new Error('SQLite database is not open.');
  return bytes;
}

function scheduleRestart(): void {
  closeReceipt();
  restarting = true;
  setTimeout(() => {
    app.relaunch();
    app.exit(0);
  }, 350);
}

function requireDatabase(): Database {
  if (!databaseStore) throw new Error('SQLite database is not open.');
  return databaseStore.requireDatabase();
}

async function createWindow(): Promise<void> {
  mainWindow = new BrowserWindow({
    title: 'TallyStick',
    show: false,
    width: 1440,
    height: 960,
    minWidth: 900,
    minHeight: 640,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', event => event.preventDefault());
  mainWindow.webContents.on('did-start-navigation', (_, url, inPlace) => {
    if (!inPlace) closeReceipt();
  });
  mainWindow.once('ready-to-show', () => {
    mainWindow?.maximize();
    mainWindow?.show();
    mainWindow?.focus();
  });
  mainWindow.once('closed', () => { mainWindow = undefined; });
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    console.error(`Accounting renderer failed to load (${errorCode}): ${errorDescription} — ${validatedURL}`);
  });
  await mainWindow.loadFile(rendererIndexPath);
}

async function runDesktopSmoke(): Promise<void> {
  if (!mainWindow) throw new Error('The Accounting desktop window was not created.');
  const deadline = Date.now() + 10000;
  let result: { title?: string; windowTitle?: string; appName?: string; financialAccountEditor?: boolean; chartWorkspace?: boolean; chartTable?: boolean; chartEditor?: boolean; rulesWorkspace?: boolean; rulesTable?: boolean; ruleEditor?: boolean; reportWorkspace?: boolean; summaryButton?: boolean; detailButton?: boolean; scheduleBasisButton?: boolean; unadjustedBasisButton?: boolean; scheduleBasisActive?: boolean; detailTable?: boolean; cashFlowWorkspace?: boolean; cashFlowPrintAction?: boolean; cashFlowPreview?: boolean; cashFlowPreviewPdf?: boolean; cashFlowPreviewPdfPath?: string; dataWorkspace?: boolean; databasePath?: boolean; backupCreated?: boolean; printMenu?: boolean; printAccelerator?: boolean } | undefined;
  while (Date.now() < deadline) {
    result = await mainWindow.webContents.executeJavaScript(`(async () => {
      const buttons = [...document.querySelectorAll('button')];
      const chartWorkspaceButton = buttons.find(button => button.textContent?.trim() === 'Chart of Accounts');
      const rulesWorkspaceButton = buttons.find(button => button.textContent?.trim() === 'Rules');
      const reportsWorkspaceButton = buttons.find(button => button.textContent?.trim() === 'Profit & Loss');
      const cashFlowWorkspaceButton = buttons.find(button => button.textContent?.trim() === 'Cash Flow');
      const balanceSheetWorkspaceButton = buttons.find(button => button.textContent?.trim() === 'Balance Sheet');
      const dataWorkspaceButton = buttons.find(button => button.textContent?.trim() === 'Database');
      if (!chartWorkspaceButton || !rulesWorkspaceButton || !reportsWorkspaceButton || !cashFlowWorkspaceButton || !balanceSheetWorkspaceButton || !dataWorkspaceButton) return { ready: false };
      const addFinancialAccountButton = buttons.find(button => button.textContent?.trim() === 'Add account');
      if (!addFinancialAccountButton) return { ready: false };
      addFinancialAccountButton.click();
      await new Promise(resolve => setTimeout(resolve, 50));
      const financialAccountEditor = Boolean(document.querySelector('.generic-account-editor-panel'));
      const closeFinancialAccountButton = document.querySelector('[aria-label="Close account editor"]');
      if (!financialAccountEditor || !closeFinancialAccountButton) return { ready: false };
      closeFinancialAccountButton.click();
      chartWorkspaceButton.click();
      await new Promise(resolve => setTimeout(resolve, 50));
      const newAccountButton = [...document.querySelectorAll('button')].find(button => button.textContent?.trim() === 'New account');
      const chartWorkspace = Boolean(document.querySelector('.chart-workspace'));
      const chartTable = Boolean(document.querySelector('.chart-table'));
      if (!chartWorkspace || !chartTable || !newAccountButton) return { ready: false };
      newAccountButton.click();
      await new Promise(resolve => setTimeout(resolve, 50));
      const chartEditor = Boolean(document.querySelector('.generic-account-editor-panel'));
      const closeAccountButton = document.querySelector('[aria-label="Close account editor"]');
      if (!chartEditor || !closeAccountButton) return { ready: false };
      closeAccountButton.click();
      rulesWorkspaceButton.click();
      await new Promise(resolve => setTimeout(resolve, 50));
      const newRuleButton = [...document.querySelectorAll('button')].find(button => button.textContent?.trim() === 'New rule');
      const rulesWorkspace = Boolean(document.querySelector('.rules-workspace'));
      const rulesTable = Boolean(document.querySelector('.rules-table'));
      if (!rulesWorkspace || !rulesTable || !newRuleButton) return { ready: false };
      newRuleButton.click();
      await new Promise(resolve => setTimeout(resolve, 50));
      const ruleEditor = Boolean(document.querySelector('.rule-editor-panel'));
      const closeRuleButton = document.querySelector('[aria-label="Close rule editor"]');
      if (!ruleEditor || !closeRuleButton) return { ready: false };
      closeRuleButton.click();
      reportsWorkspaceButton.click();
      await new Promise(resolve => setTimeout(resolve, 50));
      const reportButtons = [...document.querySelectorAll('button')];
      const summaryButton = reportButtons.find(button => button.textContent?.trim() === 'P/L Summary');
      const detailButton = reportButtons.find(button => button.textContent?.trim() === 'P/L Detail');
      const scheduleBasisButton = reportButtons.find(button => button.textContent?.trim() === 'Schedule C-ready');
      const unadjustedBasisButton = reportButtons.find(button => button.textContent?.trim() === 'Unadjusted P/L');
      if (!document.querySelector('.report-workspace') || !summaryButton || !detailButton || !scheduleBasisButton || !unadjustedBasisButton) return { ready: false };
      unadjustedBasisButton.click();
      scheduleBasisButton.click();
      const scheduleBasisActive = scheduleBasisButton.classList.contains('active-report-basis');
      detailButton.click();
      await new Promise(resolve => setTimeout(resolve, 50));
      const reportWorkspace = Boolean(document.querySelector('.report-workspace'));
      const detailTable = Boolean(document.querySelector('.detail-table'));
      cashFlowWorkspaceButton.click();
      await new Promise(resolve => setTimeout(resolve, 100));
      const cashFlowWorkspace = Boolean(document.querySelector('#cash-flow-workspace'));
      const cashFlowPrintAction = [...document.querySelectorAll('button')].some(button => button.textContent?.trim() === 'Print / PDF');
      if (!cashFlowWorkspace || !cashFlowPrintAction) return { ready: false };
      balanceSheetWorkspaceButton.click();
      await new Promise(resolve => setTimeout(resolve, 100));
      const balanceButtons = [...document.querySelectorAll('button')];
      const firstBalanceAmount = document.querySelector('.balance-sheet-amount');
      if (!document.querySelector('.balance-sheet-workspace') || !document.querySelector('.balance-sheet-table') || !document.querySelector('.balance-sheet-totals') || !firstBalanceAmount || !balanceButtons.some(button => button.textContent?.trim() === 'Export CSV') || !balanceButtons.some(button => button.textContent?.trim() === 'Export XLSX') || !balanceButtons.some(button => button.textContent?.trim() === 'Print preview')) return { ready: false };
      firstBalanceAmount.click();
      await new Promise(resolve => setTimeout(resolve, 50));
      const balanceDetailClose = document.querySelector('[aria-label="Close Balance Sheet detail"]');
      if (!document.querySelector('.balance-sheet-detail') || !balanceDetailClose) return { ready: false };
      balanceDetailClose.click();
      dataWorkspaceButton.click();
      await new Promise(resolve => setTimeout(resolve, 100));
      const backupButton = [...document.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Back Up Now');
      if (!document.querySelector('.data-safety-workspace') || !backupButton) return { ready: false };
      backupButton.click();
      await new Promise(resolve => setTimeout(resolve, 250));
      const dataText = document.querySelector('.data-safety-workspace')?.textContent ?? '';
      return {
        ready: true,
        title: document.querySelector('h1')?.textContent?.trim(),
        financialAccountEditor,
        chartWorkspace,
        chartTable,
        chartEditor,
        rulesWorkspace,
        rulesTable,
        ruleEditor,
        reportWorkspace,
        summaryButton: Boolean(summaryButton),
        detailButton: Boolean(detailButton),
        scheduleBasisButton: Boolean(scheduleBasisButton),
        unadjustedBasisButton: Boolean(unadjustedBasisButton),
        scheduleBasisActive,
        detailTable,
        cashFlowWorkspace,
        cashFlowPrintAction,
        dataWorkspace: Boolean(document.querySelector('.data-safety-workspace')),
        databasePath: dataText.includes('tallystick.sqlite'),
        backupCreated: dataText.includes('Latest verified backup') && dataText.includes('.tallybackup'),
      };
    })()`);
    if ((result as { ready?: boolean })?.ready) break;
    // Each attempt changes workspace/editor state.  Reload before retrying so
    // a transient miss in a later workspace cannot leave the next pass
    // searching the wrong state forever.
    const loaded = new Promise<void>(resolve => mainWindow?.webContents.once('did-finish-load', () => resolve()));
    mainWindow.webContents.reload();
    await loaded;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const printMenuItem = Menu.getApplicationMenu()?.getMenuItemById('print-report');
  if (result) {
    await mainWindow.webContents.executeJavaScript(`(() => {
      const cashFlow = [...document.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Cash Flow');
      cashFlow?.click();
      setTimeout(() => [...document.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Print / PDF')?.click(), 100);
    })()`);
    const previewDeadline = Date.now() + 5000;
    let preview: BrowserWindow | undefined;
    while (Date.now() < previewDeadline) {
      preview = BrowserWindow.getAllWindows().find(window => window !== mainWindow && window.getTitle().includes('Statement of Cash Flows'));
      if (preview) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (preview) {
      const previewContent = await preview.webContents.executeJavaScript(`Boolean(document.querySelector('#print-document') && document.title.includes('Statement of Cash Flows') && document.querySelector('thead'))`);
      result.cashFlowPreview = Boolean(previewContent);
      // This is deliberately a renderer PDF, not a DOM-only smoke assertion.
      // The externally inspectable artifact lets the smoke test prove that the
      // exact preview document reaches Chromium's PDF compositor without
      // opening a system print dialog.
      const pdf = await preview.webContents.printToPDF({ pageSize: 'A4', printBackground: true });
      const previewPdfPath = path.join(tmpdir(), 'tallystick-cash-flow-preview-smoke.pdf');
      writeFileSync(previewPdfPath, pdf);
      result.cashFlowPreviewPdf = pdf.subarray(0, 4).toString() === '%PDF' && pdf.byteLength > 1024;
      result.cashFlowPreviewPdfPath = previewPdfPath;
      preview.close();
    }
    result.windowTitle = mainWindow.getTitle();
    result.appName = app.getName();
    result.printMenu = Boolean(printMenuItem);
    result.printAccelerator = printMenuItem?.accelerator === 'CmdOrCtrl+P';
  }
  if (!result?.title || result.windowTitle !== 'TallyStick' || result.appName !== 'TallyStick' || !result.financialAccountEditor || !result.chartWorkspace || !result.chartTable || !result.chartEditor || !result.rulesWorkspace || !result.rulesTable || !result.ruleEditor || !result.reportWorkspace || !result.summaryButton || !result.detailButton || !result.scheduleBasisButton || !result.unadjustedBasisButton || !result.scheduleBasisActive || !result.detailTable || !result.cashFlowWorkspace || !result.cashFlowPrintAction || !result.cashFlowPreview || !result.cashFlowPreviewPdf || !result.dataWorkspace || !result.databasePath || !result.backupCreated || !result.printMenu || !result.printAccelerator) {
    throw new Error(`Desktop report smoke failed: ${JSON.stringify(result ?? {})}`);
  }
  console.log(`Desktop report smoke passed: ${JSON.stringify(result)}`);
}

ipcMain.handle('file:choose-and-read', async () => {
  const result = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'Accounting sources', extensions: ['csv', 'xls', 'xlsx', 'qbo', 'ofx'] }] });
  if (result.canceled || !result.filePaths[0]) return undefined;
  const selectedPath = result.filePaths[0];
  return { fileName: path.basename(selectedPath), content: new Uint8Array(await fs.readFile(selectedPath)) };
});

ipcMain.handle('sqlite:open', async (_event, requestedPath?: string) => {
  if (requestedPath && requestedPath !== (await requireDatabaseLifecycle().locations()).currentDatabasePath) {
    throw new Error('Use Select database to open a different book.');
  }
  if (!databaseStore && !await openDatabase()) app.quit();
});
ipcMain.handle('sqlite:execute', (_event, sql: string, params: Array<string | number | null> = []) => {
  const statement = requireDatabase().prepare(sql);
  try {
    statement.bind(params);
    const rows: Array<Record<string, unknown>> = [];
    while (statement.step()) rows.push(statement.getAsObject() as Record<string, unknown>);
    return rows;
  } finally { statement.free(); }
});
ipcMain.handle('sqlite:export', async (_event, requestedPath: string) => {
  if (!databaseStore) throw new Error('SQLite database is not open.');
  if (!requestedPath || restarting || changingBooks) throw new Error('Choose a new export file after database operations finish.');
  await fs.writeFile(requestedPath, requireDatabase().export(), { flag: 'wx', mode: 0o600 });
});
ipcMain.on('sqlite:read-sync', event => {
  event.returnValue = databaseStore?.exportBytes();
});
ipcMain.on('sqlite:write-sync', (event, bytes: Uint8Array) => {
  try {
    if (!databaseStore) throw new Error('SQLite database is not open.');
    if (restarting || changingBooks) throw new Error('Wait for the database operation to finish.');
    const target = databaseStore.requirePath();
    databaseStore.persistAndReplace(bytes, validatedBytes => {
      const fd = openSync(target, initializing ? 'wx' : 'r+', 0o600);
      try {
        writeFileSync(fd, validatedBytes);
        ftruncateSync(fd, validatedBytes.length);
      } finally { closeSync(fd); }
      initializing = false;
    });
    event.returnValue = { ok: true };
  } catch (error) {
    event.returnValue = { ok: false, error: error instanceof Error ? error.message : 'Unable to write SQLite database.' };
  }
});
ipcMain.handle('sqlite:close', () => { databaseStore?.close(); databaseStore = undefined; });
ipcMain.handle('database-lifecycle:get-locations', () => requireDatabaseLifecycle().locations());
let changingBooks = false;
let documentBusy = false;
let pendingStore: AttachmentStore | undefined;

ipcMain.handle('documents', async (event, action: string, ...args: string[]) => {
  if (!ATTACHMENTS_ENABLED || !databaseStore || !mainWindow ||
      event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame ||
      changingBooks || restarting || documentBusy) throw new Error('Document service unavailable. Try again.');
  // A read-only hover must never lock out a click on the document editor.
  if (action === 'thumbnail' && !pendingStore) {
    const store = await databaseStore.attachments(AttachmentStore);
    return receiptThumbnail(store, args[0], mainWindow);
  }
  documentBusy = true;
  try {
    const host = await databaseStore.attachments(AttachmentStore);
    const { session } = host;
    if (action === 'finish' && pendingStore === host) {
      try { return await host.finish(args[0], args[1]); }
      finally { if (!host.busy) pendingStore = undefined; }
    }
    if (pendingStore) throw new Error('Wait for the document to finish saving.');
    if (action === 'choose' && desktopSmokeUserData) return host.chooseFiles(session,async()=>[path.join(await fs.realpath(desktopSmokeUserData!), 'notice.pdf')]);
    if (action === 'choose') return await host.chooseFiles(session, async () => (await dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'], filters: [{ name: 'Documents', extensions: ['jpg','jpeg','png','pdf','xlsx'] }],
    })).filePaths);
    if (action === 'web') return host.selectWeb(session, args[0]);
    if (action === 'view') return await viewReceipt(host, args[0], args[1], mainWindow);
    if (action === 'copy') {
      const { file } = await host.resolve(session, args[0]);
      if (!file) throw new Error('Select a local file.');
      return (await host.chooseFiles(session, async () => [file]))[0].selectionToken;
    }
    if (action === 'verify') return await host.verify(args[0], args[1]);
    if (action === 'session') return session;
    if (action === 'folder' || action === 'file') {
      return (await dialog.showOpenDialog({properties: [action === 'folder' ? 'openDirectory' : 'openFile']})).filePaths[0];
    }
    if (action === 'batch') {
      const result = await host.prepareBatch(args[0], JSON.parse(args[1]), async paths => {
        if (desktopSmokeUserData) return paths.length === 1 && paths[0] === path.join(await fs.realpath(desktopSmokeUserData), 'synthetic.pdf');
        for (let i = 0; i < paths.length; i += 10) {
          const {response} = await dialog.showMessageBox(mainWindow!, {
            message: 'Allow TallyStick to read these files for this import?',
            detail: paths.slice(i, i + 10).join('\n\n'),
            buttons: ['Cancel', 'Allow'], defaultId: 0, cancelId: 0,
          });
          if (response !== 1) return false;
        }
        return true;
      }).catch(error => {
        if (error instanceof ImportAttachmentError) return { failedIndex: error.index, reason: error.message };
        throw error;
      });
      if ('failedIndex' in result) return result;
      pendingStore = host;
      return result;
    }
    if (action === 'release') return host.release(JSON.parse(args[0]));
    if (action === 'manual') {
      const result = await host.prepareManual(args[0], JSON.parse(args[1]));
      pendingStore = host;
      return result;
    }
    if (action === 'prepare') {
      const result = await host.prepare(args[0], args[1], args[2] as 'managed' | 'linked');
      pendingStore = host;
      return result;
    }
    throw new Error('Unknown document request.');
  } finally { documentBusy = false; }
});

async function exclusive<T>(work: () => Promise<T>): Promise<T> {
  if (changingBooks || restarting || documentBusy || pendingStore) throw new Error('A database operation is already in progress.');
  changingBooks = true;
  try { return await work(); } finally { changingBooks = false; }
}

ipcMain.handle('database-lifecycle:create-book', (event, input: import('../shared/book-templates').NewBookInput) => exclusive(async () => {
  if (!mainWindow || event.senderFrame !== mainWindow.webContents.mainFrame) throw Error('Open the main window.');
  const manager = requireDatabaseLifecycle();
  const current = (await manager.locations()).currentDatabasePath;
  validateBook(input);
  const filename = input.name.trim().replace(/[\\/:\x00-\x1f]/g,'-').replace(/^\.+/,'').trim() || templates[input.template].label;
  const choice = await dialog.showSaveDialog(mainWindow, { title: 'Choose an unused SQLite filename',
    defaultPath: path.join(path.dirname(current), filename + '.sqlite'), filters: [{name:'SQLite',extensions:['sqlite']}] });
  if (choice.canceled || !choice.filePath) return false;
  const answer = await dialog.showMessageBox(mainWindow, { message: 'Create and open “'+input.name+'”?',
    detail: ['Current book',current,'','New book',choice.filePath,'','TallyStick will restart. Your current book stays in place.'].join('\n'),
    buttons: ['Cancel','Create and open'], defaultId: 1, cancelId: 0 });
  if (answer.response !== 1) return false;
  await manager.createBook(choice.filePath,input);
  scheduleRestart();
  return true;
}));
ipcMain.handle('expenses:export', (event,input:ExpenseExport) => archiveOperation(async progress=>{
  if (!mainWindow || event.senderFrame !== mainWindow.webContents.mainFrame || !databaseStore) throw Error('Open the main window.');
  const parent=mainWindow;
  const revision = 'sqlite:'+CURRENT_SQLITE_SCHEMA_VERSION+':'+hashBytes(requireDatabaseBytes());
  if(input.report.revision!==revision) throw Error('This book changed. Refresh the summary before exporting.');
  const host = await databaseStore.attachments(AttachmentStore);
  const choice=desktopSmokeUserData ? {canceled:false,filePaths:[desktopSmokeUserData]} : await dialog.showOpenDialog(parent,{title:'Choose where to save the expense export',properties:['openDirectory','createDirectory']});
  if (choice.canceled || !choice.filePaths[0]) return {};
  const stamp=new Date().toISOString().replace(/[:.]/g,'-');
  const target=path.join(choice.filePaths[0],'Expenses-'+stamp+(input.zip?'.zip':''));
  return writeExpenses(target,input,host, async doc=>{
    const answer=await dialog.showMessageBox(parent,{message:'Cannot include “'+doc.name+'”',
      detail:'The file is missing, changed or unavailable. Reconnect the drive and retry, or stop to repair the attachment on its transaction.',
      buttons:['Retry','Review attachment','Continue without file','Cancel'],cancelId:3,defaultId:3});
    return (['retry','repair','omit','cancel'] as const)[answer.response];
  },progress);
}));
ipcMain.handle('database-lifecycle:select', (_event, recent?: string) => exclusive(async () => {
  const result = await chooseBook(requireDatabaseLifecycle(), dialog, recent);
  if (result) scheduleRestart();
  return result;
}));
ipcMain.handle('database-lifecycle:choose-backup-directory', () => exclusive(async () => {
  const current = await requireDatabaseLifecycle().locations();
  const result = await dialog.showOpenDialog({
    title: 'Choose Accounting backup folder',
    defaultPath: current.backupDirectory,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !result.filePaths[0]) return undefined;
  return requireDatabaseLifecycle().setBackupDirectory(result.filePaths[0]);
}));
ipcMain.handle('database-lifecycle:backup-now', () => archiveOperation(progress =>
  requireDatabaseLifecycle().backup(requireDatabaseBytes(), 'MANUAL', progress)));
let archiveController: AbortController | undefined;
async function archiveOperation<T>(work: (progress: Progress) => Promise<T>) {
  return exclusive(async () => {
    archiveController = new AbortController();
    try {
      return await work({ signal: archiveController.signal, report: text => mainWindow?.webContents.send('archive:progress', text) });
    } finally { archiveController = undefined; }
  });
}
ipcMain.on('archive:cancel', () => archiveController?.abort());
ipcMain.handle('database-lifecycle:relocate', () => exclusive(async () => {
  const current = await requireDatabaseLifecycle().locations();
  const result = await dialog.showSaveDialog({
    title: 'Choose current Accounting database location',
    defaultPath: current.currentDatabasePath,
    filters: [{ name: 'SQLite database', extensions: ['sqlite'] }],
  });
  if (result.canceled || !result.filePath) return undefined;
  const bytes = requireDatabaseBytes();
  const operation = await requireDatabaseLifecycle().relocate(bytes, result.filePath);
  databaseStore?.open(await fs.readFile(operation.path), operation.path);
  if (!desktopSmokeMode) scheduleRestart();
  return operation;
}));
ipcMain.handle('database-lifecycle:restore', () => archiveOperation(async progress => {
  const manager = requireDatabaseLifecycle();
  const result = await dialog.showOpenDialog({
    title: 'Choose a TallyStick backup', defaultPath: (await manager.locations()).backupDirectory,
    properties: ['openFile'], filters: backupFilters,
  });
  if (result.canceled || !result.filePaths[0]) return;
  const operation = await restoreWithApproval(manager, dialog, result.filePaths[0], requireDatabaseBytes(), progress);
  if (!operation) return;
  databaseStore?.open(await fs.readFile(operation.path), operation.path);
  if (!desktopSmokeMode) scheduleRestart();
  return operation;
}));
ipcMain.handle('report-file:save', async (_event, suggestedFileName: string, bytes: Uint8Array, fileType: 'CSV' | 'XLSX' | 'HTML', requestedReportTitle?: 'Balance Sheet' | 'Statement of Cash Flows') => {
  return saveReportFile(suggestedFileName, bytes, fileType, requestedReportTitle, {
    showSaveDialog: options => dialog.showSaveDialog(options),
    writeFile: (filePath, fileBytes, options) => fs.writeFile(filePath, fileBytes, options),
    rename: (oldPath, newPath) => fs.rename(oldPath, newPath),
    remove: (filePath, options) => fs.rm(filePath, options),
    processId: process.pid,
  });
});
ipcMain.handle('report-preview:detail', async (event, report: DetailPrint) => {
  if (!databaseStore || !mainWindow || event.sender !== mainWindow.webContents ||
      event.senderFrame !== mainWindow.webContents.mainFrame || changingBooks || restarting ||
      documentBusy || pendingStore || !report.rows.length) throw new Error('Report unavailable.');
  const graph = databaseAttachments(requireDatabase());
  const store = ATTACHMENTS_ENABLED && graph.links.length ? await databaseStore.attachments(AttachmentStore) : undefined;
  await openDetailPreview(mainWindow, report, graph, store);
});
ipcMain.handle('report-preview:open', async (_event, title: string, html: string) => {
  const preview = new BrowserWindow({ title, width: 1000, height: 800, parent: mainWindow, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  await preview.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  return `preview-${preview.id}`;
});
void app.whenReady().then(async () => {
  if (!await openDatabase()) { app.quit(); return; }
  if (desktopSmokeUserData) await requireDatabaseLifecycle().setBackupDirectory(path.join(desktopSmokeUserData, 'backups'));
  installApplicationMenu();
  await createWindow();
  if (desktopSmokeMode) {
    try {
      await runDesktopSmoke();
      if (!databaseStore || !desktopSmokeUserData) throw new Error('Missing isolated smoke book.');
      const host = await databaseStore.attachments(AttachmentStore);
      const file = path.join(await fs.realpath(desktopSmokeUserData), 'synthetic.pdf');
      const sample = await fs.realpath(path.join(tmpdir(), 'tallystick-cash-flow-preview-smoke.pdf'));
      await fs.writeFile(file, await fs.readFile(sample), { flag: 'wx' });
      const [choice] = await host.chooseFiles(host.session, async () => [file]);
      const result = await host.prepare(host.session, choice.selectionToken, 'managed');
      const copy = path.join(path.dirname(databaseStore.requirePath()), result.content!.relativePath);
      if (!(await fs.readFile(copy)).equals(await fs.readFile(file))) throw new Error('Managed copy differs.');
      await host.finish(host.session, result.operationId);
      const remains = await fs.lstat(copy).then(() => true, error => {
        if (error.code !== 'ENOENT') throw error;
        return false;
      });
      if (remains || !(await fs.stat(file)).isFile()) throw new Error('Attachment cleanup failed.');
      console.log('Desktop managed copy and abandoned save cleanup passed.');
      const imported = await mainWindow!.webContents.executeJavaScript('(' + (async (location: string) => {
        const wait = () => new Promise(resolve => setTimeout(resolve, 75));
        const button = (text: string) => Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === text);
        button('Transactions')!.click();
        await wait();
        if (!document.querySelector('.account-card.selected')) document.querySelector<HTMLButtonElement>('.account-card')!.click();
        await wait();
        const input = document.querySelector<HTMLInputElement>('.transaction-file-input')!;
        const transfer = new DataTransfer();
        transfer.items.add(new File([`Date,Description,Amount,Attachment\n2026-02-03,Smoke receipt,-12,'${location}'\n2026-02-04,Web receipt,-1,https://example.org/receipt.pdf`], 'proof.csv'));
        input.files = transfer.files;
        input.dispatchEvent(new Event('change'));
        await wait();
        const preview = document.querySelector('.import-attachments')!;
        if (preview.querySelector('select,button') || !preview.textContent?.includes('synthetic.pdf') ||
            !preview.textContent.includes('https://example.org/receipt.pdf')) throw new Error('Unexpected attachment preview.');
        button('Commit to Pending')!.click();
        for (let attempt = 0; attempt < 50; attempt++) {
          await wait();
          const row = document.querySelector<HTMLButtonElement>('[aria-label="Attachments for Smoke receipt"]');
          if (row?.textContent?.trim() === '1') return true;
        }
        return false;
      }).toString() + ')(' + JSON.stringify(file) + ')');
      if (!imported) throw new Error('Renderer document import failed.');
      await fs.unlink(file);
      const docs = databaseAttachments(requireDatabase()).documents;
      const linked = docs.find(doc => doc.provider === 'web');
      const managed = docs.find(doc => doc.provider === 'managed')!;
      if (linked?.url !== 'https://example.org/receipt.pdf' || await host.verify(host.session, managed.id) !== 'verified') {
        throw new Error('Expected a saved web link and a readable copy after removing the original.');
      }
      console.log('Renderer import, paperclip count and unavailable original passed.');
      const manager = requireDatabaseLifecycle();
      await mainWindow!.webContents.executeJavaScript('(' + (async () => {
        const button = document.querySelector<HTMLElement>('[aria-label="Attachments for Smoke receipt"]')!;
        const wait = () => new Promise(resolve => setTimeout(resolve, 100));
        button.scrollIntoView({ block: 'center' });
        await wait();
        button.dispatchEvent(new MouseEvent('mouseenter'));
        for (let i = 0; i < 100; i++) {
          await wait();
          const image = document.querySelector<HTMLImageElement>('app-attachment-hover img');
          if (!image?.naturalWidth) continue;
          const box = image.parentElement!.getBoundingClientRect();
          const anchor = button.getBoundingClientRect();
          if (box.left < anchor.right && box.right > anchor.left && box.top < anchor.bottom && box.bottom > anchor.top) {
            throw new Error('Preview covers its paperclip.');
          }
          button.click();
          await wait();
          if (document.querySelector('app-attachment-hover aside') || !document.querySelector('app-document-panel dialog[open]')) {
            throw new Error('Paperclip click did not open management.');
          }
          document.querySelector<HTMLButtonElement>('app-document-panel header button')!.click();
          return;
        }
        throw new Error('Hover did not render the managed PDF.');
      }).toString() + ')()');
      console.log('Paperclip hover and click passed.');
      const viewer = await display(sample, await inspectFile(sample), mainWindow!);
      for (let i = 0; i < 80; i++) {
        const status = await viewer.webContents.executeJavaScript("document.getElementById('status').textContent");
        if (status.startsWith('1 /')) break;
        if (i === 79) throw new Error('Preview failed: ' + status);
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      closeReceipt();
      console.log('Isolated PDF viewer passed.');
      const archive = await manager.backup(requireDatabaseBytes());
      const preview = await manager.inspectArchive(archive.path);
      if (preview.manifest.counts.managedFiles !== 1) throw new Error('Missing managed receipt.');
      const restored = await manager.restoreArchive(archive.path, preview.manifest, path.join(desktopSmokeUserData, 'Books', 'Smoke.sqlite'));
      if ((await manager.startup()).file !== restored.path) throw new Error('Smoke archive restore failed.');
      console.log('Desktop archive and separate restore passed.');
      await manager.createBook(path.join(desktopSmokeUserData,'Books','Personal.sqlite'),starterBook('personal',2026));
      const personal=await manager.startup();
      databaseStore.open(personal.bytes,personal.file);
      await fs.copyFile(sample,path.join(desktopSmokeUserData,'notice.pdf'));
      await mainWindow!.loadFile(rendererIndexPath);
      await expenseSmoke(mainWindow!);
      await detailSmoke(mainWindow!, desktopSmokeUserData);
      console.log('Personal template, manual DMV payment, receipt, summary and ZIP export passed.');
      app.exit(0);
    } catch (error) {
      console.error(error);
      app.exit(1);
    }
    return;
  }
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) void createWindow(); });
}).catch(error => {
  const message = error instanceof Error ? error.message : 'An unknown startup error occurred.';
  console.error(`TallyStick could not start: ${message}`);
  dialog.showErrorBox('TallyStick could not open your data', `${message}\n\nYour data has not been changed. Restore a compatible backup or contact support with this message.`);
  app.quit();
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('will-quit', () => { if (desktopSmokeUserData) rmSync(desktopSmokeUserData, { recursive: true, force: true }); });
