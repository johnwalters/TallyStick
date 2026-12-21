import { CHART_ACCOUNT_TYPES } from '../domain-model/accounting.types';
import type { SqlJsStatic } from 'sql.js';
import { templates, NewBookInput, validateBook } from '../../../shared/book-templates';
import { seedDefaultCashFlowClassification } from '../domain-model/cash-flow-classification';
import { migrateDatabase } from './migrate-database';

export function templateDatabase(sql: SqlJsStatic, input: NewBookInput) {
  validateBook(input);
  const db = new sql.Database();
  try {
    migrateDatabase(db);
    const id = crypto.randomUUID(),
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
    for (const { kind, name: sourceName } of input.sources) {
      const source = crypto.randomUUID();
      const clearing = kind === 'Clearing account';
      const type = clearing ? 'ENTITY' : kind === 'Credit Card' ? 'CREDIT_CARD' : 'BANK';
      const accountType = clearing ? 'OTHER_CURRENT_ASSET' : type;
      db.run(
        `INSERT INTO financial_account(id,type,name,institution_or_entity,opening_balance_minor,opening_balance_date,
      account_type,detail_type,classification_status,import_enabled,supported_source_kinds_json,opening_balance_source,description)
      VALUES (?,?,?,?,'0',?,?,?,'CONFIRMED',1,?,'DERIVED_EQUITY',?)`,
        [
          source,
          type,
          sourceName.trim(),
          name,
          input.year + '-01-01',
          accountType,
          kind,
          JSON.stringify(clearing ? ['CSV', 'EXCEL'] : ['CSV', 'EXCEL', 'QBO_OFX']),
          clearing ? 'Recorded activity across years. No bank reconciliation required.' : '',
        ],
      );
      const financial = seedDefaultCashFlowClassification({
        accountRole: 'FINANCIAL_SOURCE',
        accountType,
        detailType: kind,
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
    }
    input.categories.forEach(({ name: category, accountType, detailType }, index) => {
      const key = crypto.randomUUID();
      const type = CHART_ACCOUNT_TYPES.find((t) => t.value === accountType)!.reportingType;
      const classification = seedDefaultCashFlowClassification({
        accountRole: 'CHART',
        accountType,
        detailType,
      });
      if (!classification.ok) throw Error(classification.error.message);
      const c = classification.value;
      db.run(
        'INSERT INTO chart_account(id,name,type,account_type,detail_type,display_order,archived,locked) VALUES (?,?,?,?,?,?,0,0)',
        [key, category.trim(), type, accountType, detailType, index],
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
      [crypto.randomUUID(), time, id, templates[input.template].label + ' v1'],
    );
    return db.export();
  } finally {
    db.close();
  }
}
