import { SCHEMA_10_VERSION, validateSchema10Database } from '../app/core/sqlite-gateway/schema-v10-migration';
import type { AttachmentStore } from './attachment-store';
import { databaseAttachments, SCHEMA_9_VERSION, validateSchema9Database } from '../app/core/sqlite-gateway/schema-v9-migration';
import { Database, SqlJsStatic } from 'sql.js';
import { CURRENT_SQLITE_SCHEMA_VERSION } from '../shared/schema-version';
import { validateSchema7Database } from '../app/core/sqlite-gateway/schema-v7-migration';
import { SCHEMA_8_VERSION, validateSchema8Database } from '../app/core/sqlite-gateway/schema-v8-migration';

/**
 * Owns the Electron process's authoritative in-memory SQLite image.
 * Renderer writes must update both the disk file and this image so a page
 * reload cannot resurrect the database state captured at application launch.
 */
export class SqliteHostStore {
  private database?: Database;
  private selectedPath?: string;
  private attachmentSession?: Promise<AttachmentStore>;
  private generation = 0;

  // Internal only until complete archive recovery is enabled. Bind the session
  // to an open, not a path (even reopening the same file revokes old grants).
  attachments(factory: typeof AttachmentStore): Promise<AttachmentStore> {
    const generation = this.generation;
    return this.attachmentSession ??= factory.open(this.requirePath(), () => {
      if (generation !== this.generation) throw new Error('The book changed.');
      return databaseAttachments(this.requireDatabase());
    }).catch(error => {
      if (generation === this.generation) this.attachmentSession = undefined;
      throw error;
    });
  }

  constructor(private readonly sql: SqlJsStatic,
    private readonly removeDeletedCopies?: (path: string, previous: Database, next: Database) => void) {}

  open(bytes: Uint8Array | undefined, selectedPath: string): void {
    const next = this.createDatabase(bytes);
    this.swapDatabase(next);
    this.generation++;
    this.attachmentSession = undefined;
    this.selectedPath = selectedPath;
  }

  persistAndReplace(bytes: Uint8Array, persist: (validatedBytes: Uint8Array) => void): void {
    const next = this.createDatabase(bytes);
    const previous = this.database;
    try {
      persist(bytes);
    } catch (error) {
      next.close();
      throw error;
    }
    // Never unlink a file before the replacement image has been persisted.
    if (previous && this.selectedPath) {
      try { this.removeDeletedCopies?.(this.selectedPath, previous, next); }
      catch { console.warn('Could not clean up deleted attachments. The database was saved.'); }
    }
    this.swapDatabase(next);
  }

  requireDatabase(): Database {
    if (!this.database) throw new Error('SQLite database is not open.');
    return this.database;
  }

  requirePath(): string {
    if (!this.selectedPath) throw new Error('No database path is available.');
    return this.selectedPath;
  }

  exportBytes(): Uint8Array | undefined {
    return this.database?.export();
  }

  close(): void {
    this.database?.close();
    this.database = undefined;
    this.generation++;
    this.attachmentSession = undefined;
    this.selectedPath = undefined;
  }

  private createDatabase(bytes?: Uint8Array): Database {
    const database = bytes ? new this.sql.Database(bytes) : new this.sql.Database();
    database.run('PRAGMA foreign_keys = ON;');
    const integrity = database.exec('PRAGMA integrity_check');
    const result = String(integrity[0]?.values[0]?.[0] ?? 'unknown');
    if (result.toLowerCase() !== 'ok') {
      database.close();
      throw new Error(`SQLite integrity check failed: ${result}.`);
    }
    const versionTable = database.exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_version'`);
    if (versionTable[0]?.values.length) {
      const versionRows = database.exec('SELECT version FROM schema_version')[0]?.values ?? [];
      if (versionRows.length !== 1) {
        database.close();
        throw new Error(`SQLite schema_version must contain exactly one row; found ${versionRows.length}.`);
      }
      const version = Number(versionRows[0]?.[0]);
      if (!Number.isInteger(version) || version < 1 || version > CURRENT_SQLITE_SCHEMA_VERSION) {
        database.close();
        throw new Error(`Unsupported SQLite schema version: ${version || 'missing'}.`);
      }
      const foreignKeys = database.exec('PRAGMA foreign_key_check');
      if (foreignKeys.some(item => item.values.length)) {
        database.close();
        throw new Error('SQLite foreign-key check failed.');
      }
      if (version === 7) validateSchema7Database(database);
      if (version === SCHEMA_8_VERSION) validateSchema8Database(database);
      if (version === SCHEMA_10_VERSION) validateSchema10Database(database);
      if (version === SCHEMA_9_VERSION) validateSchema9Database(database);
    }
    return database;
  }

  private swapDatabase(next: Database): void {
    const previous = this.database;
    this.database = next;
    previous?.close();
  }
}
