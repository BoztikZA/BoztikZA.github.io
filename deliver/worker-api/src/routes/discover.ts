// Boztik Discover HTTP API. Public routes return published, current items only. Every admin route requires a session.
import type { Env } from "../types";
import { HttpError } from "../types";
import { requireSession } from "../lib/auth";
import { nowSec } from "../lib/db";
import { EDITORIAL_MAX_AGE_SEC, MANUAL_COOLDOWN_SEC, MANUAL_CONFIRM_SEC, MAX_PENDING, PENDING_REVIEW_MAX_AGE_SEC, collectSource, expirePendingDiscoverItems, isLapsedOpenEnded, isStaleEditorial, lapsedOpenEndedSql, newItemId, slugify } from "../lib/discover-collect";
import { CATEGORIES, OFFER_TYPES, SOURCES, canonicalUrl, safeHttpsUrl, safeImageUrl, sourceById } from "../lib/discover-sources";
import { allowedOrigins, checkPublicRate, error, json, readJson, requireIngestBody, requireJson, wrap } from "./util";

type Row = Record<string, any>;
/** A time-limited free offer that has not been re-confirmed within this window is hidden rather than shown as current. */
export const VERIFY_STALE_SEC = 48 * 3600;
const MIN_NEWS_SUMMARY = 80;
const MIN_SUMMARY = 40;

const publicDto = (r: Row) => ({
  id: r.id, slug: r.slug, title: r.title, summary: r.summary, details: r.details, category: r.category, offer_type: r.offer_type,
  publisher: r.publisher, url: r.source_url, price_minor: r.price_minor, original_minor: r.original_minor, currency: r.currency,
  discount_percent: r.discount_percent, region: r.region, image_url: r.image_url, starts_at: r.starts_at, ends_at: r.ends_at,
  featured: !!r.featured, editors_pick: !!r.editors_pick, sponsored: !!r.sponsored, affiliate: !!r.affiliate,
  published_at: r.published_at, last_verified_at: r.last_verified_at,
  engagement_score: Number(r.engagement_score ?? 0),
});

const LIVE = `status='published' AND availability<>'unavailable' AND (ends_at IS NULL OR ends_at>?1)
  AND NOT (auto_published=1 AND edited=0 AND COALESCE(last_verified_at,0)<?2)
  AND NOT ((offer_type='news' OR source_id LIKE 'release-%') AND COALESCE(published_at,0)<?3)
  AND NOT ${lapsedOpenEndedSql("?2", "?4")}`;
const liveArgs = (now: number) => [now, now - VERIFY_STALE_SEC, now - EDITORIAL_MAX_AGE_SEC, now - MANUAL_CONFIRM_SEC];
/** Newest items of EACH category, so a busy category can never push the others out of the list. */
const PER_CATEGORY_LIMIT = 40;
/** Editorial Selection items stay listed this deep in their category. */
const PICKS_LIMIT = 200;

