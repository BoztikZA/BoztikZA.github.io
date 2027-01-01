# Premium isolated D1 restore rehearsal

## Purpose and safety boundary

This procedure closes the gap between offline SQLite verification and a real Cloudflare D1 recovery rehearsal. It is for a **dedicated non-production Worker and D1 database only**. It must never target `boztik-deliver-api`, `boztik-deliver`, the production R2 bucket, or the production hostname.

The automated preflight is read-only. It verifies the exact backup, Worker config identity, authenticated Cloudflare account and remote D1 UUID. It does **not** import SQL, apply migrations, deploy a Worker, change secrets, or modify any database. A successful preflight is not evidence that a restore has occurred.

## Required isolated resources

Create or identify these separately from production:

- A Worker whose name includes an explicit marker such as `rehearsal`, `staging`, or `test`.
- A dedicated D1 database with a unique UUID and a name that also includes an explicit non-production marker (for example, `boztik-deliver-rehearsal`).
- A separate Wrangler TOML config file. Its single D1 binding must point to that database. Do not copy production routes, production R2 bindings, production secrets, or production hostnames into it.
- A separate R2 bucket if the rehearsal Worker requires R2. Its name must include an explicit non-production marker; never bind `boztik-deliveries`.
- Do not configure custom routes on the rehearsal Worker. Use its `workers.dev` hostname to prevent accidental traffic routing.
- A Cloudflare account identity with access to the isolated resources. Record the account ID privately; never paste credentials or secrets into chat.

The source production D1 identity is documented in the repository and hard-blocked by the preflight. The target database ID must be independently checked in Cloudflare before any restore is approved.

## Phase 1 — verify a fresh production-baseline backup locally

1. Export a fresh source D1 SQL backup using the approved operator procedure. At the current production baseline, the `d1_migrations` ledger must end at `0053_learning_premium_storage_provider.sql`. Keep the file outside the Git repository and restrict file permissions.
2. Do not edit the export. Calculate its SHA-256 and record the export time.
3. Require a backup less than 24 hours old for the rehearsal.
4. From `deliver/worker-api`, run:
   ~~~sh
   node scripts/premium-d1-backup-rehearsal-0053.mjs /secure/path/backup.sql
   ~~~
5. Confirm the report identifies baseline `0053_learning_premium_storage_provider.sql`, replays exactly migrations `0054`, `0055` and `0056`, reports `integrity: "ok"`, zero foreign-key violations, unchanged baseline rows/views/triggers/indexes, and all required Premium columns/indexes. The expected row counts include the three new `d1_migrations` entries that Wrangler records when those migrations are applied remotely. Preserve the redacted report securely.

The older `premium-d1-backup-rehearsal.mjs` verifies the historical pre-Premium `0040` baseline through `0056`; it is not a substitute for a fresh production backup at `0053`. Likewise, `premium-d1-backup-verify-0056.mjs` expects an already migrated `0056` backup and must not be used to validate a fresh `0053` production export.

## Phase 2 — read-only isolated target preflight

Use the isolated TOML file, not `wrangler.toml`. The config must contain exactly one D1 binding; the Worker, D1 and any R2 resource names must carry explicit non-production markers. The config must not declare custom routes or reference the production R2 bucket or hostname.

Run the preflight from `deliver/worker-api` (replace placeholders locally; do not share the account ID or private paths):

```sh
node scripts/premium-d1-isolated-restore-preflight.mjs \
  --config /secure/path/wrangler.rehearsal.toml \
  --database-name boztik-deliver-rehearsal \
  --database-id <isolated-d1-uuid> \
  --confirm-account-id <cloudflare-account-id> \
  --backup /secure/path/backup.sql \
  --confirm-backup-sha256 <64-character-sha256>
```

Expected result: `READY_FOR_SEPARATELY_APPROVED_ISOLATED_RESTORE`, with the authenticated account and exact UUID confirmed, `remoteTargetEmpty: true`, `remoteSchemaObjectsFound: 0`, `remoteMutationPerformed: false` and `restorePerformed: false`. The preflight queries the remote SQLite catalogue and refuses if any user table, index, view or trigger exists, or if emptiness cannot be established. It explicitly excludes Cloudflare's internal `_cf_KV` catalogue table, which can appear in `sqlite_master` even when Cloudflare reports `num_tables: 0`; it does not broadly ignore other `_cf_` names. Any mismatch is a hard stop. Do not work around a refusal by editing the guard or pointing it at production.

## Phase 3 — separately approved restore (manual operation)

