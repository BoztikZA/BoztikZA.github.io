# Spotlight membership: migration dependencies, ordering and release coordination

Status: **proposal for Clint's approval. Nothing in this document has been executed against production.**
Scope: migration `0057_spotlight_membership.sql` (PR #620) and how it relates to Learning Premium migrations and open PRs.

## 1. Production baseline (measured, read-only)

On 2026-12-31 (UTC) the production D1 database `boztik-deliver` (`280c1ef6-fdd7-4dda-90d9-55686e25ea2f`, the same ID pinned in `scripts/premium-d1-remote-migration-guard.mjs`) was queried with `SELECT` only on `d1_migrations` and `sqlite_master`. No write, no migration, no customer table was read (`changed_db: false`, `rows_written: 0`).

| Fact | Value |
|---|---|
| Latest applied migration | `0053_learning_premium_storage_provider.sql` (applied 2026-12-29 19:27 UTC) |
| Learning Premium 0041–0053 | Applied 2026-12-29 19:27 UTC |
| Previous release (Spotlight 2.0 tail) | `0040_spotlight_cleanup_retries.sql`, applied 2026-12-23 |
| Applied 0054, 0055, 0056 | **No** |
| Any object named like `0057`'s tables or indexes | **None** (checked `spotlight_counters`, `_customers`, `_purchases`, `_memberships`, `_membership_events`, `_receipts`, `_paypal_events` and their indexes), so `CREATE ... IF NOT EXISTS` cannot silently skip a same-named object |

This is a point-in-time reading. Re-measure immediately before any release; do not rely on this table later.

**Consequence:** the production baseline is **0053, not 0040**.

## 2. Pending set and ordering

Files on `main` (e99cebb) that production has not applied: `0054_learning_premium_webhook_claims`, `0055_learning_premium_purchase_claims`, `0056_learning_premium_checkout_recovery`. With this PR, `0057_spotlight_membership` is also pending.

- D1 applies pending files in **lexicographic file-name order**; the repo already contains duplicate prefixes (0030, 0033), so a shared prefix is legal.
- `wrangler d1 migrations apply` has **no per-file selection**. Whatever exists in `migrations/` at release time and is not in the ledger is applied.
- `0057` is **independent**: it only creates new tables and indexes and references no other table, so its position relative to 0054–0056 or any other PR's migration is functionally irrelevant. It inserts only into its own `spotlight_counters`. It has no foreign keys to existing tables (financial records must outlive profiles).
- Rollback: `docs/spotlight-membership-0057-rollback.sql` (manual-only; drops only the 7 new tables; must not be used after live payments exist).

## 3. Digest requirements

`computeReleaseDigest()` in `premium-d1-remote-migration-guard.mjs` hashes the database name, the database ID and the SHA-256 of **every** `NNNN_*.sql` file. Therefore:
- Adding `0057` changes the release digest by design. Any `BOZTIK_PLAN_REVIEWED_DIGEST` produced before it is stale and must be regenerated and re-reviewed.
- Any other migration landing on `main` (for example the renumbered #535 or #538) changes it again.
- The digest has no hard-coded value anywhere in the repo, so it needs no edit; it must simply be recomputed on the final release commit with `--print-digest`.

## 4. Guard findings that need an owner (not changed here)

1. **The remote guard's backup check is stale for the next release.** It requires the pre-migration backup to be at `0040_spotlight_cleanup_retries.sql` with `premiumMigrationsApplied === 0` (`premium-d1-remote-migration-guard.mjs`, lines 38 and 94). Production is already at 0053, so for a 0054+ release this check cannot pass as written. The verifier that matches production's current state is `premium-d1-backup-verify-0053.mjs` (expects latest = 0053). The guard needs a reviewed update, owned by the Premium release work, before **any** further production migration.
2. The Premium window in `premium-d1-migration-preflight.mjs`, `premium-production-preflight.mjs` and `premium-d1-backup-rehearsal.mjs` is pinned exactly to 0041–0056 (`/^00(?:4[1-9]|5[0-6])_/`). 0057 is outside it, so it does not affect those checks. CI on 5208c37 passes all of them with 0057 present.
3. `main` already contains Premium code written for 0054–0056, which are not applied in production. Deploying the Worker from `main` before those migrations are applied is a Premium-owner concern; flagged here so it is not missed.

## 5. Conflicts with other open PRs

Verified against all 123 open PRs on 2026-12-31. Migration names that `main` does not have:

| PR | File | Conflict |
|---|---|---|
| #535 | `0054_learning_knowledge_check_keys.sql` | Same prefix as main's 0054; inside the pinned Premium window |
| #538 | `0055_learning_exam_bank_storage.sql`, `0056_learning_attempt_bank_version.sql` | Same prefixes as main's 0055/0056; inside the pinned window |
| #620 (this PR) | `0057_spotlight_membership.sql` | None with `main` |

PRs #416–#463 carry migration names that already exist on `main` (stale stack; no conflict).

By reading the guard code (not executed), #535 and #538 cannot pass the preflight as numbered: they must move to 0057 or higher and the pinned lists must be updated. **This PR does not renumber, edit or comment on those PRs.**

## 6. Proposed coordination plan (needs agreement before anyone renumbers anything)

1. **Reserve** `0057` for Spotlight membership (this PR). If #535 and #538 renumber to `0057` or higher, they take the next free numbers after whichever PR has already merged; a shared prefix is harmless but avoid it for readability.
2. **Order of merging into `main`** is the real control, because the release applies everything present. Proposed: Premium 0054–0056 are applied to production first (after the guard update in 4.1), then Spotlight 0057 is released later in its own migration run, which is only needed once Phase 2 code is ready to deploy. Spotlight's 0057 therefore should **not** be merged to `main` until Premium 0054–0056 are applied in production, or the two must be accepted as one bundled release under one digest.
3. Before any release: re-measure the production ledger, recompute the digest on the release commit, take and verify a fresh backup, and obtain Clint's explicit approval. Production migrations are never run from CI or by the assistant.
4. Open decision for Clint: bundled release (0054–0057 in one run) versus sequential releases (0054–0056, then 0057). The proposal above is sequential, which keeps each release reviewable and each rollback separate.

## 7. Verification status of this plan
- Production ledger and schema-name checks: executed, read-only, results above.
- CI on the merged tree (5208c37): full `npm test` including all Premium guards passed with 0057 present.
- Not executed: `--print-digest` on the final tree, a backup rehearsal that includes 0057, any run against production.