export function handleDiscoverPublic(request: Request, path: string, env: Env): Promise<Response> {
  return wrap(async () => {
    if (path === "event" && request.method === "POST") return recordEvent(request, env);
    if (request.method !== "GET") return error("Method not allowed", 405);
    checkPublicRate(request, env, "discover");
    const now = nowSec();
    const cache = { "Cache-Control": "public, max-age=300, s-maxage=300, stale-while-revalidate=60" };
    if (path === "") {
      const since = new Date((now - 14 * 86400) * 1000).toISOString().slice(0, 10);
      const rows = (await env.DB.prepare(`SELECT d.*, COALESCE(m.score, 0) AS engagement_score FROM (
           SELECT *, ROW_NUMBER() OVER (PARTITION BY category ORDER BY featured DESC, COALESCE(published_at,0) DESC) AS rn
           FROM discover_items WHERE ${LIVE}
         ) d LEFT JOIN (
           SELECT item_id, SUM(views + clicks * 3 + shares * 4 + copies * 2) AS score
           FROM discover_metrics_daily WHERE day>=?5 GROUP BY item_id
         ) m ON m.item_id = d.id
         WHERE d.rn<=${PER_CATEGORY_LIMIT} OR (d.editors_pick=1 AND d.rn<=${PICKS_LIMIT})
         ORDER BY d.featured DESC, COALESCE(d.published_at,0) DESC`)
        .bind(...liveArgs(now), since).all<Row>()).results ?? [];
      return json({ ok: true, generated_at: now, items: rows.map(publicDto) }, 200, cache);
    }
    const slug = /^item\/([a-z0-9-]{3,90})$/.exec(path)?.[1];
    if (slug) {
      const row = await env.DB.prepare("SELECT * FROM discover_items WHERE slug=?").bind(slug).first<Row>();
      // Drafts and rejected candidates do not exist publicly. Finished offers say so, without a claim link.
      if (!row || !row.published_at || row.status === "pending" || row.status === "rejected" || row.status === "unpublished") return error("Not found", 404);
      const ended = row.status === "expired" || (row.ends_at !== null && row.ends_at <= now) || isStaleEditorial(row as any, now);
      const stale = !ended && ((row.auto_published === 1 && row.edited === 0 && (row.last_verified_at ?? 0) < now - VERIFY_STALE_SEC) || isLapsedOpenEnded(row as any, now));
      const related = (await env.DB.prepare(`SELECT * FROM discover_items WHERE ${LIVE} AND category=?5 AND id<>?6 ORDER BY published_at DESC LIMIT 3`)
        .bind(...liveArgs(now), row.category, row.id).all<Row>()).results ?? [];
      return json({ ok: true, item: publicDto(row), state: ended ? "ended" : stale || row.availability === "unavailable" ? "unconfirmed" : "live", related: related.map(publicDto) }, 200, cache);
    }
    return error("Not found", 404);
  });
}

async function recordEvent(request: Request, env: Env): Promise<Response> {
  // Best-effort per-isolate abuse damping; Cloudflare edge rate limiting remains the stronger global control.
  checkPublicRate(request, env, "discover-event", 0.25);
  const origin = request.headers.get("Origin");
  if (!origin || !allowedOrigins(env).includes(origin)) {
    throw new HttpError(403, "forbidden_origin", "A first-party origin is required.");
  }
  requireIngestBody(request);
  const body = await readJson(request, 1024);
  const id = typeof body.id === "string" && /^dc-[a-f0-9]{20}$/.test(body.id) ? body.id : "";
  const type = typeof body.type === "string" && ["view", "click", "share", "copy"].includes(body.type) ? body.type : "";
  const eventId = typeof body.eid === "string" && /^[a-f0-9]{16,32}$/.test(body.eid) ? body.eid : "";
  if (!id || !type || !eventId) throw new HttpError(422, "invalid_event", "Unknown event.");
  // Only reserve an id for a real published item. This prevents arbitrary item ids from filling the
  // idempotency table. The INSERT is atomic, so concurrent retries still reserve the id once.
  const seenAt = nowSec();
  const first = await env.DB.prepare(
    "INSERT OR IGNORE INTO discover_event_seen (event_id, seen_at) SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM discover_items WHERE id=?3 AND status='published')",
  ).bind(eventId, seenAt, id).run();
  if ((first.meta.changes ?? 0) === 0) {
    const prior = await env.DB.prepare("SELECT 1 AS seen FROM discover_event_seen WHERE event_id=?1").bind(eventId).first<{ seen: number }>();
    return json({ ok: true, counted: false, duplicate: !!prior });
  }
  const day = new Date((seenAt + Number(env.ANALYTICS_UTC_OFFSET_MINUTES ?? 120) * 60) * 1000).toISOString().slice(0, 10);
  const featured = type === "click" && body.featured === true ? 1 : 0;
  // INSERT ... SELECT means an item unpublished between reservation and aggregation creates no metric row.
  const result = await env.DB.prepare(
    `INSERT INTO discover_metrics_daily (item_id, day, views, clicks, featured_clicks, shares, copies)
     SELECT id, ?2, ?3, ?4, CASE WHEN featured=1 THEN ?5 ELSE 0 END, ?6, ?7 FROM discover_items WHERE id=?1 AND status='published'
     ON CONFLICT(item_id, day) DO UPDATE SET views=views+excluded.views, clicks=clicks+excluded.clicks,
       featured_clicks=featured_clicks+excluded.featured_clicks, shares=shares+excluded.shares, copies=copies+excluded.copies`,
  ).bind(id, day, type === "view" ? 1 : 0, type === "click" ? 1 : 0, featured, type === "share" ? 1 : 0, type === "copy" ? 1 : 0).run();
  return json({ ok: true, counted: (result.meta.changes ?? 0) > 0 });
}

