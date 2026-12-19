// Spotlight of the Week: selection, editorial approval, scheduling, publication and the permanent archive.
//
// Invariants (enforced here AND, where possible, by the database):
//  * Nothing is ever public unless an administrator moved it to 'scheduled' (or published it manually) AFTER the
//    applicant's approval was recorded. The cron only flips 'scheduled' -> 'published'; it never invents a feature.
//  * At most one weekly feature is published at a time (partial unique index idx_spotlight_weekly_one_published).
//  * Every transition is a conditional UPDATE keyed on the current status, so a retried / overlapping cron run is a
//    no-op rather than a duplicate.
//  * Rows are self-contained snapshots: the archive survives the winner's own listing expiring and being redacted.
//  * Editorial selection does not read featured status, support/contribution data or any promotional flag.
import type { Env } from "../types";
import { HttpError } from "../types";
import { normalizeDownloadLinks } from "./spotlight-downloads";
import { publicSpotlightSocialLinks, safeSpotlightWebsiteUrl } from "./spotlight-url-safety";
import {
  EDITORIAL_CATEGORIES, EDITORIAL_CATEGORY_LABELS, STORY_FIELDS, WEEK_SECONDS, checkedEditorialStory, isEditorialCategory, isWeekStartDate,
  suggestedCategory, weekStartDate, weekStartEpoch, type EditorialCategory,
} from "./spotlight-editorial";

const nowSec = () => Math.floor(Date.now() / 1000);
const newId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 20);
const SOURCE_ELIGIBILITY_SQL = `EXISTS (
  SELECT 1 FROM spotlight_profiles p
   WHERE p.id=spotlight_weekly.profile_id
     AND p.editorial_opt_in=1 AND p.editorial_consent_at IS NOT NULL
     AND p.editorial_status='approved'
     AND p.status='published' AND p.application_status IN ('approved','published')
     AND (p.listing_expires_at IS NULL OR p.listing_expires_at>?)
)`;
const TARGET_SOURCE_ELIGIBILITY_SQL = `EXISTS (
  SELECT 1 FROM spotlight_weekly target
  JOIN spotlight_profiles p ON p.id=target.profile_id
   WHERE target.id=? AND target.status IN ('draft','scheduled') AND target.applicant_approved_at IS NOT NULL
     AND p.editorial_opt_in=1 AND p.editorial_consent_at IS NOT NULL
     AND p.editorial_status='approved'
     AND p.status='published' AND p.application_status IN ('approved','published')
     AND (p.listing_expires_at IS NULL OR p.listing_expires_at>?)
)`;

function assertSourceProfileEligible(profile: any, at: number): ReturnType<typeof checkedEditorialStory> {
  if (!profile || profile.editorial_opt_in !== 1 || !profile.editorial_consent_at) {
    throw new HttpError(409, "editorial_consent_required", "The applicant's recorded editorial consent is no longer available.");
  }
  if (profile.editorial_status !== "approved") {
    throw new HttpError(409, "candidate_not_approved", "This applicant is no longer approved for editorial consideration.");
  }
  if (profile.status !== "published" || !["approved", "published"].includes(String(profile.application_status))) {
    throw new HttpError(409, "candidate_not_published", "The source Spotlight listing is no longer approved and published.");
  }
  if (profile.listing_expires_at != null && Number(profile.listing_expires_at) <= at) {
    throw new HttpError(409, "listing_expired", "The source Spotlight listing has expired and cannot be selected or published as a weekly feature.");
  }
  return checkedEditorialStory(profile.editorial_story);
}

async function requireEligibleSourceProfile(env: Env, profileId: unknown, at: number): Promise<any> {
  if (typeof profileId !== "string" || !profileId) {
    throw new HttpError(409, "source_listing_unavailable", "The source Spotlight listing is no longer available.");
  }
  const profile = await env.DB.prepare(
    "SELECT editorial_opt_in,editorial_consent_at,editorial_status,editorial_story,status,application_status,listing_expires_at FROM spotlight_profiles WHERE id=?",
  ).bind(profileId).first<any>();
  assertSourceProfileEligible(profile, at);
  return profile;
}


export const WEEKLY_ORIGIN_IMAGE_BASE = "https://deliver-api.boztik.com/api/public/spotlight/weekly/image/";

export interface ArticleSection { heading: string; body: string }

const slugify = (value: string): string =>
  value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "feature";

const cleanLine = (value: unknown, max: number): string =>
  typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, max) : "";
