import { TestBed } from '@angular/core/testing';
import initSqlJs from 'sql.js';
import * as XLSX from 'xlsx';
import { starterBook } from '../../../shared/book-templates';
import { ACCOUNTING_APPLICATION, AccountingApplication } from '../application-interface/accounting.application';
import { ManualEntry } from '../application-interface/manual';
import {
  DefaultAccountingApplication,
  ATTACHMENT_STORAGE,
} from '../application-services/default-accounting.application';
import { BackupBundleService } from '../backup-services/backup-bundle.service';
import { ImportPipelineService } from '../import-services/import-pipeline.service';
import { SqliteDatabaseGateway } from '../sqlite-gateway/sqlite-database.gateway';
import { templateDatabase } from '../sqlite-gateway/template-book';
import { ACCOUNTING_REPOSITORY, AccountingRepository } from './accounting.repository';
import { InMemoryAccountingRepository } from './in-memory-accounting.repository';
import { SqliteAccountingRepository } from './sqlite-accounting.repository';

for (const implementation of [InMemoryAccountingRepository, SqliteAccountingRepository]) {
  describe(implementation.name + ' personal expenses', () => {
    let app: AccountingApplication, repo: AccountingRepository, entry: ManualEntry;
    const tools = {
      session: 'test',
      prepareManual: async () => ({ operationId: 'op', items: [] }),
      finish: async () => {},
    };
    beforeEach(async () => {
      TestBed.configureTestingModule({
        providers: [
          SqliteDatabaseGateway,
          ImportPipelineService,
          BackupBundleService,
          { provide: ATTACHMENT_STORAGE, useValue: tools },
          { provide: ACCOUNTING_REPOSITORY, useClass: implementation },
          { provide: ACCOUNTING_APPLICATION, useClass: DefaultAccountingApplication },
        ],
      });
      repo = TestBed.inject(ACCOUNTING_REPOSITORY);
      if (repo instanceof SqliteAccountingRepository) {
        const sql = await initSqlJs({ locateFile: (file) => 'assets/' + file });
        await repo.initialize(
          templateDatabase(sql, {
            ...starterBook('personal', 2026),
            name: 'Household',
          }),
        );
      }
      app = TestBed.inject(ACCOUNTING_APPLICATION);
      entry = {
        companyId: app.getCompany().id,
        accountId: app.listAccounts()[0].id,
        category: app.listChartAccounts().find((c) => c.accountType === 'EXPENSE')!.id,
        date: '2025-12-31',
        description: 'Registration',
        payee: 'DMV',
        amount: '485.01',
        kind: 'Payment',
        receipts: [],
      };
    });
    it('saves exact cents and manual provenance, confirms repeats and supports undo', async () => {
      const payment = await app.saveManual(entry, true);
      expect(payment.amount.minorUnits).toBe(-48501n);
      expect(payment.sourceBatchId).toBeUndefined();
      expect(repo.batches.size).toBe(0);
      expect(repo.audit.some((e) => e.operation === 'CREATE_MANUAL_TRANSACTION')).toBeTrue();
      expect(app.duplicateManual({ ...entry, description: 'other', payee: ' dmv ' })?.id).toBe(payment.id);
      await expectAsync(app.saveManual(entry, true)).toBeRejected();
      await app.saveManual(entry, true, payment.id);
      app.undo([payment.id]);
      expect(app.getTransaction(payment.id)?.state).toBe('PENDING');
      expect((await app.saveManual({ ...entry, kind: 'Refund', category: '' }, false)).amount.minorUnits).toBe(48501n);
      for (const amount of ['0', '-2', '1,000', '0.123', '1e3'])
        await expectAsync(app.saveManual({ ...entry, amount }, false)).toBeRejected();
      if (repo instanceof SqliteAccountingRepository) {
        expect(app.listChartAccounts().length).toBe(15);
        expect(repo.rules.size).toBe(0);
        const db = new SqliteDatabaseGateway();
        const reopened = new SqliteAccountingRepository(db);
        await reopened.initialize(repo.exportDatabaseBytes());
        expect(reopened.transactions.get(payment.id)?.payee).toBe('DMV');
        expect(reopened.company.activeTaxYear).toBe(2026);
        db.close();
      }
    });
    it('imports expenses from CSV and Excel with their categories', () => {
      const rows = [
        ['Date', 'Description', 'Amount', 'Category'],
        ['2026-01-01', 'Fee', '-12', repo.chartAccounts.get(entry.category)!.name],
      ];
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Expenses');
      for (const kind of ['CSV', 'EXCEL'] as const) {
        const preview = app.previewImport({
          kind,
          fileName: kind === 'CSV' ? 'x.csv' : 'x.xlsx',
          destinationAccountId: entry.accountId,
          content:
            kind === 'CSV'
              ? rows.map((r) => r.join(',')).join('\n')
              : XLSX.write(wb, { type: 'array', bookType: 'xlsx' }),
        });
        expect(preview.rows[0].categoryId).toBe(entry.category);
        if (kind === 'EXCEL') app.commitImport(preview.previewToken);
      }
      expect([...repo.transactions.values()][0].splits[0].chartAccountId).toBe(entry.category);
    });
    it('reconciles the annual example, archived categories, mixed payments and boundaries', async () => {
      const ids = app
        .listChartAccounts()
        .filter((c) => c.accountType === 'EXPENSE')
        .map((c) => c.id);
      const add = (
        description: string,
        amount: string,
        category = ids[0],
        post = true,
        kind: ManualEntry['kind'] = 'Payment',
      ) => app.saveManual({ ...entry, description, payee: '', amount, kind, category }, post);
      await add('DMV', '485');
      await add('Tax', '1200', ids[1]);
      await add('Refund', '35', ids[0], true, 'Refund');
      const split = await add('Mixed', '100', '', false);
      app.split(split.id, [
        { chartAccountId: ids[2], amountMinor: -6000n },
        { chartAccountId: ids[3], amountMinor: -4000n },
      ]);
      app.post([split.id]);
      await add('Pending', '75', '', false);
      app.exclude([(await add('Excluded', '65', '', false)).id], 'test');
      await app.saveManual({ ...entry, date: '2026-01-01' }, true);
      const scope = { from: '2025-01-01', through: '2025-12-31', source: '' };
      const r = app.expenseSummary(scope);
      expect(r.pending.length).toBe(1);
      expect(r.lines.length).toBe(5);
      expect(r.totals).toEqual(jasmine.objectContaining({ count: 4, payments: 178500n, refunds: 3500n, net: 175000n }));
      expect(r.categories.find((c) => c.id === ids[0])?.net).toBe(45000n);
      const other = app.listChartAccounts().find((c) => c.accountType === 'INCOME');
      if (other) {
        app.split(split.id, [
          { chartAccountId: ids[2], amountMinor: -6000n },
          { chartAccountId: other.id, amountMinor: -4000n },
        ]);
        expect(app.expenseSummary(scope).totals.net).toBe(171000n);
      }
      repo.transaction(() => {
        repo.chartAccounts.get(ids[0])!.archived = true;
        repo.accounts.get(entry.accountId)!.archived = true;
      });
      expect(app.expenseSummary({ ...scope, source: entry.accountId }).totals.count).toBe(4);
      await expectAsync(app.saveManual({ ...entry, date: '2026-03-01' }, true)).toBeRejected();
    });
    it('retains zero-net and refund-only categories and rejects stale exports', async () => {
      const ids = app
        .listChartAccounts()
        .filter((c) => c.accountType === 'EXPENSE')
        .map((c) => c.id);
      await app.saveManual(entry, true);
      await app.saveManual({ ...entry, kind: 'Refund' }, true);
      await app.saveManual({ ...entry, category: ids[1], kind: 'Refund', amount: '20' }, true);
      const r = app.expenseSummary({ from: entry.date, through: entry.date, source: '' });
      expect(r.categories.map((c) => c.net).sort()).toEqual([-2000n, 0n]);
      await app.saveManual({ ...entry, amount: '2' }, true);
      await expectAsync(app.exportExpenses(r, { zip: true, notes: false, selected: [] })).toBeRejectedWithError(
        /Refresh/,
      );
    });
    it('rejects double submission and a stale receipt draft', async () => {
      entry.receipts = ['token'];
      const finish = spyOn(tools, 'finish').and.callThrough();
      const pending = app.saveManual(entry, true);
      const again = app.saveManual(entry, true);
      repo.transaction(() => {
        repo.company.name = 'Changed';
      });
      await expectAsync(again).toBeRejected();
      await expectAsync(pending).toBeRejectedWithError(/book changed/);
      expect(repo.transactions.size).toBe(0);
      expect(finish).toHaveBeenCalled();
    });
  });
}

