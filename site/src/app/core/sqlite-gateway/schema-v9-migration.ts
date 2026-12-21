import type { Database } from 'sql.js';
import { AttachmentDocument, AttachmentGraph, newAttachmentGraph, validateAttachments } from '../../../shared/attachments';
import { validateSchema8Database } from './schema-v8-migration';

export const SCHEMA_9_VERSION = 9;

export const attachmentTables = [
  `CREATE TABLE attachment_book (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    storage_id TEXT NOT NULL UNIQUE
  )`,
  `CREATE TABLE attachment_content (
    id TEXT PRIMARY KEY NOT NULL,
    relative_path TEXT UNIQUE NOT NULL,
    byte_count INTEGER NOT NULL CHECK(byte_count >= 0),
    sha256 TEXT UNIQUE NOT NULL CHECK(length(sha256) = 64)
  )`,
  `CREATE TABLE attachment_document (
    id TEXT PRIMARY KEY NOT NULL,
    provider TEXT NOT NULL,
    original_name TEXT NOT NULL,
    media_type TEXT NOT NULL,
    created_at_utc TEXT NOT NULL,
    modified_at_utc TEXT NOT NULL,
    content_id TEXT REFERENCES attachment_content(id),
    file_path TEXT,
    url TEXT,
    byte_count INTEGER CHECK(byte_count >= 0),
    sha256 TEXT CHECK(length(sha256) = 64),
    CHECK (
      (provider = 'managed' AND content_id IS NOT NULL AND file_path IS NULL AND url IS NULL AND byte_count IS NULL AND sha256 IS NULL)
      OR (provider = 'file' AND content_id IS NULL AND file_path IS NOT NULL AND url IS NULL)
      OR (provider = 'web' AND content_id IS NULL AND file_path IS NULL AND url IS NOT NULL)
    )
  )`,
  `CREATE TABLE transaction_attachment (
    transaction_id TEXT NOT NULL REFERENCES transaction_record(id),
    document_id TEXT NOT NULL REFERENCES attachment_document(id),
    display_order INTEGER NOT NULL CHECK(display_order >= 0),
    caption TEXT,
    PRIMARY KEY(transaction_id, document_id)
  )`,
];

export function applySchema9Migration(database: Database): void {
  validateSchema8Database(database);
  for (const sql of attachmentTables) database.run(sql);
  database.run('INSERT INTO attachment_book VALUES (1, ?)', [newAttachmentGraph().storageId]);
  database.run('UPDATE schema_version SET version = ?', [SCHEMA_9_VERSION]);
}

type Query = (sql: string) => Record<string, unknown>[];

export function readAttachments(query: Query): AttachmentGraph {
  const book = query('SELECT * FROM attachment_book');
  if (book.length !== 1 || book[0]['singleton'] !== 1) throw new Error('Invalid attachment book identity.');
  return {
    storageId: book[0]['storage_id'] as string,
    contents: query('SELECT id, relative_path AS relativePath, byte_count AS byteCount, sha256 FROM attachment_content ORDER BY rowid') as unknown as AttachmentGraph['contents'],
    documents: query(`SELECT id, provider, original_name AS originalName, media_type AS mediaType,
      created_at_utc AS createdAtUtc, modified_at_utc AS modifiedAtUtc, content_id AS contentId,
      file_path AS filePath, url, byte_count AS byteCount, sha256 FROM attachment_document ORDER BY rowid`)
      .map(row => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)) as AttachmentDocument),
    links: query(`SELECT transaction_id AS transactionId, document_id AS documentId,
      display_order AS displayOrder, caption FROM transaction_attachment ORDER BY rowid`)
      .map(row => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null))) as unknown as AttachmentGraph['links'],
  };
}

export function validateSchema9Database(database: Database): void {
  validateSchema8Database(database, SCHEMA_9_VERSION);
  // Require the versioned DDL, including locator checks, unique keys and FKs.
  for (const sql of attachmentTables) {
    const name = sql.split(' ')[2];
    const actual = database.exec(`SELECT sql FROM sqlite_master WHERE type='table' AND name='${name}'`)[0]?.values[0]?.[0];
    if (actual !== sql) throw new Error('Invalid schema 9 attachment table: ' + name);
  }
  const graph = databaseAttachments(database);
  const ids = new Set<string>();
  if (graph.links.length) {
    for (const [id] of database.exec('SELECT id FROM transaction_record')[0]?.values ?? []) ids.add(String(id));
  }
  validateAttachments(graph, ids, true);
}

export function databaseAttachments(database: Database): AttachmentGraph {
  return readAttachments(sql => {
    const result = database.exec(sql)[0];
    return result?.values.map(values => Object.fromEntries(result.columns.map((key, i) => [key, values[i]]))) ?? [];
  });
}

type Execute = (sql: string, parameters: (string | number | null)[]) => void;

// Called after transaction_record is rebuilt within the same SQLite transaction.
export function writeAttachments(graph: AttachmentGraph, execute: Execute): void {
  execute('UPDATE attachment_book SET storage_id = ? WHERE singleton = 1', [graph.storageId]);
  for (const content of graph.contents) {
    execute('INSERT INTO attachment_content VALUES (?,?,?,?)',
      [content.id, content.relativePath, content.byteCount, content.sha256]);
  }
  for (const doc of graph.documents) {
    execute('INSERT INTO attachment_document VALUES (?,?,?,?,?,?,?,?,?,?,?)', [
      doc.id, doc.provider, doc.originalName, doc.mediaType, doc.createdAtUtc, doc.modifiedAtUtc,
      doc.provider === 'managed' ? doc.contentId : null,
      doc.provider === 'file' ? doc.filePath : null,
      doc.provider === 'web' ? doc.url : null,
      doc.byteCount ?? null, doc.sha256 ?? null,
    ]);
  }
  for (const link of graph.links) {
    execute('INSERT INTO transaction_attachment VALUES (?,?,?,?)',
      [link.transactionId, link.documentId, link.displayOrder, link.caption ?? null]);
  }
}
