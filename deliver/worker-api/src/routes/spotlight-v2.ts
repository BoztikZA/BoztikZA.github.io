// Spotlight 2.0 routes: four featured slots, Spotlight of the Week (public + administration), editorial candidates
// and the voluntary-support amount check. Delegated to from the existing Spotlight handlers, which keep ownership of
// authentication (admin routes only ever run after requireSession) and error handling (wrap()).
import type { Env } from "../types";
import { HttpError } from "../types";
import { effectiveTier } from "../spotlight-membership/eligibility";
import {
  MAX_FEATURED_SLOTS, activeFeatured, addFeatured, getAutoFill, removeFeatured, reorderFeatured, rotateLead, setAutoFill,
} from "../lib/spotlight-featured";
import {
  EDITORIAL_CATEGORIES, EDITORIAL_CATEGORY_LABELS, checkedEditorialStory, isEditorialCategory, parseStoredStory, parseSupportAmountUsd, suggestedCategory,
  supportLink, weekStartDate, addWeeks,
} from "../lib/spotlight-editorial";
import {
  cancelWeekly, currentWeekly, editWeekly, listWeekly, publishWeeklyNow, recordApplicantApproval, scheduleWeekly,
  selectWeeklyCandidate, weeklyArchive, weeklyBySlug, weeklyImageKey,
} from "../lib/spotlight-weekly";
import { publicDto, spotlightGalleryByProfile } from "./spotlight";
import { analyticsExclusion } from "../lib/spotlight-analytics";
import { normalizeDownloadLinks } from "../lib/spotlight-downloads";
import { safeSpotlightWebsiteUrl } from "../lib/spotlight-url-safety";
import { assertSameSiteOrigin, checkPublicRate, error, json, readJson, requireJson } from "./util";

const nowSec = () => Math.floor(Date.now() / 1000);
const SLUG = /^[a-z0-9-]{3,120}$/;
const ID = /^[a-f0-9]{20}$/i;
const NO_STORE = { "Cache-Control": "no-store" };

