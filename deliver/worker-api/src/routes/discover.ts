// Boztik Discover HTTP API. Public routes return published, current items only. Every admin route requires a session.
import type { Env } from "../types";
import { HttpError } from "../types";
import { requireSession } from "../lib/auth";
import { nowSec } from "../lib/db";
import {
  MANUAL_COOLDOWN_SEC,
  MANUAL_CONFIRM_SEC,
  MAX_PENDING,
  NEWS_FALLBACK_MAX_AGE_SEC,
  NEWS_LIFESPAN_SEC,
  NEWS_MAX_PER_STREAM,
  PENDING_REVIEW_MAX_AGE_SEC,
  collectSource,
  expirePendingDiscoverItems,
  isLapsedOpenEnded,
  isStaleEditorial,
  lapsedOpenEndedSql,
  newItemId,
  refreshNewsPipeline,
  slugify,
} from "../lib/discover-collect";
import {
  CATEGORIES,
  NewsStream,
  OFFER_TYPES,
  SOURCES,
  canonicalUrl,
  safeHttpsUrl,
  safeImageUrl,
  sourceById,
} from "../lib/discover-sources";
import { deleteObject } from "../lib/r2";
import { storageSummary } from "../lib/storage";
import { allowedOrigins, checkPublicRate, error, json, readJson, requireIngestBody, requireJson, wrap } from "./util";

type Row = Record<string, any>;
export const VERIFY_STALE_SEC = 48 * 3600;
const MIN_NEWS_SUMMARY = 80;
const MIN_SUMMARY = 40;

const publicDto = (r: Row) => ({
  id: r.id,
  slug: r.slug,
  title: r.title,
  summary: r.summary,
  details: r.details,
  category: r.category,
  offer_type: r.offer_type,
  publisher: r.publisher,
  url: r.source_url,
  price_minor: r.price_minor,
  original_minor: r.original_minor,
  currency: r.currency,
  discount_percent: r.discount_percent,
  region: r.region,
  image_url: r.image_url,
  starts_at: r.starts_at,
  ends_at: r.ends_at,
  featured: !!r.featured,
  editors_pick: !!r.editors_pick,
  sponsored: !!r.sponsored,
  affiliate: !!r.affiliate,
  published_at: r.published_at,
  last_verified_at: r.last_verified_at,
  engagement_score: Number(r.engagement_score ?? 0),
  news_stream: r.news_stream ?? (r.offer_type === "news" ? (/^Gaming\s*·/i.test(String(r.publisher ?? "")) ? "gaming" : "tech") : null),
  meta_title: r.meta_title || "",
  meta_description: r.meta_description || "",
  summary_source: r.summary_source || "",
  why_useful: r.why_useful || "",
  licence: r.licence || "",
  software_category: r.software_category || "",
  verification_status: r.verification_status || "unverified",
  is_fallback: !!r.is_fallback,
});

const LIVE = `status='published' AND availability<>'unavailable' AND (ends_at IS NULL OR ends_at>?1)
  AND NOT ((auto_published=1 OR source_id IN ('epic-free','steam-free','steam-deals')) AND news_stream IS NULL AND edited=0 AND COALESCE(last_verified_at,0)<?2)
  AND NOT (offer_type='news' AND ((COALESCE(is_fallback,0)=0 AND COALESCE(published_at,0)<?3) OR (COALESCE(is_fallback,0)=1 AND COALESCE(published_at,0)<?5)))
  AND NOT ${lapsedOpenEndedSql("?2", "?4")}`;
const liveArgs = (now: number) => [
  now,
  now - VERIFY_STALE_SEC,
  now - NEWS_LIFESPAN_SEC,
  now - MANUAL_CONFIRM_SEC,
  now - NEWS_FALLBACK_MAX_AGE_SEC,
];