const cleanBlock = (value: unknown, max: number): string =>
  typeof value === "string" ? value.replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, max) : "";

/** Validates article sections supplied by an administrator. Plain text only: the page escapes it, never renders HTML. */
export function checkedArticle(value: unknown): ArticleSection[] {
  if (!Array.isArray(value)) throw new HttpError(422, "invalid_article", "The article must be a list of sections.");
  if (value.length > 12) throw new HttpError(422, "invalid_article", "Use no more than 12 article sections.");
  const sections: ArticleSection[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new HttpError(422, "invalid_article", "Each article section must have a heading and text.");
    const heading = cleanLine((item as any).heading, 120);
    const body = cleanBlock((item as any).body, 4000);
    if (!body) continue; // silently drop empty sections
    sections.push({ heading, body });
  }
  return sections;
}

function parseArticle(value: unknown): ArticleSection[] {
  if (typeof value !== "string") return [];
  try { return checkedArticle(JSON.parse(value)); } catch { return []; }
}

const imageUrl = (slug: string, kind: "main" | "editorial") => `${WEEKLY_ORIGIN_IMAGE_BASE}${slug}/${kind}`;

/** Public representation: only fields that are safe to publish. Never includes approval notes, actors or contact data. */
export function weeklyPublicDto(row: any) {
  return {
    id: row.id,
    slug: row.slug,
    category: row.category as EditorialCategory,
    category_label: EDITORIAL_CATEGORY_LABELS[row.category as EditorialCategory],
    week_start: row.week_start,
    display_name: row.display_name,
    tagline: row.tagline,
    headline: row.headline,
    intro: row.intro,
    article: parseArticle(row.article),
    editorial_image_url: row.editorial_image_key ? imageUrl(row.slug, "editorial") : null,
    main_image_url: row.main_image_key ? imageUrl(row.slug, "main") : null,
    website_url: safeSpotlightWebsiteUrl(row.website_url),
    social_links: publicSpotlightSocialLinks(row.social_links),
    download_links: normalizeDownloadLinks(row.download_links),
    published_at: row.published_at ?? null,
    starts_at: row.starts_at ?? null,
    ends_at: row.ends_at ?? null,
    current: row.status === "published" && (row.ends_at == null || Number(row.ends_at) > nowSec()),
    url: `https://www.boztik.com/spotlight/weekly/?w=${row.slug}`,
  };
}

/** Administrator representation (adds workflow state; still never exposes private applicant contact data). */
export function weeklyAdminDto(row: any) {
  return {
    ...weeklyPublicDto(row),
    status: row.status,
    profile_id: row.profile_id,
    applicant_approved_at: row.applicant_approved_at ?? null,
    applicant_approval_note: row.applicant_approval_note ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    suggested_category: suggestedCategory(row.week_start),
  };
}

// ---------------------------------------------------------------------------
// Public reads — only 'published' (current) and 'archived' (previous winners) are ever visible.
// ---------------------------------------------------------------------------
export async function currentWeekly(env: Env): Promise<any | null> {
  const t = nowSec();
  const row = await env.DB.prepare(
    "SELECT id,slug,category,week_start,display_name,tagline,headline,intro,article,editorial_image_key,main_image_key,website_url,social_links,download_links,published_at,starts_at,ends_at,status FROM spotlight_weekly WHERE status='published' AND (ends_at IS NULL OR ends_at>?) ORDER BY starts_at DESC LIMIT 1",
  ).bind(t).first<any>();
  return row ? weeklyPublicDto(row) : null;
}

export async function weeklyBySlug(env: Env, slug: string): Promise<any | null> {
  if (!/^[a-z0-9-]{3,120}$/.test(slug)) return null;
  const row = await env.DB.prepare("SELECT id,slug,category,week_start,display_name,tagline,headline,intro,article,editorial_image_key,main_image_key,website_url,social_links,download_links,published_at,starts_at,ends_at,status FROM spotlight_weekly WHERE slug=? AND status IN ('published','archived')").bind(slug).first<any>();
  return row ? weeklyPublicDto(row) : null;
}

export async function weeklyArchive(env: Env, limit = 24, beforeStart?: string | null): Promise<any[]> {
  const rows = await env.DB.prepare(
    `SELECT id,slug,category,week_start,display_name,tagline,headline,intro,article,editorial_image_key,main_image_key,website_url,social_links,download_links,published_at,starts_at,ends_at,status FROM spotlight_weekly
      WHERE (status='archived' OR (status='published' AND ends_at IS NOT NULL AND ends_at<=?))
        ${beforeStart ? "AND week_start<?" : ""}
      ORDER BY week_start DESC LIMIT ?`,
  ).bind(...(beforeStart ? [nowSec(), beforeStart, limit] : [nowSec(), limit])).all<any>();
  return (rows.results || []).map(weeklyPublicDto);
}

