// Boztik Discover: parsers, collection, expiry, duplicates, failures, publishing rules and admin security.
// Real handlers and real migrations on SQLite; source responses are fixtures (no network).
import assert from "node:assert/strict";
import { SqliteD1 } from "./lib/sqlite-d1.mts";
import { SOURCES, canonicalUrl, parseEpic, parseFeed, parseSteamApp, parseSteamDeals, safeImageUrl, sourceById } from "../src/lib/discover-sources.ts";
import { MAX_PENDING, collectSource, expireAndPrune, runDiscoverTick, storeCandidates } from "../src/lib/discover-collect.ts";
import { handleDiscoverAdmin, handleDiscoverPublic, VERIFY_STALE_SEC } from "../src/routes/discover.ts";
import { sessionTokenHash } from "../src/lib/auth.ts";
import worker from "../src/index.ts";

let passed = 0;
const test = async (name: string, fn: () => unknown) => { await fn(); passed += 1; console.log("  ok ", name); };
const now = Math.floor(Date.now() / 1000);
const iso = (s: number) => new Date(s * 1000).toISOString();
const SALT = "test-salt";

async function makeEnv() {
  const db = new SqliteD1();
  db.raw.prepare("INSERT INTO sessions(token_hash,email,created_at,expires_at) VALUES(?,?,?,?)").run(await sessionTokenHash("admin-token", SALT), "admin@example.test", now, now + 3600);
  return { db, env: { DB: db, AUTH_TOKEN_SALT: SALT, RATE_LIMIT_PUBLIC_PER_MINUTE: "100000", ALLOWED_ORIGINS: "https://www.boztik.com", PUBLIC_ORIGIN: "https://www.boztik.com" } as any };
}
const epicElement = (over: Record<string, any> = {}) => ({
  id: "abc", title: "Sample Game", description: "Store text.", offerMappings: [{ pageSlug: "sample-game" }],
  keyImages: [{ type: "OfferImageWide", url: "https://cdn1.epicgames.com/x.jpg" }],
  price: { totalPrice: { originalPrice: 19900, discountPrice: 0, currencyCode: "ZAR" } },
  promotions: { promotionalOffers: [{ promotionalOffers: [{ startDate: iso(now - 3600), endDate: iso(now + 86400), discountSetting: { discountPercentage: 0 } }] }] },
  ...over,
});
const epicBody = (...elements: any[]) => ({ data: { Catalog: { searchStore: { elements } } } });
const fetcherFor = (body: unknown, status = 200) => async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
const admin = (env: any, method: string, path: string, body?: unknown, token = "admin-token") =>
  handleDiscoverAdmin(new Request("https://worker.test/api/admin/discover/" + path, {
    method, headers: { ...(token ? { Authorization: "Bearer " + token } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }), path.split("?")[0]!, env);
const pub = (env: any, path = "", init?: RequestInit) => handleDiscoverPublic(new Request("https://worker.test/api/public/discover/" + path, init), path, env);
const items = async (env: any) => ((await (await pub(env)).json()) as any).items as any[];

console.log("\nBoztik Discover");

await test("Epic: only paid titles at 100% off inside a valid window are free to keep", () => {
  const upcoming = epicElement({ id: "up", price: { totalPrice: { originalPrice: 100, discountPrice: 100, currencyCode: "ZAR" } }, promotions: { upcomingPromotionalOffers: [{ promotionalOffers: [{ startDate: iso(now + 86400), endDate: iso(now + 172800), discountSetting: { discountPercentage: 0 } }] }] } });
  const discountOnly = epicElement({ id: "d", promotions: { promotionalOffers: [{ promotionalOffers: [{ startDate: iso(now - 10), endDate: iso(now + 10000), discountSetting: { discountPercentage: 20 } }] }] } });
  const f2p = epicElement({ id: "f", price: { totalPrice: { originalPrice: 0, discountPrice: 0, currencyCode: "ZAR" } } });
  const ended = epicElement({ id: "e", promotions: { promotionalOffers: [{ promotionalOffers: [{ startDate: iso(now - 999), endDate: iso(now - 1), discountSetting: { discountPercentage: 0 } }] }] } });
  const inconsistent = epicElement({ id: "i", price: { totalPrice: { originalPrice: 100, discountPrice: 100, currencyCode: "ZAR" } } });
  const out = parseEpic(epicBody(epicElement(), upcoming, discountOnly, f2p, ended, inconsistent, null), now);
  assert.equal(out.length, 2);
  assert.equal(out[0]!.offerType, "free_to_keep");
  assert.equal(out[0]!.url, "https://store.epicgames.com/en-US/p/sample-game");
  assert.equal(out[0]!.currency, "ZAR");
  assert.ok(out[1]!.startsAt! > now);
});

await test("Steam: a 100% discount on a real price is a giveaway; free-to-play and add-ons are treated differently", () => {
  const app = (type: string, price: unknown) => ({ "10": { success: true, data: { type, name: "Thing", price_overview: price } } });
  assert.equal(parseSteamApp(app("game", { currency: "ZAR", initial: 100, discount_percent: 100 }), "10")!.autoPublish, true);
  assert.equal(parseSteamApp(app("dlc", { currency: "ZAR", initial: 100, discount_percent: 100 }), "10")!.autoPublish, false);
  assert.equal(parseSteamApp(app("game", undefined), "10"), null);
  assert.equal(parseSteamApp(app("game", { initial: 100, discount_percent: 90 }), "10"), null);
  const deals = parseSteamDeals({ specials: { items: [
    { id: 1, name: "Deal", final_price: 100, original_price: 400, discount_percent: 75, currency: "ZAR", discount_expiration: now + 1000 },
    { id: 2, name: "Small", final_price: 90, original_price: 100, discount_percent: 10 },
    { id: 3, name: "Over", final_price: 1, original_price: 100, discount_percent: 99, discount_expiration: now - 5 },
  ] } }, now);
  assert.deepEqual(deals.map((d) => [d.title, d.autoPublish]), [["Deal", false]]);
});

await test("feeds: RSS and Atom headlines only; markup stripped, unsafe links and stale entries dropped; nothing auto-publishes", () => {
  const rss = `<rss><channel><item><title><![CDATA[Patch <b>now</b> &amp; stay safe]]></title><link>https://www.example.com/a/?utm_source=rss</link><pubDate>${new Date(now * 1000).toUTCString()}</pubDate><description>&lt;script&gt;alert(1)&lt;/script&gt; text</description></item>
    <item><title>Bad</title><link>javascript:alert(1)</link></item><item><title>Old</title><link>https://example.com/old</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate></item></channel></rss>`;
  const out = parseFeed(rss, sourceById("news-bleeping")!, now);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.title, "Patch now & stay safe");
  assert.ok(!/[<>]/.test(out[0]!.excerpt));
  assert.equal(out[0]!.autoPublish, false);
  const atom = `<feed><entry><title>2.0.0</title><link rel="alternate" href="https://github.com/o/r/releases/tag/2.0.0"/><updated>${iso(now)}</updated></entry><entry><title>2.1.0-rc1</title><link href="https://github.com/o/r/releases/tag/rc"/></entry></feed>`;
  assert.deepEqual(parseFeed(atom, sourceById("release-obs")!, now).map((c) => c.title), ["OBS Project release: 2.0.0"]);
});

await test("URLs: canonical form removes tracking; only store CDN images are accepted", () => {
  assert.equal(canonicalUrl("https://WWW.Example.com/p/?utm_medium=x&b=2&a=1#h"), "https://example.com/p?a=1&b=2");
  assert.equal(canonicalUrl("http://example.com"), "");
  assert.equal(safeImageUrl("https://evil.example/x.png"), "");
  assert.equal(safeImageUrl("https://epicgames.com.evil.example/x.png"), "");
  assert.ok(safeImageUrl("https://shared.fastly.steamstatic.com/a.jpg"));
});

await test("collection is idempotent, publishes confirmed Epic giveaways and expires them", async () => {
  const { env, db } = await makeEnv();
  const src = sourceById("epic-free")!;
  assert.equal((await collectSource(env, src, now, fetcherFor(epicBody(epicElement())))).added, 1);
  assert.equal((await collectSource(env, src, now + 60, fetcherFor(epicBody(epicElement())))).added, 0);
  assert.equal((await items(env)).length, 1);
  await expireAndPrune(env, now + 90000);
  assert.equal((db.raw.prepare("SELECT status FROM discover_items").get() as any).status, "expired");
});

await test("public API hides offers that ended or were not re-verified, even before the cron runs", async () => {
  const { env, db } = await makeEnv();
  await collectSource(env, sourceById("epic-free")!, now, fetcherFor(epicBody(epicElement())));
  db.raw.prepare("UPDATE discover_items SET last_verified_at=?").run(now - VERIFY_STALE_SEC - 1);
  assert.equal((await items(env)).length, 0);
  const slug = (db.raw.prepare("SELECT slug FROM discover_items").get() as any).slug;
  assert.equal(((await (await pub(env, "item/" + slug)).json()) as any).state, "unconfirmed");
  db.raw.prepare("UPDATE discover_items SET last_verified_at=?, ends_at=?").run(now, now - 1);
  assert.equal((await items(env)).length, 0);
  assert.equal(((await (await pub(env, "item/" + slug)).json()) as any).state, "ended");
});

await test("source failures are recorded with back-off and never throw", async () => {
  const { env, db } = await makeEnv();
  const src = sourceById("epic-free")!;
  assert.equal((await collectSource(env, src, now, fetcherFor("x", 503))).error, "HTTP 503");
  assert.equal((await collectSource(env, src, now, fetcherFor({ nope: 1 }))).ok, false);
  const row = db.raw.prepare("SELECT * FROM discover_sources WHERE id='epic-free'").get() as any;
  assert.equal(row.consecutive_failures, 2);
  assert.equal(row.next_due_at, now + 7200);
  assert.equal((await collectSource(env, src, now, fetcherFor("<html>"))).error, "Invalid JSON from source");
  assert.equal((await collectSource(env, sourceById("news-github")!, now, fetcherFor("<html></html>"))).error, "Response is not a feed");
});

await test("a scheduler tick runs exactly one due source and skips paused ones", async () => {
  const { env, db } = await makeEnv();
  let calls = 0;
  const f = async () => { calls += 1; return new Response(JSON.stringify(epicBody())); };
  assert.equal((await runDiscoverTick(env, now, f))!.source, SOURCES[0]!.id);
  assert.equal(calls, 1);
  for (const s of SOURCES) db.raw.prepare("INSERT INTO discover_sources(id,enabled) VALUES(?,0) ON CONFLICT(id) DO UPDATE SET enabled=0").run(s.id);
  assert.equal(await runDiscoverTick(env, now, f), null);
});

await test("duplicates are skipped and the pending queue is capped", async () => {
  const { env, db } = await makeEnv();
  const src = sourceById("news-bleeping")!;
  const make = (i: number, url = `https://example.com/n/${i}`) => ({ ...parseFeed(`<rss><item><title>N${i}</title><link>${url}</link></item></rss>`, src, now)[0]! });
  assert.equal(await storeCandidates(env, src, [make(1)], now), 1);
  assert.equal(await storeCandidates(env, src, [{ ...make(2, "https://example.com/n/1"), dedupeKey: "other-key" }], now), 0);
  for (let b = 0; b < 9; b++) await storeCandidates(env, src, Array.from({ length: 20 }, (_, i) => make(100 + b * 20 + i)), now);
  assert.equal((db.raw.prepare("SELECT COUNT(*) n FROM discover_items WHERE status='pending'").get() as any).n, MAX_PENDING);
});

await test("editorial rules: news needs an original summary; edits survive recollection; rejected stays rejected", async () => {
  const { env, db } = await makeEnv();
  const src = sourceById("news-bleeping")!;
  const excerpt = "A long publisher description that easily exceeds the eighty character minimum for a news summary field.";
  const feed = `<rss><item><title>Story</title><link>https://example.com/s</link><description>${excerpt}</description></item></rss>`;
  await collectSource(env, src, now, fetcherFor(feed));
  const id = (db.raw.prepare("SELECT id FROM discover_items").get() as any).id;
  assert.equal((await items(env)).length, 0);
  assert.equal((await admin(env, "PATCH", "items/" + id, { action: "approve" })).status, 422);
  assert.equal((await admin(env, "PATCH", "items/" + id, { action: "approve", summary: excerpt })).status, 422);
  assert.equal((await admin(env, "PATCH", "items/" + id, { action: "approve", summary: "My own explanation of why this development matters to people who edit and share photos online." })).status, 200);
  const list = await items(env);
  assert.equal(list.length, 1);
  assert.ok(!("source_excerpt" in list[0]));
  await admin(env, "PATCH", "items/" + id, { action: "reject" });
  await collectSource(env, src, now + 99, fetcherFor(feed));
  assert.equal((db.raw.prepare("SELECT status FROM discover_items").get() as any).status, "rejected");
  assert.equal((await pub(env, "item/" + (db.raw.prepare("SELECT slug FROM discover_items").get() as any).slug)).status, 404);
});

await test("admin routes reject anonymous and wrong tokens; manual items are validated; refresh has a cooldown", async () => {
  const { env } = await makeEnv();
  for (const [m, p, b] of [["GET", "overview"], ["GET", "items"], ["POST", "items", {}], ["POST", "refresh", { source: "epic-free" }], ["PATCH", "sources/epic-free", { enabled: false }]] as const) {
    assert.equal((await admin(env, m, p, b, "")).status, 401, p);
    assert.equal((await admin(env, m, p, b, "wrong")).status, 401, p);
  }
  const good = { title: "Tool", url: "https://example.com/tool", category: "free-finds", offer_type: "free_resource", summary: "A genuinely useful free tool for resizing images." };
  assert.equal((await admin(env, "POST", "items", { ...good, url: "javascript:alert(1)" })).status, 422);
  assert.equal((await admin(env, "POST", "items", { ...good, image_url: "https://evil.example/a.png" })).status, 422);
  const created = await admin(env, "POST", "items", { ...good, status: "published", auto_published: true });
  assert.equal(created.status, 201);
  assert.equal((await items(env)).length, 0, "status cannot be set by the client");
  const id = ((await created.json()) as any).id;
  assert.equal((await admin(env, "PATCH", "items/" + id, { featured: true })).status, 422);
  assert.equal((await admin(env, "PATCH", "items/" + id, { action: "approve", featured: true })).status, 200);
  assert.equal((await admin(env, "POST", "items", good)).status, 409);
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify(epicBody()))) as any;
  try {
    assert.equal((await admin(env, "POST", "refresh", { source: "epic-free" })).status, 200);
    assert.equal((await admin(env, "POST", "refresh", { source: "epic-free" })).status, 429);
    assert.equal((await admin(env, "POST", "refresh", { source: "https://evil.example" })).status, 422);
  } finally { globalThis.fetch = realFetch; }
  assert.equal((await admin(env, "GET", "overview")).status, 200);
  assert.equal((await admin(env, "GET", "items?status=expiring")).status, 200);
  assert.equal((await admin(env, "GET", "items?status=published")).status, 200);
});

