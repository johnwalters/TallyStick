import { TestBed } from '@angular/core/testing';
import { DocumentPanel } from './document-panel';

describe('Document panel', () => {
  it('keeps drafts on a background drag and canceled Escape and hides writes in report detail', async () => {
    const fixture = TestBed.createComponent(DocumentPanel);
    const panel = fixture.componentInstance;
    fixture.componentRef.setInput('service', { list: async () => [] });
    fixture.componentRef.setInput('rows', [{ id: 'one', state: 'POSTED', amount: { minorUnits: 100n, currency:'USD' } }]);
    fixture.detectChanges();
    await fixture.whenStable();
    const dialog = fixture.nativeElement.querySelector('dialog') as HTMLDialogElement;
    panel.url = 'https://example.org';
    dialog.dispatchEvent(new PointerEvent('pointerup'));
    dialog.click();
    expect(dialog.open).toBeTrue();
    spyOn(window,'confirm').and.returnValue(false);
    dialog.dispatchEvent(new Event('cancel', {cancelable:true}));
    expect(dialog.open).toBeTrue();
    fixture.componentRef.setInput('readOnly', true);
    fixture.detectChanges();
    expect(dialog.textContent).toContain('Go to transaction');
    expect(dialog.textContent).not.toContain('Add files');
    panel.url = '';
    panel.close();
    expect(dialog.open).toBeFalse();
  });
});
