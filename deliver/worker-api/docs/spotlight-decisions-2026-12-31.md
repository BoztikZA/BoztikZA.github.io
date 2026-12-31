# Spotlight decisions and pre-release check record (2026-12-31)

Status: **decision record plus specification. Nothing in this file is implemented.** It supersedes `spotlight-payments-design.md` section 2 (isolation) and its open questions 1 and 2. Approved by Clint on 2026-12-31. Implementation of everything marked "to build" waits for a working Semgrep Guardian in the local environment.

## 1. PayPal transport adapter: approved with strict limits

### Approved scope (exact)
- Exactly **one** file may import from the Learning implementation: `src/spotlight-membership/paypal-transport.ts`.
- It may import exactly three named bindings from `../learning/paypal`: `paypalFetch`, `accessToken`, `verifySignature`. Nothing else: not `centsToValue`, `PAYPAL_HOSTS`, `PaypalConfig`, `PaypalWebhookEvent`, `createContribution` or any other export.
- No imports of Learning payment records, entitlements, tables, course logic, certificates, `learning/core`, `learning/premium/*` or customer data, from any Spotlight file including the adapter.
- Spotlight keeps its own payment records, `BZS-` references, product IDs, entitlement logic and reconciliation, and defines its own `centsToValue`, approval-host allowlist, config type and webhook-event type (all trivial and independently tested).
- The exception is not to be broadened without Clint's approval.

