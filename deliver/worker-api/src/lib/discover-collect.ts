// Boztik Discover: scheduled, idempotent collection & automated 24-hour news pipelines.
// Designed for Cloudflare Workers limits: one due source per tick, bounded response sizes,
// failure isolation per source, and atomic safe replacement for Technology & Gaming news.
import type { Env } from "../types";
import { nowSec } from "./db";
import {
  scoreNewsCandidate,
  selectTopNews,
  synthesizeEditorialCopy,
} from "./discover-editorial";
import {
  Candidate,
  NewsStream,
  SOURCES,
  SourceDef,
  canonicalUrl,
  parseEpic,
  parseFeed,
  parseFlathub,
  parseGitHubTrending,
  parseHuggingFaceSpaces,
  parseSteamApp,
  parseSteamDeals,
  parseSteamFreeToPlay,
  parseSteamSearch,
  sourceById,
  sourceUrl,
  sourcesForStream,
  isSafeExternalHostname,
} from "./discover-sources";

export const MAX_PENDING = 20;
export const MAX_DAILY_SOFTWARE_CANDIDATES = 10;
export const NEWS_MAX_PER_STREAM = 10;
export const NEWS_LIFESPAN_SEC = 24 * 3600;
export const NEWS_FALLBACK_MAX_AGE_SEC = 7 * 86400;
export const PENDING_REVIEW_MAX_AGE_SEC = 24 * 3600;
export const MANUAL_COOLDOWN_SEC = 10 * 60;
/** Normal editorial lifespan for automated news (24 hours). Temporary outage fallback caps at 7 days. */
export const EDITORIAL_MAX_AGE_SEC = NEWS_LIFESPAN_SEC;

export const isStaleEditorial = (
  r: { offer_type: string; source_id: string; published_at: number | null; is_fallback?: number | null },
  now: number,
): boolean => {
  if (r.offer_type !== "news") return false;
  const maxAge = r.is_fallback ? NEWS_FALLBACK_MAX_AGE_SEC : NEWS_LIFESPAN_SEC;
  return (r.published_at ?? 0) < now - maxAge;
};

const MAX_BYTES = 256 * 1024;
const TIMEOUT_MS = 8_000;
export const STEAM_VERIFY_LIMIT = 5;
export const COLLECT_LEASE_SEC = 180;
const NEWS_SYNTHESIS_PER_TICK_LIMIT = 4;

export const OPEN_ENDED_TYPES = ["free_to_keep", "discount", "free_trial"] as const;
export const FEED_CONFIRM_SEC = 48 * 3600;
export const MANUAL_CONFIRM_SEC = 14 * 86400;
const OPEN_ENDED_SQL = OPEN_ENDED_TYPES.map((t) => `'${t}'`).join(",");

export const lapsedOpenEndedSql = (feedCutoff: string, manualCutoff: string) =>
  `(ends_at IS NULL AND offer_type IN (${OPEN_ENDED_SQL}) AND COALESCE(last_verified_at,0) < CASE WHEN source_id='manual' THEN ${manualCutoff} ELSE ${feedCutoff} END)`;

export const isLapsedOpenEnded = (
  r: { ends_at: number | null; offer_type: string; source_id: string; last_verified_at: number | null },
  now: number,
): boolean =>
  r.ends_at === null &&
  (OPEN_ENDED_TYPES as readonly string[]).includes(r.offer_type) &&
  (r.last_verified_at ?? 0) < now - (r.source_id === "manual" ? MANUAL_CONFIRM_SEC : FEED_CONFIRM_SEC);

const USER_AGENT = "BoztikDiscover/2.0 (+https://www.boztik.com/discover/)";

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

async function fetchText(fetcher: Fetcher, url: string, truncateOk: boolean): Promise<string> {
  let current = url;
  let res: Response | null = null;
  for (let hop = 0; hop < 4; hop += 1) {
    const u = new URL(current);
    if (u.protocol !== "https:" || !isSafeExternalHostname(u.hostname)) throw new Error("Unsafe source URL");
    res = await fetcher(u.href, {
      redirect: "manual",
      headers: { "User-Agent": USER_AGENT, Accept: "application/json, application/rss+xml, application/atom+xml, */*" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) throw new Error(`HTTP ${res.status}`);
      current = new URL(location, u.href).href;
      continue;
    }
    break;
  }
  if (!res) throw new Error("Source fetch failed");
  if (res.status >= 300 && res.status < 400) throw new Error("Too many source redirects");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (!res.body) return "";
  const reader = res.body.getReader(), decoder = new TextDecoder();
  let text = "", bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    text += decoder.decode(value, { stream: true });
    if (bytes > MAX_BYTES) {
      await reader.cancel();
      if (!truncateOk) throw new Error("Response too large");
      break;
    }
  }
  return text + decoder.decode();
}

