import type { SqlJsStatic } from 'sql.js';
import { personalTemplate, PersonalBook, validateBook } from '../../../shared/personal';
import { seedDefaultCashFlowClassification } from '../domain-model/cash-flow-classification';
import { migrateDatabase } from './migrate-database';

export function personalDatabase(sql: SqlJsStatic, input: PersonalBook) {
  validateBook(input);
  const db = new sql.Database();
  try {
    migrateDatabase(db);
    const id = crypto.randomUUID(),
      source = crypto.randomUUID(),
      name = input.name.trim();
    const time = new Date().toISOString();
    db.run(
      "INSERT INTO company(id,name,currency,fiscal_year_start_month,accounting_basis,active_tax_year) VALUES (?,?,'USD',1,'CASH',?)",
      [id, name, input.year],
    );
    db.run(
      'INSERT INTO company_profile(company_id,legal_name,display_name,created_at,modified_at) VALUES (?,?,?,?,?)',
      [id, name, name, time, time],
    );
    db.run(
      `INSERT INTO financial_account(id,type,name,institution_or_entity,opening_balance_minor,opening_balance_date,
      account_type,detail_type,classification_status,import_enabled,supported_source_kinds_json,opening_balance_source,description)
      VALUES (?,'ENTITY',?,?,'0',?,'OTHER_CURRENT_ASSET','Clearing account','CONFIRMED',1,'["CSV","EXCEL"]','DERIVED_EQUITY',?)`,
      [
        source,
        personalTemplate.source,
        name,
        input.year + '-01-01',
        'Recorded activity across years. No bank reconciliation required.',
      ],
    );
    const financial = seedDefaultCashFlowClassification({
      accountRole: 'FINANCIAL_SOURCE',
      accountType: 'OTHER_CURRENT_ASSET',
      detailType: 'Clearing account',
    });
    if (!financial.ok || !financial.value.cashRole) throw Error('Unable to classify the source.');
    const f = financial.value;
    db.run('INSERT INTO financial_account_cash_flow_classification VALUES (?,?,?,?,?,?,NULL)', [
      source,
      f.cashRole!,
      f.treatment,
      f.status,
      f.source,
      f.rationale,
    ]);
    input.categories.forEach((category, index) => {
      const key = crypto.randomUUID();
      const detailType = /insurance/i.test(category) ? 'Insurance' : 'Other business expenses';
      const classification = seedDefaultCashFlowClassification({
        accountRole: 'CHART',
        accountType: 'EXPENSE',
        detailType,
      });
      if (!classification.ok) throw Error(classification.error.message);
      const c = classification.value;
      db.run(
        "INSERT INTO chart_account(id,name,type,account_type,detail_type,display_order,archived,locked) VALUES (?,?,'EXPENSE','EXPENSE',?,?,0,0)",
        [key, category.trim(), detailType, index],
      );
      db.run('INSERT INTO chart_account_cash_flow_classification VALUES (?,?,?,?,?,NULL)', [
        key,
        c.treatment,
        c.status,
        c.source,
        c.rationale,
      ]);
    });
    db.run(
      "INSERT INTO audit_event(id,timestamp_utc,operation,entity_type,entity_id,reason) VALUES (?,?,'CREATE_FROM_TEMPLATE','Company',?,?)",
      [crypto.randomUUID(), time, id, 'Personal Expenses v' + personalTemplate.version],
    );
    return db.export();
  } finally {
    db.close();
  }
}
