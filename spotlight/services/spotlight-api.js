/**
 * Boztik Spotlight — Unified Frontend API & Membership Contract Layer.
 *
 * Strict integration rules:
 *  - Reuses ONLY verified endpoints from main (deliver/worker-api/src/routes/spotlight.ts
 *    and spotlight-v2.ts) and contract constants from PR #620 (catalogue.ts) / PR #670 (routes.ts).
 *  - NEVER fabricates payments, approvals, receipts, queue positions, or featured creators.
 *  - Missing backend endpoints return { available: false, ... } so the UI renders honest
 *    empty/pending states until the backend deploys them.
 */

export const SPOTLIGHT_API_BASE = "https://deliver-api.boztik.com/api/public/spotlight";
export const SPOTLIGHT_SITE_ORIGIN = "https://www.boztik.com";
export const OWNER_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const SLUG_PATTERN = /^[a-z0-9-]{3,120}$/;
export const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]{6,80}$/;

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
 * Documents verified endpoints across `main`, stacked payment branch (PR #670),
 * and still-missing backend capabilities.
 */
export const SPOTLIGHT_ENDPOINT_STATUS = Object.freeze({
  publicDirectory: { status: "live", path: "GET /api/public/spotlight" },
  publicProfile: { status: "live", path: "GET /api/public/spotlight/profile/:slug" },
  publicFeatured: { status: "live", path: "GET /api/public/spotlight/featured" },
  publicWeekly: { status: "live", path: "GET /api/public/spotlight/weekly" },
  publicWeeklyArchive: { status: "live", path: "GET /api/public/spotlight/weekly/archive" },
  publicShare: { status: "live", path: "GET /api/public/spotlight/share/:slug" },
  publicSubmit: { status: "live", path: "POST /api/public/spotlight/submit" },
  ownerStatus: { status: "live", path: "POST /api/public/spotlight/owner" },
  ownerRespond: { status: "live", path: "POST /api/public/spotlight/owner/respond" },
  ownerAnalytics: { status: "live", path: "POST /api/public/spotlight/owner/analytics" },
  publicEvent: { status: "live", path: "POST /api/public/spotlight/event" },
  publicImpression: { status: "live", path: "POST /api/public/spotlight/impression" },
  membershipCheckout: { status: "pr-670", path: "POST /api/public/spotlight/paypal/checkout/:profileId" },
  membershipStatus: { status: "pr-670", path: "POST /api/public/spotlight/paypal/status/:purchaseId" },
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

export function isProfileLive(profile, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!profile || typeof profile !== "object") return false;
  if (profile.status && profile.status !== "published") return false;
  if (profile.suspended === true) return false;
  if (profile.listing_expires_at != null && Number(profile.listing_expires_at) <= nowSeconds) return false;
  return true;
}

export function isFeaturedActive(profile, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!isProfileLive(profile, nowSeconds)) return false;
  if (profile.featured === false) return false;
  if (profile.featured_until != null && Number(profile.featured_until) <= nowSeconds) return false;
  return profile.featured === true || (profile.featured_until != null && Number(profile.featured_until) > nowSeconds);
}

export function isPremiumEligible(profile, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!isProfileLive(profile, nowSeconds)) return false;
  if (normalizeTier(profile) !== "premium") return false;
  const hasMembershipExpiry = typeof profile.membership_expires_at === "number" && Number.isFinite(profile.membership_expires_at);
  const hasFeaturedUntil = typeof profile.featured_until === "number" && Number.isFinite(profile.featured_until);
  if (!hasMembershipExpiry && !hasFeaturedUntil) return false;
  if (hasFeaturedUntil && profile.featured_until <= nowSeconds) return false;
  if (hasMembershipExpiry && profile.membership_expires_at <= nowSeconds) return false;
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

/**
 * Restricts image URLs strictly to Boztik's Spotlight image endpoints only
 * (`/api/public/spotlight/image/`, `/api/public/spotlight/weekly/image/`, and
 * `/api/public/spotlight/campaign-image/`).
 */
export function safeSpotlightImageUrl(value) {
  const href = safeHttpsUrl(value);
  if (!href) return "";
  try {
    const url = new URL(href);
    const allowedPath =
      url.pathname.startsWith("/api/public/spotlight/image/") ||
      url.pathname.startsWith("/api/public/spotlight/weekly/image/") ||
      /^\/api\/public\/spotlight\/campaign-image\/[A-Za-z0-9_-]{6,80}$/.test(url.pathname);
    if (url.hostname !== "deliver-api.boztik.com" || !allowedPath) return "";
    return url.href;
  } catch {
    return "";
  }
}

/**
 * Validates that a relative CTA path stays strictly inside `/spotlight/` on the same origin.
 */
export function safeSpotlightRelativeUrl(value) {
  if (typeof value !== "string" || !value.startsWith("/spotlight/")) return "";
  try {
    const base = typeof window !== "undefined" ? window.location.origin : SPOTLIGHT_SITE_ORIGIN;
    const url = new URL(value, base);
    if (url.origin !== base || !url.pathname.startsWith("/spotlight/") || url.pathname.includes("..")) {
      return "";
    }
    return `${url.pathname}${url.search}${url.hash}`;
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
  const safeLimit = Math.min(50, Math.max(1, Math.trunc(Number(limit) || 30)));
  params.set("limit", String(safeLimit));
  if (category && category !== "all") params.set("category", String(category).slice(0, 40));
  if (q && q.trim()) params.set("q", q.trim().slice(0, 80));
  if (cursor) params.set("cursor", String(cursor).slice(0, 300));
  const res = await fetchJson(`${SPOTLIGHT_API_BASE}?${params.toString()}`);
  if (!res.ok || !res.data || typeof res.data !== "object") {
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
  if (!res.ok || !res.data || typeof res.data !== "object") {
    return { ok: false, profiles: [], status: res.status };
  }
  const nowSeconds = Math.floor(Date.now() / 1000);
  const profiles = Array.isArray(res.data.profiles)
    ? res.data.profiles.filter((p) => isFeaturedActive(p, nowSeconds))
    : [];
  return { ok: true, profiles, status: res.status };
}

export async function fetchWeeklyFeature() {
  const res = await fetchJson(`${SPOTLIGHT_API_BASE}/weekly`);
  if (!res.ok || !res.data || typeof res.data !== "object") {
    return { ok: false, current: null, archive: [], status: res.status };
  }
  const current = res.data.current && typeof res.data.current === "object" ? res.data.current : null;
  return {
    ok: true,
    current,
    archive: Array.isArray(res.data.archive) ? res.data.archive : [],
    status: res.status,
  };
}

export async function fetchProfileBySlug(slug) {
  if (typeof slug !== "string" || !SLUG_PATTERN.test(slug)) {
    return { ok: false, profile: null, status: 400 };
  }
  const res = await fetchJson(`${SPOTLIGHT_API_BASE}/profile/${encodeURIComponent(slug)}`);
  if (!res.ok || !res.data?.profile || typeof res.data.profile !== "object") {
    return { ok: false, profile: null, status: res.status };
  }
  return { ok: true, profile: res.data.profile, status: res.status };
}

/**
 * Fetches the centrally managed active promotional campaign and adapts the backend
 * contract (`title`, `body`, `image_url`, `starts_at`, `ends_at`, `profile`) to the
 * frontend popup contract. Never trusts client state for eligibility.
 */
export async function fetchActivePromotionalCampaign() {
  const res = await fetchJson(`${SPOTLIGHT_API_BASE}/campaigns/active`, {
    method: "GET",
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  if (res.status === 404 || res.status === 405 || res.status === 501 || res.status === 0) {
    return {
      ok: true,
      available: false,
      endpoint: SPOTLIGHT_ENDPOINT_STATUS.campaignActive.path,
      campaign: null,
    };
  }
  if (!res.ok || !res.data || typeof res.data !== "object") {
    return {
      ok: false,
      available: true,
      endpoint: SPOTLIGHT_ENDPOINT_STATUS.campaignActive.path,
      campaign: null,
      status: res.status,
    };
  }
  const raw = res.data.campaign;
  if (!raw || typeof raw !== "object") {
    return { ok: true, available: true, endpoint: SPOTLIGHT_ENDPOINT_STATUS.campaignActive.path, campaign: null };
  }
  const nowSeconds = Math.floor(Date.now() / 1000);
  const startsAt = Number(raw.starts_at);
  const endsAt = Number(raw.ends_at);
  if (
    typeof raw.id !== "string" || !SAFE_ID_PATTERN.test(raw.id) ||
    !Number.isFinite(startsAt) || !Number.isFinite(endsAt) ||
    startsAt > nowSeconds || endsAt <= nowSeconds
  ) {
    return { ok: true, available: true, endpoint: SPOTLIGHT_ENDPOINT_STATUS.campaignActive.path, campaign: null };
  }
  const profile = raw.profile && typeof raw.profile === "object" ? raw.profile : null;
  const profileSlug = typeof profile?.slug === "string" && SLUG_PATTERN.test(profile.slug) ? profile.slug : "";
  const profileName = typeof profile?.display_name === "string" ? profile.display_name.trim() : "";
  const imageUrl = typeof raw.image_url === "string" ? safeSpotlightImageUrl(raw.image_url) : "";
  const ctaUrl = profileSlug
    ? `/spotlight/profile.html?slug=${encodeURIComponent(profileSlug)}&src=premium_campaign`
    : "/spotlight/";
  return {
    ok: true,
    available: true,
    endpoint: SPOTLIGHT_ENDPOINT_STATUS.campaignActive.path,
    campaign: {
      id: raw.id,
      status: "approved",
      active: true,
      headline: typeof raw.title === "string" ? raw.title.trim() : profileName || "Featured Creator",
      supportingCopy: typeof raw.body === "string" ? raw.body.trim() : "",
      imageUrl,
      startsAt,
      endsAt,
      profileId: typeof profile?.id === "string" ? profile.id : null,
      profileSlug,
      profileName,
      categoryLabel: "Premium Spotlight",
      ctaLabel: "View profile",
      ctaUrl,
    },
  };
}

/**
 * Initiates Spotlight PayPal checkout against the server-controlled membership route.
 * Never simulates payment or entitlement changes; never exposes owner tokens in URLs.
 */
export async function startMembershipCheckout({ profileId, token, productCode }) {
  if (
    !SAFE_ID_PATTERN.test(String(profileId || "")) ||
    !OWNER_TOKEN_PATTERN.test(String(token || "")) ||
    (productCode !== "SPOTLIGHT_FEATURED" && productCode !== "SPOTLIGHT_PREMIUM")
  ) {
    return { ok: false, available: false, error: "Invalid membership checkout request." };
  }
  const res = await fetchJson(`${SPOTLIGHT_API_BASE}/paypal/checkout/${encodeURIComponent(profileId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, product: productCode }),
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  if (res.status === 404 || res.status === 405 || res.status === 501 || res.status === 0) {
    return {
      ok: false,
      available: false,
      endpoint: SPOTLIGHT_ENDPOINT_STATUS.membershipCheckout.path,
      error: "Online membership checkout is not enabled yet. Please check back once payments open.",
    };
  }
  return { ok: res.ok && res.data?.ok === true, available: true, data: res.data, status: res.status };
}

/**
 * Purchase status lookup against the server-authoritative reconciliation route.
 * Sends the owner token in the JSON POST body; never exposes tokens in URLs.
 */
export async function fetchMembershipPurchaseStatus(purchaseId, token) {
  if (
    !SAFE_ID_PATTERN.test(String(purchaseId || "")) ||
    !OWNER_TOKEN_PATTERN.test(String(token || ""))
  ) {
    return { ok: false, available: false, data: null, status: 400 };
  }
  const res = await fetchJson(`${SPOTLIGHT_API_BASE}/paypal/status/${encodeURIComponent(purchaseId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  if (res.status === 404 || res.status === 405 || res.status === 501 || res.status === 0) {
    return { ok: false, available: false, data: null, status: res.status };
  }
  return { ok: res.ok && res.data?.ok === true, available: true, data: res.data, status: res.status };
}

/**
 * Fetches the owner's Creator of the Week FIFO queue status.
 * Sends the owner token in the JSON POST body; never exposes tokens in URLs.
 */
export async function fetchOwnerWeeklyQueueStatus(token) {
  if (!OWNER_TOKEN_PATTERN.test(String(token || ""))) {
    return { ok: false, available: true, application: null, status: 400 };
  }
  const res = await fetchJson(`${SPOTLIGHT_API_BASE}/owner/weekly-status`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  if (res.status === 404 || res.status === 405 || res.status === 501 || res.status === 0) {
    return {
      ok: true,
      available: false,
      endpoint: SPOTLIGHT_ENDPOINT_STATUS.weeklyQueueStatus.path,
      application: null,
    };
  }
  return {
    ok: res.ok && res.data?.ok === true,
    available: true,
    endpoint: SPOTLIGHT_ENDPOINT_STATUS.weeklyQueueStatus.path,
    application: res.data?.application ?? null,
    status: res.status,
  };
}

/**
 * Submits a profile edit draft for admin review.
 * Published public profile content is never overwritten by pending edits.
 */
export async function submitOwnerProfileEditDraft({ token, draft } = {}) {
  if (!OWNER_TOKEN_PATTERN.test(String(token || "")) || !draft || typeof draft !== "object" || Array.isArray(draft)) {
    return { ok: false, available: true, error: "Invalid profile edit draft request.", status: 400 };
  }
  const res = await fetchJson(`${SPOTLIGHT_API_BASE}/owner/edit-draft`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, draft }),
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  if (res.status === 404 || res.status === 405 || res.status === 501 || res.status === 0) {
    return {
      ok: false,
      available: false,
      endpoint: SPOTLIGHT_ENDPOINT_STATUS.ownerProfileEditDraft.path,
      error: "Self-service profile edit review is not enabled yet.",
    };
  }
  return {
    ok: res.ok && res.data?.ok === true,
    available: true,
    endpoint: SPOTLIGHT_ENDPOINT_STATUS.ownerProfileEditDraft.path,
    draft: res.data?.draft ?? null,
    error: res.ok ? undefined : (res.data?.message || "Could not submit profile edit draft."),
    status: res.status,
  };
}

/**
 * Fetches the authenticated owner's Spotlight purchase history.
 * Sends the owner token in the JSON POST body; never exposes tokens in URLs.
 */
export async function fetchOwnerPurchaseHistory(token) {
  if (!OWNER_TOKEN_PATTERN.test(String(token || ""))) {
    return { ok: false, available: true, purchases: [], status: 400 };
  }
  const res = await fetchJson(`${SPOTLIGHT_API_BASE}/owner/purchases`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  if (res.status === 404 || res.status === 405 || res.status === 501 || res.status === 0) {
    return {
      ok: true,
      available: false,
      endpoint: SPOTLIGHT_ENDPOINT_STATUS.ownerPurchases.path,
      purchases: [],
    };
  }
  return {
    ok: res.ok && res.data?.ok === true,
    available: true,
    endpoint: SPOTLIGHT_ENDPOINT_STATUS.ownerPurchases.path,
    purchases: Array.isArray(res.data?.purchases) ? res.data.purchases : [],
    status: res.status,
  };
}