export function handleDiscoverAdmin(request: Request, path: string, env: Env): Promise<Response> {
  return wrap(async () => {
    await requireSession(request, env);
    const method = request.method;
    if (path === "overview" && method === "GET") return overview(env);
    if (path === "items" && method === "GET") return listItems(request, env);
    if (path === "items" && method === "POST") return createItem(request, env);
    if (path === "refresh" && method === "POST") return refresh(request, env);
    const toggle = /^sources\/([a-z0-9-]{3,40})$/.exec(path)?.[1];
    if (toggle && method === "PATCH") return setSource(request, env, toggle);
    const id = /^items\/(dc-[a-f0-9]{20})$/.exec(path)?.[1];
    if (id && method === "PATCH") return updateItem(request, env, id);
    if (id && method === "DELETE") return deleteItem(env, id);
    return error("Not found", 404);
  });
}

async function overview(env: Env): Promise<Response> {
  const now = nowSec();
  const since = new Date((now - 30 * 86400) * 1000).toISOString().slice(0, 10);
  const [counts, live, sources, categories, top, sections] = await Promise.all([
    env.DB.prepare(
      `SELECT COALESCE(SUM(status='pending'),0) AS pending,
              COALESCE(SUM(status='pending' AND first_seen_at>?2),0) AS new_candidates,
              COALESCE(SUM(status='expired' OR (status='published' AND ends_at<=?1) OR (status='published' AND (offer_type='news' OR source_id LIKE 'release-%') AND COALESCE(published_at,0)<?3)),0) AS expired
         FROM discover_items`,
    ).bind(now, now - 86400, now - EDITORIAL_MAX_AGE_SEC).first<Row>(),
    // "Active" and "expiring soon" count only what visitors can actually see: the same LIVE rule as the public list, so
    // unavailable, unconfirmed (stale or lapsed) and old-news items are excluded.
    env.DB.prepare(`SELECT COUNT(*) AS active, COALESCE(SUM(ends_at IS NOT NULL AND ends_at<=?5),0) AS expiring_soon FROM discover_items WHERE ${LIVE}`)
      .bind(...liveArgs(now), now + 72 * 3600).first<Row>(),
    env.DB.prepare("SELECT * FROM discover_sources").all<Row>(),
    env.DB.prepare(
      `SELECT i.category, SUM(m.views) AS views, SUM(m.clicks) AS clicks, COALESCE(SUM(m.shares),0) AS shares, COALESCE(SUM(m.copies),0) AS copies FROM discover_metrics_daily m JOIN discover_items i ON i.id=m.item_id
        WHERE m.day>=? GROUP BY i.category ORDER BY clicks DESC, views DESC`,
    ).bind(since).all<Row>(),
    env.DB.prepare(
      `SELECT i.id, i.title, i.category, i.featured, i.affiliate, SUM(m.views) AS views, SUM(m.clicks) AS clicks, SUM(m.featured_clicks) AS featured_clicks,
         COALESCE(SUM(m.shares),0) AS shares, COALESCE(SUM(m.copies),0) AS copies
         FROM discover_metrics_daily m JOIN discover_items i ON i.id=m.item_id WHERE m.day>=? GROUP BY i.id ORDER BY shares DESC, clicks DESC, views DESC LIMIT 15`,
    ).bind(since).all<Row>(),
    env.DB.prepare(
      `SELECT CASE
         WHEN i.publisher LIKE 'Mobile ·%' THEN 'mobile'
         WHEN i.publisher LIKE 'OS ·%' THEN 'operating-systems'
         WHEN i.publisher LIKE 'AI ·%' THEN 'ai'
         WHEN i.publisher LIKE 'Gaming ·%' THEN 'gaming'
         ELSE i.category END AS section,
         SUM(m.views) AS views, SUM(m.clicks) AS clicks, COALESCE(SUM(m.shares),0) AS shares, COALESCE(SUM(m.copies),0) AS copies
       FROM discover_metrics_daily m JOIN discover_items i ON i.id=m.item_id
       WHERE m.day>=? GROUP BY section ORDER BY clicks DESC, shares DESC, views DESC`,
    ).bind(since).all<Row>(),
  ]);
  const state = new Map((sources.results ?? []).map((r) => [r.id, r]));
  const sourceList = SOURCES.map((s) => {
    const r: Row = state.get(s.id) ?? {};
    const enabled = (r.enabled ?? 1) === 1;
    const health = !enabled ? "paused" : !r.last_attempt_at ? "never_run" : r.consecutive_failures > 0 ? "failing"
      // An interrupted first attempt can leave last_success_at null without incrementing failures.
      // Never report that source as healthy: it has no successful collection to prove it is working.
      : !r.last_success_at || now - r.last_success_at > s.intervalSec * 2 + 3600 ? "outdated" : "ok";
    return { id: s.id, label: s.label, interval_seconds: s.intervalSec, enabled, health, last_attempt_at: r.last_attempt_at ?? null,
      last_success_at: r.last_success_at ?? null, last_error: r.last_error ?? "", failures: r.consecutive_failures ?? 0,
      seen: r.last_seen_count ?? 0, added: r.last_new_count ?? 0, next_due_at: r.next_due_at ?? null };
  });
  const totals = (categories.results ?? []).reduce((t, c) => ({ views: t.views + c.views, clicks: t.clicks + c.clicks, shares: t.shares + c.shares, copies: t.copies + c.copies }), { views: 0, clicks: 0, shares: 0, copies: 0 });
  return json({ ok: true, capabilities: { delete_candidate: true }, counts: { ...counts, active: live?.active ?? 0, expiring_soon: live?.expiring_soon ?? 0 }, totals_30d: totals, categories_30d: categories.results ?? [], sections_30d: sections.results ?? [], top_30d: top.results ?? [], sources: sourceList,
    last_success_at: Math.max(0, ...sourceList.map((s) => s.last_success_at ?? 0)) || null });
}

