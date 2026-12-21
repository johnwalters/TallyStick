import { createWriteStream, promises as fs } from 'node:fs';
import { join, dirname } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { PassThrough } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { ZipFile } from 'yazl';
import Papa from 'papaparse';
import type {
  ExpenseExport,
  ExpenseResult,
  ExpenseDocument,
  ExpenseLine,
} from '../app/core/application-interface/expenses';
import { ARCHIVE_FORMAT } from '../shared/attachments';
import { WebAttachmentProvider } from './attachment-providers';
import { AttachmentStore } from './attachment-store';
import { inspectFile } from './attachment-files';
import { temporary } from './book-archive';
import { digest, Progress, unpack } from './archive-zip';

type Evidence = { file: string; hash: string; reason: string };
type Inventory = Map<string, { size: number; hash: string }>;
type Decision = 'retry' | 'omit' | 'cancel' | 'repair';
const decimal = (value: bigint) => {
  const n = value < 0n ? -value : value;
  return (value < 0n ? '-' : '') + String(n / 100n) + '.' + String(n % 100n).padStart(2, '0');
};
const text = (value: string) => (/^\s*[=+@-]|^[\t\r]/.test(value) ? "'" + value : value);
const csv = (rows: string[][]) => Papa.unparse(rows, { newline: '\r\n', quotes: true }) + '\r\n';

function tables({ report: r, notes }: ExpenseExport, evidence: Evidence[]) {
  const tx = new Map<string, { id: string; line: ExpenseLine; included: bigint }>();
  const groups = new Map<string, { path: string; ids: Set<string>; paid: bigint; refund: bigint }>();
  const splits = [['Transaction', 'Split', 'Category', 'Amount', 'Currency']];
  for (const line of r.lines) {
    if (!tx.has(line.transactionId)) tx.set(line.transactionId, { id: 'T' + (tx.size + 1), line, included: 0n });
    const item = tx.get(line.transactionId)!;
    item.included += line.amount;
    splits.push([item.id, 'S' + splits.length, text(line.path), decimal(line.amount), r.currency]);
    if (!groups.has(line.categoryId))
      groups.set(line.categoryId, { path: line.path, ids: new Set(), paid: 0n, refund: 0n });
    const group = groups.get(line.categoryId)!;
    group.ids.add(item.id);
    if (line.amount < 0n) group.paid -= line.amount;
    else group.refund += line.amount;
  }
  const summary = [['Category', 'Transactions', 'Payments', 'Refunds', 'Net paid', 'Currency']];
  for (const g of [...groups.values()].sort((a, b) => a.path.localeCompare(b.path))) {
    summary.push([
      text(g.path),
      String(g.ids.size),
      decimal(g.paid),
      decimal(g.refund),
      decimal(g.paid - g.refund),
      r.currency,
    ]);
  }
  const transactions = [
    [
      'Transaction',
      'Date',
      'Source',
      'Payee',
      'Description',
      ...(notes ? ['Memo', 'Reference'] : []),
      'Original amount',
      'Included amount',
      'Currency',
    ],
  ];
  for (const { id, line: l, included } of tx.values()) {
    transactions.push([
      id,
      l.date,
      text(l.source),
      text(l.payee),
      text(l.description),
      ...(notes ? [text(l.memo), text(l.reference)] : []),
      decimal(l.original),
      decimal(included),
      r.currency,
    ]);
  }
  const documents = [['Transaction', 'Document', 'Name', 'Provider', 'Status', 'Reason', 'File', 'SHA-256']];
  r.documents.forEach((doc, i) => {
    const { file, hash, reason } = evidence[i];
    documents.push([
      tx.get(doc.transactionId)!.id,
      'D' + (i + 1),
      text(doc.name),
      doc.provider,
      file ? 'Included' : 'Omitted',
      reason,
      file,
      hash,
    ]);
  });
  const readme = [
    r.book,
    r.scope.from + ' through ' + r.scope.through + ' · ' + r.source + ' · ' + r.currency,
    r.totals.count + ' transactions · ' + r.lines.length + ' expense splits · ' + decimal(r.totals.net) + ' net paid',
    r.pending +
      ' pending · ' +
      r.unresolved +
      ' posted with unresolved categories · ' +
      evidence.filter((e) => !e.file).length +
      ' documents omitted',
    'Payments are negative in Transactions and Splits. Refunds are positive. Negate the sum of Splits to reconcile net paid.',
    'Summary includes direct activity only. Each split occurs once. Original amounts are for context and may include other categories.',
    'Join files using Transaction. Documents lists the receipts and any omissions. This sharing export cannot restore a book.',
  ];
  return new Map([
    ['Summary.csv', csv(summary)],
    ['Transactions.csv', csv(transactions)],
    ['Splits.csv', csv(splits)],
    ['Documents.csv', csv(documents)],
    ['Readme.txt', readme.join('\r\n')],
  ]);
}

