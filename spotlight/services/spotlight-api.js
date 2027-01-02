/**
 * Boztik Spotlight — Unified Frontend API & Membership Contract Layer.
 *
 * Strict integration rules:
 *  - Reuses ONLY verified endpoints from main (deliver/worker-api/src/routes/spotlight.ts)
 *    and contract constants from PR #620 (catalogue.ts) / PR #670 (routes.ts).
 *  - NEVER fabricates payments, approvals, receipts, queue positions, or featured creators.
 *  - Missing backend endpoints return { available: false, ... } so the UI renders honest
 *    empty/pending states until the backend lands.
 */

export const SPOTLIGHT_API_BASE = "https://deliver-api.boztik.com/api/public/spotlight";
export const SPOTLIGHT_SITE_ORIGIN = "https://www.boztik.com";

/**
 * Mirrors deliver/worker-api/src/spotlight-membership/catalogue.ts (PR #620).
 * Server always remains authoritative for prices, currency, references, and term dates.
 */
export const SPOTLIGHT_MEMBERSHIP_CATALOGUE = Object.freeze({
  free: Object.freeze({
    tier: "free",
    code: null,
    name: "Free",
    priceLabel: "$0",
    priceCents: 0,
    currency: "USD",
    termDays: 30,
    recurring: false,
    summary: "A complete, reviewed public presence for getting started.",
    benefits: Object.freeze([
      "Public Spotlight profile page",
      "Category, introduction and description",
      "Profile image or business logo",
      "Website and social links",
      "Public Spotlight directory listing",
      "Shareable profile link",
    ]),
  }),
  featured: Object.freeze({
    tier: "featured",
    code: "SPOTLIGHT_FEATURED",
    name: "Featured",
    priceLabel: "$2",
    priceCents: 200,
    currency: "USD",
    termDays: 30,
    recurring: false,
    summary: "Priority directory placement and homepage Featured inclusion.",
    benefits: Object.freeze([
      "All Free profile benefits",
      "Featured membership identification",
      "Improved directory placement",
      "Priority positioning above Free listings",
      "Inclusion in the homepage Featured section",
    ]),
  }),
  premium: Object.freeze({
    tier: "premium",
    code: "SPOTLIGHT_PREMIUM",
    name: "Premium",
    priceLabel: "$5",
    priceCents: 500,
    currency: "USD",
    termDays: 30,
    recurring: false,
    summary: "Highest visibility, gallery features and promotional eligibility.",
    benefits: Object.freeze([
      "All Featured benefits",
      "Premium membership identification",
      "Highest directory placement",
      "Eligibility for the homepage Premium showcase",
      "Portfolio and gallery presentation",
      "Eligibility for centrally managed promotional popup campaigns",
      "Eligibility for Boztik social promotion",
      "Eligibility to apply for Creator of the Week",
    ]),
  }),
});

/**
 * Documents endpoints that exist today on `main`, in PR #670 (not yet merged),
 * or are still missing from the backend.
 */
export const SPOTLIGHT_ENDPOINT_STATUS = Object.freeze({
  publicDirectory: { status: "live", path: "GET /api/public/spotlight" },
  publicProfile: { status: "live", path: "GET /api/public/spotlight/profile/:slug" },
  publicFeatured: { status: "live", path: "GET /api/public/spotlight/featured" },
  publicWeekly: { status: "live", path: "GET /api/public/spotlight/weekly" },
  publicSubmit: { status: "live", path: "POST /api/public/spotlight/submit" },
  ownerStatus: { status: "live", path: "POST /api/public/spotlight/owner" },
  ownerRespond: { status: "live", path: "POST /api/public/spotlight/owner/respond" },
  ownerAnalytics: { status: "live", path: "POST /api/public/spotlight/owner/analytics" },
  publicEvent: { status: "live", path: "POST /api/public/spotlight/event" },
  publicImpression: { status: "live", path: "POST /api/public/spotlight/impression" },
  membershipCheckout: { status: "pr-670", path: "POST /api/public/spotlight/paypal/checkout/:profileId" },
  membershipStatus: { status: "pr-670", path: "GET /api/public/spotlight/paypal/status/:purchaseId" },
  membershipReceipt: { status: "pr-670", path: "POST /api/public/spotlight/receipt/:receiptId" },
  campaignActive: { status: "missing", path: "GET /api/public/spotlight/campaigns/active" },
  campaignImpression: { status: "missing", path: "POST /api/public/spotlight/campaigns/:id/impression" },
  weeklyQueueStatus: { status: "missing", path: "POST /api/public/spotlight/owner/weekly-status" },
  ownerProfileEditDraft: { status: "missing", path: "POST /api/public/spotlight/owner/edit-draft" },
  ownerPurchases: { status: "missing", path: "POST /api/public/spotlight/owner/purchases" },
  ownerGalleryManage: { status: "missing", path: "POST /api/public/spotlight/owner/gallery" },
});

