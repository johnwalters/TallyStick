import { TestBed } from '@angular/core/testing';
import * as XLSX from 'xlsx';
import { TaxForms } from './tax-forms';
import { Account, Source, empty, worksheet, titles, Layout } from './worksheet';

function source(): Source {
  const rows: [string, Account['type'], number][] = [
    ['Sales', 'INCOME', 100000],
    ['Amazon Income:Amazon Refunds', 'INCOME', -1000],
    ['Cost of goods sold', 'COGS', -30500],
    ['Cost of goods sold:Shipping', 'COGS', -5000],
    ['Storage', 'COGS', -2000],
    ['Agent fees', 'COGS', -90],
    ['Product labels', 'COGS', -10],
    ['Unsold COG Adjustment', 'COGS', 1500],
    ['Operating expenses', 'EXPENSE', -500],
    ['Unknown', 'EXPENSE', -100],
    ['Advertising', 'EXPENSE', -1000],
  ];
  return {
    key: 'spec' + crypto.randomUUID(),
    book: 'A & B',
    from: '2026-01-01',
    through: '2026-12-31',
    basis: 'Unadjusted',
    exceptions: 0,
    net: 61300n,
    accounts: rows.map(([name, type], i) => ({ id: String(i), name, type })),
    detail: rows.map(([name, type, value], i) => ({
      transactionId: name,
      postingDate: '2026-01-02',
      accountId: 'bank',
      chartAccountId: String(i),
      amountMinor: BigInt(type === 'INCOME' ? value : -value),
      reportContributionMinor: BigInt(value),
    })),
  };
}
describe('Tax worksheets', () => {
  it('reconciles the five layouts including refunds, unmapped expenses and inventory', () => {
    const src = source();
    for (const f of Object.keys(titles) as Layout[]) {
      const m = worksheet(src, f, empty());
      expect(m.difference).withContext(f).toBe(0n);
      if (f === 'P' || f === 'C') expect(m.result.value).toBe(61400n);
      if (f === 'G') expect(m.result.value).toBe(36100n);
    }
    const lines = worksheet(src, 'C', empty()).sections.flatMap((x) => x.rows);
    expect(lines.find((x) => x.code === '39')?.value).toBe(7100n);
    expect(lines.find((x) => x.code === '42')?.value).toBe(36100n);
    expect(lines.find((x) => x.code === '48')?.value).toBe(500n);
    expect(lines.find((x) => x.code === '2')?.value).toBe(1000n);
  });
  it('replaces the posted adjustment once and includes direct entries from each assigned category', () => {
    const src = source();
    const pref = { opening: '100.00', closing: '125.00', map: { '9': '27b' } };
    const m = worksheet(src, 'C', pref);
    expect(m.result.value).toBe(62300n);
    expect(m.difference).toBe(0n);
    expect(m.sections.flatMap((s) => s.rows).find((x) => x.code === '27b')?.ids).toEqual(['8', '9']);
    expect(worksheet(src, 'G', { ...pref, closing: '' }).result.value).toBe(36100n);
  });
  it('supports personal and rental mappings and leaves total DMV payments for review', () => {
    const src = source();
    src.accounts[0].name = 'Rental Income';
    src.accounts[8].name = 'Property Taxes';
    src.accounts[9].name = 'Vehicle Registration';
    expect(worksheet(src, 'E', empty()).sections[0].rows[0].value).toBe(100000n);
    const m = worksheet(src, 'A', empty());
    expect(m.entries[9].code).toBe('');
    expect(m.result.value).toBe(500n);
  });
  it('renders, drills down, persists per form, exports and previews without changing the source', async () => {
    const src = source(),
      fixture = TestBed.createComponent(TaxForms),
      ui = fixture.componentInstance;
    fixture.componentRef.setInput('src', src);
    fixture.detectChanges();
    const drill = spyOn(ui.detail, 'emit');
    fixture.nativeElement.querySelector('.cols button:enabled').click();
    expect(drill).toHaveBeenCalledWith(jasmine.objectContaining({ categoryIds: ['10'] }));
    ui.update('9', '27b');
    ui.choose('P');
    expect(ui.model.entries[9].code).toBe('');
    ui.choose('C');
    expect(ui.model.result.value).toBe(src.net);
    fixture.detectChanges();
    const files = spyOn(ui.file, 'emit');
    ui.export('csv');
    ui.export('xlsx');
    expect(files.calls.first().args[0]!.data).toContain('613.00');
    const book = XLSX.read(files.calls.mostRecent().args[0]!.data, { type: 'array' });
    expect(book.SheetNames).toEqual(['Schedule C', 'Account mapping']);
    expect(XLSX.utils.sheet_to_csv(book.Sheets['Schedule C'])).toContain('613.00');
    const win = globalThis as any,
      old = win.localAccounting,
      open = jasmine.createSpy().and.resolveTo('preview');
    try {
      win.localAccounting = { reportPreview: { open } };
      await ui.print();
      expect(open.calls.mostRecent().args[1]).toContain('A &amp; B');
    } finally {
      win.localAccounting = old;
      localStorage.removeItem(ui.key);
      localStorage.removeItem(ui.bookKey);
    }
  });
});
