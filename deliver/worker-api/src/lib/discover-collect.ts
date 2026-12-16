// Boztik Discover: scheduled, idempotent collection. Designed for Cloudflare's free-plan limits:
// ONE source per invocation, bounded response sizes, a handful of subrequests and a small number of D1 queries.
import type { Env } from "../types";
import { nowSec } from "./db";
import { Candidate, SOURCES, SourceDef, canonicalUrl, parseEpic, parseFeed, parseSteamApp, parseSteamFreeToPlay, parseSteamDeals, parseSteamSearch, parseGitHubTrending, parseHuggingFaceSpaces, sourceById, sourceUrl } from "./discover-sources";

export const MAX_PENDING = 20;
export const PENDING_REVIEW_MAX_AGE_SEC = 24 * 3600;
export const MANUAL_COOLDOWN_SEC = 10 * 60;
// Editorial news and release announcements leave the public feed after 45 days.
export const EDITORIAL_MAX_AGE_SEC = 45 * 86400;
export const isStaleEditorial = (r: { offer_type: string; source_id: string; published_at: number | null }, now: number): boolean =>
  (r.offer_type === "news" || r.source_id.startsWith("release-")) && (r.published_at ?? 0) < now - EDITORIAL_MAX_AGE_SEC;
// Keep parsing bounded for the Workers Free cron CPU budget (10 ms per invocation).
const MAX_BYTES = 256 * 1024;
const TIMEOUT_MS = 8_000;
// Five detail requests plus the search request keeps a Steam tick to at most six external subrequests.
export const STEAM_VERIFY_LIMIT = 5;
export const COLLECT_LEASE_SEC = 180;
/** Expiry policy for time-limited offers (free to keep, discounts, free trials) that have NO end date.
 *  No end date is ever invented. Instead such an offer is shown only while someone has recently confirmed it:
 *   - from an automated store source: re-confirmed by the collector within 48 hours;
 *   - entered or approved by hand (source "manual"): confirmed (approved or "Verify") within 14 days.
 *  An administrator can keep one live by pressing Verify, or by entering a real end date. Offers WITH an end date follow it. */
export const OPEN_ENDED_TYPES = ["free_to_keep", "discount", "free_trial"] as const;
export const FEED_CONFIRM_SEC = 48 * 3600;
export const MANUAL_CONFIRM_SEC = 14 * 86400;
const OPEN_ENDED_SQL = OPEN_ENDED_TYPES.map((t) => `'${t}'`).join(",");
/** SQL predicate: this row is an open-ended time-limited offer whose confirmation has lapsed. ?a = feed cutoff, ?b = manual cutoff. */
export const lapsedOpenEndedSql = (feedCutoff: string, manualCutoff: string) =>
  `(ends_at IS NULL AND offer_type IN (${OPEN_ENDED_SQL}) AND COALESCE(last_verified_at,0) < CASE WHEN source_id='manual' THEN ${manualCutoff} ELSE ${feedCutoff} END)`;
export const isLapsedOpenEnded = (r: { ends_at: number | null; offer_type: string; source_id: string; last_verified_at: number | null }, now: number): boolean =>
  r.ends_at === null && (OPEN_ENDED_TYPES as readonly string[]).includes(r.offer_type)
  && (r.last_verified_at ?? 0) < now - (r.source_id === "manual" ? MANUAL_CONFIRM_SEC : FEED_CONFIRM_SEC);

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

