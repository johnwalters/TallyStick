import { Component, ElementRef, EventEmitter, inject, Output, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { personalTemplate, validateBook } from '../../../shared/personal';
import { ACCOUNTING_APPLICATION } from '../../core/application-interface/accounting.application';

@Component({
  standalone: true,
  selector: 'app-new-book',
  imports: [FormsModule],
  styleUrl: './expenses.scss',
  template: `<dialog #panel aria-label="New database" (cancel)="$event.preventDefault(); cancel()">
    <h2>New database</h2>
    <fieldset [disabled]="busy">
      <label
        >Template<select>
          <option>Personal Expenses</option>
        </select></label
      >
      <p>
        Record payments and refunds across years. The Personal Expenses clearing account tracks recorded activity
        without a bank connection.
      </p>
      <div class="grid">
        <label>Book name<input [(ngModel)]="name" /></label>
        <label>Starting year<input type="number" [(ngModel)]="year" /></label>
      </div>
      <h3>Starter categories</h3>
      <p>Edit these now or later in Chart of Accounts.</p>
      @for (group of groups; track group.name) {
        <h3>{{ group.name }}</h3>
        <div class="grid">
          @for (item of group.categories; track $index) {
            <div class="line">
              <input
                style="flex:1"
                [attr.aria-label]="group.name + ' category ' + ($index + 1)"
                [(ngModel)]="group.categories[$index]"
              />
              <button [attr.aria-label]="'Remove ' + item" (click)="group.categories.splice($index, 1)">×</button>
            </div>
          }
        </div>
      }
      <button (click)="groups[groups.length - 1].categories.push('')">Add category</button>
      <footer>
        @if (error) {
          <p role="alert">{{ error }}</p>
        }
        <button (click)="cancel()">Cancel</button> <button class="primary" (click)="create()">Choose location…</button>
      </footer>
    </fieldset>
  </dialog>`,
})
export class NewBook {
  @ViewChild('panel') panel!: ElementRef<HTMLDialogElement>;
  @Output() closed = new EventEmitter<void>();
  private app = inject(ACCOUNTING_APPLICATION);
  name = personalTemplate.source;
  year = new Date().getFullYear();
  groups = structuredClone(personalTemplate.groups);
  busy = false;
  error = '';
  ngAfterViewInit() {
    this.panel.nativeElement.showModal();
  }
  cancel() {
    if (!this.busy) this.closed.emit();
  }
  async create() {
    if (this.busy) return;
    this.busy = true;
    this.error = '';
    try {
      const input = { name: this.name.trim(), year: this.year, categories: this.groups.flatMap((g) => g.categories) };
      validateBook(input);
      if (await this.app.createPersonal(input)) return;
    } catch (e) {
      this.error = (e as Error).message;
    }
    this.busy = false;
  }
}
