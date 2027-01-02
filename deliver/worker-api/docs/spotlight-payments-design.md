# Spotlight payments (Phase 2): design for PayPal Sandbox checkout, webhooks, reconciliation and entitlement

Status: **foundation implemented and under security review; not a production release.** This document records the original design; the approved decisions in `spotlight-decisions-2026-12-31.md` supersede section 2. The implementation defaults to Sandbox, requires an additional explicit flag for Live mode, and must not be treated as production-ready.

## 1. Principles (from the brief)
- Sandbox by default. Live mode requires an additional explicit Spotlight flag; this work adds no live credentials, performs no live transactions and changes no production configuration.
- Prices, product codes and the 30-day term come only from `catalogue.ts`. The browser sends a product code at most.
- A browser return URL or query string never grants anything. Only a PayPal-verified capture does.
- Verified payment and admin publication approval are separate states (already modelled: `spotlight_purchases.status` versus `spotlight_memberships.state`).
- Spotlight records, references, tables and entitlements are isolated from Learning. A Spotlight payment can never unlock Learning, and Learning code never reads Spotlight tables.

## 2. What the existing integration gives us (reuse) and what it does not
Reusable as-is (all exported from `src/learning/paypal.ts`): `paypalFetch` (10 s timeout, 502 on failure), `accessToken` (cached), `centsToValue`, `PAYPAL_HOSTS` (approval-link allowlist), `verifySignature` (PayPal's verify-webhook-signature, raw body spliced), `PaypalConfig`, `PaypalWebhookEvent`.

Not reusable:
- `paypalConfig(env)` also requires `LEARNING_CONTRIBUTIONS_ENABLED=1`. Spotlight needs its own config function (section 7).
- `learning/core` helpers (`newRowId`, `nowSec`, `randomCode`, `audit`): Spotlight uses its own equivalents so there is no dependency on Learning internals.

**Decision needed (isolation test).** `scripts/spotlight-membership-test.mts` currently asserts that nothing under `src/spotlight-membership/` imports from `src/learning/`. Reusing the transport therefore needs one of:
1. *(recommended)* a single adapter file `src/spotlight-membership/paypal-transport.ts` that re-exports exactly the transport primitives above from `../learning/paypal`, and the isolation test is narrowed to: "only that adapter may import `learning/paypal`; nothing may import `learning/core`, `learning/premium/*`, certificates, entitlements or any Learning table". The invariant that matters (no shared records or entitlements) is kept and made more specific, not removed.
2. Extract the transport into a neutral `src/paypal/transport.ts` used by both. Cleanest long-term, but it moves code Learning Premium depends on, which is a regression risk for a payment path in production. Not recommended inside this PR.
3. Duplicate the transport. Rejected: two copies of signature verification drift apart.

## 3. Separate Spotlight webhook endpoint
The shared Learning endpoint/dispatcher below was an original proposal and was not implemented. Spotlight uses `POST /api/spotlight/paypal/webhook`, independently verifies the raw signed body, claims its own event IDs, and reconciles only Spotlight purchases. `src/learning/paypal.ts` and the existing Learning Premium payment path are not modified.

The Spotlight kill switch controls new checkouts only. Signature verification and processing of existing Spotlight payments remain enabled when new sales are paused.

## 4. Purchase lifecycle (mirrors the hardened Premium flow)
References: `BZS-XXXX-XXXX-XXXX`, generated server-side, sent to PayPal as both `custom_id` and `invoice_id`, UNIQUE in the table.

1. **Create** (`POST` Spotlight checkout route, owner-authenticated):
   - Kill switch and sandbox/live guard (section 7); catalogue lookup (`getSpotlightProduct`); profile exists and is eligible to buy (published, not suspended); no live membership and no open purchase for the profile.
   - **Insert the purchase row first** (`pending`, catalogue price, `paypal_env`), with a unique partial index so a profile cannot hold two open checkouts.
   - Claim a short create lease, then call `POST /v2/checkout/orders` with `intent: CAPTURE`, a deterministic payload (reference, amount, currency, description, return/cancel URLs) and `PayPal-Request-Id: bzs-create-<purchase id>` so a retry cannot create a second order.
   - Any ambiguous outcome (timeout, non-2xx, unreadable body) records `create_outcome_unknown` and permits retrying the same checkout with the same PayPal request ID. Retries stop before PayPal's six-hour idempotency retention expires (then `review`); unresolved `review` purchases continue blocking a new checkout.
   - Save the order ID only if the row has no different order ID; otherwise `review` / `paypal_order_id_mismatch`. The approval link must be on a `PAYPAL_HOSTS` host or the purchase goes to `review`.
2. **Customer approves at PayPal**, returns to a Spotlight status page. That page only calls a read endpoint that triggers reconciliation; it grants nothing itself.
3. **Webhook / return-page / cron / admin all call one function**, `reconcileSpotlightPurchase(purchaseId)`:
   - Takes a token-fenced reconciliation lease so concurrent callers serialise; every state commit verifies the current, unexpired token.
   - Re-queries the order from PayPal (never trusts the webhook body). If `APPROVED` it captures with `PayPal-Request-Id: bzs-capture-<purchase id>`; if `COMPLETED`, it verifies the existing capture instead of capturing again, recovering a lost capture response.
   - Marks `completed` only when a capture is `COMPLETED`, `custom_id` equals the reference, currency is USD and the captured amount equals **both** the stored amount and the catalogue price for the stored product. Any mismatch, unknown status or second capture goes to `review` with a machine-readable note. Money is never auto-refunded by code.
   - Full refunds revoke paid entitlements; partial or unverifiable refunds revoke benefits and enter refund review; reversals and disputes revoke the entitlement. The receipt view reflects payment changes without rewriting receipt facts.
4. **On first transition to `completed`, one batch:** purchase `completed` + `completed_at`, membership row created in `awaiting_review` (UNIQUE `purchase_id`, and the partial unique index on live memberships blocks a second live one), and membership history written. The receipt is issued idempotently after that transaction; scheduled reconciliation retries a missing receipt.
   - If a live membership already exists (a duplicate payment that raced the checks), the purchase is held in `review` with `duplicate_payment` and flagged for refund. It never creates a second entitlement.
5. **Admin approval** (separate, Command Centre): approve sets the membership `active`, `activated_at = now`, `expires_at = membershipExpiry(activated_at)`, and publishes the profile in the same atomic batch, so the 30-day term starts at approval. Reject sets `rejected` with `resolution = 'refund_due'`, visible to the customer with a plain-language next step. Refunds themselves are issued in the PayPal dashboard by Clint (no automated refunds).
6. **Expiry:** a cron step flips `active` to `expired` when `expires_at <= now`. `effectiveTier` already treats an overdue row as Free before the job runs, so a late cron cannot extend a benefit. Profile and history are preserved; the customer may repurchase.

## 5. Idempotency and duplicate protection (every layer)
| Risk | Control |
|---|---|
| Duplicate webhook delivery | `spotlight_paypal_events` event-ID claim with a lease token; processed events return `duplicate` |
| Different event IDs, same payment | Reconciliation lease on the purchase plus UNIQUE `paypal_order_id` / `paypal_capture_id` |
| Two receipts / two memberships for one payment | UNIQUE `purchase_id` on receipts and memberships (tested) |
| Two live memberships for one profile | Partial unique index on live states (tested) |
| Customer double-clicks or retries checkout | Open-purchase unique index; deterministic `PayPal-Request-Id` |
| Browser parameter claims "paid" | No code path reads query parameters as proof; status endpoint is read-only |
| Amount / currency / product tampering | Catalogue price re-derived server-side at create and at verification |
| Forged webhook | `verifySignature` before any dispatch; 401 on failure |

## 6. Migration 0057 review
Migration 0057 is additive and has not been applied remotely. It defines the checkout and reconciliation lease fields, unique PayPal order/capture and purchase/receipt constraints, and a unique partial index that blocks a second pending, approved, or unresolved-review checkout for one profile. The migration test exercises existing-profile preservation, reapplication and rollback on an in-memory database.

## 7. Configuration and the kill switch
- `SPOTLIGHT_PAYMENTS_ENABLED === "1"` is required to create **new** checkouts. Absent or any other value means off (default off). It is a Worker variable only; the code never reads it for webhooks, reconciliation, receipts or admin actions.
- Spotlight requires `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET` and `PAYPAL_WEBHOOK_ID` (the existing secrets, unchanged).
- **Live guard:** if `PAYPAL_ENV` is `live`, Spotlight checkout additionally requires `SPOTLIGHT_PAYMENTS_ALLOW_LIVE === "1"`. Production may already run Premium in live mode, so merely enabling Spotlight must not silently start taking real money. This second flag is never set by this work.
- Turning the switch off leaves Learning payments completely untouched (different flag, different tables, different code path) and keeps verified Spotlight payments processing.
- The `Env` type gets the two optional flags (*modify* `src/types.ts`).

## 8. Implementation files
Spotlight implementation modules are under `src/spotlight-membership/`; `src/index.ts` and `src/routes/spotlight.ts` mount the endpoint, and `src/scheduled.ts` runs reconciliation, receipt recovery and expiry. Receipt lookup is `POST /api/spotlight/receipt/:idOrNumber` and requires the profile owner token in the JSON body; a sequential receipt number is not an access credential. The one Learning transport exception is `paypal-transport.ts`. Fake-PayPal payment tests and the exact-import isolation test are `scripts/spotlight-payments-test.mts` and `scripts/spotlight-payments-isolation-test.mts`. No Learning Premium implementation file is changed.

## 9. Focused tests
All payment tests use a deterministic clock and fake PayPal responses; none use live PayPal. Coverage includes signature and payload rejection, duplicate and recoverable webhook claims, retry/crash recovery, concurrent claims, stale leases, create/capture response loss, exact order/reference/amount/currency checks, refunds/reversals/disputes, receipt idempotency, membership approval/rejection/expiry/repurchase, and the Learning import boundary.

## 10. Open questions for Clint
1. Isolation-test option in section 2 (recommended: the single narrow adapter).
2. Upgrade path: may a Featured customer upgrade to Premium mid-term? The schema currently forbids two live memberships, so the default is "no stacking; repurchase after expiry". An upgrade needs a pricing rule decided first.
3. Who can start a checkout: the profile owner via the existing owner-token status page (assumed), and at what point in the application flow.
4. Customer notification: email on payment, approval and rejection through the existing outbox, or dashboard-only for now.