export async function gather(source: SourceDef, now: number, fetcher: Fetcher, knownApps: ReadonlyMap<string, number | null> = new Map()): Promise<Candidate[]> {
  if (source.kind === "feed") {
    const xml = await fetchText(fetcher, source.url, true);
    if (!/<(rss|feed|rdf:RDF)[\s>]/i.test(xml)) throw new Error("Response is not a feed");
    return parseFeed(xml, source, now);
  }
  const body = parseJson(await fetchText(fetcher, sourceUrl(source, now), false)) as any;
  if (source.kind === "github-trending") {
    if (!Array.isArray(body?.items)) throw new Error("Unexpected GitHub repository search response");
    return parseGitHubTrending(body);
  }
  if (source.kind === "hf-spaces") {
    if (!Array.isArray(body)) throw new Error("Unexpected Hugging Face Spaces response");
    return parseHuggingFaceSpaces(body);
  }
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
  // Apps we already list are verified first, so a long search result can never push a live giveaway out of its re-check.
  const hits = parseSteamSearch(body).sort((a, b) => {
    const aSeen = knownApps.get(a.appId), bSeen = knownApps.get(b.appId);
    // Re-check already-listed promotions first, oldest verification first, so a long search result cannot starve later apps.
    if (aSeen !== undefined && bSeen !== undefined) return (aSeen ?? 0) - (bSeen ?? 0);
    if (aSeen !== undefined) return -1;
    if (bSeen !== undefined) return 1;
    return 0;
  }).slice(0, STEAM_VERIFY_LIMIT);
  let failures = 0, lastError = "";
  for (const hit of hits) {
    // One failing appdetails call must not discard the apps that did verify.
    try {
      const detail = parseJson(await fetchText(fetcher, `https://store.steampowered.com/api/appdetails?appids=${hit.appId}&cc=za&l=english&filters=basic,price_overview`, false));
      const candidate = source.kind === "steam-free-play" ? parseSteamFreeToPlay(detail, hit.appId) : parseSteamApp(detail, hit.appId);
      if (candidate) found.push(candidate);
    } catch (e) { failures += 1; lastError = e instanceof Error ? e.message : String(e); }
  }
  if (hits.length > 0 && failures === hits.length) throw new Error(`Steam verification failed for every app (${lastError})`.slice(0, 200));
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
/** Steam gives no promotion id or window, so identity is inferred from sightings. An app seen again within this gap of its last
 *  sighting is the SAME promotion (a repeated feed entry, or a collector outage): it updates the existing item. An app that has been
 *  absent longer than this and then returns is a NEW promotion and becomes a new item under `steam-free:<app>:<first-seen time>`, so a
 *  future giveaway is never suppressed by an old one. An administrator's reject/unpublish applies to the promotion they decided on. */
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

export async function storeCandidates(env: Env, source: SourceDef, foundRaw: Candidate[], now: number): Promise<number> {
  const found = source.kind === "steam-free" ? await resolveSteamPromotions(env, foundRaw, now) : foundRaw;
  // Expiry is owned by runDiscoverTick's housekeeping pass. Do not repeat the same
  // table-wide UPDATE for every source collection (only one source runs per tick).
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
  const insertIndexes: number[] = [];
  for (let i = 0; i < unique.length; i++) {
    const c = unique[i]!, url = canon[i]!;
    if (byKey.has(c.dedupeKey)) {
      // Verification fields always refresh. Facts (price, discount, dates, image) refresh only on items nobody has touched:
      // an item an administrator edited or approved by hand (edited=1 or auto_published=0) keeps what they set, and a
      // source that omits a value never blanks one we already hold.
      writes.push(env.DB.prepare(
        `UPDATE discover_items SET last_verified_at=?1, availability=CASE WHEN availability='unavailable' THEN availability ELSE 'verified' END,
           price_minor=CASE WHEN edited=1 OR auto_published=0 THEN price_minor ELSE COALESCE(?2, price_minor) END,
           original_minor=CASE WHEN edited=1 OR auto_published=0 THEN original_minor ELSE COALESCE(?3, original_minor) END,
           currency=CASE WHEN edited=1 OR auto_published=0 THEN currency ELSE COALESCE(?4, currency) END,
           discount_percent=CASE WHEN edited=1 OR auto_published=0 THEN discount_percent ELSE COALESCE(?5, discount_percent) END,
           starts_at=CASE WHEN edited=1 OR auto_published=0 THEN starts_at ELSE COALESCE(?6, starts_at) END,
           ends_at=CASE WHEN edited=1 OR auto_published=0 THEN ends_at ELSE COALESCE(?7, ends_at) END,
           image_url=CASE WHEN edited=1 OR auto_published=0 THEN image_url WHEN ?8<>'' THEN ?8 ELSE image_url END,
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
    insertIndexes.push(writes.length);
    writes.push(env.DB.prepare(
      `INSERT OR IGNORE INTO discover_items (id, slug, dedupe_key, source_id, source_url, canonical_url, title, summary, source_excerpt, category, offer_type,
         publisher, price_minor, original_minor, currency, discount_percent, region, image_url, starts_at, ends_at, status, availability, auto_published,
         first_seen_at, last_verified_at, published_at, updated_at)
       SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,'verified',?22,?23,?23,?24,?23
       WHERE ?21='published' OR (SELECT COUNT(*) FROM discover_items WHERE status='pending') < ?25`,
    ).bind(newItemId(), slugify(c.title, c.dedupeKey), c.dedupeKey, source.id, c.url, url, c.title, c.summary, c.excerpt, c.category, c.offerType,
      c.publisher, c.priceMinor, c.originalMinor, c.currency, c.discountPercent, c.region, c.imageUrl, c.startsAt, c.endsAt,
      publish ? "published" : "pending", publish ? 1 : 0, now, publish ? now : null, MAX_PENDING));
  }
  const results = writes.length ? await env.DB.batch(writes) : [];
  return insertIndexes.reduce((total, index) => total + Number(results[index]?.meta?.changes ?? 0), 0);
}

export interface CollectResult { source: string; ok: boolean; seen: number; added: number; error?: string; skipped?: boolean }

export async function collectSource(env: Env, source: SourceDef, now = nowSec(), fetcher: Fetcher = (u, i) => fetch(u, i)): Promise<CollectResult> {
  try {
    // Claim the slot BEFORE any outbound work: if this invocation is killed (CPU or memory) the source is still pushed back an hour
    // instead of being retried on every tick and starving the others.
    const claim = await env.DB.prepare(
      `INSERT INTO discover_sources (id,last_attempt_at,next_due_at,lease_until) VALUES (?1,?2,?2+3600,?2+?3)
       ON CONFLICT(id) DO UPDATE SET last_attempt_at=?2,next_due_at=?2+3600,lease_until=?2+?3
       WHERE lease_until IS NULL OR lease_until<=?2`,
    ).bind(source.id, now, COLLECT_LEASE_SEC).run();
    if ((claim.meta.changes ?? 0) === 0) {
      return { source: source.id, ok: true, seen: 0, added: 0, skipped: true };
    }
    const known = new Map<string, number | null>();
    if (source.kind === "steam-free") {
      // Bound the read and prioritise promotions that have gone longest without verification.
      // Strip the optional promotion-window suffix so a returning giveaway is still recognised by app id.
      const rows = (await env.DB.prepare(
        "SELECT dedupe_key, last_verified_at FROM discover_items WHERE source_id=? AND status='published' ORDER BY last_verified_at ASC LIMIT 500",
      ).bind(source.id).all<{ dedupe_key: string; last_verified_at: number | null }>()).results ?? [];
      for (const r of rows) {
        const appId = /^steam-free:(\d+)/.exec(r.dedupe_key)?.[1];
        if (appId && !known.has(appId)) known.set(appId, r.last_verified_at);
      }
    }
    const found = await gather(source, now, fetcher, known);
    const added = await storeCandidates(env, source, found, now);
    await env.DB.prepare(
      `INSERT INTO discover_sources (id,last_attempt_at,last_success_at,last_error,consecutive_failures,last_seen_count,last_new_count,next_due_at)
       VALUES (?1,?2,?2,'',0,?3,?4,?5)
       ON CONFLICT(id) DO UPDATE SET last_attempt_at=?2,last_success_at=?2,last_error='',consecutive_failures=0,last_seen_count=?3,last_new_count=?4,next_due_at=?5,lease_until=NULL`,
    ).bind(source.id, now, found.length, added, now + source.intervalSec).run();
    return { source: source.id, ok: true, seen: found.length, added };
  } catch (e) {
    const message = (e instanceof Error ? e.message : String(e)).slice(0, 200);
    // Exponential back-off (1h, 2h, 4h ... capped at 24h) so a broken or rate-limiting source is left alone.
    await env.DB.prepare(
      `INSERT INTO discover_sources (id,last_attempt_at,last_error,consecutive_failures,next_due_at) VALUES (?1,?2,?3,1,?2+3600)
       ON CONFLICT(id) DO UPDATE SET last_attempt_at=?2,last_error=?3,consecutive_failures=consecutive_failures+1,
         next_due_at=?2+MIN(86400, 3600 * (1 << MIN(consecutive_failures, 5))),lease_until=NULL`,
    ).bind(source.id, now, message).run();
    return { source: source.id, ok: false, seen: 0, added: 0, error: message };
  }
}

/** Expire every unapproved submission 24 hours after it first entered the review queue. Keep the record for audit/history. */
export async function expirePendingDiscoverItems(env: Env, now = nowSec()): Promise<number> {
  const result = await env.DB.prepare(
    "UPDATE discover_items SET status='expired', updated_at=?1 WHERE status='pending' AND published_at IS NULL AND (first_seen_at<=?2 OR (ends_at IS NOT NULL AND ends_at<=?1))",
  ).bind(now, now - PENDING_REVIEW_MAX_AGE_SEC).run();
  return result.meta.changes ?? 0;
}

/** Expiry and housekeeping. Public queries also filter on ends_at, so a missed run can never show a finished offer. */
export async function expireAndPrune(env: Env, now = nowSec()): Promise<void> {
  await expirePendingDiscoverItems(env, now);
  await env.DB.batch([
    env.DB.prepare("UPDATE discover_items SET status='expired', updated_at=?1 WHERE status='published' AND ends_at IS NOT NULL AND ends_at<=?1").bind(now),
    // Open-ended time-limited offers lapse when nobody has re-confirmed them (see the policy above). No end date is invented.
    env.DB.prepare(`UPDATE discover_items SET status='expired', updated_at=?1 WHERE status='published' AND ${lapsedOpenEndedSql("?2", "?3")}`)
      .bind(now, now - FEED_CONFIRM_SEC, now - MANUAL_CONFIRM_SEC),
    // Editorial news and software-release announcements leave the public feed after 45 days.
    // Their detail pages then report "ended"; old editorial records are removed after a further 180 days.
    env.DB.prepare("UPDATE discover_items SET status='expired', updated_at=?1 WHERE status='published' AND (offer_type='news' OR source_id LIKE 'release-%') AND COALESCE(published_at,0)<?2").bind(now, now - EDITORIAL_MAX_AGE_SEC),
    // Remove per-item analytics before deleting the corresponding old editorial records.
    env.DB.prepare("DELETE FROM discover_metrics_daily WHERE item_id IN (SELECT id FROM discover_items WHERE status='expired' AND (offer_type='news' OR source_id LIKE 'release-%') AND updated_at<?1 ORDER BY updated_at ASC LIMIT 100)").bind(now - 180 * 86400),
    env.DB.prepare("DELETE FROM discover_items WHERE id IN (SELECT id FROM discover_items WHERE status='expired' AND (offer_type='news' OR source_id LIKE 'release-%') AND updated_at<?1 ORDER BY updated_at ASC LIMIT 100)").bind(now - 180 * 86400),
    // Expired feed offers are retained for 90 days for admin review, then removed in bounded batches.
    // Hand-entered and copy-edited records are protected; approval alone does not make a stale offer permanent.
    env.DB.prepare("DELETE FROM discover_metrics_daily WHERE item_id IN (SELECT id FROM discover_items WHERE status='expired' AND offer_type<>'news' AND source_id NOT LIKE 'release-%' AND source_id<>'manual' AND edited=0 AND updated_at<?1 ORDER BY updated_at ASC LIMIT 100)").bind(now - 90 * 86400),
    env.DB.prepare("DELETE FROM discover_items WHERE id IN (SELECT id FROM discover_items WHERE status='expired' AND offer_type<>'news' AND source_id NOT LIKE 'release-%' AND source_id<>'manual' AND edited=0 AND updated_at<?1 ORDER BY updated_at ASC LIMIT 100)").bind(now - 90 * 86400),
    // All unapproved candidates, including manual and edited submissions, are expired by the 24-hour rule above.
    env.DB.prepare("DELETE FROM discover_items WHERE status='rejected' AND published_at IS NULL AND source_id<>'manual' AND edited=0 AND updated_at<?1").bind(now - 90 * 86400),
    env.DB.prepare("DELETE FROM discover_event_seen WHERE seen_at<?1").bind(now - 2 * 86400),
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
