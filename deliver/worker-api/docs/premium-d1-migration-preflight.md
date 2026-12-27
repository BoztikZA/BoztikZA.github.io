# Premium D1 migration preflight and recovery runbook

**Status: preparation only. This document does not authorize production changes.**

Target: Cloudflare D1 database `boztik-deliver` (`280c1ef6-fdd7-4dda-90d9-55686e25ea2f`).

Expected production baseline: `0040_spotlight_cleanup_retries.sql`.

Premium migration set: `0041` through `0053` (13 files). The read-only Premium readiness endpoint must remain blocked until every required migration and schema element is present. Checkout and Premium admin writes are deliberately fail-closed before then.

## Non-negotiable safety rules

- Do not run `npm run db:migrate:remote` as a casual deploy step. It applies every pending migration in the configured directory, not only Premium migrations.
- Do not run `npx wrangler d1 migrations apply boztik-deliver --remote` until this runbook has been completed, the exact pending migration list has been reviewed, and Clint has explicitly approved the production migration.
- Never run the migration against production as part of CI, a preview deploy, or an automated release.
- Do not put SQL exports, credentials, payment data, learner data, or backup hashes containing sensitive operational context into Git.
- The D1 export and restore operations affect the whole database, not only Premium tables.

## Phase 1 — offline code and migration validation

From `deliver/worker-api`:

```bash
npm ci
npm run db:premium:preflight
```

The preflight is offline-only. It:
- checks the exact Premium migration filenames and sequence 0041–0053;
- checks for duplicate migration numbers and the expected 0040 baseline file;
- replays every repository migration in an isolated in-memory SQLite database;
- runs SQLite integrity and foreign-key checks;
- verifies the resulting Premium table/column contract;
- prints byte counts and SHA-256 checksums for each Premium migration.

Review and retain the JSON output with the change/release record. A checksum change after review means the migration content changed and requires a fresh review.

## Phase 2 — inspect the live database (read-only)

Confirm the configured database name and UUID match the target above. Then run:

```bash
npx wrangler d1 info boztik-deliver
npx wrangler d1 migrations list boztik-deliver --remote
npx wrangler d1 time-travel info boztik-deliver
```

Capture the output, especially:
- D1 backend/version and database identity;
- the complete applied/pending migration list;
- the current Time Travel bookmark and timestamp;
- the account's actual Time Travel retention window.

The known baseline was 0040, but do not rely on this document as a substitute for a fresh live read. Stop if the live ledger is not exactly the reviewed baseline plus the expected pending set. Stop if an unexpected migration is pending or applied.

## Phase 3 — create and verify a separate SQL export

Use a timestamped filename outside the repository:

```bash
npx wrangler d1 export boztik-deliver --remote --output=./private-backups/boztik-deliver-pre-premium-YYYYMMDD-HHmm.sql
```

Confirm the export command exits successfully and the file is non-empty. Then replay and verify the export locally:

```bash
npm run db:premium:verify-backup -- ./private-backups/boztik-deliver-pre-premium-YYYYMMDD-HHmm.sql
npm run db:premium:rehearse-backup -- ./private-backups/boztik-deliver-pre-premium-YYYYMMDD-HHmm.sql
```

The verifier checks that the SQL can be replayed into an isolated in-memory SQLite database, SQLite integrity and foreign-key checks pass, the migration ledger exists, and its latest migration is the expected 0040 baseline. It prints the file size and SHA-256, but never prints database contents.

The rehearsal command then restores the same export into a separate in-memory database and applies only the reviewed Premium migrations 0041–0053 in lexical order. It compares every pre-existing table's row count before and after, verifies that existing certificate rows remain free certificates with null Premium digests, confirms the new Premium tables are empty at this baseline, and runs integrity and foreign-key checks again. It prints aggregate counts and migration checksums only; it never prints learner, payment, delivery or other row contents and never modifies the original export.

The local SQL replay is capped at 512 MiB to avoid unbounded memory use. For a larger export, do not skip verification: perform a separately approved restore rehearsal into a disposable D1 database, import the SQL there, and compare schema and representative aggregate counts. Creating a disposable remote database is itself a Cloudflare resource change and needs approval.

Store the export in encrypted, access-controlled storage outside Git and outside the public website. Record its exact path, UTC timestamp, byte size, SHA-256, and who verified it. A file existing is not proof that it is restorable.

**Important:** D1 export can temporarily block other database requests. Schedule the export during a quiet maintenance window and confirm the site is healthy afterwards.

