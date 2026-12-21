import * as XLSX from 'xlsx';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, TestContext } from 'node:test';
import { ARCHIVE_FORMAT, newAttachmentGraph, PreparedAttachment } from '../shared/attachments';
import { AttachmentStore } from './attachment-store';

async function fixture(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'attachment-test-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const database = join(base, 'book.sqlite');
  await writeFile(database, '');
  const graph = newAttachmentGraph();
  const reopen = () => AttachmentStore.open(database, () => graph);
  const host = await reopen();
  const root = join(base, 'Attachments', graph.storageId);
  async function prepare(file: string, mode: 'managed' | 'linked' = 'managed') {
    const [choice] = await host.chooseFiles(host.session, async () => [file]);
    return host.prepare(host.session, choice.selectionToken, mode);
  }
  function save(result: PreparedAttachment) {
    if (result.content && !graph.contents.some(c => c.id === result.content!.id)) graph.contents.push(result.content);
    graph.documents.push(result.document);
    graph.links.push({ transactionId: 'one', documentId: result.document.id, displayOrder: graph.links.length });
  }
  const receipt = join(base, 'receipt.pdf');
  await writeFile(receipt, '%PDF-1.7\n' + 'a'.repeat(150000));
  return { base, receipt, host, graph, prepare, save, reopen, root };
}

test('publishes distinct same-name files, verifies streamed copies and isolates identical bytes', async t => {
  const { base, receipt, host, graph, prepare, save } = await fixture(t);
  const first = await prepare(receipt);
  save(first);
  await host.finish(host.session, first.operationId);
  const stored = join(base, first.content!.relativePath);
  assert.deepEqual(await readFile(stored), await readFile(receipt));
  const same = await prepare(receipt);
  assert.notEqual(same.content!.id, first.content!.id);
  assert.notEqual(same.document.id, first.document.id);
  save(same);
  await host.finish(host.session, same.operationId);
  await writeFile(receipt, '%PDF-1.7\nDifferent content');
  const other = await prepare(receipt);
  save(other);
  await host.finish(host.session, other.operationId);
  assert.equal(graph.contents.length, 3);
  assert.equal((await readdir(dirname(stored))).length, 3);
  await rm(receipt);
  assert.equal(await host.verify(host.session, first.document.id), 'verified');
  await rm(stored);
  assert.equal(await host.verify(host.session, first.document.id), 'missing');
  assert.equal(await host.verify(host.session, same.document.id), 'verified');
});

test('replays staged operations on either side of commit, preserving committed and unrelated files', async t => {
  for (const committed of [false, true]) {
    const { base, root, receipt, prepare, reopen, save } = await fixture(t);
    const result = await prepare(receipt);
    const path = join(base, result.content!.relativePath);
    if (committed) save(result);
    await writeFile(join(dirname(path), 'unrelated'), 'safe');
    await reopen();
    await reopen();
    assert.deepEqual(await readdir(join(root, '.staging')), []);
    assert.equal((await readdir(dirname(path))).length, committed ? 2 : 1);
    assert.equal(await readFile(join(dirname(path), 'unrelated'), 'utf8'), 'safe');
    if (committed) assert.deepEqual(await readFile(path), await readFile(receipt));
    else await assert.rejects(readFile(path), /ENOENT/);
  }
});

test('aborts failed saves, rejects concurrent work and consumes picker grants once', async t => {
  const { base, host, receipt, prepare } = await fixture(t);
  const [choice] = await host.chooseFiles(host.session, async () => [receipt]);
  await assert.rejects(host.prepare('wrong', choice.selectionToken, 'managed'));
  const copy = await host.prepare(host.session, choice.selectionToken, 'managed');
  await assert.rejects(prepare(receipt), /being saved/);
  await host.finish(host.session, copy.operationId);
  await assert.rejects(readFile(join(base, copy.content!.relativePath)), /ENOENT/);
  await assert.rejects(host.prepare(host.session, choice.selectionToken, 'managed'));
  assert.ok((await readFile(receipt)).length);
  host.close();
  assert.throws(() => host.selectWeb(host.session, 'https://example.org'));
});

test('verifies local links, never fetches web links and rejects unsafe URLs', async t => {
  const { receipt, host, base, save, prepare } = await fixture(t);
  const result = await prepare(receipt, 'linked');
  save(result);
  await host.finish(host.session, result.operationId);
  const check = () => host.verify(host.session, result.document.id);
  assert.equal(await check(), 'verified');
  await writeFile(receipt, '%PDF-1.7 changed');
  assert.equal(await check(), 'changed');
  await rm(receipt);
  assert.equal(await check(), 'missing');
  const web = (url: string) => host.prepare(host.session, host.selectWeb(host.session, url), 'linked');
  for (const url of ['file:///tmp/x', 'http://example.org', 'https://user:pw@example.org', 'https://example.org/?token=private']) {
    await assert.rejects(web(url));
  }
  const link = await web('https://example.invalid/receipt');
  save(link);
  await host.finish(host.session, link.operationId);
  assert.equal(await host.verify(host.session, link.document.id), 'unavailable');
  assert.deepEqual(await readdir(base), ['book.sqlite']);
});

