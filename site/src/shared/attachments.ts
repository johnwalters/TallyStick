// Metadata only. No bytes, open grants or host session tokens are persisted.
export interface ManagedContent {
  id: string;
  relativePath: string;
  byteCount: number;
  sha256: string;
}

export type AttachmentLocator =
  | { provider: 'managed'; contentId: string }
  | { provider: 'file'; filePath: string }
  | { provider: 'web'; url: string };

export type AttachmentDocument = AttachmentLocator & {
  id: string;
  originalName: string;
  mediaType: string;
  createdAtUtc: string;
  modifiedAtUtc: string;
  // Managed documents take size and digest from their content record.
  byteCount?: number;
  sha256?: string;
};

export interface AttachmentLink {
  transactionId: string;
  documentId: string;
  displayOrder: number;
  caption?: string;
}

export interface AttachmentGraph {
  storageId: string;
  contents: ManagedContent[];
  documents: AttachmentDocument[];
  links: AttachmentLink[];
}

export function newAttachmentGraph(): AttachmentGraph {
  return { storageId: crypto.randomUUID(), contents: [], documents: [], links: [] };
}

export const ARCHIVE_FORMAT = {
  version: 1, extension: '.tallybackup', container: 'zip',
  database: 'tallystick.sqlite', manifest: 'manifest.json', index: 'documents.csv',
  maxFileBytes: 50 * 1024 ** 2, maxExpandedBytes: 10 * 1024 ** 3, maxEntries: 10000,
} as const;

export interface ArchiveManifest {
  formatVersion: typeof ARCHIVE_FORMAT.version;
  schemaVersion: number;
  applicationVersion: string;
  buildNumber: number;
  storageId: string;
  companyId: string;
  createdAtUtc: string;
  counts: { transactions: number; documents: number; links: number; managedFiles: number };
  external: { sources: { documentId: string; provider: 'file' | 'web'; location: string }[]; collected: number; linkedOnly: number; unresolvedDocumentIds: string[] };
  files: { relativePath: string; byteCount: number; sha256: string }[];
}

export function managedPath(storageId: string, year: number, contentId: string, extension: string): string {
  if (!uuid(storageId) || !uuid(contentId) || !Number.isInteger(year) || year < 1000 || year > 9999 ||
      !/^[a-z0-9]{1,12}$/.test(extension)) throw new Error('Invalid managed attachment path.');
  return `Attachments/${storageId}/${year}/${contentId}.${extension}`;
}

function uuid(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
}

function requireValid(condition: unknown, field: string): asserts condition {
  if (!condition) throw new Error('Invalid attachment ' + field + '.');
}

// Portable JSON bypasses TypeScript. Reject fields SQLite would silently drop.
function fields(record: object, allowed: readonly string[]): void {
  requireValid(Object.keys(record).every(key => allowed.includes(key)), 'metadata field');
}

function text(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && !/[\x00-\x1f\x7f]/.test(value);
}

