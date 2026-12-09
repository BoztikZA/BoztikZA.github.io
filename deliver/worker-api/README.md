# Boztik Deliver API (Cloudflare Worker + D1 + R2)

Replaces the Supabase backend for Boztik Deliver. The Worker is the **only** gateway to R2 and D1:
the bucket stays private, the browser never receives an R2 credential/URL, and auth is Worker-owned
(no Cloudflare Access). Frontend: `../../deliver-v3/`. The former Supabase backend and the older
`deliver-v2`/`deliver/worker` transition versions were removed from the repository during the v3 cleanup.

## Operational guarantees

These are enforced by the Worker and covered by dedicated regression tests and the API E2E suite; `npm test` and `npm run test:e2e` are separate commands.
- **3 GB hard cap**, compiled in (`HARD_CAP_BYTES`); config can only lower it. Admission is one atomic SQL
  statement (`used + reserved + incoming <= limit`) evaluated BEFORE any byte is written; fail-closed if the
  ledger is uncertain or R2 is unreachable. Levels: 70 / 85 / 95 / 100 %.
- **Delete order:** R2 objects first; D1 rows only for objects R2 confirmed deleted.
- **24 h expiry:** enforced at read time (an expired delivery is never served, even with a valid signed URL);
  cron (every 10 min) and the dashboard "Clean expired" button remove the bytes and release storage.
- **PhotoshopBattles:** single JPG/PNG only, enforced server side incl. magic-byte check.
- Files are stored as `deliveries/<id>/<fileId>-<name>`; downloads use short-lived HMAC-signed Worker URLs.

## First-time deploy (manual steps)
```bash
cd deliver/worker-api
npm ci
npx wrangler login
npx wrangler d1 list                      # copy the id of `boztik-deliver` into wrangler.toml (database_id)
npx wrangler d1 migrations list boztik-deliver --remote  # inspect migration history first
# Back up an existing database and confirm its migration history before applying anything.
npm run db:migrate:remote                 # applies every migration still pending, in order
node scripts/hash-password.mjs            # prompts for a >=12 char password, prints ADMIN_PASSWORD_HASH
node scripts/hash-password.mjs --salt     # prints AUTH_TOKEN_SALT
npx wrangler secret put ADMIN_USERNAME
npx wrangler secret put ADMIN_PASSWORD_HASH
npx wrangler secret put AUTH_TOKEN_SALT
npx wrangler deploy
curl https://deliver-api.boztik.com/api/health
```
`deliver-api.boztik.com` is a Custom Domain; the `boztik.com` zone must be on Cloudflare. If you would rather
test first on `*.workers.dev`, remember browser calls from www.boztik.com are still CORS-restricted to
`ALLOWED_ORIGINS`.

### Admin password: which value is live

`scripts/hash-password.mjs` writes **only** the hash to stdout (prompts go to stderr, typing is hidden), so it can be
piped straight into `npx wrangler secret put ADMIN_PASSWORD_HASH`.

A row in the D1 table `admin_credentials` (written by password recovery, or by a manual recovery) **overrides**
`ADMIN_PASSWORD_HASH`. While that row exists, changing the secret has no effect on sign-in. Check without printing the hash:

```bash
npx wrangler d1 execute boztik-deliver --remote --command "SELECT email, datetime(updated_at,'unixepoch') FROM admin_credentials"
```

To change the password, use Command Centre → **Backup Code** to generate codes, sign out, then **Use backup code**.
Delete the row only after confirming that the `ADMIN_PASSWORD_HASH` secret is a hash you can sign in with.

If sign-in says "Incorrect email or password" for credentials you trust, check Workers Logs for
`ADMIN_PASSWORD_HASH is missing or malformed`: the stored value is not a valid hash.

### Emergency master password (optional, independent recovery)

The Worker supports an optional `ADMIN_MASTER_PASSWORD_HASH` secret for emergency administrator access.
It is checked only for the configured administrator username, after the normal D1/Worker password fails.
It does **not** replace or update the normal password, bypass login throttling, or bypass session creation.
Emergency use is recorded as a secret-free warning in Worker logs.

To configure it without a terminal:

