# Premium PayPal Sandbox acceptance procedure

**Status: PARTIALLY EXECUTED — owner-confirmed happy path only.** The course owner reports that a real PayPal Sandbox Premium purchase completed successfully during the week before 2026-12-31 and appeared in Command Centre records. This is owner-reported evidence; the exact purchase reference, test Worker SHA and webhook event evidence have not yet been independently matched. The remaining scenarios below are not evidenced as complete. This document does not authorize production configuration, live checkout, deployment, migration or charges.

## Purpose and safety boundary

The automated suite `npm run test:learning-premium` uses an in-process PayPal fake and local SQLite fixtures. It is a strong regression suite, but it cannot establish that the configured PayPal Sandbox merchant, webhook registration, credentials, network path and actual PayPal event payloads work together.

Run this procedure only in a dedicated non-production environment with:
- a separate Worker deployment or isolated preview environment;
- a dedicated non-production D1 database and private storage bucket;
- `PAYPAL_ENV=sandbox`;
- Sandbox REST app credentials and that app's exact webhook ID stored only as environment secrets;
- `LEARNING_PREMIUM_ENABLED=1` only in that isolated environment;
- the exact candidate Worker build SHA and course catalogue version recorded before testing.

Do not point a Sandbox webhook at the production Worker or production D1. Do not copy credentials, access tokens, webhook signing material, payer details, or full raw webhook payloads into GitHub, issue comments, this repository, or chat. Never enable `PAYPAL_ENV=live` as part of this procedure.

## Preconditions

- [ ] Record repository, branch, Worker build SHA, environment name and UTC test window.
- [ ] Confirm the Worker reports the expected build SHA from its health endpoint.
- [ ] Confirm the environment is isolated from production D1, R2/Supabase buckets, secrets and learner records.
- [ ] Confirm the PayPal Sandbox app's webhook URL points to this non-production Worker and the configured webhook ID belongs to that app.
- [ ] Confirm the Sandbox merchant account owns the app and the separate Sandbox personal/buyer account can complete checkout.
- [ ] Confirm the Premium catalogue price is USD 5.00 and the candidate course's course JSON, exam JSON and workbook are published privately in this environment.
- [ ] Confirm the Premium switch is enabled only in this isolated environment and the contribution switch is not accidentally required for Premium.
- [ ] Confirm no real payment method or live PayPal account is used.

**Stop immediately** if the Worker build, environment, D1 database, storage bucket, PayPal mode or webhook URL cannot be positively identified.

## Execution matrix

Use a fresh test learner for each independent scenario unless the scenario explicitly tests an existing purchase. Record the purchase reference, expected outcome, observed outcome, event IDs (or safe truncated identifiers), UTC time and evidence link. Do not record buyer personal data.

| ID | Scenario | Expected result |
|---|---|---|
| SB-01 | Create a Premium checkout | PayPal Sandbox approval page opens; server-stored purchase is pending; amount is USD 5.00; no entitlement yet. |
| SB-02 | Buyer cancels before approval | No entitlement; purchase remains non-completed/eligible for safe expiry or review; learner can see a truthful pending/failed state. |
| SB-03 | Buyer approves and capture completes | PayPal webhook is signature-verified; server independently fetches the order; exact reference, capture status, amount and currency match; exactly one active entitlement is created. |
| SB-04 | Reload return page and repeat verification | No duplicate capture, entitlement or audit transition; same purchase reference and state. |
| SB-05 | Redeliver the same webhook event (Sandbox dashboard redelivery where available) | Duplicate event is acknowledged safely; no duplicate entitlement or financial transition. |
| SB-06 | Deliver a different event ID for the same order (only through supported Sandbox event tooling) | Purchase-level serialization and server reconciliation preserve one financial state and one entitlement. |
| SB-07 | Refund the completed Sandbox capture through the Sandbox merchant UI | Purchase/refund state reconciles from PayPal; the associated entitlement is revoked; the learner can no longer retrieve protected course content. |
| SB-08 | Partial refund, if the Sandbox account/UI supports it | Partial refund is recorded accurately and flagged for the documented human decision; do not assume access should be revoked automatically. |
| SB-09 | PayPal API/webhook temporarily unavailable | No false success or access grant; retry/reconciliation recovers without duplicate order or entitlement. Use a controlled non-production fault only; do not disrupt a shared service. |
| SB-10 | Reconciliation after a delayed webhook | Cron/admin reconciliation independently checks PayPal and converges to the correct state; one entitlement at most. |
| SB-11 | Wrong environment or invalid webhook signature | Request fails closed; no purchase state or entitlement changes. Use a test-only configuration or forged request, never alter the production app. |
| SB-12 | Reversal/chargeback | Verify only if PayPal Sandbox exposes a supported dispute/reversal simulation for the test account. Otherwise record **NOT TESTABLE IN SANDBOX** and retain automated regression evidence; never fabricate a PayPal-signed event. |

