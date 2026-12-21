import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Database } from 'sql.js';
import { databaseAttachments } from '../app/core/sqlite-gateway/schema-v9-migration';
import { managedPath } from '../shared/attachments';

export function removeDeletedCopies(databasePath: string, previous: Database, next: Database) {
  const hasContent = (db: Database) => db.exec("SELECT 1 FROM sqlite_master WHERE type='table' AND name='attachment_content'").length;
  if (!hasContent(previous) || !hasContent(next)) return;
  if (!previous.exec('SELECT 1 FROM attachment_content LIMIT 1').length) return;
  const before = databaseAttachments(previous);
  const after = databaseAttachments(next);
  if (before.storageId !== after.storageId) return;
  const active = new Set(after.documents.map(doc => doc.id));
  const deletedDocs = new Set(before.links.map(link => link.documentId).filter(id => !active.has(id)));
  if (!deletedDocs.size) return;
  const candidates = new Set<string>();
  for (const doc of before.documents) {
    if (doc.provider === 'managed' && deletedDocs.has(doc.id)) candidates.add(doc.contentId);
  }
  const retained = new Set(after.contents.map(item => item.relativePath));
  const base = realpathSync(dirname(databasePath));
  for (const item of before.contents) {
    if (!candidates.has(item.id) || retained.has(item.relativePath)) continue;
    // Only validated managed paths from the old book, never a renderer-supplied filename.
    const [, , year, name] = item.relativePath.split('/');
    if (managedPath(before.storageId, Number(year), item.id, name.split('.').pop()!) !== item.relativePath) continue;
    const file = join(base, item.relativePath);
    try {
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.size !== item.byteCount || realpathSync(file) !== file) continue;
      if (after.documents.some(doc => doc.provider === 'file' && doc.filePath === file)) continue;
      if (createHash('sha256').update(readFileSync(file)).digest('hex') === item.sha256) unlinkSync(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('Unable to remove an unused managed copy.');
    }
  }
}
