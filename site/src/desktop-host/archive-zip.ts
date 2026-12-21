import { createHash } from 'node:crypto';
import { createWriteStream, promises as fs } from 'node:fs';
import { join, dirname } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { PassThrough, Transform } from 'node:stream';
import { crc32 } from 'node:zlib';
import { openPromise } from 'yauzl';
import { ZipFile } from 'yazl';
import { ARCHIVE_FORMAT as format, ArchiveManifest } from '../shared/attachments';

export type Progress = { signal?: AbortSignal; report?: (message: string) => void };
export const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
type Inventory = ArchiveManifest['files'];

function limit(name: string) {
  if (name === format.database) return 512 * 1024 ** 2;
  if (name === format.manifest || name === format.index) return 16 * 1024 ** 2;
  if (/^Attachments\/[a-f0-9-]{36}\/[1-9]\d{3}\/[a-f0-9-]{36}\.[a-z0-9]{1,12}$/.test(name)) return format.maxFileBytes;
  throw new Error('Unexpected or unsafe archive path.');
}

export async function pack(folder: string, target: string, manifest: ArchiveManifest, progress: Progress) {
  const zip = new ZipFile();
  const output = zip.outputStream as unknown as PassThrough;
  zip.on('error', error => output.destroy(error));
  const json = Buffer.from(JSON.stringify(manifest, null, 2));
  if (manifest.files.length + 1 > format.maxEntries || json.length > limit(format.manifest) ||
      manifest.files.reduce((sum, f) => sum + f.byteCount, json.length) > format.maxExpandedBytes) {
    throw new Error('Archive exceeds the allowed file count or size.');
  }
  zip.addBuffer(json, format.manifest, { compress: false });
  for (const item of manifest.files) {
    if (item.byteCount > limit(item.relativePath)) throw new Error('Archive entry too large.');
    zip.addFile(join(folder, item.relativePath), item.relativePath, { compress: false });
  }
  zip.end();
  await pipeline(zip.outputStream, createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal: progress.signal });
}

// Read only into a newly allocated private directory. Never trust ZIP paths,
// permissions, declared lengths or the supplied inventory.
export async function unpack(source: string, folder: string, progress: Progress, sharingFiles?: ReadonlyMap<string,number>) {
  const zip = await openPromise(source, { strictFileNames: true, autoClose: false });
  const seen = new Set<string>();
  const files: Inventory = [];
  let expanded = 0;
  try {
    if (zip.entryCount > format.maxEntries) throw new Error('Too many archive entries.');
    for await (const entry of zip.eachEntry()) {
      progress.signal?.throwIfAborted();
      const name = entry.fileName;
      const type = (entry.externalFileAttributes >>> 16) & 0o170000;
      const max = sharingFiles ? sharingFiles.get(name) : limit(name);
      if (max === undefined) throw Error('Unexpected export file.');
      if (seen.has(name.toLowerCase()) || entry.isEncrypted() || (type && type !== 0o100000) ||
          !Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize > max ||
          expanded + entry.uncompressedSize > format.maxExpandedBytes) throw new Error('Unsafe or oversized archive entry.');
      seen.add(name.toLowerCase());
      const header = await zip.readLocalFileHeaderPromise(entry);
      if (!header.fileName.equals(Buffer.from(name)) || header.compressionMethod !== entry.compressionMethod) {
        throw new Error('Inconsistent archive headers.');
      }
      const target = join(folder, name);
      await fs.mkdir(dirname(target), { recursive: true, mode: 0o700 });
      const hash = createHash('sha256');
      let byteCount = 0, crc = 0;
      await pipeline(await zip.openReadStreamPromise(entry) as unknown as NodeJS.ReadableStream, new Transform({
        transform(chunk: Buffer, _, done) {
          byteCount += chunk.length;
          expanded += chunk.length;
          if (byteCount > entry.uncompressedSize || expanded > format.maxExpandedBytes) return done(new Error('Archive expansion limit exceeded.'));
          hash.update(chunk);
          crc = crc32(chunk, crc);
          done(null, chunk);
        },
      }) as unknown as NodeJS.ReadWriteStream, createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal: progress.signal });
      if (crc !== entry.crc32 || byteCount !== entry.uncompressedSize) throw new Error('Archive data is damaged.');
      if (name !== format.manifest) files.push({ relativePath: name, byteCount, sha256: hash.digest('hex') });
      progress.report?.('Verifying file ' + seen.size + ' of ' + zip.entryCount);
    }
    if (seen.size !== zip.entryCount || (sharingFiles ? seen.size !== sharingFiles.size : !seen.has(format.manifest))) throw new Error('Incomplete archive.');
    return files;
  } finally { zip.close(); }
}