export const SPOTLIGHT_DISCLOSURE = Object.freeze({
  eligibility:
    "Promotional placements — including the homepage Premium showcase, promotional popup campaigns, social promotion, and Creator of the Week — are eligibility benefits, not guaranteed traffic, enquiries, sales or results.",
  oneTime:
    "Featured ($2 USD) and Premium ($5 USD) are one-time 30-day purchases with no automatic renewal or recurring billing.",
  termStart:
    "Your 30-day term starts on the approved activation and publication date, not simply the date of payment. Payment verification and admin publication approval are separate processes.",
  noMidTermUpgrade:
    "Featured and Premium are separate one-time purchases with no mid-term upgrades, stacking, or proration. You can purchase a new term once your current term expires.",
});

export const CAMPAIGN_FREQUENCY_CAPS = Object.freeze({
  perCampaignHours: 24,
  perCampaignMs: 24 * 60 * 60 * 1000,
  rollingWindowDays: 7,
  rollingWindowMs: 7 * 24 * 60 * 60 * 1000,
  maxImpressionsPerWeek: 3,
});

export function normalizeTier(profile) {
  const raw = String(profile?.effective_tier || profile?.membership_tier || profile?.tier || "").toLowerCase();
  if (raw === "premium") return "premium";
  if (raw === "featured") return "featured";
  // Live `main` backend uses boolean `featured` without a separate `premium` tier field yet.
  if (profile?.featured === true) return "featured";
  return "free";
}

export function isPremiumEligible(profile, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!profile) return false;
  if (normalizeTier(profile) !== "premium") return false;
  if (profile.featured_until && Number(profile.featured_until) <= nowSeconds) return false;
  if (profile.membership_expires_at && Number(profile.membership_expires_at) <= nowSeconds) return false;
  return true;
}

export function safeHttpsUrl(value) {
  if (typeof value !== "string" || value.length > 2048) return "";
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return "";
    return url.href;
  } catch {
    return "";
  }
}

export function safeSpotlightImageUrl(value) {
  const href = safeHttpsUrl(value);
  if (!href) return "";
  try {
    const url = new URL(href);
    if (
      url.hostname !== "deliver-api.boztik.com" ||
      !url.pathname.startsWith("/api/public/spotlight/")
    ) {
      return "";
    }
    return url.href;
  } catch {
    return "";
  }
}

