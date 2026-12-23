import type { ChartAccount } from '../../core/domain-model/accounting.types';
import type { ReportDetailRow } from '../../core/application-interface/accounting.application';

export const titles = { C: 'Schedule C', P: 'Form 1065', G: 'Form 1125-A', E: 'Schedule E', A: 'Schedule A' };
export type Layout = keyof typeof titles;
export type Account = Pick<ChartAccount, 'id' | 'name' | 'type'>;
export interface Source {
  book: string;
  key: string;
  from: string;
  through: string;
  basis: string;
  accounts: Account[];
  detail: ReportDetailRow[];
  net: bigint;
  exceptions: number;
}
export interface Preferences {
  map: Record<string, string>;
  opening: string;
  closing: string;
}
export const empty = (): Preferences => ({ map: {}, opening: '', closing: '' });
export function cents(v: string) {
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(v)) return undefined;
  const [whole, part = ''] = v.split('.');
  return BigInt(whole) * 100n + BigInt(part.padEnd(2, '0'));
}
export interface Item {
  code: string;
  label: string;
  value: bigint;
  ids: string[];
  total?: boolean;
  manual?: boolean;
}
export interface Section {
  title: string;
  rows: Item[];
  split?: number;
}
export const costCodes = [
  'buy',
  'labor',
  'materials',
  'shipping',
  'storage',
  'agents',
  'labels',
  'cost',
  'adj',
];
const costLabels = [
  'Purchases',
  'Direct labor',
  'Materials and supplies',
  'Shipping and freight',
  'Storage',
  'Agent fees',
  'Product labels',
  'Other costs',
  'Inventory adjustment already posted',
];
export function suggest(a: Account, f: Layout): string {
  const n = a.name.toLowerCase(),
    inc = ['INCOME', 'OTHER_INCOME'].includes(a.type);
  if (f === 'A') {
    if (/vehicle registration|personal property tax/.test(n)) return '';
    if (/vehicle license fee/.test(n)) return '5c';
    if (/property tax|real estate tax/.test(n)) return '5b';
    if (/state and local income tax|state estimated tax/.test(n)) return '5a';
    if (/mortgage interest/.test(n)) return '8a';
    if (/medical|dental|prescriptions/.test(n)) return '1';
    return '';
  }
  if (f === 'E') {
    if (inc) return /rental income|rent received/.test(n) ? '3' : '';
    const rules: [RegExp, string][] = [
      [/advertis/, '5'],
      [/auto|travel/, '6'],
      [/cleaning|maintenance/, '7'],
      [/commission/, '8'],
      [/insurance/, '9'],
      [/legal|professional/, '10'],
      [/management/, '11'],
      [/mortgage interest/, '12'],
      [/interest paid/, '13'],
      [/repair/, '14'],
      [/supplies/, '15'],
      [/real estate tax|property tax/, '16'],
      [/utilities/, '17'],
      [/depreciation/, '18'],
      [/operating expenses|hoa dues|bank fee|office expenses|software/, '19'],
    ];
    return rules.find(([re]) => re.test(n))?.[1] ?? '';
  }
  if (a.type === 'COGS') {
    if (/adjust|unsold/.test(n)) return 'adj';
    if (/agent/.test(n)) return 'agents';
    if (/label/.test(n)) return 'labels';
    if (/storage/.test(n)) return 'storage';
    if (/labor/.test(n)) return 'labor';
    if (/freight|shipping|transportation/.test(n)) return 'shipping';
    if (/supplies|material/.test(n)) return 'materials';
    if (/^(cost of goods sold|purchases|cogs)$/.test(n)) return 'buy';
    return '';
  }
  if (f === 'G') return 'skip';
  const c = f === 'C';
  if (
    /uncategorized|income tax|taxes paid -|fines|penalties|charit|tax exempt|sale of an asset|investment|interest earned|interest income/.test(
      n,
    )
  )
    return '';
  if (inc) {
    if (/refund|return|discount/.test(n) && !n.includes('shipping')) return c ? '2' : '1b';
    return a.type === 'INCOME' ? (c ? '1' : '1a') : c ? '6' : '7';
  }
  const rules: [RegExp, string, string][] = [
    [/advertis/, '8', '21'],
    [/vehicle expenses/, '9', '21'],
    [/commission/, '10', '21'],
    [/contract labor/, '11', '21'],
    [/depreciation/, '13', '16a'],
    [/retirement/, '19', '18'],
    [/employee benefit/, '14', '19'],
    [/insurance/, '15', '21'],
    [/mortgage interest/, '16a', '15'],
    [/interest paid/, '16b', '15'],
    [/legal|accounting/, '17', '21'],
    [/software|office/, '18', '21'],
    [/equipment rental/, '20a', '13'],
    [/^rent\b/, '20b', '13'],
    [/repair/, '21', '11'],
    [/^supplies/, '22', '21'],
    [/property tax|payroll tax|business license/, '23', '14'],
    [/travel/, '24a', '21'],
    [/meal/, '24b', '21'],
    [/utilities/, '25', '21'],
    [/wages/, '26', '9'],
    [/payments to partners/, '', ''],
    [/bad debt/, '', '12'],
    [/amazon selling|general business|operating expense|label|amortization/, '27b', '21'],
  ];
  return rules.find(([re]) => re.test(n))?.[c ? 1 : 2] ?? '';
}
const descriptions = {
  C: '1 Gross receipts|2 Returns and allowances|6 Other income|8 Advertising|9 Car and truck|10 Commissions and fees|11 Contract labor|12 Depletion|13 Depreciation and §179|14 Employee benefits|15 Insurance|16a Mortgage interest|16b Other interest|17 Legal and professional|18 Office expenses|19 Pension and profit sharing|20a Vehicles and equipment rent|20b Other rent|21 Repairs and maintenance|22 Supplies|23 Taxes and licenses|24a Travel|24b Meals|25 Utilities|26 Wages|27a Energy-efficient buildings|27b Other expenses|30 Business use of home',
  P: '1a Gross receipts|1b Returns and allowances|4 Partnership income|5 Net farm income|6 Form 4797 gain or loss|7 Other income|9 Salaries and wages|10 Guaranteed payments|11 Repairs and maintenance|12 Bad debts|13 Rent|14 Taxes and licenses|15 Interest|16a Depreciation excluding COGS|17 Depletion|18 Retirement plans|19 Employee benefits|20 Energy-efficient buildings|21 Other deductions',
  E: '3 Rents received|4 Royalties|5 Advertising|6 Auto and travel|7 Cleaning and maintenance|8 Commissions|9 Insurance|10 Legal and professional|11 Management fees|12 Mortgage interest|13 Other interest|14 Repairs|15 Supplies|16 Taxes|17 Utilities|18 Depreciation|19 Other expenses',
  A: '1 Medical and dental|5a State and local income or sales taxes|5b Real estate taxes|5c Value-based personal property tax|6 Other taxes|8a Mortgage interest on Form 1098|8b Other home mortgage interest|8c Points|8d Mortgage insurance|9 Investment interest|11 Cash gifts|12 Noncash gifts|14 Gift carryover|16 Casualty and theft|17z Other itemized deductions (combined)',
  G: '',
};
export function worksheet(src: Source, f: Layout, pref: Preferences) {
  const c = f === 'C',
    business = c || f === 'P' || f === 'G';
  const options = descriptions[f]
    .split('|')
    .filter(Boolean)
    .map((s) => ({ code: s.split(' ')[0], label: s.slice(s.indexOf(' ') + 1) }));
  if (f === 'P' || f === 'G') options.push({ code: '263a', label: 'COGS · Additional §263A costs' });
  if (business) costCodes.forEach((code, i) => options.push({ code, label: 'COGS · ' + costLabels[i] }));
  options.push({ code: 'skip', label: 'Outside this worksheet' });
  const values = new Map<string, bigint>();
  for (const r of src.detail)
    values.set(r.chartAccountId, (values.get(r.chartAccountId) ?? 0n) + r.reportContributionMinor);
  const entries = src.accounts.map((a) => {
    const guess = suggest(a, f),
      selected = pref.map[a.id] ?? guess;
    const code = options.some((o) => o.code === selected) ? selected : '';
    return { ...a, code, guess, active: values.has(a.id), value: values.get(a.id) ?? 0n };
  });
  const sections: Section[] = [];
  function section(title: string, rows: Item[], split?: number) {
    sections.push({ title, rows, split });
  }
  function sum(code: string, label: string, items: Item[]): Item {
    return {
      code,
      label,
      total: true,
      value: items.reduce((s, x) => s + x.value, 0n),
      ids: items.flatMap((x) => x.ids),
    };
  }
  const opposite = (x: Item) => ({ ...x, value: -x.value });
  const item = (code: string, label: string, value: bigint, ids: string[] = []): Item => ({
    code,
    label,
    value,
    ids,
  });
  const accounts = (code: string, sign = 1n) =>
    entries.filter((a) => a.active && a.code === code).map((a) => item('', a.name, a.value * sign, [a.id]));
  function line(code: string, sign = -1n): Item {
    const label = options.find((o) => o.code === code)?.label ?? code;
    return { ...sum(code, label, accounts(code, sign)), total: false };
  }
  const seq = (start: number, end: number) =>
    Array.from({ length: end - start + 1 }, (_, i) => line(String(start + i)));
  const number = (i: number) => String(c ? i + 34 : i);
  const both = cents(pref.opening) !== undefined && cents(pref.closing) !== undefined;
  const opening = both ? cents(pref.opening) : undefined,
    closing = both ? cents(pref.closing) : undefined;
  const inv = (i: number, label: string, v?: bigint) => ({ ...item(number(i), label, v ?? 0n), manual: true });
  const costs = costCodes.slice(3, 8).map((key, i) => ({ ...line(key), code: '', label: costLabels[i + 3] }));
  const other = sum(c ? '39' : '5', 'Other costs · see statement', costs);
  const purchases = { ...line('buy'), code: number(2), label: 'Purchases' };
  const materials = { ...line('materials'), code: c ? '38' : '2', label: 'Materials and supplies' };
  const before = [
    inv(1, 'Beginning inventory', opening),
    c ? purchases : sum('2', 'Purchases including materials', [purchases, materials]),
    { ...line('labor'), code: number(3), label: 'Cost of labor' },
    c ? materials : { ...line('263a'), code: '4', label: 'Additional §263A costs' },
    other,
  ];
  const avail = sum(number(6), 'Goods available', before);
  const end = inv(7, 'Ending inventory', closing);
  const adjustment = { ...line('adj'), code: '', label: 'Posted inventory adjustment' };
  const manual = opening !== undefined && closing !== undefined;
  const useAdjustment = !manual && adjustment.ids.length > 0;
  const cost = sum(c ? '42' : '8', 'Cost of goods sold', [
    avail,
    opposite(end),
    ...(useAdjustment ? [adjustment] : []),
  ]);
  const warnings: string[] = [];
  if (business) {
    if (!manual)
      warnings.push(
        'Inventory balances incomplete. Both balances count as zero until complete. Use both balances to replace any posted inventory adjustment.',
      );
    if (manual && adjustment.ids.length)
      warnings.push('Both balances supplied. Posted inventory adjustment is replaced in this worksheet only.');
  }
  let result: Item;
  if (c) {
    const sales = sum('3', 'Net sales', [line('1', 1n), opposite(line('2'))]);
    const gross = sum('5', 'Gross profit', [sales, opposite(cost)]);
    const income = sum('7', 'Gross income', [gross, line('6', 1n)]);
    section('Part I   ·   Income', [
      line('1', 1n),
      line('2'),
      sales,
      { ...cost, code: '4' },
      gross,
      line('6', 1n),
      income,
    ]);
    const expenses = [
      ...seq(8, 15),
      line('16a'),
      line('16b'),
      ...seq(17, 19),
      line('20a'),
      line('20b'),
      ...seq(21, 23),
      line('24a'),
      line('24b'),
      line('25'),
      line('26'),
      line('27a'),
      line('27b'),
    ];
    section('Part II   ·   Expenses', expenses, 11);
    const total = sum('28', 'Total expenses before home use', expenses);
    const net = sum('29', 'Tentative profit or loss', [income, opposite(total)]);
    result = sum('31', 'Net profit or loss', [net, opposite(line('30'))]);
    section('Operating result', [total, net, line('30'), result]);
  } else if (f === 'P') {
    const sales = sum('1c', 'Net receipts', [line('1a', 1n), opposite(line('1b'))]);
    const gross = sum('3', 'Gross profit', [sales, opposite(cost)]);
    const extra = ['4', '5', '6', '7'].map((k) => line(k, 1n));
    const income = sum('8', 'Total income', [gross, ...extra]);
    section('Income', [line('1a', 1n), line('1b'), sales, { ...cost, code: '2' }, gross, ...extra, income]);
    const expenses = [...seq(9, 15), line('16a'), ...seq(17, 21)];
    const total = sum('22', 'Total deductions', expenses);
    result = sum('23', 'Ordinary business income or loss', [income, opposite(total)]);
    section('Deductions', [...expenses, total, result]);
  } else if (f === 'E') {
    const income = [line('3', 1n), line('4', 1n)],
      expenses = seq(5, 19);
    const total = sum('20', 'Total expenses', expenses);
    result = sum('21', 'Rental income or loss before limitations', [...income, opposite(total)]);
    section('Part I   ·   Income', income);
    section('Expenses', [...expenses, total, result]);
  } else if (f === 'A') {
    const taxes = ['5a', '5b', '5c'].map((k) => line(k)),
      interest = ['8a', '8b', '8c', '8d'].map((k) => line(k)),
      gifts = [...seq(11, 12), line('14')];
    section('Medical and dental', [line('1')]);
    section('Taxes paid', [...taxes, sum('5d', 'State and local taxes before limits', taxes), line('6')]);
    section('Interest paid', [...interest, sum('8e', 'Home interest and points', interest), line('9')]);
    section('Gifts and other expenses', [
      ...gifts,
      sum('', 'Gifts before limits', gifts),
      line('16'),
      line('17z'),
    ]);
    result = sum(
      '',
      'Potential deductions before limits',
      options.slice(0, -1).map((o) => line(o.code)),
    );
    section('Review before filing', [result]);
    warnings.push(
      'Confirm the value-based vehicle fee, medical threshold, SALT cap and other limits separately.',
    );
  } else result = cost;
  if (business) {
    section(c ? 'Part III   ·   Cost of goods sold' : 'Form 1125-A   ·   Cost of goods sold', [
      ...before,
      avail,
      end,
      ...(useAdjustment ? [adjustment] : []),
      cost,
    ]);
    section('Other costs   ·   Supporting statement', [...costs.filter((x) => x.ids.length), other]);
    for (const [i, key] of costCodes.slice(3, 8).entries())
      if (costs[i].ids.length) section(costs[i].label, [...accounts(key, -1n), sum('', 'Total', [costs[i]])]);
  }
  const misc = { C: '27b', P: '21', E: '19', A: '17z', G: '' }[f];
  if (misc)
    section(c ? 'Part V   ·   Other expenses' : line(misc).label + '   ·   Supporting statement', [
      ...accounts(misc, -1n),
      sum(c ? '48' : misc, 'Total', [line(misc)]),
    ]);
  const unmapped = accounts(''),
    outside = accounts('skip');
  if (unmapped.length)
    warnings.push(unmapped.length + ' unmapped accounts with activity. Review before using totals.');
  if (src.exceptions) warnings.push(src.exceptions + ' P/L exceptions. Only posted entries are included.');
  if (src.from.slice(0, 4) !== src.through.slice(0, 4))
    warnings.push('This date range spans multiple tax years.');
  const recon = [
    {
      ...result,
      code: '',
      label: 'Worksheet contribution',
      value: f === 'G' || f === 'A' ? -result.value : result.value,
    },
  ];
  if (business && manual)
    recon.push(
      item(
        '',
        'Reverse inventory change and restore posted adjustment',
        opening - closing - adjustment.value,
        adjustment.ids,
      ),
    );
  recon.push(sum('', 'Outside worksheet', outside), sum('', 'Unmapped', unmapped));
  const check = sum('', 'Reconstructed P/L', recon);
  const difference = check.value - src.net;
  if (difference !== 0n) warnings.push('Reconciliation difference. Check the selected basis and accounts.');
  if (unmapped.length) section('Unmapped   ·   Signed P/L impact', unmapped);
  if (outside.length && f !== 'G') section('Outside worksheet   ·   Signed P/L impact', outside);
  section('Reconciliation   ·   Signed P/L impact', [
    ...recon,
    check,
    item('', 'Selected P/L', src.net),
    { ...item('', 'Difference', difference), total: true },
  ]);
  return { sections, options, entries, warnings, result, difference, business };
}
