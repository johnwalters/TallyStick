import { applySchema10Migration, SCHEMA_10_VERSION } from './schema-v10-migration';
import type { Database } from 'sql.js';
import { applySchema9Migration, SCHEMA_9_VERSION, validateSchema9Database } from './schema-v9-migration';
import { CURRENT_SCHEMA_VERSION, SQLITE_MIGRATIONS, SQLITE_V3_MIGRATIONS, SQLITE_V4_MIGRATIONS, SQLITE_V5_MIGRATIONS } from './schema';
import { applySchema6Bootstrap, applySchema6Migration, SCHEMA_6_VERSION } from './schema-v6-migration';
import { applySchema7Bootstrap, applySchema7Migration, SCHEMA_7_VERSION } from './schema-v7-migration';
import { applySchema8Bootstrap, applySchema8Migration, SCHEMA_8_VERSION } from './schema-v8-migration';

export function migrateDatabase(database: Database): void {
  const hadSchemaVersionTable = database.exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_version'`)[0]?.values.length === 1;
  database.run(SQLITE_MIGRATIONS[0]);
  const versionRows = database.exec('SELECT version FROM schema_version')[0]?.values ?? [];
  if (versionRows.length > 1) throw new Error(`SQLite schema_version must contain exactly one row; found ${versionRows.length}.`);
  if (hadSchemaVersionTable && versionRows.length === 0) throw new Error('SQLite schema_version must contain exactly one row; found 0.');
  const current = versionRows[0]?.[0] as number | undefined;
  if (current === undefined) database.run('INSERT INTO schema_version(version) VALUES (0)');
  const version = current ?? 0;
  if (!Number.isInteger(version) || version < 0 || version > CURRENT_SCHEMA_VERSION) {
    throw new Error(`Unsupported SQLite schema version: ${version || 'missing'}.`);
  }
  if (version < CURRENT_SCHEMA_VERSION) {
    database.run('BEGIN');
    try {
      // Migration 1 creates the base tables. Migration 2 adds the fields
      // required by the application model. Keeping these phases explicit
      // makes reopening an already-migrated file idempotent.
      if (version < 1) database.run(SQLITE_MIGRATIONS[1]);
      if (version < 2) SQLITE_MIGRATIONS.slice(2).forEach(sql => database.run(sql));
      if (version < 3) SQLITE_V3_MIGRATIONS.forEach(sql => database.run(sql));
      if (version < 4) SQLITE_V4_MIGRATIONS.forEach(sql => database.run(sql));
      if (version < 5) SQLITE_V5_MIGRATIONS.forEach(sql => database.run(sql));
      if (version < SCHEMA_6_VERSION && CURRENT_SCHEMA_VERSION >= SCHEMA_6_VERSION) {
        if (version === 0) applySchema6Bootstrap(database);
        else {
          applySchema6Migration(database);
          database.run('UPDATE schema_version SET version = ?', [SCHEMA_6_VERSION]);
        }
      }
      if (version < SCHEMA_7_VERSION && CURRENT_SCHEMA_VERSION >= SCHEMA_7_VERSION) {
        // A new database has no schema-6 company/profile rows to migrate;
        // it receives the same schema objects without legacy classifications.
        const hasCompany = database.exec('SELECT COUNT(*) FROM company')[0]?.values[0]?.[0] as number | undefined;
        if (version === SCHEMA_6_VERSION || Number(hasCompany ?? 0) > 0) applySchema7Migration(database);
        else applySchema7Bootstrap(database);
        database.run('UPDATE schema_version SET version = ?', [SCHEMA_7_VERSION]);
      }
      if (version < SCHEMA_8_VERSION && CURRENT_SCHEMA_VERSION >= SCHEMA_8_VERSION) {
        if (version >= SCHEMA_7_VERSION || Number(database.exec('SELECT COUNT(*) FROM company')[0]?.values[0]?.[0] ?? 0) > 0) {
          applySchema8Migration(database);
        } else {
          applySchema8Bootstrap(database);
        }
        database.run('UPDATE schema_version SET version = ?', [SCHEMA_8_VERSION]);
      }
      if (version < SCHEMA_9_VERSION) {
        applySchema9Migration(database);
        validateSchema9Database(database);
      }
      if (version < SCHEMA_10_VERSION) applySchema10Migration(database);
      database.run('COMMIT');
    } catch (error) {
      database.run('ROLLBACK');
      throw error;
    }
  }
}
