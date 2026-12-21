import { CURRENT_SQLITE_SCHEMA_VERSION } from '../shared/schema-version';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Database, SqlJsStatic } from 'sql.js';
import { APP_BUILD_NUMBER, APP_RELEASE_VERSION } from '../shared/app-build';
import { ARCHIVE_FORMAT as format, ArchiveManifest, AttachmentGraph, managedPath } from '../shared/attachments';
import { databaseAttachments, SCHEMA_9_VERSION } from '../app/core/sqlite-gateway/schema-v9-migration';
import { inspectFile } from './attachment-files';
import { FileAttachmentProvider, WebAttachmentProvider } from './attachment-providers';
import { ArchiveOptions } from './archive-collection';
import { digest, pack, Progress, unpack } from './archive-zip';

export async function temporary<T>(work: (directory: string) => Promise<T>) {
  const directory = await fs.mkdtemp(join(await fs.realpath(tmpdir()), 'tallystick-archive-'));
  try { return await work(directory); }
  finally { await fs.rm(directory, { force: true, recursive: true }); }
}

function summary(db: Database, graph: AttachmentGraph) {
  const one = (query: string) => db.exec(query)[0].values[0][0];
  return {
    companyId: String(one('SELECT id FROM company')),
    storageId: graph.storageId,
    schemaVersion: Number(one('SELECT version FROM schema_version')),
    counts: { transactions: db.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='transaction_record'")[0] ? Number(one('SELECT count(*) FROM transaction_record')) : 0, documents: graph.documents.length,
      links: graph.links.length, managedFiles: graph.contents.length },
  };
}

