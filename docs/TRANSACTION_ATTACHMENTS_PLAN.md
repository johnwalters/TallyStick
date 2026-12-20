# TallyStick transaction attachments and complete archives

Implementation plan · December 19, 2026 · Desktop feature enabled in ATT-07

A user can open the evidence for a transaction without hunting through folders. A managed receipt survives removal of the original, a book move and restoration from a complete archive. A user who already organizes documents can keep links instead. The app always shows which files it protects.

## A rental example

Import a Ramona property tax payment with a receipt path. The preview shows the filename, the destination account, and **Linked file**. After import, click the paperclip to view the receipt. Choose **Save a copy with this book** to make it managed. The original stays where it is. Open the same receipt from P&L detail after posting.

A single mortgage statement can support twelve payments. Attach it to the selected transactions in one operation. Each transaction can also have its own receipts. A complete archive needs only one copy of shared content.

## Recommended defaults

| Choice | First release |
| --- | --- |
| Cardinality | Zero or more documents per transaction. One document can support several transactions. No separate attachment per split. |
| Add from the editor | **Save a copy with this book** selected for local files. Offer **Link to original** alongside it. Remember no global preference across books. |
| CSV or Excel | Optional **Attachment** column. Local paths default to links to avoid silently copying a directory of documents. Offer a visible per-import switch to copy approved local files. |
| Web | HTTPS link by default. Contact the site only after an explicit user action. |
| Preview | PDFs, JPEGs and PNGs in the app. Open XLSX and other permitted office files in the default application on request. Show unsupported formats clearly. |
| Accounting | Adding, changing or removing evidence never changes amounts, dates, posting state, splits, transfer matches, tax treatment or report totals. |
| Protection | Keep **Back Up Now** as SQLite only. Add **Create Complete Archive** and one **Restore from Backup** picker. External collection starts off. |
| Limits | Initially 50 MiB per file, 10 GiB uncompressed per archive, 10,000 entries. Enforce streaming limits and show a specific remedy. Revisit with large-book tests. |

## Transaction experience

- Show a paperclip and count in the transaction list. Provide **Add attachment** even on rows with none. Support keyboard access, accessible labels and a filter for missing or unavailable documents. Load metadata in bulk. Never open files or contact websites while scrolling.
- Open a side panel from Transactions or a report detail transaction. Show date, amount, payee, filename, source, size when known and protection status. Report detail opens read-only with a route to the transaction.
- Support Pending, Posted, Excluded and matched rows. Keep evidence on the original transaction through post, undo, exclusion and transfer matching. Do not silently copy it to the other side of a transfer.
- Provide **Add files**, **Paste link**, **Preview**, **Open externally**, **Reveal in Finder**, **Relink**, **Replace**, **Save a copy with this book** and **Remove from transaction** where applicable. Relinking one row leaves other rows unchanged unless the user explicitly selects them.
- Show PDF pages with zoom and navigation, image fit and zoom, and document switching. Restore focus on close. Clicking or dragging onto the backdrop must not discard work. Confirm discarding unsaved edits.
- Say “The receipt is on a drive that’s unavailable. Reconnect the drive or choose Relink.” Distinguish missing files, denied access, changed content, invalid format, offline URLs and unsupported preview. Keep the transaction usable.
- Show **Managed · included in complete archives**, **Linked · original required** or **Web · internet required**. A removed link never deletes a user’s original. Show how many transactions still use a shared document.

## Import contract

Append columns to the existing rental template. Existing files work unchanged. The example is illustrative.

```csv
Date,Description,Amount,Payee,Memo,Reference,Category,Attachment,AttachmentMode
2026-04-06,Property tax,-4452.91,County,,RAM-01,Real Estate Taxes,Receipts/April tax.pdf,managed
2026-05-14,Insurance,-3430.18,Insurer,,RAM-02,Insurance,/Volumes/Records/Insurance.pdf,linked
2026-06-15,Internet,-120.00,Provider,,RAM-03,Utilities,https://example.org/invoice/06,
```

