# Boztik Learning Hub — production release runbook

The Learning Hub static pages are published by GitHub Pages from main. The Learning API is deployed separately as the Cloudflare Worker boztik-deliver-api, backed by the existing D1 database boztik-deliver.

The Courses 4–6 release and verified-email assessment controls have already been merged into main (PR #94). Do not recreate, reopen or merge that PR again. The additive database migration is 0026_learning_exam_email_limits.sql.

## Status check, 2 December 2026 (read this first)

- Production D1 has 0001–0027 applied (read-only query, later on 2 December; `0027_spotlight_2.sql` was applied during that day). The "0026 pending" steps below describe the original release; **do not run them again**.
- The public `/api/learning/config` endpoint lists all six courses and reports contributions disabled.
- `wrangler deploy` from current main ships every Worker change on main, including Spotlight 2.0. Which build is currently deployed was not verified; check `docs/spotlight-2-0.md` before the next Worker release.
- Secret values and names configured in Cloudflare, real email delivery and PayPal behaviour were not verified by this check.

### Email send limits

Verification codes are limited per learner link (4/hour), per IP (12/hour) and per recipient address (5/hour, 10/day). A learner who hits the address limit has to wait for the window to pass.

### Site-wide email cap and refunds

- Verification emails are capped at 80 per 24-hour window across the whole site (`LEARNING_EMAIL_DAILY_CAP` overrides it). Once reached, learners see `email_daily_limit` until the window ends. Keep it below the Resend plan quota, which Spotlight and milestone emails also use.
- A partial PayPal refund leaves the contribution `completed` and writes `contribution_partial_refund` to the audit log; Command Centre totals still show the original amount.

## Release gates

The production release is complete only when:
1. A production D1 backup exists outside the repository.
2. Production migration history is confirmed: 0001–0025 applied, 0026 pending, no unexpected gaps.
3. The local source is current with origin/main and contains migration 0026.
4. Email provider configuration and the stable LEARNING_EMAIL_HMAC_KEY are ready.
5. Migration 0026 is applied once to remote D1.
6. The Worker is deployed and API smoke tests pass.
7. GitHub Pages deployment is complete and public course pages are smoke-tested.
8. Learner, assessment, certificate and Command Centre flows are checked end to end.

Stop at the first failure. Do not retry a migration blindly, rotate the HMAC key, or deploy the Worker against an unconfirmed schema.

## 1. Source and validation

From PowerShell:

    Set-Location "D:\Boztik Website"
    git status --short --branch
    git fetch origin
    git log -1 --oneline origin/main
    git pull --ff-only origin main
    Set-Location "D:\Boztik Website\deliver\worker-api"
    Test-Path ".\migrations\0026_learning_exam_email_limits.sql"

The final command must return True. If the working tree is not clean, stop before pulling and review local changes rather than overwriting them.

Then validate locally:

    npm ci
    npm run learning:build
    npm run learning:pages
    npm run learning:check
    npm run typecheck
    npm test
    npm run db:migrate:local

The Learning Hub CI quality and Worker API checks passed on the merged PR head. Run the commands above against the current main checkout before release; earlier PR checks do not prove that the production Worker has been deployed.

## 2. Production D1 verification and backup

The Learning Hub baseline is migration 0023. Migration 0024 adds Spotlight downloads; 0025 adds Creative Toolkit install analytics; 0026 adds verified-email assessment controls, the pseudonymous attempt ledger, reapplications, admin allowances and certificate wording.

Before any production write:
- Export a fresh D1 backup to a secure location outside the repository.
- Inspect remote migration history and the d1_migrations table.
- Confirm migrations 0001–0025 are present in order and 0026 is the only pending migration.
- If history differs, stop and investigate. Never repair migration history by inserting rows manually.

PowerShell commands, run from deliver/worker-api:

    npx wrangler d1 migrations list boztik-deliver --remote
    npx wrangler d1 execute boztik-deliver --remote --command "SELECT * FROM d1_migrations ORDER BY id;"
    npx wrangler d1 export boztik-deliver --remote --output "$env:USERPROFILE\boztik-deliver-before-0026.sql"

Apply only after the backup, source and migration history have all been checked:

    npx wrangler d1 migrations apply boztik-deliver --remote
    npx wrangler d1 migrations list boztik-deliver --remote

Confirm 0026 appears exactly once as applied. Do not run apply again if it is already recorded as applied.

### Retention and privacy

Verified-email identities are retained for 12 months of inactivity (implemented as 365 days). Cleanup removes expired verification challenges and deletes inactive verified-email identities. Deleting an identity cascades to linked email mappings, pseudonymous assessment ledger entries, reapplications and allowances; plaintext email is cleared from any surviving learner session before identity deletion. Issued certificates and public verification records are preserved. Successful identity activity refreshes last_used_at.

The attempt ledger is pseudonymous personal data, not anonymous data. The public privacy notice describes the retention policy. Never export learner data into the repository or share backup links.

## 3. Email configuration and Worker deployment

Courses 4–6 require outbound email verification before the final assessment. Courses 1–3 do not require this verification. Enrolment email and country fields are optional; entering an email during enrolment does not itself send a message or verify the address. The learner requests a code from the assessment verification panel after completing the required lessons. Lessons remain readable if email is unavailable, but assessment start must fail closed.

The Learning Hub reuses the **existing shared outbound-email integration** already used by Spotlight and milestone notifications. Do not create a second email provider or a second set of credentials.

In Cloudflare Dashboard → Workers & Pages → boztik-deliver-api → Settings → Variables and Secrets, configure the Production environment as follows (use the existing provider if it is already configured):

- `EMAIL_PROVIDER_URL` — Worker variable. For Resend, use `https://api.resend.com/emails`.
- `NOTIFY_EMAIL_FROM` — Worker variable containing a sender address/domain verified by the provider.
- `EMAIL_PROVIDER_KEY` — Worker secret containing the provider API key. Required by the Learning Hub email-verification path, including the current Resend integration. Do not rely on unauthenticated provider requests.
- `NOTIFY_EMAIL_TO` — Worker secret containing the Boztik admin inbox. Required for team/owner notifications, but not for learner verification.
- `MILESTONE_EMAILS_ENABLED` — optional variable; leave unchanged unless intentionally disabling milestone notifications.

These names are shared across Learning Hub, Spotlight and milestone notifications. Reuse the same endpoint, verified sender and API key; changing them can affect existing notification features. The Resend endpoint accepts the Learning Hub's JSON payload `{ from, to, subject, text }`.

Do not paste credentials into chat or commit them. If the provider settings are absent, stop before deploying and configure a real transactional email provider and verified sender first. Without `EMAIL_PROVIDER_URL`, `NOTIFY_EMAIL_FROM` and the required provider authentication, Courses 4–6 assessments cannot complete email verification.

Check secret names:

    npx wrangler secret list

If LEARNING_EMAIL_HMAC_KEY already exists, keep it unchanged. If absent, generate a dedicated random key locally and set it directly through Wrangler:

    node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
    npx wrangler secret put LEARNING_EMAIL_HMAC_KEY

Copy the generated value only into the Wrangler secret prompt. Never paste it into chat, commit it, or put it in wrangler.toml. Keep it stable: changing it without a coordinated data migration breaks matching to existing verified-email identities. A key replacement is not a routine troubleshooting step. Before replacing a key, verify whether any rows exist in `learning_verified_emails`, `learning_learner_emails` or `learning_email_verifications`; if any exist, stop and plan a coordinated migration. A zero count in those tables means there are no current verified identities or pending challenges, but does not remove the need to preserve the key after identities are created.

Only after migration 0026 is confirmed applied and email configuration and key are present:

    npx wrangler deploy

### Worker smoke tests

    Invoke-RestMethod "https://deliver-api.boztik.com/api/health"
    Invoke-RestMethod "https://deliver-api.boztik.com/api/learning/config"
    curl.exe -s -o NUL -w "%{http_code}" "https://deliver-api.boztik.com/api/admin/learning/overview"

Expected:
- /api/health returns JSON with status: ok.
- /api/learning/config returns the six-course catalogue and contribution configuration without learner-private data.
- Unauthenticated /api/admin/learning/overview returns HTTP 401, not 200 or 500.

If any result differs, stop and inspect Worker logs before proceeding.

## 4. GitHub Pages and end-to-end checks

A push to main triggers GitHub Pages deployment automatically. Check the latest Deploy GitHub Pages workflow run in GitHub Actions; do not assume the site has published just because source is merged.

After Pages deployment succeeds, check:
- https://www.boztik.com/learning/: catalogue displays all six courses and eight categories.
- https://www.boztik.com/learning/resources/ and article URLs load with correct canonical URLs and course links.
- Course 4–6 pages are readable; enrolment, private learner link, lesson progress and recovery work.
- Private learner, exam, dashboard, resume and thanks routes are noindex.
- https://www.boztik.com/sitemap.xml includes public Learning Hub URLs but excludes private learner URLs.
- /deliver-v3/dashboard.html → sign in → Learning tab loads overview, courses, certificates, learner sessions, reapplications, contributions and storage.

Run a controlled test learner journey:
1. Enrol in a course that requires verified email (Courses 4–6); entering an email at enrolment alone does not send a code.
2. Complete the required lessons, open the assessment verification panel, explicitly request a code and confirm delivery, expiry and single-use behaviour.
3. Complete lessons, start and pass the assessment, and claim the certificate in the Learning Hub. Certificates are not automatically emailed.
4. Download the certificate and open its public verification URL.
5. Test administrator revocation and confirm public verification reports the certificate as revoked.
6. Test a reapplication and a one-attempt admin allowance; confirm the allowance applies to the same verified email identity.
7. Delete the test learner and confirm no test learner data remains, while intended certificate/revocation audit behaviour remains correct.

Do not use a real learner's email for test traffic. Keep test data minimal and remove it after verification.

## 5. Optional PayPal contributions — keep disabled during this release

Contributions are optional and must never gate lessons, results or certificates. Leave the existing contribution feature disabled until all core Learning Hub checks above pass.

If enabled in a later, separately tested release, use PayPal sandbox credentials and webhook first. Do not switch to live payment credentials as part of this release.

## Ongoing operational notes

- Learning storage has its own 1.5 GiB allocation, separate from the Deliver 3 GiB cap. Usage is an estimate.
- No new R2 bucket, binding or cron trigger is required for this release.
- The existing scheduled Worker performs expiry cleanup and Learning usage refresh.
- Adding or editing course content requires regenerating the catalogue/pages and running npm run learning:check and npm test.
- Contributions remain optional; certificates are never conditional on payment.

## Known limitations

- Certificate names are Latin-script only (PDF standard fonts).
- There is no email-based recovery; the recovery code is shown at enrolment.
- Certificates print a verification URL and ID but no QR code.
- A name typo after issuance cannot be self-corrected; an administrator can revoke and the learner can re-claim.
- Storage usage is an estimate, not a Cloudflare billing measurement.
- Learning pages are ad-free and private learner pages are excluded from public indexing.
