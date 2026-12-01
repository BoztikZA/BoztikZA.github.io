/**
 * The main featured placement has no timer: it stays until an administrator replaces or removes it.
 * It is stored in the existing `featured_until` column as a far-future instant (2100-01-01T00:00:00Z), so every
 * existing `featured_until > now` query keeps working and no schema migration is needed.
 *
 * Kept in its own module so the routes and the scheduled cleanup share one definition without importing each other.
 */
export const FEATURED_OPEN_ENDED_UNTIL = 4102444800;

/** True when the row currently holds the open-ended (no countdown) featured placement. */
export const isOpenEndedFeature = (featuredUntil: unknown): boolean => Number(featuredUntil || 0) >= FEATURED_OPEN_ENDED_UNTIL;

// ---------------------------------------------------------------------------
// Spotlight 2.0: up to FOUR concurrent featured placements.
//
//  * `featured_until > now` (and an active, published listing) is still the single definition of "featured".
//  * featured_source = 'manual' (an administrator chose it, with an explicit end date) or 'auto' (a free slot filled
//    from the fair round-robin queue for 24 hours, the pre-2.0 behaviour, which an administrator can switch off).
//  * Manual placements always win: when all four slots are taken, adding a manual placement displaces the oldest AUTO
//    placement; if all four are manual the administrator must name one to replace.
//  * Featured status never influences Spotlight of the Week selection (that module does not read it).
// ---------------------------------------------------------------------------
import type { Env } from "../types";
import { HttpError } from "../types";

export const MAX_FEATURED_SLOTS = 4;
export const AUTO_FEATURE_SECONDS = 24 * 60 * 60;
export const MANUAL_FEATURE_DEFAULT_DAYS = 7;
export const MANUAL_FEATURE_MAX_DAYS = 30;

const nowSec = () => Math.floor(Date.now() / 1000);
const ACTIVE = "status='published' AND featured_until>? AND (listing_expires_at IS NULL OR listing_expires_at>?)";

export interface FeaturedSlot {
  id: string; slug: string; display_name: string; source: "manual" | "auto";
  started_at: number | null; featured_until: number; order: number | null; listing_expires_at: number | null;
}

export async function activeFeatured(env: Env, at = nowSec()): Promise<FeaturedSlot[]> {
  const rows = await env.DB.prepare(
    `SELECT id,slug,display_name,featured_source,featured_started_at,featured_until,featured_order,listing_expires_at
       FROM spotlight_profiles WHERE ${ACTIVE}
      ORDER BY COALESCE(featured_order,1000),COALESCE(featured_started_at,0),id LIMIT ${MAX_FEATURED_SLOTS * 2}`,
  ).bind(at, at).all<any>();
  return (rows.results || []).slice(0, MAX_FEATURED_SLOTS).map(r => ({
    id: r.id, slug: r.slug, display_name: r.display_name, source: r.featured_source === "auto" ? "auto" : "manual",
    started_at: r.featured_started_at ?? null, featured_until: Number(r.featured_until), order: r.featured_order ?? null,
    listing_expires_at: r.listing_expires_at ?? null,
  }));
}

/**
 * Fair visibility rotation across the placements: the LEAD position advances once per day so each featured profile
 * takes the first slot in turn. Pure and deterministic (same input and day => same order), so it needs no storage.
 */
export function rotateLead<T>(items: T[], at = nowSec()): T[] {
  if (items.length < 2) return items.slice();
  const offset = Math.floor(at / 86400) % items.length;
  return [...items.slice(offset), ...items.slice(0, offset)];
}

export interface AddFeaturedInput { profileId: string; days?: unknown; replaceId?: string | null }