1. Generate a separate strong password (do not reuse the normal administrator password).
2. In `deliver/worker-api`, run the existing `node scripts/hash-password.mjs` generator locally, entering that emergency password. The generator prints only the PBKDF2 hash; never commit or share the hash.
3. In Cloudflare Dashboard, open **Workers & Pages → boztik-deliver-api → Settings → Variables and Secrets**.
4. Add a **Secret** named `ADMIN_MASTER_PASSWORD_HASH` and paste the generated PBKDF2 hash as its value. Save/deploy the updated Worker configuration.
5. Store the plaintext emergency password in a trusted password manager. Do not put it in GitHub, source code, screenshots, or chat.

The hash uses the same `pbkdf2$100000$<saltHex>$<digestHex>` format as `ADMIN_PASSWORD_HASH`.
The master password remains inactive until this Worker secret is configured. Rotating it means generating a new hash and replacing the secret in the Cloudflare Dashboard.

## Discover staged production release

Discover must be released in two Worker/database stages, followed by the Pages merge. Do not merge this feature branch before Release B is live, because the Pages deployment publishes the Discover frontend and it depends on the Discover API.

### Preflight

1. Confirm the production D1 database is backed up and record a recovery point in Cloudflare.
2. In the Cloudflare Worker dashboard, record the existing non-secret environment variable names and values as a recovery reference. The reviewed Discover branch sets keep_vars = true. Release A runs from main, which does not yet contain that setting, so use the --keep-vars deploy flag for Release A. Never copy secrets into Git or chat; confirm the required secret names are still configured.
3. From main, run npx wrangler d1 migrations list boztik-deliver --remote and confirm the production migration history before proceeding. The expected production baseline for this staged release is migration 0027.

### Release A — current main Worker and migration 0028

1. Check out and update main only: git switch main, then git pull --ff-only.
2. From deliver/worker-api, install the committed dependencies with npm ci and review the remote migration list again.
3. Apply the pending migrations available on main with npm run db:migrate:remote. At this stage, main contains migration 0028 but not Discover migration 0029.
4. Deploy the current main Worker with npx wrangler deploy --keep-vars so existing dashboard-managed variables are preserved.
5. Verify the Worker health endpoint and the existing Learning Hub/Spotlight functions before proceeding.

### Release B — Discover Worker and migration 0029

1. Check out feat/boztik-discover and fast-forward it to the reviewed PR head.
2. Confirm the remote migration list shows 0028 applied and 0029 pending.
3. Apply migration 0029 with npm run db:migrate:remote, then deploy the Discover Worker with npm run deploy.
4. Verify Worker health, the Discover public API, the Discover admin overview, and source collection before publishing the frontend.
5. Only after Release B is healthy should PR #116 be merged to main. The Pages deployment then publishes the Discover frontend against the ready API.

If any migration history differs from the expected sequence, stop and inspect it rather than forcing or faking a migration. Do not run the E2E suite against production.

## Analytics summary

The authenticated, read-only endpoint `GET /api/admin/analytics/summary` powers the Command Centre Analytics
period selector. It accepts `period=7d`, `30d` (default), `90d`, or `all` and returns separate `website` and
`deliver` aggregates, with current and previous-period counts where a comparison period exists. It reads the
existing analytics tables only; no migration or visitor-level data is required.

Traffic-source attribution is isolated in `traffic_source_visits`, collected by `POST /api/public/traffic-source`,
and aggregated for admins by `GET /api/admin/analytics/traffic-sources?period=7d|30d|90d|all`. It stores a
random per-tab session identifier, a derived referrer category, and validated UTM fields only; entries are
removed after 90 days. Apply migration `0007_traffic_source_visits.sql` locally with `npm run db:migrate:local`.

## Local development & tests

The API E2E suite runs only against a **local Wrangler/Miniflare Worker**. It does not start Wrangler itself and must never be pointed at the production API.