async function listItems(request: Request, env: Env): Promise<Response> {
  const q = new URL(request.url).searchParams;
  const status = q.get("status") ?? "pending";
  const now = nowSec();
  const where = status === "expiring" ? `${LIVE} AND ends_at>?5 AND ends_at<=?5+259200`
    : ["pending", "published", "rejected", "unpublished", "expired"].includes(status) ? "status=?2 AND ?1>0" : "";
  if (!where) throw new HttpError(422, "invalid_status", "Unknown status filter.");
  // Optional narrowing. The search text is bound, with LIKE wildcards escaped, never concatenated into SQL.
  const search = (q.get("q") ?? "").trim().slice(0, 80);
  const picks = q.get("picks") === "1" ? " AND d.editors_pick=1" : "";
  const match = search ? " AND (d.title LIKE ?6 ESCAPE '\\' OR d.publisher LIKE ?6 ESCAPE '\\')" : "";
  const extra = search ? [`%${search.replace(/[\\%_]/g, "\\$&")}%`] : [];
  const stmt = env.DB.prepare(
    `SELECT d.*, (SELECT COUNT(*) FROM discover_items x WHERE x.id<>d.id AND (x.canonical_url=d.canonical_url OR lower(x.title)=lower(d.title))) AS duplicates
       FROM discover_items d WHERE (${where})${picks}${match} ORDER BY ${status === "expiring" ? "ends_at ASC" : "first_seen_at DESC"} LIMIT 100`,
  );
  // ?6 must keep its position whichever status branch is used, so unused slots are padded.
  const base: unknown[] = status === "expiring" ? [...liveArgs(now), now] : [now, status];
  const args = search ? [...base, ...Array(5 - base.length).fill(null), ...extra] : base;
  const rows = (await stmt.bind(...args).all<Row>()).results ?? [];
  return json({ ok: true, items: rows });
}

