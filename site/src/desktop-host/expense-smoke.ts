import type { BrowserWindow } from 'electron';

// Run only with the isolated smoke profile and a synthetic PDF.
export async function expenseSmoke(window: BrowserWindow) {
  await window.webContents.executeJavaScript(
    '(' +
      (async () => {
        const wait = () => new Promise((resolve) => setTimeout(resolve, 80));
        const button = (label: string) =>
          Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === label);
        const until = async (condition: () => unknown, task: string) => {
          for (let i = 0; i < 80; i++) {
            await wait();
            if (condition()) return;
          }
          throw Error(
            'Expense smoke failed at ' + task + ' ' + document.querySelector('dialog [role=alert]')?.textContent,
          );
        };
        await until(() => button('Add transaction'), 'startup');
        button('Database')!.click();
        await until(() => button('New database'), 'database view');
        button('New database')!.click();
        const picker = () => document.querySelector<HTMLSelectElement>('app-new-book select');
        await until(() => picker(), 'template selection');
        for (const [key, expected] of [
          ['rental', 'Rental Income'],
          ['business', 'Sales'],
          ['blank', ''],
          ['personal', 'Property Taxes'],
        ]) {
          picker()!.value = key;
          picker()!.dispatchEvent(new Event('change', { bubbles: true }));
          await until(
            () =>
              (document.querySelector<HTMLInputElement>('app-new-book [aria-label="Category name"]')?.value ?? '') ===
              expected,
            key + ' categories',
          );
        }
        document.querySelector<HTMLButtonElement>('app-new-book footer button')!.click();
        button('Transactions')!.click();
        await until(() => button('Add transaction'), 'return to transactions');
        button('Add transaction')!.click();
        await until(() => button('Save and post'), 'manual dialog');
        const field = (label: string, value: string) => {
          const row = Array.from(document.querySelectorAll('app-manual-entry label')).find((l) =>
            l.textContent?.trim().startsWith(label),
          );
          const input = row!.querySelector<HTMLInputElement>('input,select')!;
          if (input instanceof HTMLSelectElement)
            input.value = Array.from(input.options).find((o) => o.textContent === value)!.value;
          else input.value = value;
          input.dispatchEvent(new Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
        };
        field('Source account', 'Personal Expenses');
        field('Description', 'DMV registration');
        field('Amount', '485.00');
        field('Date', '2026-02-03');
        field('Category', 'Vehicle Registration');
        button('Add files')!.click();
        await until(
          () => document.querySelector('app-manual-entry')?.textContent?.includes('notice.pdf'),
          'file choice',
        );
        button('Save and post')!.click();
        await until(() => document.querySelector('[aria-label="Attachments for DMV registration"]'), 'posting');
        button('Expense summary')!.click();
        await until(() => document.querySelector('app-expenses')?.textContent?.includes('$485.00'), 'totals');
        button('Export period')!.click();
        await until(() => button('Choose destination…'), 'export review');
        button('Choose destination…')!.click();
        await until(
          () => document.querySelector('app-expenses [role=status]')?.textContent?.includes('0 attachments omitted'),
          'sharing',
        );
      }).toString() +
      ')()',
  );
}