function index(graph: AttachmentGraph) {
  const paths = new Map(graph.contents.map(c => [c.id, c.relativePath]));
  const docs = new Map(graph.documents.map(d => [d.id, d]));
  const quote = (s: string) => '"' + (/^\s*[=+@-]/.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"';
  const rows = graph.links.map(link => {
    const doc = docs.get(link.documentId)!;
    return [link.transactionId, doc.id, doc.originalName, doc.provider, doc.provider === 'managed' ? paths.get(doc.contentId)! : ''].map(quote).join(',');
  });
  return Buffer.from(['Transaction,Document,Original name,Provider,Stored file', ...rows, ''].join('\r\n'));
}

async function storeFile(source: string, folder: string, relative: string) {
  const target = join(folder, relative);
  await fs.mkdir(dirname(target), { recursive: true, mode: 0o700 });
  return inspectFile(source, { path: target, created() {} });
}

export async function copyManaged(graph: AttachmentGraph, source: string, folder?: string, progress: Progress = {}, originalPaths?: Map<string, string>) {
  let count = 0;
  for (const item of graph.contents) {
    progress.signal?.throwIfAborted();
    progress.report?.('Checking document ' + ++count + ' of ' + graph.contents.length);
    try {
      const file = join(source, originalPaths?.get(item.sha256) ?? item.relativePath);
      const copy = folder ? await storeFile(file, folder, item.relativePath) : await inspectFile(file);
      if (copy.sha256 !== item.sha256 || copy.byteCount !== item.byteCount) throw new Error();
    } catch {
      const docs = graph.documents.filter(d => d.provider === 'managed' && d.contentId === item.id);
      const transactions = graph.links.filter(l => docs.some(d => d.id === l.documentId)).map(l => l.transactionId);
      throw new Error('Missing or changed document “' + (docs[0]?.originalName ?? basename(item.relativePath)) +
        '”. Recover the original document or choose a different backup. Affected transactions: ' + (transactions.join(', ') || 'none'));
    }
  }
}

export class BookArchive {
  constructor(private readonly sql: SqlJsStatic, private readonly validate: (bytes: Uint8Array) => void) {}

  read<T>(bytes: Uint8Array, work: (db: Database, graph: AttachmentGraph) => T) {
    this.validate(bytes);
    const db = new this.sql.Database(new Uint8Array(bytes));
    try {
      if (db.exec("SELECT name FROM sqlite_master WHERE type='trigger'")[0]) throw new Error('Unexpected database triggers.');
      // Pre-migration backups preserve the exact legacy image. No document
      // storage exists until the staged copy is migrated at restore time.
      if (Number(db.exec('SELECT version FROM schema_version')[0].values[0][0]) < SCHEMA_9_VERSION) {
        if (db.exec("SELECT name FROM sqlite_master WHERE name IN ('attachment_book','attachment_document','attachment_content','transaction_attachment')")[0]) {
          throw new Error('Unexpected attachment data in a legacy book.');
        }
        return work(db, { storageId: '', contents: [], documents: [], links: [] });
      }
      return work(db, databaseAttachments(db));
    } finally { db.close(); }
  }

  async create(bytes: Uint8Array, source: string, target: string, now: Date, options: ArchiveOptions = {}) {
    return temporary(async folder => {
      const graph = this.read(bytes, (_, g) => g);
      options.signal?.throwIfAborted();
      const collected: ArchiveManifest['external']['sources'] = [];
      const unresolvedDocumentIds: string[] = [];
      const linked = new Set(graph.links.map(l => l.documentId));
      let total = graph.contents.reduce((size, c) => size + c.byteCount, bytes.length);
      if (total > format.maxExpandedBytes || graph.contents.length + 3 > format.maxEntries) throw new Error('Book exceeds archive limits.');
      if (graph.contents.length) await copyManaged(graph, await fs.realpath(source), folder, options);
      const db = new this.sql.Database(new Uint8Array(bytes));
      let snapshot: Buffer;
      try {
        for (const doc of graph.documents) {
          if (doc.provider === 'managed' || !linked.has(doc.id) || !await options.approve?.(structuredClone(doc))) continue;
          for (;;) {
            options.signal?.throwIfAborted();
            let result;
            try {
              result = await temporary(async temp => {
                const provider = doc.provider === 'file' ? new FileAttachmentProvider(doc.filePath) : new WebAttachmentProvider(doc.url);
                const file = await provider.resolve(temp, options.signal);
                const staged = join(temp, 'source' + extname(file));
                const info = await inspectFile(file, { path: staged, created() {} });
                if (doc.sha256 && doc.sha256 !== info.sha256) throw new Error('Source changed.');
                const found = Number(db.exec("SELECT version FROM schema_version")[0].values[0][0]) === 9 && graph.contents.find(c => c.sha256 === info.sha256);
                if (found) return { item: found, type: info.mediaType };
                const id = randomUUID();
                const relativePath = managedPath(graph.storageId, now.getUTCFullYear(), id, info.extension);
                if (total + info.byteCount > format.maxExpandedBytes || graph.contents.length + 4 > format.maxEntries) throw new Error('Archive limit exceeded.');
                const item = { id, relativePath, byteCount: info.byteCount, sha256: info.sha256 };
                await storeFile(staged, folder, relativePath);
                return { item, type: info.mediaType };
              });
            } catch {
              options.signal?.throwIfAborted();
              const decision = await options.failed?.(doc);
              if (decision === 'retry') continue;
              if (decision !== 'retain') throw new Error('Collection stopped. Retry or explicitly retain the link.');
              unresolvedDocumentIds.push(doc.id);
              break;
            }
            const { item, type } = result;
            if (!graph.contents.some(c => c.id === item.id)) {
              graph.contents.push(item);
              total += item.byteCount;
              db.run('INSERT INTO attachment_content VALUES (?,?,?,?)', [item.id, item.relativePath, item.byteCount, item.sha256]);
            }
            collected.push({ documentId: doc.id, provider: doc.provider, location: doc.provider === 'web' ? doc.url : doc.filePath });
            db.run("UPDATE attachment_document SET provider='managed', media_type=?, content_id=?, file_path=NULL, url=NULL, byte_count=NULL, sha256=NULL WHERE id=?", [type, item.id, doc.id]);
            break;
          }
        }
        snapshot = Buffer.from(collected.length ? db.export() : bytes);
      } finally { db.close(); }
      const final = this.read(snapshot, (db, graph) => ({ graph, info: summary(db, graph) }));
      const csv = index(final.graph);
      const files = [ { relativePath: format.database, byteCount: snapshot.length, sha256: digest(snapshot) },
        { relativePath: format.index, byteCount: csv.length, sha256: digest(csv) },
        ...final.graph.contents.map(({ relativePath, byteCount, sha256 }) => ({ relativePath, byteCount, sha256 })) ];
      const manifest: ArchiveManifest = { ...final.info, files, formatVersion: format.version,
        applicationVersion: APP_RELEASE_VERSION, buildNumber: APP_BUILD_NUMBER, createdAtUtc: now.toISOString(),
        external: { collected: collected.length, sources: collected, unresolvedDocumentIds,
          linkedOnly: final.graph.documents.filter(d => linked.has(d.id) && d.provider !== 'managed').length } };
      await fs.writeFile(join(folder, format.database), snapshot);
      await fs.writeFile(join(folder, format.index), csv);
      const partial = target + '.' + randomUUID() + '.tmp';
      try {
        options.report?.('Writing backup');
        await pack(folder, partial, manifest, options);
        await this.inspect(partial, async result => {
          if (!isDeepStrictEqual(result.manifest, manifest)) throw new Error('Archive verification failed.');
        }, options);
        options.signal?.throwIfAborted();
        try { await fs.link(partial, target); }
        catch (error) {
          if (!['ENOTSUP','EOPNOTSUPP','EPERM','ENOSYS'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
          await fs.copyFile(partial, target, fs.constants.COPYFILE_EXCL);
          try { await this.inspect(target, async result => {
            if (!isDeepStrictEqual(result.manifest, manifest)) throw new Error('Archive publication failed.');
          }); } catch (e) { await fs.unlink(target); throw e; }
        }
        return manifest;
      } finally { await fs.rm(partial, { force: true }); }
    });
  }

  async inspect<T>(file: string, work: (result: { folder: string; bytes: Buffer; manifest: ArchiveManifest; name: string }) => Promise<T>, progress: Progress = {}) {
    return temporary(async folder => {
      const files = await unpack(file, folder, progress);
      const manifest: ArchiveManifest = JSON.parse(await fs.readFile(join(folder, format.manifest), 'utf8'));
      if (manifest?.formatVersion !== format.version || !Number.isInteger(manifest.schemaVersion) || manifest.schemaVersion < 1 || manifest.schemaVersion > CURRENT_SQLITE_SCHEMA_VERSION ||
          !Number.isSafeInteger(manifest.buildNumber) || manifest.buildNumber < 0 || typeof manifest.applicationVersion !== 'string' ||
          !manifest.applicationVersion || new Date(manifest.createdAtUtc).toISOString() !== manifest.createdAtUtc ||
          !isDeepStrictEqual(manifest.files, files)) throw new Error('Unsupported archive or damaged inventory.');
      const bytes = await fs.readFile(join(folder, format.database));
      const { graph, info, name } = this.read(bytes, (db, graph) => ({ graph, info: summary(db, graph),
        name: String(db.exec(manifest.schemaVersion >= 6 ? 'SELECT display_name FROM company_profile' : 'SELECT name FROM company')[0].values[0][0]) }));
      const linked = new Set(graph.links.map(l => l.documentId));
      const external = graph.documents.filter(d => linked.has(d.id) && d.provider !== 'managed');
      const coverage = manifest.external;
      const inventory = new Map(files.map(f => [f.relativePath, f]));
      if (info.schemaVersion !== manifest.schemaVersion || info.companyId !== manifest.companyId || info.storageId !== manifest.storageId ||
          !isDeepStrictEqual(info.counts, manifest.counts) || files.length !== graph.contents.length + 2 ||
          !Array.isArray(coverage?.sources) || !Array.isArray(coverage.unresolvedDocumentIds) ||
          coverage.collected !== coverage.sources.length || coverage.linkedOnly !== external.length ||
          new Set(coverage.sources.map(s => s.documentId)).size !== coverage.collected ||
          coverage.sources.some(s => !linked.has(s.documentId) || !graph.documents.some(d => d.id === s.documentId && d.provider === 'managed') ||
            !['file','web'].includes(s.provider) || typeof s.location !== 'string') ||
          coverage.unresolvedDocumentIds.some(id => !external.some(d => d.id === id)) ||
          graph.contents.some(c => inventory.get(c.relativePath)?.sha256 !== c.sha256 || inventory.get(c.relativePath)?.byteCount !== c.byteCount) ||
          !(await fs.readFile(join(folder, format.index))).equals(index(graph))) throw new Error('Archive does not match the book and its documents.');
      await copyManaged(graph, folder, undefined, progress);
      return work({ folder, bytes, manifest, name });
    });
  }
}
