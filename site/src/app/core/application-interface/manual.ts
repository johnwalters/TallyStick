import { Transaction } from '../domain-model/accounting.types';

export interface ManualEntry {
  companyId: string;
  accountId: string;
  date: string;
  kind: 'Payment' | 'Refund';
  amount: string;
  description: string;
  category: string;
  payee?: string;
  memo?: string;
  reference?: string;
  receipts: string[];
}
export function validDate(value: string) {
  return (
    /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}
export function manualAmount(entry: ManualEntry) {
  if (!validDate(entry.date)) throw Error('Enter a valid payment date.');
  if (!entry.description.trim()) throw Error('Enter a description.');
  if (!['Payment', 'Refund'].includes(entry.kind) || !/^\d{1,15}(?:\.\d{1,2})?$/.test(entry.amount.trim()))
    throw Error('Enter a positive amount such as 485.00 without a sign or commas.');
  const [whole, fraction = ''] = entry.amount.trim().split('.');
  const cents = BigInt(whole + fraction.padEnd(2, '0'));
  if (!cents) throw Error('Enter an amount greater than zero.');
  return entry.kind === 'Payment' ? -cents : cents;
}
export function possibleDuplicate(rows: Iterable<Transaction>, entry: ManualEntry) {
  const amount = manualAmount(entry);
  const clean = (value?: string) => value?.trim().toLowerCase().replace(/\s+/g, ' ');
  for (const row of rows) {
    if (
      row.accountId === entry.accountId &&
      row.postingDate === entry.date &&
      row.amount.minorUnits === amount &&
      (clean(row.description) === clean(entry.description) ||
        (clean(entry.payee) && clean(row.payee) === clean(entry.payee)))
    )
      return structuredClone(row);
  }
  return undefined;
}

export function categoryPath(chart: { id: string; name: string; parentId?: string }[], id: string) {
  const parts: string[] = [];
  let item = chart.find((c) => c.id === id);
  while (item && parts.length <= chart.length) {
    parts.unshift(item.name);
    const parent = item.parentId;
    item = parent ? chart.find((c) => c.id === parent) : undefined;
  }
  return parts.join(' › ');
}
