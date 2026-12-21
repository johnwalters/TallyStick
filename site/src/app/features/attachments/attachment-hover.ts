import { Component, HostListener, OnDestroy } from '@angular/core';
import type { AttachmentCommands } from '../../core/application-interface/attachments';

export function previewBounds(rect: DOMRect, width: number, height: number) {
  const gap = 12;
  const candidates = [
    { x: rect.right + gap, y: gap, w: width - rect.right - 2 * gap, h: height - 2 * gap },
    { x: gap, y: gap, w: rect.left - 2 * gap, h: height - 2 * gap },
    { x: gap, y: rect.bottom + gap, w: width - 2 * gap, h: height - rect.bottom - 2 * gap },
    { x: gap, y: gap, w: width - 2 * gap, h: rect.top - 2 * gap },
  ];
  const size = (area: typeof candidates[number]) => Math.min(560, area.w) * Math.min(680, area.h);
  const best = candidates.sort((a,b) => size(b) - size(a))[0];
  const w = Math.min(560, best.w), h = Math.min(680, best.h);
  if (w < 120 || h < 120) return undefined;
  const left = Math.max(best.x, Math.min(best.x + best.w - w, rect.left + (rect.width - w) / 2));
  const top = Math.max(best.y, Math.min(best.y + best.h - h, rect.top + (rect.height - h) / 2));
  return { left, top, w, h };
}

@Component({
  selector: 'app-attachment-hover', standalone: true,
  template: `
    @if (bounds; as box) {
      <aside role="tooltip" [style.left.px]="box.left" [style.top.px]="box.top"
             [style.width.px]="box.w" [style.max-height.px]="box.h">
        <strong>{{ name }}</strong>
        @if (image) { <img [src]="image" alt="" [style.max-height.px]="box.h - 90"> }
        <span>{{ message }}</span>
      </aside>
    }`,
  styles: [`
    aside { position:fixed; z-index:1000; pointer-events:none; box-sizing:border-box; overflow:hidden;
      display:grid; gap:8px; background:white; border:1px solid #cbdad2; border-radius:14px;
      padding:14px; box-shadow:0 8px 35px #122e2933; font:13px/18px system-ui; color:#163630; }
    strong { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
    img { display:block; width:100%; min-width:0; object-fit:contain; }
    span { color:#556c65; }
  `]
})
export class AttachmentHover implements OnDestroy {
  bounds?: ReturnType<typeof previewBounds>;
  image = '';
  name = '';
  message = '';
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private readonly onScroll = () => this.hide();

  start(event: Event, service: AttachmentCommands, id: string) {
    this.hide();
    document.addEventListener('scroll', this.onScroll, true);
    const button = event.currentTarget as HTMLElement;
    const generation = this.generation;
    this.timer = setTimeout(async () => {
      if (!button.isConnected) return;
      const bounds = previewBounds(button.getBoundingClientRect(), innerWidth, innerHeight);
      if (!bounds) return;
      try {
        const entries = await service.list([id]);
        if (generation !== this.generation) return;
        const entry = entries.find(({ document }) => document.provider !== 'web' &&
          ['application/pdf','image/jpeg','image/png'].includes(document.mediaType));
        if (!entry) return;
        this.bounds = bounds;
        this.name = entry.document.originalName;
        this.message = 'Loading preview…';
        const image = await service.thumbnail(entry.document.id);
        if (generation !== this.generation) return;
        if (!button.isConnected) return this.hide();
        this.image = image;
        this.message = (entry.document.mediaType === 'application/pdf' ? 'Page 1 · ' : '') +
          'Click the paperclip to manage ' + (entries.length === 1 ? 'this attachment' : entries.length + ' attachments');
      } catch {
        if (generation === this.generation) this.message = 'Preview unavailable. Click the paperclip to review the attachment.';
      }
    }, 300);
  }

  @HostListener('window:resize')
  @HostListener('window:blur')
  @HostListener('document:keydown.escape')
  hide() {
    document.removeEventListener('scroll', this.onScroll, true);
    clearTimeout(this.timer);
    this.generation++;
    this.bounds = undefined;
    this.image = '';
  }

  ngOnDestroy() { this.hide(); }
}
