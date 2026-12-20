import type { AttachmentProvider } from '../app/core/application-interface/attachments';
import { download } from './archive-collection';

export class ManagedAttachmentProvider implements AttachmentProvider {
  readonly kind = 'managed';
  constructor(private readonly locate: () => Promise<string>) {}
  resolve() { return this.locate(); }
}

export class FileAttachmentProvider implements AttachmentProvider {
  readonly kind = 'file';
  constructor(private readonly location: string) {}
  async resolve() { return this.location; }
}

export class WebAttachmentProvider implements AttachmentProvider {
  readonly kind = 'web';
  constructor(private readonly location: string) {}
  resolve(folder: string, signal?: AbortSignal) { return download(this.location, folder, signal); }
}
