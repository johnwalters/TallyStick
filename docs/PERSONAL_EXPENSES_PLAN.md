# TallyStick personal expenses and receipts
Implemented and tested on `codex/personal-expenses`

## Outcome

Keep one ordinary TallyStick book named **Personal Expenses** across years. Record what was actually paid, attach the original evidence and retrieve a period’s records without reconciling an account or running a financial statement. At year end, hand a selected set of records to ChatGPT or a preparer for interpretation outside TallyStick.

**Example.** Pay the DMV $485, enter $485 under Vehicle Registration and attach the renewal notice. The summary shows $485 paid. The export contains the payment and notice. TallyStick never asks how much applies to a return.

## Scope and starting point

| ID | Deliverable | Depends on |
| --- | --- | --- |
| PE-01 | Create a book from a personal expense template | Accepted attachment baseline |
| PE-02 | Enter individual payments and refunds with optional receipts | Existing transactions and attachment services |
| PE-03 | Summarize expenses by category and drill into source records | Existing posted splits |
| PE-04 | Export the selected period with supporting documents | PE-03 selection logic and tested attachment providers |

These are four independently testable features. Only PE-01 is personal-specific. Keep manual entry, summaries and exports available to rental and business books. Retain normal TallyStick navigation and reports. No new accounting engine, special book type or annual rollover.

**Out of scope** — Deductibility, percentages, tax-relevant amounts, tax codes, form or line mappings, tax calculations, brokerage or retirement data, tax statements as structured records, OCR, direct filing, AI integrations and automatic uploads. A category describes a payment. It makes no claim about tax treatment.

## Before implementation

- [x] Finish attachment testing. Start a new feature branch from the accepted integration commit that includes the tested attachment work. Do not implement on the attachment testing branch. Record the starting commit and current schema version.
- [x] Use synthetic books and documents. Record baseline test results. Check the current schema, account taxonomy and host interfaces again. Keep real books, installed builds and personal tax folders untouched.
- [x] Use existing persistence unless a field cannot round-trip. If a migration proves necessary, document the gap, protect the old book with a verified backup and test upgrade, restore and rollback before proceeding.

## PE-01 · Create a database from a template

**Workflow** — Database → New database → Personal Expenses → enter book name and starting year → choose an unused SQLite filename → review → Create and open. Show the existing book and proposed path before switching. Cancel keeps the current book open. After opening, use the existing backup-folder reminder.

- [x] Add a versioned template definition and a preview showing the default source and editable starter categories. Use the current taxonomy, validation, defaults and classification services. The template is a one-time seed. Updates must never rewrite a user’s categories.
- [x] Create one import-enabled source called **Personal Expenses**, with a zero opening balance and no bank details required. Prefer the supported clearing account subtype. Verify CSV and Excel work. Its running total is recorded activity, not a checking balance. No opening journal, fake balancing transaction or reconciliation step.
- [x] Seed only required system records and the following user-editable expense categories. Exclude example company data, business samples, transactions, rules, documents and inherited backup settings.

| Group | Suggested categories |
| --- | --- |
| Home | Property Taxes, Homeowners Insurance, Mortgage Payments, Home Improvements, Home Repairs |
| Vehicles | Vehicle Registration, Auto Insurance |
| Health | Medical, Dental, Prescriptions, Health Insurance |
| Giving | Charitable Contributions |
| Payments to government | Federal Estimated Tax Payments, State Estimated Tax Payments |
| Other | Other Personal Expenses |

Use the groups above to organize the preview. Start with flat, unique category names so CSV matching is simple. A payment belongs in one category unless the user explicitly splits it.

- [x] Create a fresh company and storage identity. Stage, reopen, check integrity and validate the result before activating through the existing desktop lifecycle. Refuse existing files, unsafe locations and backup destinations. Preserve the old book and selection on errors. Keep book-specific backup and attachment storage independent.

**Acceptance** — Create two books beside one another. Verify unique identities, empty activity, independent settings, no sample data, successful import with categories, and persistence across restart. Simulate cancellation, an occupied path and a failed write. Confirm the previous book still opens unchanged.

## PE-02 · Manual transaction entry

**Workflow** — Transactions → Add transaction. Default to the selected source, today’s local date and Payment. Show the book and source clearly. Require a source if none is selected. Let the user enter a positive amount and choose Payment or Refund. Offer optional Payee, Memo, Reference and Add files or Paste link.

