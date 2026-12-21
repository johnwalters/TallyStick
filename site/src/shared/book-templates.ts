import { CHART_ACCOUNT_TYPES, type ChartAccountKind } from '../app/core/domain-model/accounting.types';

export const templates = {
  business: {
    label: 'Business',
    description: 'Track sales, costs, expenses and the assets and debts of your business.',
  },
  rental: {
    label: 'Income Property',
    description:
      'Track rent, property expenses and mortgage payments. Use Depreciation Adjustments for separate entries.',
  },
  personal: {
    label: 'Personal Expenses',
    description: 'Record payments and refunds across years without reconciling a bank balance.',
  },
  blank: {
    label: 'Blank',
    description: 'Start without accounts or categories. Add them here or later in Transactions and Chart of Accounts.',
  },
};
export type Template = keyof typeof templates;
export const sourceTypes = ['Checking', 'Savings', 'Credit Card', 'Clearing account'] as const;
export interface StarterSource {
  name: string;
  kind: (typeof sourceTypes)[number];
}
export interface StarterCategory {
  name: string;
  accountType: ChartAccountKind;
  detailType: string;
}
export interface NewBookInput {
  template: Template;
  name: string;
  year: number;
  sources: StarterSource[];
  categories: StarterCategory[];
}
const personalTemplate = {
  source: 'Personal Expenses',
  groups: [
    {
      name: 'Home',
      categories: ['Property Taxes', 'Homeowners Insurance', 'Mortgage Payments', 'Home Improvements', 'Home Repairs'],
    },
    { name: 'Vehicles', categories: ['Vehicle Registration', 'Auto Insurance'] },
    { name: 'Health', categories: ['Medical', 'Dental', 'Prescriptions', 'Health Insurance'] },
    { name: 'Giving', categories: ['Charitable Contributions'] },
    { name: 'Payments to government', categories: ['Federal Estimated Tax Payments', 'State Estimated Tax Payments'] },
    { name: 'Other', categories: ['Other Personal Expenses'] },
  ],
};

export function starterBook(template: Template, year: number): NewBookInput {
  const book: NewBookInput = {
    template,
    year,
    name: template === 'blank' ? '' : templates[template].label,
    sources: [],
    categories: [],
  };
  const add = (accountType: ChartAccountKind, detailType: string, ...names: string[]) => {
    for (const name of names) book.categories.push({ name, accountType, detailType });
  };
  if (template === 'blank') return book;
  if (template === 'personal') {
    book.sources.push({ name: personalTemplate.source, kind: 'Clearing account' });
    for (const group of personalTemplate.groups)
      for (const name of group.categories)
        add('EXPENSE', /insurance/i.test(name) ? 'Insurance' : 'Other business expenses', name);
    return book;
  }
  if (template === 'rental') {
    book.sources.push(
      { name: 'Checking', kind: 'Checking' },
      { name: 'Depreciation Adjustments', kind: 'Clearing account' },
    );
    add('INCOME', 'Other primary income', 'Rental Income');
    add(
      'EXPENSE',
      'Other business expenses',
      'Auto and Travel',
      'Cleaning and Maintenance',
      'Commissions',
      'Management Fees',
      'Repairs',
      'Real Estate Taxes',
      'HOA Dues',
      'Operating Expenses',
    );
    add('EXPENSE', 'Interest paid', 'Mortgage Interest');
    add(
      'FIXED_ASSET',
      'Other fixed assets',
      'Land',
      'Rental Building',
      'Capital Improvements',
      'Appliances and Furniture',
    );
    add('OTHER_CURRENT_ASSET', 'Prepaid expenses', 'Mortgage Escrow');
    add('LONG_TERM_LIABILITY', 'Notes payable', 'Mortgage Principal');
    add('OTHER_CURRENT_LIABILITY', 'Other current liabilities', 'Refundable Security Deposits');
  } else {
    book.sources.push({ name: 'Business Checking', kind: 'Checking' });
    add('INCOME', 'Sales of product income', 'Sales');
    add('INCOME', 'Service income', 'Service Income');
    add('COGS', 'Supplies and materials', 'Cost of Goods Sold');
    add('COGS', 'Shipping, freight and delivery', 'Freight and Shipping');
    add(
      'EXPENSE',
      'Other business expenses',
      'Rent',
      'Repairs and Maintenance',
      'Travel',
      'Meals',
      'Wages',
      'Other Business Expenses',
    );
    add('ACCOUNTS_RECEIVABLE', 'Accounts receivable', 'Accounts Receivable');
    add('OTHER_CURRENT_ASSET', 'Inventory', 'Inventory');
    add('FIXED_ASSET', 'Machinery and equipment', 'Equipment');
    add('ACCOUNTS_PAYABLE', 'Accounts payable', 'Accounts Payable');
    add('OTHER_CURRENT_LIABILITY', 'Sales tax payable', 'Sales Tax Payable');
    add('LONG_TERM_LIABILITY', 'Notes payable', 'Loans Payable');
  }
  add('OTHER_INCOME', 'Interest earned', 'Interest Income');
  add('OTHER_INCOME', 'Other miscellaneous income', 'Other Income');
  add('EXPENSE', 'Advertising', 'Advertising and Marketing');
  add('EXPENSE', 'Bank charges', 'Bank Fees');
  add('EXPENSE', 'Insurance', 'Insurance');
  add('EXPENSE', 'Interest paid', 'Interest Paid');
  add('EXPENSE', 'Office expenses', 'Office Expenses', 'Software and apps');
  add('EXPENSE', 'Other business expenses', 'Legal and Professional Fees', 'Supplies', 'Utilities');
  add('OTHER_EXPENSE', 'Depreciation', 'Depreciation');
  add('EQUITY', 'Owner equity', 'Owner Contributions');
  add('EQUITY', 'Owner draw', "Owner's Draw");
  return book;
}

export function validateBook(input: NewBookInput) {
  if (!Object.hasOwn(templates, input.template)) throw Error('Choose a template.');
  if (!input.name.trim() || input.name.length > 120) throw Error('Enter a book name up to 120 characters.');
  if (!Number.isInteger(input.year) || input.year < 1000 || input.year > 9999) throw Error('Enter a four-digit year.');
  const names = new Set<string>();
  for (const account of [...input.sources, ...input.categories]) {
    const name = account.name.trim().toLowerCase();
    if (!name || name.length > 120 || name.includes(':'))
      throw Error('Use names of 1 to 120 characters without colons. Remove any blank rows.');
    if (names.has(name))
      throw Error('Use a different name for each account. “' + account.name.trim() + '” appears twice.');
    names.add(name);
  }
  for (const source of input.sources)
    if (!sourceTypes.includes(source.kind)) throw Error('Choose a valid source account type.');
  for (const category of input.categories) {
    const type = CHART_ACCOUNT_TYPES.find((t) => t.value === category.accountType);
    if (!type?.detailTypes.includes(category.detailType))
      throw Error('Choose a valid detail type for ' + category.name + '.');
  }
}
