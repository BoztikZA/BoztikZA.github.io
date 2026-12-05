// Boztik Discover: scheduled, idempotent collection. Designed for Cloudflare's free-plan limits:
// ONE source per invocation, bounded response sizes, a handful of subrequests and a small number of D1 queries.
import type { Env } from "../types";
import { nowSec } from "./db";
import { Candidate, SOURCES, SourceDef, canonicalUrl, parseEpic, parseFeed, parseSteamApp, parseSteamDeals, parseSteamSearch, sourceById } from "./discover-sources";

export const MAX_PENDING = 150;
export const MANUAL_COOLDOWN_SEC = 10 * 60;
const MAX_BYTES = 600 * 1024;
const TIMEOUT_MS = 10_000;
const STEAM_VERIFY_LIMIT = 8;
const USER_AGENT = "BoztikDiscover/1.0 (+https://www.boztik.com/discover/)";

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** Reads at most MAX_BYTES. `truncateOk` is for feeds, where the newest entries come first. */
async function fetchText(fetcher: Fetcher, url: string, truncateOk: boolean): Promise<string> {
  const res = await fetcher(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json, application/rss+xml, application/atom+xml, */*" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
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

export async function gather(source: SourceDef, now: number, fetcher: Fetcher): Promise<Candidate[]> {
  if (source.kind === "feed") {
    const xml = await fetchText(fetcher, source.url, true);
    if (!/<(rss|feed|rdf:RDF)[\s>]/i.test(xml)) throw new Error("Response is not a feed");
    return parseFeed(xml, source, now);
  }
  const body = parseJson(await fetchText(fetcher, source.url, false)) as any;
  if (source.kind === "epic") {
    if (!Array.isArray(body?.data?.Catalog?.searchStore?.elements)) throw new Error("Unexpected Epic response shape");
    return parseEpic(body, now);
  }
  if (source.kind === "steam-deals") {
    if (!Array.isArray(body?.specials?.items)) throw new Error("Unexpected Steam response shape");
    return parseSteamDeals(body, now);
  }
  if (!Array.isArray(body?.items)) throw new Error("Unexpected Steam search shape");
  const found: Candidate[] = [];
  for (const hit of parseSteamSearch(body).slice(0, STEAM_VERIFY_LIMIT)) {
    const detail = parseJson(await fetchText(fetcher, `https://store.steampowered.com/api/appdetails?appids=${hit.appId}&cc=za&l=english&filters=basic,price_overview`, false));
    const candidate = parseSteamApp(detail, hit.appId);
    if (candidate) found.push(candidate);
  }
  return found;
}

export const slugify = (title: string, key: string): string => {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 16777619) >>> 0;
  const base = title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "");
  return `${base || "item"}-${hash.toString(36)}`;
};
export const newItemId = () => `dc-${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;

/** Inserts new candidates and refreshes verification facts on known ones. Administrator copy is never overwritten,
 *  and rejected / unpublished items stay that way however often the source repeats them. */
export async function storeCandidates(env: Env, source: SourceDef, found: Candidate[], now: number): Promise<number> {
  const unique = [...new Map(found.map((c) => [c.dedupeKey, c])).values()].slice(0, 20);
  if (!unique.length) return 0;
  const marks = unique.map(() => "?").join(",");
  const canon = unique.map((c) => canonicalUrl(c.url));
  const existing = (await env.DB.prepare(
    `SELECT dedupe_key, canonical_url, status FROM discover_items WHERE dedupe_key IN (${marks}) OR canonical_url IN (${marks})`,
  ).bind(...unique.map((c) => c.dedupeKey), ...canon).all<{ dedupe_key: string; canonical_url: string; status: string }>()).results ?? [];
  const byKey = new Map(existing.map((r) => [r.dedupe_key, r]));
  // The same page already queued or live under another key (another source, or a rolled-over Steam window) is a duplicate.
  const liveUrls = new Set(existing.filter((r) => r.status === "pending" || r.status === "published").map((r) => r.canonical_url));
  const pending = (await env.DB.prepare("SELECT COUNT(*) AS n FROM discover_items WHERE status='pending'").first<{ n: number }>())?.n ?? 0;
  let room = Math.max(0, MAX_PENDING - pending);
  const writes = [];
  let added = 0;
  for (let i = 0; i < unique.length; i++) {
    const c = unique[i]!, url = canon[i]!;
    if (byKey.has(c.dedupeKey)) {
      writes.push(env.DB.prepare(
        `UPDATE discover_items SET last_verified_at=?1, availability=CASE WHEN availability='unavailable' THEN availability ELSE 'verified' END,
           price_minor=?2, original_minor=?3, currency=?4, discount_percent=?5, starts_at=COALESCE(?6, starts_at), ends_at=?7,
           image_url=CASE WHEN ?8<>'' THEN ?8 ELSE image_url END,
           status=CASE WHEN status='expired' AND auto_published=1 AND (?7 IS NULL OR ?7>?1) THEN 'published' ELSE status END, updated_at=?1
         WHERE dedupe_key=?9`,
      ).bind(now, c.priceMinor, c.originalMinor, c.currency, c.discountPercent, c.startsAt, c.endsAt, c.imageUrl, c.dedupeKey));
      continue;
    }
    // The same page already queued or live from another source is a duplicate.
    if (liveUrls.has(url)) continue;
    const publish = c.autoPublish;
    if (!publish) { if (room <= 0) continue; room -= 1; }
    liveUrls.add(url);
    added += 1;
    writes.push(env.DB.prepare(
      `INSERT OR IGNORE INTO discover_items (id, slug, dedupe_key, source_id, source_url, canonical_url, title, summary, source_excerpt, category, offer_type,
         publisher, price_minor, original_minor, currency, discount_percent, region, image_url, starts_at, ends_at, status, availability, auto_published,
         first_seen_at, last_verified_at, published_at, updated_at)
       VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,'verified',?22,?23,?23,?24,?23)`,
    ).bind(newItemId(), slugify(c.title, c.dedupeKey), c.dedupeKey, source.id, c.url, url, c.title, c.summary, c.excerpt, c.category, c.offerType,
      c.publisher, c.priceMinor, c.originalMinor, c.currency, c.discountPercent, c.region, c.imageUrl, c.startsAt, c.endsAt,
      publish ? "published" : "pending", publish ? 1 : 0, now, publish ? now : null));
  }
  if (writes.length) await env.DB.batch(writes);
  return added;
}

export interface CollectResult { source: string; ok: boolean; seen: number; added: number; error?: string }

export async function collectSource(env: Env, source: SourceDef, now = nowSec(), fetcher: Fetcher = (u, i) => fetch(u, i)): Promise<CollectResult> {
  try {
    const found = await gather(source, now, fetcher);
    const added = await storeCandidates(env, source, found, now);
    await env.DB.prepare(
      `INSERT INTO discover_sources (id,last_attempt_at,last_success_at,last_error,consecutive_failures,last_seen_count,last_new_count,next_due_at)
       VALUES (?1,?2,?2,'',0,?3,?4,?5)
       ON CONFLICT(id) DO UPDATE SET last_attempt_at=?2,last_success_at=?2,last_error='',consecutive_failures=0,last_seen_count=?3,last_new_count=?4,next_due_at=?5`,
    ).bind(source.id, now, found.length, added, now + source.intervalSec).run();
    return { source: source.id, ok: true, seen: found.length, added };
  } catch (e) {
    const message = (e instanceof Error ? e.message : String(e)).slice(0, 200);
    // Exponential back-off (1h, 2h, 4h ... capped at 24h) so a broken or rate-limiting source is left alone.
    await env.DB.prepare(
      `INSERT INTO discover_sources (id,last_attempt_at,last_error,consecutive_failures,next_due_at) VALUES (?1,?2,?3,1,?2+3600)
       ON CONFLICT(id) DO UPDATE SET last_attempt_at=?2,last_error=?3,consecutive_failures=consecutive_failures+1,
         next_due_at=?2+MIN(86400, 3600 * (1 << MIN(consecutive_failures, 5)))`,
    ).bind(source.id, now, message).run();
    return { source: source.id, ok: false, seen: 0, added: 0, error: message };
  }
}

/** Expiry and housekeeping. Public queries also filter on ends_at, so a missed run can never show a finished offer. */
export async function expireAndPrune(env: Env, now = nowSec()): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("UPDATE discover_items SET status='expired', updated_at=?1 WHERE status='published' AND ends_at IS NOT NULL AND ends_at<=?1").bind(now),
    // Steam does not publish an end date for 100% off offers: once it stops listing one for 48 hours, it is over.
    env.DB.prepare("UPDATE discover_items SET status='expired', updated_at=?1 WHERE status='published' AND source_id='steam-free' AND auto_published=1 AND ends_at IS NULL AND last_verified_at<?2").bind(now, now - 48 * 3600),
    // Unreviewed candidates only (never published): drop stale or finished ones so the queue cannot grow without bound.
    env.DB.prepare("DELETE FROM discover_items WHERE status='pending' AND published_at IS NULL AND (first_seen_at<?1 OR (ends_at IS NOT NULL AND ends_at<=?2))").bind(now - 21 * 86400, now),
    env.DB.prepare("DELETE FROM discover_items WHERE status='rejected' AND published_at IS NULL AND updated_at<?1").bind(now - 90 * 86400),
    env.DB.prepare("DELETE FROM discover_metrics_daily WHERE day<?1").bind(new Date((now - 400 * 86400) * 1000).toISOString().slice(0, 10)),
  ]);
}

/** One scheduler tick: housekeeping plus the single most overdue enabled source. */
export async function runDiscoverTick(env: Env, now = nowSec(), fetcher?: Fetcher): Promise<CollectResult | null> {
  await expireAndPrune(env, now);
  const rows = (await env.DB.prepare("SELECT id, next_due_at, enabled FROM discover_sources").all<{ id: string; next_due_at: number; enabled: number }>()).results ?? [];
  const state = new Map(rows.map((r) => [r.id, r]));
  const due = SOURCES.filter((s) => (state.get(s.id)?.enabled ?? 1) === 1 && (state.get(s.id)?.next_due_at ?? 0) <= now)
    .sort((a, b) => (state.get(a.id)?.next_due_at ?? 0) - (state.get(b.id)?.next_due_at ?? 0))[0];
  return due ? collectSource(env, due, now, fetcher) : null;
}

export { sourceById };