async function verify(folder: string, inventory: Inventory, request: ExpenseExport) {
  const r = request.report;
  const read = async (name: string) => {
    const parsed = Papa.parse<Record<string, string>>(await fs.readFile(join(folder, name + '.csv'), 'utf8'), {
      header: true,
      skipEmptyLines: true,
      delimiter: ',',
    });
    if (parsed.errors.length) throw Error('Invalid export table.');
    return parsed.data;
  };
  const [tx, splits, summary, documents] = await Promise.all(
    ['Transactions', 'Splits', 'Summary', 'Documents'].map(read),
  );
  const cents = (s: string) => BigInt(s.replace('.', ''));
  const sums = new Map(tx.map((t) => [t['Transaction'], 0n]));
  let total = 0n;
  for (const s of splits) {
    const key = s['Transaction'];
    if (!sums.has(key)) throw Error('Unknown transaction in Splits.');
    sums.set(key, sums.get(key)! + cents(s['Amount']));
    total -= cents(s['Amount']);
  }
  if (
    tx.length !== r.totals.count ||
    sums.size !== tx.length ||
    splits.length !== r.lines.length ||
    total !== r.totals.net ||
    summary.reduce((n, g) => n + cents(g['Net paid']), 0n) !== total ||
    tx.some((t) => sums.get(t['Transaction']) !== cents(t['Included amount'])) ||
    documents.length !== r.documents.length ||
    documents.some((d) => !sums.has(d['Transaction']) || (d['File'] && inventory.get(d['File'])?.hash !== d['SHA-256']))
  )
    throw Error('The expense tables did not reconcile.');
  for (const [name, item] of inventory) {
    const file = join(folder, name);
    const hash = name.startsWith('Documents/') ? (await inspectFile(file)).sha256 : digest(await fs.readFile(file));
    if (hash !== item.hash) throw Error('Export verification failed.');
  }
}

async function zipFiles(folder: string, out: string, inventory: Inventory, progress: Progress) {
  const zip = new ZipFile();
  const stream = zip.outputStream as unknown as PassThrough;
  zip.on('error', (e) => stream.destroy(e));
  for (const name of inventory.keys()) zip.addFile(join(folder, name), name, { compress: false });
  zip.end();
  await pipeline(zip.outputStream, createWriteStream(out, { flags: 'wx', mode: 0o600 }), { signal: progress.signal });
  await temporary(async (check) => {
    const files = await unpack(out, check, progress, new Map([...inventory].map(([name, item]) => [name, item.size])));
    if (files.some((f) => inventory.get(f.relativePath)?.hash !== f.sha256))
      throw Error('Export archive verification failed.');
  });
}

