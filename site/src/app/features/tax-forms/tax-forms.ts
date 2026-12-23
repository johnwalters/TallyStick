import { Component, Input, Output, EventEmitter, OnChanges, ElementRef, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import * as XLSX from 'xlsx';
import { empty, Layout, Source, titles, worksheet, Item, cents } from './worksheet';

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const sheetStyle = ` .paper{background:white;color:#162e29;font:13px Arial,sans-serif;border:1px solid #cbd6ce;padding:24px}
.mast{border-block:2px solid #17332f;display:flex;align-items:center;justify-content:space-between;gap:14px;padding:12px 0}
.mast strong{font:700 25px Georgia,serif}.mast b{font-size:19px}.mast span{text-align:right}
.paper h3{background:#17332f;color:white;margin:16px 0 0;padding:7px 10px;font-size:13px;break-after:avoid}
.paper .cols{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
.paper .line{display:grid;grid-template-columns:34px minmax(0,1fr) minmax(99px,auto);border-bottom:1px solid #d8e0db;align-items:center;break-inside:avoid}
.line span,.line b,.line button{padding:6px;overflow-wrap:anywhere}.line button{color:#14645b;background:none;border:0;border-left:1px solid #ddd;font:600 13px monospace;text-align:right;cursor:pointer}.line button:disabled{color:#41534c;cursor:default;opacity:1}.line button:enabled:hover{text-decoration:underline;background:#e0ede5}.line.total{background:#edf4ef;font-weight:bold}
.warn{background:#fff3db;color:#754711;padding:8px;margin:6px 0}.paper p{line-height:1.45}.paper small{display:block;margin-top:8px}
@media print{body{margin:0}.toolbar{display:none}.paper{border:none;padding:0;font-size:10pt}.paper h3{background:white;color:black;border-block:1px solid black;margin-top:8px}.line span,.line b,.line button{font-size:9pt;padding:3px}.line button{color:black}.paper .cols{gap:9px}.paper .line{grid-template-columns:26px minmax(0,1fr) minmax(79px,auto)}.paper .cols{break-inside:avoid} @page{size:letter;margin:12mm}}`;
@Component({
  standalone: true,
  selector: 'app-tax-forms',
  imports: [FormsModule],
  templateUrl: './tax-forms.html',
  styles: [
    sheetStyle,
    `
      :host {
        display: block;
        margin-top: 16px;
      }
      .toolbar,
      .inventory,
      .maprow,
      .search {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        margin: 10px 0;
      }
      .toolbar button,
      select,
      input,
      .maprow button {
        border: 1px solid #b8cec2;
        border-radius: 6px;
        padding: 8px;
        background: white;
        color: #234b42;
        font: inherit;
      }
      button,
      summary,
      select {
        cursor: pointer;
      }
      .toolbar button.on {
        background: #17332f;
        color: white;
      }
      .toolbar {
        font-size: 12px;
        font-weight: bold;
      }
      .spacer {
        flex: auto;
      }
      details {
        padding: 12px 16px;
        background: #edf4ef;
        border-radius: 8px;
        margin-bottom: 12px;
        font-size: 13px;
      }
      summary {
        font-weight: bold;
      }
      .maprow {
        display: grid;
        grid-template-columns: minmax(160px, 1fr) 112px minmax(210px, 1fr) 66px;
        padding: 5px 0;
        border-bottom: 1px solid #cfdbd0;
        margin: 0;
      }
      .maprow span {
        overflow-wrap: anywhere;
      }
      .maprow select {
        min-width: 0;
        width: 100%;
      }
      .maprow b {
        text-align: right;
      }
      .mapping {
        max-height: 360px;
        overflow: auto;
      }
      .inventory {
        font-size: 13px;
      }
      .inventory input {
        width: 125px;
      }
      .inventory label {
        display: flex;
        align-items: center;
        gap: 7px;
      }
      .hint {
        font-size: 12px;
        color: #4b655d;
      }
      @media (max-width: 850px) {
        .paper .cols {
          grid-template-columns: 1fr;
        }
        .maprow {
          display: flex;
        }
        .mast {
          flex-wrap: wrap;
        }
      }
    `,
  ],
})
export class TaxForms implements OnChanges {
  @Input({ required: true }) src!: Source;
  @Output() detail = new EventEmitter<{ label: string; categoryIds: string[] }>();
  @Output() file = new EventEmitter<{ data: string | ArrayBuffer; name: string; mime: string }>();
  @ViewChild('paper') paper!: ElementRef<HTMLElement>;
  titles = titles;
  layouts = Object.keys(titles) as Layout[];
  names = {
    C: 'Profit or loss from business',
    P: 'Partnership income and deductions',
    G: 'Cost of goods sold',
    E: 'Rental income and expenses',
    A: 'Itemized deduction inputs',
  };
  form: Layout = 'C';
  pref = empty();
  model!: ReturnType<typeof worksheet>;
  search = '';
  filter = 'active';
  error = '';
  private scope = '';
  get bookKey() {
    return 'ts.forms.v1.' + this.src.key;
  }
  get key() {
    return this.bookKey + '.' + this.form;
  }
  get inventoryKey() {
    return this.bookKey + '.inventory.' + this.src.from + '.' + this.src.through;
  }
  ngOnChanges() {
    if (this.scope !== this.inventoryKey) {
      this.scope = this.inventoryKey;
      let f = null;
      try {
        f = localStorage.getItem(this.bookKey);
      } catch {}
      this.choose(this.layouts.find((k) => k === f) ?? 'C');
    } else this.compute();
  }
  choose(f: Layout) {
    this.form = f;
    this.pref = empty();
    this.search = '';
    this.filter = 'active';
    this.error = '';
    try {
      const map = JSON.parse(localStorage.getItem(this.key) ?? '{}');
      const inv = JSON.parse(localStorage.getItem(this.inventoryKey) ?? '{}');
      if (map && typeof map === 'object') this.pref.map = map;
      if (typeof inv?.opening === 'string' && typeof inv?.closing === 'string') {
        this.pref.opening = inv.opening;
        this.pref.closing = inv.closing;
      }
      localStorage.setItem(this.bookKey, f);
    } catch {
      this.error = 'Settings unavailable. Changes may only last for this session.';
    }
    this.compute();
  }
  compute() {
    this.model = worksheet(this.src, this.form, this.pref);
  }
  update(id?: string, code?: string) {
    if (id) {
      if (code === undefined) delete this.pref.map[id];
      else this.pref.map[id] = code;
    }
    this.compute();
    try {
      if (id) localStorage.setItem(this.key, JSON.stringify(this.pref.map));
      else if (this.valid)
        localStorage.setItem(
          this.inventoryKey,
          JSON.stringify({ opening: this.pref.opening, closing: this.pref.closing }),
        );
    } catch {
      this.error = 'Could not save settings on this device.';
    }
  }
  get valid() {
    return [this.pref.opening, this.pref.closing].every((x) => !x || cents(x) !== undefined);
  }
  get visible() {
    return this.model.entries.filter(
      (a) =>
        (this.filter === 'all' || (a.active && (this.filter !== 'missing' || !a.code))) &&
        a.name.toLowerCase().includes(this.search.trim().toLowerCase()),
    );
  }
  money(n: bigint) {
    return usd.format(Number(n) / 100);
  }
  drill(row: Item) {
    if (row.ids.length)
      this.detail.emit({ label: titles[this.form] + ' · ' + row.label, categoryIds: [...new Set(row.ids)] });
  }
  get caption() {
    return [this.src.book, this.src.from + ' – ' + this.src.through, this.src.basis].join(' · ');
  }
  get note() {
    return '2026 draft layout · Planning only. Review suggested lines, personal use and tax limits.' + (this.model.business ? ' Inventory balances have no transaction detail.' : '');
  }
  get filename() {
    return titles[this.form].replaceAll(' ', '-') + '-' + this.src.from + '-' + this.src.through;
  }
  export(kind: 'csv' | 'xlsx') {
    const data: (string | number)[][] = [
      ['Section', 'Line', 'Description', 'Amount USD'],
      ['Worksheet', '', titles[this.form] + ' · ' + this.names[this.form]],
      ['Book', '', this.caption],
      ['Notes', '', this.note],
      ...this.model.warnings.map((w) => ['Review', '', w]),
    ];
    for (const section of this.model.sections)
      for (const row of section.rows) data.push([section.title, row.code, row.label, Number(row.value) / 100]);
    const mappings: (string | number)[][] = [
      ['Account', 'Line', 'Assignment', 'P/L impact USD'],
      ...this.model.entries
        .filter((a) => a.active)
        .map((a) => [
          a.name,
          a.code,
          this.model.options.find((o) => o.code === a.code)?.label ?? 'Unmapped',
          Number(a.value) / 100,
        ]),
    ];
    if (kind === 'csv') {
      const csv = data
        .concat(mappings)
        .map((row) =>
          row
            .map((x) =>
              typeof x === 'number'
                ? x.toFixed(2)
                : '"' + (/^\s*[=+\-@]/.test(x) ? "'" : '') + x.replaceAll('"', '""') + '"',
            )
            .join(','),
        )
        .join('\r\n');
      this.file.emit({ name: this.filename + '.csv', data: csv, mime: 'text/csv;charset=utf-8' });
      return;
    }
    const book = XLSX.utils.book_new();
    for (const [name, rows] of [
      [titles[this.form], data],
      ['Account mapping', mappings],
    ] as const) {
      const sheet = XLSX.utils.aoa_to_sheet(rows);
      sheet['!cols'] = [{ wch: 48 }, { wch: 14 }, { wch: 85 }, { wch: 21 }];
      rows.forEach((r, i) => {
        if (typeof r[3] === 'number') sheet['D' + (i + 1)].z = '"$"#,##0.00;[Red]("$"#,##0.00)';
      });
      XLSX.utils.book_append_sheet(book, sheet, name);
    }
    this.file.emit({
      name: this.filename + '.xlsx',
      data: XLSX.write(book, { bookType: 'xlsx', type: 'array' }),
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
  }
  async print() {
    const bridge = (
      globalThis as {
        localAccounting?: { reportPreview?: { open(title: string, html: string): Promise<string> } };
      }
    ).localAccounting?.reportPreview;
    const title = titles[this.form] + ' worksheet';
    const doc =
      '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' +
      title +
      '</title><style>' +
      sheetStyle +
      '</style></head><body><div class="toolbar"><button id="print-document" onclick="window.print()">Print / Save as PDF</button></div>' +
      this.paper.nativeElement.outerHTML +
      '</body></html>';
    if (bridge) {
      try {
        await bridge.open(title, doc);
        return;
      } catch {
        this.error = 'Preview unavailable. Open the downloaded HTML to print.';
      }
    }
    const popup = window.open('', '_blank');
    if (popup) {
      popup.document.write(doc);
      popup.document.close();
    } else this.file.emit({ name: this.filename + '.html', data: doc, mime: 'text/html;charset=utf-8' });
  }
}
