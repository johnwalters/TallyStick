import type { Transaction } from '../domain-model/accounting.types';

export interface ExpenseScope {
  from: string;
  through: string;
  source: string;
}
export interface ExpenseDocument {
  id: string;
  transactionId: string;
  name: string;
  provider: 'managed' | 'file' | 'web';
  size?: number;
  hash?: string;
}
export interface ExpenseLine {
  transactionId: string;
  splitId: string;
  categoryId: string;
  path: string;
  ancestors: string[];
  source: string;
  date: string;
  payee: string;
  description: string;
  memo: string;
  reference: string;
  original: bigint;
  amount: bigint;
  coverage: string;
}
export interface ExpenseTotal {
  id: string;
  path: string;
  count: number;
  payments: bigint;
  refunds: bigint;
  net: bigint;
  covered: number;
}
export interface ExpenseReport {
  scope: ExpenseScope;
  book: string;
  source: string;
  currency: string;
  revision: string;
  totals: ExpenseTotal;
  categories: ExpenseTotal[];
  lines: ExpenseLine[];
  pending: Transaction[];
  unresolved: Transaction[];
  documents: ExpenseDocument[];
}

export interface ExpenseOptions {
  zip: boolean;
  notes: boolean;
  selected: string[];
}
export interface ExpenseExport extends ExpenseOptions {
  report: Omit<ExpenseReport, 'pending' | 'unresolved' | 'categories'> & { pending: number; unresolved: number };
}
export interface ExpenseResult {
  path?: string;
  omitted?: number;
  repair?: string;
}