function timestamp(value: string): boolean {
  return text(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

function validateSizeAndHash(size?: number, hash?: string): void {
  requireValid(Number.isSafeInteger(size) && size! >= 0, 'byte count');
  requireValid(typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash), 'SHA-256');
}

// The native host, portable recovery and both repositories enforce the same graph.
export function validateAttachments(graph: AttachmentGraph, transactions: ReadonlySet<string>, legacy = false): void {
  requireValid(graph && uuid(graph.storageId) && Array.isArray(graph.contents) &&
    Array.isArray(graph.documents) && Array.isArray(graph.links), 'metadata');
  fields(graph, ['storageId', 'contents', 'documents', 'links']);
  const contents = new Set<string>();
  const hashes = new Set<string>();
  for (const item of graph.contents) {
    requireValid(item && uuid(item.id) && !contents.has(item.id) && (!legacy || !hashes.has(item.sha256)), 'content identity');
    fields(item, ['id', 'relativePath', 'byteCount', 'sha256']);
    validateSizeAndHash(item.byteCount, item.sha256);
    requireValid(text(item.relativePath), 'path');
    const year = Number(item.relativePath.split('/')[2]);
    const extension = item.relativePath.split('.').pop()!;
    requireValid(item.relativePath === managedPath(graph.storageId, year, item.id, extension), 'path');
    contents.add(item.id);
    hashes.add(item.sha256);
  }

  const documents = new Set<string>();
  const usedContents = new Set<string>();
  for (const doc of graph.documents) {
    requireValid(doc && uuid(doc.id) && !documents.has(doc.id), 'document identity');
    fields(doc, ['id', 'provider', 'originalName', 'mediaType', 'createdAtUtc', 'modifiedAtUtc',
      'contentId', 'filePath', 'url', 'byteCount', 'sha256']);
    requireValid(text(doc.originalName) && !/[\\/]/.test(doc.originalName) && text(doc.mediaType), 'document metadata');
    requireValid(timestamp(doc.createdAtUtc) && timestamp(doc.modifiedAtUtc) &&
      doc.modifiedAtUtc >= doc.createdAtUtc, 'timestamp');
    requireValid(['contentId', 'filePath', 'url'].filter(key => key in doc).length === 1, 'locator');
    if (doc.provider === 'managed') {
      requireValid(legacy || !usedContents.has(doc.contentId), 'content owner');
      usedContents.add(doc.contentId);
      requireValid(contents.has(doc.contentId) && doc.byteCount === undefined && doc.sha256 === undefined, 'managed reference');
    } else {
      if (doc.byteCount !== undefined) requireValid(Number.isSafeInteger(doc.byteCount) && doc.byteCount >= 0, 'byte count');
      if (doc.sha256 !== undefined) validateSizeAndHash(doc.byteCount, doc.sha256);
      if (doc.provider === 'file') {
        requireValid(text(doc.filePath) && /^(?:\/|[A-Za-z]:[\\/])/.test(doc.filePath) &&
          !doc.filePath.split(/[\\/]/).includes('..'), 'file reference');
      } else {
        requireValid(doc.provider === 'web' && text(doc.url) && /^https:\/\/[^/]/i.test(doc.url), 'web reference');
        let url: URL;
        try { url = new URL(doc.url); } catch { throw new Error('Invalid attachment URL.'); }
        for (const params of [url.searchParams, new URLSearchParams(url.hash.slice(1))]) {
          params.forEach((_, key) => requireValid(!/(?:token|password|signature|api[_-]?key|^sig$)/i.test(key), 'URL credentials'));
        }
        requireValid(!url.username && !url.password, 'URL credentials');
      }
    }
    documents.add(doc.id);
  }
  const pairs = new Set<string>();
  for (const link of graph.links) {
    requireValid(link && text(link.transactionId) && transactions.has(link.transactionId) &&
      documents.has(link.documentId), 'link target');
    fields(link, ['transactionId', 'documentId', 'displayOrder', 'caption']);
    const pair = legacy ? JSON.stringify([link.transactionId, link.documentId]) : link.documentId;
    requireValid(!pairs.has(pair) && Number.isSafeInteger(link.displayOrder) && link.displayOrder >= 0 &&
      (link.caption === undefined || typeof link.caption === 'string'), 'link');
    pairs.add(pair);
  }
}

export type AttachmentCheck = 'verified' | 'changed' | 'missing' | 'unavailable';
export interface PreparedAttachment {
  operationId: string;
  document: AttachmentDocument;
  content?: ManagedContent;
}

// Host publishes before returning metadata. Finalization consults the authoritative
// book, never a renderer-supplied "committed" flag.
export interface AttachmentStorage {
  readonly session: string;
  prepare(session: string, selectionToken: string, mode: 'managed' | 'linked'): Promise<PreparedAttachment>;
  finish(session: string, operationId: string): Promise<void>;
  verify(session: string, documentId: string): Promise<AttachmentCheck>;
}

export interface ImportDocument {
  rowNumber: number;
  location: string;
  mode: string;
}

export const folderRequired = 'Choose the statement folder to resolve this relative path.';

export function importIssue({location, mode}: ImportDocument): string {
  if (mode === 'skip') return '';
  if (!location || /[\x00-\x1f\\\u202a-\u202e\u2066-\u2069]/.test(location)) return 'Select a valid location.';
  if (/^https:\/\//i.test(location)) {
    try {
      const url = new URL(location);
      if (url.username || url.password) return 'Remove credentials from the link.';
    } catch { return 'Invalid web link.'; }
    return mode === 'linked' ? '' : 'Use a web link.';
  }
  if (/^[a-z][\w+.-]*:|^\/\//i.test(location) || location.split('/').includes('..')) return 'Choose a local file or HTTPS link.';
  const name = location.split('/').pop()!;
  if (!/^.+\.(pdf|jpe?g|png|xlsx)$/i.test(name)) {
    const reason = /\.csv$/i.test(name) ? 'CSV files can import transactions but cannot be attached as receipts.' : 'This attachment type is unsupported.';
    return reason + ' Choose Locate file to select a PDF, JPEG, PNG or XLSX, or Skip attachment to import without it.';
  }
  if (!location.startsWith('/')) return folderRequired;
  return ['managed','linked','retain'].includes(mode) ? '' : 'Select how to save this document.';
}

export class ImportAttachmentError extends Error {
  constructor(readonly index: number, message: string) { super(message); }
}

export interface DocumentTools extends AttachmentStorage {
  pickImportPath(folder: boolean): Promise<string | undefined>;
  prepareManual(session: string, tokens: string[]): Promise<{operationId:string; items:PreparedAttachment[]}>;
  release(tokens: string[]): Promise<void>;
  prepareBatch(session: string, entries: ImportDocument[]): Promise<{operationId: string; items: PreparedAttachment[]} | { failedIndex: number; reason: string }>;
  chooseFiles(): Promise<{ selectionToken: string; name: string }[]>;
  web(url: string): Promise<string>;
  copy(documentId: string): Promise<string>;
  thumbnail(documentId: string): Promise<string>;
  view(documentId: string, action: 'preview' | 'open' | 'reveal'): Promise<void>;
}
