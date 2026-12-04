# Boztik Spotlight 2.0: architecture, operations and release runbook

Status: **Spotlight 2.0 is live.** A read-only check on 2026-12-04 showed migrations applied through `0027_spotlight_2.sql` and the public weekly endpoint answering. Sections 10 and 11 record that original release. The later management and reports upgrade (section 12) needs its own migration and Worker deploy.

## 1. What Spotlight 2.0 adds

| Area | Behaviour |
|---|---|
| Regular Spotlight | Free, 30-day listing (`SPOTLIGHT_TERM_SECONDS`). After expiry the owner may reapply. Reminder email 7 days before expiry. |
| Featured Spotlight | Up to **4** concurrent placements. `featured_until > now` stays the single source of truth. Manual placements (add / replace / remove / reorder) always win over auto-fill. When auto-fill is on, free slots are filled from the fair round-robin queue (24 h per auto placement). The lead position rotates daily. Placements never outlive the listing. Featuring never guarantees Spotlight of the Week. |
| Spotlight of the Week | One feature per week, Monday 00:00 to next Monday 00:00 **Africa/Johannesburg (UTC+2, no DST)**. Four categories (Business, Creator, Indie Project, Startup) with a suggested 4-week rotation that administrators may override. Public page `/spotlight/weekly/` plus permanent archive. |
| Application form | The existing form is extended (no second system): optional store/download buttons, optional "considered for Spotlight of the Week" checkbox revealing a category, seven story answers, a separate editorial photo and consent. Email is not an application channel. |
| Voluntary support | Optional, one-off, USD, $2/$5/$10/custom ($1 to $500). Amount validated server-side; the browser is sent only to `https://paypal.me/angry5p1c3/<amount>USD` after an explicit confirmation. Nothing is stored or verified; the application never depends on it and no message claims a payment was received. |
| Command Centre | New "Featured, Weekly & Archive" panel (five tabs) beside the existing moderation queue. |
| Data minimisation | Expired listings become **archived tombstones**: images deleted from R2, contact email / owner link / notes / editorial story / links redacted, record kept for administration and reporting, never public. |

## 2. Hard rules (enforced in the Worker, not only in the UI)

1. **No weekly feature is scheduled, published or announced without a recorded applicant approval.** Enforced by SQL conditions in `scheduleWeekly`, `publishWeeklyNow` and the cron transition (`... AND applicant_approved_at IS NOT NULL`), and again at email send time. *Any change to the copy clears the approval* (it must be re-recorded). Approval is recorded by an administrator (`POST .../approval`), never inferred.
2. At most one weekly feature is published at any moment: partial unique index `idx_spotlight_weekly_one_published`. Cron transitions are conditional UPDATEs, so retries are idempotent.
3. Weekly rows are self-contained snapshots; their image keys are protected from profile expiry/delete cleanup so the permanent archive survives.
4. Archived/redacted records never appear in public results.

## 3. Database (migration `0027_spotlight_2.sql`)

* `spotlight_profiles`: additive columns only (`editorial_*`, `featured_source`, `featured_started_at`, `featured_order`, `interview_completed_at`, `archived_at`, `redacted_at`) with safe defaults; two new indexes.
* `spotlight_rotation_state.auto_fill` (default 1 = pre-2.0 behaviour).
* New tables `spotlight_weekly`, `spotlight_weekly_daily` (aggregate counters only), partial unique index for one published feature.
* `spotlight_email_outbox` (a leaf table nothing references) is **rebuilt** to add the new email kinds; every row is copied (same pattern as migration 0020). It is the only `DROP` in the file.
* Verified: SQL applies via `wrangler d1 migrations apply --local` (all 27 migrations); on a database pre-populated with Spotlight data every existing column value is unchanged and all outbox rows survive; `PRAGMA foreign_key_check` and `integrity_check` clean (`npm run test:spotlight-v2-migration`).

### Rollback limitations (read before applying)

