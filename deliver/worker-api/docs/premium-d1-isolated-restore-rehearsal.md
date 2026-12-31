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

## Phase 1 — verify the source backup locally

1. Export the source D1 SQL backup using the approved operator procedure. Keep it outside the Git repository and restrict file permissions.
2. Do not edit the export. Calculate its SHA-256 and record the export time.
3. Require a backup less than 24 hours old for the rehearsal.
4. From `deliver/worker-api`, run:
   ```sh
   node scripts/premium-d1-backup-verify-0056.mjs /secure/path/backup.sql
   ```
5. Confirm the report ends at `0056_learning_premium_checkout_recovery.sql`, has `integrity: "ok"`, and reports zero foreign-key violations. Preserve the report securely; it contains aggregate table counts and backup metadata.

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

Expected result: `READY_FOR_SEPARATELY_APPROVED_ISOLATED_RESTORE`, with `remoteMutationPerformed: false` and `restorePerformed: false`. Any mismatch is a hard stop. Do not work around a refusal by editing the guard or pointing it at production.

## Phase 3 — separately approved restore (manual operation)

**This phase is intentionally not automated by the preflight.** Before executing any restore, the operator must present the exact isolated account ID, database name and UUID, Worker name, backup SHA-256, backup age, and preflight output for owner approval.

After explicit approval for that exact target only:

1. Confirm the isolated database contains no valuable data; the restore/import is destructive to that target.
2. Use the approved Wrangler D1 SQL import/execute procedure with the explicit isolated config and database name. Never use the production config, and never run a broad migration or deployment command as part of this restore.
3. Capture the command output. Then run the new read-only post-restore verifier from `deliver/worker-api`:
   ```sh
   npm run db:premium:isolated-restore-verify -- \
     --config /secure/path/wrangler.rehearsal.toml \
     --worker boztik-deliver-api-rehearsal \
     --database-name boztik-deliver-rehearsal \
     --database-id <isolated-d1-uuid> \
     --confirm-account-id <cloudflare-account-id>
   ```
   It confirms the authenticated account and exact D1 UUID, all Premium migrations through `0056`, every Premium runtime table and required column, and both critical partial unique indexes. It emits schema/identity status only, not learner or payment rows. A successful result is `ISOLATED_D1_RESTORE_VERIFIED`; missing or altered items fail closed. The verifier performs read-only D1 queries only. Do not run unsupported PRAGMA checks through remote D1; integrity and foreign-key checks are covered by the offline verifier.
4. Run the Worker against the isolated D1 only. Verify health, authenticated database readiness, representative read paths, and that no production hostname or production storage is used.
5. Record start/end timestamps, exact Worker build SHA, database UUID, backup SHA, command outcomes, verification results and any recovery limitations. Redact learner identifiers, emails, tokens, purchase references and secrets.

If any identity, ledger, count or health check differs from expectation, stop. Do not point production traffic at the rehearsal Worker and do not attempt a production restore.

## Phase 4 — read-only post-restore row-count verification

After the separately approved isolated restore, run the postflight verifier with the same isolated Wrangler config, D1 name/UUID, account ID and exact backup SHA used in the preflight:

```sh
npm run db:premium:isolated-restore-postflight -- \
  --config /secure/path/wrangler.rehearsal.toml \
  --database-name boztik-deliver-rehearsal \
  --database-id <isolated-d1-uuid> \
  --confirm-account-id <cloudflare-account-id> \
  --backup /secure/path/backup.sql \
  --confirm-backup-sha256 <64-character-sha256>
```

The verifier reads the same raw pre-Premium baseline 0040 SQL backup used by the offline rehearsal. It replays the exact 0041–0056 migration sequence in an in-memory SQLite database to derive expected table counts; it does not create or modify a migrated backup file. It then verifies the authenticated account and exact isolated D1 UUID and issues read-only SELECT queries to confirm the remote 0056 ledger, required tables/columns and exact aggregate row counts for all baseline and newly created Premium tables. Missing/extra tables, count mismatches or any identity/schema error are hard failures. It never imports, writes, migrates or deploys. The separate post-restore schema/index verifier and isolated Worker health/read-path checks are still required.


## Acceptance criteria

- [ ] Fresh source backup independently verified through migration 0056.
- [ ] Read-only preflight confirms authenticated account and exact non-production D1 UUID.
- [ ] Restore performed only after separate explicit approval.
- [ ] Migration ledger and schema match migration 0056.
- [ ] Existing baseline aggregate counts and critical read paths reconcile.
- [ ] Isolated Worker health and authenticated readiness checks pass.
- [ ] Evidence is retained without learner PII, payment identifiers or secrets.

Until the restore phase is actually performed and evidence recorded, the release status remains **offline backup verified; live D1 restore rehearsal outstanding**.
