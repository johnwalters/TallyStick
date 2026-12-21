import { Component, ElementRef, EventEmitter, inject, Output, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  sourceTypes,
  starterBook,
  templates,
  validateBook,
  type Template,
  type NewBookInput,
  type StarterCategory,
} from '../../../shared/book-templates';
import { ACCOUNTING_APPLICATION } from '../../core/application-interface/accounting.application';
import { CHART_ACCOUNT_TYPES, type ChartAccountKind } from '../../core/domain-model/accounting.types';

@Component({
  standalone: true,
  selector: 'app-new-book',
  imports: [FormsModule],
  styleUrls: ['./expenses.scss', './new-book.scss'],
  template: `<dialog #panel aria-label="New database" (cancel)="$event.preventDefault(); cancel()">
    <h2>New database</h2>
    <fieldset [disabled]="busy">
      <label
        >Template<select [ngModel]="book.template" (ngModelChange)="switchTemplate($event)">
          @for (key of keys; track key) {
            <option [value]="key">{{ templates[key].label }}</option>
          }
        </select></label
      >
      <p>{{ templates[book.template].description }}</p>
      <div class="grid">
        <label>Book name<input [(ngModel)]="book.name" maxlength="120" /></label>
        <label>Starting year<input type="number" [(ngModel)]="book.year" /></label>
      </div>
      <h3>Source accounts</h3>
      <p>Record or import transactions here. Each account starts at zero.</p>
      @for (item of book.sources; track item) {
        <div class="source-row">
          <input aria-label="Source name" [(ngModel)]="item.name" placeholder="Account name" maxlength="120" />
          <select aria-label="Source type" [(ngModel)]="item.kind">
            @for (kind of sourceTypes; track kind) {
              <option>{{ kind }}</option>
            }
          </select>
          <button [attr.aria-label]="'Remove ' + item.name" (click)="book.sources.splice($index, 1)">×</button>
        </div>
      }
      <button (click)="book.sources.push({ name: '', kind: 'Checking' })">Add source account</button>
      <h3>Chart of Accounts</h3>
      <p>Customize these categories now or later. Changing a name keeps its account type.</p>
      @if (book.categories.length) {
        <div class="category-row headings">
          <span>Category name</span><span>Account type</span><span>Detail type</span>
        </div>
      }
      @for (item of book.categories; track item) {
        <div class="category-row">
          <input aria-label="Category name" [(ngModel)]="item.name" placeholder="Category name" maxlength="120" />
          <select
            [attr.aria-label]="'Account type for ' + item.name"
            [ngModel]="item.accountType"
            (ngModelChange)="setType(item, $event)"
          >
            @for (type of types; track type.value) {
              <option [value]="type.value">{{ type.label }}</option>
            }
          </select>
          <select [attr.aria-label]="'Detail type for ' + item.name" [(ngModel)]="item.detailType">
            @for (detail of details(item.accountType); track detail) {
              <option>{{ detail }}</option>
            }
          </select>
          <button [attr.aria-label]="'Remove ' + item.name" (click)="book.categories.splice($index, 1)">×</button>
        </div>
      }
      <button
        (click)="book.categories.push({ name: '', accountType: 'EXPENSE', detailType: 'Other business expenses' })"
      >
        Add category
      </button>
      <footer>
        @if (error) {
          <p role="alert">{{ error }}</p>
        }
        <span
          >{{ book.sources.length }} source {{ book.sources.length === 1 ? 'account' : 'accounts' }} ·
          {{ book.categories.length }} {{ book.categories.length === 1 ? 'category' : 'categories' }}</span
        >
        <button (click)="cancel()">Cancel</button><button class="primary" (click)="create()">Choose location…</button>
      </footer>
    </fieldset>
  </dialog>`,
})
export class NewBook {
  @ViewChild('panel') panel!: ElementRef<HTMLDialogElement>;
  @Output() closed = new EventEmitter<void>();
  private app = inject(ACCOUNTING_APPLICATION);
  readonly templates = templates;
  readonly keys = Object.keys(templates) as Template[];
  readonly sourceTypes = sourceTypes;
  readonly types = CHART_ACCOUNT_TYPES;
  book = starterBook('personal', new Date().getFullYear());
  private drafts = new Map<Template, NewBookInput>();
  busy = false;
  error = '';
  ngAfterViewInit() {
    this.panel.nativeElement.showModal();
  }
  switchTemplate(key: Template) {
    this.drafts.set(this.book.template, this.book);
    const next = this.drafts.get(key) ?? starterBook(key, this.book.year);
    if (!this.drafts.has(key) && this.book.name !== templates[this.book.template].label && this.book.name.trim())
      next.name = this.book.name;
    this.book = next;
    this.error = '';
  }
  details(type: ChartAccountKind) {
    return this.types.find((t) => t.value === type)!.detailTypes;
  }
  setType(item: StarterCategory, type: ChartAccountKind) {
    item.accountType = type;
    item.detailType = this.details(type)[0];
  }
  cancel() {
    if (!this.busy) this.closed.emit();
  }
  async create() {
    if (this.busy) return;
    this.busy = true;
    this.error = '';
    try {
      validateBook(this.book);
      await this.app.createBook({ ...this.book, name: this.book.name.trim() });
    } catch (e) {
      this.error = (e as Error).message;
    } finally {
      this.busy = false;
    }
  }
}
