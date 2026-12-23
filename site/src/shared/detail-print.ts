export interface DetailPrint {
  book: string;
  start: string;
  end: string;
  basis: string;
  scope: string;
  rows: {
    transactionId: string;
    categoryId: string;
    category: string;
    account: string;
    date: string;
    description: string;
    payee: string;
    memo: string;
    cents: string;
  }[];
}