export async function weeklyImageKey(env: Env, slug: string, kind: string): Promise<{ key: string; type: string } | null> {
  if (!/^[a-z0-9-]{3,120}$/.test(slug) || (kind !== "main" && kind !== "editorial")) return null;
  const row = await env.DB.prepare(
    "SELECT editorial_image_key,editorial_image_content_type,main_image_key,main_image_content_type FROM spotlight_weekly WHERE slug=? AND status IN ('published','archived')",
  ).bind(slug).first<any>();
  if (!row) return null;
  const key = kind === "editorial" ? row.editorial_image_key : row.main_image_key;
  const type = kind === "editorial" ? row.editorial_image_content_type : row.main_image_content_type;
  return key ? { key, type: type || "image/jpeg" } : null;
}

// ---------------------------------------------------------------------------
// Administration
// ---------------------------------------------------------------------------
export async function listWeekly(env: Env): Promise<any[]> {
  const rows = await env.DB.prepare("SELECT * FROM spotlight_weekly ORDER BY week_start DESC LIMIT 200").all<any>();
  return (rows.results || []).map(weeklyAdminDto);
}

export interface SelectInput { weekStart: string; profileId: string; category?: unknown; actor: string }

/**
 * Selects (or replaces) the candidate for a week. The row is created/updated as a DRAFT snapshot prefilled from the
 * applicant's approved profile and editorial answers; it is invisible until an administrator approves and schedules it.
 */
export async function selectWeeklyCandidate(env: Env, input: SelectInput): Promise<any> {
  if (!isWeekStartDate(input.weekStart)) throw new HttpError(422, "invalid_week", "Choose a Monday (YYYY-MM-DD) as the week start.");
  const currentWeek = weekStartDate(nowSec());
  if (input.weekStart < currentWeek) throw new HttpError(422, "week_in_past", "You cannot select a candidate for a week that has already ended.");
  const profile = await env.DB.prepare("SELECT * FROM spotlight_profiles WHERE id=?").bind(input.profileId).first<any>();
  if (!profile) throw new HttpError(404, "profile_not_found", "Profile not found.");
  const story = assertSourceProfileEligible(profile, nowSec());
  const category = input.category === undefined || input.category === null || input.category === ""
    ? (profile.editorial_category as EditorialCategory | null) ?? suggestedCategory(input.weekStart)
    : input.category;
  if (!isEditorialCategory(category)) throw new HttpError(422, "invalid_category", "Choose one of the four editorial categories.");

  const existing = await env.DB.prepare("SELECT id,status FROM spotlight_weekly WHERE week_start=?").bind(input.weekStart).first<any>();
  if (existing && ["published", "archived"].includes(existing.status)) {
    throw new HttpError(409, "week_already_featured", "That week already has a published or archived feature.");
  }
  const sections: ArticleSection[] = STORY_FIELDS.map(field => ({ heading: field.label, body: story[field.key] }));
  if (story.extra) sections.push({ heading: "More from the applicant", body: story.extra });
  const t = nowSec();
  const slug = `${category}-${slugify(profile.display_name)}-${input.weekStart}`;
  const fields = [
    category, profile.id, profile.display_name, profile.tagline, "", story.about.slice(0, 600), JSON.stringify(sections),
    profile.editorial_image_key ?? null, profile.editorial_image_content_type ?? null,
    profile.image_key ?? null, profile.image_content_type ?? null,
    profile.website_url ?? null, profile.social_links || "{}", profile.download_links ?? null, slug, t,
  ];
  if (existing) {
    // Replacing a scheduled/draft/cancelled candidate: reset workflow state, require fresh applicant approval.
    const result = await env.DB.prepare(
      `UPDATE spotlight_weekly
          SET category=?,profile_id=?,display_name=?,tagline=?,headline=?,intro=?,article=?,
              editorial_image_key=?,editorial_image_content_type=?,main_image_key=?,main_image_content_type=?,
              website_url=?,social_links=?,download_links=?,slug=?,updated_at=?,
              status='draft',applicant_approved_at=NULL,applicant_approval_note=NULL,starts_at=NULL,ends_at=NULL
        WHERE id=? AND status IN ('draft','scheduled','cancelled')`,
    ).bind(...fields, existing.id).run();
    if ((result.meta.changes || 0) !== 1) throw new HttpError(409, "week_changed", "That week changed while you were editing. Refresh and try again.");
    return weeklyAdminDto(await env.DB.prepare("SELECT * FROM spotlight_weekly WHERE id=?").bind(existing.id).first<any>());
  }
  const id = newId();
  await env.DB.prepare(
    `INSERT INTO spotlight_weekly
       (id,week_start,category,profile_id,display_name,tagline,headline,intro,article,editorial_image_key,editorial_image_content_type,
        main_image_key,main_image_content_type,website_url,social_links,download_links,slug,created_by,created_at,updated_at,status)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'draft')`,
  ).bind(
    id, input.weekStart, category, profile.id, profile.display_name, profile.tagline, "", story.about.slice(0, 600), JSON.stringify(sections),
    profile.editorial_image_key ?? null, profile.editorial_image_content_type ?? null,
    profile.image_key ?? null, profile.image_content_type ?? null,
    profile.website_url ?? null, profile.social_links || "{}", profile.download_links ?? null, slug, input.actor, t, t,
  ).run();
  return weeklyAdminDto(await env.DB.prepare("SELECT * FROM spotlight_weekly WHERE id=?").bind(id).first<any>());
}

