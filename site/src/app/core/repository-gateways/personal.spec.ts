import { TestBed } from '@angular/core/testing';
import initSqlJs from 'sql.js';
import * as XLSX from 'xlsx';
import { personalTemplate } from '../../../shared/personal';
import { ACCOUNTING_APPLICATION, AccountingApplication } from '../application-interface/accounting.application';
import { ManualEntry } from '../application-interface/manual';
import { DefaultAccountingApplication, ATTACHMENT_STORAGE } from '../application-services/default-accounting.application';
import { BackupBundleService } from '../backup-services/backup-bundle.service';
import { ImportPipelineService } from '../import-services/import-pipeline.service';
import { SqliteDatabaseGateway } from '../sqlite-gateway/sqlite-database.gateway';
import { personalDatabase } from '../sqlite-gateway/personal-book';
import { ACCOUNTING_REPOSITORY, AccountingRepository } from './accounting.repository';
import { InMemoryAccountingRepository } from './in-memory-accounting.repository';
import { SqliteAccountingRepository } from './sqlite-accounting.repository';

for (const implementation of [InMemoryAccountingRepository,SqliteAccountingRepository]) {
  describe(implementation.name+' personal expenses',()=>{
    let app:AccountingApplication, repo:AccountingRepository, entry:ManualEntry;
    const tools = {session:'test',prepareManual:async()=>({operationId:'op',items:[]}),finish:async()=>{}};
    beforeEach(async()=>{
      TestBed.configureTestingModule({providers:[SqliteDatabaseGateway,ImportPipelineService,BackupBundleService,
        {provide:ATTACHMENT_STORAGE,useValue:tools},
        {provide:ACCOUNTING_REPOSITORY,useClass:implementation},
        {provide:ACCOUNTING_APPLICATION,useClass:DefaultAccountingApplication}]});
      repo=TestBed.inject(ACCOUNTING_REPOSITORY);
      if (repo instanceof SqliteAccountingRepository) {
        const sql = await initSqlJs({locateFile:file=>'assets/'+file});
        await repo.initialize(personalDatabase(sql,{name:'Household',year:2026,categories:personalTemplate.groups.flatMap(g=>g.categories)}));
      }
      app=TestBed.inject(ACCOUNTING_APPLICATION);
      entry={companyId:app.getCompany().id,accountId:app.listAccounts()[0].id,category:app.listChartAccounts().find(c=>c.accountType==='EXPENSE')!.id,
        date:'2025-12-31',description:'Registration',payee:'DMV',amount:'485.01',kind:'Payment',receipts:[]};
    });
    it('saves exact cents and manual provenance, confirms repeats and supports undo',async()=>{
      const payment=await app.saveManual(entry,true);
      expect(payment.amount.minorUnits).toBe(-48501n);
      expect(payment.sourceBatchId).toBeUndefined();
      expect(repo.batches.size).toBe(0);
      expect(repo.audit.some(e=>e.operation==='CREATE_MANUAL_TRANSACTION')).toBeTrue();
      expect(app.duplicateManual({...entry,description:'other',payee:' dmv '})?.id).toBe(payment.id);
      await expectAsync(app.saveManual(entry,true)).toBeRejected();
      await app.saveManual(entry,true,payment.id);
      app.undo([payment.id]);
      expect(app.getTransaction(payment.id)?.state).toBe('PENDING');
      expect((await app.saveManual({...entry,kind:'Refund',category:''},false)).amount.minorUnits).toBe(48501n);
      for(const amount of ['0','-2','1,000','0.123','1e3']) await expectAsync(app.saveManual({...entry,amount},false)).toBeRejected();
      if(repo instanceof SqliteAccountingRepository) {
        expect(app.listChartAccounts().length).toBe(15);
        expect(repo.rules.size).toBe(0);
        const db=new SqliteDatabaseGateway();
        const reopened=new SqliteAccountingRepository(db);
        await reopened.initialize(repo.exportDatabaseBytes());
        expect(reopened.transactions.get(payment.id)?.payee).toBe('DMV');
        expect(reopened.company.activeTaxYear).toBe(2026);
        db.close();
      }
    });
    it('imports expenses from CSV and Excel with their categories',()=>{
      const rows=[['Date','Description','Amount','Category'],['2026-01-01','Fee','-12',repo.chartAccounts.get(entry.category)!.name]];
      const wb=XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(rows),'Expenses');
      for(const kind of ['CSV','EXCEL'] as const) {
        const preview=app.previewImport({kind,fileName:kind==='CSV'?'x.csv':'x.xlsx',destinationAccountId:entry.accountId,
          content:kind==='CSV'?rows.map(r=>r.join(',')).join('\n'):XLSX.write(wb,{type:'array',bookType:'xlsx'})});
        expect(preview.rows[0].categoryId).toBe(entry.category);
        if(kind==='EXCEL') app.commitImport(preview.previewToken);
      }
      expect([...repo.transactions.values()][0].splits[0].chartAccountId).toBe(entry.category);
    });
    it('rejects double submission and a stale receipt draft',async()=>{
      entry.receipts=['token'];
      const finish=spyOn(tools,'finish').and.callThrough();
      const pending=app.saveManual(entry,true);
      const again=app.saveManual(entry,true);
      repo.transaction(()=>{repo.company.name='Changed';});
      await expectAsync(again).toBeRejected();
      await expectAsync(pending).toBeRejectedWithError(/book changed/);
      expect(repo.transactions.size).toBe(0);
      expect(finish).toHaveBeenCalled();
    });
  });
}
