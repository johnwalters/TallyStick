# TallyStick

TallyStick is a local-first desktop accounting application for small businesses and independent operators. It provides a reviewable bookkeeping workflow—from statement import through categorization, posting, and financial reporting—without requiring a cloud account, live bank connection, or hosted database.

The application is built with Angular, TypeScript, Electron, and SQLite. Your books remain in a local SQLite file that you control.

Inspired by Quickbooks and the desire to avoid seeing ads on a constant basis.

All code created by (ChatGPT) models. Kudos to everybody who put stuff on the web to be absorbed. 

## What TallyStick does today

- Maintains bank, credit-card, marketplace, and other transaction-source accounts.
- Imports CSV, XLS/XLSX, QBO, OFX, QFX, and marketplace-summary (for example, Amazon sales and cost of sales data) files.
- Previews imports before committing them, with row-level errors, source provenance, reusable mappings, and exact-zero rejection.
- Provides Pending, Posted, Excluded, and Matched Transfer transaction states with state-appropriate actions.
- Supports transaction categorization, splits, payee, memo, tags, exclusions, undo, and bulk workflows.
- Applies deterministic categorization rules and prior-confirmed matches without silently posting transactions.
- Includes in-app rule creation, editing, copying, ordering, testing, enable/disable, deletion, and spreadsheet exchange.
- Matches transfers between bank and credit-card accounts without affecting profit.
- Maintains a hierarchical Chart of Accounts with import/export support and guarded replacement.
- Produces Profit & Loss summary and detail reports with drill-down and reconciliation.
- Produces an as-of-date Balance Sheet with Assets, Liabilities, Equity, Current Earnings, Retained Earnings, Opening Balance Equity, exact drill-down, warnings, and an explicit accounting-equation Difference.
- Exports the Balance Sheet to UTF-8 CSV and verified two-sheet XLSX, and opens a print/PDF-ready preview without automatically printing.
- Produces an indirect-method Statement of Cash Flows with explicit cash classifications, Operating/Investing/Financing sections, supplemental noncash disclosures, exact reconciliation and drill-down, and deterministic CSV/XLSX/print/PDF parity.
- Produces a Schedule C-ready reporting view with disclosed, tax-year-specific adjustments that do not alter the underlying ledger.
- Exports accounting and report data to CSV and XLSX and supports print-ready output.
- Creates verified backups with managed documents, restores validated backups, and safely relocates the active database.
- Preserves an audit trail for accounting and administrative changes.

## Quick start

Prerequisites:

- Node.js and npm
- Google Chrome or Chromium for the headless test suite
- macOS for the current desktop packaging script

Run the desktop application:

```bash
cd site
npm install
npm run desktop:start
```

The desktop command builds the Angular renderer and desktop host, packages the branded macOS application, then opens `TallyStick.app` with the TallyStick name and icon. The default database is `tallystick.sqlite` under the application's per-user data directory.

After the application has been built once, `npm run desktop:launch` opens the existing TallyStick bundle without rebuilding it. `npm run desktop:launch:electron` remains available for framework-level development, where macOS will identify the process as Electron.

For browser-only UI development:

```bash
cd site
npm start
```

The browser version is useful for interface development, but it does not provide Electron's durable filesystem and SQLite bridge.

## Build and test

```bash
cd site
npm run test:ci
npm run build
npm run test:desktop-host
npm run test:cash-flow-release-proof
```

The test suite covers domain behavior, imports, transaction state changes, rules, persistence, reports, backups, feature facades, and Angular UI behavior.

To build a clickable macOS application bundle:

```bash
cd site
npm run desktop:package
```

The bundle is written to `site/release/TallyStick-darwin-<architecture>/TallyStick.app`.

## Release versioning

TallyStick displays packaged builds as `v<release>.<four-digit-build>`, for
example `v0.4.0.0006`. The release (`0.4.0`) and numeric build (`6`) are kept
separately so feature/bug-fix releases remain understandable while every
packaged desktop artifact has a unique increasing identity.

To change the release portion without changing the build number:

```bash
cd site
npm run release:set-version -- 0.4.1
```

Then package the app. Packaging increments the build number automatically:

```bash
npm run desktop:package
```