1. Accept one location per optional column. For more documents use **Attachment 2**, **Attachment 3**, etc. The optional row-wide **AttachmentMode** applies to local files only. Accept managed or linked, ignoring case. Blank cells have no effect. Preserve quoted commas, Unicode and spaces. Keep Reference and Memo independent.
2. Resolve relative paths from the selected statement’s parent through the desktop host. The existing import passes only filename and content. Add an opaque selection handle or ask for a base folder when unavailable. Never use the process working directory. Show the resolved target before approval.
3. Treat imported paths as untrusted text. Preview syntax and counts first. Require explicit approval for local files or a selected folder before reading, copying or even probing them. Reject escapes via traversal or symlinks. Never execute a path or follow an imported URL automatically.
4. Show issues by row and filename with **Relink**, **Skip attachment** or **Clear upload**. For an unresolved reference offer an explicit choice to retain a broken link. Never silently drop a document or reject a valid financial row solely because a file is missing. No attachments for skipped or rejected transactions.
5. Commit approved links and attachments with their Pending rows. A failed managed copy leaves the batch uncommitted until the user retries or explicitly skips it. Clearing or replacing a preview releases handles and staged files. Check destination book and account again at commit.
6. No automatic changes to existing transactions on reimport. Offer manual selection for bulk attachment. Leave statement-specific QBO, OFX and Amazon parsing unchanged. Omit paths and URLs from financial exports, printouts, diagnostics and logs by default.

## Architecture and persistence

Keep Angular behind the application service interface. The UI uses an attachment facade and requests document actions by ID. The application coordinates authorization, audit and persistence. Electron owns file dialogs, filesystem operations, network retrieval and external opening through a narrow preload bridge. Browser tests use an in-memory provider.

The implemented AttachmentProvider resolves an approved source in the host. ManagedAttachmentProvider locates book-owned content, FileAttachmentProvider holds a local path and WebAttachmentProvider holds an HTTPS location. Verification, sandboxed preview and collection are shared host operations. The viewer receives bytes for one verified document. It has no filesystem bridge.

- Add application commands for list, attach, bulk attach, replace, detach, relink, open, verify, create archive and restore. Require the current book session and revision for writes. Resolve the authorized reference in the host. Never expose a general file-read, URL-fetch or shell command to the renderer.
- Add a versioned migration from schema 8 to the next available schema, currently 9. Start existing books with zero attachments. Back up and verify before migration. Update shared schema constants, native validation, portable serialization, repository parity and future-version rejection together.
- Store a stable book storage ID, document records, managed content records and transaction-document links. Document fields include UUID, provider, original filename, media type, byte count, created/modified UTC, optional verified SHA-256 and a provider-specific locator. Enforce exactly one applicable locator. Managed hashes and sizes are required. Web links can have unknown size and hash.
- Use a unique transaction/document pair with display order and optional caption. Foreign keys guard links. Persist the full relationship graph in the SQLite repository’s delete/reinsert cycle, deleting links first and restoring them after transactions. Do not trigger physical deletion during a repository flush. Include metadata in portable round trips or reject unsupported recovery explicitly.
- Use a private sibling folder such as **Attachments/<book-storage-id>/2026/<uuid>.pdf**. Store managed locations relative to the book folder. Generate filenames internally. Disallow links outside the managed root. Isolate books even if two databases share a directory. A restored independent copy must have its own physical storage.
- Stream copies to private staging, compute SHA-256, verify size and type, reuse identical content within the same book, then publish immutable files before committing references. Serialize writes per book. On failure, recover using a durable operation journal and clean only proven unreferenced staged content. Never overwrite an existing document.
- Audit attachment changes with transaction and document IDs, operation and timestamp. Keep sensitive paths and URL credentials out of audit messages. Remove only the association on detach. Retain unreferenced managed files until explicit cleanup with a verified recovery copy and a final reference check. Never delete external originals.
- Verify actual file signatures and apply byte, image dimension and rendering limits. Preview in an isolated viewer with scripts, embedded launches and external requests disabled. Block executable files, active HTML, unsafe schemes and shell interpolation. For web previews or collection, restrict redirects and private network destinations, enforce timeouts and avoid credentials or browser cookies. Offer **Open in browser** for sign-in pages. Never store passwords or access tokens as part of a link.

