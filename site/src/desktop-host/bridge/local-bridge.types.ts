import type { ExpenseExport, ExpenseResult } from '../../app/core/application-interface/expenses';
export interface LocalAccountingBridge {
  readonly attachments?: import('./attachment-bridge.types').AttachmentBridge;
  chooseAndReadFile(): Promise<{ fileName: string; content: Uint8Array } | undefined>;
  sqlite: {
    open(databasePath?: string): Promise<void>;
    execute(sql: string, params?: Array<string | number | null>): Promise<Array<Record<string, unknown>>>;
    export(databasePath: string): Promise<void>;
    readSync(): Uint8Array | undefined;
    writeSync(bytes: Uint8Array): void;
    close(): Promise<void>;
  };
  databaseLifecycle: {
    exportExpenses(input: ExpenseExport): Promise<ExpenseResult>;
    createBook(input: import('../../shared/book-templates').NewBookInput): Promise<boolean>;
    getLocations(): Promise<{
      currentDatabasePath: string;
      recentDatabases?: { path: string; name: string }[];
      backupDirectory?: string;
      latestVerifiedBackupPath?: string;
      latestVerifiedBackupAtUtc?: string;
      backupTimeZone?: string;
    }>;
    chooseBackupDirectory(): Promise<{ currentDatabasePath: string; backupDirectory?: string; latestVerifiedBackupPath?: string; latestVerifiedBackupAtUtc?: string; backupTimeZone?: string } | undefined>;
    cancelArchive(): void;
    onArchiveProgress(handler: (text: string) => void): () => void;
    backupNow(): Promise<{ operation: 'BACKUP'; path: string; completedAtUtc: string; restartRequired: boolean }>;
    selectDatabase(recent?: string): Promise<{ operation: 'SELECT'; path: string; completedAtUtc: string; safetyBackupPath?: string; restartRequired: boolean } | undefined>;
    relocateCurrentDatabase(): Promise<{ operation: 'RELOCATE'; path: string; completedAtUtc: string; safetyBackupPath?: string; restartRequired: boolean } | undefined>;
    restoreDatabaseBackup(): Promise<{ operation: 'RESTORE'; path: string; completedAtUtc: string; safetyBackupPath?: string; restartRequired: boolean } | undefined>;
  };
  reportFiles: {
    save(suggestedFileName: string, bytes: Uint8Array, fileType: 'CSV' | 'XLSX' | 'HTML', reportTitle?: 'Balance Sheet' | 'Statement of Cash Flows'): Promise<'SAVED' | 'CANCELLED'>;
  };
  reportPreview: {
    detail(report: import('../../shared/detail-print').DetailPrint): Promise<void>;
    open(title: string, html: string): Promise<string>;
    /** Requests a preview from the native File > Print / Command-P command. */
    onPrintRequested(listener: () => void): () => void;
  };
}

declare global {
  interface Window {
    localAccounting?: LocalAccountingBridge;
  }
}
