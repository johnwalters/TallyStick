import { NewBookInput } from '../shared/book-templates';
import { templateDatabase } from '../app/core/sqlite-gateway/template-book';
import { SCHEMA_10_VERSION, validateSchema10Database } from '../app/core/sqlite-gateway/schema-v10-migration';
import { migrateDatabase } from '../app/core/sqlite-gateway/migrate-database';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { ArchiveManifest } from '../shared/attachments';
import { BookArchive, copyManaged } from './book-archive';
import { ArchiveOptions } from './archive-collection';
import { digest, Progress } from './archive-zip';
import { SCHEMA_9_VERSION, validateSchema9Database } from '../app/core/sqlite-gateway/schema-v9-migration';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { Database, SqlJsStatic } from 'sql.js';
import { CURRENT_SQLITE_SCHEMA_VERSION } from '../shared/schema-version';
import { validateSchema6Database, validateSchema7Database } from '../app/core/sqlite-gateway/schema-v7-migration';
import { SCHEMA_8_VERSION, validateSchema8Database } from '../app/core/sqlite-gateway/schema-v8-migration';

export const DEFAULT_BACKUP_TIME_ZONE = 'UTC';

interface BookSettings {
  displayName?: string;
  originalPath?: string;
  backupDirectory?: string;
  latestVerifiedBackupPath?: string;
  latestVerifiedBackupAtUtc?: string;
  backupTimeZone?: string;
}

interface DatabaseLocationSettings {
  version: 2;
  activation?: { target: string; digest: string; replace: boolean };
  currentDatabasePath: string;
  databases: Record<string, BookSettings>;
}

export interface DatabaseLocations extends BookSettings {
  recentDatabases: { path: string; name: string }[];
  originalPath?: string;
  currentDatabasePath: string;
  backupDirectory?: string;
  latestVerifiedBackupPath?: string;
  latestVerifiedBackupAtUtc?: string;
  backupTimeZone: string;
}

export interface DatabaseFileOperationResult {
  operation: 'SELECT' | 'BACKUP' | 'RELOCATE' | 'RESTORE';
  path: string;
  completedAtUtc: string;
  safetyBackupPath?: string;
  restartRequired: boolean;
}

export class DatabaseLifecycleManager {
  constructor(
    private readonly sql: SqlJsStatic,
    private readonly settingsPath: string,
    private readonly defaultDatabasePath: string,
    private readonly now: () => Date = () => new Date(),
    private readonly defaultBackupTimeZone = DEFAULT_BACKUP_TIME_ZONE,
  ) {}

  private get archives() { return new BookArchive(this.sql, bytes => this.validateDatabase(bytes)); }

  private graph(bytes: Uint8Array) {
    return this.schemaVersion(bytes) >= SCHEMA_9_VERSION ? this.archives.read(bytes, (_, graph) => graph) : undefined;
  }

  async inspectArchive(source: string, progress: Progress = {}) {
    return this.archives.inspect(source, async ({ name, manifest }) => ({ name, manifest }), progress);
  }

  async restoreArchive(source: string, expected: ArchiveManifest, destination?: string, current?: Uint8Array, progress: Progress = {}) {
    return this.archives.inspect(source, async ({ folder, bytes, manifest, name }) => {
      if (!isDeepStrictEqual(expected, manifest)) throw new Error('The archive changed. Select it again.');
      const before = await this.readSettings();
      if (!destination && !current) throw new Error('Choose a new database file.');
      const target = destination ? await this.newTarget(destination, before) : before.currentDatabasePath;
      const safety = destination ? undefined : await this.backup(current!, 'PRE_RESTORE');
      const settings = await this.readSettings();
      if (destination) settings.databases[target] = { displayName: name };
      else settings.databases[target].displayName = name;
      settings.currentDatabasePath = target;
      await this.activate(this.stagedSnapshot(bytes), folder, settings, !destination, progress, this.legacyPaths(bytes));
      return { operation: 'RESTORE' as const, path: target, safetyBackupPath: safety?.path, restartRequired: true, completedAtUtc: this.now().toISOString() };
    }, progress);
  }

  async createBook(destination: string, input: NewBookInput) {
    const settings = await this.readSettings();
    const target = await this.newTarget(destination, settings);
    const image = templateDatabase(this.sql, input);
    this.validateDatabase(image);
    settings.databases[target] = { displayName: input.name.trim() };
    settings.currentDatabasePath = target;
    await this.activate(image, path.dirname(target), settings, false);
  }

