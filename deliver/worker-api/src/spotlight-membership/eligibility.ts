// Pure, side-effect-free eligibility rules. Every paid benefit anywhere in the Worker (homepage carousel, Featured strip,
// popup, Creator of the Week, social queue) must be decided by effectiveTier()/hasBenefit() and never by a stored label,
// a browser value or a "previous display tier". Time is an explicit argument so the rules are trivially testable.
import { SPOTLIGHT_TERM_DAYS, tierHasBenefit, type PaidTier, type SpotlightBenefit, type SpotlightTier } from "./catalogue";

export type MembershipState = "awaiting_review" | "active" | "expired" | "rejected" | "revoked";

export interface MembershipFacts {
  tier: PaidTier;
  state: MembershipState;
  activatedAt: number | null;
  expiresAt: number | null;
}

export interface ProfileFacts {
  /** The profile is currently published in the directory. */
  published: boolean;
  /** The free listing's own end (spotlight_profiles.listing_expires_at); null means no expiry. */
  listingExpiresAt: number | null;
  /** Administrator suspension. Suspending never deletes the membership; it only withholds paid placement. */
  suspended: boolean;
}

/** The paid term runs from the moment the profile is approved and published, never from the payment. */
export const membershipExpiry = (activatedAt: number, termDays: number = SPOTLIGHT_TERM_DAYS): number => activatedAt + termDays * 86_400;

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

/**
 * The tier whose benefits apply to this profile right now.
 *  - Paid but awaiting review is Free: payment is not approval, and no paid benefit applies until an administrator approves.
 *  - The expiry instant itself is already expired, and an "active" row whose date has passed is expired even before the
 *    scheduled expiry job has flipped its state, so a late cron can never extend a paid benefit.
 *  - Any missing or inconsistent data falls back to Free.
 */
export function effectiveTier(membership: MembershipFacts | null, profile: ProfileFacts, now: number): SpotlightTier {
  if (!membership || membership.state !== "active") return "free";
  if (membership.tier !== "featured" && membership.tier !== "premium") return "free";
  if (!finite(membership.activatedAt) || !finite(membership.expiresAt) || !finite(now)) return "free";
  if (membership.expiresAt <= membership.activatedAt || now < membership.activatedAt || now >= membership.expiresAt) return "free";
  if (!profile.published || profile.suspended) return "free";
  if (profile.listingExpiresAt !== null && (!finite(profile.listingExpiresAt) || now >= profile.listingExpiresAt)) return "free";
  return membership.tier;
}

/** Answers "does this profile receive this benefit now?". Publication of a Free profile is decided elsewhere. */
export function hasBenefit(benefit: SpotlightBenefit, membership: MembershipFacts | null, profile: ProfileFacts, now: number): boolean {
  return tierHasBenefit(effectiveTier(membership, profile, now), benefit);
}