const text = (v: unknown, max: number, name: string): string => {
  if (typeof v !== "string") throw new HttpError(422, "invalid_field", `${name} must be text.`);
  const s = v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
  if (s.length > max) throw new HttpError(422, "too_long", `${name} is limited to ${max} characters.`);
  return s;
};
const optionalInt = (v: unknown, name: string, max: number): number | null => {
  if (v === null || v === "") return null;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > max) throw new HttpError(422, "invalid_field", `${name} is not valid.`);
  return v;
};

/** Validates editable fields. Only keys listed here can ever reach the database. */
function editable(body: Row): Row {
  const out: Row = {};
  if ("title" in body) { out.title = text(body.title, 140, "Title"); if (!out.title) throw new HttpError(422, "title_required", "A title is required."); }
  if ("summary" in body) out.summary = text(body.summary, 600, "Summary");
  if ("details" in body) out.details = text(body.details, 3000, "Details");
  if ("publisher" in body) out.publisher = text(body.publisher, 80, "Publisher");
  if ("region" in body) out.region = text(body.region, 120, "Region");
  if ("category" in body) { if (!CATEGORIES.includes(body.category)) throw new HttpError(422, "invalid_category", "Unknown category."); out.category = body.category; }
  if ("offer_type" in body) { if (!OFFER_TYPES.includes(body.offer_type)) throw new HttpError(422, "invalid_offer_type", "Unknown offer type."); out.offer_type = body.offer_type; }
  if ("url" in body) {
    const u = safeHttpsUrl(body.url);
    if (!u) throw new HttpError(422, "invalid_url", "Enter a full https:// address.");
    out.source_url = u; out.canonical_url = canonicalUrl(u);
  }
  if ("image_url" in body) {
    const raw = text(body.image_url, 600, "Image URL");
    if (raw && !safeImageUrl(raw)) throw new HttpError(422, "invalid_image", "Only HTTPS image addresses from approved publisher and store domains are allowed. Leave blank for the Boztik fallback.");
    out.image_url = raw ? safeImageUrl(raw) : "";
  }
  for (const k of ["price_minor", "original_minor"]) if (k in body) out[k] = optionalInt(body[k], "Price", 100_000_000);
  if ("currency" in body) { const c = body.currency === null || body.currency === "" ? null : String(body.currency).toUpperCase(); if (c && !/^[A-Z]{3}$/.test(c)) throw new HttpError(422, "invalid_currency", "Use a three-letter currency code."); out.currency = c; }
  if ("discount_percent" in body) out.discount_percent = optionalInt(body.discount_percent, "Discount", 100);
  for (const k of ["starts_at", "ends_at"]) if (k in body) out[k] = optionalInt(body[k], "Date", 4_102_444_800);
  for (const k of ["featured", "editors_pick", "sponsored", "affiliate"]) if (k in body) out[k] = body[k] === true ? 1 : 0;
  return out;
}

function assertPublishable(r: Row, now: number): void {
  const need = r.offer_type === "news" ? MIN_NEWS_SUMMARY : MIN_SUMMARY;
  if ((r.summary ?? "").length < need) throw new HttpError(422, "summary_required", `Write your own summary of at least ${need} characters before publishing.`);
  if (r.source_excerpt && r.summary.replace(/…$/, "") === r.source_excerpt.replace(/…$/, "")) throw new HttpError(422, "original_summary_required", "The summary must be your own wording, not the publisher's text.");
  if (r.ends_at !== null && r.ends_at !== undefined && r.ends_at <= now) throw new HttpError(422, "already_ended", "This offer has already ended.");
  if (r.offer_type === "discount" && (r.price_minor === null || !r.currency)) throw new HttpError(422, "price_required", "A discount needs a verified price and currency.");
}

