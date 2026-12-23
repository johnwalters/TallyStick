const main = document.querySelector('main');
const status = document.querySelector('#status');
const printButton = document.querySelector('#print-document');
const money = cents => (cents < 0n ? '−' : '') + '$' +
  (cents < 0n ? -cents : cents).toString().padStart(3, '0').replace(/(..)$/, '.$1').replace(/\B(?=(\d{3})+\.)/g, ',');
function add(parent, tag, className = '', text = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  parent.append(node);
  return node;
}

// Render locally, one sheet at a time. Keep compressed pages instead of live PDF canvases.
async function render({ bytes, mediaType, resizeWidth }) {
  let pdf, bitmap;
  const canvas = document.createElement('canvas');
  const pages = [];
  try {
    if (mediaType === 'application/pdf') {
      const library = await import('./pdf.mjs');
      library.GlobalWorkerOptions.workerSrc = './pdf.worker.mjs';
      pdf = await library.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false,
        disableFontFace: true, maxImageSize: 50000000, useWorkerFetch: false, enableXfa: false,
        stopAtErrors: true }).promise;
    } else {
      bitmap = await createImageBitmap(new Blob([bytes], { type: mediaType }),
        resizeWidth ? { resizeWidth, resizeQuality: 'high' } : {});
    }
    for (let n = 1; n <= (pdf?.numPages ?? 1); n++) {
      const sheet = pdf && await pdf.getPage(n);
      const original = sheet ? sheet.getViewport({ scale: 1 }) : bitmap;
      const scale = Math.min(1820 / original.width, 1960 / original.height, sheet ? Infinity : 1);
      canvas.width = Math.ceil(original.width * scale);
      canvas.height = Math.ceil(original.height * scale);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      if (sheet) {
        await sheet.render({ canvasContext: ctx, viewport: sheet.getViewport({ scale }), intent: 'print' }).promise;
        sheet.cleanup();
      } else ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .94));
      const image = new Image();
      image.src = URL.createObjectURL(blob);
      await image.decode();
      pages.push(image);
    }
    return pages;
  } finally {
    canvas.width = 0;
    bitmap?.close();
    await pdf?.destroy();
  }
}

function page(report, evidence) {
  const article = add(main, 'article');
  const head = add(article, 'div', 'top');
  const title = add(head, 'div');
  add(title, 'h1', '', report.book);
  add(title, 'small', '', 'Profit and loss detail  ·  ' + report.basis);
  const period = add(head, 'div', 'period', report.start + '  –  ' + report.end);
  if (report.scope) add(period, 'small', '', report.scope);
  const content = add(article, 'div', 'content');
  if (evidence) {
    const figure = add(content, 'figure');
    figure.append(evidence.image);
    add(figure, 'figcaption', '', evidence.label);
  }
  const section = add(content, 'section');
  const foot = add(article, 'footer');
  add(foot, 'span', '', 'USD  ·  Amounts follow the selected P/L detail view.');
  add(foot, 'span', 'number');
  return section;
}

function heading(section, group, continued) {
  const bar = add(section, 'div', 'heading');
  const title = add(bar, 'div');
  add(title, 'h2', '', group.name);
  const n = group.rows.length;
  if (group.account) add(title, 'small', '', group.account);
  add(title, 'small', '', n + (n === 1 ? ' transaction' : ' transactions') + (continued ? ' · Continued' : ''));
  const amount = add(bar, 'div', 'amount', money(group.total));
  add(amount, 'small', '', 'Category total');
  return bar;
}

function line(section, row, group) {
  const item = add(section, 'div', 'line');
  add(item, 'span', 'date', row.date);
  const copy = add(item, 'div', 'copy', row.description || row.payee);
  add(copy, 'small', '', [...new Set([row.payee, row.memo, !group.account && row.account].filter(v => v && v !== copy.textContent))].join(' · '));
  for (const note of row.notes) add(copy, 'small', note.startsWith('Document ') ? '' : 'note', note);
  add(item, 'span', 'amount', money(BigInt(row.cents)));
  return item;
}

