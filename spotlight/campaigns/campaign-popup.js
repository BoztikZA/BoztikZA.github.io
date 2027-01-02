/**
 * Boztik Spotlight — Centrally Managed Premium Promotional Popup System.
 *
 * Governance & security rules:
 *  - One central rotation; at most ONE campaign displayed at a time.
 *  - Only active, admin-approved, eligible Premium profiles may be promoted.
 *  - Frequency caps (1 per campaign / 24h; max 3 campaigns / rolling 7 days) are enforced
 *    here for visitor UX. NOTE: client-side localStorage caps are NOT security enforcement;
 *    the backend must enforce campaign eligibility, approval state, and impression limits.
 *  - Never interrupts payments, learning, forms/submit flows, or status pages.
 *  - Supports Escape close, dismiss button, focus return, and prefers-reduced-motion.
 *  - buildCampaignDraftFromProfile() prepares truthful admin-review drafts only from
 *    approved, published, non-suspended Premium profiles — never auto-published.
 *  - Never renders fake/mock campaigns when the backend endpoint is unavailable.
 */
import {
  CAMPAIGN_FREQUENCY_CAPS,
  SAFE_ID_PATTERN,
  SLUG_PATTERN,
  SPOTLIGHT_API_BASE,
  fetchActivePromotionalCampaign,
  isPremiumEligible,
  safeSpotlightImageUrl,
  safeSpotlightRelativeUrl,
} from "../services/spotlight-api.js";
import { categoryLabel, cleanSpotlightText, truncateSpotlightText } from "../home-cards.js";

const STORAGE_KEY = "boztik-spotlight-campaign-history-v1";
const sentImpressions = new Set();

async function reportServerImpression(campaignId) {
  if (!SAFE_ID_PATTERN.test(String(campaignId || "")) || sentImpressions.has(campaignId)) return;
  sentImpressions.add(campaignId);
  try {
    await fetch(`${SPOTLIGHT_API_BASE}/campaigns/${encodeURIComponent(campaignId)}/impression`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: "{}",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
    });
  } catch { /* non-blocking UX telemetry; server remains authoritative */ }
}
const BLOCKED_PATH_PREFIXES = [
  "/learning",
  "/spotlight/submit",
  "/spotlight/status",
  "/deliver-v3",
  "/deliver",
  "/contact",
  "/support",
];

function readHistory(nowMs = Date.now()) {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    const cutoff = nowMs - CAMPAIGN_FREQUENCY_CAPS.rollingWindowMs;
    return raw.filter((item) => item && typeof item.id === "string" && Number.isFinite(Number(item.at)) && Number(item.at) >= cutoff);
  } catch {
    return [];
  }
}

function recordImpression(campaignId, nowMs = Date.now()) {
  const next = [...readHistory(nowMs), { id: campaignId, at: nowMs }];
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next.slice(-30)));
  } catch { /* storage disabled */ }
}

export function canShowCampaignNow(campaignId, pathname = window.location.pathname, nowMs = Date.now()) {
  if (!campaignId || typeof campaignId !== "string") return false;
  if (BLOCKED_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return false;
  const history = readHistory(nowMs);
  if (history.length >= CAMPAIGN_FREQUENCY_CAPS.maxImpressionsPerWeek) return false;
  const perCampaignCutoff = nowMs - CAMPAIGN_FREQUENCY_CAPS.perCampaignMs;
  if (history.some((entry) => entry.id === campaignId && Number(entry.at) >= perCampaignCutoff)) return false;
  return true;
}

/**
 * Selects the best approved image for a campaign draft: primary profile image first,
 * otherwise the first valid approved gallery image.
 */
function pickApprovedCampaignImage(profile) {
  const primary = safeSpotlightImageUrl(profile?.image_url);
  if (primary) return primary;
  if (Array.isArray(profile?.images)) {
    const sorted = [...profile.images]
      .sort((a, b) => Number(a?.position || 0) - Number(b?.position || 0));
    for (const img of sorted) {
      const safe = safeSpotlightImageUrl(img?.url);
      if (safe) return safe;
    }
  }
  return "";
}

/**
 * Prepares a truthful promotional campaign draft strictly from approved public profile data.
 * Fails closed unless the profile is published, not suspended, and currently Premium-eligible.
 * Intended for administrative review inside the Command Centre — never auto-published.
 */
export function buildCampaignDraftFromProfile(profile, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!isPremiumEligible(profile, nowSeconds)) return null;
  if (profile.status && profile.status !== "published") return null;
  if (profile.suspended === true) return null;
  const name = String(profile.display_name || "").trim();
  const slug = String(profile.slug || "").trim();
  if (!name || !SLUG_PATTERN.test(slug)) return null;
  const category = categoryLabel(profile.category) || "Independent Creator";
  const imageUrl = pickApprovedCampaignImage(profile);
  const copySource = cleanSpotlightText(profile.tagline || profile.description || "");
  const supportingCopy = copySource
    ? truncateSpotlightText(copySource, 140)
    : `Explore ${name}'s approved ${category.toLowerCase()} profile on Boztik Spotlight.`;
  return {
    profileId: profile.id || null,
    profileSlug: slug,
    status: "pending_admin_review",
    headline: `Discover ${name}`,
    categoryLabel: category,
    supportingCopy,
    imageUrl,
    ctaLabel: "View profile",
    ctaUrl: `/spotlight/profile.html?slug=${encodeURIComponent(slug)}&src=premium_campaign`,
    disclosure: "Prepared from approved public profile content. Admin approval required before display.",
  };
}

