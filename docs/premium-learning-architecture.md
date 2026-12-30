> **Superseded historical assessment — 30 December 2026**
>
> This document records the original implementation proposal and must not be used as the current architecture or release checklist. Several decisions changed during implementation. In particular, the current Premium storage design uses **private Supabase Storage as the primary store**, with retained **private Cloudflare R2 recovery copies**; it is not the original R2-only design described below. Current implementation and release status are maintained in:
>
> - [Premium Course 1 release runbook](premium-course1-release-runbook.md) — authoritative release gates and current readiness status.
> - [Premium cybersecurity release readiness](premium-cybersecurity-release-readiness.md) — evidence, validation history and outstanding approvals.
> - The implemented Worker source under `deliver/worker-api/src/learning/premium/` — implementation truth for payment, entitlement, content and storage behavior.
>
> **Current-state corrections:** D1 remains the required transactional store for purchases, entitlements, exam attempts and audit history. Private Supabase buckets hold Premium course/exam JSON and workbook PDFs; R2 recovery copies are retained. The Worker verifies PayPal orders server-side before activation, uses the server catalogue price, and reconciles refunds/reversals. Premium publication and checkout remain fail-closed until database, storage, content and configuration readiness checks pass. No statement in this historical proposal authorises a production migration, upload, deployment, feature activation or live charge.
>
> The sections below are retained for historical design rationale only; where they conflict with the runbook or current source, the runbook and current source take precedence.

# Boztik Learning Premium: architecture assessment and implementation plan

Status: draft for independent review. Branch `feat/learning-premium-platform`. Nothing in this document is merged or deployed.
Written before development, as required by the assignment (section 1). It is updated as decisions change; the PR description carries the final state.

## 1. What exists today (verified by reading the code)

| Area | Current state | Consequence for Premium |
| --- | --- | --- |
| Hosting | Static site on GitHub Pages (`deploy-pages.yml` stages `learning/` and others into `_site`). Dynamic work on Cloudflare Worker `boztik-deliver-api` (D1 `boztik-deliver`, private R2 bucket `boztik-deliveries`, two crons). | Premium backend belongs in the same Worker. No new hosting. |
| Repository visibility | **Public** (`gh api`: `private:false`, Pages enabled). | Anything committed, including lesson text, exam banks with answers and workbook PDFs, is world-readable. See section 2. |
| Free course content | Public `learning/courses/<slug>/course.json` fetched by the browser. Exam banks bundled in the Worker (answers server-side only, but source is in the public repo). | Acceptable for free courses. Not acceptable for paid content. |
| Learner identity | No passwords. Private-link bearer token (SHA-256 hashed with `AUTH_TOKEN_SALT`), `public_ref`, recovery code. Optional verified email via keyed HMAC + Resend. | Entitlements must survive a lost browser. Design in section 4.3. |
| Admin | One admin identity, bearer session + TOTP. `requireSession` returns an email string. No roles. | Real RBAC does not exist. Premium adds a central permission function and mandatory justification + audit; true multi-role RBAC is documented as a limitation. |
| Payments | PayPal Orders v2 (`src/learning/paypal.ts`), table `learning_contributions`, webhook verified through PayPal `verify-webhook-signature`, amount/currency check, refund handling, sandbox by default. Contributions are explicitly non-gating. | Reuse PayPal helpers. No second provider. Gating purchases need stricter idempotency and server-side order verification than contributions have. |
| Webhook idempotency | `learning_webhook_events`: insert event id, delete on failure. A crash between insert and delete can lose an event. | Premium gets a processed-state table so an event is only marked done after activation commits. |
| Certificates | Rendered on demand with pdf-lib, IDs `BZL-XXXX-XXXX-XXXX`, public verification with minimal disclosure, non-accredited wording. | Add a `tier` and a distinct premium layout. Existing verification untouched. |
| R2 | `assertSafeKey` allows only `deliveries/`, `spotlight/`, `discover/`. Orphan sweep only touches those prefixes. Storage reconcile counts every object toward the 3 GiB delivery cap. | New prefix `learning-premium/` is safe from the sweep, but `assertSafeKey` and the byte accounting must be extended deliberately. |
| Command Centre | `deliver-v3/dashboard.html` + `js/learning-manager.js`, sub-views per feature, backed by `/api/admin/learning/*`. | Add a Premium sub-view and API in the same pattern. |
| Tests / CI | `node:sqlite` D1 shim running real migrations, Worker entry driven directly, PayPal mocked at `globalThis.fetch`. CI: worker-check, learning-hub-quality, deploy-pages. Migrations at 0041. | Premium tests follow the same harness. Next migration is `0042`. |
| Supabase | Fully removed from the Worker. | Do not reintroduce. Keep payment/entitlement logic behind small functions so a later migration is a data move, not a rewrite. |

