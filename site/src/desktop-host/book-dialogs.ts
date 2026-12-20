import { backupFilters, restoreWithApproval } from './archive-dialogs';
import type { MessageBoxOptions, OpenDialogOptions, SaveDialogOptions } from 'electron';
import * as path from 'node:path';
import { DatabaseLifecycleManager } from './database-lifecycle';

export interface BookDialogs {
  showMessageBox(options: MessageBoxOptions): Promise<{ response: number }>;
  showOpenDialog(options: OpenDialogOptions): Promise<{ filePaths: string[] }>;
  showSaveDialog(options: SaveDialogOptions): Promise<{ filePath?: string }>;
  showErrorBox(title: string, message: string): void;
}

const sqliteFilters = [{ name: 'TallyStick database', extensions: ['sqlite'] }];

export async function chooseBook(manager: DatabaseLifecycleManager, dialog: BookDialogs, recent?: string, original?: string) {
  const current = await manager.locations();
  if (recent !== undefined && !current.recentDatabases.some(item => item.path === recent)) {
    throw new Error('This book is no longer in Recent databases. Choose its file again.');
  }
  const file = recent ?? (await dialog.showOpenDialog({
    title: original ? 'Locate the original TallyStick database' : 'Select an existing TallyStick database',
    defaultPath: original ?? path.dirname(current.currentDatabasePath), properties: ['openFile'], filters: sqliteFilters,
  })).filePaths[0];
  if (!file) return;
  const book = await manager.inspect(file);
  const confirmed = await dialog.showMessageBox({
    type: 'question', message: 'Open ' + book.name + '?',
    detail: book.target + '\n\nTallyStick will open this file in place. No books will be moved or replaced.' +
      (!original ? ' The app will restart. Unsaved edits will be lost.' : ''),
    buttons: ['Open database', 'Cancel'], cancelId: 1,
  });
  if (confirmed.response !== 0) return;
  return manager.select(file, book.bytes);
}

export async function recoverDatabase(manager: DatabaseLifecycleManager, failure: unknown, dialog: BookDialogs, defaultFile: string, documents: string): Promise<boolean> {
  const current = await manager.locations();
  const original = current.originalPath ?? defaultFile;
  const reason = (failure as NodeJS.ErrnoException).code === 'ENOENT'
    ? 'The file or its folder is missing. Reconnect the drive or put the file back and retry.'
    : 'Check that the file is accessible and is a valid TallyStick database.\n' + (failure as Error).message;
  for (;;) {
    const choice = await dialog.showMessageBox({
      type: 'warning', message: 'TallyStick could not open your database',
      detail: current.currentDatabasePath + '\n\n' + reason + '\n\nNo empty book has been created. Locate the original file or restore a backup to a new file.' +
        (current.latestVerifiedBackupPath ? '\n\nLatest verified backup\n' + current.latestVerifiedBackupPath : ''),
      buttons: ['Retry', 'Locate original…', 'Restore backup…', 'Quit'], cancelId: 3,
    });
    if (choice.response === 3) return false;
    if (choice.response === 0) return true;
    try {
      if (choice.response === 1) {
        if (await chooseBook(manager, dialog, undefined, original)) return true;
        continue;
      }
      const source = (await dialog.showOpenDialog({
        title: 'Choose a TallyStick backup', defaultPath: current.latestVerifiedArchivePath ?? current.latestVerifiedBackupPath ?? current.backupDirectory,
        properties: ['openFile'], filters: backupFilters,
      })).filePaths[0];
      if (!source) continue;
      if (await restoreWithApproval(manager, dialog, source, documents)) return true;
    } catch (error) {
      dialog.showErrorBox('Choose another file or location', (error as Error).message);
    }
  }
}