* D1 has no down-migrations. `ALTER TABLE ... ADD COLUMN` is **not idempotent**: re-running 0027 fails with "duplicate column" (data is left unchanged). `wrangler d1 migrations apply` records applied migrations, so a normal re-run is a no-op.
* The added columns/tables are harmless to the **old** Worker (it ignores them), so rolling back the *Worker* after the migration is safe. Rolling back the *schema* is not supported; recover from the pre-migration backup (D1 Time Travel / export) if truly needed. Data written after the migration (weekly features, editorial answers) is lost on a restore.
* Old Worker + new migration is safe. **New Worker + old schema is not** (routes query new columns). Hence: migrate first, then deploy the Worker.
* Behaviour change on first cron after deploy: expired published listings become tombstones instead of being deleted, and reminders are queued for every live listing that ends within 7 days.

## 4. Worker endpoints

Public (rate limited, same-site origin for POST): `GET /api/public/spotlight/featured`, `GET|POST .../support-link`, `GET .../weekly`, `GET .../weekly/archive`, `GET .../weekly/image/:slug/:kind`, `GET .../weekly/:slug`, `POST .../weekly/:slug/event` (`view|website|download`, aggregate counters, bots ignored). `POST .../submit` accepts the new editorial fields (read/stored only when `editorial_opt_in=1`).

Admin (session-authenticated, all return 401 otherwise; tested): `GET|POST /api/admin/spotlight/featured/slots`, `DELETE .../slots/:id`, `PUT .../featured/order`, `PUT .../featured/auto-fill`, `GET .../weekly/candidates`, `PATCH .../candidates/:id`, `GET .../candidates/:id/image`, `GET|POST .../weekly`, `PATCH .../weekly/:id`, `POST .../weekly/:id/{approval,schedule,publish,cancel}`, `GET .../weekly/:id/analytics`. The legacy single-slot `PUT .../featured` still works. `GET /api/admin/spotlight` now also returns `editorial_opt_in/status/category`, `featured_source`, `archived_at`, `redacted_at`.

## 5. Editorial workflow

Applicant ticks the checkbox and answers (stored separately from the listing) → admin reviews under **Editorial candidates** (approve/decline, mark interview) → **Weekly manager**: choose week + approved candidate → draft snapshot → admin edits article → admin records the applicant's approval → schedule (or publish now) → cron publishes at the start of the week and archives it 7 days later.

## 6. Email (existing outbox + provider; no new addresses)

Kinds: `expiry_reminder` (7 days before, ref = expiry instant, so one per listing term), `editorial_invitation` (once, when approved as candidate), `editorial_approval_request` (draft awaiting approval, 10 min settle time), `weekly_published` (only for a published feature **with** recorded approval). A lifecycle sweep queues them idempotently (`UNIQUE(profile_id, kind, ref)`); the outbox sends with backoff. Send-time guards skip (recorded as `skipped:<reason>`, never sent) when there is no recipient, the listing expired/was redacted, the feature was cancelled/approved already, or approval is missing. After 10 failed attempts an email is abandoned (`gave_up:`). Delivery state is recorded in `spotlight_email_outbox` (`state`, `attempts`, `sent_at`, `last_error`). Email content contains no owner links or tokens. Existing config: `NOTIFY_EMAIL_FROM`, `EMAIL_PROVIDER_URL`, `EMAIL_PROVIDER_KEY` (secrets already used by existing notifications; **verify they are set in production**).

## 7. Cron

Unchanged schedule (`*/10 * * * *`, `* * * * *`). The maintenance run now also executes: featured fill/rotation, retention/redaction, weekly transition, lifecycle email sweep, outbox send. All steps are idempotent and independently error-isolated.

## 8. Configuration and secrets

No new bindings, secrets or `wrangler.toml` changes. Reuses `DB`, `BUCKET`, and the email variables above. The PayPal handle is a constant in `src/lib/spotlight-editorial.ts` (public, not a secret).

## 9. Tests

Local, safe, no network to production. From `deliver/worker-api`:

```bash
npm ci
npm run typecheck
npm test                              # full suite incl. spotlight-v2 unit/route/submit/email/migration/security/admin-ui tests
npm run test:spotlight-v2-frontend    # Chromium: submit form, support dialog, weekly page (needs Playwright + Chromium)
npm run test:spotlight-v2-browser     # Chromium: Command Centre against the real Worker + disposable SQLite, uses localhost:8787 and :5188
npm run db:migrate:local              # wrangler local D1 apply of all migrations
```

