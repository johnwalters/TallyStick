import type { AccountingRepository } from '../repository-gateways/accounting.repository';
import type {
  ExpenseDocument,
  ExpenseLine,
  ExpenseReport,
  ExpenseScope,
  ExpenseTotal,
} from '../application-interface/expenses';
import { validDate } from '../application-interface/manual';

export function summarizeExpenses(repo: AccountingRepository, scope: ExpenseScope): ExpenseReport {
  if (!validDate(scope.from) || !validDate(scope.through) || scope.from > scope.through)
    throw Error('Choose a valid date range.');
  if (scope.source && !repo.accounts.has(scope.source)) throw Error('Choose a source in the current book.');
  const transactions = [...repo.transactions.values()]
    .filter(
      (t) =>
        (!scope.source || t.accountId === scope.source) &&
        t.postingDate >= scope.from &&
        t.postingDate <= scope.through &&
        !t.transferMatchId,
    )
    .sort((a, b) => a.postingDate.localeCompare(b.postingDate) || a.id.localeCompare(b.id));
  const pending = transactions.filter((t) => t.state === 'PENDING');
  const unresolved = [];
  const graph = repo.attachments;
  const docs = new Map(graph.documents.map((d) => [d.id, d]));
  const contents = new Map(graph.contents.map((c) => [c.id, c]));
  const files = new Map<string, ExpenseDocument[]>();
  for (const link of graph.links) {
    const doc = docs.get(link.documentId)!;
    const info = doc.provider === 'managed' ? contents.get(doc.contentId) : doc;
    const items = files.get(link.transactionId) ?? [];
    items.push({
      id: doc.id,
      transactionId: link.transactionId,
      name: doc.originalName,
      provider: doc.provider,
      size: info?.byteCount,
      hash: info?.sha256,
    });
    files.set(link.transactionId, items);
  }
  const lines: ExpenseLine[] = [];
  const documents: ExpenseDocument[] = [];
  const groups = new Map<string, { path: string; lines: ExpenseLine[] }>();
  for (const t of transactions) {
    if (t.state !== 'POSTED') continue;
    if (!t.splits.length || t.splits.some((s) => !repo.chartAccounts.has(s.chartAccountId))) unresolved.push(t);
    const attachments = files.get(t.id) ?? [];
    const coverage =
      [...new Set(attachments.map((d) => (d.provider === 'managed' ? 'Managed' : 'Linked')))].join(' + ') ||
      'No attachment';
    const before = lines.length;
    for (const split of t.splits) {
      const category = repo.chartAccounts.get(split.chartAccountId);
      if (!category || !['EXPENSE', 'OTHER_EXPENSE', 'COGS'].includes(category.accountType)) continue;
      const ancestors = [category];
      let parent = category.parentId;
      while (parent) {
        const item = repo.chartAccounts.get(parent);
        if (!item || ancestors.includes(item)) throw Error('Review the category hierarchy for ' + category.name);
        ancestors.unshift(item);
        parent = item.parentId;
      }
      const path = ancestors.map((c) => c.name).join(' › ');
      const line: ExpenseLine = {
        transactionId: t.id,
        splitId: split.id,
        categoryId: category.id,
        path,
        ancestors: ancestors.map((c) => c.id),
        source: repo.accounts.get(t.accountId)?.name ?? 'Unknown source',
        date: t.postingDate,
        payee: t.payee ?? '',
        description: t.description,
        memo: t.memo ?? '',
        reference: t.reference ?? '',
        original: t.amount.minorUnits,
        amount: split.amount.minorUnits,
        coverage,
      };
      lines.push(line);
      ancestors.forEach((item, index) => {
        if (!groups.has(item.id))
          groups.set(item.id, {
            path: ancestors
              .slice(0, index + 1)
              .map((c) => c.name)
              .join(' › '),
            lines: [],
          });
        groups.get(item.id)!.lines.push(line);
      });
    }
    if (before !== lines.length) documents.push(...attachments);
  }
  function total(id: string, path: string, items: ExpenseLine[]): ExpenseTotal {
    const ids = new Set(items.map((i) => i.transactionId));
    let payments = 0n,
      refunds = 0n;
    for (const item of items) {
      if (item.amount < 0n) payments -= item.amount;
      else refunds += item.amount;
    }
    return {
      id,
      path,
      count: ids.size,
      payments,
      refunds,
      net: payments - refunds,
      covered: [...ids].filter((key) => files.has(key)).length,
    };
  }
  return structuredClone({
    scope,
    book: repo.getCompanyProfile()?.displayName ?? repo.company.name,
    currency: repo.company.currency,
    revision: repo.getDatabaseRevision(),
    source: repo.accounts.get(scope.source)?.name ?? 'All sources',
    pending,
    unresolved,
    lines,
    documents,
    totals: total('', 'All expenses', lines),
    categories: [...groups]
      .map(([id, g]) => total(id, g.path, g.lines))
      .sort((a, b) => a.path.localeCompare(b.path) || a.id.localeCompare(b.id)),
  });
}
