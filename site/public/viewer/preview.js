const canvas = document.querySelector('canvas');
const controls = document.querySelectorAll('button');
const element = id => document.getElementById(id);
const status = element('status');
let thumbnail = false;
let pdf, image, page = 1, zoom = 1, busy = false;
element('close').onclick = () => window.close();
window.onkeydown = event => { if (event.key === 'Escape') window.close(); };
function failed() { if (thumbnail) window.sendThumbnail(''); status.textContent = 'Cannot display this file. Check its format or size.'; }
async function render() {
  if (busy) return;
  busy = true;
  try {
    const sheet = pdf && await pdf.getPage(page);
    const original = sheet ? sheet.getViewport({ scale: 1 }) : image;
    const scale = thumbnail ? Math.min(1280 / original.width, 1440 / original.height) : Math.min(zoom * (innerWidth - 60) / original.width, Math.sqrt(16000000 / (original.width * original.height)), 8192 / Math.max(original.width, original.height));
    if (!Number.isFinite(scale) || scale <= 0) throw Error();
    canvas.width = original.width * scale;
    canvas.height = original.height * scale;
    const ctx = canvas.getContext('2d');
    if (thumbnail) {
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    if (sheet) await sheet.render({canvasContext: ctx, viewport: sheet.getViewport({scale}), annotationMode: 0}).promise;
    else ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    if (thumbnail) return window.sendThumbnail(canvas.toDataURL('image/jpeg', 0.9));
    status.textContent = page + ' / ' + (pdf?.numPages ?? 1);
    controls.forEach(button => button.disabled = false);
    element('prev').disabled = page === 1;
    element('next').disabled = !pdf || page >= pdf.numPages;
  } catch { failed(); } finally { busy = false; }
}
controls.forEach(button => button.disabled = button.id !== 'close');
for (const [id, delta] of [['prev',-1],['next',1]]) element(id).onclick = () => { if (!busy) { page += delta; render(); } };
for (const [id, factor] of [['smaller',0.8],['larger',1.25],['fit',0]]) element(id).onclick = () => { if (!busy) { zoom = factor ? Math.max(.25, Math.min(4, zoom * factor)) : 1; render(); } };
window.receiveReceipt(async ({bytes, mediaType, resizeWidth, thumbnail: small}) => {
  thumbnail = small;
  try {
    if (mediaType === 'application/pdf') {
      const library = await import('./pdf.mjs');
      library.GlobalWorkerOptions.workerSrc = './pdf.worker.mjs';
      pdf = await library.getDocument({data: new Uint8Array(bytes), isEvalSupported:false, disableFontFace:true, maxImageSize:16000000, useWorkerFetch:false, enableXfa:false}).promise;
    } else {
      // Let the decoder preserve aspect ratio and apply the photo's orientation.
      const options = resizeWidth ? { resizeWidth, resizeQuality: 'high' } : {};
      image = await createImageBitmap(new Blob([bytes], {type: mediaType}), options);
    }
    await render();
  } catch { failed(); }
});