The two browser suites are not part of `npm test` because CI (`worker-check.yml`) does not install a browser.

## 10. Release runbook (production)

**Repository state:** Spotlight 2.0 is already merged to `main` in commit `37f43caf4447e7e4efd13b2dae73fd62a79a31d0`. Do not merge the feature branch again. The static Pages frontend is therefore eligible to deploy from `main`; verify its Actions run and live smoke tests separately. The Worker is deployed manually and is not covered by the Pages workflow.

**Preconditions:** complete an independent review of `src/lib/spotlight-*.ts` and `routes/spotlight-v2.ts`; have an authenticated Cloudflare session with Workers + D1 edit access for `boztik-deliver-api` / `boztik-deliver` (`npx wrangler login` or `CLOUDFLARE_API_TOKEN`). Never print or commit secrets.

**Remaining production sequence: preflight, backup, migrate, verify migration, deploy Worker, verify API, run production smoke tests.** Stop at the first failure. Do not re-merge or change DNS.

```bash
# 0. PRE-FLIGHT (read-only). Directory: repo root
git checkout main && git pull --ff-only origin main
cd deliver/worker-api && npm ci && npm run typecheck && npm test
npm run db:migrate:local
npx wrangler d1 migrations list boztik-deliver --remote   # PRODUCTION, read-only: confirm 0027 is pending before proceeding

# 1. BACKUP (production, read-only export). Directory: deliver/worker-api
npx wrangler d1 export boztik-deliver --remote --output ../../backup-boztik-deliver-$(date +%Y%m%d-%H%M).sql
# Also note the D1 Time Travel bookmark:
npx wrangler d1 time-travel info boztik-deliver
# Keep the file outside git (it contains applicant emails).

# 2. MIGRATE (PRODUCTION WRITE). Directory: deliver/worker-api
npm run db:migrate:remote
npx wrangler d1 execute boztik-deliver --remote --command "SELECT COUNT(*) AS profiles FROM spotlight_profiles"            # same count as before
npx wrangler d1 execute boztik-deliver --remote --command "SELECT COUNT(*) AS spotlight_weekly_rows FROM spotlight_weekly"  # 0
npx wrangler d1 execute boztik-deliver --remote --command "SELECT COUNT(*) AS outbox FROM spotlight_email_outbox"          # same as before

# 3. DEPLOY WORKER (PRODUCTION WRITE). Directory: deliver/worker-api
npm run deploy
curl -s https://deliver-api.boztik.com/api/public/spotlight/weekly      # {"ok":true,"current":null,...}
curl -s https://deliver-api.boztik.com/api/public/spotlight/featured    # {"ok":true,"max":4,...}
curl -s "https://deliver-api.boztik.com/api/public/spotlight/support-link?amount=5"   # https://paypal.me/angry5p1c3/5USD

# 4. PAGES (already merged). Confirm the Pages Actions run for the main-branch merge succeeded; do not merge again.

# 5. POST-DEPLOY SMOKE TESTS (browser)
#  - /spotlight/ loads, directory + search work; /spotlight/weekly/ shows the empty state; sitemap lists /spotlight/weekly/
#  - Submit a TEST application (without editorial) then one WITH editorial; both appear in Command Centre, editorial data only on the second
#  - Command Centre: five tabs load; add/remove a featured slot; create a weekly draft; confirm Publish/Schedule are unavailable until approval is recorded
#  - Support dialog: choose $2, confirm, PayPal opens in a new tab; Cancel opens nothing
#  - After the next cron: expiry reminders only to listings ending within 7 days; check spotlight_email_outbox
```

### If something fails

