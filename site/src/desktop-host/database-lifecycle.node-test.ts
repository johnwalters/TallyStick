import { applySchema10Migration } from '../app/core/sqlite-gateway/schema-v10-migration';
import { removeDeletedCopies } from './deleted-attachments';
import { BookArchive } from './book-archive';
import { recoverWithApproval, restoreWithApproval } from './archive-dialogs';
import { databaseAttachments } from '../app/core/sqlite-gateway/schema-v9-migration';
import { digest } from './archive-zip';
import { managedPath } from '../shared/attachments';
import { publicAddress } from './archive-collection';
import { AttachmentStore } from './attachment-store';
import { SqliteHostStore } from './sqlite-host-store';
import { applySchema9Migration } from '../app/core/sqlite-gateway/schema-v9-migration';
import assert from 'node:assert/strict';
import { chooseBook, recoverDatabase, BookDialogs } from './book-dialogs';
import { symlink, realpath, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import initSqlJs, { SqlJsStatic } from 'sql.js';
import { CURRENT_SQLITE_SCHEMA_VERSION } from '../shared/schema-version';
import { DatabaseLifecycleManager } from './database-lifecycle';
import { SQLITE_MIGRATIONS, SQLITE_V3_MIGRATIONS, SQLITE_V4_MIGRATIONS, SQLITE_V5_MIGRATIONS } from '../app/core/sqlite-gateway/schema';
import { applySchema6Bootstrap } from '../app/core/sqlite-gateway/schema-v6-migration';
import { applySchema7Bootstrap } from '../app/core/sqlite-gateway/schema-v7-migration';
import { applySchema8Bootstrap } from '../app/core/sqlite-gateway/schema-v8-migration';
import { reportFileDialogOptions } from './report-file-dialog';
import { saveReportFile } from './report-file-save';

let sqlPromise: Promise<SqlJsStatic> | undefined;

test('uses report-specific native save dialog options for Cash Flow and Balance Sheet', () => {
  const cashFlow = reportFileDialogOptions('north-statement.csv', 'CSV', 'Statement of Cash Flows');
  assert.deepEqual(cashFlow, {
    title: 'Save Statement of Cash Flows CSV',
    defaultPath: 'north-statement.csv',
    filters: [{ name: 'Statement of Cash Flows CSV', extensions: ['csv'] }],
  });
  const balanceSheet = reportFileDialogOptions('north-balance.csv', 'CSV', 'Balance Sheet');
  assert.deepEqual(balanceSheet, {
    title: 'Save Balance Sheet CSV',
    defaultPath: 'north-balance.csv',
    filters: [{ name: 'Balance Sheet CSV', extensions: ['csv'] }],
  });
  const legacy = reportFileDialogOptions('north-balance.xlsx', 'XLSX');
  assert.equal(legacy.title, 'Save Balance Sheet XLSX');
  assert.deepEqual(legacy.filters[0].extensions, ['xlsx']);
});

test('saves report bytes atomically, handles cancellation, and cleans failed temporary writes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'accounting-report-save-'));
  try {
    const target = path.join(root, 'cash-flow.csv');
    const bytes = new TextEncoder().encode('Report,Statement of Cash Flows\r\n');
    const writes: string[] = [];
    const result = await saveReportFile('cash-flow.csv', bytes, 'CSV', 'Statement of Cash Flows', {
      showSaveDialog: async options => {
        assert.equal(options.title, 'Save Statement of Cash Flows CSV');
        return { canceled: false, filePath: target };
      },
      writeFile: async (filePath, fileBytes, options) => { writes.push(filePath); await writeFile(filePath, fileBytes, options); },
      rename: async (oldPath, newPath) => { await (await import('node:fs/promises')).rename(oldPath, newPath); },
      remove: async (filePath, options) => { await rm(filePath, options); },
      processId: 42,
    });
    assert.equal(result, 'SAVED');
    assert.deepEqual(new Uint8Array(await readFile(target)), bytes);
    assert.equal(writes[0], `${target}.tallystick-42.tmp`);

    let cancelledWrites = 0;
    assert.equal(await saveReportFile('cancelled.csv', bytes, 'CSV', 'Statement of Cash Flows', {
      showSaveDialog: async () => ({ canceled: true }),
      writeFile: async () => { cancelledWrites += 1; },
      rename: async () => undefined,
      remove: async () => undefined,
      processId: 42,
    }), 'CANCELLED');
    assert.equal(cancelledWrites, 0);

    const failedTarget = path.join(root, 'failed.csv');
    const failedTemporary = `${failedTarget}.tallystick-99.tmp`;
    let removed = '';
    await assert.rejects(() => saveReportFile('failed.csv', bytes, 'CSV', 'Statement of Cash Flows', {
      showSaveDialog: async () => ({ canceled: false, filePath: failedTarget }),
      writeFile: async filePath => { await writeFile(filePath, bytes); throw new Error('native write failure'); },
      rename: async () => undefined,
      remove: async filePath => { removed = filePath; await rm(filePath, { force: true }); },
      processId: 99,
    }), /native write failure/);
    assert.equal(removed, failedTemporary);
  } finally { await rm(root, { recursive: true, force: true }); }
});

function sql(): Promise<SqlJsStatic> {
  sqlPromise ??= initSqlJs({ locateFile: file => path.join(process.cwd(), 'node_modules', 'sql.js', 'dist', file) });
  return sqlPromise;
}

async function databaseBytes(companyId: string, schemaVersion = CURRENT_SQLITE_SCHEMA_VERSION): Promise<Uint8Array> {
  const database = new (await sql()).Database();
  database.run('PRAGMA foreign_keys = ON;');
  if (schemaVersion >= 6 && schemaVersion <= CURRENT_SQLITE_SCHEMA_VERSION) {
    database.run(SQLITE_MIGRATIONS[0]);
    database.run('INSERT INTO schema_version(version) VALUES (0)');
    database.run(SQLITE_MIGRATIONS[1]);
    SQLITE_MIGRATIONS.slice(2).forEach(statement => database.run(statement));
    SQLITE_V3_MIGRATIONS.forEach(statement => database.run(statement));
    SQLITE_V4_MIGRATIONS.forEach(statement => database.run(statement));
    SQLITE_V5_MIGRATIONS.forEach(statement => database.run(statement));
    applySchema6Bootstrap(database);
    database.run('UPDATE schema_version SET version = ?', [6]);
    if (schemaVersion >= 7) {
      applySchema7Bootstrap(database);
      database.run('UPDATE schema_version SET version = ?', [7]);
    }
    if (schemaVersion >= 8) {
      applySchema8Bootstrap(database);
      database.run('UPDATE schema_version SET version = ?', [8]);
    }
    if (schemaVersion >= 9) applySchema9Migration(database);
    if (schemaVersion >= 10) applySchema10Migration(database);
    database.run(`INSERT INTO company(id, name, currency, fiscal_year_start_month, accounting_basis, active_tax_year)
      VALUES (?, ?, 'USD', 1, 'CASH', 2026)`, [companyId, `Company ${companyId}`]);
    database.run(`INSERT INTO company_profile(company_id, legal_name, display_name, created_at, modified_at)
      VALUES (?, ?, ?, ?, ?)`, [companyId, `Company ${companyId}`, `Display ${companyId}`, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z']);
  } else {
    database.run(`CREATE TABLE schema_version(version INTEGER NOT NULL); INSERT INTO schema_version VALUES (${schemaVersion}); CREATE TABLE company(id TEXT PRIMARY KEY, name TEXT NOT NULL);`);
    database.run('INSERT INTO company(id, name) VALUES (?, ?)', [companyId, `Company ${companyId}`]);
  }
  const bytes = database.export();
  database.close();
  return bytes;
}

async function companyId(bytes: Uint8Array): Promise<string> {
  const database = new (await sql()).Database(bytes);
  const value = String(database.exec('SELECT id FROM company LIMIT 1')[0]?.values[0]?.[0]);
  database.close();
  return value;
}

async function backupImage(file: string) {
  assert.match(file, /\.tallybackup$/);
  return new BookArchive(await sql(), () => {}).inspect(file, async result => result.bytes);
}

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'accounting-database-lifecycle-'));
  const activePath = path.join(root, 'active', 'tallystick.sqlite');
  const settingsPath = path.join(root, 'profile', 'database-locations.json');
  const backupDirectory = path.join(root, 'backups');
  const manager = new DatabaseLifecycleManager(await sql(), settingsPath, activePath, () => new Date('2026-08-11T17:04:05.000Z'));
  await manager.setBackupDirectory(backupDirectory);
  return { root, activePath, settingsPath, backupDirectory, manager };
}

