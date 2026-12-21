import { join } from 'node:path';
import type { BookDialogs } from './book-dialogs';
import type { DatabaseLifecycleManager } from './database-lifecycle';
import type { Progress } from './archive-zip';

export const backupFilters = [{ name: 'TallyStick backup or legacy SQLite backup', extensions: ['tallybackup', 'sqlite'] }];

async function inspectBackup(manager: DatabaseLifecycleManager, source: string, progress: Progress = {}) {
  const archive = /\.tallybackup$/i.test(source) ? await manager.inspectArchive(source, progress) : undefined;
  const snapshot = archive ? undefined : await manager.inspect(source, true);
  const manifest = archive?.manifest;
  const detail = manifest ? manifest.createdAtUtc + '\n' + manifest.counts.transactions + ' transactions · ' +
    manifest.counts.managedFiles + ' managed files · ' + manifest.external.linkedOnly + ' links requiring their originals.'
    : 'Legacy SQLite backup';
  return { name: archive?.name ?? snapshot!.name, detail, manifest, snapshot };
}

export async function restoreWithApproval(manager: DatabaseLifecycleManager, dialog: BookDialogs, source: string,
  current: Uint8Array, progress: Progress = {}) {
  const locations = await manager.locations();
  if (!locations.backupDirectory) throw new Error('Choose a backup folder in Database so TallyStick can save a safety copy before restoring.');
  const { name, detail, manifest, snapshot } = await inspectBackup(manager, source, progress);
  const choice = await dialog.showMessageBox({
    type: 'warning',
    message: 'Replace the current database with the backup of ' + name + '?',
    detail: 'Current database\n' + locations.currentDatabasePath +
      '\n\nSelected backup\n' + source + '\n' + detail +
      '\n\nThis will replace all data in the current database. Changes made since the backup will no longer appear in this book.' +
      '\n\nTallyStick will create and verify a safety backup first. If that fails, the current database will stay unchanged. TallyStick will restart after restoring.',
    buttons: ['Restore', 'Cancel'], defaultId: 1, cancelId: 1,
  });
  if (choice.response !== 0) return;
  if (manifest) return manager.restoreArchive(source, manifest, undefined, current, progress);
  return manager.restore(current, source, snapshot!.bytes);
}

// Startup recovery has no open database to protect or replace.
export async function recoverWithApproval(manager: DatabaseLifecycleManager, dialog: BookDialogs, source: string, documents: string) {
  const { name, detail, manifest, snapshot } = await inspectBackup(manager, source);
  const choice = await dialog.showMessageBox({
    message: 'Recover ' + name + '?',
    detail: source + '\n' + detail + '\nChoose a new database file to keep the original location untouched.',
    buttons: ['Restore as new…', 'Cancel'], defaultId: 0, cancelId: 1,
  });
  if (choice.response !== 0) return;
  const destination = (await dialog.showSaveDialog({
    title: 'Choose a new database file', defaultPath: join(documents, 'Recovered TallyStick.sqlite'),
    filters: [{ name: 'TallyStick book', extensions: ['sqlite'] }],
  })).filePath;
  if (!destination) return;
  if (manifest) return manager.restoreArchive(source, manifest, destination);
  await manager.recoverBackup(source, destination, snapshot!.bytes);
  return { operation: 'RESTORE' as const, path: (await manager.locations()).currentDatabasePath, completedAtUtc: new Date().toISOString(), restartRequired: true };
}