For example, if the current app is `v0.4.0.0006`, setting the release to
`0.5.0` and packaging produces `v0.5.0.0007`.

Use `0.4.1` for a bug-fix release, `0.5.0` for a meaningful feature release,
and `1.0.0` for the first stable/public release. Do not edit the build number
by hand: `site/release-metadata.json` is the source of truth, and
`desktop:package` owns its increment. Regular builds, tests, and smoke runs do
not change it.

## Creating a database

Choose **Database → New database**, select a template, enter a book name and starting year, then review the accounts. Source accounts hold transactions. Chart of Accounts categories describe what those transactions are for.

| Template | Source accounts | Starter categories |
| --- | --- | --- |
| Business | Business Checking | Sales, services, cost of goods sold, expenses, assets, liabilities and equity |
| Income Property | Checking and Depreciation Adjustments | Rental income, mortgage interest and principal, real estate taxes, insurance, repairs, management fees, depreciation and property assets |
| Personal Expenses | Personal Expenses | Home, vehicle, health, giving and government payments |
| Blank | None | None |

You can rename, add or remove accounts and change their types before choosing **Choose location…**. Pick an unused file and confirm **Create and open**. TallyStick restarts with the new book. The previous book stays in place and can be reopened with **Select database**.

Every template creates an independent book with zero balances and no transactions, rules or receipts. Templates only set up the initial accounts. All books have the same features. For an empty book, start with **Transactions → Add account** and **Chart of Accounts**.

## Personal expenses and receipts

Choose **Database → New database** and review the Personal Expenses template. Set the book name and year, edit the starter categories and choose a new database file. The Personal Expenses account starts at zero. Its total tracks recorded activity, so you can use the same book across years without reconciling a bank balance.

1. In **Transactions**, select the account and choose **Add transaction**. Enter a positive amount and select **Payment** or **Refund**. TallyStick stores payments as negative and refunds as positive.
2. For example, enter a $485 payment to the DMV, choose **Vehicle Registration**, attach the renewal notice and choose **Save and post**. Use **Save to Pending** if you want to finish categorizing later. CSV and Excel imports also work.
3. Open **Expense summary** to see posted expenses across accounts. Select a year or date range and optionally narrow it to a source. Click an amount to inspect the contributing splits and receipts. A $35 refund against the DMV payment brings net paid to $450. Pending items appear separately.
4. Choose **Export period** to save CSV tables or a ZIP with supporting documents. Managed copies are selected by default for the ZIP. Review linked files, web downloads and optional notes before sharing. Original documents and free text may contain private details. TallyStick saves the export locally and leaves tax interpretation to you.

Use **Database → Back Up Now** for a restorable book. The expense ZIP is for sharing selected records only.

## Importing categories

In **Transactions → Upload file**, choose **Download CSV template**. Replace both examples with your own transactions. Use negative amounts for payments and positive amounts for deposits. Leave unused attachment columns blank.

The first row shows two managed files. For `Receipts/Water.pdf`, select the folder containing `Receipts` during preview. Replace `/Users/yourname/Documents/Receipts/Meter.jpg` with a full path on your Mac. The second row shows a linked HTTPS address. Replace the example URL with your own secure link.

You can paste a Mac path such as `'/Volumes/External SSD/Receipts/Water bill.pdf'` directly into an attachment cell. TallyStick removes the surrounding apostrophes. If you edit a CSV as plain text and the path contains a comma, enclose the entire cell in double quotes.

CSV and Excel transaction files can include a `Category` column. Use an active Chart of Accounts name or a full path such as `Operating Expenses:Office Expenses`. Matching ignores case. No year prefix or rule is needed.

```csv
Date,Description,Amount,Payee,Category
2026-08-26,Annual property premium,-994.00,State Farm,Insurance
```

The preview counts matches and identifies unknown, archived or ambiguous categories by row. Those rows enter Pending without a category if you continue. Valid file categories take precedence over rules. Leave the cell blank to use normal suggestions. You can change or clear a category before posting. Previously imported rows are unchanged.

## Transaction attachments

In the desktop app, hover over a paperclip to preview the first local image or PDF (page one). Move away to dismiss it. Click the paperclip to manage attachments. Choose **Add files** to save a managed copy, or clear **Save a copy with this book** to link to the original. Use **Paste link** for an HTTPS address. Each transaction owns its attachments. Adding the same file to two transactions creates two independent managed copies. Linked files still point to their original locations.