async function fetchJson(url, { timeoutMs = 10000, ...options } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: { Accept: "application/json", ...(options.headers || {}) },
    });
    const data = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, data };
  } catch (error) {
    return { ok: false, status: 0, error, data: null };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchPublicProfiles({ limit = 50, category = "", q = "", cursor = "" } = {}) {
  const params = new URLSearchParams();
  params.set("limit", String(limit));
  if (category && category !== "all") params.set("category", category);
  if (q && q.trim()) params.set("q", q.trim());
  if (cursor) params.set("cursor", cursor);
  const res = await fetchJson(`${SPOTLIGHT_API_BASE}?${params.toString()}`);
  if (!res.ok || !res.data) {
    return { ok: false, profiles: [], nextCursor: null, status: res.status };
  }
  const profiles = Array.isArray(res.data.profiles) ? res.data.profiles : [];
  return {
    ok: true,
    profiles,
    nextCursor: typeof res.data.next_cursor === "string" ? res.data.next_cursor : null,
    status: res.status,
  };
}

export async function fetchFeaturedProfiles() {
  const res = await fetchJson(`${SPOTLIGHT_API_BASE}/featured`);
  if (!res.ok || !res.data) {
    return { ok: false, profiles: [], status: res.status };
  }
  const profiles = Array.isArray(res.data.profiles) ? res.data.profiles : [];
  return { ok: true, profiles, status: res.status };
}

export async function fetchWeeklyFeature() {
  const res = await fetchJson(`${SPOTLIGHT_API_BASE}/weekly`);
  if (!res.ok || !res.data) {
    return { ok: false, current: null, archive: [], status: res.status };
  }
  return {
    ok: true,
    current: res.data.current || null,
    archive: Array.isArray(res.data.archive) ? res.data.archive : [],
    status: res.status,
  };
}

export async function fetchProfileBySlug(slug) {
  if (typeof slug !== "string" || !/^[a-z0-9-]{3,120}$/.test(slug)) {
    return { ok: false, profile: null, status: 400 };
  }
  const res = await fetchJson(`${SPOTLIGHT_API_BASE}/profile/${encodeURIComponent(slug)}`);
  if (!res.ok || !res.data?.profile) {
    return { ok: false, profile: null, status: res.status };
  }
  return { ok: true, profile: res.data.profile, status: res.status };
}

/**
 * Contract stub for missing central promotional campaign endpoint.
 * Never returns invented campaigns. Only displays server-approved active campaigns once wired.
 */
export async function fetchActivePromotionalCampaign() {
  return {
    ok: true,
    available: false,
    endpoint: SPOTLIGHT_ENDPOINT_STATUS.campaignActive.path,
    campaign: null,
  };
}

/**
 * Contract stub for PR #670 checkout initiation.
 * Never simulates payment or entitlement changes.
 */
export async function startMembershipCheckout({ profileId, token, productCode }) {
  if (!profileId || !token || (productCode !== "SPOTLIGHT_FEATURED" && productCode !== "SPOTLIGHT_PREMIUM")) {
    return { ok: false, available: false, error: "Invalid membership checkout request." };
  }
  const res = await fetchJson(`${SPOTLIGHT_API_BASE}/paypal/checkout/${encodeURIComponent(profileId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, product: productCode }),
  });
  if (res.status === 404 || res.status === 405 || res.status === 501 || res.status === 0) {
    return {
      ok: false,
      available: false,
      endpoint: SPOTLIGHT_ENDPOINT_STATUS.membershipCheckout.path,
      error: "Online membership checkout is awaiting backend deployment (PR #670).",
    };
  }
  return { ok: res.ok && res.data?.ok === true, available: true, data: res.data, status: res.status };
}

/**
 * Contract stub for PR #670 purchase status lookup.
 */
export async function fetchMembershipPurchaseStatus(purchaseId) {
  if (!purchaseId) return { ok: false, available: false, data: null };
  const res = await fetchJson(`${SPOTLIGHT_API_BASE}/paypal/status/${encodeURIComponent(purchaseId)}`, {
    cache: "no-store",
  });
  if (res.status === 404 || res.status === 405 || res.status === 501 || res.status === 0) {
    return { ok: false, available: false, data: null, status: res.status };
  }
  return { ok: res.ok && res.data?.ok === true, available: true, data: res.data, status: res.status };
}

/**
 * Contract stub for missing Creator of the Week FIFO queue status endpoint.
 */
export async function fetchOwnerWeeklyQueueStatus() {
  return {
    ok: true,
    available: false,
    endpoint: SPOTLIGHT_ENDPOINT_STATUS.weeklyQueueStatus.path,
    application: null,
  };
}

/**
 * Contract stub for missing owner profile edit-draft endpoint.
 * Published public profile content is never overwritten by pending edits.
 */
export async function submitOwnerProfileEditDraft() {
  return {
    ok: false,
    available: false,
    endpoint: SPOTLIGHT_ENDPOINT_STATUS.ownerProfileEditDraft.path,
    error: "Self-service profile edit review is awaiting backend integration.",
  };
}

/**
 * Contract stub for missing owner purchase history list endpoint.
 */
export async function fetchOwnerPurchaseHistory() {
  return {
    ok: true,
    available: false,
    endpoint: SPOTLIGHT_ENDPOINT_STATUS.ownerPurchases.path,
    purchases: [],
  };
}
