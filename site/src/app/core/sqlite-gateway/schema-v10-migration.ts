import type { Database } from 'sql.js';
import { managedPath, validateAttachments } from '../../../shared/attachments';
import { validateSchema8Database } from './schema-v8-migration';
import { attachmentTables, databaseAttachments, validateSchema9Database, writeAttachments } from './schema-v9-migration';

export const SCHEMA_10_VERSION = 10;
const tables = [
  attachmentTables[1].replace('sha256 TEXT UNIQUE', 'sha256 TEXT'),
  attachmentTables[2].replace('content_id TEXT REFERENCES', 'content_id TEXT UNIQUE REFERENCES'),
  attachmentTables[3].replace('document_id TEXT NOT NULL REFERENCES', 'document_id TEXT NOT NULL UNIQUE REFERENCES'),
];

export function applySchema10Migration(db: Database): void {
  validateSchema9Database(db);
  const graph = databaseAttachments(db);
  const documents = new Map(graph.documents.map(doc => [doc.id, doc]));
  const owned = new Set<string>();
  for (const link of graph.links) {
    if (owned.has(link.documentId)) {
      const duplicate = { ...documents.get(link.documentId)!, id: crypto.randomUUID() };
      graph.documents.push(duplicate);
      link.documentId = duplicate.id;
    }
    owned.add(link.documentId);
  }
  const contents = new Map(graph.contents.map(item => [item.id, item]));
  const used = new Set<string>();
  for (const doc of graph.documents) {
    if (doc.provider !== 'managed') continue;
    if (used.has(doc.contentId)) {
      const item = contents.get(doc.contentId)!;
      const id = crypto.randomUUID();
      const relativePath = managedPath(graph.storageId, Number(item.relativePath.split('/')[2]), id, item.relativePath.split('.').pop()!);
      graph.contents.push({ ...item, id, relativePath });
      doc.contentId = id;
    }
    used.add(doc.contentId);
  }
  db.run('DROP TABLE transaction_attachment; DROP TABLE attachment_document; DROP TABLE attachment_content');
  for (const sql of tables) db.run(sql);
  writeAttachments(graph, (sql, params) => db.run(sql, params));
  db.run('UPDATE schema_version SET version = 10');
  validateSchema10Database(db);
}

export function validateSchema10Database(db: Database): void {
  validateSchema8Database(db, SCHEMA_10_VERSION);
  for (const sql of [attachmentTables[0], ...tables]) {
    const name = sql.split(' ')[2];
    if (db.exec("SELECT sql FROM sqlite_master WHERE type='table' AND name='" + name + "'")[0]?.values[0]?.[0] !== sql) {
      throw new Error('Invalid schema 10 attachment table: ' + name);
    }
  }
  const graph = databaseAttachments(db);
  const ids = new Set<string>();
  if (graph.links.length) for (const [id] of db.exec('SELECT id FROM transaction_record')[0]?.values ?? []) ids.add(String(id));
  validateAttachments(graph, ids);
}
