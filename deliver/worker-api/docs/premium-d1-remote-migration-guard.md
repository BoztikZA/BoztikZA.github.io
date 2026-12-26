# Remote D1 migration command guard

**Status: safeguard only. This document and the guard do not authorize any production change.**

`npm run db:migrate:remote` no longer calls Wrangler directly. It runs `scripts/premium-d1-remote-migration-guard.mjs`, which refuses to start unless every condition below holds. When any condition fails, Wrangler is never invoked. The guard is tested for this (in-process with a spy, and in real processes with a stand-in `npx`).

Target: D1 database `boztik-deliver`, ID `280c1ef6-fdd7-4dda-90d9-55686e25ea2f`.

## What this guard does NOT do

- **It does not prevent every remote migration route.** Anyone with Wrangler and Cloudflare credentials can run `npx wrangler d1 migrations apply boztik-deliver --remote` directly, or use the Cloudflare dashboard or API, and bypass this script. The guard only protects the npm command that the older runbooks tell operators to use.
- **The confirmations are typed attestations, not cryptographic proof.** The approval phrase is derived from a public digest, so anyone can compute it. It exists to force a deliberate, reviewable ceremony bound to the exact migration files. It does not prove that Clint approved.
- **It does not parse the pending-migration list.** It prints `wrangler d1 migrations list --remote` for the operator to read before applying. Confirming that exactly 0041–0053 are pending remains a human check (see the main runbook).
- **It is scoped to the Premium release.** The backup check requires the baseline `0040_spotlight_cleanup_retries.sql` with no Premium migrations applied. After Premium is applied, a later migration will need this guard updated and re-reviewed.
- **The live identity check has only been tested against a stand-in.** It reads `wrangler d1 info boztik-deliver --json` and expects a `uuid` field. If real Wrangler output differs, the guard refuses (fail closed). It will not misapprove. No real Wrangler or production call was made while building or testing this.

## Conditions (all must hold)

1. No arguments other than none (apply mode) or exactly `--print-digest`.
2. No CI/automation variable set (`CI`, `GITHUB_ACTIONS`, `CF_PAGES`, `WORKERS_CI`, and others). Any non-empty value counts, including `CI=false`.
3. `CLOUDFLARE_ACCOUNT_ID` is a 32-character account ID, and `BOZTIK_CONFIRM_CLOUDFLARE_ACCOUNT_ID` is typed out and equal to it. The repository does not store the account ID, so the operator supplies it.
4. `BOZTIK_CONFIRM_D1_DATABASE_ID` equals the exact database ID above. The name alone is rejected.
5. `wrangler.toml` has exactly one `[[d1_databases]]` block with the expected name and ID, one `database_id`, and no `[env.*]` sections.
6. `BOZTIK_PLAN_REVIEWED_DIGEST` equals the current release digest, and `BOZTIK_PRODUCTION_APPROVAL` equals `CLINT-APPROVED:` followed by the first 16 characters of that digest. Editing, adding or renaming any migration file changes the digest and invalidates both.
7. `BOZTIK_VERIFIED_BACKUP_PATH` points to a SQL export outside the Git repository that passes the replay verifier (integrity check, foreign-key check, baseline 0040, no Premium migrations), is less than 24 hours old, and whose SHA-256 equals `BOZTIK_CONFIRM_BACKUP_SHA256`.
8. After all of the above, a read-only `d1 info` call must report the expected database ID. Only then does the guard run `migrations list --remote` and `migrations apply --remote`.

## Operator sequence (only with explicit approval from Clint)

1. Complete the runbook in `premium-d1-migration-preflight.md`: preflight, live read-only inspection, fresh export, verified backup, data-impact review. A fresh verified backup and a reviewed plan are required before this guard will proceed.
2. Print the digest: `npm run db:migrate:remote:digest`. This prints one line and nothing else. It reads local files only and authorizes nothing.
3. Review the plan against that digest. Obtain Clint's explicit approval for this exact digest and window.
4. Set the environment variables above in the operator's own shell (never in Git, CI, or a shared file), then run `npm run db:migrate:remote`.
5. Follow the post-migration verification section of the main runbook.

## Production changes

None were made by this change. No remote migration, production read, or Cloudflare API call was run while building or testing it. Migrations 0041–0053 are unchanged.
