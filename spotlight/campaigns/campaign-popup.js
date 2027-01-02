/**
 * Boztik Spotlight — Centrally Managed Premium Promotional Popup System.
 *
 * Enforces every approved campaign governance rule:
 *  - One central rotation; at most ONE campaign displayed at a time.
 *  - Only active, admin-approved, eligible Premium profiles may be promoted.
 *  - Frequency cap: 1 impression per campaign per visitor per 24 hours.
 *  - Rolling cap: max 3 campaign impressions per visitor in any 7-day window.
 *  - Never interrupts payments, learning, forms/submit flows, or status pages.
 *  - Supports Escape close, dismiss button, focus return, and prefers-reduced-motion.
 *  - Includes buildCampaignDraftFromProfile() for truthful admin-review preparation.
 *  - Never shows fake/mock campaigns when the backend endpoint is unavailable.
 */
import {
  CAMPAIGN_FREQUENCY_CAPS,
  fetchActivePromotionalCampaign,
  isPremiumEligible,
  safeSpotlightImageUrl,
} from "../services/spotlight-api.js";
import { categoryLabel, cleanSpotlightText, truncateSpotlightText } from "../home-cards.js";

const STORAGE_KEY = "boztik-spotlight-campaign-history-v1";
const BLOCKED_PATH_PREFIXES = [
  "/learning",
  "/spotlight/submit",
  "/spotlight/status",
  "/deliver-v3",
  "/deliver",
  "/contact",
  "/support",
];

function readHistory() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    const cutoff = Date.now() - CAMPAIGN_FREQUENCY_CAPS.rollingWindowMs;
    return raw.filter((item) => item && typeof item.id === "string" && Number(item.at) >= cutoff);
  } catch {
    return [];
  }
}

function recordImpression(campaignId) {
  const next = [...readHistory(), { id: campaignId, at: Date.now() }];
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next.slice(-30)));
  } catch { /* storage disabled */ }
}

export function canShowCampaignNow(campaignId, pathname = window.location.pathname) {
  if (!campaignId || typeof campaignId !== "string") return false;
  if (BLOCKED_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return false;
  const history = readHistory();
  if (history.length >= CAMPAIGN_FREQUENCY_CAPS.maxImpressionsPerWeek) return false;
  const perCampaignCutoff = Date.now() - CAMPAIGN_FREQUENCY_CAPS.perCampaignMs;
  if (history.some((entry) => entry.id === campaignId && entry.at >= perCampaignCutoff)) return false;
  return true;
}

/**
 * Prepares a truthful promotional campaign draft strictly from approved public profile data.
 * Intended for administrative review inside the Command Centre — never auto-published.
 */
export function buildCampaignDraftFromProfile(profile) {
  if (!isPremiumEligible(profile)) return null;
  const name = String(profile.display_name || "").trim();
  const slug = String(profile.slug || "").trim();
  if (!name || !/^[a-z0-9-]{3,120}$/.test(slug)) return null;
  const category = categoryLabel(profile.category) || "Independent Creator";
  const imageUrl = safeSpotlightImageUrl(profile.image_url);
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

  const dismiss = () => {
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
  cta.href = typeof campaign.ctaUrl === "string" && campaign.ctaUrl.startsWith("/spotlight/")
    ? campaign.ctaUrl
    : "/spotlight/";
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

  const onKeyDown = (event) => {
    if (event.key === "Escape") {
      document.removeEventListener("keydown", onKeyDown);
      dismiss();
    }
  };
  document.addEventListener("keydown", onKeyDown);

  recordImpression(campaign.id);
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