export interface EditInput { headline?: unknown; intro?: unknown; article?: unknown; category?: unknown; tagline?: unknown }

/** Edit editorial copy. Editing a SCHEDULED entry returns it to draft so approved copy cannot change silently. */
export async function editWeekly(env: Env, id: string, input: EditInput): Promise<any> {
  const row = await env.DB.prepare("SELECT * FROM spotlight_weekly WHERE id=?").bind(id).first<any>();
  if (!row) throw new HttpError(404, "weekly_not_found", "Weekly feature not found.");
  if (!["draft", "scheduled"].includes(row.status)) throw new HttpError(409, "weekly_locked", "Published and archived features can no longer be edited.");
  const headline = input.headline === undefined ? row.headline : cleanLine(input.headline, 140);
  const intro = input.intro === undefined ? row.intro : cleanBlock(input.intro, 800);
  const tagline = input.tagline === undefined ? row.tagline : cleanLine(input.tagline, 160);
  const article = input.article === undefined ? row.article : JSON.stringify(checkedArticle(input.article));
  let category = row.category;
  let slug = row.slug;
  if (input.category !== undefined) {
    if (!isEditorialCategory(input.category)) throw new HttpError(422, "invalid_category", "Choose one of the four editorial categories.");
    category = input.category;
    slug = `${category}-${slugify(row.display_name)}-${row.week_start}`;
  }
  const t = nowSec();
  // Approval covers the exact copy the applicant saw. If ANY public content actually changes, the recorded approval is
  // cleared and the entry returns to draft, so changed copy can never go live under an earlier approval.
  const changed = headline !== row.headline || intro !== row.intro || tagline !== row.tagline || article !== row.article || category !== row.category;
  const result = await env.DB.prepare(
    `UPDATE spotlight_weekly SET headline=?,intro=?,tagline=?,article=?,category=?,slug=?,status='draft',starts_at=NULL,ends_at=NULL,
            applicant_approved_at=CASE WHEN ? THEN NULL ELSE applicant_approved_at END,
            applicant_approval_note=CASE WHEN ? THEN NULL ELSE applicant_approval_note END,updated_at=?
      WHERE id=? AND status IN ('draft','scheduled')`,
  ).bind(headline, intro, tagline, article, category, slug, changed ? 1 : 0, changed ? 1 : 0, t, id).run();
  if ((result.meta.changes || 0) !== 1) throw new HttpError(409, "weekly_changed", "This feature changed while you were editing. Refresh and try again.");
  return weeklyAdminDto(await env.DB.prepare("SELECT * FROM spotlight_weekly WHERE id=?").bind(id).first<any>());
}

