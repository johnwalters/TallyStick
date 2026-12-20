import { join } from 'node:path';
import type { BookDialogs } from './book-dialogs';
import type { DatabaseLifecycleManager } from './database-lifecycle';
import type { Progress } from './archive-zip';
import type { AttachmentDocument } from '../shared/attachments';

export const backupFilters = [{ name: 'TallyStick archive or SQLite backup', extensions: ['tallybackup', 'sqlite'] }];

export async function createWithApproval(manager: DatabaseLifecycleManager, dialog: BookDialogs, bytes: Uint8Array, progress: Progress) {
  const info = manager.coverage(bytes);
  const prompt = await dialog.showMessageBox({
    message: 'Create a complete archive?',
    detail: info.managedFiles + ' managed files · ' + info.external + ' external links · ' + info.size +
      ' known bytes. This ZIP contains sensitive, unencrypted records. Links still need their originals unless you collect copies.',
    buttons: info.external ? ['Keep links', 'Review external files…', 'Cancel'] : ['Create archive', 'Cancel'],
    defaultId: 0, cancelId: info.external ? 2 : 1,
  });
  if (prompt.response === (info.external ? 2 : 1)) return;
  const label = (doc: AttachmentDocument) => doc.provider === 'file' ? doc.filePath : doc.provider === 'web' ? doc.url : doc.originalName;
  const result = await manager.createArchive(bytes, {
    ...progress,
    approve: async doc => {
      if (!prompt.response) return false;
      const answer = await dialog.showMessageBox({
        message: 'Include a copy in this archive?',
        detail: label(doc) + '\n' + (doc.byteCount === undefined ? 'Size unknown' : doc.byteCount + ' bytes') +
          '\nOnly approve a location you recognize. Your live link will stay unchanged.',
        buttons: ['Collect copy', 'Keep link', 'Cancel archive'], defaultId: 1, cancelId: 2,
      });
      if (answer.response === 2) throw new Error('Archive canceled.');
      return answer.response === 0;
    },
    failed: async doc => {
      const answer = await dialog.showMessageBox({
        message: 'Could not collect this document',
        detail: label(doc) + '\nCheck the original file or use a direct public HTTPS download. Files must match the saved copy and be at most 50 MiB.',
        buttons: ['Retry', 'Keep link only', 'Cancel archive'], cancelId: 2,
      });
      return answer.response === 0 ? 'retry' : answer.response === 1 ? 'retain' : 'cancel';
    },
  });
  return result;
}

export async function restoreWithApproval(manager: DatabaseLifecycleManager, dialog: BookDialogs, source: string,
  documents: string, current?: Uint8Array, progress: Progress = {}) {
  const archive = /\.tallybackup$/i.test(source) ? await manager.inspectArchive(source, progress) : undefined;
  const snapshot = archive ? undefined : await manager.inspect(source, true);
  const manifest = archive?.manifest;
  const detail = manifest ? manifest.createdAtUtc + '\n' + manifest.counts.transactions + ' transactions · ' +
    manifest.counts.managedFiles + ' managed files · ' + manifest.external.linkedOnly + ' links requiring their originals.'
    : (snapshot!.transactions ?? 'Legacy') + ' transactions · ' + snapshot!.managedFiles + ' document files stored separately.';
  const choice = await dialog.showMessageBox({
    message: 'Restore ' + (archive?.name ?? snapshot!.name) + '?',
    detail: source + '\n' + detail + '\nRestore to a new file to keep your current book. TallyStick will restart after restoring.',
    buttons: current ? ['Restore as new…', 'Replace current…', 'Cancel'] : ['Restore as new…', 'Cancel'],
    defaultId: 0, cancelId: current ? 2 : 1,
  });
  if (choice.response === (current ? 2 : 1)) return;
  let destination: string | undefined;
  if (!choice.response) {
    destination = (await dialog.showSaveDialog({
      title: 'Choose a new database file', defaultPath: join(documents, 'Recovered TallyStick.sqlite'),
      filters: [{ name: 'TallyStick book', extensions: ['sqlite'] }],
    })).filePath;
    if (!destination) return;
  } else {
    const answer = await dialog.showMessageBox({
      type: 'warning', message: 'Replace the current book?',
      detail: (await manager.locations()).currentDatabasePath + '\nTallyStick must verify a safety copy first. If that fails, restore as new instead.',
      buttons: ['Replace book', 'Cancel'], defaultId: 1, cancelId: 1,
    });
    if (answer.response !== 0) return;
  }
  if (manifest) return manager.restoreArchive(source, manifest, destination, current, progress);
  if (!destination) return manager.restore(current!, source, snapshot!.bytes);
  let folder: string | undefined;
  let metadataOnly = false;
  if (snapshot!.managedFiles) {
    const answer = await dialog.showMessageBox({
      message: 'This SQLite backup contains document references only',
      detail: 'Choose the book folder containing Attachments, or restore the database with missing documents marked unavailable. Cancel to choose a complete archive instead.',
      buttons: ['Locate book folder…', 'Restore metadata only', 'Cancel'], cancelId: 2,
    });
    if (answer.response === 2) return;
    metadataOnly = answer.response === 1;
    if (!metadataOnly) {
      folder = (await dialog.showOpenDialog({ title: 'Locate book folder', properties: ['openDirectory'] })).filePaths[0];
      if (!folder) return;
    }
  }
  await manager.recoverBackup(source, destination, snapshot!.bytes, folder, metadataOnly);
  return { operation: 'RESTORE' as const, path: (await manager.locations()).currentDatabasePath, completedAtUtc: new Date().toISOString(), restartRequired: true };
}