1. Create a git-ignored `.dev.vars` in this directory with local-only values for `ADMIN_USERNAME`, `ADMIN_PASSWORD_HASH`, and `AUTH_TOKEN_SALT`. Generate a password hash with `node scripts/hash-password.mjs` and a local salt with `node scripts/hash-password.mjs --salt`. Keep these values out of Git.
2. Apply the schema to the local D1 database: `npm run db:migrate:local`.
3. Start Wrangler in terminal 1:
   ```powershell
   npx wrangler dev --local --port 8799 --var STORAGE_LIMIT_BYTES:5242880 --var ALLOWED_ORIGINS:http://localhost:8000
   ```
4. In terminal 2, from this directory, set the same local username and plaintext password used to create the hash in `.dev.vars`, then run:
   ```powershell
   $env:BASE = "http://localhost:8799"
   $env:E2E_USER = "admin@boztik.test"
   $env:E2E_PASS = "your-local-test-password"
   npm run test:e2e
   ```

The E2E command now performs a preflight first and gives a clear setup error if the local server or credentials are missing. It does not connect to or modify production. The normal E2E suite intentionally deletes test deliveries and edits the local storage ledger, so use only the local Miniflare database.

For the real 3 GiB boundary check, stop Wrangler and restart it **without** the `STORAGE_LIMIT_BYTES` override. In terminal 2, set `$env:E2E_HARD = "1"` and run `npm run test:e2e`. This hard-mode test edits the local storage ledger; never run it against production.

Other checks:
```bash
node scripts/milestone-test.mts
node scripts/traffic-source-test.mts
node scripts/client-contract.mjs
npm run test:spotlight
npm run test:spotlight-email
```

Note: under `wrangler dev` signed URLs carry the route hostname (`deliver-api.boztik.com`); the tests rewrite it.

Spotlight lifecycle and upload behaviour is defined by migrations `0018_spotlight_lifecycle.sql` through
`0022_spotlight_rotation.sql`. Apply migrations locally for development and use a reviewed, backed-up remote
migration process before deploying a Worker that depends on them. Public applications move through new,
under-review, approved and published states. The review/approval window is 72 hours; published listings last
30 days. The homepage featured slot rotates every 24 hours and is independent of the listing's 30-day term.
Review decisions and decline reasons are retained with the profile. Expired images are removed with R2-first
cleanup; a failed deletion keeps its database references and triggers storage reconciliation.

The submission form accepts one primary image and up to two additional images. The browser decodes and
resizes them to a maximum 2,000 px longest edge, then optimizes them to WebP under 5 MB each. The Worker
independently checks image type signatures, dimensions, and size before upload; it does not fully decode or
re-encode pixels. All Spotlight assets continue to use the same private bucket, reservations, and shared
3 GiB Deliver storage ledger.

## Milestone notification emails (backend-only)

When a cumulative lifetime count reaches a milestone, the Command Centre emails the owner. Milestones are
checked in the **background** (`ctx.waitUntil`) so a slow/failed email can never block, slow, or break the
analytics event that triggered it. Deduplication is database-backed (`notify_milestones`, PK `metric+milestone`
claimed with `INSERT OR IGNORE`), so concurrent events cannot double-send.

Metrics & spacing: **views** every 1,000 · **downloads** every 10 · **shares** (completed shares only) every 10 ·
**deliveries** a fixed ladder `10, 25, 50, 100, 250, 500, 1000` then ×2.5 / ×2 / ×2.

- First run per metric records a baseline — already-passed thresholds are marked as sent **without emailing**, so
  existing production data never triggers a flood of historical emails.
- Master switch: var `MILESTONE_EMAILS_ENABLED` (default `"1"`; set `"0"` to disable without touching code).
- Worker variables: `EMAIL_PROVIDER_URL` and `NOTIFY_EMAIL_FROM`.
- Worker secrets: `NOTIFY_EMAIL_TO` and `EMAIL_PROVIDER_KEY` (when the provider requires bearer authentication).
  Use Cloudflare's variable settings for non-secret values and `npx wrangler secret put NAME` for secrets.

