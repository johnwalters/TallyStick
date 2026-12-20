import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import { createWriteStream } from 'node:fs';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import ipaddr from 'ipaddr.js';
import { ARCHIVE_FORMAT, AttachmentDocument } from '../shared/attachments';
import type { Progress } from './archive-zip';

export interface ArchiveOptions extends Progress {
  approve?: (document: AttachmentDocument) => Promise<boolean>;
  failed?: (document: AttachmentDocument) => Promise<'retry' | 'retain' | 'cancel'>;
}

export function publicAddress(address: string) {
  const ip = ipaddr.parse(address);
  return ip.range() === 'unicast' && (ip.kind() === 'ipv4' || /^[23]/.test(ip.toNormalizedString()));
}

// Only explicitly approved HTTPS downloads. Pin a public address, preserving TLS
// hostname validation. Ignore ambient proxy, cookies and credentials. No redirects.
export async function download(url: string, folder: string, signal?: AbortSignal) {
  const target = new URL(url);
  if (target.protocol !== 'https:' || target.username || target.password || target.port ||
      ipaddr.isValid(target.hostname.replace(/^\[|\]$/g, ''))) throw new Error('Choose a public HTTPS document URL.');
  const deadline = AbortSignal.timeout(20000);
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
    get(target, {
      agent: false, signal: stop, family: 4,
      lookup(host, _, callback) {
        lookup(host, { all: true, family: 4 }).then(records => {
          if (!records.length || records.some(r => !publicAddress(r.address))) return callback(new Error('Private destination.'), '', 0);
          callback(null, records[0].address, records[0].family);
        }).catch(error => callback(error, '', 0));
      },
    }, resolve).on('error', reject);
  });
  const types: Record<string, string> = {
    'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  };
  const extension = types[response.headers['content-type']?.split(';')[0] ?? ''];
  if (response.statusCode !== 200 || typeof extension !== 'string') {
    response.destroy();
    throw new Error('Choose a direct document link.');
  }
  let size = 0;
  const file = join(folder, randomUUID() + '.' + extension);
  await pipeline(response as unknown as NodeJS.ReadableStream, new Transform({
    transform(chunk, _, done) {
      size += chunk.length;
      if (size > ARCHIVE_FORMAT.maxFileBytes) return done(new Error('Download exceeds 50 MiB.'));
      done(null, chunk);
    },
  }) as unknown as NodeJS.ReadWriteStream, createWriteStream(file, { flags: 'wx', mode: 0o600 }), { signal: stop });
  return file;
}
