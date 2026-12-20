import type { ArchiveManifest } from '../../shared/attachments';

// Session-bound capabilities only. No arbitrary path read or URL fetch operation.
export interface AttachmentBridge {
  chooseFiles(session: string): Promise<readonly { selectionToken: string; name: string }[]>;
  approveReferences(session: string, locations: readonly string[], statementToken?: string): Promise<readonly string[]>;
  stage(session: string, selectionToken: string, operationId: string): Promise<string>;
  preview(session: string, documentId: string): Promise<{ token: string; mediaType: string }>;
  releasePreview(session: string, token: string): Promise<void>;
  open(session: string, documentId: string, action: 'open' | 'reveal'): Promise<void>;
  verify(session: string, documentId: string): Promise<'verified' | 'changed' | 'missing' | 'unavailable'>;
  createArchive(session: string, operationId: string, collectExternal: boolean): Promise<ArchiveManifest>;
  inspectArchive(session: string): Promise<{ archiveToken: string; manifest: ArchiveManifest } | undefined>;
  restoreArchive(session: string, archiveToken: string, mode: 'new' | 'replace'): Promise<void>;
  cancel(session: string, operationId: string): Promise<void>;
}