Use **Database → Check attachments** to check saved copies and linked files across the entire book. Websites are skipped. Choose **Review attachments** beside a problem to open that transaction's documents.

In the Excluded view, **Delete selected** permanently removes the checked transactions and their attachments after confirmation. TallyStick leaves external originals and copies belonging to other transactions alone. Use the header checkbox to select all visible rows.

Preview PDF, JPEG and PNG receipts in the viewer. Open trusted XLSX files in a spreadsheet app. If a linked file moves, reconnect its drive or use **Relink**. For websites that require sign-in, use **Open in browser**. Never paste passwords or temporary access tokens. Receipts are separate from the transaction amount, category and financial reports.

CSV and Excel accept optional `Attachment`, `Attachment 2` and further numbered columns. TallyStick copies approved local files into the book and saves HTTPS addresses as links. For relative paths, use **Choose folder** in preview. If a file is missing, choose **Locate file** or **Skip attachment**, then retry the import. [Blank rental CSV](docs/TallyStick%20Rental%20Templates/Rental%20transactions%20-%20blank.csv) · [Category and attachment guide](docs/TallyStick%20Rental%20Templates/Rental%20CSV%20guide.txt)

### Protect your receipts

Use **Database → Back Up Now** to save a verified `.tallybackup` containing your book and every managed attachment. Linked files and web addresses are saved as links and still require their originals. Allow extra space for temporary copies. Limits are 50 MiB per document, 512 MiB for the database, 10,000 entries and 10 GiB expanded.

Keep the book’s sibling `Attachments` directory with it. Use **Move database** to relocate the book. If TallyStick cannot open your book at startup, **Restore backup → Restore as new** recovers to an unused filename.

Restore accepts `.tallybackup` files and older TallyStick `.sqlite` backups through schema 8. Older books start with no attachments. All subsequent backups use `.tallybackup`. For schema 9 or later, use a `.tallybackup` to restore. To open a live book, use **Select database**.

A `.tallybackup` is an **unencrypted ZIP**. Protect it like the original records. It can include names, paths, URLs and financial history. Hash checks detect damage but cannot authenticate the sender. To inspect a trusted archive manually, duplicate it, rename the copy to `.zip`, extract into a new private folder, and use `documents.csv` to match original names and transactions to stored files. Compare lengths and SHA-256 values with `manifest.json`. Use the app to restore the original archive.

## Local data and backups

TallyStick does not require an HTTP service, bank credentials, analytics service, or cloud synchronization. Electron owns the local SQLite file and exposes a narrow typed bridge to the Angular application.

### Working with multiple books

In **Database**, choose **Select database** to open an existing TallyStick `.sqlite` file. Check the company name and path before confirming. TallyStick restarts with the selected book and remembers it for the next launch. Use **Recent databases** to switch back.

Switching books never opens a folder picker. If the book has no backup folder, use **Choose folder** on the Transactions reminder after startup, or select **Later** and set it up under **Database**. **Back Up Now** creates a verified, timestamped copy. On macOS, `~/Library/Application Support/tallystick/database-locations.json` stores the active path, recent books and each book’s backup folder and latest verified backup. Existing settings migrate on startup.

- **Move database** makes a safety backup and copies the active book to an unused location. The original remains available for recovery. Use a folder under `Books/` or Documents. Chromium manages `databases/` inside the app profile and may clear its contents.
- **Restore from backup** replaces the open book at its current location. Check the current database path and selected backup, then choose **Restore** or **Cancel**. TallyStick verifies a safety backup before replacing anything and restarts after success. The selected backup stays intact.
- If the active book is unavailable at startup, reconnect the drive and retry, locate the original, recover a verified backup into a new file, or quit. TallyStick will not initialize a blank replacement for a configured book.

## Completed Balance Sheet milestone

The Balance Sheet is calculated from ledger detail rather than stored report totals. It includes:

