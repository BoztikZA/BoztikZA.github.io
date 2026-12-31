# Proposal: update the Premium remote-migration guard for the real production baseline (0053)

Status: **proposal for the owner of the Premium release work. No guard or script was changed.** Production-state facts come from read-only queries on `d1_migrations` and `sqlite_master` (2026-12-31 UTC): latest applied migration `0053_learning_premium_storage_provider.sql`; 0054, 0055 and 0056 not applied. Re-measure before any release.

## 1. The defect
`npm run db:migrate:remote` runs `scripts/premium-d1-remote-migration-guard.mjs`, which requires a verified pre-migration backup. That verification is hard-wired to the **first** Premium release (0040 → 0056):

| Where | What it demands |
|---|---|
| `premium-d1-remote-migration-guard.mjs` line 38 | `EXPECTED.baseline = "0040_spotlight_cleanup_retries.sql"` |
| same file, line 94 | backup output must have `latestMigration === EXPECTED.baseline` and `premiumMigrationsApplied === 0` |
| `premium-d1-migration-preflight.mjs` lines 20 and 139-142 (`--verify-backup`) | latest ledger name must equal the 0040 baseline, and **no** ledger row between `0041_…` and `0056_…` may exist |

A correct, current production backup has latest = 0053 and 13 rows in 0041–0053. It fails both checks, so the guard refuses every real remote migration from today. This is safe-by-failure (no migration can be applied wrongly), but it means the Premium 0054–0056 release, and every later release including Spotlight 0057, cannot go through the guarded path until it is updated.

Separately, the offline rehearsal scripts (`premium-d1-backup-rehearsal*.mjs`, `premium-d1-migration-data-preservation-test.mjs`) legitimately rehearse the historical 0040 → 0056 path on fixtures. They should stay as they are.

## 2. Proposed change (small, reviewable, keeps every safety property)
Generalise "baseline" from one hard-coded historical value to "the last migration applied in production before this release":

1. Set the guard's `EXPECTED.baseline` and the preflight's baseline for the **next** release to `0053_learning_premium_storage_provider.sql` (explicit constant, reviewed in the PR; do not derive it from the live database, which would let a wrong state validate itself).
2. In `--verify-backup`, replace "no ledger row in 0041–0056" with the stronger and release-agnostic check: **no ledger row sorts after the baseline**, so none of the pending migrations is already applied.
3. Add: the backup's applied migration names must be exactly the repository's migration files up to and including the baseline (same names, in order, allowing the repository's two known duplicate prefixes). This catches a backup from the wrong database or a drifted ledger, which the old check could not.
4. Rename the output field `premiumMigrationsApplied` to `pendingMigrationsApplied` (value must be 0) and update `defaultVerifyBackup`.
5. Keep unchanged: the CI/automation refusal, database name and ID pinning, the 24-hour backup age, the digest over every migration file, the live `wrangler d1 migrations list` review, and the separate confirmation of database ID, migration digest and pending-list digest.
6. Update `premium-d1-remote-migration-guard-test.mjs` and `premium-production-preflight-test.mjs` fixtures to the new baseline, and add tests: a 0053 backup passes; a 0040 backup now fails; a backup that already contains 0054 fails; a backup with a missing or unknown ledger row fails.
7. After every successful release, bump the baseline constant in the same PR that records the release, so it never goes stale silently. Consider a CI check that fails when a migration file sorts after the baseline but is not in an explicit `PENDING_RELEASE` list, which would have flagged this defect when 0053 was applied.

Because the digest covers every migration file, the guard update, the 0054-0056 files and (later) Spotlight's 0057 must all be final before the digest is recomputed.

## 3. Pre-release data check for 0055 (not run)
`0055_learning_premium_purchase_claims.sql` creates a **UNIQUE** partial index on `learning_purchases(learner_id, course_slug) WHERE learner_id IS NOT NULL AND status IN ('pending','approved')`. If production already contains two open purchases for the same learner and course, that statement fails. D1 migrations apply in order and stop at the first failure, so 0054 would be applied and 0055 would not, leaving production in a partial state with a different pending list.

Before the release, the release owner should run this aggregate (returns one number, no personal data) against production or a fresh backup and require `0`:

```sql
SELECT COUNT(*) AS conflicting_groups FROM (
  SELECT 1 FROM learning_purchases
   WHERE learner_id IS NOT NULL AND status IN ('pending','approved')
   GROUP BY learner_id, course_slug HAVING COUNT(*) > 1);
```

I did not run it: it reads a payments table, which is outside the ledger-and-schema scope that was approved. 0054 and 0056 only add nullable columns (and one index on an events table), so they carry no comparable data risk.

## 4. Coordination
- #535 and #538 add migrations whose numbers collide with 0054-0056 and sit inside the pinned Premium window. Their authors must renumber them (to 0057 or above) and update the pinned lists; this proposal does not do that and no one has been contacted.
- Spotlight 0057 is released afterwards and separately (decision recorded by Clint). See `spotlight-membership-migrations.md`.