test('rejects symlinks, mismatched file types and oversized files without modifying originals', async t => {
  const { base, receipt, prepare } = await fixture(t);
  const alias = join(base, 'alias.pdf');
  await symlink(receipt, alias);
  await assert.rejects(prepare(alias), /symbolic/);
  await writeFile(receipt, '<html>no</html>');
  await assert.rejects(prepare(receipt), /PDF/);
  await truncate(receipt, ARCHIVE_FORMAT.maxFileBytes + 1);
  await assert.rejects(prepare(receipt), /50 MiB/);
  const other = await fixture(t);
  const outside = join(base, 'outside');
  await mkdir(outside);
  await symlink(outside, join(other.base, 'Attachments'));
  await assert.rejects(other.prepare(other.receipt), /unsafe/);
  assert.deepEqual(await readdir(outside), []);
});

test('accepts workbook and image signatures and rejects a disguised ZIP', async t => {
  const { host, base, prepare } = await fixture(t);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['Synthetic']]), 'Test');
  const files: [string, Buffer, string][] = [
    ['statement.xlsx', XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }), 'spreadsheetml.sheet'],
    ['photo.jpeg', Buffer.from('ffd8ffe000104a464946', 'hex'), 'image/jpeg'],
    ['receipt.png', Buffer.from('89504e470d0a1a0a', 'hex'), 'image/png'],
  ];
  for (const [name, bytes, type] of files) {
    const file = join(base, name);
    await writeFile(file, bytes);
    const result = await prepare(file);
    assert.ok(result.document.mediaType.endsWith(type));
    await host.finish(host.session, result.operationId);
  }
  const fake = join(base, 'fake.xlsx');
  await writeFile(fake, Buffer.from('504b0304', 'hex'));
  await assert.rejects(prepare(fake), /workbook/);
});

test('import approval precedes access, rollback cleans all files and retry shares documents', async t => {
  const {host, receipt, root, base} = await fixture(t);
  const first = {rowNumber:2, location:receipt, mode:'managed'};
  const second = {rowNumber:3, location:join(base,'missing.pdf'), mode:'linked'};
  const approve = async () => true;
  await assert.rejects(host.prepareBatch(host.session, [second], async () => false), /cancelled/);
  for (const location of ['../file.pdf','/tmp/../file.pdf','file:///tmp/file.pdf','http://example.org']) {
    await assert.rejects(host.prepareBatch(host.session, [{...first, location}], async () => assert.fail()), /Row 2/);
  }
  await assert.rejects(host.prepareBatch(host.session, [first,second], approve), {
    index: 1, message: /Row 3 .*File not found/,
  });
  assert.equal(host.busy, false);
  assert.deepEqual(await readdir(join(root,'.staging')), []);
  assert.deepEqual(await readdir(join(root,String(new Date().getUTCFullYear()))), []);
  const batch = await host.prepareBatch(host.session, [first,{...first,rowNumber:4},{...second,mode:'retain'}],
    async paths => {assert.deepEqual(paths,[receipt]); return true;});
  assert.notEqual(batch.items[0].content!.id, batch.items[1].content!.id);
  assert.notEqual(batch.items[0].document.id,batch.items[1].document.id);
  assert.equal(batch.items[2].document.provider,'file');
  await host.finish(host.session,batch.operationId);
});

test('preview scales phone photos, preserves small images and rejects unsafe dimensions', async () => {
  const { checkDimensions } = await import('./receipt-viewer');
  const jpeg = Buffer.from('ffd8ffe00004abcdffc00011080000000003012200021101031101', 'hex');
  for (const [width, height] of [[5712, 4284], [6048, 8064], [8064, 6048]]) {
    jpeg.writeUInt16BE(height, 13);
    jpeg.writeUInt16BE(width, 15);
    const resized = checkDimensions(jpeg, 'image/jpeg')!;
    assert.ok(resized > 3000 && resized < width);
    assert.ok(resized * resized * height / width <= 16_000_000);
  }
  const png = Buffer.alloc(24);
  png.writeUInt32BE(1200, 16);
  png.writeUInt32BE(800, 20);
  assert.equal(checkDimensions(png, 'image/png'), undefined);
  png.writeUInt32BE(17000, 16);
  assert.throws(() => checkDimensions(png, 'image/png'), /Open externally/);
  png.writeUInt32BE(8000, 16);
  png.writeUInt32BE(8000, 20);
  assert.throws(() => checkDimensions(png, 'image/png'), /50 megapixels/);
  assert.throws(() => checkDimensions(Buffer.alloc(0), 'image/jpeg'), /Cannot read/);
});