const PER_CATEGORY_LIMIT = 40;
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
      const rows = (await env.DB.prepare(
        `SELECT d.*, COALESCE(m.score, 0) AS engagement_score FROM (
           SELECT *,
             ROW_NUMBER() OVER (
               PARTITION BY CASE WHEN offer_type='news' THEN 'news:' || COALESCE(news_stream, CASE WHEN publisher LIKE 'Gaming ·%' THEN 'gaming' ELSE 'tech' END) ELSE category END
               ORDER BY featured DESC, rank_score DESC, COALESCE(published_at,0) DESC
             ) AS rn
           FROM discover_items WHERE ${LIVE}
         ) d LEFT JOIN (
           SELECT item_id, SUM(views + clicks * 3 + shares * 4 + copies * 2) AS score
           FROM discover_metrics_daily WHERE day>=?6 GROUP BY item_id
         ) m ON m.item_id = d.id
         WHERE (d.offer_type='news' AND d.rn<=${NEWS_MAX_PER_STREAM})
            OR (d.offer_type<>'news' AND (d.rn<=${PER_CATEGORY_LIMIT} OR (d.editors_pick=1 AND d.rn<=${PICKS_LIMIT})))
         ORDER BY d.featured DESC, COALESCE(d.published_at,0) DESC`,
      ).bind(...liveArgs(now), since).all<Row>()).results ?? [];
      return json({ ok: true, generated_at: now, items: rows.map(publicDto) }, 200, cache);
    }
    const slug = /^item\/([a-z0-9-]{3,90})$/.exec(path)?.[1];
    if (slug) {
      const row = await env.DB.prepare("SELECT * FROM discover_items WHERE slug=?").bind(slug).first<Row>();
      if (!row || !row.published_at || row.status === "pending" || row.status === "rejected" || row.status === "unpublished") return error("Not found", 404);
      const ended = row.status === "expired" || (row.ends_at !== null && row.ends_at <= now) || isStaleEditorial(row as any, now);
      const stale = !ended && (((row.auto_published === 1 || ["epic-free", "steam-free", "steam-deals"].includes(row.source_id)) && !row.news_stream && row.edited === 0 && (row.last_verified_at ?? 0) < now - VERIFY_STALE_SEC) || isLapsedOpenEnded(row as any, now));
      const related = (await env.DB.prepare(
        `SELECT * FROM discover_items WHERE ${LIVE} AND category=?6 AND id<>?7 ORDER BY published_at DESC LIMIT 3`,
      ).bind(...liveArgs(now), row.category, row.id).all<Row>()).results ?? [];
      return json({
        ok: true,
        item: publicDto(row),
        state: ended ? "ended" : stale || row.availability === "unavailable" ? "unconfirmed" : "live",
        related: related.map(publicDto),
      }, 200, cache);
    }
    return error("Not found", 404);
  });
}

