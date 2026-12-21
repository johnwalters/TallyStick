# ADR-004 — Versioned backup bundle

## Status

Accepted for desktop schema 9. Extends the initial JSON portability decision.

## Decision

Keep the versioned JSON envelope for portability. All desktop backups, including safety copies, use a standard unencrypted ZIP with a .tallybackup extension. Format 1 contains tallystick.sqlite, documents.csv, manifest.json and managed payloads beneath Attachments. The manifest records application build, schema, company, storage identity, time, counts, external coverage and payload lengths and SHA-256 hashes. External links remain links. Restore also accepts standalone SQLite backups through schema 8, before attachments were introduced. Live databases remain SQLite.

## Consequences

The host stages and independently verifies each archive before publication. Restore rejects unsafe paths, invalid inventories, unsupported versions and broken references. A new book receives a fresh storage ID. Replacement requires a verified safety copy. The archived database is limited to 512 MiB, each document to 50 MiB and the expanded archive to 10 GiB and 10,000 entries. Staging and verification require additional disk space.

A link alone depends on the external source. Anyone with the archive can read its contents. Hashes detect accidental damage without establishing authenticity. See the [recovery guide](../README.md#protect-your-receipts) for extraction and recovery.