Baseline on untouched `main` (run in this session, Node 22.24): `typecheck` pass; `learning:check` pass; `test:learning` 39 pass; `test:learning-support` 14 pass; `test:learning-resources` pass; `test:command-centre` 13 pass. The full `npm test` and any browser tests were not run for the baseline.

## 2. The central problem: the repository is public

The assignment asks for paid lesson content, a graded final exam with explained answers, and private PDF workbooks. If any of that is committed to this repository it is readable by anyone, which defeats the product, and Pages would publish anything under `learning/`.

Decision:

- Premium lesson bodies, exam banks (with answers and explanations) and workbook PDFs are **never committed to this repository** and never placed under a published folder.
- They are stored in the existing private R2 bucket under `learning-premium/` and are written only through a validated admin upload route (or the equivalent CLI script that calls the same validator).
- The repository holds the code, the content schema and validator, the PDF/workbook generator, and small synthetic fixtures for tests. It also holds public marketing metadata (title, summary, outcomes, module titles, price), which is meant to be public.
- A test fails the build if public outputs (`learning/data/courses.json`, generated static pages, the course manifest bundled in the Worker) contain premium lesson bodies or exam answers.
- The authored content is delivered to Clint as files alongside the PR, with an upload runbook. This means the reviewer reading the PR sees the machinery and the schema, not the paid text. If the reviewers need to read the text, it can be shared in a private channel; it must not go in the PR.

Trade-off, stated plainly: this keeps paid content paid, at the cost of reviewers not seeing it in the diff. The alternatives (a private repository, or encrypting content in the public repo) were considered. A private repo breaks GitHub Pages hosting of the site. Encrypted blobs in a public repo work but add key management and still publish the ciphertext permanently.

## 3. Reuse / modify / build

Reuse unchanged: learner sessions, `requireLearner`, throttle helpers, `audit()`, exam engine core, certificate ID generator and verification page, PayPal fetch/token/signature helpers, SQLite test harness, Command Centre shell.

Modify (additively): `routes.ts` (premium gate at enrol, lesson content, attempt start; new endpoints), `paypal.ts` (dispatch events whose order belongs to a premium purchase), `certificates.ts` / `certificate-pdf.ts` (tier), `types.ts` (course tier), `usage.ts` (new tables), `r2.ts` (new prefix), `storage.ts` (account the prefix), `admin-routes.ts` (mount premium admin), `learning-manager.js` and `dashboard.html` (Premium tab), `learning-pages.mts` (premium landing pages, sitemap), `index.html` and Learning Hub pages (Free vs Premium sections), `privacy.html`, `terms.html`, `learning/privacy`.

Build new: migration `0042_learning_premium.sql`; `src/learning/premium/` (catalogue, purchases, entitlements, verification, content gate, workbooks, admin); premium content schema + validator + upload script; workbook generator; premium player and purchase UI; tests.

## 4. Design

### 4.1 Feature flag
`LEARNING_PREMIUM_ENABLED=1` is separate from `LEARNING_CONTRIBUTIONS_ENABLED`. Off by default. With it off, no premium route accepts payments and the Hub shows no purchase buttons. PayPal credentials are required in addition; sandbox is the default environment.

### 4.2 Payment and activation
1. Learner starts checkout. The server creates a PayPal order for the **server-side catalogue price** (USD 5.00; the client never sends an amount), with `custom_id`/`invoice_id` set to the unique Learning Hub payment reference `BZP-XXXX-XXXX-XXXX`, and inserts a `learning_purchases` row (`pending`) linked to learner and course.
2. PayPal approves. Activation can be triggered three ways, all through one idempotent function `settlePurchase(orderId)`:
   - the PayPal webhook (signature verified with PayPal),
   - the return page calling `POST /api/learning/premium/purchases/:ref/verify`, which makes the **server** fetch the order from PayPal (captures it if approved, never trusts frontend query parameters),
   - a cron reconciliation pass over stale `pending` and `completed-but-not-activated` rows.
