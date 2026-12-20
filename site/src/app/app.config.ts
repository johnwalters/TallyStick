import { ATTACHMENTS_ENABLED } from '../shared/attachment-release';
import type { DocumentTools } from '../shared/attachments';
import { APP_INITIALIZER, ApplicationConfig, provideZoneChangeDetection } from '@angular/core';
import { provideRouter, withHashLocation } from '@angular/router';

import { routes } from './app.routes';
import { ACCOUNTING_APPLICATION } from './core/application-interface/accounting.application';
import { DefaultAccountingApplication, ATTACHMENT_STORAGE } from './core/application-services/default-accounting.application';
import { ImportPipelineService } from './core/import-services/import-pipeline.service';
import { ACCOUNTING_REPOSITORY } from './core/repository-gateways/accounting.repository';
import { SqliteAccountingRepository } from './core/repository-gateways/sqlite-accounting.repository';
import { SqliteDatabaseGateway } from './core/sqlite-gateway/sqlite-database.gateway';
import { BackupBundleService } from './core/backup-services/backup-bundle.service';

let storage: DocumentTools | undefined;
function initializeAccountingRepository(repository: SqliteAccountingRepository): () => Promise<void> {
  return async () => {
    await repository.initialize();
    const bridge = (globalThis as {localAccounting?: {attachments?: DocumentTools & {start(): Promise<string>}}}).localAccounting?.attachments;
    if (bridge && ATTACHMENTS_ENABLED) {
      try { storage = { ...bridge, session: await bridge.start() }; }
      catch { storage = undefined; } // Keep the ledger usable if the document folder is unavailable.
    }
  };
}

export const appConfig: ApplicationConfig = {
  providers: [
    provideZoneChangeDetection({ eventCoalescing: true }),
    provideRouter(routes, withHashLocation()),
    SqliteDatabaseGateway,
    SqliteAccountingRepository,
    { provide: ACCOUNTING_REPOSITORY, useExisting: SqliteAccountingRepository },
    { provide: APP_INITIALIZER, useFactory: initializeAccountingRepository, deps: [SqliteAccountingRepository], multi: true },
    { provide: ATTACHMENT_STORAGE, useFactory: () => storage },
    ImportPipelineService,
    BackupBundleService,
    { provide: ACCOUNTING_APPLICATION, useClass: DefaultAccountingApplication },
  ]
};
