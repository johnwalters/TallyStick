import { BrowserWindow } from 'electron';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { detailPdf } from './detail-preview';

// The isolated personal book created by expenseSmoke has a single attached PDF.
export async function detailSmoke(parent: BrowserWindow, directory: string) {
  await parent.webContents.executeJavaScript('(' + (async () => {
    const wait = () => new Promise(resolve => setTimeout(resolve, 150));
    document.getElementById('reports-workspace-tab')!.click();
    await wait();
    for (const [index, input] of Array.from(document.querySelectorAll<HTMLInputElement>('#reports-workspace input[type=date]')).entries()) {
      input.value = index ? '2026-12-31' : '2026-01-01';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await wait();
    }
    Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === 'P/L Detail')!.click();
    await wait();
    const action = document.querySelector<HTMLButtonElement>('.detail-selection-bar .primary-button');
    if (!action || action.disabled) throw Error('P/L Detail print action unavailable.');
    action.click();
  }).toString() + ')()');
  for (let i = 0; i < 100; i++) {
    await new Promise(resolve => setTimeout(resolve, 120));
    const preview = parent.getChildWindows().find(w => w.webContents.getURL().endsWith('/viewer/detail.html'));
    if (!preview || !await preview.webContents.executeJavaScript('document.body?.dataset.ready')) continue;
    if (!await preview.webContents.executeJavaScript(
      "document.querySelectorAll('.line').length === 1 && document.images.length && document.body.innerText.includes('Vehicle Registration') && document.body.innerText.includes('485.00')"
    )) throw Error('Missing P/L transaction or source PDF.');
    if (!await preview.webContents.executeJavaScript(
      "document.querySelectorAll('button').length === 1 && document.querySelector('#print-document:enabled')?.textContent === 'Print / Save as PDF'"
    )) throw Error('Expected a single worksheet-style print button.');
    const file = join(directory, 'detail-smoke.pdf');
    await fs.writeFile(file, await detailPdf(preview));
    console.log('P/L Detail print passed', file);
    preview.destroy();
    return;
  }
  throw Error('P/L Detail preview timed out.');
}