async function createItem(request: Request, env: Env): Promise<Response> {
  requireJson(request);
  const f = editable(await readJson(request));
  if (!f.title || !f.source_url || !f.category || !f.offer_type) throw new HttpError(422, "missing_fields", "Title, link, category and type are required.");
  const now = nowSec();
  await expirePendingDiscoverItems(env, now);
  const clash = await env.DB.prepare("SELECT id, title FROM discover_items WHERE canonical_url=? AND status IN ('pending','published') LIMIT 1").bind(f.canonical_url).first<Row>();
  if (clash) throw new HttpError(409, "duplicate", `This link is already in Discover as “${clash.title}”.`);
  const id = newItemId(), key = `manual:${id}`;
  const row: Row = { id, slug: slugify(f.title, key), dedupe_key: key, source_id: "manual", status: "pending", availability: "unverified", edited: 1, first_seen_at: now, updated_at: now, ...f };
  const cols = Object.keys(row);
  const inserted = await env.DB.prepare(`INSERT INTO discover_items (${cols.join(",")}) SELECT ${cols.map(() => "?").join(",")} WHERE (SELECT COUNT(*) FROM discover_items WHERE status='pending') < ?`)
    .bind(...Object.values(row), MAX_PENDING).run();
  if (!(inserted.meta.changes ?? 0)) throw new HttpError(429, "discover_queue_full", `Discover is reviewing its maximum of ${MAX_PENDING} submissions. Please try again later.`);
  return json({ ok: true, id }, 201);
}

/** Permanently remove only never-published moderation records. Published history is retained; unpublish it first. */
async function deleteItem(env: Env, id: string): Promise<Response> {
  const old = await env.DB.prepare("SELECT status, published_at FROM discover_items WHERE id=?").bind(id).first<Row>();
  if (!old) return error("Not found", 404);
  if (old.published_at !== null && old.published_at !== undefined) {
    throw new HttpError(409, "published_history_protected", "This item has been published before. Unpublish it and retain its record for history and analytics.");
  }
  if (!["pending", "rejected", "unpublished", "expired"].includes(old.status)) {
    throw new HttpError(409, "item_not_deletable", "Only unpublished moderation records can be deleted.");
  }
  const removed = await env.DB.batch([
    env.DB.prepare("DELETE FROM discover_metrics_daily WHERE item_id=? AND EXISTS (SELECT 1 FROM discover_items WHERE id=? AND published_at IS NULL AND status IN ('pending','rejected','unpublished','expired'))").bind(id, id),
    env.DB.prepare("DELETE FROM discover_items WHERE id=? AND published_at IS NULL AND status IN ('pending','rejected','unpublished','expired')").bind(id),
  ]);
  if (!(removed[1]?.meta?.changes ?? 0)) {
    throw new HttpError(409, "item_changed", "This item changed while it was being deleted. Refresh the list and try again.");
  }
  return json({ ok: true, deleted: true });
}