  private async newTarget(destination: string, settings: DatabaseLocationSettings) {
    const target = await this.livePath(this.sqlitePath(destination), settings);
    if (settings.databases[target]) throw new Error('Choose a new file for the restored book.');
    await fs.lstat(target).then(() => { throw new Error('A file already exists there. Choose a new file (EEXIST).'); },
      error => { if (error.code !== 'ENOENT') throw error; });
    return target;
  }

  // Publish immutable files under a fresh storage identity before atomically
  // installing their SQLite references. The old tree is never overwritten.
  private stagedSnapshot(bytes: Uint8Array) {
    this.validateDatabase(bytes);
    if (this.schemaVersion(bytes) === CURRENT_SQLITE_SCHEMA_VERSION) return bytes;
    const db = new this.sql.Database(new Uint8Array(bytes));
    try {
      db.run('PRAGMA foreign_keys=ON');
      if (db.exec("SELECT name FROM sqlite_master WHERE type='trigger'")[0]) throw new Error('Unexpected database triggers.');
      const ledger = (d: Database) => ['transaction_record', 'posting_split'].map(table =>
        d.exec('SELECT id,amount_minor FROM ' + table + ' ORDER BY id')[0]?.values ?? []);
      const before = ledger(db);
      migrateDatabase(db);
      const image = db.export();
      this.archives.read(image, reopened => {
        if (!isDeepStrictEqual(before, ledger(reopened))) throw new Error('Migration changed the ledger.');
      });
      return image;
    } finally { db.close(); }
  }

  private legacyPaths(bytes: Uint8Array) {
    if (this.schemaVersion(bytes) !== SCHEMA_9_VERSION) return undefined;
    return new Map(this.graph(bytes)!.contents.map(item => [item.sha256, item.relativePath]));
  }

  // Run after verifying the pre-migration archive. Only shared managed files
  // need a new storage tree. All other books can upgrade in place.
  async upgradeAttachments(bytes: Uint8Array) {
    const paths = this.legacyPaths(bytes);
    if (!paths) return bytes;
    const image = this.stagedSnapshot(bytes);
    const settings = await this.readSettings();
    const file = settings.currentDatabasePath;
    if (this.graph(image)!.contents.length === paths.size) {
      await this.writeVerifiedDatabase(file, image, true);
      return image;
    }
    await this.activate(image, path.dirname(file), settings, true, {}, paths);
    return new Uint8Array(await fs.readFile(file));
  }

  private async activate(bytes: Uint8Array, source: string, next: DatabaseLocationSettings, replace: boolean,
    progress: Progress = {}, originalPaths?: Map<string, string>) {
    const target = next.currentDatabasePath;
    const graph = this.graph(bytes);
    if (!graph?.contents.length) {
      progress.signal?.throwIfAborted();
      await this.writeVerifiedDatabase(target, bytes, replace);
      if (!replace) await this.writeSettings(next);
      return;
    }
    const storage = randomUUID();
    const db = new this.sql.Database(new Uint8Array(bytes));
    let image: Uint8Array;
    try {
      db.run('UPDATE attachment_book SET storage_id=?', [storage]);
      for (const c of graph.contents) db.run('UPDATE attachment_content SET relative_path=? WHERE id=?',
        [c.relativePath.replace(graph.storageId, storage), c.id]);
      image = db.export();
    } finally { db.close(); }
    const result = this.graph(image)!;
    const parent = path.dirname(target);
    await fs.mkdir(parent, { recursive: true });
    const base = await fs.realpath(parent);
    const attachments = path.join(base, 'Attachments');
    await fs.mkdir(attachments, { recursive: true, mode: 0o700 });
    if (await fs.realpath(attachments) !== attachments) throw new Error('Choose a folder without an Attachments alias.');
    const stage = await fs.mkdtemp(path.join(attachments, '.restore-'));
    try {
      await copyManaged(graph, await fs.realpath(source), stage, progress, originalPaths);
      await fs.rename(path.join(stage, 'Attachments', graph.storageId), path.join(attachments, storage));
      await copyManaged(result, base, undefined, progress);
      progress.signal?.throwIfAborted();
      const prior = await this.readSettings();
      prior.activation = { target, digest: digest(image), replace };
      await this.writeSettings(prior);
      await this.writeVerifiedDatabase(target, image, replace);
      // Replacement commits at atomic file rename. New books commit only at
      // settings rename. A crash before that leaves the previous selection.
      if (!replace) await this.writeSettings(next);
      // For replacement the journal can be cleared at startup. Never report a
      // failed restore after the live database has already been atomically swapped.
      else await this.writeSettings(next).catch(() => undefined);
    } finally { await fs.rm(stage, { recursive: true, force: true }); }
  }