export async function addFeatured(env: Env, input: AddFeaturedInput): Promise<{ featured_until: number; displaced_id: string | null }> {
  const at = nowSec();
  const daysRaw = input.days === undefined || input.days === null || input.days === "" ? MANUAL_FEATURE_DEFAULT_DAYS : Number(input.days);
  if (!Number.isInteger(daysRaw) || daysRaw < 1 || daysRaw > MANUAL_FEATURE_MAX_DAYS) {
    throw new HttpError(422, "invalid_days", `Choose a featured period of 1 to ${MANUAL_FEATURE_MAX_DAYS} days.`);
  }
  const target = await env.DB.prepare("SELECT * FROM spotlight_profiles WHERE id=?").bind(input.profileId).first<any>();
  if (!target) throw new HttpError(404, "profile_not_found", "Profile not found.");
  if (target.status !== "published" || !["approved", "published"].includes(String(target.application_status || ""))) {
    throw new HttpError(422, "feature_requires_published", "Only an approved, published profile can be featured.");
  }
  if (target.listing_expires_at && Number(target.listing_expires_at) <= at) {
    throw new HttpError(409, "listing_expired", "This listing has expired and cannot be republished or featured.");
  }
  // Never outlive the 30-day listing.
  const until = Math.min(at + daysRaw * 86400, Number(target.listing_expires_at || Infinity));
  const active = await activeFeatured(env, at);
  const already = active.find(slot => slot.id === input.profileId);
  let displaced: string | null = null;
  const statements: D1PreparedStatement[] = [];
  if (!already && active.length >= MAX_FEATURED_SLOTS) {
    let victim = input.replaceId ? active.find(slot => slot.id === input.replaceId) : undefined;
    if (input.replaceId && !victim) throw new HttpError(409, "featured_changed", "The placement you chose to replace is no longer featured. Refresh and review.");
    if (!victim) victim = active.filter(slot => slot.source === "auto").sort((a, b) => a.featured_until - b.featured_until)[0];
    if (!victim) {
      throw new HttpError(409, "featured_full", `All ${MAX_FEATURED_SLOTS} featured placements are in use (${active.map(s => s.display_name).join(", ")}). Choose one to replace or remove one first.`);
    }
    displaced = victim.id;
    statements.push(env.DB.prepare("UPDATE spotlight_profiles SET featured_until=NULL,featured_source=NULL,featured_order=NULL,featured_started_at=NULL,updated_at=? WHERE id=?").bind(at, victim.id));
  }
  // Conditional on slot availability so two administrators cannot overshoot the cap.
  statements.push(env.DB.prepare(
    `UPDATE spotlight_profiles
        SET featured_until=?,featured_source='manual',featured_started_at=COALESCE(CASE WHEN featured_until>? THEN featured_started_at END,?),
            featured_order=COALESCE(featured_order,?),updated_at=?
      WHERE id=? AND status='published' AND (listing_expires_at IS NULL OR listing_expires_at>?)
        AND ( featured_until>?
              OR (SELECT COUNT(*) FROM spotlight_profiles WHERE featured_until>? AND status='published' AND (listing_expires_at IS NULL OR listing_expires_at>?)) < ${MAX_FEATURED_SLOTS} )`,
  ).bind(until, at, at, active.length, at, input.profileId, at, at, at, at));
  const results = await env.DB.batch(statements);
  if ((results[results.length - 1]?.meta.changes || 0) !== 1) {
    throw new HttpError(409, "featured_changed", "The featured placements changed while you were saving. Refresh and try again.");
  }
  return { featured_until: until, displaced_id: displaced };
}

export async function removeFeatured(env: Env, profileId: string): Promise<boolean> {
  const result = await env.DB.prepare(
    "UPDATE spotlight_profiles SET featured_until=NULL,featured_source=NULL,featured_order=NULL,featured_started_at=NULL,updated_at=? WHERE id=? AND featured_until>?",
  ).bind(nowSec(), profileId, nowSec()).run();
  return (result.meta.changes || 0) === 1;
}

/** Sets the display order of the active placements. Unknown/inactive ids are rejected so a stale screen cannot mis-order. */
export async function reorderFeatured(env: Env, orderedIds: unknown): Promise<void> {
  if (!Array.isArray(orderedIds) || orderedIds.some(id => typeof id !== "string")) {
    throw new HttpError(422, "invalid_order", "Send the featured profile ids in the order you want.");
  }
  const active = await activeFeatured(env);
  const activeIds = new Set(active.map(slot => slot.id));
  if (orderedIds.length !== activeIds.size || new Set(orderedIds).size !== orderedIds.length || orderedIds.some(id => !activeIds.has(id))) {
    throw new HttpError(409, "featured_changed", "The featured placements changed. Refresh and reorder again.");
  }
  await env.DB.batch(orderedIds.map((id, index) =>
    env.DB.prepare("UPDATE spotlight_profiles SET featured_order=? WHERE id=?").bind(index, id)));
}

export async function setAutoFill(env: Env, enabled: boolean): Promise<void> {
  await env.DB.prepare("UPDATE spotlight_rotation_state SET auto_fill=?,updated_at=? WHERE id=1").bind(enabled ? 1 : 0, nowSec()).run();
}

export async function getAutoFill(env: Env): Promise<boolean> {
  const row = await env.DB.prepare("SELECT auto_fill FROM spotlight_rotation_state WHERE id=1").first<{ auto_fill: number }>();
  return Number(row?.auto_fill ?? 1) === 1;
}
