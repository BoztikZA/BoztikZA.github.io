# Remote D1 migration command guard

**Status: safeguard only. This document and the guard do not authorize any production change.**

`npm run db:migrate:remote` runs `scripts/premium-d1-remote-migration-guard.mjs`. The guard is command-level protection only; it is not a security boundary.

Target: D1 database `boztik-deliver`, ID `280c1ef6-fdd7-4dda-90d9-55686e25ea2f`.

## Two-step review and apply ceremony

The command with no arguments is **review-only**. It never applies migrations.

1. Complete the runbook in `premium-d1-migration-preflight.md`: offline preflight, live read-only inspection, fresh SQL export, backup replay verification and data-impact review.
2. Print the local migration digest: `npm run db:migrate:remote:digest`. This reads local files only and authorizes nothing.
3. Set the required environment values in the operator's own shell. The plan-reviewed digest must exactly match the current digest; the backup must be outside the repository, replay-verified, under 24 hours old and match its confirmed SHA-256.
4. Run `npm run db:migrate:remote` with no arguments. The guard verifies the authenticated Wrangler account, verifies the live D1 UUID, retrieves the remote migration list, displays the actual output, and prints:
   - target database ID;
   - local migration digest;
   - SHA-256 of the exact remote migration-list output.
5. **Stop and inspect the displayed list.** Confirm that the pending migrations are exactly the reviewed set (for the initial Premium release, the expected pending set is 0041–0056). If anything is unexpected, do not continue.
6. Only after inspection, run a separate command, manually copying the three values printed by the review-only command:

```sh
npm run db:migrate:remote -- --confirm-database-id "<displayed database ID>" --confirm-migration-digest "<displayed local migration digest>" --confirm-pending-list-digest "<displayed pending-list SHA-256>"
```

The second invocation independently rechecks the authenticated account and live database, retrieves and displays the list again, and compares all three values. It applies only if the target ID, local migration digest and exact pending-list output still match. A changed list, changed migration file, wrong value, failed command, empty list or interrupted process exits without applying.

There is no environment-variable approval phrase and no automatic confirmation. Merely listing migrations never applies them. The second command is a separate, deliberate operator action. Interrupting the review-only stage, or the confirmation stage before Wrangler apply is launched, cannot apply migrations. Once Wrangler has started applying migrations, an interruption can leave a partially applied migration set; do not interrupt that operation, and use the migration-ledger recovery procedure if it fails.

## Authenticated Cloudflare account identity

Before touching D1, the guard runs the read-only `wrangler whoami --json` command and requires the expected account ID to appear in the `accounts[].id` values returned for the currently authenticated Wrangler credentials. It does not treat matching environment variables or repeated typing as identity verification. If Wrangler is unauthenticated, its JSON is malformed, the account list is missing, or the target account is absent, the guard fails closed.

Wrangler documents `whoami --json` as machine-readable authenticated user information, including accounts; its account list reflects accounts available to the active credentials. See the [Wrangler general commands reference](https://developers.cloudflare.com/workers/wrangler/commands/general/).

## Other protections

- Rejects CI and known automation environments (any non-empty CI variable value counts, including `CI=false`).
- Requires the exact D1 database ID, a matching operator-entered account ID, and a strict single-target `wrangler.toml` configuration.
- Binds the plan-reviewed value to a SHA-256 digest of every migration filename and file content.
- Requires a fresh, verified backup at the pre-Premium baseline (0040), outside the Git repository, with matching SHA-256.
- Uses fixed Wrangler argument vectors; operator-supplied text is never passed as a shell command.
- Tests use a Wrangler spy and a stand-in `npx`; they do not access Cloudflare or production.

## What this guard does NOT do

- **It does not prevent every remote migration route.** Anyone with Wrangler and Cloudflare credentials can run `npx wrangler d1 migrations apply boztik-deliver --remote` directly, or use the Cloudflare dashboard or API, and bypass this script. It only protects the npm command.
- **It does not prove the identity of the human operator.** Wrangler verifies which account the active credentials can access; the typed values are an operator ceremony, not cryptographic proof of Clint's approval.
- **It does not replace a verified backup, reviewed migration plan, maintenance plan or explicit approval from Clint.**
- **It is scoped to the initial Premium release.** The backup check expects baseline 0040 and no Premium migrations applied. A later migration requires a new review of this guard.

## Production changes

No remote migration, production write, deployment, secret change or database change was performed. The local reviewed Premium migration set now extends through 0055; production application remains a separately approved operation.
