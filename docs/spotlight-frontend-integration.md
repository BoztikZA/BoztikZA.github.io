# Boztik Spotlight — Frontend Integration & Backend Contract Matrix

Branch: `feat/spotlight-frontend` (branched from `origin/main` at `2767f50682f98e65b33f0886a787115cc70de00c`)
Backend dependencies (not modified by this branch):
- PR #620: `feat/spotlight-redesign-membership-foundation`
- PR #670: `feat/spotlight-payments-pr`

## 1. Real Endpoints Reused (Live on `main`)

| Feature | Method & Path |
| --- | --- |
| Public directory listing | `GET /api/public/spotlight` |
| Public profile lookup | `GET /api/public/spotlight/profile/:slug` |
| Public featured profiles | `GET /api/public/spotlight/featured` |
| Spotlight of the Week & archive | `GET /api/public/spotlight/weekly` |
| Profile submission | `POST /api/public/spotlight/submit` |
| Owner application status | `POST /api/public/spotlight/owner` |
| Owner info-request reply | `POST /api/public/spotlight/owner/respond` |
| Owner analytics | `POST /api/public/spotlight/owner/analytics` |
| Public event tracking | `POST /api/public/spotlight/event` |
| Featured impression tracking | `POST /api/public/spotlight/impression` |

## 2. PR #670 Contracts (Awaiting Merge & Deployment)

| Feature | Method & Path | Notes |
| --- | --- | --- |
| Start PayPal checkout | `POST /api/public/spotlight/paypal/checkout/:profileId` | Accepts `{ token, product }`; server controls price (`SPOTLIGHT_FEATURED` $2 USD / `SPOTLIGHT_PREMIUM` $5 USD, one-time, 30 days from admin activation) |
| Purchase status | `GET /api/public/spotlight/paypal/status/:purchaseId` | Reconciles and returns purchase + membership state |
| Receipt view | `POST /api/public/spotlight/receipt/:receiptId` | Requires owner token in POST body |

## 3. Missing Backend Endpoints (Frontend Stubbed Only — No Fake Data)

| Feature | Proposed Contract | Current Frontend State |
| --- | --- | --- |
| Central active promotional campaign | `GET /api/public/spotlight/campaigns/active` | `fetchActivePromotionalCampaign()` returns `{ available: false, campaign: null }`. No popup is displayed until backend returns an approved, active Premium campaign. |
| Campaign impression logging | `POST /api/public/spotlight/campaigns/:id/impression` | Client enforces 1/24h per campaign and max 3/7d rolling window in `localStorage`. |
| Creator of the Week FIFO queue status | `POST /api/public/spotlight/owner/weekly-status` | `fetchOwnerWeeklyQueueStatus()` returns `{ available: false, application: null }`. No queue positions or dates are fabricated. |
| Owner profile edit-draft submission | `POST /api/public/spotlight/owner/edit-draft` | `submitOwnerProfileEditDraft()` returns `{ available: false }`. UI documents that pending edits require admin review while last approved version stays live. |
| Owner purchase history list | `POST /api/public/spotlight/owner/purchases` | `fetchOwnerPurchaseHistory()` returns `{ available: false, purchases: [] }`. |
| Owner gallery management | `POST /api/public/spotlight/owner/gallery` | Awaits backend owner-authenticated media management. |

## 4. Safety & SEO Compliance

- Zero PayPal secrets, owner tokens, or production credentials in frontend code.
- No simulated payments, approvals, receipts, or fake creator profiles.
- Public `spotlight/index.html` is `index,follow`, carries canonical URL, Open Graph tags, and `CollectionPage` + `BreadcrumbList` JSON-LD.
- Query-parameter `spotlight/profile.html` shell, empty `spotlight/weekly/index.html` placeholder, and private `spotlight/status/index.html` remain `noindex` and excluded from `sitemap.xml`.