## Phase 4 — review migration-specific data impact

Before any production approval, review the SQL and record pre-migration aggregate counts for the affected tables:

| Migration | Impact to review |
|---|---|
| 0041 | Creates lesson visit tracking; existing free Learning progress is intended to remain untouched. |
| 0042 | Creates Premium purchase, entitlement, event, and webhook tables. |
| 0043 | Creates Premium publication metadata and workbook download history; does not move R2 objects. |
| 0044 | Creates Premium exam-attempt history. |
| 0045 | Creates durable Premium lesson progress tables. |
| 0046 | Closes older duplicate open exam attempts, keeping the newest per learner/course, then adds a unique partial index. Review the number of duplicate open attempts first. |
| 0047 | Rebuilds three Premium progress tables and copies legacy rows with an empty content digest. Compare row counts before/after. |
| 0048–0049 | Adds exam option-order data and review-unlock tracking. |
| 0050 | Adds Premium source and content digests to existing certificate rows; existing certificates default to `free`. |
| 0051 | Adds payment reversal fields and rebuilds the entitlement table to allow `reversal` as a revocation source. Compare entitlement row counts and key aggregates. |
| 0052 | Adds exam draft versioning. |
| 0053 | Adds the storage provider column defaulting existing publication rows to `r2`; it does not upload or move workbook files to Supabase. |

Stop if the affected data counts or duplicate-attempt cleanup are unexpected. Migrations 0046, 0047, and 0051 deserve explicit review because they update or rebuild existing rows/tables.

## Phase 5 — production change gate (not yet approved)

Only after phases 1–4 are complete:
1. Agree on a maintenance window and announce that Learning writes may be interrupted.
2. Confirm the exact pending migration set is only 0041–0053 and no unrelated migration will be applied.
3. Capture a fresh Time Travel bookmark immediately before the migration; record it with the export checksum.
4. Confirm the SQL export was independently verified and the restore operator has access.
5. Obtain explicit approval from Clint for this exact production migration window.
6. Only then consider applying the reviewed migration batch using Wrangler. The command applies all pending migrations, so re-check the list immediately before execution.

No production command is included in the automated preflight and no command should be run from this document without the approval above.

## Phase 6 — post-migration verification

Immediately after an approved migration:
- re-run `npx wrangler d1 migrations list boztik-deliver --remote` and confirm 0041–0053 are recorded in order;
- call the authenticated Command Centre Premium database-readiness view and confirm all migrations, tables, and required columns are present;
- compare pre/post row counts for `learning_premium_lesson_visits`, `learning_premium_lesson_checks`, `learning_premium_lesson_completions`, `learning_entitlements`, and `learning_certificates`;
- confirm existing certificate rows remain `certificate_source='free'`;
- confirm all existing Premium content rows (if any) remain `storage_provider='r2'`;
- confirm no R2 objects were deleted or moved;
- exercise a controlled, non-customer test path for course publication, enrolment, workbook delivery, exam, certificate, and payment reconciliation before opening checkout;
- check Worker errors, D1 query errors, and site health before lifting the maintenance window.

A green readiness endpoint proves schema presence, not complete course publication or end-to-end sale readiness.

## Recovery and rollback decision

Prefer a forward corrective migration when the schema can be repaired safely and data remains intact. Do not improvise SQL in production.

Cloudflare D1 Time Travel restore is destructive: it rewinds the entire D1 database to a point in time and discards all writes after that point. It is not a Premium-only rollback. Because this database also serves existing Deliver, free Learning, analytics, and Spotlight data, a restore can erase unrelated customer activity created after the bookmark.

If a Time Travel restore is being considered:
- stop application writes and customer traffic first using an explicitly approved operational procedure;
- identify and record the exact pre-migration bookmark/time;
- confirm the restore is inside the plan's retention window;
- have a second operator review the target bookmark and the data-loss window;
- obtain explicit approval for the destructive restore;
- preserve the returned previous bookmark so the restore can be undone if needed;
- after restore, re-check the entire application, not just Premium.

Do not treat re-importing the SQL export into the live database as a simple rollback: the export contains the whole database and can conflict with existing tables or duplicate data. Rehearse any restore path against a disposable database first.

## Current known state

At the last read-only production inspection, the ledger ended at 0040 and the Premium tables were absent. No Premium migrations have been applied by this work. This runbook and its preflight are preparatory only; they do not change D1, R2, Supabase, Worker secrets, or production traffic.