### Inspection result (done before approving use, as required)
`paypalFetch` (10 s timeout), `accessToken` (cached client-credentials token) and `verifySignature` (PayPal's verify-webhook-signature, raw body spliced) are **transport-level**: none reads or writes the database, none touches Learning records, entitlements or courses. Findings the adapter must handle:
1. **Learning customer copy in two error messages.** `paypalFetch` and `accessToken` throw `HttpError(502, "paypal_unavailable", "... You can skip this step; your certificate is not affected.")`. Shown to a Spotlight customer this is wrong. The adapter must catch `HttpError` with code `paypal_unavailable` and rethrow it with Spotlight copy (same code and status, so callers behave identically). Test required. `verifySignature` messages are neutral.
2. **Load-time coupling.** `learning/paypal.ts` itself imports `./core` and `./certificates` at module load. Importing the three helpers therefore pulls those modules into the Spotlight import graph transitively. This cannot be avoided without extraction (below). Spotlight source never uses anything from them; the architectural test governs Spotlight's own source files.
3. **Shared token cache.** `accessToken` keeps a module-level cache keyed by `env + client ID`. Spotlight and Learning use the same PayPal app credentials, so the cached token is identical and sharing it is harmless. Documented, not a defect.
4. **Config shape.** `accessToken` and `verifySignature` take a config with `{ enabled, env, base, missing }`. Spotlight builds its own object of that shape (TypeScript is structural, so no type import is needed).

### Alternative considered first: extract a neutral transport module
Move the three helpers to `src/paypal/transport.ts`, with `learning/paypal.ts` re-exporting them. Benefits: no Spotlight-to-Learning import at all; the Learning copy could become a parameter. Costs: edits `learning/paypal.ts`, which every Premium purchase, contribution and webhook depends on; touches the payment path of a live product; needs the full Premium regression plus new tests; changes message behaviour unless done with care. Not needed to ship Spotlight, and the brief forbids a broad refactor merely to avoid the adapter. **Decision: use the adapter now. Revisit extraction only after the Spotlight payment system is stable, as its own reviewed change.**

### Architectural tests to add (replace the current blanket isolation assertion with these; to build)
Scope: every file under `src/spotlight-membership/` and any future Spotlight payment module. The tests must fail the build if:
1. Any file other than `paypal-transport.ts` has an import, re-export, `require`, or dynamic `import()` whose specifier resolves into `learning/`.
2. `paypal-transport.ts` imports from anything in `learning/` other than `../learning/paypal`, or imports from that module anything but the exact set `{paypalFetch, accessToken, verifySignature}` (no namespace import, no default import, no `export * from`, no type-only import of other symbols).
3. Any file under `src/learning/` imports from `spotlight-membership/` (the reverse direction stays clean). The only shared wiring is a neutral dispatcher file outside both folders.
4. Any SQL string in Spotlight source references a `learning_` table, and any Learning SQL references a `spotlight_` table.
5. `paypal-transport.ts` rewrites the Learning-specific `paypal_unavailable` copy (behavioural test with a mocked failing `fetch`).
6. The allowed-symbol set is pinned in the test itself, so widening it requires editing a test, which is a visible, reviewable change.
The existing assertion (no import from `learning/` anywhere) stays in force for every file except the adapter; it is made more precise, not removed.

## 2. No mid-term upgrades: approved

Featured and Premium are **separate one-time purchases**. No upgrade, stacking, proration, partial refund or automatic conversion.

| Profile state | May start a checkout? |
|---|---|
| Free, no membership, no open checkout | Yes (Featured or Premium) |
| Open checkout (`pending` / `approved` purchase) | No: finish or let it resolve |
| Membership `awaiting_review` (paid, not yet approved) | **No** |
| Membership `active` (any tier) | **No**, including Featured trying to buy Premium |
| Membership `rejected` or `revoked` | Yes (it is no longer live) |
| Membership `expired` | Yes: repurchase, including a different tier |

Rules:
- The paid term is 30 days from **admin-approved activation**, unchanged. Existing expiry and entitlement rules (`effectiveTier`, the live-membership unique index) are not modified by this decision; they already enforce "one live membership per profile".
- The server enforces this in checkout creation (before any PayPal order exists) with a specific error code, for example `membership_active` (409), and again when a verified payment arrives, where a racing duplicate is held in `review` as `duplicate_payment` and flagged for a full manual refund. It never creates a second entitlement.
- Refunds remain manual and full, issued by Clint in the PayPal dashboard. No partial-refund or proration code.
- **Customer-facing requirement (Phase 4 and checkout):** the pricing comparison, each purchase button area, the checkout confirmation and the status page must say plainly, before payment: "Each plan is a one-time 30-day purchase. You cannot upgrade or switch plans while a plan is active or awaiting approval; you can buy another plan after it expires." Buttons for a blocked state are shown disabled with the reason, not hidden. The same sentence belongs in the receipt footer.
- Reconsider upgrades only after the payment and membership system is stable.

## 3. Premium 0055 aggregate check: executed and recorded

Approved scope: only the documented aggregate query, count only, no customer-identifying data, no record inspection, no writes, no migration, no configuration change.

| Item | Record |
|---|---|
| Target | Production D1 `boztik-deliver` (`280c1ef6-fdd7-4dda-90d9-55686e25ea2f`) |
| Query | Verbatim from `premium-migration-guard-baseline-proposal.md` section 3 (only the trailing `;` omitted): `SELECT COUNT(*) AS conflicting_groups FROM (SELECT 1 FROM learning_purchases WHERE learner_id IS NOT NULL AND status IN ('pending','approved') GROUP BY learner_id, course_slug HAVING COUNT(*) > 1)` |
| Executed | 2026-12-31 09:05 UTC (11:05 Africa/Johannesburg), one execution |
| Result | **`conflicting_groups = 0`** |
| Tool metadata | `changed_db: false`, `rows_written: 0` |
| Prerequisite | **Satisfied at that moment:** no learner has two open (`pending`/`approved`) purchases for the same course, so the unique partial index in `0055_learning_premium_purchase_claims.sql` would not fail on existing data |

Limits of this result: it is a point-in-time reading, not a guarantee. Open purchases can appear or resolve before release, so the release owner must **re-run the same query immediately before the migration**, together with the ledger re-check and digest recomputation. The Premium release owner still owns the migration and release decision. This record does not authorise any migration.

## 4. Next steps (unchanged by these decisions)
1. Local environment with working Semgrep: wire the 37 + 14 tests into `package.json`, run them after the `main` merge, typecheck, the Premium guards and the full `npm test`; fix genuine failures.
2. Amend the unreleased 0057 with the hardening gap (reconciliation and create-lease columns, one open checkout per profile), update the migration test, before any digest is computed.
3. Only after that baseline is green: Phase 2 PayPal **Sandbox** implementation per `spotlight-payments-design.md`, as amended here.
4. Premium 0054-0056 stay separate from Spotlight 0057 (separate releases, as approved).