describe('database template startup', () => {
  for (const template of ['business', 'rental', 'blank', 'personal'] as const) {
    it('opens ' + template + ' without filling in demo or removed accounts', async () => {
      TestBed.configureTestingModule({
        providers: [
          SqliteDatabaseGateway,
          ImportPipelineService,
          BackupBundleService,
          { provide: ACCOUNTING_REPOSITORY, useClass: SqliteAccountingRepository },
          { provide: ACCOUNTING_APPLICATION, useClass: DefaultAccountingApplication },
        ],
      });
      const input = starterBook(template, 2025);
      input.name = 'Example';
      input.categories = input.categories.filter((c) => c.name !== 'Advertising and Marketing');
      const sql = await initSqlJs({ locateFile: (file) => 'assets/' + file });
      const repo = TestBed.inject(ACCOUNTING_REPOSITORY) as SqliteAccountingRepository;
      await repo.initialize(templateDatabase(sql, input));
      const app = TestBed.inject(ACCOUNTING_APPLICATION);
      expect(app.getCompany().activeTaxYear).toBe(2025);
      expect(
        app
          .listAccounts()
          .map((a) => a.name)
          .sort(),
      ).toEqual(input.sources.map((s) => s.name).sort());
      expect(
        app
          .listChartAccounts()
          .map((c) => c.name)
          .sort(),
      ).toEqual(input.categories.map((c) => c.name).sort());
      expect(app.expenseSummary({ from: '2025-01-01', through: '2025-12-31', source: '' }).totals.count).toBe(0);
    });
  }
});