- [x] Require date, description and a nonzero amount in the book currency. Store payments as negative and refunds as positive integer minor units. Reject ambiguous amounts and accidental double submits. Permit prior-year dates without changing the active book year.
- [x] Offer **Save and post** with an active category, or **Save to Pending** for incomplete categorization. Never force posting. Explicit categories win over suggestions. Respect existing posting, undo, exclusion, audit and archived account rules.
- [x] Use a manual-entry application command. Preserve the entered description and payee, omit import batch and source row references and record manual creation in the audit trail. Never manufacture a CSV or import batch. Do not treat all legacy rows without a batch as known manual entries.
- [x] Reuse attachment selection, approval and staging. Save the transaction, splits, audit and document links together. Recheck book session and destination before saving. Failed copies or database writes preserve the draft for retry. Explicitly remove a failed document to continue without it. Release staging on cancellation.
- [x] Warn about likely duplicates by matching source, date, signed amount and normalized description or payee against manual and imported entries. Show the possible match. Allow intentional repeats. Never silently merge or delete. Protect unsaved edits from backdrop clicks and text-selection drags.

**Acceptance** — Enter the DMV example without a CSV. Repeat with a refund, an uncategorized Pending item and a prior-year payment. Test retry, duplicate clicks, cancellation, book change, failed attachment, ordinary posting and undo. Verify exact stored cents, source provenance and document access after restart.

## PE-03 · Expense summary

**Workflow** — Open **Expense summary** from Transactions. Choose a calendar year or inclusive custom dates. Default to the active year and all sources in the current book. A source filter is optional. Display the book, date range and scope above the totals. Ignore unrelated filters in the transaction list.

- [x] Provide a single application query shared by the summary, detail and export. Filter by posting date without timezone conversion. Use Posted expense splits, including historical activity in archived categories and sources. Include Expense, Other Expense and Cost of Goods Sold where applicable. Exclude transfers, income and balance-sheet splits. Do not apply Schedule C adjustments.
- [x] Show category path, unique transaction count, payments, refunds, net paid and document coverage. Payments are positive magnitudes of negative splits. Refunds are positive splits. Net paid equals payments minus refunds. Keep zero-net categories with activity. Use stable IDs for grouping and deterministic ordering.
- [x] Count a transaction once per category and once in the overall unique count, even if it has multiple splits. Sum each eligible split once. Parent totals roll up descendant activity once. A mixed transaction contributes only its eligible splits.
- [x] Clicking a total opens the contributing rows with date, source, payee, description, signed split amount, full payment amount, memo, reference and paperclip. Label the full amount as context. It must never be summed again. Show **No attachment** separately from **Linked** and **Managed**. Check local availability only on request.
- [x] Show a separate count and link for Pending items in scope and flag any Posted rows with unresolved categories. Never silently treat them as zero expenses. Excluded and matched transactions do not enter the expense summary. An absent receipt is informational.

**Acceptance fixture** — Post a $485 DMV payment, a $1,200 property tax payment, a $35 DMV refund and one $100 payment split between $60 Home Repairs and $40 Home Improvements. Add an unrelated transfer, a Pending $75 expense, an excluded row and a next-year payment. Expect four distinct Posted transactions, five eligible splits, $1,785 paid, $35 refunded and **$1,750 net paid**. Vehicle Registration nets to $450. Verify each drilldown, year boundaries, archived categories, a refund-only category and a mixed expense/non-expense payment.

## PE-04 · Export expenses and supporting documents

**Workflow** — Expense summary → Export period. Show the actual dates, sources, transaction and split counts, net paid, document count, estimated size and unresolved items. Offer **CSV only** or **ZIP with documents**. Never send files to a service. The user selects the destination and what to share.

- [x] Use one consistent book revision and the exact PE-03 selection. Stop and request refresh if the book changes before capture. Include only contributing transactions. Keep pending exceptions as counts. Users can finish review before exporting.
- [x] Default to managed documents for ZIP. Offer per-document exclusion, explicit approval to collect linked files and opt-in direct HTTPS downloads through existing providers. Never fetch web content on report load. Warn that originals may contain personal information and that shared statements may expose unrelated activity. Show shared-file impact before excluding a file.
- [x] For unavailable, changed or unsupported documents offer Retry, Relink through the transaction, Continue without file or Cancel. Flag omissions in the index and completion message. Do not silently omit evidence or substitute a changed document. Never alter live links during collection.
- [x] Generate the following UTF-8 files. For CSV-only output, save the same tables in a new folder with no document bytes. Quote CSV fields safely, protect spreadsheet text against formula execution and preserve numeric signs. Use ISO dates, currency codes and exact decimal amounts.