function renderCampaignPopup(campaign) {
  if (!campaign || !campaign.id || document.querySelector(".sp-campaign-overlay")) return;
  const previousFocus = document.activeElement;
  const overlay = document.createElement("div");
  overlay.className = "sp-campaign-overlay";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "false");
  overlay.setAttribute("aria-label", `Spotlight Premium feature: ${campaign.headline || campaign.profileName || "Creator"}`);

  const card = document.createElement("article");
  card.className = "sp-campaign-card";

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "sp-campaign-close";
  closeBtn.setAttribute("aria-label", "Close promotional feature");
  closeBtn.textContent = "×";

  let closed = false;
  const onKeyDown = (event) => {
    if (event.key === "Escape") dismiss();
  };

  const dismiss = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKeyDown);
    card.classList.remove("is-open");
    window.setTimeout(() => {
      overlay.remove();
      if (previousFocus && typeof previousFocus.focus === "function") {
        previousFocus.focus();
      }
    }, 220);
  };

  closeBtn.addEventListener("click", dismiss);
  card.append(closeBtn);

  const imgUrl = safeSpotlightImageUrl(campaign.imageUrl);
  if (imgUrl) {
    const media = document.createElement("div");
    media.className = "sp-campaign-media";
    const img = document.createElement("img");
    img.src = imgUrl;
    img.alt = campaign.profileName ? `${campaign.profileName} on Boztik Spotlight` : "Spotlight Premium member";
    img.loading = "eager";
    img.decoding = "async";
    img.onerror = () => media.remove();
    media.append(img);
    const badge = document.createElement("span");
    badge.className = "sp-campaign-badge";
    badge.textContent = "Premium Spotlight";
    media.append(badge);
    card.append(media);
  }

  const body = document.createElement("div");
  body.className = "sp-campaign-body";

  const kicker = document.createElement("p");
  kicker.className = "sp-campaign-kicker";
  kicker.textContent = campaign.categoryLabel || "Boztik Spotlight";

  const title = document.createElement("h2");
  title.className = "sp-campaign-title";
  title.textContent = campaign.headline || campaign.profileName || "Featured Creator";

  const copy = document.createElement("p");
  copy.className = "sp-campaign-copy";
  copy.textContent = campaign.supportingCopy || "";

  const actions = document.createElement("div");
  actions.className = "sp-campaign-actions";

  const cta = document.createElement("a");
  cta.className = "sp-campaign-cta";
  cta.href = safeSpotlightRelativeUrl(campaign.ctaUrl) || "/spotlight/";
  cta.textContent = campaign.ctaLabel || "View profile →";

  const dismissBtn = document.createElement("button");
  dismissBtn.type = "button";
  dismissBtn.className = "sp-campaign-dismiss";
  dismissBtn.textContent = "Not now";
  dismissBtn.addEventListener("click", dismiss);

  actions.append(cta, dismissBtn);
  body.append(kicker, title, copy, actions);
  card.append(body);
  overlay.append(card);
  document.body.append(overlay);

  document.addEventListener("keydown", onKeyDown);

  recordImpression(campaign.id);
  void reportServerImpression(campaign.id);
  requestAnimationFrame(() => card.classList.add("is-open"));
}

export async function initCentralCampaignRotation() {
  if (BLOCKED_PATH_PREFIXES.some((prefix) => window.location.pathname.startsWith(prefix))) return;
  const result = await fetchActivePromotionalCampaign();
  if (!result.available || !result.campaign) return;
  const campaign = result.campaign;
  if (campaign.status !== "approved" || campaign.active !== true) return;
  if (!canShowCampaignNow(campaign.id)) return;
  window.setTimeout(() => renderCampaignPopup(campaign), 2400);
}