await test("events count only published items, reject foreign origins, and appear in analytics", async () => {
  const { env } = await makeEnv();
  await collectSource(env, sourceById("epic-free")!, now, fetcherFor(epicBody(epicElement())));
  const id = (await items(env))[0].id;
  const send = (body: unknown, origin = "https://www.boztik.com") => pub(env, "event", { method: "POST", headers: { "Content-Type": "text/plain", Origin: origin }, body: JSON.stringify(body) });
  assert.equal(((await (await send({ id, type: "click" })).json()) as any).counted, true);
  assert.equal(((await (await send({ id: "dc-" + "0".repeat(20), type: "view" })).json()) as any).counted, false);
  assert.equal((await send({ id, type: "click" }, "https://evil.example")).status, 403);
  assert.equal((await send({ id, type: "publish" })).status, 422);
  assert.equal(((await (await admin(env, "GET", "overview")).json()) as any).totals_30d.clicks, 1);
});

await test("worker routing: public list is cacheable; admin is closed", async () => {
  const { env } = await makeEnv();
  const ctx = { waitUntil() {} } as any;
  const ok = await worker.fetch(new Request("https://w.test/api/public/discover"), env, ctx);
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("Cache-Control")!, /max-age=300/);
  assert.equal((await worker.fetch(new Request("https://w.test/api/admin/discover/overview"), env, ctx)).status, 401);
});

console.log(`\n${passed} passed, 0 failed`);
