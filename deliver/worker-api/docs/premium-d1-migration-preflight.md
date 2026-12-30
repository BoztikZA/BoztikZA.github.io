# Premium D1 migration preflight and recovery runbook

**Status: preparation only. This document does not authorize production changes.**

Target: Cloudflare D1 database `boztik-deliver` (`280c1ef6-fdd7-4dda-90d9-55686e25ea2f`).

Expected production baseline: `0040_spotlight_cleanup_retries.sql`.

Premium migration set: `0041` through `0056` (16 files). The read-only Premium readiness endpoint must remain blocked until every required migration and schema element is present. Checkout and Premium admin writes are deliberately fail-closed before then.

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
- checks the exact Premium migration filenames and sequence 0041–0056;
- checks for duplicate migration numbers and the expected 0040 baseline file;
- replays every repository migration in an isolated in-memory SQLite database;
- runs SQLite integrity and foreign-key checks;
- verifies the resulting Premium table/column contract;
- prints byte counts and SHA-256 checksums for each Premium migration.

Review and retain the JSON output with the change/release record. A checksum change after review means the migration content changed and requires a fresh review.

### Migration dependency and rerun notes

Production must be at the verified `0040_spotlight_cleanup_retries.sql` baseline before this batch. The Premium sequence depends on Free Learning schema from `0023_learning_hub.sql`: `0041` adds a learner-linked lesson visit table, and `0050` extends the existing certificate table. `0042`–`0049` add purchase, entitlement, private-content, exam, and progress schema in order; `0051` extends reversal state and rebuilds entitlements; `0052` adds exam draft revisions; `0053` adds an explicit content storage provider defaulting to `r2`; `0054` adds recoverable processing claims to Premium webhook events. `0055` adds a per-purchase reconciliation lease and a partial unique index that prevents overlapping pending/approved checkouts for one learner/course. `0056` adds a separate expiring lease and stores the original return origin for checkout-order creation retries, so simultaneous retries cannot race and the replayed payload remains stable.

`0041`–`0046` and `0049` use `IF NOT EXISTS` for their created objects and are tested for harmless re-execution. Do not manually replay any migration. `0047` rebuilds progress tables, while `0048`, `0050`–`0056` alter existing tables; these are one-time operations tracked by `d1_migrations`. Let Wrangler's migration ledger decide what remains pending and stop if the ledger does not match the approved baseline.

`0046` only creates the one-open-attempt unique index. It intentionally does not expire or submit learner attempts. Duplicate open attempts make index creation fail; stop and reconcile those attempts explicitly without discarding their saved question order or answers. The Premium purchase, entitlement, event, exam, and progress records intentionally do not all use learner foreign keys: payment/history records must survive learner deletion, which is handled by the existing application deletion policy. `0041`'s engagement row does have an `ON DELETE CASCADE` learner foreign key.

### Expected schema after 0041–0056

The Premium schema must include these new tables:

- `learning_lesson_visits` (server-owned Free Learning engagement timestamps);
- `learning_purchases`, `learning_entitlements`, `learning_entitlement_events`, and `learning_premium_events`;
- `learning_premium_content` and `learning_workbook_downloads`;
- `learning_premium_exam_attempts`;
- `learning_premium_lesson_visits`, `learning_premium_lesson_checks`, and `learning_premium_lesson_completions`;
- `learning_premium_exam_review_unlocks`.

The sequence also adds `reversed_cents` and `reversed_at` to `learning_purchases`; `course_sha256` to each Premium progress table; `option_orders_json` and `draft_version` to `learning_premium_exam_attempts`; `certificate_source`, `course_sha256`, and `exam_sha256` to `learning_certificates`; and `storage_provider` to `learning_premium_content`; `processing_token` and `processing_until` to `learning_premium_events`; and `reconciliation_token` and `reconciliation_until` plus `checkout_create_token` and `checkout_create_until`, plus the persisted `checkout_create_origin`, to `learning_purchases`. Existing certificates default to `free`, existing content defaults to `r2`, and legacy Premium progress rows are retained with an empty content digest.