| Failure | Action |
|---|---|
| Migration fails | Nothing else is deployed. D1 migrations apply per file; inspect `wrangler d1 migrations list --remote`. Restore from the step 1 export only if data was damaged (it should not be). |
| Migration OK, Worker deploy fails | Safe state: the **old Worker keeps running** and ignores the new schema. Fix and redeploy. The already-merged frontend remains capability-gated. |
| Worker deployed but misbehaving | `npx wrangler rollback` (previous Worker version). The schema stays (harmless to the old Worker). The frontend capability probe should hide the new controls again. |
| Problem with the merged frontend | If needed, revert the Spotlight 2.0 merge commit on `main` (Pages redeploys). The Worker can stay on the additive schema; assess data implications before any database restore. |
| Need to undo the schema | Not supported without data loss; use the step 1 backup / Time Travel to a pre-migration bookmark and accept loss of post-migration data. |

## 11. Known limitations / notes for reviewers

* Weekly page content is rendered client-side (static host, no per-feature HTML). Individual winners are `/spotlight/weekly/?w=<slug>`; the canonical URL is `/spotlight/weekly/`. Search engines see the shell plus JS-rendered content.
* Applicant approval is recorded by the administrator after the applicant replies; there is no applicant-facing approval link (deliberately: no new tokens/flows).
* The lifecycle email sweep also queues reminders for already-live listings on the first run after deployment.
* Browser verification used Chromium against the real Worker code over an in-memory SQLite database (not Cloudflare's runtime, not production data, not a real email provider).

## Capability gate and safe activation

The static site probes `GET https://deliver-api.boztik.com/api/public/spotlight/weekly` (`spotlight/v2-capability.js`). Editorial fields, the support panel and the weekly page controls only appear when the Worker answers `{ok:true,current:...}`. Because the frontend is already merged to `main`, this gate is the protection while the production Worker and migration are brought online: visitors should continue seeing the existing 30-day listing form until the new API is ready. Activation order: backup, migrate, verify migration, deploy Worker, verify API, then run production smoke tests.

## Email sender

Spotlight emails use `SPOTLIGHT_EMAIL_FROM` if set (optional secret/var, must be a verified sender), otherwise `NOTIFY_EMAIL_FROM` (currently the Learning Hub sender). No address is invented.

## 12. Management dashboard and performance reports (migration `0028`)

**Added:** programme overview and "needs attention" list, Feature of the Week flags in the queue and review view, per-profile analytics (7d, 30d, 90d, listing period, all time, custom up to 731 days), PDF and CSV client reports, per-destination click counts.

**Database:** `0028_spotlight_link_analytics.sql` adds one table, `spotlight_link_daily`. It changes no existing table or row. Per-link and app-store counts start when it is applied; there is no backfill.

**Endpoint (admin session required):** `GET /api/admin/spotlight/profile/:id/report?period=7d|30d|90d|all|listing|custom&from=&to=&format=json|pdf|csv`. The public `/event` route accepts an optional `link` key, counted only if that destination exists on the stored profile.

**Before the Worker is deployed** the frontend shows the original 7/30/90-day analytics, with reports disabled.

**Release (production, from `deliver/worker-api`):**

```bash
git checkout main && git pull --ff-only origin main
npm ci && npm run typecheck && npm test
npx wrangler d1 export boztik-deliver --remote --output ../../backup-boztik-deliver-$(date +%Y%m%d-%H%M).sql   # keep out of git: contains emails
npx wrangler d1 migrations list boztik-deliver --remote    # expect only 0028 pending
npm run db:migrate:remote
npm run deploy
```

Smoke test: open a live listing signed out and click its website link, then in the Command Centre open **Analytics & report**, confirm the click appears and download both the PDF and the CSV. Rollback: `npx wrangler rollback`; the extra table is harmless to the older Worker.

**Renewal email:** live listings ending within 7 days get a **Renewal email** button (any live listing can be drafted from the analytics panel). It builds an editable draft from recorded counters; the administrator sends it from their own mail app. Nothing is sent or logged by the system. The automatic `expiry_reminder` goes out 7 days before expiry.

**Tests:** `npm run test:spotlight-report` (part of `npm test`) and `npm run test:spotlight-report-browser` (needs Chromium).

**Limits:** counts are daily aggregates, so "daily unique visitors" cannot be de-duplicated across days. Programme counts cover the 300 records the admin list returns. Bot exclusion is by user agent only, and public counters can be inflated by a determined script within the rate limit.
