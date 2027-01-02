# Boztik Spotlight — Backend Dependency & Integration Contract Matrix

Branch: `feat/spotlight-frontend` (Draft PR #671)
Separate backend PRs (untouched):
- **PR #620**: `feat/spotlight-redesign-membership-foundation`
- **PR #670**: `feat/spotlight-payments-pr`

## 1. Verified Live Endpoints (`main`)

| Endpoint | Method | Auth | Key Response Fields |
| --- | --- | --- | --- |
| `/api/public/spotlight` | `GET` | Public | `{ ok, profiles[], next_cursor, has_more }` |
| `/api/public/spotlight/profile/:slug` | `GET` | Public | `{ ok, profile }` |
| `/api/public/spotlight/featured` | `GET` | Public | `{ ok, profiles[] }` |
| `/api/public/spotlight/weekly` | `GET` | Public | `{ ok, current, archive[] }` (`current.slug`, `editorial_image_url`, `main_image_url`, `category_label`, `starts_at`, `ends_at`) |
| `/api/public/spotlight/weekly/archive` | `GET` | Public | `{ ok, entries[] }` |
| `/api/public/spotlight/share/:slug` | `GET` | Public | Server-rendered OG HTML (`X-Robots-Tag: noindex`) |
| `/api/public/spotlight/submit` | `POST` | Same-site origin | Application submission |
| `/api/public/spotlight/owner` | `POST` | Owner token in body | Owner status view |
| `/api/public/spotlight/owner/respond` | `POST` | Owner token in body | Reply to info request |
| `/api/public/spotlight/owner/analytics` | `POST` | Owner token in body | Owner performance stats |
| `/api/public/spotlight/event` | `POST` | Public (rate-limited) | Outbound/profile event |
| `/api/public/spotlight/impression` | `POST` | Public (rate-limited) | Featured impression |

## 2. PR #670 Contracts (Not Yet Merged/Deployed)

| Endpoint | Method | Request | Auth | Response |
| --- | --- | --- | --- | --- |
| `/api/public/spotlight/paypal/checkout/:profileId` | `POST` | `{ token, product }` (`SPOTLIGHT_FEATURED` or `SPOTLIGHT_PREMIUM`) | Same-site origin + owner token in body | PayPal checkout order payload (server controls price, currency, reference, 30-day term starting at activation) |
| `/api/public/spotlight/paypal/status/:purchaseId` | `GET` | — | Public purchase ID lookup | `{ ok, purchase, membership }` |
| `/api/public/spotlight/receipt/:receiptId` | `POST` | `{ token }` | Same-site origin + owner token in body | `{ ok, receipt }` |

## 3. Missing Backend Endpoints (Exact Requirements)

| Capability | Method & Path | Request | Auth | Validation / Eligibility | DB Requirements |
| --- | --- | --- | --- | --- | --- |
| Auto-prepare campaign draft on Premium activation | Internal trigger on membership approval | Approved `profile_id` + `membership_id` | Server-only | Only `status='published'`, `suspended=0`, active `premium` membership | `spotlight_campaigns` table (`status`: `pending_admin_review`/`approved`/`paused`/`rejected`/`removed`) |
| Admin campaign review | `GET/PATCH /api/admin/spotlight/campaigns` | `{ status, headline, supporting_copy, image_url, active }` | Admin session | Only approved + active + currently eligible Premium profile can enter rotation | Index on `(status, active, priority)` |
| Central active popup campaign | `GET /api/public/spotlight/campaigns/active` | — | Public (rate-limited) | Returns at most **1** approved, active, eligible Premium campaign; excludes expired/suspended/unpublished; enforces server-side frequency caps where feasible | Same table + server-side impression log |
| Campaign impression tracking | `POST /api/public/spotlight/campaigns/:id/impression` | `{ event_id }` | Public (rate-limited) | Deduplicate by `event_id`; cap 1/campaign/24h and 3/7d server-side | `spotlight_campaign_impressions` |
| Creator of the Week FIFO queue status | `POST /api/public/spotlight/owner/weekly-status` | `{ token }` | Same-site origin + owner token in body | Returns status, FIFO position, expected week, pause reason, cooldown end | Weekly queue table (`queued`/`scheduled`/`paused`/`cancelled`/`completed`) |
| Owner profile edit draft | `POST /api/public/spotlight/owner/edit-draft` | `{ token, ...fields }` | Same-site origin + owner token in body | Writes to pending draft row; **never overwrites** live approved public row until admin approves | `spotlight_profile_edit_drafts` |
| Owner purchase history | `POST /api/public/spotlight/owner/purchases` | `{ token }` | Same-site origin + owner token in body | Owner-scoped query only; returns serial, product, amount, currency, status, activation/expiry dates | Query `spotlight_purchases` + `spotlight_memberships` |
| Owner gallery management | `POST /api/public/spotlight/owner/gallery` | `{ token, action, position, image }` | Same-site origin + owner token in body | Active Premium entitlement only; pending admin review before live | Staged R2 key + review flag |
| Indexable SSR profile route | `GET /spotlight/p/:slug/` | — | Public | `status='published'`, not suspended, not expired; `404`/`410` + `noindex` otherwise | Read existing `spotlight_profiles` + gallery |
| Dynamic Spotlight sitemap | `GET /sitemap-spotlight.xml` | — | Public | Published, live, non-suspended profiles only | Read existing `spotlight_profiles` |

> **Security Note:** Client-side `localStorage` campaign frequency limits are UX conveniences only. Real campaign eligibility, approval state, expiry, and impression limits must be enforced by the backend.
