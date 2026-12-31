# Premium Course 1 — internal technical and integration evidence

**Review date:** 2026-12-31  
**Candidate:** Advanced Cybersecurity and Ethical Hacking, revision 2.2 / assessment v2.7.0  
**Evidence type:** read-only production inspection plus repository/CI review  
**Decision:** internal technical review remains open; this record does not authorize publication, payment activation, production deployment, or learner entitlements.

## 1. Production Worker and configuration

Read-only Cloudflare inspection of `boztik-deliver-api` confirmed:

- Deployed version: `9767c6a2-9280-488c-94e3-ea26a0c0e327`, created 2026-12-29.
- The Worker is bound to the production D1 database and R2 bucket.
- PayPal client, secret, webhook ID and environment are configured as secret bindings. Secret values are not exposed by the API and were not retrieved.
- `LEARNING_PREMIUM_ENABLED` is absent. Premium therefore remains disabled.
- Worker logs are enabled and persisted; traces are disabled; query-string redaction is disabled in the deployed version.

The deployed Worker version predates the current main-branch checkout-recovery implementation. Source code and production runtime are not yet reconciled to one release identity. No Worker deployment was performed.

## 2. Premium storage and publication

Read-only Supabase inspection confirmed the project is active and healthy.

- `premium-course-content`: private; 3 MiB object limit; zero objects.
- `premium-workbooks`: private; 50 MiB object limit; zero objects.
- Production D1 `learning_premium_content` inventory: zero rows.

The bucket privacy and size limits are correctly configured, but there is no published Premium course JSON, exam JSON or workbook PDF. Therefore authenticated delivery, integrity, access-denied and recovery-copy behaviour cannot be verified against real published assets. G13 is partial, not passed.

## 3. Observability remediation staged in source

This PR adds `redact_query_string = true` to `deliver/worker-api/wrangler.toml`, following Cloudflare's current Wrangler configuration reference. It is a source-only correction. The live Worker remains unchanged until a separately approved deployment.

Traces remain disabled intentionally; enabling them requires a separate data-minimisation and operational review. Alert coverage, monitoring ownership, log sensitivity review and incident runbook sign-off are not evidenced. G18 remains partial.

## 4. Checkout and payment integration

The current main-branch checkout implementation already includes a bounded retry window, a per-purchase create lease, a stable PayPal idempotency key and regression coverage for lost create responses and duplicate-order prevention.

An older open checkout-recovery PR (#616) is 50 commits behind main and contains a superseded retry implementation. It must not be merged as-is. The current source implementation is the relevant baseline; production still runs the older deployed Worker version noted above.

The existing automated payment tests are not equivalent to real PayPal Sandbox evidence. The owner-confirmed Sandbox happy path remains the only recorded live-provider scenario. Cancellation, duplicate webhook delivery, invalid signature, wrong amount/currency, refund, reversal, delayed webhook and manual recovery scenarios remain unevidenced against PayPal Sandbox. No new transaction was initiated.

## 5. Supabase project security findings outside Premium delivery

The Supabase security linter returned no critical findings, but it did report warnings that need a separate scoped review:

- Three public-schema `SECURITY DEFINER` delivery analytics functions are executable by `anon` and `authenticated`: `increment_delivery_downloads`, `record_delivery_download` and `record_delivery_view`. Their inspected bodies update delivery counters; caller usage and abuse controls must be checked before changing grants.
- Leaked-password protection is disabled.
- `pg_net` is installed in the `public` schema.

These findings are recorded, not silently changed. Revoking function grants or changing Auth settings could affect the existing Deliver application and requires caller/impact analysis plus a separate reviewed migration/configuration change.

## 6. CI and repository state

- PR #666's Worker, Learning Hub build/test and Cloudflare Pages checks passed before merge.
- The merge to main triggered a fresh Worker API and Learning Hub regression run. The Worker job passed; the Learning Hub complete regression suite was still running at the time of this inspection.
- The PR does not represent a production Worker deployment. The Pages deployment workflow ran on merge; Premium remains disabled and no Premium assets are published.
- Older open recovery PRs #641 and #642 are stale relative to main; #642 is marked non-mergeable/dirty. They are not safe to merge without rebase and review.

## 7. Gate disposition after this review

- **G13 — PARTIAL:** private buckets and limits verified; no assets exist, so delivery integration cannot be exercised.
- **G15 — PARTIAL:** deployed bindings and disabled Premium flag verified; PayPal environment value and exact release-build/runtime parity remain unverified.
- **G18 — PARTIAL:** persisted logs verified; deployed query-string redaction is off. Source config now corrects this for the next separately approved Worker deployment; alerts and runbooks remain open.
- **G10, G11, G12, G14, G16 and G17 remain open/partial as already recorded.** Static source tests do not replace exact-build, real-provider, real-device or operational recovery evidence.
- G24 remains **NOT AUTHORIZED**.

## 8. Safety boundary

This review made read-only calls to Cloudflare, D1 and Supabase, and a source-only Wrangler configuration change in this PR. It did not change production D1, Supabase buckets or data, PayPal transactions, secrets, feature flags, Worker deployments, entitlements or published Premium assets.

The course remains an internal review candidate and is not ready for sale or publication.
