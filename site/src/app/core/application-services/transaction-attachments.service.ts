import type { AttachmentCommands, AttachmentChange, AttachmentContext } from '../application-interface/attachments';
import type { AccountingRepository } from '../repository-gateways/accounting.repository';
import type { AttachmentStorage, DocumentTools, PreparedAttachment } from '../../../shared/attachments';

// Construct once per open book. Only this service writes links and audit events.
export class TransactionAttachments implements AttachmentCommands {
  constructor(private readonly repo: AccountingRepository, private readonly storage: AttachmentStorage) {}

  context(): AttachmentContext {
    return { bookSession: this.storage.session, expectedRevision: this.repo.getDatabaseRevision() };
  }

  private tools() { return this.storage as DocumentTools; }
  pickImportPath(folder: boolean) { return this.tools().pickImportPath(folder); }
  release(tokens: string[]) { return this.tools().release(tokens); }
  chooseFiles() { return this.tools().chooseFiles(); }
  web(url: string) { return this.tools().web(url); }
  copy(id: string) { return this.tools().copy(id); }
  thumbnail(id: string) { return this.tools().thumbnail(id); }
  view(id: string, action: 'preview' | 'open' | 'reveal') { return this.tools().view(id, action); }

  counts() {
    const counts = new Map<string, number>();
    for (const link of this.repo.attachments.links) counts.set(link.transactionId, (counts.get(link.transactionId) ?? 0) + 1);
    return counts;
  }

  async list(transactionIds: readonly string[]) {
    const wanted = new Set(transactionIds);
    const graph = this.repo.attachments;
    const sizes = new Map(graph.contents.map(c => [c.id, c.byteCount]));
    const docs = new Map(graph.documents.map(doc => [doc.id, doc]));
    return structuredClone(graph.links.filter(link => wanted.has(link.transactionId))
      .sort((a, b) => a.transactionId.localeCompare(b.transactionId) || a.displayOrder - b.displayOrder)
      .map(link => {
        const document = docs.get(link.documentId)!;
        return { link, document, size: document.provider === 'managed' ? sizes.get(document.contentId) : document.byteCount };
      }));
  }

  async verify(documentId: string) {
    if (!this.repo.attachments.links.some(link => link.documentId === documentId)) throw new Error('Document is no longer attached.');
    return this.storage.verify(this.storage.session, documentId);
  }

  async change(input: AttachmentContext, request: AttachmentChange) {
    const context = structuredClone(input);
    const change = structuredClone(request);
    const { transactionId } = change;
    if (!transactionId || !['attach','detach','replace','relink'].includes(change.action)) {
      throw new Error('Choose one transaction.');
    }
    const check = () => {
      if (context.bookSession !== this.storage.session || context.expectedRevision !== this.repo.getDatabaseRevision()) {
        throw new Error('The book changed. Refresh the transaction and try again.');
      }
      if (!this.repo.transactions.has(transactionId)) throw new Error('Transaction no longer exists.');
    };
    check();
    const graph = this.repo.attachments;
    const previous = change.action === 'attach' ? undefined : graph.documents.find(doc => doc.id === change.documentId);
    const selected = graph.links.find(link => transactionId === link.transactionId && link.documentId === previous?.id);
    if (change.action !== 'attach' && (!previous || !selected)) throw new Error('Refresh the document list.');
    if (change.action === 'relink' && previous?.provider === 'managed') throw new Error('Use Replace for a managed document.');
    const mode = change.action === 'relink' ? 'linked' : change.action === 'replace'
      ? change.mode ?? (previous?.provider === 'managed' ? 'managed' : 'linked')
      : change.action === 'attach' ? change.mode : undefined;
    let prepared: PreparedAttachment | undefined;
    try {
      if (change.action !== 'detach') {
        prepared = await this.storage.prepare(context.bookSession, change.selectionToken, mode!);
        check();
        if ((mode === 'managed') !== (prepared.document.provider === 'managed')) throw new Error('Unexpected storage mode.');
      }
      const next = prepared?.document;
      const correlationId = crypto.randomUUID();
      const timestampUtc = new Date().toISOString();
      this.repo.transaction(() => {
        const current = this.repo.attachments;
        const content = prepared?.content;
        if (previous) {
          current.documents = current.documents.filter(doc => doc.id !== previous.id);
          if (previous.provider === 'managed') current.contents = current.contents.filter(item => item.id !== previous.contentId);
        }
        if (content) current.contents.push(content);
        if (next) current.documents.push(next);
        if (change.action === 'detach') {
          current.links = current.links.filter(link => link.documentId !== change.documentId);
        } else if (change.action === 'attach') {
          const displayOrder = current.links.reduce((order, link) =>
            link.transactionId === transactionId ? Math.max(order, link.displayOrder + 1) : order, 0);
          current.links.push({ transactionId, documentId: next!.id, displayOrder });
        } else {
          current.links.find(link => link.documentId === change.documentId)!.documentId = next!.id;
        }
        this.repo.audit.push({
          id: crypto.randomUUID(), entityType: 'Transaction', entityId: transactionId, timestampUtc, correlationId,
          operation: 'ATTACHMENT_' + change.action.toUpperCase(),
          before: previous && { documentId: previous.id }, after: next && { documentId: next.id },
        });
      });
      return this.repo.getDatabaseRevision();
    } finally {
      // A committed write must never be reported as failed because cleanup was interrupted.
      if (prepared) await this.storage.finish(context.bookSession, prepared.operationId).catch(() => {
        // The durable journal is replayed on the next open.
      });
    }
  }
}