Spotlight owner and applicant notifications use a JSON POST with `from`, `to`, `subject`,
and `text`. An idempotent D1 outbox retries temporary provider failures from the ten-minute maintenance
trigger. For Resend, set `EMAIL_PROVIDER_URL` to
`https://api.resend.com/emails`, `EMAIL_PROVIDER_KEY` to the Resend API key,
`NOTIFY_EMAIL_FROM` to a sender verified with Resend, and
`NOTIFY_EMAIL_TO` to the inbox that should receive submissions. Configure the URL and sender as Worker
variables, and the API key and inbox as Worker secrets (never in frontend code or committed files). The
profile is stored before notification is attempted; the submit page reports whether the owner alert was
sent, and the queued profile remains available in Command Centre for manual review even if email is
temporarily unavailable.
- Rules live in `src/lib/milestones.ts` (pure, unit-tested by `scripts/milestone-test.mts`); the engine is
  `src/lib/notify.ts`. Requires migration `0004_milestone_notifications.sql`.

## Cutover
Completed: the active frontend lives in `deliver-v3/` and talks only to this Worker. The legacy Supabase
backend (`deliver/`, `supabase/`) and the intermediate `deliver-v2` / `deliver/worker` builds were removed
from the repository. Public delivery links are built from the page's own directory, so the frontend and Worker can be maintained independently.

### Shared outbound email provider (Learning Hub, Spotlight and milestone alerts)

The Worker has one shared outbound email integration; do not configure a separate provider for Learning Hub. Learning verification sends the JSON fields `from`, `to`, `subject` and `text`, which are compatible with Resend's email API. If using Resend, configure:

- `EMAIL_PROVIDER_URL` as the non-secret Worker variable `https://api.resend.com/emails`.
- `NOTIFY_EMAIL_FROM` as a non-secret Worker variable containing a sender address/domain verified by Resend.
- `EMAIL_PROVIDER_KEY` as a Worker secret containing the Resend API key.
- `NOTIFY_EMAIL_TO` as a Worker secret containing the Boztik admin inbox; this is used for team notifications, not learner verification.
- `MILESTONE_EMAILS_ENABLED` as an optional variable; set it to `0` only if milestone alerts should be disabled.

The same provider URL, sender and API key are reused by Spotlight and milestone notifications. Do not put API keys in `wrangler.toml`, source files, GitHub Actions logs or chat. Confirm the sender is verified before testing. If a different provider is used, its endpoint must accept the same JSON payload and bearer authentication convention.

## Verified-email assessment policy (Courses 4–6)

The three new intermediate courses require a verified email before the final assessment. Each verified email receives **three included started attempts per course**; an abandoned or timed-out attempt counts. A new private link or browser cannot reset the allowance. The learner must verify the address on each private learner session, even when the same email has been verified on another session. Verification codes are six digits, HMAC-hashed, single-use, expire after 15 minutes and allow five incorrect entries. The resend endpoint has a 60-second cooldown and per-session/IP throttles. Email delivery or HMAC configuration failure is fail-closed: the learner can continue lessons, but cannot start the assessment.

After the included attempts are exhausted, the learner can submit a reapplication with a reason. Command Centre → Learning → Reapplications lets an administrator approve or decline it. An approval grants 1–3 additional starts to that same verified email and course; the grant is audited and applies across private links. No extra attempt is granted automatically.

### Required production secret

Generate a dedicated random secret of at least 32 characters and set it in Cloudflare Workers **without sharing it in chat or committing it**:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
npx wrangler secret put LEARNING_EMAIL_HMAC_KEY
```

The key must remain stable. Rotating it without a coordinated identity/ledger migration would make existing email hashes unrecognisable and could reset attempt limits. Email delivery also requires the existing `EMAIL_PROVIDER_URL`, `NOTIFY_EMAIL_FROM` and, where the provider requires it, `EMAIL_PROVIDER_KEY` settings. The Worker fails closed if the provider or HMAC key is unavailable.

### Data retention

Verified-email identities are retained for 12 months of inactivity (implemented as 365 days). The scheduled cleanup removes expired verification challenges and deletes inactive verified-email identities. Deleting an identity cascades to linked learner-email mappings, pseudonymous assessment ledger entries, reapplications and allowances. Before deleting an identity, the Worker clears its plaintext email from any surviving learner session. Issued certificates and their public verification records are preserved. Successful identity activity refreshes `last_used_at`.

The attempt ledger is pseudonymous personal data, not anonymous data. The public privacy notice describes this retention policy. Never export learner data into the repository or share database backup links.