Critical constraints include unique purchase references and uniqueness for any populated PayPal order/capture IDs, one entitlement per learner/course, one open exam attempt per learner/course, one pending/approved checkout per learner/course, and the schema checks on payment state, entitlement/revocation state, certificate source, and storage provider. The offline preflight checks the required table/column contract; the authenticated read-only readiness endpoint checks the live runtime contract. Neither check implies that private course content has been imported.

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

The rehearsal command then restores the same export into a separate in-memory database and applies only the reviewed Premium migrations 0041–0056 in lexical order. It compares every pre-existing table's row count before and after, verifies that existing certificate rows remain free certificates with null Premium digests, confirms the new Premium tables are empty at this baseline, and runs integrity and foreign-key checks again. It prints aggregate counts and migration checksums only; it never prints learner, payment, delivery or other row contents and never modifies the original export.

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
| 0046 | Adds a unique partial index allowing at most one open Premium attempt per learner/course. It does not rewrite attempts. If duplicates exist, index creation fails; stop and reconcile them through an explicitly approved learner-safe process, then rehearse again. |
| 0047 | Rebuilds three Premium progress tables and copies legacy rows with an empty content digest. Compare row counts before/after. |
| 0048–0049 | Adds exam option-order data and review-unlock tracking. |
| 0050 | Adds Premium source and content digests to existing certificate rows; existing certificates default to `free`. |
| 0051 | Adds payment reversal fields and rebuilds the entitlement table to allow `reversal` as a revocation source. Compare entitlement row counts and key aggregates. |
| 0052 | Adds exam draft versioning. |
| 0053 | Adds the storage provider column defaulting existing publication rows to `r2`; it does not upload or move workbook files to Supabase. |
| 0054 | Adds a short-lived claim token and expiry to Premium webhook events, allowing one active processor and recovery after a crashed worker lease expires. |
| 0055 | Adds a recoverable per-purchase reconciliation lease and prevents more than one pending/approved checkout per learner/course. |
| 0056 | Adds a dedicated checkout-create lease and persisted return origin for safe, bounded PayPal idempotent recovery. |

If migrations 0041–0054 are already applied and 0055 is the only pending migration, run this read-only duplicate check against production before applying 0055:
```sql
SELECT learner_id, course_slug, COUNT(*) AS open_purchases
FROM learning_purchases
WHERE learner_id IS NOT NULL AND status IN ('pending', 'approved')
GROUP BY learner_id, course_slug
HAVING COUNT(*) > 1;
```
It must return no rows. If it returns duplicates, stop and review each payment against PayPal before applying 0055; do not delete or auto-fail financial records to force the index through. If the complete 0041–0056 batch is pending from the verified 0040 baseline, `learning_purchases` does not yet exist and will be created empty by migration 0042, so this query is not applicable before the batch. A ledger/schema mismatch is a stop condition, not a reason to skip verification.

Stop if the affected data counts are unexpected. Migration 0046 must not close or otherwise mutate an in-progress attempt; duplicate open attempts must block the migration for manual, learner-safe reconciliation. Migrations 0047 and 0051 rebuild tables and deserve explicit review.

## Phase 5 — production change gate (not yet approved)

Only after phases 1–4 are complete:
1. Agree on a maintenance window and announce that Learning writes may be interrupted.
2. Confirm the exact pending migration set is only 0041–0056 and no unrelated migration will be applied.
3. Capture a fresh Time Travel bookmark immediately before the migration; record it with the export checksum.
4. Confirm the SQL export was independently verified and the restore operator has access.
5. Obtain explicit approval from Clint for this exact production migration window.
6. Only then consider applying the reviewed migration batch using Wrangler. The command applies all pending migrations, so re-check the list immediately before execution.

No production command is included in the automated preflight and no command should be run from this document without the approval above.

## Phase 6 — post-migration verification

Immediately after an approved migration:
- re-run `npx wrangler d1 migrations list boztik-deliver --remote` and confirm 0041–0056 are recorded in order;
- call the authenticated Command Centre Premium database-readiness view and confirm all migrations, tables, and required columns are present;
- compare pre/post row counts for `learning_premium_lesson_visits`, `learning_premium_lesson_checks`, `learning_premium_lesson_completions`, `learning_entitlements`, and `learning_certificates`;
- confirm existing certificate rows remain `certificate_source='free'`;
- confirm all existing Premium content rows (if any) remain `storage_provider='r2'`;
- confirm no R2 objects were deleted or moved;
- exercise a controlled, non-customer test path for course publication, enrolment, workbook delivery, exam, certificate, and payment reconciliation before opening checkout;
- check Worker errors, D1 query errors, and site health before lifting the maintenance window.