test('manual receipts can retry after a failed copy without publishing partial files', async t => {
  const {host,receipt,root,base,save} = await fixture(t);
  const missing = join(base,'offline.pdf');
  const tokens = (await host.chooseFiles(host.session,async()=>[receipt,missing])).map(f=>f.selectionToken);
  await assert.rejects(host.prepareManual(host.session,tokens),/Attachment 2/);
  assert.deepEqual(await readdir(join(root,'.staging')),[]);
  await writeFile(missing,'%PDF-1.7 recovered');
  const batch = await host.prepareManual(host.session,tokens);
  batch.items.forEach(save);
  await host.finish(host.session,batch.operationId);
  host.release(tokens);
  for (const item of batch.items) assert.equal(await host.verify(host.session,item.document.id),'verified');
  await assert.rejects(host.prepareManual(host.session,tokens));
});

test('reconstructs net paid from the sharing ZIP without the book or originals',async t=>{
  const { writeExpenses } = await import('./expense-export');
  const { openPromise } = await import('yauzl');
  const Papa = (await import('papaparse')).default;
  const {host,receipt,base,prepare,save,graph}=await fixture(t);
  const documents:import('../app/core/application-interface/expenses').ExpenseDocument[]=[];
  for(let i=0;i<4;i++) {
    if(i===2) await writeFile(receipt,'%PDF-1.7 second notice');
    const prepared=await prepare(receipt,i===3?'linked':'managed');
    save(prepared);
    await host.finish(host.session,prepared.operationId);
    const doc=prepared.document;
    graph.links[i].transactionId='private-'+i;
    documents.push({transactionId:'private-'+i,id:doc.id,name:doc.originalName,provider:doc.provider});
  }
  await rm(receipt);
  const amounts=[-48500n,-120000n,3500n,-6000n,-4000n];
  const lines=amounts.map((amount,i)=>({
    transactionId:'private-'+Math.min(i,3),splitId:'split-'+i,categoryId:String(i===2?0:i),path:['Vehicle','Taxes','Vehicle','Repairs','Improvements'][i],
    ancestors:[],source:'Personal Expenses',date:'2026-01-01',payee:'=PAY()',description:'É, notice',memo:'omit me',reference:'omit me',
    original:i>=3?-10000n:amount,amount,coverage:'Managed',
  }));
  const input:import('../app/core/application-interface/expenses').ExpenseExport={zip:true,notes:false,selected:documents.map(d=>d.id),
    report:{scope:{from:'2026-01-01',through:'2026-12-31',source:''},book:'Personal',currency:'USD',source:'All sources',revision:'fixture',
      totals:{id:'',path:'',payments:178500n,refunds:3500n,net:175000n,count:4,covered:4},lines,documents,pending:1,unresolved:0}};
  const out=join(base,'share.zip');
  const folder=join(base,'tables');
  await writeExpenses(folder,{...input,zip:false},host,async()=>assert.fail());
  assert.equal((await readdir(folder)).length,5);
  assert.equal((await writeExpenses(out,input,host,async()=>'repair')).repair,'private-3');
  assert.deepEqual(await writeExpenses(out,input,host,async()=>'cancel'),{});
  await assert.rejects(readFile(out),/ENOENT/);
  const fault = t.mock.method(host,'resolve',async()=>{throw Object.assign(Error('disk full'),{code:'ENOSPC'});});
  await assert.rejects(writeExpenses(out,input,host,async()=>assert.fail()), /disk full/);
  fault.mock.restore();
  const stop=new AbortController();
  stop.abort();
  await assert.rejects(writeExpenses(out,input,host,async()=>'omit',{signal:stop.signal}));
  assert.equal((await writeExpenses(out,input,host,async()=>'omit')).omitted,1);
  await assert.rejects(writeExpenses(out,input,host,async()=>'omit'),/EEXIST/);
  await rm(join(base,'Attachments'),{recursive:true});
  const zip=await openPromise(out,{autoClose:false});
  const files=new Map<string,Buffer>();
  try {
    for await(const item of zip.eachEntry()) {
      const chunks:Buffer[]=[];
      for await(const chunk of await zip.openReadStreamPromise(item) as unknown as AsyncIterable<Buffer>) chunks.push(chunk);
      files.set(item.fileName,Buffer.concat(chunks));
    }
  } finally {zip.close();}
  const table=(name:string)=>Papa.parse<Record<string,string>>(files.get(name+'.csv')!.toString(),{header:true,skipEmptyLines:true}).data;
  assert.equal(files.size,7);
  assert.equal(table('Splits').reduce((n,row)=>n-Number(row['Amount']),0),1750);
  assert.equal(table('Summary').reduce((n,row)=>n+Number(row['Net paid']),0),1750);
  assert.equal(table('Transactions').length,4);
  assert.equal(table('Transactions')[0]['Payee'],"'=PAY()");
  assert.equal(table('Transactions')[0]['Description'],'É, notice');
  assert.doesNotMatch(files.get('Transactions.csv')!.toString(),/private-|omit me/);
  const docs=table('Documents');
  assert.equal(docs[0]['File'],docs[1]['File']);
  assert.notEqual(docs[0]['File'],docs[2]['File']);
  assert.equal(docs[3]['Status'],'Omitted');
  assert.match(files.get(docs[0]['File'])!.toString(),/^%PDF/);
  assert.doesNotMatch(files.get('Documents.csv')!.toString(),/private-|Volumes|tallystick.sqlite/);
});