For SB-07/SB-08, verify both sides: the purchase ledger and entitlement state, plus a real protected-content request using the test learner token. A revoked entitlement must not be able to retrieve lesson content or workbook bytes. Preserve already-earned certificate behaviour as defined by the product policy; a refund is not permission to silently delete learner records.

## Evidence record

Create a separate restricted evidence record for each run. Minimum fields:

- run ID and UTC timestamp;
- repository commit SHA and Worker build SHA;
- environment label (must say Sandbox);
- PayPal Sandbox app/webhook configuration identifier (not secrets);
- test case ID;
- purchase reference and course slug;
- expected and observed purchase status, activation status and entitlement status;
- safe event identifier (redact or truncate if needed);
- HTTP result/status and correlation ID;
- protected-content access result before/after refund;
- pass/fail/not-testable, operator and notes.

Never attach full webhook bodies, OAuth tokens, client secrets, webhook secrets, buyer email/name/address, card data or unredacted account identifiers. Screenshots must be redacted before storage.

## Acceptance criteria

The Sandbox lifecycle is accepted only when:
- SB-01, SB-02, SB-03, SB-04, SB-05, SB-07, SB-09 and SB-10 pass;
- SB-08 is either passed or explicitly recorded as unsupported by the Sandbox account and escalated for manual policy handling;
- SB-06 is passed where supported by PayPal tooling, otherwise automated concurrency tests remain the evidence for this behaviour;
- SB-11 passes;
- SB-12 is passed or explicitly recorded as not testable, with no fabricated evidence;
- no scenario grants access before independently verified completed capture;
- refund/reversal states never silently restore access;
- all test records reconcile to the same purchase reference and exact Worker build SHA;
- all failures are resolved and the full automated `npm run test:learning-premium` suite passes on the same source commit.

A single successful purchase is not sufficient. Any unexplained mismatch, duplicate charge/order, entitlement inconsistency, missing webhook, invalid signature acceptance, or inability to prove environment isolation is a **release blocker**.


## Owner-reported prior Sandbox run (partial evidence)

**Status: PARTIALLY EXECUTED — owner-confirmed happy path; remaining scenarios not yet evidenced here.**

The course owner reports that a real PayPal Sandbox Premium purchase was completed successfully during the week before 2026-12-31 and that the resulting transaction appeared in the Boztik Command Centre records. This supersedes the original blanket **NOT RUN** status for the basic checkout and successful-payment/recording path (SB-01 and the payment-confirmation portion of SB-03).

This is an owner-reported result, not an independently inspected evidence artifact in this repository. The exact test date, purchase reference, Worker build SHA, webhook event identifier, and before/after entitlement evidence have not been attached here. Do not infer that refund, duplicate delivery, replay, cancellation, outage recovery, delayed reconciliation, invalid-signature, partial-refund, or reversal scenarios were tested. Record those separately; do not repeat the already-successful basic purchase solely to prove the same happy path again.

No production payment configuration or learner records were changed by recording this note.

## Closeout

- [ ] Attach the restricted, redacted evidence record and test report to the release review.
- [ ] Record unresolved limitations and unsupported Sandbox cases.
- [ ] Confirm Sandbox checkout is disabled after the test window if the environment is no longer actively used.
- [ ] Keep production `LEARNING_PREMIUM_ENABLED` and live PayPal configuration unchanged until separate explicit release approval.
- [ ] Obtain owner approval for the exact tested Worker SHA and the next release stage.

**Current result: PARTIALLY EXECUTED.** SB-01 and the payment-confirmation/recording portion of SB-03 are owner-confirmed as successful, but their exact environment and transaction evidence remain to be independently reconciled. All other scenarios remain **NOT EVIDENCED** unless separately recorded above. No refund, reversal, deployment or production operation is implied by this checklist.
