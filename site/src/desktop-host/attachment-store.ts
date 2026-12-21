import { FileAttachmentProvider, ManagedAttachmentProvider } from './attachment-providers';
import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, open, readdir, realpath, unlink } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import {
  ImportDocument, ImportAttachmentError, importIssue, AttachmentCheck, AttachmentDocument, AttachmentGraph, AttachmentStorage,
  managedPath, ManagedContent, PreparedAttachment, validateAttachments,
} from '../shared/attachments';
import { AttachmentFileError, inspectFile } from './attachment-files';

type Selection = { file: string } | { url: string };

async function syncDirectory(directory: string) {
  const handle = await open(directory, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}

async function directory(parent: string, name: string, create = false) {
  const target = join(parent, name);
  if (create) {
    try { await mkdir(target, { mode: 0o700 }); await syncDirectory(parent); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  if (!(await lstat(target)).isDirectory() || await realpath(target) !== target) {
    throw new AttachmentFileError('The attachment folder is unsafe. Choose a local book folder.');
  }
  return target;
}

// One host-owned store per open book. readBook must always read the authoritative
// persisted image, including after a renderer write or an interrupted operation.
export class AttachmentStore implements AttachmentStorage {
  readonly session = randomUUID();
  private readonly selections = new Map<string, Selection>();
  private active?: { id: string; stage?: string; batch?: string[] };
  private closed = false;

  private constructor(private readonly base: string, private readonly storageId: string,
    private readonly readBook: () => AttachmentGraph) {}

  static async open(databasePath: string, readBook: () => AttachmentGraph) {
    if (!isAbsolute(databasePath)) throw new Error('Select an absolute database path.');
    const base = dirname(await realpath(databasePath));
    const { storageId } = readBook();
    validateAttachments({ storageId, contents: [], documents: [], links: [] }, new Set());
    const store = new AttachmentStore(base, storageId, readBook);
    await store.recover();
    return store;
  }

  close() {
    if (this.active) throw new Error('Finish the attachment operation before switching books.');
    this.closed = true;
    this.selections.clear();
  }

  private book(session: string) {
    if (this.closed || session !== this.session) throw new Error('Reopen this book and select the document again.');
    const book = this.readBook();
    if (book.storageId !== this.storageId) throw new Error('The active book changed.');
    return book;
  }

  // Native picker callback only. No renderer-supplied path is accepted.
  async chooseFiles(session: string, picker: () => Promise<readonly string[]>) {
    this.book(session);
    const files = await picker();
    this.book(session);
    return files.map(file => {
      if (!isAbsolute(file)) throw new Error('Choose a file using the file picker.');
      const selectionToken = randomUUID();
      this.selections.set(selectionToken, { file });
      return { selectionToken, name: basename(file) };
    });
  }

  selectWeb(session: string, url: string) {
    this.book(session);
    const token = randomUUID();
    this.selections.set(token, { url });
    return token;
  }

  private async root(create = false) {
    return directory(await directory(this.base, 'Attachments', create), this.storageId, create);
  }

  private async location(item: ManagedContent) {
    const [, , year, name] = item.relativePath.split('/');
    if (managedPath(this.storageId, Number(year), item.id, extname(name).slice(1)) !== item.relativePath) {
      throw new Error('Invalid managed file reference.');
    }
    return join(await directory(await this.root(), year), name);
  }

  async prepare(session: string, token: string, mode: 'managed' | 'linked'): Promise<PreparedAttachment> {
    this.book(session);
    if (this.active) throw new Error('An attachment is being saved. Try again when it finishes.');
    const choice = this.selections.get(token);
    if (!choice || !['linked', 'managed'].includes(mode)) throw new Error('Select the document again.');
    this.selections.delete(token);
    const operationId = randomUUID();
    this.active = { id: operationId };
    const time = new Date().toISOString();
    const common = { id: randomUUID(), createdAtUtc: time, modifiedAtUtc: time };
    try {
      let document: AttachmentDocument;
      let content: ManagedContent | undefined;
      if ('url' in choice) {
        if (mode !== 'linked') throw new AttachmentFileError('Save this website as a link.');
        document = { ...common, provider: 'web', url: choice.url, originalName: 'Web link', mediaType: 'text/uri-list' };
      } else {
        const originalName = basename(choice.file);
        const year = time.slice(0, 4);
        if (mode === 'managed') {
          const staging = await directory(await this.root(true), '.staging', true);
          const extension = extname(originalName).slice(1).toLowerCase();
          const relativePath = managedPath(this.storageId, Number(year), operationId, extension);
          const stage = join(staging, year + '-' + basename(relativePath));
          const active = this.active;
          const { byteCount, sha256, mediaType } = await inspectFile(choice.file, { path: stage, created: () => active.stage = stage });
          await syncDirectory(staging);
          const copy = await inspectFile(stage);
          if (copy.byteCount !== byteCount || copy.sha256 !== sha256) throw new Error('Copy verification failed.');
          content = { id: operationId, relativePath, byteCount, sha256 };
          const folder = await directory(await this.root(), year, true);
          // Exclusive publication. The second name of this inode is the recovery journal.
          await link(stage, join(folder, basename(relativePath)));
          await syncDirectory(folder);
          document = { ...common, originalName, mediaType, provider: 'managed', contentId: content.id };
        } else {
          const { mediaType, byteCount, sha256 } = await inspectFile(choice.file);
          document = { ...common, originalName, mediaType, byteCount, sha256, provider: 'file', filePath: choice.file };
        }
      }
      this.book(session);
      validateAttachments({ storageId: this.storageId, contents: content ? [content] : [], documents: [document], links: [] }, new Set());
      return { operationId, document, content: content && { ...content } };
    } catch (error) {
      await this.finish(session, operationId).catch(() => undefined);
      if (error instanceof AttachmentFileError) throw error;
      const failure = error as NodeJS.ErrnoException;
      if ('file' in choice && failure.code === 'ENOENT' && failure.path === choice.file) {
        throw new AttachmentFileError('File not found. Check that the drive is connected.');
      }
      throw new Error('Cannot save this attachment. Check the location, file type, permissions and available disk space.');
    }
  }

  release(tokens: string[]) {
    for (const token of tokens) this.selections.delete(token);
  }

  async prepareManual(session: string, tokens: string[]) {
    this.book(session);
    if (this.active || new Set(tokens).size !== tokens.length) throw Error('Check the selected receipts.');
    const operationId = randomUUID();
    const batch: string[] = [];
    const items: PreparedAttachment[] = [];
    try {
      for (const token of tokens) {
        const selection = this.selections.get(token);
        if (!selection) throw Error('Select this receipt again.');
        // Keep the original grant until the draft is saved or cancelled.
        const copy = randomUUID();
        this.selections.set(copy, selection);
        const item = await this.prepare(session, copy, 'file' in selection ? 'managed' : 'linked');
        const stage = this.takeStage();
        if (stage) batch.push(stage);
        items.push(item);
      }
      this.active = {id:operationId,batch};
      return {operationId,items};
    } catch (e) {
      this.active = {id:operationId,batch};
      await this.finish(session,operationId);
      throw Error('Attachment ' + (items.length+1) + ' · ' + (e as Error).message + ' Retry or remove this attachment.');
    }
  }

  async prepareBatch(session: string, entries: ImportDocument[], approve: (paths: string[]) => Promise<boolean>) {
    this.book(session);
    if (this.active) throw new Error('Finish the current document first.');
    for (const entry of entries) {
      const issue = importIssue(entry);
      if (issue || entry.mode === 'skip') throw new Error('Row ' + entry.rowNumber + ' — ' + (issue || 'Invalid selection.'));
    }
    const paths = entries.filter(e => e.mode !== 'retain' && isAbsolute(e.location)).map(e => e.location);
    if (paths.length && !await approve([...new Set(paths)])) throw new Error('File access cancelled. Nothing was imported.');
    this.book(session);
    const operationId = randomUUID();
    const batch: string[] = [];
    const items: PreparedAttachment[] = [];
    const byRow = new Map<string, PreparedAttachment>();
    for (const [index, {rowNumber, location, mode}] of entries.entries()) {
      const key = rowNumber + ":" + mode + ':' + location;
      try {
        let item = byRow.get(key);
        if (!item) {
          if (mode === 'retain') {
            const now = new Date().toISOString();
            const document: AttachmentDocument = { id: randomUUID(), provider: 'file', filePath: location,
              originalName: basename(location), mediaType: 'application/octet-stream', createdAtUtc: now, modifiedAtUtc: now };
            validateAttachments({storageId: this.storageId, documents: [document], contents: [], links: []}, new Set());
            item = {operationId, document};
          } else {
            const token = isAbsolute(location)
              ? (await this.chooseFiles(session, async () => [location]))[0].selectionToken
              : this.selectWeb(session, location);
            item = await this.prepare(session, token, mode === 'managed' ? 'managed' : 'linked');
            const stage = this.takeStage();
            if (stage) batch.push(stage);
          }
          byRow.set(key, item);
        }
        items.push(item);
      } catch (error) {
        this.active = { id: operationId, batch };
        await this.finish(session, operationId).catch(() => undefined);
        const reason = error instanceof AttachmentFileError ? error.message :
          isAbsolute(location) ? 'Could not save this file. Check file access and available disk space.' : 'Could not save this web link.';
        throw new ImportAttachmentError(index, 'Row ' + rowNumber + ' · ' + reason);
      }
    }
    this.active = {id: operationId, batch};
    return {operationId, items};
  }

  private takeStage() {
    const stage = this.active!.stage;
    this.active = undefined;
    return stage;
  }

  async finish(session: string, operationId: string) {
    if (session !== this.session || operationId !== this.active?.id) throw new Error('Unknown attachment operation.');
    try {
      for (const stage of this.active.batch ?? []) await this.cleanup(basename(stage));
      if (this.active.stage) await this.cleanup(basename(this.active.stage));
    } finally { this.active = undefined; }
  }

  private async recover() {
    let names: string[];
    try { names = await readdir(await directory(await this.root(), '.staging')); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    for (const name of names) await this.cleanup(name);
  }

  private async cleanup(name: string) {
    const match = /^(\d{4})-([a-f0-9-]{36})\.([a-z0-9]{1,12})$/.exec(name);
    if (!match) return;
    const [, year, id, extension] = match;
    const relative = managedPath(this.storageId, Number(year), id, extension);
    const root = await this.root();
    const staging = await directory(root, '.staging');
    const stage = join(staging, name);
    const stat = await lstat(stage, { bigint: true }).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    });
    if (!stat?.isFile()) return;
    try {
      const folder = await directory(root, year);
      const file = join(folder, basename(relative));
      const published = await lstat(file, { bigint: true });
      if (published.isFile() && published.ino === stat.ino && published.dev === stat.dev &&
          !this.book(this.session).contents.some(item => item.relativePath === relative)) {
        await unlink(file);
        await syncDirectory(folder);
      }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    await unlink(stage);
    await syncDirectory(staging);
  }

  get busy() { return !!this.active; }

  async resolve(session: string, documentId: string) {
    const graph = this.book(session);
    const document = graph.documents.find(d => d.id === documentId);
    if (!document || !graph.links.some(l => l.documentId === documentId)) throw new Error('Document no longer attached.');
    if (document.provider === 'web') return { document };
    const state = await this.verify(session, documentId);
    if (state !== 'verified') throw new Error(state === 'changed' ? 'The document changed. Check it and choose Replace.' :
      'The file is unavailable. Reconnect the drive, choose Relink or recover the original from an archive.');
    const content = document.provider === 'managed' ? graph.contents.find(c => c.id === document.contentId) : undefined;
    const provider = document.provider === 'file' ? new FileAttachmentProvider(document.filePath) :
      new ManagedAttachmentProvider(() => this.location(content!));
    const file = await provider.resolve();
    const info = await inspectFile(file);
    if (info.mediaType !== document.mediaType || info.sha256 !== (content ?? document).sha256) throw new Error('The document changed. Choose Replace.');
    return { document, file, info };
  }

  async verify(session: string, documentId: string): Promise<AttachmentCheck> {
    const graph = this.book(session);
    const doc = graph.documents.find(item => item.id === documentId);
    if (!doc || !graph.links.some(l => l.documentId === documentId)) throw new Error('Document is no longer attached.');
    if (doc.provider === 'web') return 'unavailable'; // Never fetch a URL in the background.
    const item = doc.provider === 'managed' ? graph.contents.find(c => c.id === doc.contentId) : doc;
    if (!item) return 'missing';
    if (!item.sha256) return 'unavailable';
    try {
      const file = 'relativePath' in item ? await this.location(item) : item.filePath;
      const result = await inspectFile(file);
      return result.sha256 === item.sha256 && result.byteCount === item.byteCount ? 'verified' : 'changed';
    } catch (error) {
      if (error instanceof AttachmentFileError) return 'changed';
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unavailable';
    }
  }
}
