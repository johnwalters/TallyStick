import { SCHEMA_10_VERSION, validateSchema10Database } from './schema-v10-migration';
import { SCHEMA_9_VERSION, validateSchema9Database } from './schema-v9-migration';
import { Injectable } from '@angular/core';
import initSqlJs, { Database, SqlJsStatic } from 'sql.js';
import { migrateDatabase } from './migrate-database';
import { SCHEMA_7_VERSION, validateSchema7Database } from './schema-v7-migration';
import { SCHEMA_8_VERSION, validateSchema8Database } from './schema-v8-migration';

@Injectable()
export class SqliteDatabaseGateway {
  private database?: Database;
  private sql?: SqlJsStatic;
  private transactionDepth = 0;

  async open(bytes?: Uint8Array): Promise<void> {
    this.sql ??= await initSqlJs({ locateFile: file => `assets/${file}` });
    this.database?.close();
    const hostBytes = bytes ?? this.readHostBytes();
    this.database = hostBytes ? new this.sql.Database(hostBytes) : new this.sql.Database();
    this.enableForeignKeys();
    migrateDatabase(this.database);
    this.enableForeignKeys();
    if (this.schemaVersion() === SCHEMA_7_VERSION) validateSchema7Database(this.database);
    if (this.schemaVersion() === SCHEMA_8_VERSION) validateSchema8Database(this.database);
    if (this.schemaVersion() === SCHEMA_10_VERSION) validateSchema10Database(this.database);
    if (this.schemaVersion() === SCHEMA_9_VERSION) validateSchema9Database(this.database);
    // Do not replace the host-held/live file until migration and the complete
    // schema recovery validation have both succeeded.  The desktop host has
    // already created the pre-migration safety backup before this path runs.
    this.persistHostSync();
  }

  execute(sql: string, params: Array<string | number | bigint | null> = []): Array<Record<string, unknown>> {
    if (!this.database) throw new Error('SQLite database is not open.');
    const statement = this.database.prepare(sql);
    try {
      statement.bind(params.map(value => typeof value === 'bigint' ? value.toString() : value));
      const rows: Array<Record<string, unknown>> = [];
      while (statement.step()) rows.push(statement.getAsObject() as Record<string, unknown>);
      return rows;
    } finally {
      statement.free();
    }
  }

  transaction(work: () => void): void {
    if (!this.database) throw new Error('SQLite database is not open.');
    // Keep the bridge reentrant as well as the repository. Application
    // services can be composed through separate repository references that
    // share this gateway, and SQLite must still see one BEGIN/COMMIT pair.
    if (this.transactionDepth > 0) {
      work();
      return;
    }
    const before = this.database.export();
    this.enableForeignKeys();
    this.transactionDepth += 1;
    try {
      this.database.run('BEGIN');
      work();
      const foreignKeys = this.foreignKeyCheck();
      if (!foreignKeys.valid) {
        throw new Error(`SQLite foreign-key check failed: ${this.describeForeignKeyViolations(foreignKeys.violations)}.`);
      }
      this.database.run('COMMIT');
      this.persistHostSync();
    } catch (error) {
      try { this.database.run('ROLLBACK'); } catch { /* preserve the original native/bridge failure */ }
      this.restoreBytes(before);
      throw error;
    } finally {
      this.transactionDepth -= 1;
    }
  }

  exportBytes(): Uint8Array {
    if (!this.database) throw new Error('SQLite database is not open.');
    const bytes = this.database.export();
    this.enableForeignKeys();
    return bytes;
  }

  integrityCheck(): { valid: boolean; message: string } {
    const result = this.execute('PRAGMA integrity_check');
    const message = String(result[0]?.['integrity_check'] ?? 'unknown');
    return { valid: message.toLowerCase() === 'ok', message };
  }

  foreignKeyCheck(): { valid: boolean; violations: Array<Record<string, unknown>> } {
    const violations = this.execute('PRAGMA foreign_key_check');
    return { valid: violations.length === 0, violations };
  }

  schemaVersion(): number {
    const result = this.execute('SELECT version FROM schema_version');
    if (result.length !== 1) throw new Error(`SQLite schema_version must contain exactly one row; found ${result.length}.`);
    return Number(result[0]?.['version'] ?? 0);
  }

  close(): void {
    this.database?.close();
    this.database = undefined;
  }

  private readHostBytes(): Uint8Array | undefined {
    const bridge = (globalThis as { localAccounting?: { sqlite?: { readSync?: () => Uint8Array | undefined } } }).localAccounting;
    return bridge?.sqlite?.readSync?.();
  }

  private persistHostSync(): void {
    if (!this.database) return;
    const bridge = (globalThis as { localAccounting?: { sqlite?: { writeSync?: (bytes: Uint8Array) => void } } }).localAccounting;
    const bytes = this.database.export();
    // sql.js export closes the native handle and recreates it lazily with
    // connection-level PRAGMAs reset. Re-enable constraints before the next
    // renderer mutation.
    this.enableForeignKeys();
    bridge?.sqlite?.writeSync?.(bytes);
  }

  private enableForeignKeys(): void {
    this.database?.run('PRAGMA foreign_keys = ON;');
  }

  private restoreBytes(bytes: Uint8Array): void {
    if (!this.sql) throw new Error('SQLite runtime is not initialized.');
    this.database?.close();
    this.database = new this.sql.Database(bytes);
    this.enableForeignKeys();
  }

  private describeForeignKeyViolations(violations: Array<Record<string, unknown>>): string {
    return violations.map(violation => {
      const table = String(violation['table'] ?? 'unknown table');
      const rowId = String(violation['rowid'] ?? 'unknown row');
      const parent = String(violation['parent'] ?? 'unknown parent');
      return `${table} row ${rowId} references ${parent}`;
    }).join('; ');
  }

}
