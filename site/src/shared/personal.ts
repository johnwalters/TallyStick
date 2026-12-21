export const personalTemplate = {
  version: 1,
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
export interface PersonalBook {
  name: string;
  year: number;
  categories: string[];
}
export function validateBook(input: PersonalBook) {
  if (!input.name.trim() || input.name.length > 120) throw Error('Enter a book name up to 120 characters.');
  if (!Number.isInteger(input.year) || input.year < 1000 || input.year > 9999) throw Error('Enter a four-digit year.');
  const names = input.categories.map((name) => name.trim().toLowerCase());
  if (
    !names.length ||
    names.some((name) => !name || name.length > 120 || name.includes(':')) ||
    new Set(names).size !== names.length
  )
    throw Error('Use unique category names up to 120 characters without colons. Remove any blank rows.');
}
