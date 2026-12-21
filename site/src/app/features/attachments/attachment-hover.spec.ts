import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { AttachmentHover, previewBounds } from './attachment-hover';

describe('Paperclip preview', () => {
  it('fits beside the button without covering it at corners, edges and center', () => {
    for (const x of [0, 420, 840]) for (const y of [0, 300, 600]) {
      const rect = new DOMRect(x,y,60,40);
      const {left,top,w,h} = previewBounds(rect,900,640)!;
      expect(left >= 0 && top >= 0 && left+w <= 900 && top+h <= 640).toBeTrue();
      expect(left >= rect.right || left+w <= rect.left || top >= rect.bottom || top+h <= rect.top).toBeTrue();
    }
  });

  it('skips web links and spreadsheets, cancels stale previews and hides on scroll', fakeAsync(() => {
    const fixture = TestBed.createComponent(AttachmentHover);
    const hover = fixture.componentInstance;
    const event = { currentTarget: fixture.nativeElement } as Event;
    let finish!: (value: string) => void;
    const thumbnail = jasmine.createSpy().and.callFake(() => new Promise<string>(resolve => finish = resolve));
    const service = { thumbnail, list: async () => [
      { document: { provider: 'web', mediaType: 'image/png' } },
      { document: { provider: 'file', mediaType: 'application/spreadsheet' } },
      { document: { provider: 'managed', mediaType: 'image/jpeg', id: 'photo', originalName: 'bill.jpg' } }
    ] } as any;
    hover.start(event, service, 'one');
    hover.hide();
    tick(350);
    expect(thumbnail).not.toHaveBeenCalled();
    hover.start(event, service, 'two');
    tick(350);
    expect(thumbnail).toHaveBeenCalledOnceWith('photo');
    hover.hide();
    finish('late');
    tick();
    expect(hover.image).toBe('');
    hover.start(event, service, 'three');
    tick(350);
    finish('image');
    tick();
    expect(hover.image).toBe('image');
    document.dispatchEvent(new Event('scroll'));
    expect(hover.bounds).toBeUndefined();
  }));
});