## Backup, relocation and recovery

| Database workspace action | What the user gets |
| --- | --- |
| Back Up Now | Existing verified .sqlite snapshot with attachment metadata. No document bytes. State this beside the button. |
| Create Complete Archive | A standard ZIP with a .tallybackup extension containing a verified database snapshot, all referenced managed files and a versioned manifest. |
| Collect external attachments | Optional archive-only copies of approved local links and downloadable HTTPS documents. Show counts, sizes and unresolved items before saving. |
| Restore from Backup | Inspect either format, preview book identity, date, counts and missing dependencies, then restore safely. |

Show separate latest verified SQLite backup and complete archive for each book. A newer SQLite backup must not imply the documents are protected. Warn when managed files exist and no complete archive has been made. Keep the current backup folder preference per book.

### Archive creation

1. Reserve a consistent snapshot from the host’s authoritative SQLite image and pin its referenced immutable files against cleanup. Serialize against migration, relocation, restore and book switching. Show progress and allow cancellation before activation.
2. With collection enabled, copy external content into staging only after user approval. Make the archive snapshot refer to the new managed copies, preserving provenance without changing live links. If a requested item fails, offer retry, cancel or explicitly retain the link and record the exception. Never label a partially collected archive self-contained.
3. Write a temporary archive beside the chosen destination. Include **tallystick.sqlite**, **manifest.json** and **Attachments/**. Record archive format version, real app version and build, database schema, book identity, UTC timestamp, counts, external coverage and each payload’s relative path, byte length and SHA-256. Include linked-only records in coverage counts. Keep the existing portable JSON bundle a separate format.
4. Reopen independently, check SQLite integrity, foreign keys and domain invariants. Compare database references, file inventory, lengths and hashes. Missing or changed managed files block verification. Show exactly which transactions need repair. Publish with a unique timestamped name only after verification. Never replace a prior verified copy on failure.
5. State that the initial ZIP is unencrypted and contains sensitive records. Hashes detect damage but do not establish who created the archive. Document manual extraction and provide a filename index mapping stored IDs to original names. Verify the index as a payload.

### Restore and book lifecycle

- Inspect untrusted archives in a private staging folder. Reject absolute or escaping paths, symlinks, duplicate or case-colliding entries, unexpected files, unsupported versions, oversized expansions and invalid manifests. Never open external links during verification.
- Verify the snapshot before any supported migration. Migrate only a staged copy, then reopen and compare financial totals, row counts, attachment associations and hashes. Default to restoration into a new folder. Never alter the selected backup.
- Before replacing an active book, require a verified safety archive if managed documents exist. Otherwise use the existing verified SQLite safety backup. If protection fails, offer restore as a separate book. Preserve the original and its files.
- Stage and validate the database and managed directory together. Activate by switching the book configuration only after success. Journal the transition so interruption restores the prior selection or completes a verified activation. Keep settings and backup histories isolated by book.
- SQLite-only restore must check managed IDs and hashes against available storage. Explain missing files and offer a complete archive, locate folder or explicit metadata-only recovery into a separate book with unresolved links. Never silently substitute another book’s documents or initialize an empty database.
- Move Database copies and verifies managed files with the database, retaining the old book for recovery. Keep existing protections against Chromium-managed paths. Switching books releases preview resources and never changes external targets. Missing original links remain relinkable.

## Implementation checklist

Each phase ends with tested behavior. Keep incomplete document features disabled in production until recovery is available.

- [x] **ATT-01 · Contracts and migration.** Define provider, application and bridge contracts, storage layout and archive format. Verify migration from actual schema 8 fixtures, future-schema rejection, rollback and SQLite/in-memory parity. Reconcile the old P2-011 and P8 checklist claims against tests.
- [x] **ATT-02 · Managed files and links.** Implement host services, audit and transaction associations. Test identical names, duplicate content, shared statements, failed saves, crash cleanup and a routine unrelated transaction save.
- [x] **ATT-03 · Backup and lifecycle.** Build archive creation, optional collection, verification, restore, move and recovery. Test a restore onto a clean machine with original folders unavailable. Verify collected links work offline and unchanged live links still point to the originals.
- [x] **ATT-04 · Transaction UI.** Add paperclips, editor, previews and relinking. Test new and posted rows, keyboard access, background drags, missing drives, unsupported formats, web failures and switching books while viewing.
- [x] **ATT-05 · Import.** Support optional CSV and Excel columns, approval and issue resolution. Test relative and absolute paths, commas, duplicate filenames, untrusted inputs, wrong destinations, Clear upload, retry and existing files without attachments.
- [x] **ATT-06 · Release proof.** Exercise large archives, disk-full and interrupted operations, malformed archives, missing files and two books sharing a parent folder. Compare P&L, Balance Sheet and Cash Flow before and after attachment-only changes. Confirm one transaction can lose a link without affecting another.
- [x] **ATT-07 · Documentation and rollout.** Update product spec, architecture, backup decision record, README, rental CSV template and category guide. Explain provider choices, protection limits, backup size, recovery, privacy and manual extraction. Record exact build and test evidence before enabling.

Run from site: `npm run test:ci`, `npm run build`, `npm run test:desktop-host`, `npm run desktop:smoke` and `git diff --check`. Register new native suites in the desktop test command. Extend smoke coverage to attach, preview, archive and restore in isolated temporary books. Use synthetic documents only. Confirm packaged macOS behavior with a disconnected external drive.

## Existing implementation anchors

- [Original architecture](Quicken%20Replacement%20Technical%20Architecture.md#L234), [product spec §15](PRODUCT_SPEC.md#L667), [backup decision](../decisions/ADR-004-backup-bundle.md) and [task tracker](tasks.md#L167).
- [Application interface](../site/src/app/core/application-interface/accounting.application.ts), [import pipeline](../site/src/app/core/import-services/import-pipeline.service.ts), [SQLite persistence](../site/src/app/core/repository-gateways/sqlite-accounting.repository.ts) and [portable JSON backup](../site/src/app/core/backup-services/backup-bundle.service.ts).
- [Desktop lifecycle](../site/src/desktop-host/database-lifecycle.ts), [host database](../site/src/desktop-host/sqlite-host-store.ts) and [bridge](../site/src/desktop-host/bridge/local-bridge.types.ts).

Deferred beyond this plan: OCR, automatic receipt matching, cloud synchronization, encrypted archives, incremental backups and in-app editing of office documents.

## ATT-01 verification

Schema 9 adds `attachment_book`, `attachment_content`, `attachment_document` and `transaction_attachment`. Existing books receive a storage UUID and no documents. The contracts in `site/src/shared/attachments.ts`, `application-interface/attachments.ts` and `bridge/attachment-bridge.types.ts` define the layout, ZIP manifest and optional services. File operations and archive creation remain disabled.

- `schema-v7-migration.spec.ts` builds populated schema 8 SQLite bytes, compares legacy tables after migration and checks rollback and future-version rejection.
- `attachments.spec.ts` exercises both repositories, shared documents, ordinary saves, invalid metadata, transaction rollback and portable recovery.
- `database-lifecycle.node-test.ts` checks safety backup bytes, failed backup preservation and invalid schema 9 rejection. The P8 checklist in [tasks.md](tasks.md) keeps physical document verification open.

## ATT-02 verification

The application service supports bulk attach, list, verify, replace, relink and detach. It checks the book session and revision again after file preparation. Each association change and its audit event share one repository transaction. Remove links before permanently deleting an excluded transaction. A detached document and its managed content remain available for future cleanup.

The desktop host accepts single-use selections from a native picker callback. It streams files up to 50 MiB, checks signatures, hashes local files and verifies managed copies before publication. It stores HTTPS references without fetching them. File signatures are an initial format check. Rendering and opening untrusted documents remain separate work.

Managed storage requires a filesystem supporting hard links and directory sync. A private staging entry serves as the durable journal. Publication adds an exclusive second name for the same file. Finalization and recovery compare the two file identities and consult the current SQLite image before removing an unpublished or abandoned copy. Referenced copies survive. Unsupported filesystems must fail the operation without overwriting an existing file. Test additional volume formats before rollout.

- Browser tests cover shared links, changes limited to selected rows, audit privacy, post/undo/exclude, unrelated saves, stale revisions and failed host writes on the two repository implementations.
- Desktop tests cover streaming, duplicate bytes, identical filenames, interrupted saves before and after commit, expired picker grants, symlinks, changed or missing files, format and size limits. Electron smoke compares synthetic file bytes and checks cleanup after an abandoned save.
- Verification passed with 359 browser tests, 77 Cash Flow production acceptance tests, 30 desktop tests, production build, isolated Electron smoke, TypeScript and dependency checks.

The storage injection token remains unprovided in production. No attachment operations are exposed through preload yet. ATT-03 must provide recovery before enabling user-facing writes. ATT-04 adds previews and UI. ATT-05 adds import.

## ATT-03 verification

Database now separates plain snapshots and verified ZIP archives. A synthetic rental restored to a fresh directory after deleting the original folders, including an approved linked PDF. Verified relocation, safety archives, failed saves, canceled backup, corrupted data and private migration from schema 8. The desktop suite passed 34 tests. The browser rerun passed 359 tests and 77 production fixtures. Electron smoke created and restored an archive. No live user data was used.

## ATT-04 verification

Added the transaction dialog, bulk association, explicit local availability check, report access and sandboxed viewer. The viewer renders bytes on canvas without document scripts or remote resources. The 360 browser tests include cancellation, background clicks, read-only detail and shared documents. Electron smoke rendered a PDF in the isolated viewer. The production switch stays off until ATT-07.

## ATT-05 verification

CSV and Excel support optional numbered columns, approval, folder selection, relink, retain and skip. The import tests exercise both repositories, failed preparation and retry, invalidated previews, Unicode filenames, account changes and native batch cleanup. Browser tests passed 362/362 plus the 77-test Cash Flow gate on rerun. Desktop tests passed 35/35.

## ATT-06 verification

Isolated darwin-arm64 TallyStick v0.4.1.0014, Electron 43.3.0, schema 9, 1.46 MB initial bundle. The 364 browser tests and 77 production fixtures passed on rerun (intermittent Cash Flow XLSX byte equality failure). All 38 host tests passed including 50 MiB streaming, sibling books, simulated ENOSPC, interrupted activation, missing documents and malformed archives. npm run desktop:smoke exercised the renderer and viewer. After building both targets, node scripts/package-desktop.mjs --smoke exercised the packaged app in a temporary profile. It imported synthetic managed and linked receipts, removed the source to simulate a disconnected drive, verified availability, rendered a PDF and restored a complete archive. No physical drive was disconnected. macOS logged a sandbox extension warning during temporary bundle launch. No installed package or live book was used.

## ATT-07 verification

Enabled desktop attachments and confirmed the production path without a renderer smoke override. Updated the README, product specification, architecture, ADR-004, tracker and rental template. The four CSV examples match the ten-column header. Desktop host tests passed 38/38. Browser tests passed 364/364 and the production fixture gate passed 77/77 twice after isolating Cash Flow XLSX formats from earlier spreadsheet reads. The final regression exercises a custom spreadsheet format between exports. TypeScript, dependency checks, production build (1.46 MB initial), isolated Electron and temporary macOS arm64 package v0.4.1.0014 passed. The package test simulates unavailable originals and removes its temporary bundle. No installer was published.

## ATT-07 verification

Enabled desktop attachments and confirmed the production path without a renderer smoke override. Updated the README, product specification, architecture, ADR-004, tracker and rental template. The four CSV examples match the ten-column header. Desktop host tests passed 38/38. Browser tests passed 364/364 and the production fixture gate passed 77/77 twice after isolating Cash Flow XLSX formats from earlier spreadsheet reads. The final regression exercises a custom spreadsheet format between exports. TypeScript, dependency checks, production build (1.46 MB initial), isolated Electron and temporary macOS arm64 package v0.4.1.0014 passed. The package test simulates unavailable originals and removes its temporary bundle. No installer was published.
