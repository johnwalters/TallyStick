import type { AttachmentDocument, AttachmentLink, AttachmentLocator, ArchiveManifest } from '../../../shared/attachments';
import type { DatabaseRevision } from '../domain-model/balance-sheet.types';

export interface PreviewHandle {
  token: string;
  mediaType: string;
}

export interface AttachmentProvider {
  readonly kind: AttachmentLocator['provider'];
  resolve(reference: AttachmentLocator, intent: 'preview' | 'open' | 'verify' | 'collect'): Promise<AttachmentDocument>;
  preview(reference: AttachmentLocator, signal: AbortSignal): Promise<PreviewHandle>;
  collect(reference: AttachmentLocator, signal: AbortSignal): Promise<{ stagedToken: string }>;
}

export interface AttachmentContext {
  bookSession: string;
  expectedRevision: DatabaseRevision;
}

export type AttachmentChange =
  | { action: 'attach'; transactionIds: readonly string[]; selectionToken: string; mode: 'managed' | 'linked' }
  | { action: 'replace' | 'relink'; transactionIds: readonly string[]; documentId: string; selectionToken: string }
  | { action: 'detach'; transactionIds: readonly string[]; documentId: string };

// Optional capability until storage, recovery and host authorization ship.
export interface AttachmentApplication {
  list(transactionIds: readonly string[]): Promise<readonly { link: AttachmentLink; document: AttachmentDocument }[]>;
  change(context: AttachmentContext, change: AttachmentChange): Promise<DatabaseRevision>;
  preview(documentId: string, signal: AbortSignal): Promise<PreviewHandle>;
  releasePreview(token: string): void;
  open(documentId: string, action: 'open' | 'reveal'): Promise<void>;
  verify(documentId: string): Promise<'verified' | 'changed' | 'missing' | 'unavailable'>;
  createArchive(context: AttachmentContext, collectExternal: boolean, signal: AbortSignal): Promise<ArchiveManifest>;
  restoreArchive(context: AttachmentContext, archiveToken: string, mode: 'new' | 'replace'): Promise<void>;
}