async function recordEvent(request: Request, env: Env): Promise<Response> {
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
    if (path === "dashboard-items" && method === "GET") return dashboardItems(env);
    if (path === "items" && method === "GET") return listItems(request, env);
    if (path === "items" && method === "POST") return createItem(request, env);
    if (path === "refresh" && method === "POST") return refresh(request, env);
    const pipeRefresh = /^pipelines\/(tech|gaming)\/refresh$/.exec(path)?.[1] as NewsStream | undefined;
    if (pipeRefresh && method === "POST") return refreshPipelineRoute(env, pipeRefresh);
    const pipeToggle = /^pipelines\/(tech|gaming)$/.exec(path)?.[1] as NewsStream | undefined;
    if (pipeToggle && method === "PATCH") return setPipelineRoute(request, env, pipeToggle);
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
  const [counts, live, sources, pipelines, categories, top, sections, storage] = await Promise.all([
    env.DB.prepare(
      `SELECT COALESCE(SUM(status='pending' AND news_stream IS NULL),0) AS pending,
              COALESCE(SUM(status='pending' AND news_stream IS NULL AND category IN ('free-games','game-deals')),0) AS pending_games,
              COALESCE(SUM(status='pending' AND news_stream IS NULL AND category IN ('useful-software','free-finds','software-deals')),0) AS pending_software,
              COALESCE(SUM(status='pending' AND news_stream IS NULL AND first_seen_at>?2),0) AS new_candidates,
              COALESCE(SUM(status='expired' OR (status='published' AND ends_at<=?1) OR (status='published' AND offer_type='news' AND ((COALESCE(is_fallback,0)=0 AND COALESCE(published_at,0)<?3) OR (COALESCE(is_fallback,0)=1 AND COALESCE(published_at,0)<?4)))),0) AS expired
         FROM discover_items`,
    ).bind(now, now - 86400, now - NEWS_LIFESPAN_SEC, now - NEWS_FALLBACK_MAX_AGE_SEC).first<Row>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS active,
              COALESCE(SUM(ends_at IS NOT NULL AND ends_at<=?6),0) AS expiring_soon,
              COALESCE(SUM(offer_type='news' AND COALESCE(news_stream, CASE WHEN publisher LIKE 'Gaming ·%' THEN 'gaming' ELSE 'tech' END)='tech'),0) AS tech_news_published,
              COALESCE(SUM(offer_type='news' AND COALESCE(news_stream, CASE WHEN publisher LIKE 'Gaming ·%' THEN 'gaming' ELSE 'tech' END)='gaming'),0) AS gaming_news_published,
              COALESCE(SUM(category='free-games'),0) AS active_free_games,
              COALESCE(SUM(offer_type<>'news' AND category IN ('useful-software','free-finds','software-deals')),0) AS published_software
         FROM discover_items WHERE ${LIVE}`,
    ).bind(...liveArgs(now), now + 72 * 3600).first<Row>(),
    env.DB.prepare("SELECT * FROM discover_sources").all<Row>(),
    env.DB.prepare("SELECT * FROM discover_pipelines").all<Row>(),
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
    storageSummary(env).catch(() => null),
  ]);
  const state = new Map((sources.results ?? []).map((r) => [r.id, r]));
  const sourceList = SOURCES.map((s) => {
    const r: Row = state.get(s.id) ?? {};
    const enabled = (r.enabled ?? 1) === 1;
    const health = !enabled ? "paused" : !r.last_attempt_at ? "never_run" : r.consecutive_failures > 0 ? "failing"
      : !r.last_success_at || now - r.last_success_at > s.intervalSec * 2 + 3600 ? "outdated" : "ok";
    return {
      id: s.id,
      label: s.label,
      category: s.category,
      news_stream: s.newsStream ?? null,
      interval_seconds: s.intervalSec,
      enabled,
      health,
      last_attempt_at: r.last_attempt_at ?? null,
      last_success_at: r.last_success_at ?? null,
      last_error: r.last_error ?? "",
      failures: r.consecutive_failures ?? 0,
      seen: r.last_seen_count ?? 0,
      accepted: r.last_accepted_count ?? 0,
      rejected: r.last_rejected_count ?? 0,
      added: r.last_new_count ?? 0,
      next_due_at: r.next_due_at ?? null,
    };
  });
  const pipeMap = new Map((pipelines.results ?? []).map((p) => [p.stream, p]));
  const pipelineList = (["tech", "gaming"] as const).map((stream) => {
    const p: Row = pipeMap.get(stream) ?? {};
    const liveCount = stream === "tech" ? (live?.tech_news_published ?? 0) : (live?.gaming_news_published ?? 0);
    return {
      stream,
      paused: p.paused === 1,
      last_attempt_at: p.last_attempt_at ?? null,
      last_success_at: p.last_success_at ?? null,
      next_refresh_at: p.next_refresh_at ?? null,
      last_error: p.last_error ?? "",
      published_count: liveCount,
      fallback_active: !!p.fallback_active,
      max_articles: NEWS_MAX_PER_STREAM,
    };
  });
  const failedSourcesCount = sourceList.filter((s) => s.enabled && (s.health === "failing" || s.health === "outdated")).length;
  const totals = (categories.results ?? []).reduce((t, c) => ({ views: t.views + c.views, clicks: t.clicks + c.clicks, shares: t.shares + c.shares, copies: t.copies + c.copies }), { views: 0, clicks: 0, shares: 0, copies: 0 });
  return json({
    ok: true,
    capabilities: { delete_candidate: true, delete_permanent: true, news_pipelines: true },
    counts: {
      ...counts,
      active: live?.active ?? 0,
      expiring_soon: live?.expiring_soon ?? 0,
      tech_news_published: live?.tech_news_published ?? 0,
      gaming_news_published: live?.gaming_news_published ?? 0,
      active_free_games: live?.active_free_games ?? 0,
      published_software: live?.published_software ?? 0,
      failed_sources: failedSourcesCount,
    },
    pipelines: pipelineList,
    storage,
    totals_30d: totals,
    categories_30d: categories.results ?? [],
    sections_30d: sections.results ?? [],
    top_30d: top.results ?? [],
    sources: sourceList,
    last_success_at: Math.max(0, ...sourceList.map((s) => s.last_success_at ?? 0), ...pipelineList.map((p) => p.last_success_at ?? 0)) || null,
  });
}


/** Small dashboard-only projection: avoids loading 100-row admin lists and correlated duplicate counts. */
async function dashboardItems(env: Env): Promise<Response> {
  const now = nowSec();
  const rows = await env.DB.prepare(
    `WITH published AS (
       SELECT d.*, 'published' AS dashboard_group
         FROM discover_items d
        WHERE d.status='published' AND d.published_at IS NOT NULL
        ORDER BY d.published_at DESC LIMIT 5
     ), expiring AS (
       SELECT d.*, 'expiring' AS dashboard_group
         FROM discover_items d
        WHERE ${LIVE} AND d.ends_at>?6 AND d.ends_at<=?6+259200
        ORDER BY d.ends_at ASC LIMIT 6
     )
     SELECT * FROM published
     UNION ALL
     SELECT * FROM expiring`,
  ).bind(...liveArgs(now), now).all<Row>();
  const published: Row[] = [], expiring: Row[] = [];
  for (const item of rows.results ?? []) {
    const group = item.dashboard_group;
    const { dashboard_group: _group, ...record } = item;
    (group === "published" ? published : expiring).push(record);
  }
  return json({ ok: true, published, expiring });
}

async function listItems(request: Request, env: Env): Promise<Response> {
  const q = new URL(request.url).searchParams;
  const status = q.get("status") ?? "pending";
  const section = q.get("section") ?? "";
  const stream = q.get("stream") ?? "";
  const now = nowSec();
  const where = status === "expiring" ? `${LIVE} AND ends_at>?6 AND ends_at<=?6+259200`
    : ["pending", "published", "rejected", "unpublished", "expired"].includes(status) ? "status=?2 AND ?1>0" : "";
  if (!where) throw new HttpError(422, "invalid_status", "Unknown status filter.");

  const clauses: string[] = [`(${where})`];
  if (section === "games") clauses.push("d.category IN ('free-games','game-deals') AND d.offer_type<>'news'");
  else if (section === "software") clauses.push("d.category IN ('useful-software','free-finds','software-deals') AND d.offer_type<>'news'");
  else if (section === "news") clauses.push("(d.offer_type='news' OR d.news_stream IS NOT NULL)");
  else if (status === "pending" && !stream) clauses.push("d.news_stream IS NULL");

  if (stream === "tech" || stream === "gaming") {
    clauses.push(`COALESCE(d.news_stream, CASE WHEN d.publisher LIKE 'Gaming ·%' THEN 'gaming' ELSE 'tech' END)='${stream}'`);
  }

  const search = (q.get("q") ?? "").trim().slice(0, 80);
  if (q.get("picks") === "1") clauses.push("d.editors_pick=1");
  const extra: unknown[] = [];
  if (search) {
    clauses.push("(d.title LIKE ?7 ESCAPE '\\' OR d.publisher LIKE ?7 ESCAPE '\\' OR d.software_category LIKE ?7 ESCAPE '\\' OR d.licence LIKE ?7 ESCAPE '\\')");
    extra.push(`%${search.replace(/[\\%_]/g, "\\$&")}%`);
  }

  const orderBy = status === "expiring"
    ? "ends_at ASC"
    : section === "news"
      ? "COALESCE(published_at, starts_at, first_seen_at) DESC, rank_score DESC"
      : "first_seen_at DESC";

  const stmt = env.DB.prepare(
    `SELECT d.*,
         (SELECT COUNT(*) FROM discover_items x WHERE x.id<>d.id AND x.canonical_url=d.canonical_url)
         +
         (SELECT COUNT(*) FROM discover_items x WHERE x.id<>d.id AND lower(x.title)=lower(d.title) AND x.canonical_url<>d.canonical_url)
         AS duplicates
       FROM discover_items d WHERE ${clauses.join(" AND ")} ORDER BY ${orderBy} LIMIT 100`,
  );
  const base: unknown[] = status === "expiring" ? [...liveArgs(now), now] : [now, status];
  const args = extra.length ? [...base, ...Array(6 - base.length).fill(null), ...extra] : base;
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

function editable(body: Row): Row {
  const out: Row = {};
  if ("title" in body) { out.title = text(body.title, 140, "Title"); if (!out.title) throw new HttpError(422, "title_required", "A title is required."); }
  if ("summary" in body) out.summary = text(body.summary, 600, "Summary");
  if ("details" in body) out.details = text(body.details, 3000, "Details");
  if ("publisher" in body) out.publisher = text(body.publisher, 80, "Publisher");
  if ("region" in body) out.region = text(body.region, 120, "Region");
  if ("why_useful" in body) out.why_useful = text(body.why_useful, 400, "Why it is useful");
  if ("licence" in body) out.licence = text(body.licence, 80, "Licence");
  if ("software_category" in body) out.software_category = text(body.software_category, 60, "Software category");
  if ("meta_title" in body) out.meta_title = text(body.meta_title, 120, "Meta title");
  if ("meta_description" in body) out.meta_description = text(body.meta_description, 200, "Meta description");
  if ("verification_status" in body) {
    if (!["verified_publisher", "verified_open_source", "unverified_repo", "needs_review", "unverified"].includes(body.verification_status)) {
      throw new HttpError(422, "invalid_field", "Unknown verification status.");
    }
    out.verification_status = body.verification_status;
  }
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
  const row: Row = { id, slug: slugify(f.title, key), dedupe_key: key, source_id: "manual", status: "pending", availability: "unverified", edited: 1, summary_source: "editorial", first_seen_at: now, updated_at: now, ...f };
  const cols = Object.keys(row);
  const inserted = await env.DB.prepare(`INSERT INTO discover_items (${cols.join(",")}) SELECT ${cols.map(() => "?").join(",")} WHERE (SELECT COUNT(*) FROM discover_items WHERE status='pending' AND news_stream IS NULL) < ?`)
    .bind(...Object.values(row), MAX_PENDING).run();
  if (!(inserted.meta.changes ?? 0)) throw new HttpError(429, "discover_queue_full", `Discover is reviewing its maximum of ${MAX_PENDING} submissions. Please try again later.`);
  return json({ ok: true, id }, 201);
}

/** Permanent deletion: safely deletes unshared internal R2 images FIRST, then removes D1 record and analytics rows.
 *  External publisher-hosted image URLs are never touched; shared R2 keys are preserved. */
async function deleteItem(env: Env, id: string): Promise<Response> {
  const old = await env.DB.prepare("SELECT id, r2_image_key FROM discover_items WHERE id=?").bind(id).first<{ id: string; r2_image_key: string | null }>();
  if (!old) return error("Not found", 404);

  const removed = await env.DB.batch([
    env.DB.prepare("DELETE FROM discover_metrics_daily WHERE item_id=?").bind(id),
    env.DB.prepare("DELETE FROM discover_items WHERE id=?").bind(id),
  ]);
  if (!(removed[1]?.meta?.changes ?? 0)) {
    throw new HttpError(409, "item_changed", "This item changed while it was being deleted. Refresh the list and try again.");
  }

  let r2Deleted = false;
  if (old.r2_image_key && env.BUCKET) {
    const shared = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM discover_items WHERE id<>?1 AND r2_image_key=?2",
    ).bind(id, old.r2_image_key).first<{ n: number }>();
    if ((shared?.n ?? 0) === 0 && /^discover\/[a-z0-9_.-]{3,120}$/i.test(old.r2_image_key)) {
      try {
        await deleteObject(env, old.r2_image_key);
        r2Deleted = true;
      } catch (e) {
        console.error("[discover] R2 image delete failed after D1 deletion", old.r2_image_key, e);
        throw new HttpError(502, "r2_delete_failed", "The listing was removed, but its associated image could not be confirmed deleted. Storage cleanup will be retried.");
      }
    }
  }
  return json({ ok: true, deleted: true, r2_deleted: r2Deleted });
}

async function replaceNewsItem(env: Env, old: Row, now: number): Promise<Response> {
  const stream = old.news_stream ?? (/^Gaming\s*·/i.test(String(old.publisher ?? "")) ? "gaming" : "tech");
  const candidate = await env.DB.prepare(
    `SELECT id, title FROM discover_items
      WHERE news_stream=?1 AND status='pending' AND id<>?2 AND starts_at IS NOT NULL AND starts_at>=?3
        AND length(summary)>=?4
      ORDER BY rank_score DESC, starts_at DESC LIMIT 1`,
  ).bind(stream, old.id, now - 48 * 3600, MIN_NEWS_SUMMARY).first<{ id: string; title: string }>();

  const stmts = [
    env.DB.prepare("UPDATE discover_items SET status='unpublished', featured=0, updated_at=?1 WHERE id=?2").bind(now, old.id),
  ];
  if (candidate) {
    stmts.push(
      env.DB.prepare(
        "UPDATE discover_items SET status='published', availability='verified', auto_published=1, is_fallback=0, published_at=?1, last_verified_at=?1, updated_at=?1 WHERE id=?2",
      ).bind(now, candidate.id),
    );
  }
  await env.DB.batch(stmts);
  return json({ ok: true, replaced_with: candidate ? { id: candidate.id, title: candidate.title } : null });
}

async function updateItem(request: Request, env: Env, id: string): Promise<Response> {
  requireJson(request);
  const body = await readJson(request);
  const old = await env.DB.prepare("SELECT * FROM discover_items WHERE id=?").bind(id).first<Row>();
  if (!old) return error("Not found", 404);
  const now = nowSec();
  if (body.action === "replace" && old.offer_type === "news") {
    return replaceNewsItem(env, old, now);
  }
  const f = editable(body);
  const copyChanged = ["title", "summary", "details", "category", "offer_type", "publisher", "region", "why_useful", "licence", "software_category"].some((k) => k in f && f[k] !== old[k]);
  if (copyChanged) {
    f.edited = 1;
    if ("summary" in f && f.summary !== old.summary) f.summary_source = "editorial";
  }
  const action = body.action;
  if (action !== undefined) {
    if (action === "approve") {
      if ((old.status === "pending" && !old.news_stream && old.first_seen_at <= now - PENDING_REVIEW_MAX_AGE_SEC)
        || (old.status === "expired" && !old.published_at)) {
        throw new HttpError(409, "candidate_expired", "This candidate’s 24-hour review window has expired.");
      }
      assertPublishable({ ...old, ...f }, now);
      Object.assign(f, { status: "published", availability: "verified", last_verified_at: now, published_at: old.published_at ?? now });
    } else if (action === "reject") Object.assign(f, { status: "rejected", featured: 0 });
    else if (action === "unpublish") Object.assign(f, { status: "unpublished", featured: 0 });
    else if (action === "verify") Object.assign(f, { availability: "verified", last_verified_at: now });
    else if (action === "unavailable") f.availability = "unavailable";
    else throw new HttpError(422, "invalid_action", "Unknown action.");
  } else if (old.status === "published") {
    const flagsOnly = Object.keys(f).every((k) => k === "featured" || k === "editors_pick");
    if (!flagsOnly) assertPublishable({ ...old, ...f }, now);
  }
  if (f.featured === 1 && (f.status ?? old.status) !== "published") throw new HttpError(422, "publish_first", "Only published items can be featured.");
  f.updated_at = now;
  const cols = Object.keys(f);
  const approvalGuard = action === "approve"
    ? "id=? AND ((status='pending' AND (news_stream IS NOT NULL OR first_seen_at>?)) OR status IN ('rejected','unpublished','published') OR (status='expired' AND published_at IS NOT NULL))"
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
    await env.DB.prepare("UPDATE discover_sources SET manual_at=NULL WHERE id=? AND manual_at=?").bind(source.id, now).run();
    throw new HttpError(409, "source_busy", "This source is already being checked. Try again shortly.");
  }
  return json({ ok: true, result });
}

async function refreshPipelineRoute(env: Env, stream: NewsStream): Promise<Response> {
  const now = nowSec();
  const result = await refreshNewsPipeline(env, stream, now, (u, i) => fetch(u, i), {
    force: true,
    collectSources: true,
  });
  return json({ ok: true, result });
}

async function setPipelineRoute(request: Request, env: Env, stream: NewsStream): Promise<Response> {
  requireJson(request);
  const body = await readJson(request, 1024);
  if (typeof body.paused !== "boolean") throw new HttpError(422, "invalid_field", "Paused must be boolean.");
  const now = nowSec();
  await env.DB.prepare(
    `INSERT INTO discover_pipelines (stream, paused, updated_at) VALUES (?1, ?2, ?3)
     ON CONFLICT(stream) DO UPDATE SET paused=?2, updated_at=?3`,
  ).bind(stream, body.paused ? 1 : 0, now).run();
  return json({ ok: true, stream, paused: body.paused });
}

async function setSource(request: Request, env: Env, id: string): Promise<Response> {
  requireJson(request);
  const body = await readJson(request, 1024);
  if (!sourceById(id) || typeof body.enabled !== "boolean") throw new HttpError(422, "invalid_source", "Unknown source or setting.");
  await env.DB.prepare("INSERT INTO discover_sources (id, enabled) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET enabled=?2").bind(id, body.enabled ? 1 : 0).run();
  return json({ ok: true });
}