**This phase is intentionally not automated by the preflight.** Before executing any restore or migration, the operator must present the exact isolated account ID, database name and UUID, Worker name, fresh baseline-0053 backup SHA-256, backup age, successful 0053-to-0056 offline rehearsal report, and preflight output for owner approval.

After explicit approval for that exact target only:

1. Confirm the isolated database contains no valuable data; the restore/import is destructive to that target.
2. Import the fresh `0053` SQL backup using the approved Wrangler D1 SQL import/execute procedure with the explicit isolated config and database name. Never use the production config.
3. Apply only the three pending migrations `0054`–`0056` to the isolated D1:
   ~~~sh
   npx wrangler d1 migrations apply boztik-deliver-rehearsal --remote --config /secure/path/wrangler.rehearsal.toml
   ~~~
   Confirm the CLI target and UUID before proceeding. Because the restored ledger ends at `0053`, only `0054`, `0055` and `0056` should be pending. If any earlier migration is offered, stop.
4. Run the read-only post-restore schema/index verifier from `deliver/worker-api`:
   ~~~sh
   npm run db:premium:isolated-restore-verify -- \
     --config /secure/path/wrangler.rehearsal.toml \
     --worker boztik-deliver-api-rehearsal \
     --database-name boztik-deliver-rehearsal \
     --database-id <isolated-d1-uuid> \
     --confirm-account-id <cloudflare-account-id>
   ~~~
   It confirms the authenticated account and exact D1 UUID, all Premium migrations through `0056`, every Premium runtime table and required column, and all critical partial unique indexes. It emits schema/identity status only, not learner or payment rows.
5. Run the row-count postflight in Phase 4 using the same raw baseline-0053 backup and SHA. It compares the restored D1 against expected counts derived by replaying `0054`–`0056` in memory.
6. Run the Worker against the isolated D1 only. Verify health, authenticated database readiness, representative read paths, and that no production hostname or production storage is used.
7. Record start/end timestamps, exact Worker build SHA, database UUID, backup SHA, command outcomes, verification results and any recovery limitations. Redact learner identifiers, emails, tokens, purchase references and secrets.

If any identity, ledger, count, schema, index or health check differs from expectation, stop. Do not point production traffic at the rehearsal Worker and do not attempt a production restore.

## Phase 4 — read-only post-restore row-count verification

After the separately approved isolated restore and migration replay, run the postflight verifier with the same raw baseline-0053 backup, isolated Wrangler config, D1 name/UUID, account ID and exact backup SHA used in the preflight:

~~~sh
npm run db:premium:isolated-restore-postflight -- \
  --config /secure/path/wrangler.rehearsal.toml \
  --database-name boztik-deliver-rehearsal \
  --database-id <isolated-d1-uuid> \
  --confirm-account-id <cloudflare-account-id> \
  --backup /secure/path/backup.sql \
  --confirm-backup-sha256 <64-character-sha256>
~~~

The verifier reads the same fresh production-baseline `0053` SQL backup used for the rehearsal. It replays exactly `0054`–`0056` in an in-memory SQLite database to derive expected table counts; it does not create or modify a migrated backup file. It then verifies the authenticated account and exact isolated D1 UUID and issues read-only queries to confirm the remote `0056` ledger, exact table set, required tables/columns, all critical partial unique/claim indexes, SQLite `integrity_check`, zero `foreign_key_check` violations, and aggregate row counts. The expected `d1_migrations` count includes the three entries Wrangler records during remote migration apply. Missing/extra tables, altered/missing indexes, integrity or foreign-key failures, count mismatches or any identity/schema error are hard failures. It never imports, writes, migrates or deploys.

## Acceptance criteria

- [ ] Fresh source backup at baseline 0053 independently verified with exact offline replay of 0054–0056.
- [ ] Read-only preflight confirms authenticated account, exact non-production D1 UUID, and zero existing user schema objects.
- [ ] Restore performed only after separate explicit approval.
- [ ] Only migrations 0054–0056 applied to the isolated target; migration ledger, schema, critical indexes and aggregate row counts match the offline rehearsal.
- [ ] Existing baseline aggregate counts and critical read paths reconcile.
- [ ] Read-only postflight confirms the exact migration ledger/table set, complete schema-object manifest and definitions (excluding only Cloudflare's internal `_cf_KV` table), required columns and critical indexes, SQLite integrity, zero foreign-key violations, and all aggregate row counts.
- [ ] Isolated Worker health and authenticated readiness checks pass.
- [ ] Evidence is retained without learner PII, payment identifiers or secrets.

Until the restore phase is actually performed and evidence recorded, the release status remains **offline backup verified; live D1 restore rehearsal outstanding**.