| File | Contents |
| --- | --- |
| Summary.csv | One row per category with counts, payments, refunds and net paid. No subtotal rows that could be double-counted. |
| Transactions.csv | One row per distinct payment or refund with export ID, date, source, payee, description, memo, reference, signed original amount and signed included amount. |
| Splits.csv | One row per included split with transaction ID, split ID, category path and signed amount. Use this table for category totals. |
| Documents.csv | One row per transaction/document association with export IDs, display name, provider, inclusion status, reason, relative filename and SHA-256 for included bytes. |
| Documents/ | One verified copy per distinct included file. Use generated collision-safe names. Omit for CSV only. |
| Readme.txt | Book label, period, filters, currency, sign convention, counts, exceptions and instructions for reconciling the tables. |

- [x] Use export-local IDs. Keep local paths, link URLs, credentials, database files, rules, audit history and unrelated records out of the package. Let the user omit memo and reference columns. Explain that free text and receipt contents are not automatically redacted.
- [x] Stream into private staging with existing file and archive limits. Allow progress and cancellation. Reopen and check counts, split totals, references, file inventory and digests before publishing. Never overwrite a prior export or update backup history. Label this as a sharing package, separate from the restorable .tallybackup archive.

**Acceptance** — Using PE-03, attach one PDF to two payments, two different files with identical names, one offline link and an out-of-period receipt. Verify exact totals, one shared copy with two associations, distinct filenames, explicit missing-file status and no unrelated files or paths. Verify CSV-only output, Unicode, commas, formula-like text, cancellation, disk-full recovery, access denial and a book revision change.

## Engineering starting points

Paths below are relative to site/src. These were the starting points on the accepted branch.

| Area | Existing code to reuse or extend |
| --- | --- |
| Book creation | desktop-host/database-lifecycle.ts, desktop-host/book-dialogs.ts, app/core/domain-model/account-taxonomy.ts |
| Commands and transactions | app/core/application-interface/accounting.application.ts, app/core/application-services/default-accounting.application.ts, app/core/domain-model/accounting.types.ts |
| Persistence | app/core/repository-gateways, app/core/sqlite-gateway |
| Attachments | app/core/application-services/transaction-attachments.service.ts, desktop-host/attachment-store.ts, desktop-host/attachment-providers.ts |
| Export | desktop-host/book-archive.ts, desktop-host/archive-zip.ts and desktop-host/archive-collection.ts for safe file handling. Use a separate sharing format and validator. |
| UI | app/app.component.html, app/app.component.ts and app/features/attachments. Keep new forms and reports in dedicated components. |

The current accountant package includes P&L and Schedule C data. Keep it unchanged. Do not generate an expense export by filtering its output. Keep filesystem, native dialogs and network access behind the desktop bridge.

## Delivery checklist

- [x] PE-01 template creation verified and committed.
- [x] PE-02 manual entry verified and committed.
- [x] PE-03 summary and drilldown verified and committed.
- [x] PE-04 export verified and committed.
- [x] Run repository parity tests, browser CI, desktop host tests, production build, isolated Electron smoke and packaged macOS smoke. Check dependency boundaries and the scoped diff. Exercise a simulated unavailable drive and rollback without touching live books.
- [x] Verify existing rental imports, attachment archives, book switching, P&L, Balance Sheet and Cash Flow remain unchanged. Add examples to the README. Record test results, commit IDs and limitations here.
- [x] Demonstrate the end-to-end workflow in a synthetic personal book. Recreate the annual totals from the exported files alone and open the supporting DMV notice without access to the original book.

## Delivery record

Started from `efac5b4` with schema 10. The feature uses the existing schema. Baseline checks passed with 376 browser tests, 77 Cash Flow checks and 47 desktop host tests.

| Milestone | Commit |
| --- | --- |
| Personal book creation | `b9986f2` |
| Manual payments, refunds and receipts | `3a33ac3` |
| Expense summary and detail | `5ac48b6` |
| Sharing export, desktop smoke and README | `a4f4148` |

Final verification passed with 386 browser tests, 77 Cash Flow checks and 50 desktop host tests, including repository parity, attachment archive restoration and book switching. Dependency boundaries, Balance Sheet fixtures, production build and branch whitespace checks passed. Both the isolated Electron run and temporary Apple Silicon macOS package exercised personal book creation, the $485 DMV payment, receipt, summary and ZIP export. The packaged run logged a macOS sandbox extension warning and completed successfully.

The annual fixture reconciled $1,785 in payments less $35 in refunds to $1,750 across four posted transactions and five splits. A separate archive test reconstructed the total and read the receipt after removing the source files. Missing originals, interrupted copies and disk-full errors were simulated. No physical drive was disconnected, live website downloaded or real tax data used. The temporary package was removed after testing. The installed app and existing books were left unchanged.