/** Records that the applicant approved the final editorial copy (administrator records it; never inferred). */
export async function recordApplicantApproval(env: Env, id: string, note: unknown): Promise<any> {
  const approvalNote = cleanBlock(note, 500);
  if (!approvalNote) {
    throw new HttpError(422, "approval_note_required", "Record how and when the applicant approved the final article before confirming approval.");
  }
  const t = nowSec();
  const row = await env.DB.prepare("SELECT * FROM spotlight_weekly WHERE id=?").bind(id).first<any>();
  if (!row) throw new HttpError(404, "weekly_not_found", "Weekly feature not found.");
  if (!["draft", "scheduled"].includes(row.status)) throw new HttpError(409, "weekly_locked", "Approval can only be recorded on a draft or scheduled feature.");
  await requireEligibleSourceProfile(env, row.profile_id, t);
  const result = await env.DB.prepare(
    `UPDATE spotlight_weekly SET applicant_approved_at=?,applicant_approval_note=?,updated_at=?
      WHERE id=? AND status IN ('draft','scheduled') AND ${SOURCE_ELIGIBILITY_SQL}`,
  ).bind(t, approvalNote, t, id, t).run();
  if ((result.meta.changes || 0) !== 1) throw new HttpError(409, "weekly_locked", "Approval can only be recorded on a draft or scheduled feature.");
  return weeklyAdminDto(await env.DB.prepare("SELECT * FROM spotlight_weekly WHERE id=?").bind(id).first<any>());
}

function assertPublishable(row: any): void {
  if (!row.applicant_approved_at) throw new HttpError(422, "applicant_approval_required", "Record the applicant's approval of the final copy before scheduling or publishing.");
  if (!row.headline || !row.intro) throw new HttpError(422, "copy_incomplete", "Add a headline and introduction first.");
  if (parseArticle(row.article).length < 1) throw new HttpError(422, "copy_incomplete", "Add at least one article section first.");
}

/** Schedule for the week's Monday 00:00 SAST (or the next cron tick if that moment has passed). */
export async function scheduleWeekly(env: Env, id: string, at = nowSec()): Promise<any> {
  const row = await env.DB.prepare("SELECT * FROM spotlight_weekly WHERE id=?").bind(id).first<any>();
  if (!row) throw new HttpError(404, "weekly_not_found", "Weekly feature not found.");
  if (!["draft", "scheduled"].includes(row.status)) throw new HttpError(409, "weekly_locked", "Only a draft can be scheduled.");
  assertPublishable(row);
  const t = at;
  await requireEligibleSourceProfile(env, row.profile_id, t);
  const weekEnd = weekStartEpoch(row.week_start) + WEEK_SECONDS;
  if (weekEnd <= t) throw new HttpError(422, "week_in_past", "That week has already ended.");
  const startsAt = Math.max(weekStartEpoch(row.week_start), t);
  const result = await env.DB.prepare(
    `UPDATE spotlight_weekly SET status='scheduled',starts_at=?,ends_at=?,updated_at=?
      WHERE id=? AND status IN ('draft','scheduled') AND applicant_approved_at IS NOT NULL AND ${SOURCE_ELIGIBILITY_SQL}`,
  ).bind(startsAt, weekEnd, t, id, t).run();
  if ((result.meta.changes || 0) !== 1) throw new HttpError(409, "weekly_changed", "This feature changed. Refresh and try again.");
  return weeklyAdminDto(await env.DB.prepare("SELECT * FROM spotlight_weekly WHERE id=?").bind(id).first<any>());
}

/** Manual publication now, for seven full days. Replaces the current feature, which moves to the archive. */
export async function publishWeeklyNow(env: Env, id: string): Promise<any> {
  const row = await env.DB.prepare("SELECT * FROM spotlight_weekly WHERE id=?").bind(id).first<any>();
  if (!row) throw new HttpError(404, "weekly_not_found", "Weekly feature not found.");
  if (!["draft", "scheduled"].includes(row.status)) throw new HttpError(409, "weekly_locked", "Only a draft or scheduled feature can be published.");
  assertPublishable(row);
  const t = nowSec();
  await requireEligibleSourceProfile(env, row.profile_id, t);
  const results = await env.DB.batch([
    env.DB.prepare(
      `UPDATE spotlight_weekly SET status='archived',ends_at=MIN(COALESCE(ends_at,?),?),updated_at=?
        WHERE status='published' AND id<>? AND ${TARGET_SOURCE_ELIGIBILITY_SQL}`,
    ).bind(t, t, t, id, id, t),
    env.DB.prepare(
      `UPDATE spotlight_weekly SET status='published',starts_at=?,ends_at=?,published_at=?,updated_at=?
        WHERE id=? AND status IN ('draft','scheduled') AND applicant_approved_at IS NOT NULL AND ${SOURCE_ELIGIBILITY_SQL}`,
    ).bind(t, t + WEEK_SECONDS, t, t, id, t),
  ]);
  if ((results[1]?.meta.changes || 0) !== 1) throw new HttpError(409, "weekly_changed", "This feature changed. Refresh and try again.");
  return weeklyAdminDto(await env.DB.prepare("SELECT * FROM spotlight_weekly WHERE id=?").bind(id).first<any>());
}