test('creates and records a timestamped verified SQLite backup from live bytes', async () => {
  const setup = await fixture();
  try {
    const bytes = await databaseBytes('live-company');
    const result = await setup.manager.backup(bytes);
    assert.match(path.basename(result.path), /^tallystick-2026-08-11-170405\.tallybackup$/);
    assert.equal(await companyId(new Uint8Array(await backupImage(result.path))), 'live-company');
    const locations = await setup.manager.locations();
    assert.equal(locations.latestVerifiedBackupPath, result.path);
    assert.equal(locations.latestVerifiedBackupAtUtc, '2026-08-11T17:04:05.000Z');
    assert.equal(locations.backupTimeZone, 'UTC');
  } finally { await rm(setup.root, { recursive: true, force: true }); }
});

test('uses the configured UTC default for backup filenames and audit timestamps', async () => {
  const setup = await fixture();
  try {
    const manager = new DatabaseLifecycleManager(
      await sql(), setup.settingsPath, setup.activePath,
      () => new Date('2026-01-15T18:04:05.000Z'),
    );
    const result = await manager.backup(await databaseBytes('winter-company'));
    assert.match(path.basename(result.path), /^tallystick-2026-01-15-180405\.tallybackup$/);
    assert.equal(result.completedAtUtc, '2026-01-15T18:04:05.000Z');
  } finally { await rm(setup.root, { recursive: true, force: true }); }
});