// ---------------------------------------------------------------------------
// Public
// ---------------------------------------------------------------------------
export async function handleSpotlightV2Public(request: Request, seg: string[], env: Env): Promise<Response | null> {
  const get = request.method === "GET";

  if (get && seg.length === 1 && seg[0] === "sitemap-spotlight.xml") {
    const at = nowSec();
    const rows = await env.DB.prepare(
      `SELECT slug,COALESCE(published_at,created_at) AS updated_at
         FROM spotlight_profiles
        WHERE status='published'
          AND (listing_expires_at IS NULL OR listing_expires_at>?)
        ORDER BY COALESCE(published_at,created_at) DESC, slug ASC LIMIT 10000`,
    ).bind(at).all<any>();
    const escapeXml = (value: unknown) => String(value ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
    const urls = (rows.results || []).map(row => {
      const date = new Date(Number(row.updated_at) * 1000).toISOString().slice(0,10);
      return `<url><loc>https://www.boztik.com/spotlight/p/${encodeURIComponent(row.slug)}/</loc><lastmod>${escapeXml(date)}</lastmod></url>`;
    }).join("");
    return new Response(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`, {
      headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff" },
    });
  }

  if (get && seg.length === 2 && seg[0] === "p") {
    checkPublicRate(request, env, "spotlight-profile-seo", 2);
    const slug = seg[1]!;
    if (!SLUG.test(slug)) return error("Profile not found", 404);
    const at = nowSec();
    const row = await env.DB.prepare(
      `SELECT id,slug,display_name,tagline,description,category,website_url,social_links,image_key,status,listing_expires_at,created_at,published_at
         FROM spotlight_profiles
        WHERE slug=? AND status='published' AND (listing_expires_at IS NULL OR listing_expires_at>?)`,
    ).bind(slug, at).first<any>();
    if (!row) return new Response("<!doctype html><title>Profile unavailable</title><meta name=\"robots\" content=\"noindex,nofollow\">", {
      status: 404, headers: { "Content-Type": "text/html; charset=utf-8", "X-Robots-Tag": "noindex, nofollow", "Cache-Control": "no-store" },
    });
    const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, char => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[char] || char));
    const title = `${text(row.display_name,80)} — Boztik Spotlight`;
    const description = text(row.tagline,180) || text(row.description,180);
    const canonical = `https://www.boztik.com/spotlight/p/${encodeURIComponent(row.slug)}/`;
    const image = row.image_key ? `https://deliver-api.boztik.com/api/public/spotlight/image/${row.id}` : "https://www.boztik.com/images/boztik-mark.png";
    const person = {
      "@context":"https://schema.org","@type":"Person","name":row.display_name,"description":description,
      "url":canonical,"image":image,
    };
    const breadcrumb = {
      "@context":"https://schema.org","@type":"BreadcrumbList","itemListElement":[
        {"@type":"ListItem","position":1,"name":"Spotlight","item":"https://www.boztik.com/spotlight/"},
        {"@type":"ListItem","position":2,"name":row.display_name,"item":canonical},
      ],
    };
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><meta name="description" content="${escapeHtml(description)}"><link rel="canonical" href="${escapeHtml(canonical)}">
<meta property="og:type" content="profile"><meta property="og:title" content="${escapeHtml(title)}"><meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="${escapeHtml(canonical)}"><meta property="og:image" content="${escapeHtml(image)}">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${escapeHtml(title)}"><meta name="twitter:description" content="${escapeHtml(description)}">
<script type="application/ld+json">${JSON.stringify(person).replace(/</g,"\\u003c")}</script><script type="application/ld+json">${JSON.stringify(breadcrumb).replace(/</g,"\\u003c")}</script></head>
<body><main><h1>${escapeHtml(row.display_name)}</h1><p>${escapeHtml(description)}</p></main></body></html>`;
    return new Response(html, { headers: { "Content-Type":"text/html; charset=utf-8","Cache-Control":"public, max-age=300","X-Robots-Tag":"index, follow" } });
  }

  // Up to four featured placements, with the lead position rotating daily so every placement gets prime exposure.
  if (get && seg.length === 1 && seg[0] === "featured") {
    checkPublicRate(request, env, "spotlight-featured", 2);
    const at = nowSec();
    const rows = await env.DB.prepare(
      `SELECT p.id,p.slug,p.display_name,p.tagline,p.description,p.category,p.website_url,
              p.social_links,p.download_links,p.song_metadata,p.video_metadata,p.image_key,
              p.status,p.featured_until,p.created_at,p.listing_expires_at,p.featured_source,
              p.featured_started_at,p.featured_order,
              m.tier AS membership_tier,m.state AS membership_state,
              m.activated_at AS membership_activated_at,m.expires_at AS membership_expires_at
         FROM spotlight_profiles p
         LEFT JOIN spotlight_memberships m
           ON m.profile_id=p.id AND m.state='active'
        WHERE p.status='published'
          AND (p.listing_expires_at IS NULL OR p.listing_expires_at>?)
          AND p.featured_until>?`,
    ).bind(at, at).all<any>();
    const eligible = (rows.results || []).filter(row => effectiveTier(
      row.membership_tier ? {
        tier: row.membership_tier,
        state: row.membership_state,
        activatedAt: row.membership_activated_at,
        expiresAt: row.membership_expires_at,
      } : null,
      {
        published: row.status === "published",
        listingExpiresAt: row.listing_expires_at,
        suspended: row.status === "archived",
      },
      at,
    ) === "premium");
    const ordered = rotateLead(eligible).slice(0, MAX_FEATURED_SLOTS);
    if (!ordered.length) return json({ ok: true, profiles: [], max: MAX_FEATURED_SLOTS }, 200, NO_STORE);
    const gallery = await spotlightGalleryByProfile(env, ordered.map(row => row.id));
    // Do not let a browser retain a public profile response beyond its listing's expiry.
    return json({ ok: true, max: MAX_FEATURED_SLOTS, profiles: ordered.map(row => publicDto(row, gallery.get(row.id))) }, 200, NO_STORE);
  }

  // Voluntary support: validates the amount and returns the ONLY URL the form may send the visitor to. Nothing is
  // stored, nothing is verified and nothing here claims a contribution was made or received.
  if (seg.length === 1 && seg[0] === "support-link" && (get || request.method === "POST")) {
    checkPublicRate(request, env, "spotlight-support", 1);
    let amount: unknown;
    if (get) amount = new URL(request.url).searchParams.get("amount");
    else { assertSameSiteOrigin(request, env); requireJson(request); amount = (await readJson(request, 512)).amount; }
    return json({ ok: true, ...supportLink(parseSupportAmountUsd(amount)), recurring: false }, 200, NO_STORE);
  }

  if (seg[0] !== "weekly") return null;

  if (get && seg.length === 1) {
    checkPublicRate(request, env, "spotlight-weekly", 2);
    return json({ ok: true, current: await currentWeekly(env), archive: await weeklyArchive(env, 6) }, 200, { "Cache-Control": "public, max-age=60" });
  }
  if (get && seg.length === 2 && seg[1] === "archive") {
    checkPublicRate(request, env, "spotlight-weekly", 2);
    const url = new URL(request.url);
    const limit = Number(url.searchParams.get("limit") ?? 24);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new HttpError(422, "invalid_limit", "Archive page size must be between 1 and 50.");
    const before = url.searchParams.get("before");
    if (before !== null && !/^\d{4}-\d{2}-\d{2}$/.test(before)) throw new HttpError(422, "invalid_cursor", "Invalid archive cursor.");
    const entries = await weeklyArchive(env, limit, before);
    return json({ ok: true, entries, next_before: entries.length === limit ? entries[entries.length - 1].week_start : null }, 200, { "Cache-Control": "public, max-age=60" });
  }
  if (get && seg.length === 4 && seg[1] === "image") {
    checkPublicRate(request, env, "spotlight-weekly-image", 3);
    const found = await weeklyImageKey(env, seg[2]!, seg[3]!);
    const object = found ? await env.BUCKET.get(found.key) : null;
    if (!found || !object) return error("Image not found", 404);
    return new Response(object.body, { headers: { "Content-Type": found.type, "Cache-Control": "public, max-age=300", "X-Content-Type-Options": "nosniff" } });
  }
  if (get && seg.length === 2 && SLUG.test(seg[1]!)) {
    checkPublicRate(request, env, "spotlight-weekly", 2);
    const entry = await weeklyBySlug(env, seg[1]!);
    if (!entry) return error("Feature not found", 404);
    return json({ ok: true, entry }, 200, { "Cache-Control": "public, max-age=60" });
  }
  // Aggregate-only engagement counters for the CURRENT feature. No visitor identifier of any kind is stored.
  if (request.method === "POST" && seg.length === 3 && seg[2] === "event" && SLUG.test(seg[1]!)) {
    checkPublicRate(request, env, "spotlight-weekly-event", 1);
    assertSameSiteOrigin(request, env);
    requireJson(request);
    const body = await readJson(request, 512);
    const column = body.type === "view" ? "views" : body.type === "website" ? "website_clicks" : body.type === "download" ? "download_clicks" : null;
    const eventId = typeof body.event_id === "string" ? body.event_id.trim() : "";
    if (!column) throw new HttpError(422, "invalid_event", "Unknown event type.");
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(eventId)) {
      throw new HttpError(422, "invalid_event_id", "A valid event ID is required.");
    }
    if (await analyticsExclusion(request, env)) return json({ ok: true, counted: false }, 200, NO_STORE);
    const t = nowSec();
    const row = await env.DB.prepare(
      "SELECT id,website_url,download_links FROM spotlight_weekly WHERE slug=? AND status='published' AND (ends_at IS NULL OR ends_at>?)",
    ).bind(seg[1], t).first<{ id: string; website_url: string | null; download_links: string | null }>();
    if (!row) return json({ ok: true, counted: false }, 200, NO_STORE);
    if (body.type === "website" && !safeSpotlightWebsiteUrl(row.website_url)) return json({ ok: true, counted: false }, 200, NO_STORE);
    if (body.type === "download" && normalizeDownloadLinks(row.download_links).length === 0) return json({ ok: true, counted: false }, 200, NO_STORE);
    const day = new Date((t + 7200) * 1000).toISOString().slice(0, 10);
    // The unique event record and aggregate increment run in one D1 batch. A retried
    // beacon with the same ID is acknowledged but cannot inflate the weekly counters.
    const results = await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO spotlight_weekly_events(event_id,weekly_id,event_type,created_at) VALUES(?,?,?,?)")
        .bind(eventId, row.id, body.type, t),
      env.DB.prepare(
        `INSERT INTO spotlight_weekly_daily(weekly_id,day,${column})
         SELECT ?,?,1 WHERE changes()>0
         ON CONFLICT(weekly_id,day) DO UPDATE SET ${column}=${column}+1`,
      ).bind(row.id, day),
    ]);
    return json({ ok: true, counted: (results[0]?.meta.changes || 0) > 0 }, 200, NO_STORE);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Administration (caller has already authenticated the administrator)
// ---------------------------------------------------------------------------
const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

export async function handleSpotlightV2Admin(request: Request, seg: string[], env: Env, actor: string): Promise<Response | null> {
  const method = request.method;

  // ---- Featured placements ----
  if (seg[0] === "featured" && seg[1] === "slots") {
    if (method === "GET" && seg.length === 2) {
      return json({ ok: true, max: MAX_FEATURED_SLOTS, auto_fill: await getAutoFill(env), slots: await activeFeatured(env) }, 200, NO_STORE);
    }
    if (method === "POST" && seg.length === 2) {
      requireJson(request);
      const b = await readJson(request, 2048);
      const profileId = text(b.profile_id, 64);
      if (!ID.test(profileId)) throw new HttpError(422, "invalid_profile_id", "Choose a profile to feature.");
      const replaceId = b.replace_id === undefined || b.replace_id === null ? null : text(b.replace_id, 64);
      if (replaceId !== null && !ID.test(replaceId)) throw new HttpError(422, "invalid_profile_id", "Invalid placement to replace.");
      const result = await addFeatured(env, { profileId, days: b.days, replaceId });
      return json({ ok: true, ...result, slots: await activeFeatured(env) }, 200, NO_STORE);
    }
    if (method === "DELETE" && seg.length === 3 && ID.test(seg[2]!)) {
      const removed = await removeFeatured(env, seg[2]!);
      return json({ ok: true, removed, slots: await activeFeatured(env) }, 200, NO_STORE);
    }
  }
  if (seg[0] === "featured" && seg[1] === "order" && method === "PUT" && seg.length === 2) {
    requireJson(request);
    await reorderFeatured(env, (await readJson(request, 2048)).ids);
    return json({ ok: true, slots: await activeFeatured(env) }, 200, NO_STORE);
  }
  if (seg[0] === "featured" && seg[1] === "auto-fill" && method === "PUT" && seg.length === 2) {
    requireJson(request);
    const b = await readJson(request, 256);
    if (typeof b.enabled !== "boolean") throw new HttpError(422, "invalid_value", "Send enabled: true or false.");
    await setAutoFill(env, b.enabled);
    return json({ ok: true, auto_fill: b.enabled }, 200, NO_STORE);
  }

  // ---- Weekly: candidates ----
  if (seg[0] === "weekly" && seg[1] === "candidates") {
    if (method === "GET" && seg.length === 2) {
      const url = new URL(request.url);
      const category = url.searchParams.get("category") || "all";
      const status = url.searchParams.get("status") || "all";
      if (category !== "all" && !isEditorialCategory(category)) throw new HttpError(422, "invalid_category", "Choose a valid editorial category.");
      if (!["all", "candidate", "approved", "declined"].includes(status)) throw new HttpError(422, "invalid_status", "Choose a valid status.");
      const rows = await env.DB.prepare(
        `SELECT id,slug,display_name,tagline,category,editorial_category,editorial_status,editorial_story,editorial_image_key,
                editorial_consent_at,interview_completed_at,editorial_reviewed_at,status,application_status,listing_expires_at,created_at
           FROM spotlight_profiles
          WHERE editorial_opt_in=1 AND status<>'archived'
            ${category === "all" ? "" : "AND COALESCE(editorial_category,'')=?"}
            ${status === "all" ? "" : "AND editorial_status=?"}
          ORDER BY created_at DESC LIMIT 200`,
      ).bind(...[category === "all" ? null : category, status === "all" ? null : status].filter((v): v is string => v !== null)).all<any>();
      return json({
        ok: true,
        categories: EDITORIAL_CATEGORIES.map(key => ({ key, label: EDITORIAL_CATEGORY_LABELS[key] })),
        candidates: (rows.results || []).map(row => ({
          id: row.id, slug: row.slug, display_name: row.display_name, tagline: row.tagline, listing_category: row.category,
          editorial_category: row.editorial_category, editorial_status: row.editorial_status,
          story: parseStoredStory(row.editorial_story), has_editorial_image: Boolean(row.editorial_image_key),
          editorial_consent_at: row.editorial_consent_at, interview_completed_at: row.interview_completed_at,
          editorial_reviewed_at: row.editorial_reviewed_at, listing_status: row.status, application_status: row.application_status,
          listing_expires_at: row.listing_expires_at, created_at: row.created_at,
        })),
      }, 200, NO_STORE);
    }
    if (seg.length === 3 && ID.test(seg[2]!) && method === "PATCH") {
      requireJson(request);
      const b = await readJson(request, 2048);
      const sets: string[] = []; const args: unknown[] = [];
      if (b.editorial_status !== undefined) {
        if (!["candidate", "approved", "declined"].includes(String(b.editorial_status))) throw new HttpError(422, "invalid_status", "Choose candidate, approved or declined.");
        if (b.editorial_status === "approved") {
          const candidate = await env.DB.prepare(
            "SELECT editorial_opt_in,editorial_consent_at,editorial_story,status,application_status,listing_expires_at FROM spotlight_profiles WHERE id=? AND editorial_opt_in=1 AND status<>'archived'",
          ).bind(seg[2]).first<any>();
          if (!candidate) {
            throw new HttpError(404, "candidate_not_found", "Editorial candidate not found.");
          }
          if (!candidate.editorial_consent_at) {
            throw new HttpError(409, "editorial_consent_required", "Confirm recorded applicant consent before approving this editorial candidate.");
          }
          if (candidate.status !== "published" || !["approved", "published"].includes(String(candidate.application_status))) {
            throw new HttpError(409, "listing_not_eligible", "Only an approved, published Spotlight listing can be approved for editorial consideration.");
          }
          if (candidate.listing_expires_at != null && Number(candidate.listing_expires_at) <= nowSec()) {
            throw new HttpError(409, "listing_expired", "An expired Spotlight listing cannot be approved for editorial consideration.");
          }
          try {
            checkedEditorialStory(candidate.editorial_story);
          } catch {
            throw new HttpError(422, "editorial_story_incomplete", "The applicant's editorial story is incomplete. Request the missing information before approval.");
          }
        }
        sets.push("editorial_status=?", "editorial_reviewed_at=?"); args.push(b.editorial_status, nowSec());
      }
      if (b.editorial_category !== undefined) {
        if (!isEditorialCategory(b.editorial_category)) throw new HttpError(422, "invalid_category", "Choose one of the four editorial categories.");
        sets.push("editorial_category=?"); args.push(b.editorial_category);
      }
      if (b.interview_completed !== undefined) {
        if (typeof b.interview_completed !== "boolean") throw new HttpError(422, "invalid_value", "interview_completed must be true or false.");
        sets.push("interview_completed_at=?"); args.push(b.interview_completed ? nowSec() : null);
      }
      if (!sets.length) throw new HttpError(422, "nothing_to_update", "Nothing to update.");
      const updatedAt = nowSec();
      const eligibilityGuard = b.editorial_status === "approved"
        ? " AND status='published' AND application_status IN ('approved','published') AND editorial_consent_at IS NOT NULL AND (listing_expires_at IS NULL OR listing_expires_at>?)"
        : "";
      const result = await env.DB.prepare(
        `UPDATE spotlight_profiles SET ${sets.join(",")},updated_at=? WHERE id=? AND editorial_opt_in=1 AND status<>'archived'${eligibilityGuard}`,
      ).bind(...args, updatedAt, seg[2], ...(b.editorial_status === "approved" ? [updatedAt] : [])).run();
      if ((result.meta.changes || 0) !== 1) {
        if (b.editorial_status === "approved") {
          throw new HttpError(409, "listing_not_eligible", "The listing changed or expired before editorial approval could be saved. Refresh the candidate and try again.");
        }
        throw new HttpError(404, "candidate_not_found", "Editorial candidate not found.");
      }
      return json({ ok: true }, 200, NO_STORE);
    }
    if (seg.length === 4 && ID.test(seg[2]!) && seg[3] === "image" && method === "GET") {
      const row = await env.DB.prepare("SELECT editorial_image_key,editorial_image_content_type FROM spotlight_profiles WHERE id=? AND editorial_opt_in=1").bind(seg[2]).first<any>();
      const object = row?.editorial_image_key ? await env.BUCKET.get(row.editorial_image_key) : null;
      if (!row || !object) return error("Image not found", 404);
      return new Response(object.body, { headers: { "Content-Type": row.editorial_image_content_type || "image/jpeg", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
    }
  }

  // ---- Weekly: features ----
  if (seg[0] === "weekly") {
    if (method === "GET" && seg.length === 1) {
      const thisWeek = weekStartDate(nowSec());
      const upcoming = [thisWeek, addWeeks(thisWeek, 1), addWeeks(thisWeek, 2), addWeeks(thisWeek, 3)]
        .map(week => ({ week_start: week, suggested_category: suggestedCategory(week), suggested_label: EDITORIAL_CATEGORY_LABELS[suggestedCategory(week)] }));
      return json({ ok: true, timezone: "Africa/Johannesburg", features: await listWeekly(env), upcoming }, 200, NO_STORE);
    }
    if (method === "POST" && seg.length === 1) {
      requireJson(request);
      const b = await readJson(request, 2048);
      const profileId = text(b.profile_id, 64);
      if (!ID.test(profileId)) throw new HttpError(422, "invalid_profile_id", "Choose an approved candidate.");
      const entry = await selectWeeklyCandidate(env, { weekStart: text(b.week_start, 10), profileId, category: b.category, actor });
      return json({ ok: true, feature: entry }, 200, NO_STORE);
    }
    if (seg.length >= 2 && ID.test(seg[1]!)) {
      const id = seg[1]!;
      if (method === "PATCH" && seg.length === 2) {
        requireJson(request);
        return json({ ok: true, feature: await editWeekly(env, id, await readJson(request, 64 * 1024)) }, 200, NO_STORE);
      }
      if (method === "POST" && seg.length === 3) {
        if (seg[2] === "approval") {
          requireJson(request);
          return json({ ok: true, feature: await recordApplicantApproval(env, id, (await readJson(request, 2048)).note) }, 200, NO_STORE);
        }
        if (seg[2] === "schedule") return json({ ok: true, feature: await scheduleWeekly(env, id) }, 200, NO_STORE);
        if (seg[2] === "publish") return json({ ok: true, feature: await publishWeeklyNow(env, id) }, 200, NO_STORE);
        if (seg[2] === "cancel") return json({ ok: true, feature: await cancelWeekly(env, id) }, 200, NO_STORE);
      }
      if (method === "GET" && seg.length === 3 && seg[2] === "analytics") {
        const totals = await env.DB.prepare(
          "SELECT COALESCE(SUM(views),0) AS views,COALESCE(SUM(website_clicks),0) AS website_clicks,COALESCE(SUM(download_clicks),0) AS download_clicks FROM spotlight_weekly_daily WHERE weekly_id=?",
        ).bind(id).first<any>();
        const days = await env.DB.prepare("SELECT day,views,website_clicks,download_clicks FROM spotlight_weekly_daily WHERE weekly_id=? ORDER BY day").bind(id).all<any>();
        return json({ ok: true, totals, days: days.results || [] }, 200, NO_STORE);
      }
    }
  }
  return null;
}