export async function cancelWeekly(env: Env, id: string): Promise<any> {
  const t = nowSec();
  const result = await env.DB.prepare(
    "UPDATE spotlight_weekly SET status='cancelled',starts_at=NULL,ends_at=NULL,updated_at=? WHERE id=? AND status IN ('draft','scheduled')",
  ).bind(t, id).run();
  if ((result.meta.changes || 0) !== 1) throw new HttpError(409, "weekly_locked", "Only a draft or scheduled feature can be cancelled.");
  return weeklyAdminDto(await env.DB.prepare("SELECT * FROM spotlight_weekly WHERE id=?").bind(id).first<any>());
}

// ---------------------------------------------------------------------------
// Scheduled transition (cron). Idempotent and recoverable.
// ---------------------------------------------------------------------------
export interface WeeklyTransitionReport { archived: number; published: number; returned_to_draft: number }

export async function runWeeklyTransition(env: Env, at = nowSec()): Promise<WeeklyTransitionReport> {
  const report: WeeklyTransitionReport = { archived: 0, published: 0, returned_to_draft: 0 };
  // 1. A published feature whose seven days have elapsed becomes a permanent archive entry.
  const archived = await env.DB.prepare(
    "UPDATE spotlight_weekly SET status='archived',updated_at=? WHERE status='published' AND ends_at IS NOT NULL AND ends_at<=?",
  ).bind(at, at).run();
  report.archived = archived.meta.changes || 0;
  // 2. Scheduled entries that were missed entirely (cron outage longer than their whole window) return to DRAFT so an
  //    administrator sees them; they are never published late with a shortened window.
  const missed = await env.DB.prepare(
    "UPDATE spotlight_weekly SET status='draft',starts_at=NULL,ends_at=NULL,updated_at=? WHERE status='scheduled' AND ends_at IS NOT NULL AND ends_at<=?",
  ).bind(at, at).run();
  report.returned_to_draft = missed.meta.changes || 0;
  // 3. Publish the due scheduled entry (latest start wins when several are due). Requires recorded applicant approval.
  // A scheduled candidate may expire or otherwise become ineligible while waiting for its publication week.
  // Return such entries to draft; never publish a stale snapshot after its source listing is no longer eligible.
  const invalidDue = await env.DB.prepare(
    `UPDATE spotlight_weekly SET status='draft',starts_at=NULL,ends_at=NULL,updated_at=?
      WHERE status='scheduled' AND starts_at<=? AND ends_at>?
        AND (applicant_approved_at IS NULL OR NOT ${SOURCE_ELIGIBILITY_SQL})`,
  ).bind(at, at, at, at).run();
  report.returned_to_draft += invalidDue.meta.changes || 0;

  const due = await env.DB.prepare(
    `SELECT id FROM spotlight_weekly
      WHERE status='scheduled' AND applicant_approved_at IS NOT NULL AND starts_at<=? AND ends_at>?
        AND ${SOURCE_ELIGIBILITY_SQL}
      ORDER BY starts_at DESC, week_start DESC LIMIT 1`,
  ).bind(at, at, at).first<{ id: string }>();
  if (due) {
    try {
      const results = await env.DB.batch([
        env.DB.prepare(
          `UPDATE spotlight_weekly SET status='archived',ends_at=MIN(COALESCE(ends_at,?),?),updated_at=?
            WHERE status='published' AND id<>? AND ${TARGET_SOURCE_ELIGIBILITY_SQL}`,
        ).bind(at, at, at, due.id, due.id, at),
        env.DB.prepare(
          `UPDATE spotlight_weekly SET status='published',published_at=?,updated_at=?
            WHERE id=? AND status='scheduled' AND applicant_approved_at IS NOT NULL AND ${SOURCE_ELIGIBILITY_SQL}`,
        ).bind(at, at, due.id, at),
      ]);
      report.published = results[1]?.meta.changes || 0;
    } catch (error) {
      // The unique index rejects a second concurrent publication; the batch rolls back and the next run retries.
      console.error("[spotlight] weekly publication retry needed", error);
    }
  }
  return report;
}

export { EDITORIAL_CATEGORIES };