export async function writeExpenses(
  destination: string,
  input: ExpenseExport,
  store: AttachmentStore,
  failed: (doc: ExpenseDocument) => Promise<Decision>,
  progress: Progress = {},
): Promise<ExpenseResult> {
  const dir = await fs.mkdtemp(join(await fs.realpath(dirname(destination)), '.expense-'));
  const folder = join(dir, 'export');
  try {
    await fs.mkdir(folder, { mode: 0o700 });
    const evidence: Evidence[] = [];
    const inventory: Inventory = new Map();
    const copies = new Map<string, string>();
    const selected = new Set(input.selected);
    let bytes = 0;
    for (const doc of input.report.documents) {
      progress.signal?.throwIfAborted();
      const item = { file: '', hash: '', reason: input.zip ? 'Not selected' : 'CSV only' };
      evidence.push(item);
      if (!input.zip || !selected.has(doc.id)) continue;
      progress.report?.('Checking receipt ' + evidence.length + ' of ' + input.report.documents.length);
      for (;;) {
        try {
          await temporary(async (scratch) => {
            const local = await store.resolve(store.session, doc.id);
            const source =
              local.document.provider === 'web'
                ? await new WebAttachmentProvider(local.document.url).resolve(scratch, progress.signal)
                : local.file!;
            const staged = join(scratch, 'copy');
            const info = await inspectFile(source, { path: staged, created() {} });
            if ((local.info && local.info.sha256 !== info.sha256) || (doc.hash && doc.hash !== info.sha256))
              throw Error('File changed.');
            let file = copies.get(info.sha256);
            if (!file) {
              file = 'Documents/Receipt-' + (copies.size + 1) + '.' + info.extension;
              if (
                bytes + info.byteCount > ARCHIVE_FORMAT.maxExpandedBytes ||
                copies.size + 6 > ARCHIVE_FORMAT.maxEntries
              )
                throw Error('Archive limit exceeded.');
              await fs.mkdir(join(folder, 'Documents'), { recursive: true, mode: 0o700 });
              await fs.copyFile(staged, join(folder, file), fs.constants.COPYFILE_EXCL);
              bytes += info.byteCount;
              inventory.set(file, { size: info.byteCount, hash: info.sha256 });
              copies.set(info.sha256, file);
            }
            Object.assign(item, { file, hash: info.sha256, reason: '' });
          });
          break;
        } catch (e) {
          progress.signal?.throwIfAborted();
          if (['ENOSPC', 'EDQUOT'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
          const decision = await failed(doc);
          if (decision === 'retry') continue;
          if (decision === 'repair') return { repair: doc.transactionId };
          if (decision !== 'omit') return {};
          item.reason = 'Unavailable or changed';
          break;
        }
      }
    }
    for (const [name, data] of tables(input, evidence)) {
      const buffer = Buffer.from(data);
      bytes += buffer.length;
      if (bytes > ARCHIVE_FORMAT.maxExpandedBytes || buffer.length > ARCHIVE_FORMAT.maxFileBytes)
        throw Error('Export too large. Select a shorter period.');
      await fs.writeFile(join(folder, name), buffer, { flag: 'wx', mode: 0o600 });
      inventory.set(name, { size: buffer.length, hash: digest(buffer) });
    }
    progress.report?.('Verifying expense totals and receipts…');
    await verify(folder, inventory, input);
    progress.signal?.throwIfAborted();
    if (input.zip) {
      const out = join(dir, randomUUID() + '.zip');
      await zipFiles(folder, out, inventory, progress);
      progress.signal?.throwIfAborted();
      try {
        await fs.link(out, destination);
      } catch (e) {
        if (!['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'ENOSYS'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
        await fs.copyFile(out, destination, fs.constants.COPYFILE_EXCL);
      }
    } else {
      await fs.mkdir(destination, { mode: 0o700 });
      try {
        for (const name of inventory.keys()) await fs.rename(join(folder, name), join(destination, name));
      } catch (e) {
        await fs.rm(destination, { recursive: true, force: true });
        throw e;
      }
    }
    return { path: destination, omitted: evidence.filter((item) => !item.file).length };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