### SQL verification checklist

Run these read-only checks against the verified database after migration. Do not copy row contents into a PR or public issue.

```sql
SELECT id, name
FROM d1_migrations
WHERE name IN (
  '0041_learning_lesson_engagement.sql',
  '0042_learning_premium.sql',
  '0043_learning_premium_content.sql',
  '0044_learning_premium_exam.sql',
  '0045_learning_premium_progress.sql',
  '0046_learning_premium_exam_integrity.sql',
  '0047_learning_premium_progress_versions.sql',
  '0048_learning_premium_exam_option_orders.sql',
  '0049_learning_premium_exam_review_unlocks.sql',
  '0050_learning_premium_certificates.sql',
  '0051_learning_premium_payment_reversals.sql',
  '0052_learning_premium_exam_draft_versions.sql',
  '0053_learning_premium_storage_provider.sql',
  '0054_learning_premium_webhook_claims.sql',
  '0056_learning_premium_checkout_recovery.sql'
)
ORDER BY id;

SELECT reference, COUNT(*) AS copies
FROM learning_purchases GROUP BY reference HAVING COUNT(*) > 1;
SELECT paypal_order_id, COUNT(*) AS copies
FROM learning_purchases WHERE paypal_order_id IS NOT NULL
GROUP BY paypal_order_id HAVING COUNT(*) > 1;
SELECT paypal_capture_id, COUNT(*) AS copies
FROM learning_purchases WHERE paypal_capture_id IS NOT NULL
GROUP BY paypal_capture_id HAVING COUNT(*) > 1;
SELECT learner_id, course_slug, COUNT(*) AS copies
FROM learning_entitlements GROUP BY learner_id, course_slug HAVING COUNT(*) > 1;
SELECT learner_id, course_slug, COUNT(*) AS open_attempts
FROM learning_premium_exam_attempts WHERE submitted_at IS NULL
GROUP BY learner_id, course_slug HAVING COUNT(*) > 1;

SELECT COUNT(*) AS non_free_or_modified_free_certificates
FROM learning_certificates
WHERE certificate_source <> 'free' OR course_sha256 IS NOT NULL OR exam_sha256 IS NOT NULL;
SELECT storage_provider, COUNT(*) AS publications
FROM learning_premium_content GROUP BY storage_provider;
```

Run the migration-ledger query and `SELECT` checks through Wrangler/D1. Wrangler's D1 execution rejected `PRAGMA integrity_check` and `PRAGMA foreign_key_check` with `SQLITE_AUTH` in the disposable local test, so this runbook does not prescribe those statements against remote D1. Integrity and foreign-key checks are instead run against the isolated SQLite databases by the offline migration preflight and backup verifier/rehearsal. The migration query must return exactly the 15 names above in order; duplicate queries must return no rows; existing certificates must remain `free` with null Premium digests; and existing content rows must remain on `r2`. Compare pre/post aggregate row counts recorded during preflight. Use the authenticated readiness endpoint to verify the full required-column contract. These checks do not prove a content import or checkout readiness.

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

## Separate release gates

Schema readiness alone does not enable a sale. Keep the Premium feature flag and checkout disabled; do not change PayPal credentials/environment, grant entitlements manually, deploy the Worker or Pages site, or publish course material as part of this database PR. The Cybersecurity lessons, exam bank, and workbook still require separately reviewed private source/materials, private R2 upload, manifest/hash reconciliation, and an approved Worker release. No R2 or Supabase content migration is part of this sequence.

## Current known state

The last production state recorded in this runbook was migration 0040 with Premium tables absent. No live production inspection was performed for this change; verify the current ledger and schema using Phase 2 before planning any migration. No Premium migrations have been applied by this work. This runbook and its preflight are preparatory only; they do not change D1, R2, Supabase, Worker secrets, or production traffic.