const parseJson = (text: string): unknown => {
  try { return JSON.parse(text); } catch { throw new Error("Invalid JSON from source"); }
};

export interface GatherStats {
  candidates: Candidate[];
  seen: number;
  accepted: number;
  rejected: number;
}

export async function gatherWithStats(
  source: SourceDef,
  now: number,
  fetcher: Fetcher,
  knownApps: ReadonlyMap<string, number | null> = new Map(),
): Promise<GatherStats> {
  if (source.kind === "feed") {
    const xml = await fetchText(fetcher, source.url, true);
    if (!/<(rss|feed|rdf:RDF)[\s>]/i.test(xml)) throw new Error("Response is not a feed");
    const rawBlocks = (xml.match(/<(item|entry)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi) ?? []).length;
    const candidates = parseFeed(xml, source, now);
    const seen = Math.max(rawBlocks, candidates.length);
    return { candidates, seen, accepted: candidates.length, rejected: Math.max(0, seen - candidates.length) };
  }
  const body = parseJson(await fetchText(fetcher, sourceUrl(source, now), false)) as any;
  if (source.kind === "github-trending") {
    if (!Array.isArray(body?.items)) throw new Error("Unexpected GitHub repository search response");
    const candidates = parseGitHubTrending(body);
    return { candidates, seen: body.items.length, accepted: candidates.length, rejected: Math.max(0, body.items.length - candidates.length) };
  }
  if (source.kind === "hf-spaces") {
    if (!Array.isArray(body)) throw new Error("Unexpected Hugging Face Spaces response");
    const candidates = parseHuggingFaceSpaces(body);
    return { candidates, seen: body.length, accepted: candidates.length, rejected: Math.max(0, body.length - candidates.length) };
  }
  if (source.kind === "flathub") {
    if (!Array.isArray(body?.hits)) throw new Error("Unexpected Flathub response");
    const candidates = parseFlathub(body, now);
    return { candidates, seen: body.hits.length, accepted: candidates.length, rejected: Math.max(0, body.hits.length - candidates.length) };
  }
  if (source.kind === "epic") {
    const els = body?.data?.Catalog?.searchStore?.elements;
    if (!Array.isArray(els)) throw new Error("Unexpected Epic response shape");
    const candidates = parseEpic(body, now);
    return { candidates, seen: els.length, accepted: candidates.length, rejected: Math.max(0, els.length - candidates.length) };
  }
  if (source.kind === "steam-deals") {
    const specials = body?.specials?.items;
    if (!Array.isArray(specials)) throw new Error("Unexpected Steam response shape");
    const candidates = parseSteamDeals(body, now);
    return { candidates, seen: specials.length, accepted: candidates.length, rejected: Math.max(0, specials.length - candidates.length) };
  }
  if (!Array.isArray(body?.items)) throw new Error("Unexpected Steam search shape");
  const found: Candidate[] = [];
  const hits = parseSteamSearch(body).sort((a, b) => {
    const aSeen = knownApps.get(a.appId), bSeen = knownApps.get(b.appId);
    if (aSeen !== undefined && bSeen !== undefined) return (aSeen ?? 0) - (bSeen ?? 0);
    if (aSeen !== undefined) return -1;
    if (bSeen !== undefined) return 1;
    return 0;
  }).slice(0, STEAM_VERIFY_LIMIT);
  let failures = 0, lastError = "";
  for (const hit of hits) {
    try {
      const detail = parseJson(await fetchText(fetcher, `https://store.steampowered.com/api/appdetails?appids=${hit.appId}&cc=za&l=english&filters=basic,price_overview`, false));
      const candidate = source.kind === "steam-free-play" ? parseSteamFreeToPlay(detail, hit.appId) : parseSteamApp(detail, hit.appId);
      if (candidate) found.push(candidate);
    } catch (e) { failures += 1; lastError = e instanceof Error ? e.message : String(e); }
  }
  if (hits.length > 0 && failures === hits.length) throw new Error(`Steam verification failed for every app (${lastError})`.slice(0, 200));
  return { candidates: found, seen: hits.length, accepted: found.length, rejected: Math.max(0, hits.length - found.length) };
}

export async function gather(
  source: SourceDef,
  now: number,
  fetcher: Fetcher,
  knownApps: ReadonlyMap<string, number | null> = new Map(),
): Promise<Candidate[]> {
  return (await gatherWithStats(source, now, fetcher, knownApps)).candidates;
}