3. `settlePurchase` checks: order id matches the stored purchase, status `COMPLETED`, capture amount and currency equal the catalogue price, `custom_id` equals the reference. Mismatch moves the purchase to `review` (no access) and writes an audit row. Success commits purchase update + entitlement + history row in one D1 batch.
4. If the capture succeeded but activation failed, the purchase is `paid_activation_failed`, shown in Command Centre and retried by the cron.
5. Refunds: a full refund or reversal revokes the entitlement and records it. A partial refund is recorded and flagged for manual decision (it does not silently revoke).
6. Webhook events are stored in a processed-state table. An event is marked processed only after its effects commit, so a crash leaves it retryable. Duplicate deliveries are no-ops.

Fallback: if `LEARNING_PREMIUM_ENABLED` is on but PayPal verification is unavailable, no access is granted automatically. Command Centre manual grant (with justification) is the documented fallback.

I cannot reach PayPal from this environment and hold no sandbox credentials. Automated tests mock PayPal at `fetch`. The PR will state that a real sandbox run was **not** performed unless it actually is, and gives Clint a manual sandbox checklist. Payment will not be described as complete until that is done.

### 4.3 Entitlements and recovery
Learners have no accounts, so an entitlement is stored against the learner row and, when the learner has a verified email, also against the keyed email hash. A learner who loses their browser can recover through the existing recovery code, or (if email is verified) re-link through email verification, or ask for an admin re-link using the payment reference. Entitlements are per course and lifetime. Deleting a learner via `DELETE /me` retains the minimal purchase/financial record (reference, amount, status, dates) with the learner link nulled, mirroring how contributions are handled; the retention wording is flagged for legal review, not invented.

### 4.4 Content and exam gating
Premium lessons are served by an authenticated endpoint that checks the entitlement, reads the JSON from R2, and returns one lesson at a time. The exam engine reuses the existing attempt flow; the premium bank is loaded from R2 at attempt start. Answers and explanations are released only after submission, as today. Gating is enforced server-side on enrol, lesson fetch, progress, attempt start and workbook download.

### 4.5 Workbooks
PDFs live under `learning-premium/workbooks/<course>/v<N>.pdf` with a metadata row (size, SHA-256, version). Download goes through the Worker: entitlement check, stream from R2, `Cache-Control: private, no-store`, `Content-Disposition: attachment`, no public URL, download logged (with a cleanup job). Admin upload validates the `%PDF-` magic, size cap and hash.

### 4.6 Certificates
Add a `tier` column; premium certificates get a distinct layout (still pdf-lib), the same ID format and verification page, and the non-accredited statement. Free certificates and their verification are unchanged.

### 4.7 Command Centre
New `/api/admin/learning/premium/*`: overview, purchases (search by reference/PayPal id/learner ref), learners, entitlements with history, grant / revoke / restore (justification required, audited), reconcile, inconsistency report (paid without access, access without payment), revenue (gross, refunded, net, reported PayPal fees), workbook upload/list, audit view. Permissions go through one `requirePremiumAdmin()` function. Payer email and PayPal payer details are not stored beyond what the order needs and are not shown in lists.

### 4.8 Security checklist
Server-side prices; origin checks on mutating routes; persistent D1 throttles on purchase/verify/download; constant-time comparisons; no secrets in responses or logs; strict input validation; no raw provider payloads returned to the browser; D1 reads kept low by fetching one lesson per call and caching course metadata; premium pages `noindex`.

## 5. Phases

1. Architecture doc (this file), migration 0042, purchases/entitlements/webhook-state logic, tests.
2. Content gate, workbook storage and delivery, premium exam wiring, tests.
3. Premium certificates, admin API and Command Centre tab, tests.
4. Learner UI (landing, checkout return, player), Hub and homepage sections, SEO and sitemap.
5. Course content (three courses, exam banks, final projects), workbook generator and generated PDFs, content upload runbook.
6. Privacy/Terms updates, full test run, PR.

## 6. Open risks and limits (to be restated in the PR)

- No real PayPal sandbox run from this environment.
- Single-admin system: there is no multi-role RBAC; permission checks are centralised and audited, but not role-differentiated.
- Reviewers will not see paid lesson text in the diff (section 2).
- PayPal fees are a large share of a USD 5 sale; revenue views show reported fees where PayPal returns them.
- POPIA, Electronic Communications and Transactions Act (cooling-off for digital goods), Consumer Protection Act and cross-border transfer wording need professional legal review before launch.
- Resend verification emails are capped at 80 per 24 hours site-wide; heavy use of email-based recovery can hit it.