async function updateItem(request: Request, env: Env, id: string): Promise<Response> {
  requireJson(request);
  const body = await readJson(request);
  const old = await env.DB.prepare("SELECT * FROM discover_items WHERE id=?").bind(id).first<Row>();
  if (!old) return error("Not found", 404);
  const now = nowSec();
  const f = editable(body);
  const copyChanged = ["title", "summary", "details", "category", "offer_type", "publisher", "region"].some((k) => k in f && f[k] !== old[k]);
  if (copyChanged) f.edited = 1;
  const action = body.action;
  if (action !== undefined) {
    if (action === "approve") {
      if ((old.status === "pending" && old.first_seen_at <= now - PENDING_REVIEW_MAX_AGE_SEC)
        || (old.status === "expired" && !old.published_at)) {
        throw new HttpError(409, "candidate_expired", "This candidate’s 24-hour review window has expired.");
      }
      // News must have a genuinely item-specific, editor-written summary. Never publish a generic fallback.
      assertPublishable({ ...old, ...f }, now);
      Object.assign(f, { status: "published", availability: "verified", last_verified_at: now, published_at: old.published_at ?? now });
    } else if (action === "reject") Object.assign(f, { status: "rejected", featured: 0 });
    else if (action === "unpublish") Object.assign(f, { status: "unpublished", featured: 0 });
    else if (action === "verify") Object.assign(f, { availability: "verified", last_verified_at: now });
    else if (action === "unavailable") f.availability = "unavailable";
    else throw new HttpError(422, "invalid_action", "Unknown action.");
  } else if (old.status === "published") {
    // Flipping a homepage flag is not a content edit: it must not fail on an older summary, and changes nothing else.
    const flagsOnly = Object.keys(f).every((k) => k === "featured" || k === "editors_pick");
    if (!flagsOnly) assertPublishable({ ...old, ...f }, now);
  }
  if (f.featured === 1 && (f.status ?? old.status) !== "published") throw new HttpError(422, "publish_first", "Only published items can be featured.");
  f.updated_at = now;
  const cols = Object.keys(f);
  const approvalGuard = action === "approve"
    ? "id=? AND ((status='pending' AND first_seen_at>?) OR status IN ('rejected','unpublished','published') OR (status='expired' AND published_at IS NOT NULL))"
    : "id=?";
  const statement = env.DB.prepare(`UPDATE discover_items SET ${cols.map((c) => `${c}=?`).join(",")} WHERE ${approvalGuard}`);
  const updated = action === "approve"
    ? await statement.bind(...Object.values(f), id, now - PENDING_REVIEW_MAX_AGE_SEC).run()
    : await statement.bind(...Object.values(f), id).run();
  if (action === "approve" && !(updated.meta.changes ?? 0)) {
    throw new HttpError(409, "candidate_expired", "This candidate is no longer eligible for approval.");
  }
  return json({ ok: true });
}

/** Manual collection: one source at a time, with a persisted cooldown claimed atomically before any outbound request. */
async function refresh(request: Request, env: Env): Promise<Response> {
  requireJson(request);
  const body = await readJson(request, 1024);
  const source = typeof body.source === "string" ? sourceById(body.source) : undefined;
  if (!source) throw new HttpError(422, "invalid_source", "Unknown source.");
  const now = nowSec();
  const claim = await env.DB.prepare(
    `INSERT INTO discover_sources (id, manual_at) VALUES (?1, ?2)
     ON CONFLICT(id) DO UPDATE SET manual_at=?2 WHERE manual_at IS NULL OR manual_at<=?2-?3`,
  ).bind(source.id, now, MANUAL_COOLDOWN_SEC).run();
  if (!(claim.meta.changes ?? 0)) throw new HttpError(429, "cooldown", "This source was refreshed recently. Try again in a few minutes.");
  const result = await collectSource(env, source, now);
  if (result.skipped) {
    // A scheduled collection already owns the lease. Do not consume the manual cooldown for a refresh that did not run.
    await env.DB.prepare("UPDATE discover_sources SET manual_at=NULL WHERE id=? AND manual_at=?").bind(source.id, now).run();
    throw new HttpError(409, "source_busy", "This source is already being checked. Try again shortly.");
  }
  return json({ ok: true, result });
}

async function setSource(request: Request, env: Env, id: string): Promise<Response> {
  requireJson(request);
  const body = await readJson(request, 1024);
  if (!sourceById(id) || typeof body.enabled !== "boolean") throw new HttpError(422, "invalid_source", "Unknown source or setting.");
  await env.DB.prepare("INSERT INTO discover_sources (id, enabled) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET enabled=?2").bind(id, body.enabled ? 1 : 0).run();
  return json({ ok: true });
}
