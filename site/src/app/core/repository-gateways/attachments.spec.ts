import { TestBed } from '@angular/core/testing';
import { managedPath, newAttachmentGraph } from '../../../shared/attachments';
import { ACCOUNTING_APPLICATION } from '../application-interface/accounting.application';
import { DefaultAccountingApplication } from '../application-services/default-accounting.application';
import { BackupBundleService } from '../backup-services/backup-bundle.service';
import { ImportPipelineService } from '../import-services/import-pipeline.service';
import { SqliteDatabaseGateway } from '../sqlite-gateway/sqlite-database.gateway';
import { ACCOUNTING_REPOSITORY } from './accounting.repository';
import { InMemoryAccountingRepository } from './in-memory-accounting.repository';
import { SqliteAccountingRepository } from './sqlite-accounting.repository';

for (const implementation of [InMemoryAccountingRepository, SqliteAccountingRepository]) {
  describe(implementation.name + ' attachments', () => {
    beforeEach(async () => {
      TestBed.configureTestingModule({ providers: [
        SqliteDatabaseGateway, ImportPipelineService, BackupBundleService,
        { provide: ACCOUNTING_REPOSITORY, useClass: implementation },
        { provide: ACCOUNTING_APPLICATION, useClass: DefaultAccountingApplication },
      ] });
      const repo = TestBed.inject(ACCOUNTING_REPOSITORY);
      if (repo instanceof SqliteAccountingRepository) await repo.initialize();
      const app = TestBed.inject(ACCOUNTING_APPLICATION);
      app.commitImport(app.previewImport({
        destinationAccountId: app.listAccounts()[0].id, fileName: 'fixture.csv', kind: 'CSV',
        content: 'Date,Description,Amount\n2026-02-01,First,-10\n2026-02-02,Second,-20',
      }).previewToken);
      const [first, second] = [...repo.transactions.keys()];
      const revision = repo.getDatabaseRevision();
      const graph = repo.attachments;
      const contentId = crypto.randomUUID();
      const now = new Date().toISOString();
      const common = { originalName: 'receipt.pdf', mediaType: 'application/pdf', createdAtUtc: now, modifiedAtUtc: now };
      repo.transaction(() => {
        graph.contents.push({ id: contentId, relativePath: managedPath(graph.storageId, 2026, contentId, 'pdf'),
          byteCount: 1234, sha256: 'a'.repeat(64) });
        graph.documents.push(
          { ...common, id: crypto.randomUUID(), provider: 'managed', contentId },
          { ...common, id: crypto.randomUUID(), provider: 'file', filePath: '/Volumes/Records/receipt.pdf' },
          { ...common, id: crypto.randomUUID(), provider: 'web', url: 'https://example.org/receipt' },
        );
        graph.documents.forEach((doc, displayOrder) => graph.links.push({ transactionId: first, documentId: doc.id, displayOrder }));
        graph.links.push({ transactionId: second, documentId: graph.documents[0].id, displayOrder: 0, caption: 'Shared receipt' });
      });
      expect(repo.getDatabaseRevision()).not.toBe(revision);
    });

    it('preserves shared documents through ordinary saves, portable restore and reopening', async () => {
      const repo = TestBed.inject(ACCOUNTING_REPOSITORY);
      const app = TestBed.inject(ACCOUNTING_APPLICATION);
      const expected = structuredClone(repo.attachments);
      const bundle = app.createBackupBundle();
      expect(app.verifyBackupBundle(bundle).valid).toBeTrue();
      repo.transaction(() => { repo.attachments = newAttachmentGraph(); });
      app.restoreBackupBundle(bundle);
      repo.transaction(() => { repo.company.name = 'Renamed'; });
      expect(repo.attachments).toEqual(expected);
      if (repo instanceof SqliteAccountingRepository) {
        const db = new SqliteDatabaseGateway();
        const reopened = new SqliteAccountingRepository(db);
        await reopened.initialize(repo.exportDatabaseBytes());
        expect(reopened.attachments).toEqual(expected);
        db.close();
      }
    });

    it('rolls back broken graphs without losing the prior links', () => {
      const repo = TestBed.inject(ACCOUNTING_REPOSITORY);
      const original = structuredClone(repo.attachments);
      for (const change of [
        () => repo.attachments.links.push(repo.attachments.links[0]),
        () => repo.attachments.documents.pop(),
        () => repo.attachments.contents.pop(),
        () => repo.attachments.contents[0].relativePath = '../outside.pdf',
        () => repo.attachments.contents[0].sha256 = 'bad',
        () => Object.assign(repo.attachments.documents[0], { url: 'https://example.org' }),
        () => Object.assign(repo.attachments.documents[2], { url: 'file:///secret' }),
        () => Object.assign(repo.attachments.documents[2], { url: 'https://example.org/?access_token=test' }),
        () => Object.assign(repo.attachments.documents[0], { bytes: [1, 2] }),
        () => repo.transactions.delete(original.links[0].transactionId),
      ]) {
        expect(() => repo.transaction(() => { change(); })).toThrow();
        expect(repo.attachments).toEqual(original);
        expect(repo.transactions.size).toBe(2);
      }
    });

    it('rejects invalid portable links and preserves schema 8 classification validation', () => {
      const app = TestBed.inject(ACCOUNTING_APPLICATION);
      const repo = TestBed.inject(ACCOUNTING_REPOSITORY);
      const original = structuredClone(repo.attachments);
      const data = JSON.parse(app.exportAllData());
      data.attachments.links[0].transactionId = 'missing';
      const bundle = TestBed.inject(BackupBundleService).create(JSON.stringify(data));
      expect(app.verifyBackupBundle(bundle).valid).toBeFalse();
      expect(() => app.restoreBackupBundle(bundle)).toThrow();
      expect(() => app.importAllData(JSON.stringify(data))).toThrow();
      delete data.attachments;
      expect(() => app.importAllData(JSON.stringify(data))).toThrow();
      data.schemaVersion = 8;
      expect(() => app.importAllData(JSON.stringify({ ...data, cashFlowClassifications: [] }))).toThrow();
      expect(repo.attachments).toEqual(original);
      app.importAllData(JSON.stringify(data));
      expect(repo.attachments.documents).toEqual([]);
      expect(repo.transactions.size).toBe(2);
    });
  });
}
