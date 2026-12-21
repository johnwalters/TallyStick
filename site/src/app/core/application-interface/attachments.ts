import type { AttachmentDocument, AttachmentLink, AttachmentLocator } from '../../../shared/attachments';
import type { DatabaseRevision } from '../domain-model/balance-sheet.types';

// Native providers resolve one approved source into a local file. Only the
// host has the private staging directory and the managed storage resolver.
export interface AttachmentProvider {
  readonly kind: AttachmentLocator['provider'];
  resolve(stagingDirectory: string, signal?: AbortSignal): Promise<string>;
}

export interface AttachmentContext {
  bookSession: string;
  expectedRevision: DatabaseRevision;
}

export type AttachmentChange =
  | { action: 'attach'; transactionId: string; selectionToken: string; mode: 'managed' | 'linked' }
  | { action: 'replace' | 'relink'; mode?: 'managed' | 'linked'; transactionId: string; documentId: string; selectionToken: string }
  | { action: 'detach'; transactionId: string; documentId: string };

// Optional capability until storage, recovery and host authorization ship.
export interface AttachmentCommands {
  context(): AttachmentContext;
  pickImportPath(folder: boolean): Promise<string | undefined>;
  counts(): Map<string, number>;
  release(tokens: string[]): Promise<void>;
  chooseFiles(): Promise<{ selectionToken: string; name: string }[]>;
  web(url: string): Promise<string>;
  copy(documentId: string): Promise<string>;
  thumbnail(documentId: string): Promise<string>;
  view(documentId: string, action: 'preview' | 'open' | 'reveal'): Promise<void>;
  list(transactionIds: readonly string[]): Promise<readonly { link: AttachmentLink; document: AttachmentDocument; size?: number }[]>;
  change(context: AttachmentContext, change: AttachmentChange): Promise<DatabaseRevision>;
  verify(documentId: string): Promise<'verified' | 'changed' | 'missing' | 'unavailable'>;
}
