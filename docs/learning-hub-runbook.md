# Boztik Learning Hub — deployment runbook

The Learning Hub is published as static Pages from `main`; the Learning API is deployed separately as a Worker. This release adds Courses 4–6, verified-email assessment controls, reapplications/admin allowances and course-specific completion certificates. The existing three courses remain unchanged.

For future releases, order matters: **validate → inspect remote D1 state → apply only genuinely pending migrations → deploy Worker → verify API → publish Pages → smoke test**.
Stop at the first failure. Never apply or roll back database migrations just because a page or Worker changed.

Prerequisites: `npx wrangler login` (or `CLOUDFLARE_API_TOKEN` with Workers + D1 edit) for Worker `boztik-deliver-api` and D1 `boztik-deliver`.
Start at the repository root for the Git commands below, then run npm and Wrangler commands from `deliver/worker-api`.

## 0. Pre-flight (read-only)

```bash
git checkout feat/learning-courses-4-6
git pull --ff-only origin feat/learning-courses-4-6
git status --short
cd deliver/worker-api
npm ci
npm run learning:build && npm run learning:pages  # rebuild catalogue, Worker manifest, pages and sitemap
npm run learning:check                      # manifest, courses.json, pages and sitemap must be in sync
npm run typecheck && npm test               # full regression suite, including resource and analytics tests
npm run db:migrate:local                     # validate local migration chain
npx wrangler d1 migrations list boztik-deliver --remote   # inspect production state; read-only
```

The Learning Hub baseline migration is `0023_learning_hub.sql`. Migration `0025_toolkit_install_analytics.sql` is already used by Creative Toolkit analytics. This Learning Hub release adds `0026_learning_exam_email_limits.sql`.
Confirm that production has applied the expected migrations in order. If production differs from repository history, stop and investigate before deploying.

## 1. Database state

Migration `0026_learning_exam_email_limits.sql` adds learner-linked verified-email records, short-lived verification challenges, a pseudonymous attempt ledger, learner reapplications, administrator-granted extra-attempt allowances and a certificate wording snapshot. It is additive; it does not rewrite existing learner progress, attempts or issued certificates.

Verified-email identities use a 12-month inactivity retention period. The scheduled Worker cleanup deletes identities whose `last_used_at` is at least 365 days old. The identity is the parent record for learner-email links, the pseudonymous attempt ledger, reapplications and administrator-granted allowances; deleting it cascades to those records. Before deleting the identity, cleanup clears the linked plaintext email from any surviving learner session. Issued certificates and their public verification records are separate and are preserved. Expired one-time verification codes are removed after their 15-minute validity window. Activity that successfully uses or verifies the identity refreshes `last_used_at`.

The identifier and linked assessment history are pseudonymous personal data, not anonymous data. After 12 months without activity, the assessment cap history is deleted; a learner who returns later and verifies an email may establish a new assessment identity. The public privacy notice describes this policy.

The migration, retention implementation, tests and public privacy disclosure have been reviewed and approved by the owner:

1. Export a production backup to a secure location **outside the repository**. It contains personal learner data; do not commit or share it.
2. Confirm migration 0025 is applied and 0026 is the only pending Learning Hub migration.
3. Apply 0026 and confirm it appears as applied.

```bash
npx wrangler d1 export boztik-deliver --remote --output "$HOME/boztik-deliver-before-0026.sql"
npx wrangler d1 migrations list boztik-deliver --remote
npx wrangler d1 migrations apply boztik-deliver --remote
npx wrangler d1 migrations list boztik-deliver --remote
```

Do not apply migration 0026 from this chat. No production migration is part of this development work.

## 2. Configure email verification and deploy the Worker

Courses 4–6 require a stable HMAC secret and the existing outbound-email provider configuration. Email is optional for learning the lessons; it is required before starting these assessments.

1. Confirm the existing Worker settings are configured: `EMAIL_PROVIDER_URL`, `NOTIFY_EMAIL_FROM`, and (if the provider requires authentication) `EMAIL_PROVIDER_KEY`. The provider endpoint must accept the existing JSON shape `{ from, to, subject, text }` over HTTPS.
2. Inspect the configured secret names:
   ```bash
   npx wrangler secret list
   ```
   If `LEARNING_EMAIL_HMAC_KEY` already exists, **keep it unchanged**. Otherwise generate a dedicated random secret of at least 32 characters and set it:
   ```bash
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
   npx wrangler secret put LEARNING_EMAIL_HMAC_KEY
   ```
   Paste the generated value only into Wrangler's secret prompt. Never commit it or share it in chat. Keep it stable; rotating it without a coordinated migration invalidates email identity matching.
3. Only after migration 0026 has been approved and applied, deploy:
   ```bash
   npx wrangler deploy
   ```

If email verification is not configured, Courses 4–6 remain readable but their assessments fail closed. The original three courses are unaffected.

Bundle is about 1.26 MiB (323 KiB gzip). No new bindings, no R2 use, no new cron triggers; the existing cron refreshes Learning usage.
Verify:

```bash
curl -s https://deliver-api.boztik.com/api/learning/config | head -c 400     # 6 courses + contribution config, no learner data
curl -s -o /dev/null -w "%{http_code}\n" https://deliver-api.boztik.com/api/admin/learning/overview   # 401 without admin login
```

