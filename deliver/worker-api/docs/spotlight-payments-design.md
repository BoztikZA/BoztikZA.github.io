# Spotlight payments (Phase 2): design for PayPal Sandbox checkout, webhooks, reconciliation and entitlement

Status: **design only. No code for this phase exists yet.** Written against `main` at 9f94d95 by reading `src/learning/paypal.ts`, `src/learning/premium/purchases.ts`, `src/learning/routes.ts` and `src/scheduled.ts`. Implementation is deferred to the local environment where Semgrep Guardian works (every file below marked *modify* is an existing file).

## 1. Principles (from the brief)
- Sandbox only. No live credentials, no live transactions, no production secret or configuration change.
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

## 3. Shared webhook endpoint with an ownership dispatcher
PayPal webhooks are registered per URL and verified with that webhook's ID. The existing URL is `POST /api/learning/paypal/webhook` with `PAYPAL_WEBHOOK_ID`. Using it means **no new PayPal webhook registration and no new secret** (a separate endpoint would need a second webhook ID secret, which is a production configuration change not authorised now).

- `handlePaypalWebhook(env, request, premium?)` accepts one `PremiumWebhookHook {owns, handle}` and verifies the signature before dispatching.
- Plan: add a neutral composite in a new file (for example `src/paypal-webhook-dispatch.ts`) that tries Premium first, then Spotlight, and change the single call in `src/learning/routes.ts` (line 135) to pass the composite. `paypal.ts` itself is unchanged. If neither owns the event the existing Learning-contribution path runs exactly as today.
- Ownership: Premium owns an event if its `custom_id` starts with `BZP-` or its order ID is in `learning_purchases`. Spotlight owns an event if the `custom_id` starts with `BZS-` or its order ID is in `spotlight_purchases`. The two prefixes cannot overlap, and the composite checks Premium first, so a Premium event is never routed to Spotlight and Learning behaviour is unchanged. Required test: a `BZP-` event is never claimed by Spotlight and a `BZS-` event is never claimed by Premium.
- The webhook must keep processing when the Spotlight kill switch is off. Verified money is never dropped because new sales were paused (this mirrors how Premium and contributions already behave).

## 4. Purchase lifecycle (mirrors the hardened Premium flow)
References: `BZS-XXXX-XXXX-XXXX`, generated server-side, sent to PayPal as both `custom_id` and `invoice_id`, UNIQUE in the table.

1. **Create** (`POST` Spotlight checkout route, owner-authenticated):
   - Kill switch and sandbox/live guard (section 7); catalogue lookup (`getSpotlightProduct`); profile exists and is eligible to buy (published, not suspended); no live membership and no open purchase for the profile.
   - **Insert the purchase row first** (`pending`, catalogue price, `paypal_env`), with a unique partial index so a profile cannot hold two open checkouts.
   - Claim a short create lease, then call `POST /v2/checkout/orders` with `intent: CAPTURE`, a deterministic payload (reference, amount, currency, description, return/cancel URLs) and `PayPal-Request-Id: bzs-create-<purchase id>` so a retry cannot create a second order.
   - Any ambiguous outcome (timeout, non-2xx, unparsable body, missing id) records `create_outcome_unknown` and tells the customer to retry the same checkout, never to start another. Retries stop before PayPal's six-hour idempotency retention expires (then `review`).
   - Save the order ID only if the row has no different order ID; otherwise `review` / `paypal_order_id_mismatch`. The approval link must be on a `PAYPAL_HOSTS` host or the purchase goes to `review`.
2. **Customer approves at PayPal**, returns to a Spotlight status page. That page only calls a read endpoint that triggers reconciliation; it grants nothing itself.
3. **Webhook / return-page / cron / admin all call one function**, `reconcileSpotlightPurchase(purchaseId)`:
   - Takes a token-fenced reconciliation lease so concurrent callers serialise.
   - Re-queries the order from PayPal (never trusts the webhook body). If `APPROVED` it captures with `PayPal-Request-Id: bzs-capture-<purchase id>`.
   - Marks `completed` only when a capture is `COMPLETED`, `custom_id` equals the reference, currency is USD and the captured amount equals **both** the stored amount and the catalogue price for the stored product. Any mismatch, unknown status or second capture goes to `review` with a machine-readable note. Money is never auto-refunded by code.
   - Refunds, partial refunds and reversals update `refunded_cents` / `reversed_cents` and status; the receipt view reflects them without rewriting history.
