import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { extname, normalize } from 'node:path';
import { ARCHIVE_FORMAT } from '../shared/attachments';

export class AttachmentFileError extends Error {}

async function regularFile(file: string) {
  if (normalize(file) !== file || await realpath(file) !== file || !(await lstat(file)).isFile()) {
    throw new AttachmentFileError('Select a regular file directly, without symbolic links.');
  }
}

function mediaType(extension: string, head: Buffer): string {
  const starts = (hex: string) => head.subarray(0, hex.length / 2).equals(Buffer.from(hex, 'hex'));
  if (extension === 'pdf' && starts('255044462d')) return 'application/pdf';
  if (extension === 'png' && starts('89504e470d0a1a0a')) return 'image/png';
  if (['jpg', 'jpeg'].includes(extension) && starts('ffd8ff')) return 'image/jpeg';
  if (extension === 'xlsx' && starts('504b0304')) return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  throw new AttachmentFileError('Choose a PDF, JPEG, PNG or XLSX file whose contents match its extension.');
}

// Only inspect bytes selected in the host. No decoding, launching or network requests.
export async function inspectFile(file: string, destination?: { path: string; created(): void }) {
  await regularFile(file);
  const source = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await source.stat();
    const limit = new AttachmentFileError('Choose a file of 50 MiB or less.');
    if (!before.isFile() || !before.size) throw new AttachmentFileError('Choose a non-empty document.');
    if (before.size > ARCHIVE_FORMAT.maxFileBytes) throw limit;
    const extension = extname(file).slice(1).toLowerCase();
    const head = Buffer.alloc(8);
    await source.read(head, 0, head.length, 0);
    const type = mediaType(extension, head);
    if (extension === 'xlsx') {
      // Require workbook directory entries in addition to the generic ZIP signature.
      // Never inflate untrusted workbook data or invoke an office application here.
      const tail = Buffer.alloc(Math.min(before.size, 1024 * 1024));
      await source.read(tail, 0, tail.length, before.size - tail.length);
      const end = tail.lastIndexOf(Buffer.from('504b0506', 'hex'));
      const names = new Set<string>();
      if (end >= 0 && end + 22 <= tail.length) {
        let cursor = tail.readUInt32LE(end + 16) - (before.size - tail.length);
        while (cursor >= 0 && cursor + 46 <= end && tail.readUInt32LE(cursor) === 0x02014b50) {
          const length = tail.readUInt16LE(cursor + 28);
          names.add(tail.toString('utf8', cursor + 46, cursor + 46 + length));
          cursor += 46 + length + tail.readUInt16LE(cursor + 30) + tail.readUInt16LE(cursor + 32);
        }
      }
      if (!names.has('xl/workbook.xml') || !names.has('[Content_Types].xml') || names.has('xl/vbaProject.bin')) {
        throw new AttachmentFileError('Choose a standard XLSX workbook without macros.');
      }
    }
    const hash = createHash('sha256');
    let byteCount = 0;
    const output = destination ? await open(destination.path, 'wx', 0o600) : undefined;
    try {
      destination?.created();
      const buffer = Buffer.alloc(64 * 1024);
      while (true) {
        const { bytesRead } = await source.read(buffer, 0, buffer.length, byteCount);
        if (!bytesRead) break;
        byteCount += bytesRead;
        if (byteCount > ARCHIVE_FORMAT.maxFileBytes) throw limit;
        const chunk = buffer.subarray(0, bytesRead);
        hash.update(chunk);
        if (output) await output.writeFile(chunk);
      }
      const after = await source.stat();
      if (before.size !== byteCount || after.size !== byteCount || after.mtimeMs !== before.mtimeMs) {
        throw new AttachmentFileError('The document changed during copying. Select it again.');
      }
      if (output) {
        await output.chmod(0o400);
        await output.sync();
      }
      return { byteCount, sha256: hash.digest('hex'), mediaType: type, extension };
    } finally { await output?.close(); }
  } finally { await source.close(); }
}
