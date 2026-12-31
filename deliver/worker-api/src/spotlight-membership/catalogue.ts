// Boztik Spotlight membership catalogue: the ONLY place prices, terms and tier benefits are defined.
//
// Safety properties (do not weaken):
//  * Prices, product codes and the 30-day term live here and nowhere else. The browser sends at most a product code;
//    the amount and the tier always come from this table, and every lookup of an unknown code fails closed.
//  * All paid products are one-time payments. `recurring` is a literal `false`; there is no renewal path in this module.
//  * The benefit matrix below is the single source of truth. The public comparison table and every server-side
//    eligibility check read it, so what is promised on the page and what is enforced cannot drift apart.
//  * This module imports nothing from the Learning Hub so a Spotlight payment can never unlock Learning content.
import { HttpError } from "../types";

export const SPOTLIGHT_TERM_DAYS = 30;
export const SPOTLIGHT_TERM_SECONDS = SPOTLIGHT_TERM_DAYS * 24 * 60 * 60;

export type PaidTier = "featured" | "premium";
export type SpotlightTier = "free" | PaidTier;
export type SpotlightProductCode = "SPOTLIGHT_FEATURED" | "SPOTLIGHT_PREMIUM";

export interface SpotlightProduct {
  readonly code: SpotlightProductCode;
  readonly tier: PaidTier;
  /** Shown on receipts and in the Command Centre. */
  readonly name: string;
  readonly priceCents: number;
  readonly currency: "USD";
  readonly termDays: number;
  /** Always false: Spotlight has no subscriptions, recurring billing or automatic renewal. */
  readonly recurring: false;
}

export const SPOTLIGHT_PRODUCTS: Readonly<Record<SpotlightProductCode, SpotlightProduct>> = Object.freeze({
  SPOTLIGHT_FEATURED: Object.freeze({ code: "SPOTLIGHT_FEATURED", tier: "featured", name: "Featured Spotlight", priceCents: 200, currency: "USD", termDays: SPOTLIGHT_TERM_DAYS, recurring: false }),
  SPOTLIGHT_PREMIUM: Object.freeze({ code: "SPOTLIGHT_PREMIUM", tier: "premium", name: "Premium Spotlight", priceCents: 500, currency: "USD", termDays: SPOTLIGHT_TERM_DAYS, recurring: false }),
} as const);

/** Resolves a product code supplied by a client. Anything that is not exactly one of our two codes is a 400. */
export function getSpotlightProduct(code: unknown): SpotlightProduct {
  if (typeof code === "string" && Object.hasOwn(SPOTLIGHT_PRODUCTS, code)) return SPOTLIGHT_PRODUCTS[code as SpotlightProductCode];
  throw new HttpError(400, "unknown_product", "That Spotlight option is not available.");
}

export function productForTier(tier: PaidTier): SpotlightProduct {
  const product = Object.values(SPOTLIGHT_PRODUCTS).find((p) => p.tier === tier);
  if (!product) throw new HttpError(400, "unknown_tier", "That Spotlight tier cannot be purchased.");
  return product;
}

// ---------------------------------------------------------------------------
// Benefits
// ---------------------------------------------------------------------------
export const SPOTLIGHT_BENEFITS = [
  "publicProfile", "directoryListing", "profileSharing",
  "featuredBadge", "premiumBadge", "priorityPlacement",
  "homepageFeaturedStrip", "homepagePremiumCarousel", "enhancedGallery",
  "premiumPopup", "socialPromotionEligibility", "creatorOfTheWeekEligibility",
] as const;
export type SpotlightBenefit = (typeof SPOTLIGHT_BENEFITS)[number];

/**
 * Which tiers receive each benefit. Free profiles keep a complete, credible profile; paid tiers add visibility only.
 *
 * Decision recorded for review: Premium profiles are NOT in the homepage Featured strip. They already have the Premium
 * carousel above it, and showing the same profile in both would crowd the homepage. Add "premium" to
 * homepageFeaturedStrip here to change that; nothing else needs to move.
 */
const BENEFIT_TIERS: Readonly<Record<SpotlightBenefit, readonly SpotlightTier[]>> = Object.freeze({
  publicProfile: Object.freeze(["free", "featured", "premium"] as const),
  directoryListing: Object.freeze(["free", "featured", "premium"] as const),
  profileSharing: Object.freeze(["free", "featured", "premium"] as const),
  featuredBadge: Object.freeze(["featured"] as const),
  premiumBadge: Object.freeze(["premium"] as const),
  priorityPlacement: Object.freeze(["featured", "premium"] as const),
  homepageFeaturedStrip: Object.freeze(["featured"] as const),
  homepagePremiumCarousel: Object.freeze(["premium"] as const),
  enhancedGallery: Object.freeze(["premium"] as const),
  premiumPopup: Object.freeze(["premium"] as const),
  socialPromotionEligibility: Object.freeze(["premium"] as const),
  creatorOfTheWeekEligibility: Object.freeze(["premium"] as const),
});

const KNOWN_TIERS: ReadonlySet<string> = new Set(["free", "featured", "premium"]);

/** Higher number sorts first in listings: Premium, then Featured, then Free. */
export const TIER_PRIORITY: Readonly<Record<SpotlightTier, number>> = Object.freeze({ free: 0, featured: 1, premium: 2 });

/** Fails closed for an unknown tier or benefit (including prototype keys such as "toString"). */
export function tierHasBenefit(tier: SpotlightTier, benefit: SpotlightBenefit): boolean {
  if (!KNOWN_TIERS.has(tier) || typeof benefit !== "string" || !Object.hasOwn(BENEFIT_TIERS, benefit)) return false;
  return BENEFIT_TIERS[benefit].includes(tier);
}