// Measure the actual wrapped text. Move a category heading with its first transaction.
function list(report, group, rows, section, continued = false) {
  section ??= page(report);
  let bar = heading(section, group, continued);
  for (const row of rows) {
    const item = line(section, row, group);
    if (section.scrollHeight > section.clientHeight) {
      item.remove();
      const started = !!bar.nextSibling;
      if (!started) bar.remove();
      section = page(report);
      bar = heading(section, group, continued || started);
      section.append(item);
      if (section.scrollHeight > section.clientHeight) throw Error('A transaction is too long for one page.');
    }
  }
  return section;
}

let omitted = 0;
async function sources(group, links) {
  const files = new Map();
  for (const row of group.rows) {
    row.notes = [];
    for (const link of links.get(row.transactionId) ?? []) {
      status.textContent = 'Preparing ' + group.name + '…';
      try {
        const file = await window.detail.receipt(link.id);
        if (file.error) throw new Error(file.error);
        if (!files.has(file.hash)) {
          const images = await render(file);
          files.set(file.hash, { images, name: link.name, rows: [], number: files.size + 1 });
        }
        const source = files.get(file.hash);
        if (!row.source) row.source = source;
        if (!source.rows.includes(row)) source.rows.push(row);
      } catch (error) {
        omitted++;
        const reason = ['Link only', 'Spreadsheet not shown', 'File missing, changed or unreadable', 'File changed'].includes(error.message)
          ? error.message : 'Cannot display file';
        row.notes.push(link.name + ' — ' + reason);
      }
    }
  }
  return [...files.values()];
}

async function build() {
  const report = await window.detail.read();
  document.title = report.book + ' — P/L Detail';
  const links = Map.groupBy(report.links, link => link.transactionId);
  const groups = [...Map.groupBy(report.rows, row => row.categoryId).values()].map(rows => ({
    rows: rows.sort((a, b) => a.date.localeCompare(b.date)), name: rows[0].category,
    account: rows.every(row => row.account === rows[0].account) ? rows[0].account : '',
    total: rows.reduce((sum, row) => sum + BigInt(row.cents), 0n),
  })).sort((a, b) => a.name.localeCompare(b.name));
  const plain = [];
  for (const group of groups) {
    const files = await sources(group, links);
    if (!files.length) { plain.push(group); continue; }
    if (files.length > 1) {
      for (const source of files) {
        for (const row of source.rows) row.notes.push('Document ' + source.number);
      }
    }
    for (const source of files) {
      const rows = group.rows.filter(row => (row.source ?? files[0]) === source);
      source.images.forEach((image, i) => {
        const label = 'Document ' + source.number + ' of ' + files.length + ' · ' + source.name +
          (source.images.length > 1 ? ' · Page ' + (i + 1) + ' of ' + source.images.length : '');
        const section = page(report, { image, label });
        if (!i && rows.length) list(report, group, rows, section, source.number > 1);
        else {
          heading(section, group, true);
          add(section, 'p', '', 'Supporting document for ' + source.rows[0].date + ' · ' + source.rows[0].description);
        }
      });
    }
  }
  let section;
  for (const group of plain) section = list(report, group, group.rows, section);
  const pages = main.querySelectorAll('article');
  pages.forEach((article, i) => {
    article.querySelector('.number').textContent = (i + 1) + ' / ' + pages.length;
    if ([article, ...article.querySelectorAll('figure, section')].some(el =>
      el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1)) throw Error('Page overflow');
  });
  document.body.dataset.ready = 'true';
  window.detail.ready();
  status.textContent = omitted ? omitted + (omitted === 1 ? ' attachment omitted.' : ' attachments omitted.') + ' See transaction notes.' : '';
  if (omitted) status.className = 'warning';
  printButton.disabled = false;
  printButton.onclick = () => window.detail.print();
}
build().catch(error => {
  console.error(error);
  status.textContent = 'Could not prepare all pages. Try a smaller selection or check for unusually long entries.';
});
