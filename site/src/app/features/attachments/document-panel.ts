import { AfterViewInit, Component, ElementRef, EventEmitter, Input, Output, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AttachmentCommands } from '../../core/application-interface/attachments';
import { formatMoney, Transaction } from '../../core/domain-model/accounting.types';
import type { AttachmentDocument } from '../../../shared/attachments';

@Component({
  standalone: true, selector: 'app-document-panel', imports: [FormsModule],
  templateUrl: './document-panel.html', styleUrl: './document-panel.scss',
})
export class DocumentPanel implements AfterViewInit {
  @Input({required:true}) service!: AttachmentCommands;
  @Input({required:true}) row!: Transaction;
  @Input() readOnly = false;
  @Output() closed = new EventEmitter<void>();
  @Output() edit = new EventEmitter<Transaction>();
  @Output() changed = new EventEmitter<void>();
  @ViewChild('dialog') dialog!: ElementRef<HTMLDialogElement>;
  readonly money = formatMoney;
  documents: Awaited<ReturnType<AttachmentCommands['list']>> = [];
  busy = false;
  error = '';
  url = '';
  managed = true;
  webTarget?: AttachmentDocument;

  ngAfterViewInit() {
    this.dialog.nativeElement.showModal();
    void this.load();
  }

  close() {
    if (this.busy || (this.url.trim() && !confirm('Discard this unsaved link?'))) return;
    this.dialog.nativeElement.close();
    this.closed.emit();
  }

  private async load() {
    this.documents = await this.service.list([this.row.id]);
  }

  async run(work: () => Promise<void>) {
    if (this.busy) return;
    this.busy = true;
    this.error = '';
    try { await work(); }
    catch (err) { this.error = (err as Error).message.replace(/^Error invoking remote method .*?: Error: /, ''); }
    finally { await this.load(); this.busy = false; }
  }

  view(doc: AttachmentDocument, action: 'preview' | 'open' | 'reveal') {
    void this.run(() => this.service.view(doc.id, action));
  }

  save(action: 'attach' | 'replace' | 'relink' | 'detach' | 'copy' | 'web', doc?: AttachmentDocument) {
    if (this.readOnly || this.busy) return;
    const transactionId = this.row.id;
    void this.run(async () => {
      let context = this.service.context();
      if (action === 'detach') {
        if (!confirm('Remove this document from this transaction? Any copy stored in this book for this transaction will be deleted. Original files outside TallyStick will be kept.')) return;
        await this.service.change(context, { action, transactionId, documentId: doc!.id });
        this.changed.emit();
        return;
      }
      const tokens = action === 'web' ? [await this.service.web(this.url.trim())] :
        action === 'copy' ? [await this.service.copy(doc!.id)] : (await this.service.chooseFiles()).map(f => f.selectionToken);
      if (doc && tokens.length > 1) throw new Error('Choose just one replacement file.');
      for (const selectionToken of tokens) {
        const mode = action === 'web' || action === 'relink' ? 'linked' : this.managed || action === 'copy' ? 'managed' : 'linked';
        const expectedRevision = await this.service.change(context, doc
          ? { action: action === 'relink' || action === 'web' ? 'relink' : 'replace', transactionId, selectionToken, mode, documentId: doc.id }
          : { action: 'attach', transactionId, selectionToken, mode });
        context = { ...context, expectedRevision };
        if (action === 'web') { this.url = ''; this.webTarget = undefined; }
        this.changed.emit();
      }
    });
  }
}
