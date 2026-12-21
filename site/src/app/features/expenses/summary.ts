import { Component, ElementRef, EventEmitter, inject, Output, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ACCOUNTING_APPLICATION } from '../../core/application-interface/accounting.application';
import { ExpenseReport, ExpenseLine, ExpenseTotal } from '../../core/application-interface/expenses';
import { formatMoney, money, Transaction } from '../../core/domain-model/accounting.types';
import { DocumentPanel } from '../attachments/document-panel';

@Component({
  standalone: true,
  selector: 'app-expenses',
  imports: [FormsModule, DocumentPanel],
  templateUrl: './summary.html',
  styleUrl: './expenses.scss',
})
export class ExpenseSummary {
  @ViewChild('panel') panel!: ElementRef<HTMLDialogElement>;
  @Output() closed = new EventEmitter<void>();
  @Output() review = new EventEmitter<Transaction>();
  app = inject(ACCOUNTING_APPLICATION);
  sources = this.app.listAccounts();
  year: number | null = this.app.getCompany().activeTaxYear;
  scope = { from: this.year + '-01-01', through: this.year + '-12-31', source: '' };
  report?: ExpenseReport;
  totals: ExpenseTotal[] = [];
  detail?: ExpenseLine[];
  title = '';
  exceptions?: Transaction[];
  receipt?: Transaction;
  error = '';
  exporting = false;
  busy = false;
  progress = '';
  completion = '';
  zip = true;
  notes = false;
  selected = new Set<string>();
  get estimate() {
    const docs = this.report!.documents.filter((d) => this.selected.has(d.id));
    const sizes = new Map(docs.map((d) => [d.hash || d.id, d.size ?? 0]));
    const known = Array.from(sizes.values()).reduce((n, size) => n + size, 0);
    return (
      docs.length +
      ' selected · ' +
      (known / 1048576).toFixed(2) +
      ' MiB' +
      (docs.some((d) => !d.size) ? ' plus unknown sizes' : '')
    );
  }
  context = new Map<string, string>();
  copies = new Map<string, number>();
  openExport() {
    this.context = new Map(this.report!.lines.map((l) => [l.transactionId, l.date + ' · ' + l.description]));
    this.copies.clear();
    for (const doc of this.report!.documents) {
      if (doc.hash) this.copies.set(doc.hash, 1 + (this.copies.get(doc.hash) ?? 0));
    }
    this.selected = new Set(this.report!.documents.filter((d) => d.provider === 'managed').map((d) => d.id));
    this.exporting = true;
    this.completion = '';
  }
  async share() {
    if (!this.report || this.busy) return;
    this.busy = true;
    this.error = this.completion = '';
    this.progress = 'Choose a destination…';
    const off = this.app.onArchiveProgress((text) => (this.progress = text));
    try {
      const result = await this.app.exportExpenses(this.report, {
        zip: this.zip,
        notes: this.notes,
        selected: [...this.selected],
      });
      if (result.repair) this.receipt = this.app.getTransaction(result.repair);
      if (result.path) {
        this.exporting = false;
        this.completion = 'Saved ' + result.path + ' · ' + result.omitted + ' attachments omitted.';
      }
    } catch (e) {
      this.error = (e as Error).message;
    } finally {
      off();
      this.busy = false;
      this.progress = '';
    }
  }
  amount = (value: bigint) => formatMoney(money(value));
  ngOnInit() {
    this.refresh();
  }
  ngAfterViewInit() {
    this.panel.nativeElement.showModal();
  }
  calendar() {
    this.scope.from = this.year + '-01-01';
    this.scope.through = this.year + '-12-31';
    this.refresh();
  }
  refresh() {
    this.error = '';
    this.report = undefined;
    this.completion = '';
    this.exporting = false;
    this.detail = this.exceptions = undefined;
    try {
      this.report = this.app.expenseSummary(this.scope);
      this.totals = [...this.report.categories, this.report.totals];
    } catch (e) {
      this.error = (e as Error).message;
    }
  }
  drill(item: ExpenseTotal, kind: 'all' | 'payments' | 'refunds') {
    this.title = item.path + ' · ' + kind;
    this.detail = this.report!.lines.filter(
      (line) =>
        (!item.id || line.ancestors.includes(item.id)) &&
        (kind === 'all' || (kind === 'payments' ? line.amount < 0n : line.amount > 0n)),
    );
  }
}