## 3. Publish and verify the static course pages

Only after the Worker API smoke checks above pass should the Learning Hub pull request be reopened, marked ready for review and merged to `main`. GitHub Pages then deploys automatically from `main`. This staged order prevents the public catalogue from advertising Courses 4–6 before their API routes and D1 tables are live.

After the Pages deployment completes, check:

- https://www.boztik.com/learning/ (8 categories, 6 courses, free resources feature)
- https://www.boztik.com/learning/resources/ and each article URL; confirm canonical, Article schema, source links and course CTAs.
- A course page, then enrol with a test name, finish a lesson, open the private link from another browser.
- `/guides/` and the main nav still work; "Courses" appears in the nav.
- `/deliver-v3/dashboard.html` → sign in → **Learning** tab loads overview, courses, certificates, learner sessions, reapplications, contributions & storage. Test approving one reapplication with a single extra attempt, then confirm the allowance applies to the same verified email across a second private link.
- `https://www.boztik.com/sitemap.xml` includes the Learning URLs; private pages (`/learning/learn/`, `/exam/`, `/dashboard/`, `/resume/`, `/thanks/`) are `noindex`.

Then run one full pass as a test learner (AI course is quickest), claim the certificate, download the PDF, open the verification URL
printed on it, revoke it from the Command Centre, and confirm verification shows "revoked". Delete the test learner via their dashboard.

## 4. Optional: PayPal contributions (off until all of this is done)

Contributions are inert by default. Certificates never depend on them.

1. In the PayPal developer dashboard create a **sandbox** REST app and a webhook pointing at
   `https://deliver-api.boztik.com/api/learning/paypal/webhook` subscribed to `CHECKOUT.ORDER.APPROVED`, `PAYMENT.CAPTURE.COMPLETED`,
   `PAYMENT.CAPTURE.DENIED`, `PAYMENT.CAPTURE.DECLINED`, `PAYMENT.CAPTURE.REFUNDED`.
2. Set secrets (never commit them):
   ```bash
   npx wrangler secret put PAYPAL_CLIENT_ID
   npx wrangler secret put PAYPAL_CLIENT_SECRET
   npx wrangler secret put PAYPAL_WEBHOOK_ID
   ```
3. Add vars in `wrangler.toml` (or the dashboard): `LEARNING_CONTRIBUTIONS_ENABLED = "1"`; leave `PAYPAL_ENV` unset (= sandbox). Redeploy.
4. Test end to end in sandbox. The Command Centre lists sandbox payments separately and never counts them as income.
5. To go live: create a **live** app + live webhook, replace the three secrets with live values, set `PAYPAL_ENV = "live"`, redeploy, and test one real $5 payment.

If any secret is missing the Worker reports contributions as unavailable and the learner flow continues normally.

### Two support modes (after a learner passes)
The completion screen always offers optional support; which path it uses depends on the config above.
- **Default (Orders API not configured):** a **PayPal.Me redirect** to `https://paypal.me/angry5p1c3/<amount>USD` ($2 / $5 / $10 / $20 or a custom $1–$500). This is *not* a verified payment: Boztik cannot see whether the learner paid, and the UI never says a payment was received.
- **Verified (all PayPal secrets set + `LEARNING_CONTRIBUTIONS_ENABLED=1`):** server-created PayPal order, confirmed only by PayPal's signed webhook ($5–$500).
Either way nothing gates results or certificates, "Maybe later" is remembered per course in the browser, and the destination must stay `paypal.me/angry5p1c3` (`npm run test:learning-support` fails if any other PayPal.Me address appears).

## 5. Ongoing

- Storage: Command Centre → Learning → Contributions & storage shows use of the separate 1.5 GB allocation (warnings at 70/85/95%; new learners pause at 100%). It is an estimate.
- Adding a course: add content under `learning/courses/<slug>/`, an exam bank, an entry in `learning/courses/rules.json`, then `npm run learning:build && npm run learning:pages` and commit the generated files.
- Editorial resources: maintain article content in `deliver/worker-api/scripts/learning-resources.mts`. The `learning:pages` generator creates the resource hub, article pages, homepage feature cards, course cross-links and sitemap entries. After editing resources, run `npm run learning:pages`, `npm run learning:check` and `npm test`, then commit the generated HTML and `sitemap.xml`. The Learning Hub quality workflow also regenerates and validates these pages.
- Local preview with no production access: `npm run learning:dev` → http://localhost:8080/learning/ (in-memory data).
- Optional browser checks (Playwright is not a repo dependency): `scripts/learning-e2e.mts` (learner journey) and `scripts/learning-admin-e2e.mts` (Command Centre panel).

## Known limitations

- Certificate names are Latin-script only (PDF standard fonts). Other scripts are rejected with a clear message.
- No email recovery: a lost private link is recovered with the one-time recovery code shown at enrolment.
- No QR code on the certificate; the verification URL and certificate ID are printed.
- A name typo after issuance cannot be self-corrected; an admin can revoke, and the learner can re-claim.
- PayPal refund handling depends on PayPal including the order id in the refund webhook.
- Storage figure is an estimate, not a Cloudflare billing number.
- Learning pages carry no third-party analytics or ads. Public catalogue, course overview and resource pages use the existing privacy-first first-party counter; private learner pages are excluded.