- Assets, liabilities, and equity with hierarchical subtotals.
- Derived Current Earnings, Retained Earnings, and Opening Balance Equity.
- An explicit `Assets = Liabilities + Equity` reconciliation check.
- Drill-down from every report line to its contributing balances and transactions.
- Shared screen, CSV, XLSX, detail, print, and PDF values.
- Configurable company identity and accounting defaults used consistently across the application and reports.
- A unified accounting account taxonomy and Balance Sheet placement preview.
- Migration of legacy marketplace/entity accounts without changing stable IDs or transaction history.

The requirements, implementation contracts, and verification evidence are in the [Balance Sheet PRD](docs/Balance%20Sheet%20PRD.md), [Balance Sheet Product Specification](docs/Balance%20Sheet%20PRODUCT_SPEC.md), and [Balance Sheet Task Tracker](docs/Balance%20Sheet%20TASKS.md).

## Completed Statement of Cash Flows milestone

The Statement of Cash Flows uses one immutable, revision-consistent report for the workspace, exact detail, CSV, verified three-sheet XLSX, print preview, and native PDF rendering. It includes:

- Indirect-method Operating, Investing, and Financing activity in integer minor units.
- Explicit cash, cash-equivalent, restricted-cash, and account-treatment classifications without account-name inference.
- Transfer elimination, opening-balance diagnostics, supplemental noncash disclosures, typed warnings, and an explicit Difference.
- Stale-revision rejection, deterministic caching and invalidation, and read-only report/output behavior.
- Neutral A1-A20 acceptance fixtures, performance budgets, privacy checks, full regressions, backup/restore coverage, and isolated Electron smoke proof.

The requirements and release evidence are in the [Statement of Cash Flows PRD](docs/Statement%20of%20Cash%20Flows%20PRD.md), [Statement of Cash Flows Product Specification](docs/Statement%20of%20Cash%20Flows%20PRODUCT_SPEC.md), and [Statement of Cash Flows Task Tracker](docs/Statement%20of%20Cash%20Flows%20TASKS.md).

## Future feature candidates

- Comparative Balance Sheet columns and financial ratios.
- General journal entries and explicit closing entries.
- PDF/OCR statement import.
- Optional direct bank connectors.
- Marketplace payout and clearing automation.
- Duplicate-transaction detection with reviewable decisions.
- Optional assisted categorization while retaining explainability and user control.
- Multi-company, multi-user, collaboration, and synchronization capabilities.

The Balance Sheet and Statement of Cash Flows milestones are complete. These are candidates for the next product discussion, not committed work or promises for a particular release.

## Architecture

- Application contracts: `site/src/app/core/application-interface`
- Domain and application services: `site/src/app/core`
- Feature facades: `site/src/app/features`
- SQLite boundary: `site/src/app/core/sqlite-gateway`
- Import adapters: `site/src/app/core/import-services`
- Electron host and filesystem bridge: `site/src/desktop-host`

The renderer depends on typed application interfaces rather than SQL, filesystem APIs, or Electron objects. SQLite execution and native file operations stay behind dedicated boundaries, while isolated tests can substitute the in-memory repository.

Architectural decisions are recorded under `decisions/`.

## Documentation

- [Product Requirements](docs/Quicken%20Replacement%20PRD.md)
- [Product Specification](docs/PRODUCT_SPEC.md)
- [Technical Architecture](docs/Quicken%20Replacement%20Technical%20Architecture.md)
- [Implementation Plan](docs/accounting_plan.md)
- [Implementation Task Tracker](docs/tasks.md)
- [Completed Balance Sheet milestone documents](docs/Balance%20Sheet%20PRD.md)

## Repository layout

- `site/` — Angular application, Electron host, SQLite integration, tests, and build configuration.
- `docs/` — Product requirements, specifications, implementation plans, and feature roadmaps.
- `decisions/` — Architectural decision records.
- `fixtures/` — Small deterministic import fixtures used by automated tests.
- `sample-data/` — Optional two-year demo dataset with import examples and expected P/L and Balance Sheet results.

## Project status

TallyStick has reached a feature-complete checkpoint through core bookkeeping, rule management, P/L reporting, the first Balance Sheet release, exports, print preview, and local database recovery. No next feature has been selected yet. The application remains open to further development, and the future-feature list above will be prioritized separately. Database migrations are versioned, but forks should still keep verified backups before upgrading or modifying accounting behavior.