  async locations(): Promise<DatabaseLocations> {
    const { currentDatabasePath, databases } = await this.readSettings();
    const book = databases[currentDatabasePath];
    return {
      ...book, currentDatabasePath,
      backupTimeZone: book.backupTimeZone || this.defaultBackupTimeZone,
      recentDatabases: Object.entries(databases).filter(([file]) => file !== currentDatabasePath)
        .reverse().slice(0, 10).map(([file, entry]) => ({ path: file, name: entry.displayName || path.basename(path.dirname(file)) })),
    };
  }

  // Resolve aliases even when the last part of a proposed destination does not exist.
  private async canonical(file: string): Promise<string> {
    try { return await fs.realpath(file); }
    catch (error) {
      const parent = path.dirname(file);
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === file) throw error;
      return path.join(await this.canonical(parent), path.basename(file));
    }
  }

  // A disconnected or inaccessible previous book must not prevent recovery elsewhere.
  private async knownPath(file: string): Promise<string> {
    try { return await this.canonical(file); }
    catch (error) {
      if (!['EACCES', 'EPERM', 'ENOTDIR', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      return path.resolve(file);
    }
  }

  private async checkFolder(file: string): Promise<void> {
    const profile = await this.canonical(path.dirname(this.settingsPath));
    const relative = path.relative(profile.toLowerCase(), file.toLowerCase());
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return;
    const first = relative.split(path.sep)[0];
    if (['books', 'backups', 'migration-backups'].includes(first) || !relative.includes(path.sep) && /\.sqlite$/i.test(first)) return;
    throw new Error('TallyStick reserves this folder for app data that may be cleared. Choose a folder in Books or Documents instead.');
  }

  private async livePath(file: string, settings: DatabaseLocationSettings): Promise<string> {
    const target = await this.canonical(path.resolve(file));
    await this.checkFolder(target);
    await this.checkFolder(path.resolve(file));
    if (/\.tallybackup$/i.test(target)) throw new Error('This is a backup. Use Restore from backup to recover it.');
    if (!/\.sqlite$/i.test(target)) throw new Error('Choose a TallyStick .sqlite file.');
    for (const book of Object.values(settings.databases)) {
      if (book.backupDirectory) this.ensureOutsideBackupDirectory(target, await this.knownPath(book.backupDirectory));
      if (book.latestVerifiedBackupPath && await this.knownPath(book.latestVerifiedBackupPath) === target) throw new Error('Use Restore from backup to recover this copy.');
    }
    this.ensureOutsideBackupDirectory(target, await this.canonical(this.migrationBackupDirectory()));
    if (/^tallystick-\d{4}-\d\d-\d\d-\d{6}.*\.sqlite$/i.test(path.basename(target))) {
      throw new Error('This looks like a backup. Use Restore from backup to keep the backup intact.');
    }
    for (const known of Object.keys(settings.databases)) {
      if (await this.knownPath(known) === target) return known;
    }
    return path.resolve(file);
  }

  private async checkBackupFolder(directory: string, files: string[]): Promise<string> {
    const folder = await this.canonical(path.resolve(directory));
    await this.checkFolder(folder);
    for (const file of files) this.ensureOutsideBackupDirectory(await this.knownPath(file), folder);
    return folder;
  }

  async setBackupDirectory(directory: string): Promise<DatabaseLocations> {
    const settings = await this.readSettings();
    const resolved = await this.checkBackupFolder(directory, Object.keys(settings.databases));
    await fs.mkdir(resolved, { recursive: true });
    settings.databases[settings.currentDatabasePath].backupDirectory = resolved;
    await this.writeSettings(settings);
    return this.locations();
  }

  private requireLegacyBackup(bytes: Uint8Array) {
    if (this.schemaVersion(bytes) > SCHEMA_8_VERSION) {
      throw new Error('This SQLite file is too new for legacy restore. Choose a .tallybackup file. To open a live book, use Select database.');
    }
  }

  async inspect(file: string, backup = false) {
    const settings = await this.readSettings();
    const target = backup ? await fs.realpath(file) : await this.livePath(file, settings);
    const stat = await fs.stat(target);
    if (!backup && stat.nlink > 1) throw new Error('This file has multiple links. Choose an independent database file.');
    if (!stat.isFile()) throw new Error('Choose a database file.');
    if (!backup) await fs.access(target, fs.constants.R_OK | fs.constants.W_OK);
    const bytes = await fs.readFile(target);
    try { this.validateDatabase(bytes); }
    catch (error) { throw new Error('This file could not be verified. Choose a valid TallyStick database or a verified backup. ' + (error as Error).message); }
    if (backup) this.requireLegacyBackup(bytes);
    const db = new this.sql.Database(new Uint8Array(bytes));
    try {
      const query = this.schemaVersion(bytes) >= 6 ? 'SELECT display_name FROM company_profile' : 'SELECT name FROM company';
      const name = String(db.exec(query)[0]?.values[0]?.[0] ?? '').trim();
      if (!name) throw new Error('The database has no company name.');
      const graph = this.graph(bytes);
      return { target, bytes, name, managedFiles: graph?.contents.length ?? 0, transactions: graph ? Number(db.exec('SELECT count(*) FROM transaction_record')[0].values[0][0]) : undefined };
    } finally { db.close(); }
  }

  // Register even a first-run default path so its later disappearance cannot trigger seeding.
  async startup() {
    const existing = await this.loadSettings();
    const settings = existing ?? this.initialSettings();
    const file = settings.currentDatabasePath;
    let bytes: Uint8Array | undefined;
    try {
      const book = await this.inspect(file);
      bytes = book.bytes;
      if (settings.activation) {
        const journal = settings.activation;
        if (journal.replace && journal.target === file && digest(bytes) === journal.digest) {
          const graph = this.graph(bytes);
          if (graph) await copyManaged(graph, await fs.realpath(path.dirname(file)));
        }
        delete settings.activation;
      }
      settings.databases[file].displayName = book.name;
    } catch (error) {
      if (existing || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      // Only a genuinely absent default file qualifies. A dangling link is never a new book.
      await fs.lstat(file).then(() => { throw error; }, e => { if (e.code !== 'ENOENT') throw e; });
    }
    await this.writeSettings(settings);
    return { file, bytes };
  }

  async select(file: string, expected: Uint8Array) {
    const book = await this.inspect(file);
    if (!book.bytes.equals(expected)) throw new Error('The selected database changed. Select it again.');
    const settings = await this.readSettings();
    if (book.target === settings.currentDatabasePath) throw new Error('This database is already open.');
    const entry = settings.databases[book.target] ?? {};
    delete settings.databases[book.target];
    settings.databases[book.target] = { ...entry, displayName: book.name };
    settings.currentDatabasePath = book.target;
    await this.writeSettings(settings);
    return { operation: 'SELECT' as const, path: book.target, completedAtUtc: this.now().toISOString(), restartRequired: true };
  }

  async recoverBackup(source: string, destination: string, expected: Uint8Array): Promise<void> {
    const book = await this.inspect(source, true);
    if (!book.bytes.equals(expected)) throw new Error('The backup changed. Choose it again.');
    const settings = await this.readSettings();
    const target = await this.newTarget(destination, settings);
    settings.databases[target] = { displayName: book.name };
    settings.currentDatabasePath = target;
    await this.activate(this.stagedSnapshot(book.bytes), path.dirname(source), settings, false);
  }

  async backup(databaseBytes: Uint8Array, reason: 'MANUAL' | 'PRE_MIGRATION' | 'PRE_RELOCATE' | 'PRE_RESTORE' = 'MANUAL', options: ArchiveOptions = {}): Promise<DatabaseFileOperationResult> {
    const settings = await this.readSettings();
    // Schema-6 migration happens before the renderer can display settings, so
    // it must never depend on a user-selected backup directory. Keep this
    // safety copy under the host-controlled profile directory instead.
    const book = settings.databases[settings.currentDatabasePath];
    const backupDirectory = book.backupDirectory
      ?? (reason === 'PRE_MIGRATION' ? this.migrationBackupDirectory() : undefined);
    if (!backupDirectory) throw new Error('Choose a backup folder before creating a backup.');
    this.validateDatabase(databaseBytes);
    await this.checkBackupFolder(backupDirectory, Object.keys(settings.databases));
    await fs.mkdir(backupDirectory, { recursive: true });
    const targetPath = await this.availableBackupPath(backupDirectory, reason, book.backupTimeZone || this.defaultBackupTimeZone);
    await this.archives.create(databaseBytes, path.dirname(settings.currentDatabasePath), targetPath, this.now(), options);
    const completedAtUtc = this.now().toISOString();
    book.latestVerifiedBackupPath = targetPath;
    book.latestVerifiedBackupAtUtc = completedAtUtc;
    await this.writeSettings(settings);
    return { operation: 'BACKUP', path: targetPath, completedAtUtc, restartRequired: false };
  }

  async relocate(databaseBytes: Uint8Array, targetPath: string): Promise<DatabaseFileOperationResult> {
    const locations = await this.locations();
    this.requireConfiguredBackupDirectory(locations);
    const before = await this.readSettings();
    const resolvedTarget = await this.livePath(this.sqlitePath(targetPath), before);
    if (before.databases[resolvedTarget] && resolvedTarget !== locations.currentDatabasePath) throw new Error('Choose a new file. That location belongs to another book.');
    if (resolvedTarget === path.resolve(locations.currentDatabasePath)) throw new Error('The selected location is already the current database.');
    await fs.lstat(resolvedTarget).then(() => { throw new Error('A file already exists here. Use Select database to open it or choose a new location.'); },
      error => { if (error.code !== 'ENOENT') throw error; });
    const safety = await this.backup(databaseBytes, 'PRE_RELOCATE');
    const settings = await this.readSettings();
    settings.databases[resolvedTarget] = { ...settings.databases[locations.currentDatabasePath], originalPath: locations.currentDatabasePath };
    delete settings.databases[locations.currentDatabasePath];
    settings.currentDatabasePath = resolvedTarget;
    await this.activate(databaseBytes, path.dirname(locations.currentDatabasePath), settings, false);
    return {
      operation: 'RELOCATE', path: resolvedTarget, completedAtUtc: this.now().toISOString(),
      safetyBackupPath: safety.path, restartRequired: true,
    };
  }

  async restore(currentDatabaseBytes: Uint8Array, selectedBackupPath: string, expected?: Uint8Array): Promise<DatabaseFileOperationResult> {
    const locations = await this.locations();
    this.requireConfiguredBackupDirectory(locations);
    const sourcePath = await fs.realpath(selectedBackupPath);
    const settings = await this.readSettings();
    for (const file of Object.keys(settings.databases)) {
      if (sourcePath === await this.knownPath(file)) throw new Error('This is a live book. Use Select database to open it.');
    }
    const sourceBytes = new Uint8Array(await fs.readFile(sourcePath));
    if (expected && !Buffer.from(sourceBytes).equals(expected)) throw new Error('The backup changed. Select it again.');
    this.validateDatabase(sourceBytes);
    this.requireLegacyBackup(sourceBytes);
    const image = this.stagedSnapshot(sourceBytes);
    const safety = await this.backup(currentDatabaseBytes, 'PRE_RESTORE');
    await this.activate(image, path.dirname(locations.currentDatabasePath), await this.readSettings(), true);
    return {
      operation: 'RESTORE', path: locations.currentDatabasePath, completedAtUtc: this.now().toISOString(),
      safetyBackupPath: safety.path, restartRequired: true,
    };
  }

  schemaVersion(bytes: Uint8Array): number {
    let database: Database | undefined;
    try {
      database = new this.sql.Database(new Uint8Array(bytes));
      const rows = database.exec('SELECT version FROM schema_version')[0]?.values ?? [];
      if (rows.length !== 1) throw new Error(`SQLite schema_version must contain exactly one row; found ${rows.length}.`);
      return Number(rows[0]?.[0]);
    } finally {
      database?.close();
    }
  }

  validateDatabase(bytes: Uint8Array): void {
    let database: Database | undefined;
    try {
      database = new this.sql.Database(new Uint8Array(bytes));
      database.run('PRAGMA foreign_keys = ON;');
      const integrity = String(database.exec('PRAGMA integrity_check')[0]?.values[0]?.[0] ?? 'unknown');
      if (integrity.toLowerCase() !== 'ok') throw new Error(`SQLite integrity check failed: ${integrity}.`);
      const foreignKeys = database.exec('PRAGMA foreign_key_check');
      if (foreignKeys.some(result => result.values.length)) throw new Error('SQLite foreign-key check failed.');
      const versionRows = database.exec('SELECT version FROM schema_version')[0]?.values ?? [];
      if (versionRows.length !== 1) throw new Error(`SQLite schema_version must contain exactly one row; found ${versionRows.length}.`);
      const schemaVersion = Number(versionRows[0]?.[0]);
      if (!Number.isInteger(schemaVersion) || schemaVersion < 1 || schemaVersion > CURRENT_SQLITE_SCHEMA_VERSION) throw new Error(`Unsupported SQLite schema version: ${schemaVersion || 'missing'}.`);
      const companyId = database.exec('SELECT id FROM company LIMIT 1')[0]?.values[0]?.[0];
      if (!companyId) throw new Error('The SQLite database does not contain a company record.');
      if (schemaVersion === 6) {
        const profileTable = database.exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'company_profile'`)[0]?.values ?? [];
        if (profileTable.length !== 1) throw new Error('The schema-6 SQLite database does not contain a valid company profile.');
        const profile = database.exec('SELECT company_id, legal_name, display_name FROM company_profile LIMIT 2')[0]?.values ?? [];
        if (profile.length !== 1 || profile[0][0] !== companyId || !String(profile[0][1] ?? '').trim() || !String(profile[0][2] ?? '').trim()) {
          throw new Error('The schema-6 SQLite database does not contain a valid company profile.');
        }
        if (schemaVersion === 6) validateSchema6Database(database);
      }
      if (schemaVersion === 7) {
        validateSchema7Database(database);
      }
      if (schemaVersion === SCHEMA_8_VERSION) validateSchema8Database(database);
      if (schemaVersion === SCHEMA_10_VERSION) validateSchema10Database(database);
      if (schemaVersion === SCHEMA_9_VERSION) validateSchema9Database(database);
    } catch (error) {
      if (error instanceof Error && /SQLite|schema|company/.test(error.message)) throw error;
      throw new Error(`Unable to validate the SQLite database: ${error instanceof Error ? error.message : 'unknown error'}`);
    } finally {
      database?.close();
    }
  }

  private async writeVerifiedDatabase(targetPath: string, bytes: Uint8Array, replace = false): Promise<void> {
    const resolvedTarget = this.sqlitePath(targetPath);
    await fs.mkdir(path.dirname(resolvedTarget), { recursive: true });
    const temporaryPath = path.join(path.dirname(resolvedTarget), `.${path.basename(resolvedTarget)}.${process.pid}.${Date.now()}.tmp`);
    try {
      await fs.writeFile(temporaryPath, bytes, { flag: 'wx', mode: 0o600 });
      const staged = await fs.readFile(temporaryPath);
      if (!staged.equals(bytes)) throw new Error('The staged database differs from the verified snapshot.');
      this.validateDatabase(staged);
      if (replace) await fs.rename(temporaryPath, resolvedTarget);
      else {
        // Publish without replacing any existing file. Removable volumes such as exFAT
        // may lack hard links, so use an exclusive verified copy there.
        try { await fs.link(temporaryPath, resolvedTarget); }
        catch (error) {
          if (!['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'ENOSYS'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
          await fs.copyFile(temporaryPath, resolvedTarget, fs.constants.COPYFILE_EXCL);
        }
        await fs.rm(temporaryPath);
        if (!(await fs.readFile(resolvedTarget)).equals(bytes)) throw new Error('The saved copy failed verification.');
      }
    } catch (error) {
      await fs.rm(temporaryPath, { force: true });
      throw error;
    }
  }

  private async availableBackupPath(directory: string, reason: 'MANUAL' | 'PRE_MIGRATION' | 'PRE_RELOCATE' | 'PRE_RESTORE', timeZone: string): Promise<string> {
    const stamp = this.backupStamp(this.now(), timeZone);
    const suffix = reason === 'MANUAL' ? '' : reason === 'PRE_MIGRATION' ? '-pre-migration' : reason === 'PRE_RELOCATE' ? '-pre-relocate' : '-pre-restore';
    for (let counter = 0; counter < 1000; counter += 1) {
      const collision = counter ? `-${counter + 1}` : '';
      const candidate = path.join(directory, `tallystick-${stamp}${suffix}${collision}.tallybackup`);
      try { await fs.access(candidate); } catch { return candidate; }
    }
    throw new Error('Unable to create a unique backup file name.');
  }

  private backupStamp(date: Date, timeZone: string): string {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(date);
    const value = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value;
    const year = value('year');
    const month = value('month');
    const day = value('day');
    const hour = value('hour');
    const minute = value('minute');
    const second = value('second');
    if (![year, month, day, hour, minute, second].every(Boolean)) throw new Error(`Unable to format a backup timestamp for ${timeZone}.`);
    return `${year}-${month}-${day}-${hour}${minute}${second}`;
  }

  private initialSettings(file = this.defaultDatabasePath, book: BookSettings = {}): DatabaseLocationSettings {
    return { version: 2, currentDatabasePath: file, databases: { [file]: book } };
  }

  private async readSettings() {
    return await this.loadSettings() ?? this.initialSettings();
  }

  private async loadSettings(): Promise<DatabaseLocationSettings | undefined> {
    let content: string;
    try { content = await fs.readFile(this.settingsPath, 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    const parsed = JSON.parse(content);
    if (parsed.version === 1) {
      const { currentDatabasePath, backupDirectory, backupTimeZone } = parsed;
      if (currentDatabasePath !== undefined && !path.isAbsolute(currentDatabasePath)) throw new Error('Invalid database path.');
      return this.initialSettings(currentDatabasePath || this.defaultDatabasePath, { backupDirectory, backupTimeZone });
    }
    if (parsed.version !== 2 || !path.isAbsolute(parsed.currentDatabasePath) || !parsed.databases?.[parsed.currentDatabasePath]) {
      throw new Error('Invalid database settings. Your books have not been changed.');
    }
    // Promote the last verified complete backup independently for each book.
    // An old standalone SQLite snapshot cannot establish document coverage.
    for (const book of Object.values(parsed.databases) as Array<BookSettings & {
      latestVerifiedArchivePath?: string; latestVerifiedArchiveAtUtc?: string; archiveLinkedOnly?: number;
    }>) {
      if (!book.latestVerifiedBackupPath?.endsWith('.tallybackup')) {
        book.latestVerifiedBackupPath = book.latestVerifiedArchivePath;
        book.latestVerifiedBackupAtUtc = book.latestVerifiedArchiveAtUtc;
      }
      delete book.latestVerifiedArchivePath;
      delete book.latestVerifiedArchiveAtUtc;
      delete book.archiveLinkedOnly;
    }
    return parsed;
  }

  private async writeSettings(settings: DatabaseLocationSettings): Promise<void> {
    await fs.mkdir(path.dirname(this.settingsPath), { recursive: true });
    const temporaryPath = `${this.settingsPath}.${process.pid}.${Date.now()}.tmp`;
    try {
      await fs.writeFile(temporaryPath, `${JSON.stringify(settings, null, 2)}\n`, { flag: 'wx' });
      await fs.rename(temporaryPath, this.settingsPath);
    } catch (error) {
      await fs.rm(temporaryPath, { force: true });
      throw error;
    }
  }

  private sqlitePath(candidate: string): string {
    const resolved = path.resolve(candidate);
    return resolved.toLowerCase().endsWith('.sqlite') ? resolved : `${resolved}.sqlite`;
  }

  private requireConfiguredBackupDirectory(locations: DatabaseLocations): void {
    if (!locations.backupDirectory) throw new Error('Choose a backup folder before changing or restoring the current database.');
  }

  private migrationBackupDirectory(): string {
    return path.join(path.dirname(this.settingsPath), 'migration-backups');
  }

  private ensureOutsideBackupDirectory(candidate: string, backupDirectory: string): void {
    const relative = path.relative(path.resolve(backupDirectory).toLowerCase(), candidate.toLowerCase());
    if (relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))) {
      throw new Error('The live database cannot be stored inside the backup folder.');
    }
  }
}