export const slugify = (title: string, key: string): string => {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 16777619) >>> 0;
  const base = title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "");
  return `${base || "item"}-${hash.toString(36)}`;
};
export const newItemId = () => `dc-${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;

export const STEAM_NEW_PROMOTION_GAP_SEC = 7 * 86400;

async function resolveSteamPromotions(env: Env, found: Candidate[], now: number): Promise<Candidate[]> {
  const bases = found.filter((c) => /^steam-free:\d+$/.test(c.dedupeKey));
  if (!bases.length) return found;
  const rows = (await env.DB.prepare(
    "SELECT dedupe_key, last_verified_at, first_seen_at FROM discover_items WHERE source_id='steam-free' ORDER BY first_seen_at DESC LIMIT 500",
  ).all<{ dedupe_key: string; last_verified_at: number | null; first_seen_at: number }>()).results ?? [];
  const newest = new Map<string, { key: string; seen: number }>();
  for (const r of rows) {
    const base = /^(steam-free:\d+)/.exec(r.dedupe_key)?.[1];
    if (base && !newest.has(base)) newest.set(base, { key: r.dedupe_key, seen: r.last_verified_at ?? r.first_seen_at });
  }
  return found.map((c) => {
    if (!/^steam-free:\d+$/.test(c.dedupeKey)) return c;
    const prev = newest.get(c.dedupeKey);
    if (!prev) return c;
    return now - prev.seen < STEAM_NEW_PROMOTION_GAP_SEC ? { ...c, dedupeKey: prev.key } : { ...c, dedupeKey: `${c.dedupeKey}:${now}` };
  });
}

const isSoftwareSource = (s: SourceDef) =>
  s.category === "useful-software" || s.category === "free-finds" || s.category === "software-deals";

/** Enriches fresh news candidates with original Boztik editorial copy & ranking score before persistence. */
async function prepareNewsCandidates(
  env: Env,
  source: SourceDef,
  found: Candidate[],
  now: number,
  fetcher?: Fetcher,
): Promise<{ ready: Candidate[]; rejected: number }> {
  const stream = source.newsStream;
  if (!stream) return { ready: found, rejected: 0 };

  const scored: Array<Candidate & { score: number }> = [];
  let rejected = 0;
  for (const c of found) {
    const score = scoreNewsCandidate({
      dedupeKey: c.dedupeKey,
      url: c.url,
      title: c.title,
      publisher: c.publisher,
      sourceId: source.id,
      newsStream: stream,
      excerpt: c.excerpt,
      feedContent: c.feedContent,
      imageUrl: c.imageUrl,
      startsAt: c.startsAt,
      tier: source.tier,
    }, now);
    if (score < 0) { rejected += 1; continue; }
    scored.push({ ...c, score, rankScore: score });
  }

  scored.sort((a, b) => b.score - a.score);
  if (!scored.length) return { ready: [], rejected };

  // Check which dedupe keys already exist so we do not re-fetch article pages for already-synthesized stories.
  const keys = scored.map((c) => c.dedupeKey);
  const marks = keys.map(() => "?").join(",");
  const existing = (await env.DB.prepare(
    `SELECT dedupe_key FROM discover_items WHERE dedupe_key IN (${marks})`,
  ).bind(...keys).all<{ dedupe_key: string }>()).results ?? [];
  const knownKeys = new Set(existing.map((r) => r.dedupe_key));

  const ready: Candidate[] = [];
  let fetched = 0;
  for (const c of scored) {
    if (knownKeys.has(c.dedupeKey)) {
      ready.push(c);
      continue;
    }
    const allowFetch = fetcher && fetched < NEWS_SYNTHESIS_PER_TICK_LIMIT;
    if (allowFetch) fetched += 1;
    const editorial = await synthesizeEditorialCopy({
      url: c.url,
      title: c.title,
      publisher: c.publisher,
      sourceId: source.id,
      newsStream: stream,
      excerpt: c.excerpt,
      feedContent: c.feedContent,
      imageUrl: c.imageUrl,
      startsAt: c.startsAt,
      tier: source.tier,
    }, allowFetch ? fetcher : undefined);

    ready.push({
      ...c,
      summary: editorial.summary,
      imageUrl: editorial.imageUrl || c.imageUrl,
      metaTitle: editorial.metaTitle,
      metaDescription: editorial.metaDescription,
      summarySource: editorial.summarySource,
      // Store compact editorial context in `whyUseful` / `details` without storing full third-party body.
      whyUseful: editorial.details,
      rankScore: c.score + (editorial.summarySource === "article_extract" ? 5 : 0),
    });
  }
  return { ready, rejected };
}

export async function storeCandidates(
  env: Env,
  source: SourceDef,
  foundRaw: Candidate[],
  now: number,
  fetcher?: Fetcher,
): Promise<number> {
  let found = source.kind === "steam-free" ? await resolveSteamPromotions(env, foundRaw, now) : foundRaw;
  if (source.newsStream) {
    found = (await prepareNewsCandidates(env, source, found, now, fetcher)).ready;
  }

  const unique = [...new Map(found.map((c) => [c.dedupeKey, c])).values()].slice(0, 20);
  if (!unique.length) return 0;
  const marks = unique.map(() => "?").join(",");
  const canon = unique.map((c) => canonicalUrl(c.url));
  const existing = (await env.DB.prepare(
    `SELECT dedupe_key, canonical_url, status FROM discover_items WHERE dedupe_key IN (${marks}) OR canonical_url IN (${marks})`,
  ).bind(...unique.map((c) => c.dedupeKey), ...canon).all<{ dedupe_key: string; canonical_url: string; status: string }>()).results ?? [];
  const byKey = new Map(existing.map((r) => [r.dedupe_key, r]));
  const liveUrls = new Set(existing.filter((r) => r.status === "pending" || r.status === "published" || r.status === "rejected" || r.status === "unpublished").map((r) => r.canonical_url));

  const isNews = Boolean(source.newsStream);
  const isSoft = !isNews && isSoftwareSource(source);

  let room = Infinity;
  if (!isNews) {
    const pending = (await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM discover_items WHERE status='pending' AND news_stream IS NULL",
    ).first<{ n: number }>())?.n ?? 0;
    room = Math.max(0, MAX_PENDING - pending);
    if (isSoft) {
      const dailySoftware = (await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM discover_items WHERE status='pending' AND news_stream IS NULL AND category IN ('useful-software','free-finds','software-deals') AND first_seen_at>=?1",
      ).bind(now - 86400).first<{ n: number }>())?.n ?? 0;
      room = Math.min(room, Math.max(0, MAX_DAILY_SOFTWARE_CANDIDATES - dailySoftware));
    }
  }

  // Sort software candidates by rankScore so the strongest up to 10 fill the daily slots first.
  const ordered = isSoft
    ? [...unique].sort((a, b) => (b.rankScore ?? 0) - (a.rankScore ?? 0))
    : unique;

  const writes = [];
  const insertIndexes: number[] = [];
  for (let i = 0; i < ordered.length; i++) {
    const c = ordered[i]!, url = canonicalUrl(c.url);
    if (byKey.has(c.dedupeKey)) {
      writes.push(env.DB.prepare(
        `UPDATE discover_items SET last_verified_at=?1, availability=CASE WHEN availability='unavailable' THEN availability ELSE 'verified' END,
           price_minor=CASE WHEN edited=1 OR auto_published=0 THEN price_minor ELSE COALESCE(?2, price_minor) END,
           original_minor=CASE WHEN edited=1 OR auto_published=0 THEN original_minor ELSE COALESCE(?3, original_minor) END,
           currency=CASE WHEN edited=1 OR auto_published=0 THEN currency ELSE COALESCE(?4, currency) END,
           discount_percent=CASE WHEN edited=1 OR auto_published=0 THEN discount_percent ELSE COALESCE(?5, discount_percent) END,
           starts_at=CASE WHEN edited=1 OR auto_published=0 THEN starts_at ELSE COALESCE(?6, starts_at) END,
           ends_at=CASE WHEN edited=1 OR auto_published=0 THEN ends_at ELSE COALESCE(?7, ends_at) END,
           image_url=CASE WHEN edited=1 OR auto_published=0 THEN image_url WHEN ?8<>'' THEN ?8 ELSE image_url END,
           rank_score=CASE WHEN ?10>0 THEN ?10 ELSE rank_score END,
           status=CASE WHEN status='expired' AND auto_published=1 AND news_stream IS NULL AND (?7 IS NULL OR ?7>?1) THEN 'published' ELSE status END, updated_at=?1
         WHERE dedupe_key=?9`,
      ).bind(now, c.priceMinor, c.originalMinor, c.currency, c.discountPercent, c.startsAt, c.endsAt, c.imageUrl, c.dedupeKey, c.rankScore ?? 0));
      continue;
    }
    if (liveUrls.has(url)) continue;
    const publish = !isNews && c.autoPublish;
    if (!isNews && !publish) {
      if (room <= 0) continue;
      room -= 1;
    }
    liveUrls.add(url);
    insertIndexes.push(writes.length);
    const autoFlag = isNews || publish ? 1 : 0;
    const detailsText = isNews ? (c.whyUseful ?? "") : "";
    const whyUsefulText = isNews ? "" : (c.whyUseful ?? "");
    writes.push(env.DB.prepare(
      `INSERT OR IGNORE INTO discover_items (id, slug, dedupe_key, source_id, source_url, canonical_url, title, summary, details, source_excerpt, category, offer_type,
         publisher, price_minor, original_minor, currency, discount_percent, region, image_url, starts_at, ends_at, status, availability, auto_published,
         first_seen_at, last_verified_at, published_at, updated_at,
         news_stream, meta_title, meta_description, summary_source, why_useful, licence, software_category, verification_status, rank_score)
       SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,'verified',?23,?24,?24,?25,?24,
         ?26,?27,?28,?29,?30,?31,?32,?33,?34
       WHERE ?26 IS NOT NULL OR ?22='published' OR (SELECT COUNT(*) FROM discover_items WHERE status='pending' AND news_stream IS NULL) < ?35`,
    ).bind(
      newItemId(), slugify(c.title, c.dedupeKey), c.dedupeKey, source.id, c.url, url, c.title, c.summary, detailsText, c.excerpt,
      c.category, c.offerType, c.publisher, c.priceMinor, c.originalMinor, c.currency, c.discountPercent, c.region, c.imageUrl,
      c.startsAt, c.endsAt, publish ? "published" : "pending", autoFlag, now, publish ? now : null,
      c.newsStream ?? null, c.metaTitle ?? "", c.metaDescription ?? "", c.summarySource ?? "",
      whyUsefulText, c.licence ?? "", c.softwareCategory ?? "", c.verificationStatus ?? "unverified", c.rankScore ?? 0,
      MAX_PENDING,
    ));
  }
  const results = writes.length ? await env.DB.batch(writes) : [];
  return insertIndexes.reduce((total, index) => total + Number(results[index]?.meta?.changes ?? 0), 0);
}

export interface CollectResult {
  source: string;
  ok: boolean;
  seen: number;
  accepted: number;
  rejected: number;
  added: number;
  error?: string;
  skipped?: boolean;
}

export async function collectSource(
  env: Env,
  source: SourceDef,
  now = nowSec(),
  fetcher: Fetcher = (u, i) => fetch(u, i),
): Promise<CollectResult> {
  try {
    const claim = await env.DB.prepare(
      `INSERT INTO discover_sources (id,last_attempt_at,next_due_at,lease_until) VALUES (?1,?2,?2+3600,?2+?3)
       ON CONFLICT(id) DO UPDATE SET last_attempt_at=?2,next_due_at=?2+3600,lease_until=?2+?3
       WHERE lease_until IS NULL OR lease_until<=?2`,
    ).bind(source.id, now, COLLECT_LEASE_SEC).run();
    if ((claim.meta.changes ?? 0) === 0) {
      return { source: source.id, ok: true, seen: 0, accepted: 0, rejected: 0, added: 0, skipped: true };
    }
    const known = new Map<string, number | null>();
    if (source.kind === "steam-free") {
      const rows = (await env.DB.prepare(
        "SELECT dedupe_key, last_verified_at FROM discover_items WHERE source_id=? AND status='published' ORDER BY last_verified_at ASC LIMIT 500",
      ).bind(source.id).all<{ dedupe_key: string; last_verified_at: number | null }>()).results ?? [];
      for (const r of rows) {
        const appId = /^steam-free:(\d+)/.exec(r.dedupe_key)?.[1];
        if (appId && !known.has(appId)) known.set(appId, r.last_verified_at);
      }
    }
    const gathered = await gatherWithStats(source, now, fetcher, known);
    const added = await storeCandidates(env, source, gathered.candidates, now, fetcher);
    await env.DB.prepare(
      `INSERT INTO discover_sources (id,last_attempt_at,last_success_at,last_error,consecutive_failures,last_seen_count,last_accepted_count,last_rejected_count,last_new_count,next_due_at)
       VALUES (?1,?2,?2,'',0,?3,?4,?5,?6,?7)
       ON CONFLICT(id) DO UPDATE SET last_attempt_at=?2,last_success_at=?2,last_error='',consecutive_failures=0,
         last_seen_count=?3,last_accepted_count=?4,last_rejected_count=?5,last_new_count=?6,next_due_at=?7,lease_until=NULL`,
    ).bind(source.id, now, gathered.seen, gathered.accepted, gathered.rejected, added, now + source.intervalSec).run();
    return {
      source: source.id,
      ok: true,
      seen: gathered.seen,
      accepted: gathered.accepted,
      rejected: gathered.rejected,
      added,
    };
  } catch (e) {
    const message = (e instanceof Error ? e.message : String(e)).slice(0, 200);
    await env.DB.prepare(
      `INSERT INTO discover_sources (id,last_attempt_at,last_error,consecutive_failures,last_seen_count,last_accepted_count,last_rejected_count,next_due_at) VALUES (?1,?2,?3,1,0,0,0,?2+3600)
       ON CONFLICT(id) DO UPDATE SET last_attempt_at=?2,last_error=?3,consecutive_failures=consecutive_failures+1,
         last_seen_count=0,last_accepted_count=0,last_rejected_count=0,
         next_due_at=?2+MIN(86400, 3600 * (1 << MIN(consecutive_failures, 5))),lease_until=NULL`,
    ).bind(source.id, now, message).run();
    return { source: source.id, ok: false, seen: 0, accepted: 0, rejected: 0, added: 0, error: message };
  }
}

export interface PipelineRefreshResult {
  stream: NewsStream;
  ok: boolean;
  published: number;
  retired: number;
  fallbackPreserved: boolean;
  error?: string;
  skipped?: boolean;
}

/** Runs the atomic 24-hour replacement cycle for Technology News or Gaming News.
 *  Never deletes existing published articles until a validated replacement set is ready;
 *  on source outage, marks existing articles as temporary fallback and retries next hour. */
export async function refreshNewsPipeline(
  env: Env,
  stream: NewsStream,
  now = nowSec(),
  fetcher: Fetcher = (u, i) => fetch(u, i),
  options: { force?: boolean; collectSources?: boolean } = {},
): Promise<PipelineRefreshResult> {
  const pipe = await env.DB.prepare("SELECT * FROM discover_pipelines WHERE stream=?").bind(stream).first<any>();
  if (pipe?.paused === 1 && !options.force) {
    return { stream, ok: true, published: pipe.published_count ?? 0, retired: 0, fallbackPreserved: !!pipe.fallback_active, skipped: true };
  }

  const streamSources = sourcesForStream(stream);
  const srcStates = (await env.DB.prepare(
    `SELECT id, enabled, consecutive_failures, last_error FROM discover_sources WHERE id IN (${streamSources.map(() => "?").join(",")})`,
  ).bind(...streamSources.map((s) => s.id)).all<{ id: string; enabled: number; consecutive_failures: number; last_error: string }>()).results ?? [];
  const stateMap = new Map(srcStates.map((r) => [r.id, r]));

  if (options.collectSources) {
    const enabledSources = streamSources.filter((s) => (stateMap.get(s.id)?.enabled ?? 1) === 1);
    await Promise.allSettled(enabledSources.map((s) => collectSource(env, s, now, fetcher)));
  }

  // Re-read source states after optional collection.
  const enabledCount = streamSources.filter((s) => (stateMap.get(s.id)?.enabled ?? 1) === 1).length;
  const latestStates = (await env.DB.prepare(
    `SELECT id, enabled, consecutive_failures, last_error FROM discover_sources WHERE id IN (${streamSources.map(() => "?").join(",")})`,
  ).bind(...streamSources.map((s) => s.id)).all<{ id: string; enabled: number; consecutive_failures: number; last_error: string }>()).results ?? [];
  const failing = latestStates.filter((r) => (r.enabled ?? 1) === 1 && r.consecutive_failures > 0);
  const allSourcesFailing = enabledCount > 0 && failing.length >= enabledCount;

  // Exclude articles already published previously, rejected, or unpublished so old articles never repeat endlessly.
  const excludedRows = (await env.DB.prepare(
    "SELECT canonical_url FROM discover_items WHERE news_stream=?1 AND status IN ('published','expired','rejected','unpublished') ORDER BY updated_at DESC LIMIT 200",
  ).bind(stream).all<{ canonical_url: string }>()).results ?? [];
  const excludeUrls = new Set(excludedRows.map((r) => r.canonical_url));

  const staged = (await env.DB.prepare(
    `SELECT id, dedupe_key, source_url, canonical_url, title, summary, source_excerpt, publisher, source_id, image_url, starts_at, rank_score
       FROM discover_items
      WHERE news_stream=?1 AND status='pending' AND starts_at IS NOT NULL AND starts_at>=?2
      ORDER BY rank_score DESC, starts_at DESC
      LIMIT 60`,
  ).bind(stream, now - 48 * 3600).all<any>()).results ?? [];

  const scored = staged.map((r) => {
    const src = sourceById(r.source_id);
    const score = Number(r.rank_score || 0) || scoreNewsCandidate({
      dedupeKey: r.dedupe_key,
      url: r.source_url,
      title: r.title,
      publisher: r.publisher,
      sourceId: r.source_id,
      newsStream: stream,
      excerpt: r.source_excerpt ?? "",
      imageUrl: r.image_url ?? "",
      startsAt: r.starts_at,
      tier: src?.tier,
    }, now);
    return {
      id: r.id as string,
      dedupeKey: r.dedupe_key as string,
      url: r.source_url as string,
      title: r.title as string,
      publisher: r.publisher as string,
      sourceId: r.source_id as string,
      newsStream: stream,
      excerpt: (r.source_excerpt ?? "") as string,
      summary: (r.summary ?? "") as string,
      imageUrl: (r.image_url ?? "") as string,
      startsAt: r.starts_at as number | null,
      tier: src?.tier,
      score,
    };
  }).filter((c) => c.title && c.summary.length >= 80 && c.summary !== c.excerpt);

  const picked = selectTopNews(scored, excludeUrls, NEWS_MAX_PER_STREAM, 3);

  const currentPublished = (await env.DB.prepare(
    "SELECT id, published_at FROM discover_items WHERE news_stream=?1 AND status='published'",
  ).bind(stream).all<{ id: string; published_at: number | null }>()).results ?? [];

  if (picked.length === 0 || allSourcesFailing) {
    const errMsg = failing.length
      ? `Sources failing (${failing.map((f) => `${f.id}: ${f.last_error || "error"}`).join("; ")})`.slice(0, 200)
      : "No fresh valid news candidates available for replacement.";
    // Preserve previous live articles as temporary fallback (up to 7 days max); expire any that exceeded 7 days.
    const keepIds = currentPublished.filter((r) => (r.published_at ?? 0) >= now - NEWS_FALLBACK_MAX_AGE_SEC).map((r) => r.id);
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE discover_items SET status='expired', is_fallback=0, updated_at=?1 WHERE news_stream=?2 AND status='published' AND COALESCE(published_at,0)<?3",
      ).bind(now, stream, now - NEWS_FALLBACK_MAX_AGE_SEC),
      env.DB.prepare(
        "UPDATE discover_items SET is_fallback=1, updated_at=?1 WHERE news_stream=?2 AND status='published'",
      ).bind(now, stream),
      env.DB.prepare(
        `INSERT INTO discover_pipelines (stream, paused, last_attempt_at, last_success_at, next_refresh_at, last_error, published_count, fallback_active, updated_at)
         VALUES (?1, 0, ?2, NULL, ?3, ?4, ?5, ?6, ?2)
         ON CONFLICT(stream) DO UPDATE SET last_attempt_at=?2, next_refresh_at=?3, last_error=?4, published_count=?5, fallback_active=?6, updated_at=?2`,
      ).bind(stream, now, now + 3600, errMsg, keepIds.length, keepIds.length > 0 ? 1 : 0),
    ]);
    return {
      stream,
      ok: false,
      published: keepIds.length,
      retired: 0,
      fallbackPreserved: keepIds.length > 0,
      error: errMsg,
    };
  }

  // Atomic safe replacement: publish the validated new set AND retire the previous set in one transaction/batch.
  const pickedIds = new Set(picked.map((p) => p.id));
  const retireIds = currentPublished.filter((r) => !pickedIds.has(r.id)).map((r) => r.id);
  const stmts = [
    env.DB.prepare(
      "UPDATE discover_items SET status='expired', is_fallback=0, updated_at=?1 WHERE news_stream=?2 AND status='published'",
    ).bind(now, stream),
    ...picked.map((p) =>
      env.DB.prepare(
        `UPDATE discover_items
            SET status='published', availability='verified', auto_published=1, is_fallback=0,
                published_at=?1, last_verified_at=?1, updated_at=?1
          WHERE id=?2 AND status IN ('pending','unpublished','published')`,
      ).bind(now, p.id),
    ),
    env.DB.prepare(
      `INSERT INTO discover_pipelines (stream, paused, last_attempt_at, last_success_at, next_refresh_at, last_error, published_count, fallback_active, updated_at)
       VALUES (?1, 0, ?2, ?2, ?3, '', ?4, 0, ?2)
       ON CONFLICT(stream) DO UPDATE SET last_attempt_at=?2, last_success_at=?2, next_refresh_at=?3, last_error='', published_count=?4, fallback_active=0, updated_at=?2`,
    ).bind(stream, now, now + NEWS_LIFESPAN_SEC, picked.length),
  ];
  await env.DB.batch(stmts);

  return {
    stream,
    ok: true,
    published: picked.length,
    retired: retireIds.length,
    fallbackPreserved: false,
  };
}

/** Expire every unapproved non-news submission 24 hours after it entered the review queue. Keep record for audit. */
export async function expirePendingDiscoverItems(env: Env, now = nowSec()): Promise<number> {
  const result = await env.DB.prepare(
    "UPDATE discover_items SET status='expired', updated_at=?1 WHERE status='pending' AND news_stream IS NULL AND published_at IS NULL AND (first_seen_at<=?2 OR (ends_at IS NOT NULL AND ends_at<=?1))",
  ).bind(now, now - PENDING_REVIEW_MAX_AGE_SEC).run();
  return result.meta.changes ?? 0;
}

/** Expiry and housekeeping. Public queries also filter on ends_at / 24h lifespan, so a missed run never serves stale data. */
export async function expireAndPrune(env: Env, now = nowSec()): Promise<void> {
  await expirePendingDiscoverItems(env, now);
  await env.DB.batch([
    env.DB.prepare("UPDATE discover_items SET status='expired', updated_at=?1 WHERE status='published' AND ends_at IS NOT NULL AND ends_at<=?1").bind(now),
    env.DB.prepare(`UPDATE discover_items SET status='expired', updated_at=?1 WHERE status='published' AND ${lapsedOpenEndedSql("?2", "?3")}`)
      .bind(now, now - FEED_CONFIRM_SEC, now - MANUAL_CONFIRM_SEC),
    // Automated news expires after 24h (with 2h grace for scheduled replacement unless paused/unreplaced), and fallback caps at 7 days.
    env.DB.prepare(
      `UPDATE discover_items SET status='expired', is_fallback=0, updated_at=?1
        WHERE status='published' AND offer_type='news'
          AND ((is_fallback=0 AND COALESCE(published_at,0)<?2) OR (is_fallback=1 AND COALESCE(published_at,0)<?3))`,
    ).bind(now, now - (NEWS_LIFESPAN_SEC + 2 * 3600), now - NEWS_FALLBACK_MAX_AGE_SEC),
    // Release-note software discoveries follow normal software lifecycle unless unverified/manual.
    // Stale staged news candidates older than 48h are deleted in bounded batches so they do not accumulate.
    env.DB.prepare(
      "DELETE FROM discover_items WHERE id IN (SELECT id FROM discover_items WHERE news_stream IS NOT NULL AND status='pending' AND first_seen_at<?1 ORDER BY first_seen_at ASC LIMIT 100)",
    ).bind(now - 48 * 3600),
    // Expired news records and their analytics are cleaned up after 14 days (retaining 14 days for dedupe & short-term reporting).
    env.DB.prepare("DELETE FROM discover_metrics_daily WHERE item_id IN (SELECT id FROM discover_items WHERE status='expired' AND offer_type='news' AND updated_at<?1 ORDER BY updated_at ASC LIMIT 100)").bind(now - 14 * 86400),
    env.DB.prepare("DELETE FROM discover_items WHERE id IN (SELECT id FROM discover_items WHERE status='expired' AND offer_type='news' AND updated_at<?1 ORDER BY updated_at ASC LIMIT 100)").bind(now - 14 * 86400),
    // Expired feed deals/releases retained 90 days for admin review, then removed in bounded batches (manual & copy-edited preserved).
    env.DB.prepare("DELETE FROM discover_metrics_daily WHERE item_id IN (SELECT id FROM discover_items WHERE status='expired' AND offer_type<>'news' AND source_id<>'manual' AND edited=0 AND r2_image_key IS NULL AND updated_at<?1 ORDER BY updated_at ASC LIMIT 100)").bind(now - 90 * 86400),
    env.DB.prepare("DELETE FROM discover_items WHERE id IN (SELECT id FROM discover_items WHERE status='expired' AND offer_type<>'news' AND source_id<>'manual' AND edited=0 AND r2_image_key IS NULL AND updated_at<?1 ORDER BY updated_at ASC LIMIT 100)").bind(now - 90 * 86400),
    env.DB.prepare("DELETE FROM discover_items WHERE status='rejected' AND published_at IS NULL AND source_id<>'manual' AND edited=0 AND r2_image_key IS NULL AND updated_at<?1").bind(now - 90 * 86400),
    env.DB.prepare("DELETE FROM discover_event_seen WHERE seen_at<?1").bind(now - 2 * 86400),
    env.DB.prepare("DELETE FROM discover_metrics_daily WHERE day<?1").bind(new Date((now - 400 * 86400) * 1000).toISOString().slice(0, 10)),
  ]);
}

/** One scheduler tick: housekeeping, the single most overdue enabled source, plus any due 24h news pipeline refresh. */
export async function runDiscoverTick(env: Env, now = nowSec(), fetcher?: Fetcher): Promise<CollectResult | null> {
  await expireAndPrune(env, now);
  const rows = (await env.DB.prepare("SELECT id, next_due_at, enabled FROM discover_sources").all<{ id: string; next_due_at: number; enabled: number }>()).results ?? [];
  const state = new Map(rows.map((r) => [r.id, r]));
  const due = SOURCES.filter((s) => (state.get(s.id)?.enabled ?? 1) === 1 && (state.get(s.id)?.next_due_at ?? 0) <= now)
    .sort((a, b) => (state.get(a.id)?.next_due_at ?? 0) - (state.get(b.id)?.next_due_at ?? 0))[0];
  const result = due ? await collectSource(env, due, now, fetcher) : null;

  // Trigger at most one due 24-hour news pipeline refresh when its stream has enabled sources.
  for (const stream of ["tech", "gaming"] as const) {
    const streamHasEnabled = sourcesForStream(stream).some((s) => (state.get(s.id)?.enabled ?? 1) === 1);
    if (!streamHasEnabled) continue;
    const pipe = await env.DB.prepare("SELECT paused, next_refresh_at FROM discover_pipelines WHERE stream=?").bind(stream).first<{ paused: number; next_refresh_at: number }>();
    if (pipe?.paused === 1) continue;
    const dueRefresh = (pipe?.next_refresh_at ?? 0) <= now;
    if (dueRefresh && (due?.newsStream === stream || pipe !== null)) {
      await refreshNewsPipeline(env, stream, now, fetcher, { collectSources: false });
      break;
    }
  }
  return result;
}

export { sourceById };