test('creates a host-controlled pre-migration backup when no backup folder is configured', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'accounting-unconfigured-migration-'));
  try {
    const settingsPath = path.join(root, 'profile', 'database-locations.json');
    const activePath = path.join(root, 'active', 'tallystick.sqlite');
    const manager = new DatabaseLifecycleManager(await sql(), settingsPath, activePath, () => new Date('2026-08-11T17:04:05.000Z'));
    const source = await databaseBytes('schema-six-unconfigured', 6);
    const result = await manager.backup(source, 'PRE_MIGRATION');
    assert.match(result.path, /profile\/migration-backups\/tallystick-2026-08-11-170405-pre-migration\.tallybackup$/);
    assert.equal(await companyId(new Uint8Array(await backupImage(result.path))), 'schema-six-unconfigured');
    assert.equal((await manager.locations()).backupDirectory, undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('does not allow a failed pre-migration backup to proceed with the live schema 6 or 8 bytes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'accounting-failed-migration-backup-'));
  try {
    const settingsPath = path.join(root, 'profile', 'database-locations.json');
    const activePath = path.join(root, 'active', 'tallystick.sqlite');
    const migrationBackupDirectory = path.join(root, 'profile', 'migration-backups');
    await mkdir(path.dirname(activePath), { recursive: true });
    await mkdir(path.dirname(migrationBackupDirectory), { recursive: true });
    // A file at the host-controlled backup path makes mkdir fail before any
    // migration can be activated. This simulates an injected disk/path error.
    await writeFile(migrationBackupDirectory, 'not a directory');
    const manager = new DatabaseLifecycleManager(await sql(), settingsPath, activePath, () => new Date('2026-08-11T17:04:05.000Z'));

    for (const version of [6, 8]) {
      const id = 'backup-failure-' + version;
      const source = await databaseBytes(id, version);
      await writeFile(activePath, source);
      await assert.rejects(() => manager.backup(source, 'PRE_MIGRATION'), /EEXIST|ENOTDIR|not a directory/i);
      assert.deepEqual([...await readFile(activePath)], [...source]);
      assert.equal(await companyId(new Uint8Array(await readFile(activePath))), id);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('accepts the current schema and rejects a future unsupported schema', async () => {
  const setup = await fixture();
  try {
    await setup.manager.backup(await databaseBytes('pre-migration-schema', 5));
    await setup.manager.backup(await databaseBytes('current-schema', CURRENT_SQLITE_SCHEMA_VERSION));
    await assert.rejects(
      async () => setup.manager.backup(await databaseBytes('future-schema', CURRENT_SQLITE_SCHEMA_VERSION + 1)),
      new RegExp(`Unsupported SQLite schema version: ${CURRENT_SQLITE_SCHEMA_VERSION + 1}`),
    );
  } finally { await rm(setup.root, { recursive: true, force: true }); }
});

test('rejects an incomplete schema-6 profile before writing a backup', async () => {
  const setup = await fixture();
  try {
    const database = new (await sql()).Database(await databaseBytes('incomplete'));
    database.run('DELETE FROM company_profile');
    const bytes = database.export();
    database.close();
    await assert.rejects(() => setup.manager.backup(bytes), /company_profile|valid company profile/);
    assert.deepEqual(await readdir(setup.backupDirectory), []);
  } finally { await rm(setup.root, { recursive: true, force: true }); }
});

test('relocates current bytes only after a verified safety backup and persists the new path', async () => {
  const setup = await fixture();
  try {
    const bytes = await databaseBytes('relocated-company');
    const target = path.join(setup.root, 'new-books', 'company-books.sqlite');
    const result = await setup.manager.relocate(bytes, target);
    assert.equal(result.path, target);
    assert.ok(result.safetyBackupPath);
    assert.equal(await companyId(new Uint8Array(await readFile(target))), 'relocated-company');
    assert.equal((await setup.manager.locations()).currentDatabasePath, target);
    assert.equal(await companyId(new Uint8Array(await backupImage(result.safetyBackupPath!))), 'relocated-company');
    const reopenedManager = new DatabaseLifecycleManager(await sql(), setup.settingsPath, setup.activePath);
    assert.equal((await reopenedManager.locations()).currentDatabasePath, target);
  } finally { await rm(setup.root, { recursive: true, force: true }); }
});

test('restores a validated copy, preserves the selected backup, and safety-backs up current books', async () => {
  const setup = await fixture();
  try {
    const current = await databaseBytes('current-company');
    const restored = await databaseBytes('restored-company', 8);
    await mkdir(path.dirname(setup.activePath), { recursive: true });
    await writeFile(setup.activePath, current);
    const selectedBackup = path.join(setup.backupDirectory, 'selected.sqlite');
    await writeFile(selectedBackup, restored);
    const selectedBefore = await readFile(selectedBackup);

    const result = await setup.manager.restore(current, selectedBackup);

    assert.equal(await companyId(new Uint8Array(await readFile(setup.activePath))), 'restored-company');
    assert.deepEqual(await readFile(selectedBackup), selectedBefore);
    assert.equal(await companyId(new Uint8Array(await backupImage(result.safetyBackupPath!))), 'current-company');
    assert.equal((await setup.manager.locations()).currentDatabasePath, setup.activePath);
  } finally { await rm(setup.root, { recursive: true, force: true }); }
});

test('rejects a corrupt restore before backup or activation and preserves active books and settings', async () => {
  const setup = await fixture();
  try {
    const current = await databaseBytes('safe-company');
    await mkdir(path.dirname(setup.activePath), { recursive: true });
    await writeFile(setup.activePath, current);
    const corrupt = path.join(setup.backupDirectory, 'corrupt.sqlite');
    await writeFile(corrupt, 'not a sqlite database');
    const settingsBefore = await readFile(setup.settingsPath);

    await assert.rejects(() => setup.manager.restore(current, corrupt), /validate|SQLite|database/i);

    assert.equal(await companyId(new Uint8Array(await readFile(setup.activePath))), 'safe-company');
    assert.deepEqual(await readFile(setup.settingsPath), settingsBefore);
    const files = await readdir(setup.backupDirectory);
    assert.deepEqual(files, ['corrupt.sqlite']);
  } finally { await rm(setup.root, { recursive: true, force: true }); }
});

test('rejects every missing schema-7 table before restore backup or activation', async () => {
  const requiredTables = [
    'company_profile', 'financial_account', 'chart_account', 'import_batch',
    'transaction_record', 'posting_split', 'audit_event', 'transfer_match',
    'transaction_rule', 'tax_year_settings',
    'financial_account_cash_flow_classification', 'chart_account_cash_flow_classification',
  ];
  for (const table of requiredTables) {
    const setup = await fixture();
    try {
      const current = await databaseBytes(`safe-${table}`);
      await mkdir(path.dirname(setup.activePath), { recursive: true });
      await writeFile(setup.activePath, current);
      const broken = new (await sql()).Database(current);
      broken.run(`DROP TABLE ${table}`);
      const selected = path.join(setup.backupDirectory, `${table}.sqlite`);
      await writeFile(selected, broken.export());
      broken.close();

      await assert.rejects(() => setup.manager.restore(current, selected), /Schema 7 database is missing required table/);
      assert.equal(await companyId(new Uint8Array(await readFile(setup.activePath))), `safe-${table}`);
      assert.deepEqual(await readdir(setup.backupDirectory), [`${table}.sqlite`]);
    } finally { await rm(setup.root, { recursive: true, force: true }); }
  }
});

test('rejects damaged schema-7 columns, indexes, constraints, and foreign keys before activation', async () => {
  const cases: Array<{ name: string; damage: (database: import('sql.js').Database) => void; message: RegExp }> = [
    {
      name: 'duplicate-version',
      damage: database => database.run('INSERT INTO schema_version(version) VALUES (7)'),
      message: /schema_version must contain exactly one row/,
    },
    {
      name: 'column',
      damage: database => {
        database.run('ALTER TABLE tax_year_settings RENAME TO tax_year_settings_damaged');
        database.run(`CREATE TABLE tax_year_settings (
          tax_year INTEGER PRIMARY KEY, federal_income_tax_account_ids_json TEXT NOT NULL,
          state_local_income_tax_account_ids_json TEXT NOT NULL, include_federal_income_tax INTEGER NOT NULL,
          include_state_local_income_tax INTEGER NOT NULL, confirmed_at_utc TEXT
        )`);
        database.run('DROP TABLE tax_year_settings_damaged');
      },
      message: /missing required column tax_year_settings\.accountant_note/,
    },
    {
      name: 'index',
      damage: database => database.run('DROP INDEX idx_transaction_state_date_account'),
      message: /missing required index idx_transaction_state_date_account/,
    },
    {
      name: 'constraint',
      damage: database => {
        database.run('DROP INDEX idx_financial_account_cash_flow_classification');
        database.run('ALTER TABLE financial_account_cash_flow_classification RENAME TO damaged_classification');
        database.run(`CREATE TABLE financial_account_cash_flow_classification (
          financial_account_id TEXT PRIMARY KEY REFERENCES financial_account(id) ON DELETE CASCADE,
          cash_flow_cash_role TEXT, cash_flow_treatment TEXT NOT NULL,
          cash_flow_status TEXT NOT NULL, cash_flow_source TEXT NOT NULL,
          cash_flow_rationale TEXT NOT NULL, cash_flow_modified_at_utc TEXT
        )`);
        database.run('DROP TABLE damaged_classification');
        database.run('CREATE INDEX idx_financial_account_cash_flow_classification ON financial_account_cash_flow_classification(cash_flow_cash_role, cash_flow_treatment, cash_flow_status)');
      },
      message: /requires financial_account_cash_flow_classification\.cash_flow_cash_role to be NOT NULL/,
    },
    {
      name: 'foreign key',
      damage: database => {
        database.run('ALTER TABLE company_profile RENAME TO damaged_profile');
        database.run(`CREATE TABLE company_profile (
          company_id TEXT PRIMARY KEY, legal_name TEXT NOT NULL, display_name TEXT NOT NULL,
          doing_business_as TEXT, entity_type TEXT, address_line_1 TEXT, address_line_2 TEXT,
          locality TEXT, region TEXT, postal_code TEXT, country_code TEXT, phone TEXT, email TEXT,
          website TEXT, tax_identifier TEXT, created_at TEXT NOT NULL, modified_at TEXT NOT NULL
        )`);
        database.run('INSERT INTO company_profile SELECT * FROM damaged_profile');
        database.run('DROP TABLE damaged_profile');
      },
      message: /missing foreign key company_profile\.company_id/,
    },
  ];
  for (const item of cases) {
    const setup = await fixture();
    try {
      const current = await databaseBytes(`safe-damaged-${item.name}`);
      await mkdir(path.dirname(setup.activePath), { recursive: true });
      await writeFile(setup.activePath, current);
      const broken = new (await sql()).Database(current);
      item.damage(broken);
      const selected = path.join(setup.backupDirectory, `${item.name}.sqlite`);
      await writeFile(selected, broken.export());
      broken.close();
      await assert.rejects(() => setup.manager.restore(current, selected), item.message);
      assert.equal(await companyId(new Uint8Array(await readFile(setup.activePath))), `safe-damaged-${item.name}`);
      assert.deepEqual(await readdir(setup.backupDirectory), [`${item.name}.sqlite`]);
    } finally { await rm(setup.root, { recursive: true, force: true }); }
  }
});

test('does not create a migration backup or activate malformed schema-6 input', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'accounting-migration-failure-'));
  try {
    const settingsPath = path.join(root, 'profile', 'database-locations.json');
    const activePath = path.join(root, 'active', 'tallystick.sqlite');
    const manager = new DatabaseLifecycleManager(await sql(), settingsPath, activePath, () => new Date('2026-08-11T17:04:05.000Z'));
    const malformed = new (await sql()).Database(await databaseBytes('migration-failure', 6));
    malformed.run('DELETE FROM company_profile');
    await assert.rejects(() => manager.backup(malformed.export(), 'PRE_MIGRATION'), /valid company profile/);
    await assert.rejects(() => readFile(path.join(root, 'profile', 'migration-backups')), /ENOENT/);
    malformed.close();
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('refuses to place the live database inside the backup folder', async () => {
  const setup = await fixture();
  try {
    const bytes = await databaseBytes('company');
    await assert.rejects(
      () => setup.manager.relocate(bytes, path.join(setup.backupDirectory, 'live.sqlite')),
      /inside the backup folder/,
    );
  } finally { await rm(setup.root, { recursive: true, force: true }); }
});

function dialogs(responses: number[], files: string[], destination?: string) {
  const messages: string[] = [];
  const ui: BookDialogs = {
    showMessageBox: async options => {
      messages.push(options.message + ' ' + options.detail);
      const response = responses.shift();
      assert.notEqual(response, undefined);
      return { response: response! };
    },
    showOpenDialog: async () => ({ filePaths: files.splice(0, 1) }),
    showSaveDialog: async () => ({ filePath: destination }),
    showErrorBox: (_, message) => assert.fail(message),
  };
  return { ui, messages };
}

test('migrates version 1, switches in place and keeps recent names and backup history per path', async () => {
  const { root, activePath, settingsPath, backupDirectory, manager } = await fixture();
  try {
    const other = path.join(root, 'Ramona.sqlite');
    const folder = path.join(root, 'Rental backups');
    await mkdir(folder);
    await mkdir(path.dirname(activePath));
    const first = await databaseBytes('first');
    const second = await databaseBytes('second');
    await writeFile(activePath, first);
    await writeFile(other, second);
    const previous = path.join(backupDirectory, 'first.sqlite');
    await writeFile(settingsPath, JSON.stringify({ version: 1, currentDatabasePath: activePath,
      backupDirectory, latestVerifiedBackupPath: previous, latestVerifiedBackupAtUtc: '2026-01-01T00:00:00Z' }));
    await manager.startup();
    const unchanged = await readFile(settingsPath);
    assert.equal(JSON.parse(unchanged.toString()).version, 2);
    await chooseBook(manager, dialogs([1], [other]).ui);
    await assert.rejects(manager.select(other, first), /changed/);
    assert.deepEqual(await readFile(settingsPath), unchanged);
    const picker = dialogs([0], [other]);
    await chooseBook(manager, picker.ui);
    assert.equal(picker.messages.length, 1);
    assert.match(picker.messages[0], /Display second/);
    const reopened = new DatabaseLifecycleManager(await sql(), settingsPath, activePath);
    assert.equal((await reopened.startup()).file, other);
    const locations = await reopened.locations();
    assert.equal(locations.latestVerifiedBackupPath, undefined);
    assert.equal(locations.backupDirectory, undefined);
    const configured = await reopened.setBackupDirectory(folder);
    assert.equal(path.basename(configured.backupDirectory!), 'Rental backups');
    assert.deepEqual(locations.recentDatabases, [{ name: 'Display first', path: activePath }]);
    const backup = await reopened.backup(second);
    await assert.rejects(reopened.inspect(backup.path), /backup/);
    await chooseBook(reopened, dialogs([0], []).ui, activePath);
    assert.equal((await manager.locations()).latestVerifiedBackupPath, undefined);
    assert.equal((await manager.locations()).backupDirectory, backupDirectory);
    await manager.select(other, second);
    assert.equal((await manager.locations()).latestVerifiedBackupPath, backup.path);
    await assert.rejects(manager.restore(second, activePath), /Select database/);
    assert.deepEqual(await readFile(activePath), Buffer.from(first));
    assert.deepEqual(await readFile(other), Buffer.from(second));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('blocks Chromium folders, aliases, backup destinations and existing files before relocation writes', async () => {
  const { root, settingsPath, manager } = await fixture();
  try {
    const bytes = await databaseBytes('original');
    const before = await readFile(settingsPath);
    const profile = path.dirname(settingsPath);
    const alias = path.join(root, 'alias');
    await symlink(profile, alias);
    for (const folder of ['databases', 'Databases', 'Local Storage', 'IndexedDB', 'Cache']) {
      for (const base of [profile, alias]) {
        await assert.rejects(manager.relocate(bytes, path.join(base, folder, 'Example', 'live.sqlite')), /Books or Documents/);
      }
    }
    const other = path.join(root, 'other.sqlite');
    await writeFile(other, 'untouched');
    await assert.rejects(manager.relocate(bytes, other), /already exists/);
    assert.equal(await readFile(other, 'utf8'), 'untouched');
    assert.deepEqual(await readdir(profile), ['database-locations.json']);
    assert.deepEqual(await readFile(settingsPath), before);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('allows first launch only once and never seeds a missing registered default book', async () => {
  const { root, settingsPath, activePath, manager } = await fixture();
  try {
    await rm(settingsPath);
    assert.equal((await manager.startup()).bytes, undefined);
    const reopened = new DatabaseLifecycleManager(await sql(), settingsPath, activePath);
    await assert.rejects(reopened.startup(), /ENOENT/);
    await assert.rejects(readFile(activePath), /ENOENT/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

for (const mode of ['original', 'backup']) {
  test('recovers missing folder via ' + mode + ' after retry and cancellation, retaining ledger and audit', async () => {
    const { root, settingsPath, activePath, manager } = await fixture();
    try {
      const db = await rental();
      const bytes = Buffer.from(db.export());
      db.close();
      await mkdir(path.dirname(activePath));
      await writeFile(activePath, bytes);
      const missing = path.join(path.dirname(settingsPath), 'Books', 'Missing', 'live.sqlite');
      const backup = (await manager.relocate(bytes, missing)).safetyBackupPath!;
      await rm(path.dirname(missing), { recursive: true });
      const before = await readFile(settingsPath);
      const error = await manager.startup().then(() => assert.fail('must not open'), e => e);
      assert.equal(error.code, 'ENOENT');
      const cancel = dialogs([1, 1, 2, 1, 3], [activePath, backup], missing);
      assert.equal(await recoverDatabase(manager, error, cancel.ui, activePath, root), false);
      assert.ok(cancel.messages[0].includes(missing));
      assert.equal(await recoverDatabase(manager, error, dialogs([0], []).ui, activePath, root), true);
      const {manifest} = await manager.inspectArchive(backup);
      await assert.rejects(manager.restoreArchive(backup, manifest, activePath), /EEXIST/);
      await assert.rejects(manager.restoreArchive(backup, manifest, path.join(path.dirname(settingsPath), 'databases', 'bad.sqlite')), /Books or Documents/);
      assert.deepEqual(await readFile(settingsPath), before);
      await assert.rejects(readdir(path.dirname(missing)), /ENOENT/);
      const destination = path.join(root, 'recovered.sqlite');
      const pick = mode === 'original' ? dialogs([1, 0], [activePath]) : dialogs([2, 0], [backup], destination);
      assert.equal(await recoverDatabase(manager, error, pick.ui, activePath, root), true);
      const restarted = await new DatabaseLifecycleManager(await sql(), settingsPath, activePath).startup();
      assert.equal(restarted.file, mode === 'original' ? activePath : destination);
      assert.deepEqual(restarted.bytes, bytes);
      assert.deepEqual(await backupImage(backup), bytes);
      assert.deepEqual(await readFile(activePath), bytes);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
}

test('preserves verified schema 8 bytes before migration and rejects broken schema 9 attachments', async () => {
  const setup = await fixture();
  try {
    const original = await databaseBytes('legacy-eight', 8);
    const backup = await setup.manager.backup(original, 'PRE_MIGRATION');
    assert.deepEqual(new Uint8Array(await backupImage(backup.path)), original);
    const db = new (await sql()).Database(original);
    applySchema9Migration(db);
    setup.manager.validateDatabase(db.export());
    db.run("UPDATE attachment_book SET storage_id='../outside'");
    await assert.rejects(setup.manager.backup(db.export()), /attachment/);
    db.run('DROP TABLE attachment_document');
    assert.throws(() => setup.manager.validateDatabase(db.export()), /attachment_document/);
    assert.deepEqual(new Uint8Array(await backupImage(backup.path)), original);
    db.close();
  } finally { await rm(setup.root, { recursive: true, force: true }); }
});

test('attachment sessions follow the authoritative SQLite image and expire on reopen', async () => {
  const setup = await fixture();
  const host = new SqliteHostStore(await sql());
  try {
    const bytes = await databaseBytes('attachments', 9);
    const book = path.join(setup.root, 'test.sqlite');
    await writeFile(book, bytes);
    const receipt = path.join(await realpath(setup.root), 'test.pdf');
    await writeFile(receipt, '%PDF-1.7\nreceipt');
    host.open(bytes, book);
    const store = await host.attachments(AttachmentStore);
    assert.equal(store, await host.attachments(AttachmentStore));
    const [one, two, three] = await store.chooseFiles(store.session, async () => [receipt, receipt, receipt]);
    for (const [choice, fail] of [[one, true], [two, false]] as const) {
      const result = await store.prepare(store.session, choice.selectionToken, 'managed');
      const item = result.content!;
      const next = new (await sql()).Database(host.exportBytes());
      next.run('INSERT INTO attachment_content VALUES (?,?,?,?)', [item.id, item.relativePath, item.byteCount, item.sha256]);
      const image = next.export();
      next.close();
      if (fail) assert.throws(() => host.persistAndReplace(image, () => { throw new Error('disk full'); }), /disk full/);
      else host.persistAndReplace(image, () => {});
      await store.finish(store.session, result.operationId);
      const copy = path.join(setup.root, item.relativePath);
      if (fail) await assert.rejects(readFile(copy), /ENOENT/);
      else assert.deepEqual(await readFile(copy), await readFile(receipt));
    }
    host.open(host.exportBytes(), book);
    await assert.rejects(store.prepare(store.session, three.selectionToken, 'managed'), /book changed/);
    const fresh = await host.attachments(AttachmentStore);
    assert.notEqual(fresh.session, store.session);
    await assert.rejects(fresh.prepare(fresh.session, three.selectionToken, 'managed'), /Select/);
  } finally {
    host.close();
    await rm(setup.root, { recursive: true, force: true });
  }
});

async function rental(version = 10) {
  const db = new (await sql()).Database(await databaseBytes('rental', version));
      db.run(`INSERT INTO financial_account(id,type,name,institution_or_entity,opening_balance_minor,opening_balance_date,
        account_type,detail_type,classification_status,import_enabled,supported_source_kinds_json,opening_balance_source)
        VALUES ('bank','BANK','Checking','Bank','0','2026-01-01','BANK','Checking','CONFIRMED',1,'["CSV"]','DERIVED_EQUITY');
        INSERT INTO financial_account_cash_flow_classification VALUES ('bank','CASH','CASH_BALANCE','CONFIRMED','DEFAULT','Checking',NULL);
        INSERT INTO transaction_record(id,account_id,posting_date,amount_minor,currency,raw_description,description,state,created_at_utc,modified_at_utc)
        VALUES ('tx','bank','2026-01-02','12345','USD','rent','rent','PENDING','2026-01-02T00:00:00.000Z','2026-01-02T00:00:00.000Z');
        INSERT INTO audit_event(id,timestamp_utc,operation,entity_type,entity_id) VALUES ('audit','2026-01-02T00:00:00.000Z','IMPORT','TRANSACTION','tx');`);
  return db;
}

async function archiveBook(t: import('node:test').TestContext, version = 10) {
  const setup = await fixture();
  t.after(() => rm(setup.root, { recursive: true, force: true }));
  const db = await rental(version);
  const base = path.dirname(setup.activePath);
  const storage = databaseAttachments(db).storageId;
  const id = crypto.randomUUID();
  const relative = managedPath(storage, 2026, id, 'pdf');
  const file = path.join(base, relative);
  const external = path.join(await realpath(setup.root), 'bill.pdf');
  const receipt = Buffer.from('%PDF-1.7 rent');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, receipt);
  await writeFile(external, '%PDF-1.7 tax');
  db.run('INSERT INTO attachment_content VALUES (?,?,?,?)', [id, relative, receipt.length, digest(receipt)]);
  const time = '2026-02-01T00:00:00.000Z';
  for (const [order, provider] of ['managed','file','web'].entries()) {
    const document = crypto.randomUUID();
    db.run('INSERT INTO attachment_document VALUES (?,?,?,?,?,?,?,?,?,?,?)', [document, provider, 'rent.pdf','application/pdf', time, time,
      order === 0 ? id : null, order === 1 ? external : null, order === 2 ? 'https://example.invalid/bill' : null, null, null]);
    db.run('INSERT INTO transaction_attachment VALUES (?,?,?,NULL)', ['tx', document, order]);
  }
  const bytes = Buffer.from(db.export());
  db.close();
  await writeFile(setup.activePath, bytes);
  return { ...setup, bytes, file, external, storage, receipt };
}

test('archive collects approved links only, survives missing originals and restores into isolated storage', async t => {
  const { manager, activePath, root, bytes, storage } = await archiveBook(t);
  const first = await manager.backup(bytes);
  const archived = await manager.backup(bytes, 'MANUAL', { approve: async doc => doc.provider === 'file' });
  assert.deepEqual(await readFile(activePath), bytes);
  const { manifest } = await manager.inspectArchive(archived.path);
  assert.equal(manifest.external.collected, 1);
  assert.equal(manifest.external.linkedOnly, 1);
  assert.equal(manifest.counts.managedFiles, 2);
  const locations = await manager.locations();
  assert.notEqual(first.path, archived.path);
  assert.equal(locations.latestVerifiedBackupPath, archived.path);
  const original = await readFile(archived.path);
  await rm(path.dirname(activePath), { recursive: true });
  await rm(path.join(root, 'bill.pdf'));
  const target = path.join(root, 'clean', 'book.sqlite');
  await manager.restoreArchive(archived.path, manifest, target);
  const reopened = await manager.startup();
  assert.equal(reopened.file, target);
  const db = new (await sql()).Database(reopened.bytes);
  const graph = databaseAttachments(db);
  assert.notEqual(graph.storageId, storage);
  assert.equal(graph.links.length, 3);
  assert.equal(graph.documents[2].provider, 'web');
  assert.equal(db.exec('SELECT amount_minor FROM transaction_record')[0].values[0][0], '12345');
  assert.equal(db.exec('SELECT id FROM audit_event')[0].values[0][0], 'audit');
  for (const item of graph.contents) assert.equal(digest(await readFile(path.join(path.dirname(target), item.relativePath))), item.sha256);
  db.close();
  assert.deepEqual(await readFile(archived.path), original);
  assert.equal((await manager.locations()).backupDirectory, undefined);
});

test('archive failures preserve the live book and last verified archive, relocation requires full safety', async t => {
  const { manager, root, file, bytes, activePath, external } = await archiveBook(t);
  const archive = await manager.backup(bytes);
  const info = await manager.inspectArchive(archive.path);
  assert.equal(info.manifest.external.linkedOnly, 2);
  const damaged = await readFile(archive.path);
  const offset = damaged.indexOf('%PDF-1.7 rent');
  assert.ok(offset > 0);
  damaged[offset] ^= 1;
  const corrupt = path.join(root, 'bad.tallybackup');
  await writeFile(corrupt, damaged);
  await assert.rejects(manager.restoreArchive(corrupt, info.manifest, undefined, bytes));
  await rm(external);
  await assert.rejects(manager.backup(bytes, 'MANUAL', { approve: async () => true }), /Collection stopped/);
  await assert.rejects(manager.backup(bytes, 'MANUAL', { signal: AbortSignal.abort() }));
  await writeFile(file, '%PDF-1.7 changed');
  const target = path.join(root, 'moved', 'new.sqlite');
  await assert.rejects(manager.relocate(bytes, target), /rent.pdf/);
  assert.equal((await manager.locations()).latestVerifiedBackupPath, archive.path);
  assert.deepEqual(await readFile(activePath), bytes);
  await assert.rejects(readFile(target), /ENOENT/);
  assert.equal(publicAddress('127.0.0.1'), false);
  assert.equal(publicAddress('169.254.169.254'), false);
});

test('moving and replacing a managed book verifies safety archives and preserves old files', async t => {
  const { manager, root, bytes, file, receipt, activePath } = await archiveBook(t);
  const moved = await manager.relocate(bytes, path.join(root, 'moved', 'live.sqlite'));
  assert.match(moved.safetyBackupPath!, /\.tallybackup$/);
  const { manifest } = await manager.inspectArchive(moved.safetyBackupPath!);
  assert.deepEqual(await readFile(activePath), bytes);
  assert.deepEqual(await readFile(file), receipt);
  const snapshot = (await manager.startup()).bytes!;
  const replaced = await manager.restoreArchive(moved.safetyBackupPath!, manifest, undefined, snapshot);
  assert.notEqual(replaced.safetyBackupPath, moved.safetyBackupPath);
  await manager.inspectArchive(replaced.safetyBackupPath!);
  assert.equal(replaced.path, moved.path);
  const db = new (await sql()).Database((await manager.startup()).bytes);
  assert.deepEqual(await readFile(path.join(path.dirname(moved.path), databaseAttachments(db).contents[0].relativePath)), receipt);
  db.close();
});

test('restores legacy SQLite by migrating a private image before activation', async t => {
  const { root, manager, backupDirectory } = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(backupDirectory, 'legacy.sqlite');
  const bytes = await databaseBytes('legacy', 8);
  await writeFile(source, bytes);
  await manager.recoverBackup(source, path.join(root, 'new.sqlite'), bytes);
  assert.equal(manager.schemaVersion((await manager.startup()).bytes!), 10);
  assert.deepEqual(new Uint8Array(await readFile(source)), bytes);
});

test('large receipt streams through restore beside another book and survives loss of source volume', async t => {
  const {manager,activePath,bytes,file,storage} = await archiveBook(t);
  const data = Buffer.alloc(50 * 1024 ** 2, 65);
  data.write('%PDF-1.7');
  await writeFile(file,data);
  const db = new (await sql()).Database(bytes);
  db.run('UPDATE attachment_content SET byte_count=?, sha256=?',[data.length,digest(data)]);
  const image = db.export();
  db.close();
  await writeFile(activePath,image);
  const archive = await manager.backup(image);
  const {manifest} = await manager.inspectArchive(archive.path);
  const parent = path.dirname(activePath);
  const sibling = path.join(parent,'other.sqlite');
  await manager.restoreArchive(archive.path,manifest,sibling);
  const other = new (await sql()).Database((await manager.startup()).bytes);
  const graph = databaseAttachments(other);
  other.close();
  assert.notEqual(graph.storageId,storage);
  assert.deepEqual(await readFile(activePath),Buffer.from(image));
  assert.equal(digest(await readFile(file)),digest(data));
  await rm(file);
  assert.equal(digest(await readFile(path.join(parent,graph.contents[0].relativePath))),digest(data));
});

test('interruption at activation and disk full leave prior book selected on restart', async t => {
  const {manager,activePath,bytes,file,root,receipt} = await archiveBook(t);
  const archive = await manager.backup(bytes);
  const {manifest} = await manager.inspectArchive(archive.path);
  const write = t.mock.method(manager as any,'writeVerifiedDatabase',async () => {
    throw Object.assign(new Error('disk full'),{code:'ENOSPC'});
  });
  await assert.rejects(manager.restoreArchive(archive.path,manifest,path.join(root,'failed.sqlite')), /disk full/);
  write.mock.restore();
  assert.equal((await manager.startup()).file,activePath);
  assert.deepEqual(await readFile(activePath),bytes);
  assert.deepEqual(await readFile(file),receipt);
  await rm(file);
  await assert.rejects(manager.backup(bytes));
  assert.equal((await manager.locations()).latestVerifiedBackupPath,archive.path);
});

test('rejects truncated, unsafe and incomplete archives before activation', async t => {
  const {manager,activePath,bytes,root} = await archiveBook(t);
  const archive = await manager.backup(bytes);
  const original = await readFile(archive.path);
  const broken = path.join(root,'malformed.tallybackup');
  for (const buffer of [original.subarray(0,-30),Buffer.from(original.toString('latin1').replaceAll('documents.csv','../escape.csv'),'latin1'),
      Buffer.from(original.toString('latin1').replaceAll('manifest.json','metadata.json'),'latin1')]) {
    assert.notDeepEqual(buffer,original);
    await writeFile(broken,buffer);
    await assert.rejects(manager.inspectArchive(broken));
    assert.deepEqual(await readFile(activePath),bytes);
  }
});

for (const format of ['sqlite', 'tallybackup']) {
  test(format + ' restore offers a single in-place confirmation and protects the open book', async t => {
    const { manager, bytes, activePath, settingsPath } = await archiveBook(t);
    const source = format === 'sqlite' ? path.join(path.dirname(activePath), 'legacy.sqlite') : (await manager.backup(bytes)).path;
    if (format === 'sqlite') await writeFile(source, await databaseBytes('legacy', 8));
    const original = await readFile(source);
    const db = new (await sql()).Database(bytes);
    db.run("UPDATE transaction_record SET description='newer payment'");
    const current = Buffer.from(db.export());
    db.close();
    await writeFile(activePath, current);
    const prior = await readFile(settingsPath);
    const ui = dialogs([], []).ui;
    ui.showSaveDialog = async () => assert.fail('Normal restore must never ask for a destination.');
    let calls = 0;
    ui.showMessageBox = async options => {
      assert.deepEqual(options.buttons, ['Restore', 'Cancel']);
      assert.equal(options.defaultId, 1);
      assert.equal(options.cancelId, 1);
      assert.match(options.message, /Replace the current database/);
      assert.ok(options.detail?.includes(activePath));
      assert.ok(options.detail?.includes(source));
      assert.match(options.detail!, /verify a safety backup/);
      return { response: ++calls === 1 ? 1 : 0 };
    };
    assert.equal(await restoreWithApproval(manager, ui, source, current), undefined);
    assert.deepEqual(await readFile(settingsPath), prior);
    assert.deepEqual(await readFile(activePath), current);
    const restored = await restoreWithApproval(manager, ui, source, current);
    assert.equal(calls, 2);
    assert.equal(restored?.path, activePath);
    assert.equal(restored?.restartRequired, true);
    assert.deepEqual(await readFile(source), original);
    assert.notEqual(restored?.safetyBackupPath, source);
    const safety = await manager.inspectArchive(restored!.safetyBackupPath!);
    assert.equal(safety.manifest.counts.managedFiles, 1);
    const reopened = new (await sql()).Database((await manager.startup()).bytes);
    if (format === 'sqlite') {
      assert.equal(databaseAttachments(reopened).links.length, 0);
      assert.equal(await companyId(reopened.export()), 'legacy');
      const next = await manager.backup(reopened.export());
      assert.equal((await manager.inspectArchive(next.path)).manifest.schemaVersion, 10);
    } else {
      assert.equal(reopened.exec('SELECT description FROM transaction_record')[0].values[0][0], 'rent');
    }
    reopened.close();
  });
}

test('confirmed replacement stops when a managed file prevents a verified safety backup', async t => {
  const {manager, file, bytes, activePath, settingsPath} = await archiveBook(t);
  const source = (await manager.backup(bytes)).path;
  const prior = await readFile(settingsPath);
  await rm(file);
  await assert.rejects(restoreWithApproval(manager, dialogs([0], []).ui, source, bytes), /rent.pdf/);
  assert.deepEqual(await readFile(activePath), bytes);
  assert.deepEqual(await readFile(settingsPath), prior);
});

test('rejects standalone schema 9 backups with or without documents but opens live books', async t => {
  const {manager,activePath,root,settingsPath,bytes} = await archiveBook(t);
  const prior = await readFile(settingsPath);
  for (const image of [bytes, await databaseBytes('empty')]) {
    const file = path.join(root,'standalone.sqlite');
    await writeFile(file,image);
    const message = /Choose a \.tallybackup file/;
    await assert.rejects(restoreWithApproval(manager, dialogs([],[]).ui, file, bytes),message);
    await assert.rejects(recoverWithApproval(manager, dialogs([],[]).ui, file, root),message);
    await assert.rejects(manager.restore(bytes,file),message);
    await assert.rejects(manager.recoverBackup(file,path.join(root,'new.sqlite'),image),message);
    assert.equal((await manager.inspect(file)).bytes.equals(image),true);
  }
  assert.deepEqual(await readFile(settingsPath),prior);
  assert.deepEqual(await readFile(activePath),bytes);
});

test('promotes existing complete backup history over a newer standalone snapshot', async t => {
  const {manager,activePath,root,settingsPath,bytes} = await archiveBook(t);
  const first = await manager.backup(bytes);
  const settings = JSON.parse(await readFile(settingsPath,'utf8'));
  Object.assign(settings.databases[activePath], {
    latestVerifiedArchivePath:first.path,latestVerifiedArchiveAtUtc:first.completedAtUtc,
    latestVerifiedBackupPath:path.join(root,'database-only.sqlite'),latestVerifiedBackupAtUtc:'2026-12-31',
  });
  await writeFile(settingsPath, JSON.stringify(settings));
  await manager.startup();
  const book = JSON.parse(await readFile(settingsPath,'utf8')).databases[activePath];
  assert.equal(book.latestVerifiedBackupPath,first.path);
  assert.equal(book.latestVerifiedBackupAtUtc,first.completedAtUtc);
  assert.equal(book.latestVerifiedArchivePath,undefined);
});

test('pre-migration backup restores to a current book and the next backup includes its database', async t => {
  const {manager,root,activePath} = await fixture();
  t.after(() => rm(root,{recursive:true,force:true}));
  const legacy = await databaseBytes('old-book',8);
  const safety = await manager.backup(legacy,'PRE_MIGRATION');
  const {manifest} = await manager.inspectArchive(safety.path);
  assert.equal(manifest.schemaVersion,8);
  const current = await databaseBytes('current');
  await mkdir(path.dirname(activePath),{recursive:true});
  await writeFile(activePath,current);
  const result = await manager.restoreArchive(safety.path,manifest,undefined,current);
  assert.deepEqual(new Uint8Array(await backupImage(result.safetyBackupPath!)),current);
  const restored = (await manager.startup()).bytes!;
  assert.equal(manager.schemaVersion(restored),10);
  assert.equal(await companyId(restored),'old-book');
  const next = await manager.backup(restored);
  assert.deepEqual(await backupImage(next.path),Buffer.from(restored));
  assert.equal((await manager.inspectArchive(next.path)).manifest.counts.managedFiles,0);
});

test('excluded deletion cleans only verified managed copies after successful persistence', async t => {
  for (const changed of [false, true]) {
    const { bytes, file, activePath, external, receipt } = await archiveBook(t);
    const engine = await sql();
    const host = new SqliteHostStore(engine, removeDeletedCopies);
    const db = new engine.Database(bytes);
    db.run("UPDATE transaction_record SET state='EXCLUDED'");
    host.open(db.export(), activePath);
    db.run('DELETE FROM transaction_attachment; DELETE FROM attachment_document; DELETE FROM attachment_content; DELETE FROM transaction_record;');
    const next = db.export();
    db.close();
    const original = await readFile(external);
    assert.throws(() => host.persistAndReplace(next, () => { throw new Error('disk full'); }), /disk full/);
    assert.deepEqual(await readFile(file), receipt);
    if (changed) await writeFile(file, 'unexpected');
    host.persistAndReplace(next, () => {});
    if (changed) assert.equal(await readFile(file, 'utf8'), 'unexpected');
    else await assert.rejects(readFile(file), /ENOENT/);
    assert.deepEqual(await readFile(external), original);
    host.close();
  }
});

test('schema 9 shared receipts become independent on upgrade and archive restore', async t => {
  const {manager,activePath,root,bytes,receipt} = await archiveBook(t, 9);
  const engine = await sql();
  const db = new engine.Database(bytes);
  db.run(`INSERT INTO transaction_record(id,account_id,posting_date,amount_minor,currency,raw_description,description,state,created_at_utc,modified_at_utc)
    SELECT 'tx2',account_id,posting_date,amount_minor,currency,raw_description,description,state,created_at_utc,modified_at_utc FROM transaction_record WHERE id='tx';
    INSERT INTO transaction_attachment SELECT 'tx2',document_id,display_order,caption FROM transaction_attachment WHERE transaction_id='tx'`);
  const legacy = db.export();
  db.close();
  await writeFile(activePath,legacy);
  const backup = await manager.backup(legacy,'PRE_MIGRATION');
  const {manifest} = await manager.inspectArchive(backup.path);
  const check = async (file: string) => {
    const saved = await readFile(file);
    assert.equal(manager.schemaVersion(saved),10);
    const snapshot = new engine.Database(saved);
    const graph = databaseAttachments(snapshot);
    snapshot.close();
    assert.equal(new Set(graph.links.map(l => l.documentId)).size,6);
    assert.equal(new Set(graph.contents.map(c => c.relativePath)).size,2);
    for (const item of graph.contents) assert.deepEqual(await readFile(path.join(path.dirname(file),item.relativePath)),receipt);
  };
  const current = await manager.upgradeAttachments(legacy);
  await check(activePath);
  assert.equal((await manager.inspectArchive((await manager.backup(current)).path)).manifest.counts.managedFiles,2);
  const restored = path.join(root,'converted.sqlite');
  await manager.restoreArchive(backup.path,manifest,restored);
  await check(restored);
});

test('personal books are empty and independent and creation is exclusive', async t => {
  const {manager,root,backupDirectory,activePath} = await fixture();
  t.after(()=>rm(root,{recursive:true,force:true}));
  const {starterBook} = await import('../shared/book-templates');
  const input = starterBook('personal',2026);
  const first = path.join(root,'one.sqlite');
  await assert.rejects(manager.createBook(path.join(backupDirectory,'bad.sqlite'),input));
  assert.equal((await manager.locations()).currentDatabasePath,activePath);
  const identities = new Set();
  for (const file of [first,path.join(root,'two.sqlite')]) {
    await manager.createBook(file,input);
    const {bytes} = await manager.startup();
    const db = new (await sql()).Database(bytes!);
    identities.add(databaseAttachments(db).storageId);
    identities.add(db.exec('SELECT id FROM company')[0].values[0][0]);
    assert.equal(db.exec('SELECT count(*) FROM chart_account')[0].values[0][0],15);
    assert.equal(db.exec('SELECT name FROM financial_account')[0].values[0][0],input.name);
    assert.equal(db.exec('SELECT * FROM transaction_record').length,0);
    assert.equal((await manager.locations()).backupDirectory,undefined);
    db.close();
  }
  assert.equal(identities.size,4);
  const before = await readFile(first);
  await assert.rejects(manager.createBook(first,input));
  assert.deepEqual(await readFile(first),before);
  assert.equal((await manager.locations()).currentDatabasePath,path.join(root,'two.sqlite'));
});

test('new templates reopen with only their selected sources and typed chart accounts', async t => {
  const {manager,root} = await fixture();
  t.after(()=>rm(root,{recursive:true,force:true}));
  const {starterBook,templates}=await import('../shared/book-templates');
  for(const key of ['business','rental','blank','personal'] as const){
    const input=starterBook(key,2026);
    input.name='Test '+key;
    if(key==='business'){
      input.sources[0].name='Custom Checking';
      input.sources.push({kind:'Credit Card',name:'Card'});
      input.categories=input.categories.filter(item=>item.name!=='Meals');
    }
    const file=path.join(root,key+'.sqlite');
    await manager.createBook(file,input);
    const {bytes}=await manager.startup();
    const db=new (await sql()).Database(bytes!);
    try {
      const rows=(query:string)=>db.exec(query)[0]?.values??[];
      assert.deepEqual(rows('SELECT name,account_type,detail_type FROM chart_account ORDER BY display_order'),
        input.categories.map(c=>[c.name,c.accountType,c.detailType]));
      assert.deepEqual(rows('SELECT name,detail_type FROM financial_account ORDER BY name'),
        input.sources.map(s=>[s.name,s.kind]).sort());
      assert.deepEqual(rows('SELECT count(*) FROM chart_account_cash_flow_classification'),[[input.categories.length]]);
      assert.deepEqual(rows('SELECT count(*) FROM financial_account_cash_flow_classification'),[[input.sources.length]]);
      assert.deepEqual(rows('SELECT reason FROM audit_event'),[[templates[key].label+' v1']]);
      assert.deepEqual(rows('SELECT * FROM transaction_record'),[]);
      if(key==='business')assert.deepEqual(rows('SELECT DISTINCT type FROM chart_account ORDER BY type').flat(),
        ['ASSET','COGS','EQUITY','EXPENSE','INCOME','LIABILITY','OTHER_EXPENSE','OTHER_INCOME']);
      if(key==='rental')assert.deepEqual(rows("SELECT name,type FROM chart_account WHERE name IN ('Rental Income','Mortgage Interest','Mortgage Principal','Depreciation','Interest Income') ORDER BY name"),
        [['Depreciation','OTHER_EXPENSE'],['Interest Income','OTHER_INCOME'],['Mortgage Interest','EXPENSE'],['Mortgage Principal','LIABILITY'],['Rental Income','INCOME']]);
      if(key==='blank')assert.deepEqual([input.sources.length,input.categories.length],[0,0]);
    }finally{db.close();}
    const bad=starterBook('rental',2026);
    bad.categories[0].detailType='Checking';
    await assert.rejects(manager.createBook(path.join(root,'bad.sqlite'),bad),/valid detail/);
    bad.categories[0].name=' checking ';
    await assert.rejects(manager.createBook(path.join(root,'bad.sqlite'),bad),/appears twice/);
    assert.equal((await manager.locations()).currentDatabasePath,file);
  }
});
