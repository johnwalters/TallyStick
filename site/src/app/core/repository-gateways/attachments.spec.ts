import * as XLSX from 'xlsx';
import { DocumentTools, importIssue } from '../../../shared/attachments';
import { TestBed } from '@angular/core/testing';
import { managedPath, newAttachmentGraph } from '../../../shared/attachments';
import { ACCOUNTING_APPLICATION } from '../application-interface/accounting.application';
import type { AttachmentStorage } from '../../../shared/attachments';
import { ATTACHMENT_STORAGE, DefaultAccountingApplication } from '../application-services/default-accounting.application';
import { BackupBundleService } from '../backup-services/backup-bundle.service';
import { ImportPipelineService } from '../import-services/import-pipeline.service';
import { SqliteDatabaseGateway } from '../sqlite-gateway/sqlite-database.gateway';
import { ACCOUNTING_REPOSITORY } from './accounting.repository';
import { InMemoryAccountingRepository } from './in-memory-accounting.repository';
import { SqliteAccountingRepository } from './sqlite-accounting.repository';

for (const implementation of [InMemoryAccountingRepository, SqliteAccountingRepository]) {
  describe(implementation.name + ' attachments', () => {
    it('reviews CSV and Excel attachments independently of financial data and retries atomically', async () => {
      const app = TestBed.inject(ACCOUNTING_APPLICATION);
      const repo = TestBed.inject(ACCOUNTING_REPOSITORY);
      const tools = TestBed.inject(ATTACHMENT_STORAGE) as DocumentTools;
      const destinationAccountId = app.listAccounts()[0].id;
      const source = {destinationAccountId, fileName: 'test.csv', kind: 'CSV' as const,
        content: 'Date,Description,Amount,Attachment,Attachment 2,AttachmentMode,Memo,Reference\n2026-01-01,Bill,-1,"Résumé, 1.pdf",https://example.org,MANAGED,M,R\nbad,Bill,-1,/secret,,,,'};
      const preview = app.previewImport(source);
      expect(preview.rows[1].documents).toBeUndefined();
      const entries = preview.rows[0].documents!;
      expect(entries.map(item => item.mode)).toEqual(['managed','linked']);
      expect(entries[0].location).toBe('Résumé, 1.pdf');
      expect(importIssue(entries[0])).toContain('folder');
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Date','Description','Amount','Attachment'],['2026-01-01','Bill',-1,'/a b.pdf']]));
      const excel = app.previewImport({...source, kind: 'EXCEL', content: XLSX.write(wb, {type:'array',bookType:'xlsx'})});
      expect(excel.rows[0].documents).toEqual([{rowNumber:2,location:'/a b.pdf',mode:'linked'}]);
      app.discardImportPreview(excel.previewToken);
      await expectAsync(app.commitDocumentImport(excel.previewToken, [], () => destinationAccountId)).toBeRejected();
      expect(() => app.commitImport(preview.previewToken)).toThrow();
      const count = repo.transactions.size;
      entries[0].mode = 'skip';
      const commit = (dest = () => destinationAccountId) => app.commitDocumentImport(preview.previewToken, entries, dest);
      tools.prepareBatch = async () => { throw new Error('failed copy'); };
      await expectAsync(commit()).toBeRejectedWithError('failed copy');
      tools.prepareBatch = async () => ({operationId:'one',items:[await tools.prepare(tools.session,'one','linked')]});
      let first = true;
      await expectAsync(commit(() => first ? (first = false, destinationAccountId) : 'other')).toBeRejected();
      expect(repo.transactions.size).toBe(count);
      const result = await commit();
      const tx = [...repo.transactions.values()].find(t => t.sourceBatchId === result.batch.id)!;
      expect([tx.memo, tx.reference, tx.state]).toEqual(['M','R','PENDING']);
      expect(app.attachments!.counts().get(tx.id)).toBe(1);
      expect(JSON.stringify(repo.audit, (_,v) => typeof v === 'bigint' ? String(v) : v)).not.toContain('Résumé');
    });

    beforeEach(async () => {
      const storage: AttachmentStorage = {
        session: crypto.randomUUID(),
        async prepare(_, token, mode) {
          const now = new Date().toISOString();
          const doc = { id: crypto.randomUUID(), originalName: 'bill.pdf', mediaType: 'application/pdf', createdAtUtc: now, modifiedAtUtc: now };
          if (mode === 'managed') {
            const content = TestBed.inject(ACCOUNTING_REPOSITORY).attachments.contents[0];
            return { operationId: token, document: { ...doc, provider: 'managed', contentId: content.id }, content };
          }
          return { operationId: token, document: { ...doc, provider: 'file', filePath: '/private/bill.pdf' } };
        },
        async finish() {},
        async verify() { return 'verified'; },
      };
      TestBed.configureTestingModule({ providers: [
        SqliteDatabaseGateway, ImportPipelineService, BackupBundleService,
        { provide: ATTACHMENT_STORAGE, useValue: storage },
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

    it('preserves all three reports when one posted transaction loses its shared receipt', async () => {
      const app = TestBed.inject(ACCOUNTING_APPLICATION);
      const repo = TestBed.inject(ACCOUNTING_REPOSITORY);
      const [first,second] = [...repo.transactions.keys()];
      app.postWithCategory(first, app.listChartAccounts()[0].id);
      const reports = () => {
        const startDate = '2026-01-01', endDate = '2026-12-31';
        const financial = <T extends {reportId: unknown; generatedAt: string; databaseRevision: unknown}>(
          {reportId, generatedAt, databaseRevision, ...values}: T) => values;
        return {
          profit: app.getProfitLoss(startDate,endDate,'YEAR'),
          balance: financial(app.getBalanceSheet({asOfDate:endDate,includeZeroBalanceAccounts:false})),
          cash: financial(app.getCashFlowReport({startDate,endDate})),
        };
      };
      const before = reports();
      expect(before.profit.netProfitMinor).not.toBe(0n);
      const service = app.attachments!;
      const documentId = repo.attachments.documents[0].id;
      await service.change(service.context(), {action:'detach',transactionIds:[first],documentId});
      expect(reports()).toEqual(before);
      expect((await service.list([second]))[0].document.id).toBe(documentId);
    });

    it('shares one statement, changes only selected associations and audits without paths', async () => {
      const repo = TestBed.inject(ACCOUNTING_REPOSITORY);
      const app = TestBed.inject(ACCOUNTING_APPLICATION);
      const service = app.attachments!;
      const [first, second] = [...repo.transactions.keys()];
      const original = structuredClone(repo.transactions);
      const start = repo.audit.length;
      const shared = repo.attachments.documents[0].id;
      await service.change(service.context(), { action: 'attach', transactionIds: [first, second], selectionToken: 'private', mode: 'linked' });
      const added = (await service.list([first])).at(-1)!.document.id;
      expect((await service.list([second])).at(-1)!.document.id).toBe(added);
      await service.change(service.context(), { action: 'relink', transactionIds: [first], documentId: added, selectionToken: 'private' });
      expect((await service.list([first])).at(-1)!.document.id).not.toBe(added);
      expect((await service.list([second])).at(-1)!.document.id).toBe(added);
      await service.change(service.context(), { action: 'replace', transactionIds: [first], documentId: shared, selectionToken: 'private' });
      expect((await service.list([first]))[0].document.id).not.toBe(shared);
      expect((await service.list([second]))[0].document.id).toBe(shared);
      await service.change(service.context(), { action: 'detach', transactionIds: [second], documentId: shared });
      expect(repo.attachments.contents.length).toBe(1);
      expect(repo.transactions).toEqual(original);
      const events = repo.audit.slice(start);
      expect(events.map(e => e.operation)).toEqual(['ATTACHMENT_ATTACH','ATTACHMENT_ATTACH','ATTACHMENT_RELINK','ATTACHMENT_REPLACE','ATTACHMENT_DETACH']);
      expect(JSON.stringify(events)).not.toContain('private');
      expect(events[4].before).toEqual({ documentId: shared });
      expect(events[4].entityId).toBe(second);
      const expected = await service.list([first, second]);
      app.postWithCategory(first, app.listChartAccounts()[0].id);
      app.undo([first]);
      app.exclude([second], 'test');
      expect(() => app.deleteExcluded([second])).toThrowError(/attached documents/);
      expect(await service.list([first, second])).toEqual(expected);
      if (repo instanceof SqliteAccountingRepository) {
        const db = new SqliteDatabaseGateway();
        const reopened = new SqliteAccountingRepository(db);
        await reopened.initialize(repo.exportDatabaseBytes());
        expect(reopened.attachments).toEqual(repo.attachments);
        expect(reopened.audit.filter(e => e.operation.startsWith('ATTACHMENT_')).length).toBe(5);
        db.close();
      }
    });

    it('rejects stale sessions and mid-copy edits and finalizes failed writes', async () => {
      const repo = TestBed.inject(ACCOUNTING_REPOSITORY);
      const service = TestBed.inject(ACCOUNTING_APPLICATION).attachments!;
      const storage = TestBed.inject(ATTACHMENT_STORAGE);
      const finish = spyOn(storage, 'finish').and.callThrough();
      const initial = structuredClone(repo.attachments);
      const count = repo.audit.length;
      const request = { action: 'attach', transactionIds: [...repo.transactions.keys()], selectionToken: 'receipt', mode: 'managed' } as const;
      await expectAsync(service.change({ ...service.context(), bookSession: 'other' }, request)).toBeRejected();
      expect(finish).not.toHaveBeenCalled();
      const pending = service.change(service.context(), request);
      repo.transaction(() => { repo.company.name = 'Changed'; });
      await expectAsync(pending).toBeRejectedWithError(/book changed/);
      if (repo instanceof SqliteAccountingRepository) {
        spyOn<any>(TestBed.inject(SqliteDatabaseGateway), 'persistHostSync').and.throwError('disk full');
      } else {
        spyOn(repo, 'transaction').and.throwError('disk full');
      }
      await expectAsync(service.change(service.context(), request)).toBeRejectedWithError(/disk full/);
      expect(finish).toHaveBeenCalledTimes(2);
      expect(repo.attachments).toEqual(initial);
      expect(repo.audit.length).toBe(count);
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
