import { Component, ElementRef, EventEmitter, inject, Input, Output, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ACCOUNTING_APPLICATION } from '../../core/application-interface/accounting.application';
import { categoryPath, ManualEntry } from '../../core/application-interface/manual';
import { formatMoney, Transaction } from '../../core/domain-model/accounting.types';

@Component({
  standalone: true,
  selector: 'app-manual-entry',
  imports: [FormsModule],
  styleUrl: './expenses.scss',
  template: `<dialog #panel aria-label="Add transaction" (cancel)="$event.preventDefault(); cancel()">
    <h2>Add transaction</h2>
    <p>{{ company.name }} · {{ company.currency }}</p>
    <fieldset [disabled]="busy">
      <div class="grid">
        <label
          >Source account<select [(ngModel)]="entry.accountId">
            <option value="">Choose account</option>
            @for (account of accounts; track account.id) {
              <option [value]="account.id">{{ account.name }}</option>
            }
          </select></label
        >
        <label>Date<input type="date" [(ngModel)]="entry.date" /></label>
        <label
          >Type<select [(ngModel)]="entry.kind">
            <option>Payment</option>
            <option>Refund</option>
          </select></label
        >
        <label>Amount<input inputmode="decimal" placeholder="485.00" [(ngModel)]="entry.amount" /></label>
        <label>Description<input [(ngModel)]="entry.description" /></label>
        <label>Payee (optional)<input [(ngModel)]="entry.payee" /></label>
        <label
          >Category<select [(ngModel)]="entry.category">
            <option value="">Choose later in Pending</option>
            @for (item of categories; track item.id) {
              <option [value]="item.id">{{ item.path }}</option>
            }
          </select></label
        >
        <label>Reference (optional)<input [(ngModel)]="entry.reference" /></label>
      </div>
      <label>Memo (optional)<textarea rows="2" [(ngModel)]="entry.memo"></textarea></label>
      @if (docs) {
        <h3>Receipts (optional)</h3>
        <p>Files are copied into this book. Websites stay linked.</p>
        <div class="line">
          <button (click)="add(false)">Add files</button>
          <input style="flex:1" aria-label="Paste link" placeholder="https://…" [(ngModel)]="url" />
          <button (click)="add(true)" [disabled]="!url.trim()">Add link</button>
        </div>
        @for (file of files; track file.selectionToken) {
          <p style="overflow-wrap:anywhere">
            {{ $index + 1 }} · {{ file.name }} <button (click)="remove($index)">Remove</button>
          </p>
        }
      }
      @if (error) {
        <p role="alert">{{ error }}</p>
      }
      <footer>
        <button (click)="cancel()">Cancel</button><button (click)="save(false)">Save to Pending</button>
        <button class="primary" (click)="save(true)" [disabled]="!entry.category">Save and post</button>
      </footer>
    </fieldset>
  </dialog>`,
})
export class ManualEntryDialog {
  @ViewChild('panel') panel!: ElementRef<HTMLDialogElement>;
  @Input() source = '';
  @Output() closed = new EventEmitter<Transaction | undefined>();
  private app = inject(ACCOUNTING_APPLICATION);
  docs = this.app.attachments;
  company = this.app.getCompany();
  accounts = this.app.listAccounts().filter((a) => !a.archived);
  private chart = this.app.listChartAccounts();
  categories = this.chart
    .filter((a) => !a.archived)
    .map((a) => ({ id: a.id, path: categoryPath(this.chart, a.id) }))
    .sort((a, b) => a.path.localeCompare(b.path));
  files: { name: string; selectionToken: string }[] = [];
  busy = false;
  error = '';
  url = '';
  entry: ManualEntry = {
    companyId: this.company.id,
    accountId: '',
    date: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10),
    kind: 'Payment',
    amount: '',
    description: '',
    category: '',
    receipts: [],
  };
  private initial = '';
  ngOnInit() {
    this.entry.accountId = this.accounts.find((a) => a.id === this.source)?.id ?? '';
    this.initial = JSON.stringify(this.entry);
  }
  ngAfterViewInit() {
    this.panel.nativeElement.showModal();
  }
  cancel() {
    if (
      this.busy ||
      ((this.url || this.files.length || this.initial !== JSON.stringify(this.entry)) &&
        !confirm('Discard this transaction draft?'))
    )
      return;
    this.closed.emit(undefined);
  }
  ngOnDestroy() {
    if (this.files.length)
      void this.docs?.release(this.files.map((file) => file.selectionToken)).catch(() => undefined);
  }
  remove(index: number) {
    const [item] = this.files.splice(index, 1);
    void this.docs?.release([item.selectionToken]).catch(() => undefined);
  }
  async add(web: boolean) {
    if (!this.docs || this.busy) return;
    this.error = '';
    this.busy = true;
    try {
      if (web) {
        this.files.push({ name: this.url, selectionToken: await this.docs.web(this.url.trim()) });
        this.url = '';
      } else this.files.push(...(await this.docs.chooseFiles()));
    } catch (e) {
      this.error = (e as Error).message;
    } finally {
      this.busy = false;
    }
  }
  async save(post: boolean) {
    if (this.busy) return;
    this.busy = true;
    this.error = '';
    try {
      if (this.url.trim()) throw Error('Add the pasted link or clear it before saving.');
      const entry = { ...this.entry, receipts: this.files.map((file) => file.selectionToken) };
      const match = this.app.duplicateManual(entry);
      if (
        match &&
        !confirm(
          'Possible duplicate in this account. ' +
            match.postingDate +
            ' · ' +
            match.description +
            ' · ' +
            formatMoney(match.amount) +
            ' · ' +
            match.state +
            '. Save another transaction?',
        )
      )
        return;
      this.closed.emit(await this.app.saveManual(entry, post, match?.id));
    } catch (e) {
      this.error = (e as Error).message;
    } finally {
      this.busy = false;
    }
  }
}