4. **On first transition to `completed`, one batch:** purchase `completed` + `completed_at`, membership row created in `awaiting_review` (UNIQUE `purchase_id`, and the partial unique index on live memberships blocks a second live one), receipt issued (`issueReceipt`, idempotent), audit events written.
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

## 6. Schema gaps found in the unreleased 0057 (fix before release)
Premium's #614 added hardening that Spotlight does not yet have. Because 0057 is unreleased, amend it in place rather than adding `ALTER` migrations (D1 `ADD COLUMN` is not re-runnable):
- `spotlight_purchases`: add `reconciliation_token`, `reconciliation_until` (reconciliation lease), `checkout_create_token`, `checkout_create_until`, `checkout_create_origin` (create lease and origin snapshot).
- Add a unique partial index `ON spotlight_purchases(profile_id) WHERE status IN ('pending','approved')` (one open checkout per profile).
- Update `spotlight-membership-migration-test.mts` expectations accordingly. Note: this changes the file hash that any reviewed release digest covers; do it before the digest is computed.

## 7. Configuration and the kill switch
- `SPOTLIGHT_PAYMENTS_ENABLED === "1"` is required to create **new** checkouts. Absent or any other value means off (default off). It is a Worker variable only; the code never reads it for webhooks, reconciliation, receipts or admin actions.
- Spotlight requires `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET` and `PAYPAL_WEBHOOK_ID` (the existing secrets, unchanged).
- **Live guard:** if `PAYPAL_ENV` is `live`, Spotlight checkout additionally requires `SPOTLIGHT_PAYMENTS_ALLOW_LIVE === "1"`. Production may already run Premium in live mode, so merely enabling Spotlight must not silently start taking real money. This second flag is never set by this work.
- Turning the switch off leaves Learning payments completely untouched (different flag, different tables, different code path) and keeps verified Spotlight payments processing.
- The `Env` type gets the two optional flags (*modify* `src/types.ts`).

## 8. Files
New (all under `src/spotlight-membership/` unless stated): `paypal-transport.ts` (adapter), `config.ts`, `checkout.ts`, `reconcile.ts`, `webhook.ts` (hook), `activation.ts` (approve / reject / expire), `routes.ts`; `src/paypal-webhook-dispatch.ts`; tests `scripts/spotlight-payments-test.mts` (mock PayPal `fetch`, no network).
Modify (need Semgrep): `src/types.ts`, `src/learning/routes.ts` (one line), `src/scheduled.ts` (reconcile + expiry steps in their own try/catch, after Premium's), the Spotlight router that mounts the new routes, `package.json`, `migrations/0057_spotlight_membership.sql` (section 6), the isolation test (section 2).

## 9. Test plan (mock PayPal; sandbox semantics; never a real call)
Config (default off, live guard, kill switch leaves webhooks running); checkout (price from catalogue regardless of body, unknown product, no live membership/open checkout, ambiguous create outcomes and same-checkout retry, order-ID mismatch, bad approval host); webhook (forged signature 401, duplicate event, concurrent distinct events for one purchase, ownership matrix BZP/BZS, unknown order); reconciliation (capture, partial / full refund, reversal, amount / currency / custom_id mismatch to review, pending capture, delayed webhook recovered by cron, return-page read does not grant); entitlement (completed creates `awaiting_review` and a receipt, never an active membership; approve starts the clock at approval; reject records `refund_due`; expiry; duplicate payment held in review); regression (the full existing `npm test`, Learning Premium and contribution webhooks unchanged).

## 10. Open questions for Clint
1. Isolation-test option in section 2 (recommended: the single narrow adapter).
2. Upgrade path: may a Featured customer upgrade to Premium mid-term? The schema currently forbids two live memberships, so the default is "no stacking; repurchase after expiry". An upgrade needs a pricing rule decided first.
3. Who can start a checkout: the profile owner via the existing owner-token status page (assumed), and at what point in the application flow.
4. Customer notification: email on payment, approval and rejection through the existing outbox, or dashboard-only for now.
