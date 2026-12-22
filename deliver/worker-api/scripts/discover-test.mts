// Boztik Discover: parsers, collection, expiry, duplicates, failures, publishing rules and admin security.
// Real handlers and real migrations on SQLite; source responses are fixtures (no network).
import assert from "node:assert/strict";
import vm from "node:vm";
import { SqliteD1 } from "./lib/sqlite-d1.mts";
import { SOURCES, canonicalUrl, parseEpic, parseFeed, parseSteamApp, parseSteamFreeToPlay, parseSteamDeals, parseGitHubTrending, parseHuggingFaceSpaces, safeHttpsUrl, safeImageUrl, sourceById } from "../src/lib/discover-sources.ts";
import { fetchArticleHtml } from "../src/lib/discover-editorial.ts";
import { COLLECT_LEASE_SEC, MAX_PENDING, STEAM_VERIFY_LIMIT, collectSource, expireAndPrune, gather, runDiscoverTick, storeCandidates } from "../src/lib/discover-collect.ts";
import { handleDiscoverAdmin, handleDiscoverPublic, VERIFY_STALE_SEC } from "../src/routes/discover.ts";
import { sessionTokenHash } from "../src/lib/auth.ts";
import worker from "../src/index.ts";
import { scheduled as runScheduled } from "../src/scheduled.ts";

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

await test("Epic: paid titles and vaulted freegames 100%-off windows queue for manual review; add-ons and mystery placeholders skipped", () => {
  const upcoming = epicElement({ id: "up", price: { totalPrice: { originalPrice: 100, discountPrice: 100, currencyCode: "ZAR" } }, promotions: { upcomingPromotionalOffers: [{ promotionalOffers: [{ startDate: iso(now + 86400), endDate: iso(now + 172800), discountSetting: { discountPercentage: 0 } }] }] } });
  const vaultedEdition = epicElement({
    id: "vault", title: "Skull and Bones Deluxe Edition", offerType: "OTHERS",
    productSlug: "skull-and-bones--deluxe-edition", urlSlug: "holidaysale-mysterygame1-2026",
    offerMappings: [], categories: [{ path: "freegames/vaulted" }, { path: "freegames" }],
    price: { totalPrice: { originalPrice: 0, discountPrice: 0, currencyCode: "ZAR" } },
  });
  const mysteryPlaceholder = epicElement({
    id: "myst", title: "Mystery Game 2 - Holiday Sale 2026", offerType: "OTHERS",
    productSlug: "[]", urlSlug: "holidaysale-mysterygame2-2026",
    offerMappings: [], categories: [{ path: "freegames/vaulted" }, { path: "freegames" }],
    price: { totalPrice: { originalPrice: 0, discountPrice: 0, currencyCode: "ZAR" } },
    promotions: { upcomingPromotionalOffers: [{ promotionalOffers: [{ startDate: iso(now + 86400), endDate: iso(now + 172800), discountSetting: { discountPercentage: 0 } }] }] },
  });
  const discountOnly = epicElement({ id: "d", promotions: { promotionalOffers: [{ promotionalOffers: [{ startDate: iso(now - 10), endDate: iso(now + 10000), discountSetting: { discountPercentage: 20 } }] }] } });
  const f2p = epicElement({ id: "f", offerType: "OTHERS", categories: [{ path: "games" }], price: { totalPrice: { originalPrice: 0, discountPrice: 0, currencyCode: "ZAR" } } });
  const ended = epicElement({ id: "e", promotions: { promotionalOffers: [{ promotionalOffers: [{ startDate: iso(now - 999), endDate: iso(now - 1), discountSetting: { discountPercentage: 0 } }] }] } });
  const inconsistent = epicElement({ id: "i", price: { totalPrice: { originalPrice: 100, discountPrice: 100, currencyCode: "ZAR" } } });
  const addon = epicElement({ id: "addon", offerType: "ADD_ON" });
  const bundle = epicElement({ id: "bundle", offerType: "BUNDLE" });
  const out = parseEpic(epicBody(epicElement(), upcoming, vaultedEdition, mysteryPlaceholder, discountOnly, f2p, ended, inconsistent, addon, bundle, null), now);
  assert.equal(out.length, 3);
  assert.equal(out[0]!.offerType, "free_to_keep");
  assert.equal(out[0]!.autoPublish, false, "Epic games must require manual admin approval");
  assert.equal(out[0]!.url, "https://store.epicgames.com/en-US/p/sample-game");
  assert.equal(out[0]!.currency, "ZAR");
  assert.equal(out[0]!.region, "Availability varies by region");
  assert.ok(out[1]!.startsAt! > now);
  assert.equal(out[2]!.title, "Skull and Bones Deluxe Edition");
  assert.equal(out[2]!.url, "https://store.epicgames.com/en-US/p/skull-and-bones--deluxe-edition");
  assert.equal(out[2]!.originalMinor, null);
});

await test("Steam: 100% discount giveaways, free-to-play and add-ons all stay under manual admin approval", () => {
  const app = (type: string, price: unknown) => ({ "10": { success: true, data: { type, name: "Thing", price_overview: price } } });
  const steamFree = parseSteamApp(app("game", { currency: "ZAR", initial: 100, discount_percent: 100 }), "10")!;
  assert.equal(steamFree.autoPublish, false, "Steam free games must require manual approval");
  assert.equal(steamFree.offerType, "free_to_keep");
  assert.equal(steamFree.region, "Availability varies by region");
  const dlc = parseSteamApp(app("dlc", { currency: "ZAR", initial: 100, discount_percent: 100 }), "10")!;
  assert.equal(dlc.autoPublish, false);
  assert.equal(dlc.category, "free-finds");
  assert.equal(dlc.offerType, "free_resource");
  assert.match(dlc.summary, /DLC add-on/);
  assert.equal(parseSteamApp(app("game", undefined), "10"), null);
  assert.equal(parseSteamApp(app("game", { initial: 100, discount_percent: 90 }), "10"), null);
  const deals = parseSteamDeals({ specials: { items: [
    { id: 1, name: "Deal", final_price: 100, original_price: 400, discount_percent: 75, currency: "ZAR", discount_expiration: now + 1000 },
    { id: 2, name: "Small", final_price: 90, original_price: 100, discount_percent: 10 },
    { id: 3, name: "Over", final_price: 1, original_price: 100, discount_percent: 99, discount_expiration: now - 5 },
  ] } }, now);
  assert.deepEqual(deals.map((d) => [d.title, d.autoPublish]), [["Deal", false]]);
  assert.match(deals[0]!.summary, /discounted by 75% on Steam/);
  assert.equal(deals[0]!.region, "Availability varies by region");
});

await test("feeds: Android Central, Android Authority & gaming feeds parse cleanly; CISA removed; unsafe/stale entries dropped", () => {
  assert.equal(sourceById("news-bleeping"), undefined, "CISA source must be removed");
  const ac = sourceById("mobile-androidcentral")!;
  assert.ok(ac, "Android Central source must exist");
  assert.equal(ac.newsStream, "tech");
  const rss = `<rss><channel><item><title><![CDATA[Android 18 <b>audio</b> &amp; feature update]]></title><link>https://www.androidcentral.com/phones/android-18/?utm_source=rss</link><pubDate>${new Date(now * 1000).toUTCString()}</pubDate><media:content url="https://cdn.mos.cms.futurecdn.net/test.jpg" /><description>&lt;script&gt;alert(1)&lt;/script&gt; Android 18 brings Auracast support for compatible headphones.</description></item>
    <item><title>Bad</title><link>javascript:alert(1)</link></item><item><title>Old</title><link>https://www.androidcentral.com/old</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate></item></channel></rss>`;
  const out = parseFeed(rss, ac, now);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.title, "Android 18 audio & feature update");
  assert.equal(out[0]!.imageUrl, "https://cdn.mos.cms.futurecdn.net/test.jpg");
  assert.equal(out[0]!.newsStream, "tech");
  assert.ok(!/[<>]/.test(out[0]!.excerpt));
  assert.equal(out[0]!.autoPublish, false);
  const atom = `<feed><entry><title>2.0.0</title><link rel="alternate" href="https://github.com/o/r/releases/tag/2.0.0"/><updated>${iso(now)}</updated></entry><entry><title>2.1.0-rc1</title><link href="https://github.com/o/r/releases/tag/rc"/></entry><entry><title>OBS Studio 33.1.0-beta1</title><link href="https://github.com/o/r/releases/tag/beta1"/></entry><entry><title>OBS Studio 33.1.0-alpha</title><link href="https://github.com/o/r/releases/tag/alpha"/></entry></feed>`;
  const releaseDraft = parseFeed(atom, sourceById("release-obs")!, now)[0]!;
  assert.equal(releaseDraft.title, "OBS Project release: 2.0.0");
  assert.match(releaseDraft.summary, /software release/);
  assert.equal(out[0]!.summary, "", "news summary is synthesized separately, never raw RSS copy");
});

await test("new sources: free software requires an SPDX licence and Hugging Face Spaces remain review-only", () => {
  const github = parseGitHubTrending({ items: [
    { id: 1, full_name: "owner/editor", html_url: "https://github.com/owner/editor", stargazers_count: 1200, pushed_at: iso(now), license: { spdx_id: "MIT" }, description: "Open editor" },
    { id: 2, full_name: "owner/unknown", html_url: "https://github.com/owner/unknown", stargazers_count: 900, license: null },
    { id: 3, full_name: "owner/bad", html_url: "javascript:alert(1)", stargazers_count: 900, license: { spdx_id: "GPL-3.0" } },
  ] });
  assert.equal(github.length, 1);
  assert.equal(github[0]!.offerType, "free_software");
  assert.equal(github[0]!.autoPublish, false);
  assert.equal(github[0]!.verificationStatus, "unverified_repo");
  assert.match(github[0]!.summary, /declared MIT licence/);
  const spaces = parseHuggingFaceSpaces([
    { id: "owner/demo", likes: 80, sdk: "gradio", cardData: { short_description: "Useful demo" } },
    { id: "../bad", likes: 999 },
  ]);
  assert.equal(spaces.length, 1);
  assert.equal(spaces[0]!.url, "https://huggingface.co/spaces/owner/demo");
  assert.equal(spaces[0]!.autoPublish, false);
  assert.match(spaces[0]!.summary, /Hugging Face Spaces/);
  assert.match(spaces[0]!.region, /requirements vary/);
  assert.equal(sourceById("trending-software"), undefined, "GitHub Trending software source was intentionally removed");
  assert.ok(SOURCES.some((source) => source.id === "trending-hf-spaces"));
  assert.match(sourceById("trending-hf-spaces")!.url, /sort=trendingScore/);
  assert.ok(SOURCES.some((source) => source.id === "software-flathub-popular"));
  assert.ok(SOURCES.some((source) => source.id === "software-fdroid"));
  assert.ok(SOURCES.some((source) => source.id === "release-inkscape"));
});

await test("URLs: canonical form removes tracking; only trusted store and publisher image hosts are accepted", () => {
  assert.equal(canonicalUrl("https://WWW.Example.com/p/?utm_medium=x&b=2&a=1#h"), "https://example.com/p?a=1&b=2");
  assert.equal(canonicalUrl("http://example.com"), "");
  assert.equal(safeHttpsUrl("https://127.0.0.1/admin"), "");
  assert.equal(safeHttpsUrl("https://169.254.169.254/latest/meta-data"), "");
  assert.equal(safeHttpsUrl("https://10.0.0.1/private"), "");
  assert.equal(safeHttpsUrl("https://localhost/admin"), "");
  assert.equal(safeHttpsUrl("https://metadata.internal/admin"), "");
  assert.equal(safeImageUrl("https://evil.example/x.png"), "");
  assert.equal(safeImageUrl("https://epicgames.com.evil.example/x.png"), "");
  assert.ok(safeImageUrl("https://shared.fastly.steamstatic.com/a.jpg"));
});

await test("article fetching rejects private addresses and cross-publisher redirects", async () => {
  const calls: string[] = [];
  const fetcher = async (url: string) => {
    calls.push(url);
    if (url.includes("evil.example")) return new Response("", { status: 302, headers: { location: "https://127.0.0.1/admin" } });
    return new Response("<html><p>Article text</p></html>", { status: 200, headers: { "content-type": "text/html" } });
  };
  assert.equal(await fetchArticleHtml("https://127.0.0.1/admin", fetcher, "mobile-androidcentral"), "");
  assert.equal(await fetchArticleHtml("https://evil.example/story", fetcher, "mobile-androidcentral"), "");
  assert.equal(await fetchArticleHtml("https://www.androidcentral.com/story", async (url: string) => {
    calls.push(url);
    return new Response("", { status: 302, headers: { location: "https://evil.example/admin" } });
  }, "mobile-androidcentral"), "");
  assert.ok(calls.length >= 1);
});

await test("collection is idempotent, queues Epic giveaways for manual approval and expires them after end date", async () => {
  const { env, db } = await makeEnv();
  const src = sourceById("epic-free")!;
  assert.equal((await collectSource(env, src, now, fetcherFor(epicBody(epicElement())))).added, 1);
  assert.equal((await collectSource(env, src, now + 60, fetcherFor(epicBody(epicElement())))).added, 0);
  assert.equal((await items(env)).length, 0, "Epic giveaway must not auto-publish before manual approval");
  const id = (db.raw.prepare("SELECT id FROM discover_items").get() as any).id;
  assert.equal((await admin(env, "PATCH", "items/" + id, { action: "approve" })).status, 200);
  assert.equal((await items(env)).length, 1);
  await expireAndPrune(env, now + 90000);
  assert.equal((db.raw.prepare("SELECT status FROM discover_items").get() as any).status, "expired");
});

await test("public API hides offers that ended or were not re-verified, even before the cron runs", async () => {
  const { env, db } = await makeEnv();
  await collectSource(env, sourceById("epic-free")!, now, fetcherFor(epicBody(epicElement())));
  const id = (db.raw.prepare("SELECT id FROM discover_items").get() as any).id;
  await admin(env, "PATCH", "items/" + id, { action: "approve" });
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
  assert.equal((await collectSource(env, sourceById("mobile-androidcentral")!, now, fetcherFor("<html></html>"))).error, "Response is not a feed");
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

await test("Discover has its own cron invocation, separate from Spotlight rotation and maintenance", async () => {
  const { env, db } = await makeEnv();
  for (const source of SOURCES) {
    db.raw.prepare("INSERT INTO discover_sources(id, enabled) VALUES(?, 0) ON CONFLICT(id) DO UPDATE SET enabled=0").run(source.id);
  }
  const tasks: Promise<unknown>[] = [];
  await runScheduled(
    { cron: "* * * * *", scheduledTime: (Math.floor(now / 600) * 600 + 5 * 60) * 1000 } as any,
    env,
    { waitUntil: (task: Promise<unknown>) => tasks.push(task) } as any,
  );
  assert.equal(tasks.length, 1, "the Discover cron registers only its own background task");
  await Promise.all(tasks);
  assert.equal((db.raw.prepare("SELECT COUNT(*) n FROM discover_sources").get() as any).n, SOURCES.length);
  const overdue = insertItem(db, { source_id: "manual", status: "pending", auto_published: 0, published_at: null, first_seen_at: now - 86401 });
  const overlappingMinuteTasks: Promise<unknown>[] = [];
  await runScheduled(
    { cron: "* * * * *", scheduledTime: (Math.floor(now / 600) * 600) * 1000 } as any,
    env,
    { waitUntil: (task: Promise<unknown>) => overlappingMinuteTasks.push(task) } as any,
  );
  assert.equal(overlappingMinuteTasks.length, 0, "non-collection minute ticks do not schedule redundant Discover expiry work");
  assert.equal((db.raw.prepare("SELECT status FROM discover_items WHERE id=?").get(overdue.id) as any).status, "pending", "pending moderation is left untouched by the lightweight minute tick");
  assert.equal((db.raw.prepare("SELECT COUNT(*) n FROM discover_sources").get() as any).n, SOURCES.length, "the minute trigger does not duplicate source collection");

  const nextDiscoverTasks: Promise<unknown>[] = [];
  await runScheduled(
    { cron: "* * * * *", scheduledTime: (Math.floor(now / 600) * 600 + 15 * 60) * 1000 } as any,
    env,
    { waitUntil: (task: Promise<unknown>) => nextDiscoverTasks.push(task) } as any,
  );
  assert.equal(nextDiscoverTasks.length, 1, "the next scheduled Discover collection tick performs housekeeping");
  await Promise.all(nextDiscoverTasks);
  assert.equal((db.raw.prepare("SELECT status FROM discover_items WHERE id=?").get(overdue.id) as any).status, "expired", "the next Discover collection tick expires overdue pending moderation");
});

await test("collector lease prevents overlapping manual and scheduled runs", async () => {
  const { env, db } = await makeEnv();
  const src = sourceById("epic-free")!;
  let calls = 0, entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const fetcher = async () => {
    calls += 1;
    entered();
    await gate;
    return new Response(JSON.stringify(epicBody(epicElement())));
  };
  const first = collectSource(env, src, now, fetcher);
  await started;
  const second = await collectSource(env, src, now + 1, fetcher);
  assert.equal(second.skipped, true);
  assert.equal(calls, 1, "only the lease owner makes outbound requests");
  release();
  const completed = await first;
  assert.equal(completed.ok, true);
  assert.equal((db.raw.prepare("SELECT lease_until FROM discover_sources WHERE id=?").get(src.id) as any).lease_until, null);
  assert.ok(COLLECT_LEASE_SEC >= 120 && COLLECT_LEASE_SEC <= 300);
});

await test("Steam verification is bounded and rotates oldest-verified known apps first", async () => {
  const src = sourceById("steam-free")!;
  const search = { items: Array.from({ length: 20 }, (_, i) => ({ name: "App " + (100 + i), logo: "https://cdn.akamai.steamstatic.com/steam/apps/" + (100 + i) + "/capsule.jpg" })) };
  const known = new Map<string, number | null>([["100", now - 100], ["101", now - 1000]]);
  const called: string[] = [];
  const detail = (id: string) => ({ [id]: { success: true, data: { type: "game", name: "App " + id, price_overview: { currency: "ZAR", initial: 10000, discount_percent: 100 } } } });
  await gather(src, now, async (url) => {
    if (url === src.url) return new Response(JSON.stringify(search));
    const id = /appids=(\d+)/.exec(url)?.[1] ?? "";
    called.push(id);
    return new Response(JSON.stringify(detail(id)));
  }, known);
  assert.equal(called.length, STEAM_VERIFY_LIMIT);
  assert.equal(called[0], "101", "least recently verified known app is checked first");
  assert.equal(called[1], "100");
  assert.deepEqual(called.slice(2), ["102", "103", "104"]);
});

await test("manual refresh reports a busy source and preserves its cooldown", async () => {
  const { env, db } = await makeEnv();
  const src = sourceById("epic-free")!;
  db.raw.prepare("INSERT INTO discover_sources(id, lease_until) VALUES(?, ?)").run(src.id, now + 60);
  const response = await admin(env, "POST", "refresh", { source: src.id });
  assert.equal(response.status, 409);
  const row = db.raw.prepare("SELECT manual_at, lease_until FROM discover_sources WHERE id=?").get(src.id) as any;
  assert.equal(row.manual_at, null, "a refresh that did not run must not consume the manual cooldown");
  assert.equal(row.lease_until, now + 60, "the active collector retains its lease");
});

await test("duplicates are skipped and the pending queue is capped", async () => {
  const { env, db } = await makeEnv();
  const src = sourceById("steam-free-play")!;
  const make = (i: number, url = `https://store.steampowered.com/app/${1000 + i}/`) => ({
    dedupeKey: `steam-free-play:${1000 + i}`, url, title: `Game ${i}`, category: "free-games" as const,
    offerType: "free_to_play" as const, publisher: "Steam", excerpt: "Free game", summary: "A free to play Steam game worth checking out.",
    priceMinor: 0, originalMinor: null, currency: null, discountPercent: null, region: "Global",
    imageUrl: "", startsAt: now, endsAt: null, autoPublish: false,
  });
  assert.equal(await storeCandidates(env, src, [make(1)], now), 1);
  assert.equal(await storeCandidates(env, src, [{ ...make(2, "https://store.steampowered.com/app/1001/"), dedupeKey: "other-key" }], now), 0);
  for (let b = 0; b < 3; b++) await storeCandidates(env, src, Array.from({ length: 15 }, (_, i) => make(100 + b * 20 + i)), now);
  assert.equal((db.raw.prepare("SELECT COUNT(*) n FROM discover_items WHERE status='pending' AND news_stream IS NULL").get() as any).n, MAX_PENDING);
});

await test("source candidate storage does not repeat scheduler-owned pending expiry", async () => {
  const { env, db } = await makeEnv();
  const overdue = insertItem(db, {
    source_id: "manual", status: "pending", auto_published: 0, published_at: null,
    first_seen_at: now - 86401,
  });
  const src = sourceById("mobile-androidcentral")!;
  const candidate = parseFeed(`<rss><item><title>Fresh candidate</title><link>https://www.androidcentral.com/fresh</link><pubDate>${new Date(now * 1000).toUTCString()}</pubDate><description>Android Central reports on a major fresh candidate release with details.</description></item></rss>`, src, now)[0]!;
  await storeCandidates(env, src, [candidate], now);
  assert.equal(
    (db.raw.prepare("SELECT status FROM discover_items WHERE id=?").get(overdue.id) as any).status,
    "pending",
    "collection storage must not duplicate the expiry pass already performed by runDiscoverTick",
  );
});

await test("manual submissions share the 20-item pending cap and concurrent submissions cannot exceed it", async () => {
  const { env, db } = await makeEnv();
  for (let i = 0; i < MAX_PENDING - 1; i++) {
    insertItem(db, { source_id: "manual", status: "pending", auto_published: 0, published_at: null, first_seen_at: now });
  }
  const makeBody = (n: number) => ({
    title: "Manual discovery " + n,
    url: "https://example.com/manual/" + n,
    category: "free-finds",
    offer_type: "free_resource",
    summary: "A useful free resource with a clear benefit for people visiting Boztik Discover.",
  });
  const responses = await Promise.all([
    admin(env, "POST", "items", makeBody(1)),
    admin(env, "POST", "items", makeBody(2)),
  ]);
  assert.deepEqual(responses.map(r => r.status).sort(), [201, 429], "only one request can claim the final queue slot");
  assert.equal((db.raw.prepare("SELECT COUNT(*) n FROM discover_items WHERE status='pending'").get() as any).n, MAX_PENDING);
});

await test("admin permanent deletion removes listing, analytics and unshared R2 image while protecting shared R2 images", async () => {
  const deletedR2: string[] = [];
  const { env, db } = await makeEnv();
  env.BUCKET = { delete: async (k: string) => { deletedR2.push(k); } };
  const pending = insertItem(db, { source_id: "manual", auto_published: 0, status: "pending", published_at: null });
  db.raw.prepare("INSERT INTO discover_metrics_daily (item_id, day, views, clicks) VALUES (?, ?, 2, 1)").run(pending.id, "2026-12-11");
  const deleted = await admin(env, "DELETE", "items/" + pending.id);
  assert.equal(deleted.status, 200);
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM discover_items WHERE id=?").get(pending.id).n, 0);
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM discover_metrics_daily WHERE item_id=?").get(pending.id).n, 0);

  // Shared R2 key must NOT be deleted until the last referencing item is removed.
  const game1 = insertItem(db, { source_id: "epic-free", auto_published: 0, status: "published", published_at: now - 100 });
  const game2 = insertItem(db, { source_id: "epic-free", auto_published: 0, status: "published", published_at: now - 50 });
  db.raw.prepare("UPDATE discover_items SET r2_image_key=? WHERE id IN (?,?)").run("discover/shared-cover.webp", game1.id, game2.id);
  db.raw.prepare("INSERT INTO discover_metrics_daily (item_id, day, views, clicks) VALUES (?, ?, 5, 2)").run(game1.id, "2026-12-16");

  const del1 = await admin(env, "DELETE", "items/" + game1.id);
  assert.equal(del1.status, 200);
  assert.deepEqual(deletedR2, [], "shared R2 image must not be deleted while another record references it");
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM discover_metrics_daily WHERE item_id=?").get(game1.id).n, 0);

  const del2 = await admin(env, "DELETE", "items/" + game2.id);
  assert.equal(del2.status, 200);
  assert.deepEqual(deletedR2, ["discover/shared-cover.webp"], "unshared R2 image is deleted on final item deletion");
});

await test("permanent deletion leaves no hidden D1 orphan when R2 removal fails", async () => {
  const { env, db } = await makeEnv();
  env.BUCKET = { delete: async () => { throw new Error("R2 unavailable"); } };
  const item = insertItem(db, { source_id: "manual", auto_published: 0, status: "published", published_at: now });
  db.raw.prepare("UPDATE discover_items SET r2_image_key=? WHERE id=?").run("discover/unverified-cover.webp", item.id);
  db.raw.prepare("INSERT INTO discover_metrics_daily (item_id, day, views, clicks) VALUES (?, ?, 3, 1)").run(item.id, "2026-12-16");
  const deleted = await admin(env, "DELETE", "items/" + item.id);
  assert.equal(deleted.status, 502);
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM discover_items WHERE id=?").get(item.id).n, 0);
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM discover_metrics_daily WHERE item_id=?").get(item.id).n, 0);
});

await test("news candidates require an item-specific editor-written summary before manual publishing", async () => {
  const { env, db } = await makeEnv();
  const it = insertItem(db, {
    source_id: "mobile-androidcentral", auto_published: 0, status: "pending", published_at: null,
    offer_type: "news", category: "tech-news",
    title: "How do you build securely when AI is writing more of the code?",
  });
  db.raw.prepare("UPDATE discover_items SET publisher=?, summary=?, source_excerpt=? WHERE id=?")
    .run("Mobile · Android Central", "", "Publisher wording kept only as a reference.", it.id);
  const listed = ((await (await admin(env, "GET", "items?status=pending")).json()) as any).items;
  const candidate = listed.find((item: any) => item.id === it.id);
  assert.equal(candidate.suggested_summary, undefined, "the API must not invent a generic news description");
  const missing = await admin(env, "PATCH", "items/" + it.id, { action: "approve" });
  assert.equal(missing.status, 422, "news cannot publish without an editor-written summary");
  assert.equal((db.raw.prepare("SELECT status FROM discover_items WHERE id=?").get(it.id) as any).status, "pending");
  const original = "This report explains a newly identified security concern affecting software development workflows. It outlines why teams should review their exposure and follow the publisher's technical guidance for affected products and recommended mitigations.";
  const approved = await admin(env, "PATCH", "items/" + it.id, { summary: original, action: "approve" });
  assert.equal(approved.status, 200);
  const saved = db.raw.prepare("SELECT * FROM discover_items WHERE id=?").get(it.id) as any;
  assert.equal(saved.status, "published");
  assert.equal(saved.summary, original);
  assert.notEqual(saved.summary, saved.source_excerpt, "publisher copy must never be published as Boztik wording");
});

await test("editorial rules: news synthesizes original copy from source; publisher excerpts stay private; edits survive recollection", async () => {
  const { env, db } = await makeEnv();
  const src = sourceById("mobile-androidcentral")!;
  const excerpt = "A long publisher description that easily exceeds the eighty character minimum for a news summary field.";
  const feed = `<rss><item><title>Android Update Details</title><link>https://www.androidcentral.com/s</link><pubDate>${new Date(now * 1000).toUTCString()}</pubDate><description>${excerpt}</description></item></rss>`;
  await collectSource(env, src, now, fetcherFor(feed));
  const id = (db.raw.prepare("SELECT id FROM discover_items").get() as any).id;
  const stored = db.raw.prepare("SELECT * FROM discover_items WHERE id=?").get(id) as any;
  assert.ok(stored.summary.length >= 80, "automated news synthesizes an original 80+ character Boztik summary");
  assert.notEqual(stored.summary, stored.source_excerpt, "synthesized summary never copies the publisher excerpt verbatim");
  assert.equal((await items(env)).length, 0, "staged candidate waits for pipeline publication or approval");
  assert.equal((await admin(env, "PATCH", "items/" + id, { action: "approve", summary: excerpt })).status, 422, "publisher wording cannot be copied");
  const own = "This development highlights a platform update that Android teams should assess in their own environments. The original report explains the affected devices and recommended steps.";
  assert.equal((await admin(env, "PATCH", "items/" + id, { action: "approve", summary: own })).status, 200);
  const list = await items(env);
  assert.equal(list.length, 1);
  assert.equal(list[0].summary, own);
  assert.ok(!("source_excerpt" in list[0]));
  await admin(env, "PATCH", "items/" + id, { action: "reject" });
  await collectSource(env, src, now + 99, fetcherFor(feed));
  assert.equal((db.raw.prepare("SELECT status FROM discover_items").get() as any).status, "rejected");
  assert.equal((await pub(env, "item/" + (db.raw.prepare("SELECT slug FROM discover_items").get() as any).slug)).status, 404);
});

await test("Discover dashboard projection returns small published and expiring lists without duplicate-count work", async () => {
  const { env, db } = await makeEnv();
  const published = [];
  for (let i = 0; i < 8; i++) published.push(insertItem(db, { title: `Published ${i}`, published_at: now - i * 60 }));
  const expiring = [];
  for (let i = 0; i < 8; i++) expiring.push(insertItem(db, { title: `Expiring ${i}`, published_at: now - 10000 - i, ends_at: now + (i + 1) * 3600 }));
  const response = await admin(env, "GET", "dashboard-items", undefined, null);
  assert.equal(response.status, 401);
  const result = await admin(env, "GET", "dashboard-items");
  assert.equal(result.status, 200);
  const body = await result.json() as any;
  assert.equal(body.published.length, 5);
  assert.deepEqual(body.published.map((item: any) => item.id), published.slice(0, 5).map((item: any) => item.id));
  assert.equal(body.expiring.length, 6);
  assert.deepEqual(body.expiring.map((item: any) => item.id), expiring.slice(0, 6).map((item: any) => item.id));
  assert.ok(body.published.every((item: any) => !("duplicates" in item)));
  assert.ok(body.expiring.every((item: any) => !("duplicates" in item)));
});

await test("admin routes reject anonymous and wrong tokens; manual items are validated; refresh has a cooldown", async () => {
  const { env } = await makeEnv();
  for (const [m, p, b] of [["GET", "overview"], ["GET", "items"], ["POST", "items", {}], ["POST", "refresh", { source: "epic-free" }], ["PATCH", "sources/epic-free", { enabled: false }], ["DELETE", "items/dc-00000000000000000000"]] as const) {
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
  const overview = await (await admin(env, "GET", "overview")).json() as any;
  assert.equal(overview.capabilities.delete_candidate, true);
  assert.equal((await admin(env, "GET", "items?status=expiring")).status, 200);
  assert.equal((await admin(env, "GET", "items?status=published")).status, 200);
});

await test("events count only published items, reject foreign origins, and appear in analytics", async () => {
  const { env, db } = await makeEnv();
  await collectSource(env, sourceById("epic-free")!, now, fetcherFor(epicBody(epicElement())));
  const epId = (db.raw.prepare("SELECT id FROM discover_items").get() as any).id;
  await admin(env, "PATCH", "items/" + epId, { action: "approve" });
  const id = (await items(env))[0].id;
  db.raw.prepare("UPDATE discover_items SET publisher='Mobile · Apple Newsroom', category='tech-news' WHERE id=?").run(id);
  let seq = 0;
  const send = (body: any, origin = "https://www.boztik.com") => pub(env, "event", { method: "POST", headers: { "Content-Type": "text/plain", Origin: origin }, body: JSON.stringify({ eid: "a1b2c3d4e5f6" + String(++seq).padStart(6, "0"), ...body }) });
  assert.equal(((await (await send({ id, type: "click" })).json()) as any).counted, true);
  assert.equal(((await (await send({ id, type: "share" })).json()) as any).counted, true);
  assert.equal(((await (await send({ id, type: "copy" })).json()) as any).counted, true);
  assert.equal(((await (await send({ id: "dc-" + "0".repeat(20), type: "view" })).json()) as any).counted, false);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM discover_event_seen WHERE event_id=?").get("a1b2c3d4e5f6000004").n, 0,
    "unknown item ids must not consume idempotency-table rows");
  assert.equal((await pub(env, "event", { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ id, type: "view", eid: "b1b2c3d4e5f6000001" }) })).status, 403,
    "event ingestion requires a first-party Origin header");
  assert.equal((await send({ id, type: "click" }, "https://evil.example")).status, 403);
  assert.equal((await send({ id, type: "publish" })).status, 422);
  const analytics = ((await (await admin(env, "GET", "overview")).json()) as any);
  assert.equal(analytics.totals_30d.clicks, 1);
  assert.equal(analytics.totals_30d.shares, 1);
  assert.equal(analytics.totals_30d.copies, 1);
  assert.equal(analytics.sections_30d.find((section: any) => section.section === "mobile")?.shares, 1);
});

await test("worker routing: public list is cacheable; admin is closed", async () => {
  const { env } = await makeEnv();
  const ctx = { waitUntil() {} } as any;
  const ok = await worker.fetch(new Request("https://w.test/api/public/discover"), env, ctx);
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("Cache-Control")!, /max-age=300/);
  assert.equal((await worker.fetch(new Request("https://w.test/api/admin/discover/overview"), env, ctx)).status, 401);
});


// ---------------------------------------------------------------------------------------------------------------
// Release-blocker regressions (data integrity). Each reproduces a failure found in the pre-merge review.
// ---------------------------------------------------------------------------------------------------------------
import { readFileSync, existsSync } from "node:fs";
import { plainText } from "../src/lib/discover-sources.ts";
import { FEED_CONFIRM_SEC, MANUAL_CONFIRM_SEC } from "../src/lib/discover-collect.ts";
const ROOT = new URL("../../../", import.meta.url);
const readSite = (p: string) => readFileSync(new URL(p, ROOT), "utf8");

function insertItem(db: SqliteD1, o: Record<string, any>) {
  const r = { id: "dc-" + Math.random().toString(16).slice(2).padEnd(20, "0").slice(0, 20), slug: "s-" + Math.random().toString(36).slice(2, 10), source_id: "epic-free",
    title: "Item", category: "free-games", offer_type: "free_to_keep", status: "published", auto_published: 1, edited: 0, first_seen_at: now - 100, last_verified_at: now,
    published_at: now - 100, updated_at: now, price_minor: null, original_minor: null, currency: null, discount_percent: null, starts_at: null, ends_at: null, image_url: "", news_stream: null, ...o };
  r.dedupe_key = r.dedupe_key ?? `k:${r.id}`;
  r.canonical_url = r.canonical_url ?? `https://example.com/${r.id}`;
  db.raw.prepare(`INSERT INTO discover_items (id,slug,dedupe_key,source_id,source_url,canonical_url,title,category,offer_type,status,auto_published,edited,first_seen_at,last_verified_at,published_at,updated_at,price_minor,original_minor,currency,discount_percent,starts_at,ends_at,image_url,news_stream)
    VALUES (@id,@slug,@dedupe_key,@source_id,@canonical_url,@canonical_url,@title,@category,@offer_type,@status,@auto_published,@edited,@first_seen_at,@last_verified_at,@published_at,@updated_at,@price_minor,@original_minor,@currency,@discount_percent,@starts_at,@ends_at,@image_url,@news_stream)`).run(r);
  return r;
}
const row = (db: SqliteD1, id: string) => db.raw.prepare("SELECT * FROM discover_items WHERE id=?").get(id) as any;

await test("homepage Editor's Picks consume the public editor marker and preserve Discover cards below Spotlight", async () => {
  const { env, db } = await makeEnv();
  const pick = insertItem(db, { title: "Public Editor's Pick" });
  const regular = insertItem(db, { title: "Regular listing" });
  db.raw.prepare("UPDATE discover_items SET editors_pick=? WHERE id=?").run(1, pick.id);

  const publicItems = ((await (await pub(env)).json()) as any).items as any[];
  assert.ok(publicItems.find((item) => item.id === pick.id)?.editors_pick);
  assert.ok(!publicItems.find((item) => item.id === regular.id)?.editors_pick);

  const homepage = readSite("index.html");
  assert.match(homepage, /Today on Boztik Discover/);
  const picksIndex = homepage.indexOf('id="discover-highlights"');
  const spotlightIndex = homepage.indexOf('id="spotlight"');
  const discoverIndex = homepage.indexOf('id="discover-more"');
  assert.ok(picksIndex >= 0 && picksIndex < spotlightIndex, "Discover highlights appear before Spotlight");
  assert.ok(spotlightIndex < discoverIndex, "Original Discover cards appear below Spotlight");
  assert.match(homepage, /<h3>Choose software with confidence<\/h3>/);
  assert.match(homepage, /<h3>Ideas &amp; know-how<\/h3>/);
  assert.doesNotMatch(homepage, /<h3>Boztik Stores<\/h3>/, "retired Stores section stays absent");
  assert.match(homepage, /href="\/discover\/"/);
  assert.match(homepage, /href="guides\.html"/);
  assert.doesNotMatch(homepage, /href="stores\.html"/, "homepage has no retired Stores navigation or footer link");
  const ids = (homepage.match(/\bid="[^"]+"/g) ?? []).map((attribute) => attribute.slice(4, -1));
  assert.equal(new Set(ids).size, ids.length, "Homepage HTML IDs are unique");
  assert.match(homepage, /js\/home-discover-picks\.js/);
  assert.match(homepage, /data-discover-picks-tabs/);
  assert.match(homepage, /id="discover-picks-grid" aria-live="off"/);
  assert.match(homepage, /data-discover-picks-status aria-live="off"/);
  assert.doesNotMatch(readSite("js/home-discover-picks.js"), /item\.editors_pick\s*!==\s*true/, "homepage Discover is no longer restricted to editorial picks");
});

await test("homepage Editor's Picks cancel overlapping transitions and announce only manual navigation", async () => {
  class FakeElement {
    children: FakeElement[] = [];
    listeners: Record<string, ((event: any) => void)[]> = {};
    attributes: Record<string, string> = {};
    selectors: Record<string, FakeElement> = {};
    className = "";
    textContent = "";
    hidden = false;
    href = "";
    src = "";
    alt = "";
    onerror: (() => void) | null = null;
    loading = "";
    decoding = "";
    referrerPolicy = "";
    classList = {
      add: (...names: string[]) => { this.setClasses(names, true); },
      remove: (...names: string[]) => { this.setClasses(names, false); },
    };

    constructor(readonly tagName: string) {}

    private setClasses(names: string[], add: boolean) {
      const current = new Set(this.className.split(/\s+/).filter(Boolean));
      names.forEach((name) => add ? current.add(name) : current.delete(name));
      this.className = Array.from(current).join(" ");
    }

    appendChild(child: FakeElement) {
      if (child.tagName === "#fragment") this.children.push(...child.children);
      else this.children.push(child);
      return child;
    }

    replaceChildren(...children: FakeElement[]) {
      this.children = [];
      children.forEach((child) => this.appendChild(child));
    }

    addEventListener(name: string, callback: (event: any) => void) {
      (this.listeners[name] ??= []).push(callback);
    }

    dispatch(name: string, event: any = {}) {
      (this.listeners[name] ?? []).forEach((callback) => callback(event));
    }

    querySelector(selector: string) {
      return this.selectors[selector] ?? null;
    }

    setAttribute(name: string, value: string) {
      this.attributes[name] = value;
    }

    getAttribute(name: string) {
      return this.attributes[name] ?? null;
    }

    contains(target: FakeElement | null) {
      return target === this || this.children.some((child) => child.contains(target));
    }
  }

  const section = new FakeElement("section");
  const tabs = new FakeElement("div");
  const grid = new FakeElement("div");
  const nav = new FakeElement("div");
  const prev = new FakeElement("button");
  const next = new FakeElement("button");
  const status = new FakeElement("span");
  status.setAttribute("aria-live", "off");
  section.selectors = {
    "[data-discover-picks-tabs]": tabs,
    "#discover-picks-grid": grid,
    "[data-discover-picks-nav]": nav,
    "[data-discover-picks-prev]": prev,
    "[data-discover-picks-next]": next,
    "[data-discover-picks-status]": status,
  };
  section.appendChild(tabs);
  section.appendChild(grid);
  section.appendChild(nav);
  nav.appendChild(prev);
  nav.appendChild(status);
  nav.appendChild(next);

  const timeoutTasks = new Map<number, { callback: () => void; delay: number; active: boolean }>();
  const intervalTasks = new Map<number, { callback: () => void; active: boolean }>();
  const frameTasks = new Map<number, { callback: () => void; active: boolean }>();
  let nextTaskId = 0;
  const schedule = (tasks: Map<number, { callback: () => void; active: boolean }>, callback: () => void) => {
    const id = ++nextTaskId;
    tasks.set(id, { callback, active: true });
    return id;
  };
  const documentListeners: Record<string, (() => void)[]> = {};
  const document = {
    visibilityState: "visible",
    activeElement: null as FakeElement | null,
    querySelector: () => section,
    createElement: (tag: string) => new FakeElement(tag),
    createDocumentFragment: () => new FakeElement("#fragment"),
    addEventListener: (name: string, callback: () => void) => { (documentListeners[name] ??= []).push(callback); },
    dispatch: (name: string) => { (documentListeners[name] ?? []).forEach((callback) => callback()); },
  };
  const window = {
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    setTimeout: (callback: () => void, delay: number) => {
      const id = ++nextTaskId;
      timeoutTasks.set(id, { callback, delay, active: true });
      return id;
    },
    clearTimeout: (id: number) => { const task = timeoutTasks.get(id); if (task) task.active = false; },
    setInterval: (callback: () => void) => schedule(intervalTasks, callback),
    clearInterval: (id: number) => { const task = intervalTasks.get(id); if (task) task.active = false; },
    requestAnimationFrame: (callback: () => void) => schedule(frameTasks, callback),
    cancelAnimationFrame: (id: number) => { const task = frameTasks.get(id); if (task) task.active = false; },
  };
  const listingData = {
    items: [
      ...Array.from({ length: 6 }, (_, i) => ({
        id: "news-" + i, slug: "news-" + i, title: "Tech News " + i, summary: "Summary news " + i,
        category: "tech-news", offer_type: "news", publisher: "AI · OpenAI", image_url: "", editors_pick: i === 0,
        starts_at: null, ends_at: null, published_at: 1797100000 - i * 3600,
      })),
      ...Array.from({ length: 6 }, (_, i) => ({
        id: "game-" + i, slug: "game-" + i, title: "Free Game " + i, summary: "Summary game " + i,
        category: i % 2 === 0 ? "free-games" : "game-deals", offer_type: i % 2 === 0 ? "free_to_keep" : "discount",
        publisher: "Epic Games Store", image_url: "", editors_pick: false,
        starts_at: null, ends_at: null, published_at: 1797100000 - i * 3600,
      })),
      ...Array.from({ length: 6 }, (_, i) => ({
        id: "tool-" + i, slug: "tool-" + i, title: "Useful Tool " + i, summary: "Summary tool " + i,
        category: i % 2 === 0 ? "useful-software" : "free-finds", offer_type: "free_software",
        publisher: "Open Source", image_url: "", editors_pick: i === 1,
        starts_at: null, ends_at: null, published_at: 1797100000 - i * 3600,
      })),
    ],
  };
  const fixedDateNow = Date.parse("2026-12-13T12:00:00Z");
  const FixedDate = class extends Date {
    constructor(...args: any[]) { super(...(args.length ? (args as [any]) : [fixedDateNow])); }
    static now() { return fixedDateNow; }
  };
  const context = {
    document,
    window,
    Date: FixedDate,
    location: { hostname: "www.boztik.com", href: "https://www.boztik.com/" },
    URL,
    fetch: (url: string) => Promise.resolve({
      ok: true,
      json: () => Promise.resolve(url.includes("picks.json") ? { picks: [], approvedPicks: [] } : listingData),
    }),
  };

  vm.runInNewContext(readSite("js/home-discover-picks.js"), context);
  await new Promise<void>((resolve) => setImmediate(resolve));

  const headings = () => {
    const found: FakeElement[] = [];
    const visit = (node: FakeElement) => {
      if (node.tagName === "h3") found.push(node);
      node.children.forEach(visit);
    };
    visit(grid);
    return found.map((node) => node.textContent);
  };
  const runTimeout = (delay: number) => {
    const active = Array.from(timeoutTasks.values()).filter((task) => task.active && task.delay === delay);
    assert.equal(active.length, 1, "only one transition timeout is pending");
    active[0]!.active = false;
    active[0]!.callback();
  };
  const runFrames = () => {
    for (let i = 0; i < 3; i += 1) {
      const active = Array.from(frameTasks.values()).filter((task) => task.active);
      active.forEach((task) => { task.active = false; task.callback(); });
    }
  };

  const group0 = headings();
  assert.equal(group0.length, 3, "Daily Mix shows 3 balanced cards");
  assert.equal(tabs.children.length, 4, "4 Discover group tabs are rendered");
  assert.equal(status.getAttribute("aria-live"), "off");
  next.dispatch("click");
  next.dispatch("click");
  assert.equal(Array.from(timeoutTasks.values()).filter((task) => task.active && task.delay === 240).length, 1);
  assert.ok(Array.from(timeoutTasks.values()).some((task) => !task.active && task.delay === 240), "the superseded transition was cancelled");
  runTimeout(240);
  runFrames();
  const group2 = headings();
  assert.equal(group2.length, 3, "Gaming & Freebies shows 3 cards");
  assert.match(status.textContent, /^Gaming & Freebies · 3 of 4$/);
  assert.equal(status.getAttribute("aria-live"), "polite", "manual navigation is announced");

  next.dispatch("click");
  runTimeout(240);
  runFrames();
  const group3 = headings();
  assert.equal(group3.length, 3, "Tools & Software shows 3 cards");

  section.dispatch("keydown", { key: "ArrowRight", preventDefault: () => {} });
  runTimeout(240);
  runFrames();
  assert.deepEqual(headings(), group0, "keyboard navigation wraps back to Daily Mix");

  const activeInterval = () => Array.from(intervalTasks.values()).filter((task) => task.active);
  assert.equal(activeInterval().length, 1);
  activeInterval()[0]!.callback();
  assert.equal(status.getAttribute("aria-live"), "off", "automatic rotation is not announced");
  runTimeout(240);
  runFrames();
  const group1 = headings();
  assert.equal(group1.length, 3, "automatic rotation advances to Tech & AI");

  const allShown = [...group0, ...group1, ...group2, ...group3];
  assert.equal(new Set(allShown).size, 12, "all 12 items across the 4 homepage groups are unique");
  assert.ok(allShown.some((t) => t.startsWith("Free Game ")), "non-editorial free games appear on the homepage");
  assert.ok(allShown.some((t) => t.startsWith("Tech News ")), "tech news appears on the homepage");

  const queuedAutomaticTick = activeInterval()[0]!.callback;
  section.dispatch("mouseenter");
  assert.equal(activeInterval().length, 0, "hover pauses automatic rotation");
  section.dispatch("focusin");
  assert.equal(activeInterval().length, 0, "focus remains paused while hovered");
  queuedAutomaticTick();
  assert.deepEqual(headings(), group1, "a queued tick cannot rotate while paused");
  section.dispatch("mouseleave");
  assert.equal(activeInterval().length, 0, "leaving hover does not resume while focus remains inside");
  document.activeElement = new FakeElement("outside");
  section.dispatch("focusout");
  runTimeout(0);
  assert.equal(activeInterval().length, 1, "rotation resumes after both hover and focus clear");

  const secondQueuedAutomaticTick = activeInterval()[0]!.callback;
  section.dispatch("focusin");
  section.dispatch("mouseenter");
  assert.equal(activeInterval().length, 0, "focus and hover both pause automatic rotation");
  document.activeElement = new FakeElement("outside");
  section.dispatch("focusout");
  runTimeout(0);
  assert.equal(activeInterval().length, 0, "leaving focus does not resume while hover remains");
  secondQueuedAutomaticTick();
  assert.deepEqual(headings(), group1, "a queued tick cannot rotate while hover remains");
  section.dispatch("mouseleave");
  assert.equal(activeInterval().length, 1, "rotation resumes after both focus and hover clear");

  document.visibilityState = "hidden";
  document.dispatch("visibilitychange");
  assert.equal(activeInterval().length, 0, "a hidden tab pauses automatic rotation");
  document.visibilityState = "visible";
  document.dispatch("visibilitychange");
  assert.equal(activeInterval().length, 1, "rotation resumes when the tab becomes visible");

  // Deterministic 24-hour check: same day produces identical group0; next day rotates.
  const runOnDay = async (isoDay: string) => {
    const ms = Date.parse(isoDay + "T12:00:00Z");
    const DayDate = class extends Date {
      constructor(...args: any[]) { super(...(args.length ? (args as [any]) : [ms])); }
      static now() { return ms; }
    };
    const g2 = new FakeElement("div");
    const s2 = new FakeElement("section");
    const st2 = new FakeElement("span");
    const n2 = new FakeElement("div");
    s2.selectors = {
      "[data-discover-picks-tabs]": new FakeElement("div"),
      "#discover-picks-grid": g2,
      "[data-discover-picks-nav]": n2,
      "[data-discover-picks-prev]": new FakeElement("button"),
      "[data-discover-picks-next]": new FakeElement("button"),
      "[data-discover-picks-status]": st2,
    };
    const isoWindow = {
      matchMedia: () => ({ matches: false, addEventListener: () => {} }),
      setTimeout: () => 0, clearTimeout: () => {},
      setInterval: () => 0, clearInterval: () => {},
      requestAnimationFrame: () => 0, cancelAnimationFrame: () => {},
    };
    vm.runInNewContext(readSite("js/home-discover-picks.js"), {
      document: { ...document, querySelector: () => s2 },
      window: isoWindow,
      Date: DayDate,
      location: context.location,
      URL,
      fetch: context.fetch,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const titles: string[] = [];
    const visit = (n: FakeElement) => { if (n.tagName === "h3") titles.push(n.textContent); n.children.forEach(visit); };
    visit(g2);
    return titles;
  };
  assert.deepEqual(await runOnDay("2026-12-13"), group0, "same UTC day stays deterministic across refreshes");
  assert.notDeepEqual(await runOnDay("2026-12-14"), group0, "next UTC day rotates the homepage selection");
});

await test("REGRESSION 1: a collector re-run never overwrites facts an administrator edited or approved by hand", async () => {
  const { env, db } = await makeEnv();
  const src = sourceById("epic-free")!;
  await collectSource(env, src, now, fetcherFor(epicBody(epicElement())));
  const id = (db.raw.prepare("SELECT id FROM discover_items").get() as any).id;
  await admin(env, "PATCH", "items/" + id, { action: "approve" });
  // The administrator corrects the facts and marks the item edited.
  db.raw.prepare("UPDATE discover_items SET edited=1, price_minor=1234, original_minor=5678, currency='USD', discount_percent=77, ends_at=?, image_url='https://cdn1.epicgames.com/mine.jpg' WHERE id=?").run(now + 5000, id);
  await collectSource(env, src, now + 600, fetcherFor(epicBody(epicElement({ price: { totalPrice: { originalPrice: 99900, discountPrice: 0, currencyCode: "ZAR" } } }))));
  const a = row(db, id);
  assert.deepEqual([a.price_minor, a.original_minor, a.currency, a.discount_percent, a.ends_at, a.image_url], [1234, 5678, "USD", 77, now + 5000, "https://cdn1.epicgames.com/mine.jpg"]);
  assert.equal(a.last_verified_at, now + 600, "verification still refreshes");
  // An item approved by hand (auto_published=0) but never edited is protected the same way.
  db.raw.prepare("UPDATE discover_items SET edited=0, auto_published=0, price_minor=111, ends_at=? WHERE id=?").run(now + 9000, id);
  await collectSource(env, src, now + 1200, fetcherFor(epicBody(epicElement())));
  const b = row(db, id);
  assert.equal(b.price_minor, 111);
  assert.equal(b.ends_at, now + 9000);
});

await test("REGRESSION 1b: an untouched automatic item still refreshes, and a source that omits a value never blanks one we hold", async () => {
  const { env, db } = await makeEnv();
  const src = sourceById("epic-free")!;
  await collectSource(env, src, now, fetcherFor(epicBody(epicElement())));
  const id = (db.raw.prepare("SELECT id FROM discover_items").get() as any).id;
  db.raw.prepare("UPDATE discover_items SET auto_published=1, edited=0 WHERE id=?").run(id);
  const newEnd = now + 172800;
  await collectSource(env, src, now + 600, fetcherFor(epicBody(epicElement({ promotions: { promotionalOffers: [{ promotionalOffers: [{ startDate: iso(now - 3600), endDate: iso(newEnd), discountSetting: { discountPercentage: 0 } }] }] } }))));
  assert.equal(row(db, id).ends_at, newEnd);
  db.raw.prepare("UPDATE discover_items SET currency='ZAR' WHERE id=?").run(id);
  const { storeCandidates: store } = await import("../src/lib/discover-collect.ts");
  const c = parseEpic(epicBody(epicElement()), now)[0]!;
  await store(env, src, [{ ...c, currency: null, endsAt: null }], now + 700);
  const r = row(db, id);
  assert.equal(r.currency, "ZAR");
  assert.equal(r.ends_at, newEnd);
});

await test("REGRESSION 2: every unapproved candidate expires after 24 hours without deleting its audit record", async () => {
  const { env, db } = await makeEnv();
  const old = now - 40 * 86400;
  const manualDraft = insertItem(db, { source_id: "manual", status: "pending", auto_published: 0, published_at: null, first_seen_at: old, ends_at: now - 86400 });
  const editedFeed = insertItem(db, { source_id: "mobile-androidcentral", status: "pending", auto_published: 0, edited: 1, published_at: null, first_seen_at: old, offer_type: "news", category: "tech-news" });
  const stalePending = insertItem(db, { source_id: "mobile-androidcentral", status: "pending", auto_published: 0, published_at: null, first_seen_at: now - 86400, offer_type: "news", category: "tech-news" });
  const freshPending = insertItem(db, { source_id: "manual", status: "pending", auto_published: 0, published_at: null, first_seen_at: now - 23 * 3600 });
  const endedPending = insertItem(db, { source_id: "manual", status: "pending", auto_published: 0, published_at: null, first_seen_at: now - 3600, ends_at: now - 1 });
  const publishedOffer = insertItem(db, { source_id: "manual", status: "published", auto_published: 0, published_at: now - 40 * 86400, first_seen_at: old });
  const manualRejected = insertItem(db, { source_id: "manual", status: "rejected", auto_published: 0, published_at: null, updated_at: now - 200 * 86400 });
  const editedRejected = insertItem(db, { source_id: "mobile-androidcentral", status: "rejected", auto_published: 0, edited: 1, published_at: null, updated_at: now - 200 * 86400, offer_type: "news", category: "tech-news" });
  const staleRejected = insertItem(db, { source_id: "mobile-androidcentral", status: "rejected", auto_published: 0, published_at: null, updated_at: now - 200 * 86400, offer_type: "news", category: "tech-news" });
  await expireAndPrune(env, now);
  for (const expired of [manualDraft, editedFeed, stalePending, endedPending]) {
    assert.ok(row(db, expired.id), "expired record retained: " + expired.id);
    assert.equal(row(db, expired.id).status, "expired", "expired regardless of manual/edited origin: " + expired.id);
  }
  for (const kept of [freshPending, publishedOffer, manualRejected, editedRejected]) assert.ok(row(db, kept.id), "kept " + kept.id);
  assert.equal(row(db, freshPending.id).status, "pending", "a candidate younger than 24 hours remains pending");
  assert.equal(row(db, publishedOffer.id).status, "published", "published offers are not affected by moderation expiry");
  assert.equal(row(db, staleRejected.id), undefined, "the separate long-term rejected-record retention still applies");
  const denied = await admin(env, "PATCH", "items/" + stalePending.id, { action: "approve" });
  assert.equal(denied.status, 409, "an expired unapproved candidate cannot be revived through the approval endpoint");
});

await test("automated news expires after 24 hours and old expired records and analytics are pruned safely", async () => {
  const { env, db } = await makeEnv();
  const oldNews = insertItem(db, { source_id: "mobile-androidcentral", news_stream: "tech", offer_type: "news", category: "tech-news", published_at: now - 27 * 3600, updated_at: now - 27 * 3600 });
  const freshNews = insertItem(db, { source_id: "mobile-androidcentral", news_stream: "tech", offer_type: "news", category: "tech-news", published_at: now - 10 * 3600 });
  const softwareRelease = insertItem(db, { source_id: "release-obs", offer_type: "free_software", category: "useful-software", published_at: now - 46 * 86400, updated_at: now - 46 * 86400 });
  assert.equal((await items(env)).some((x: any) => x.id === oldNews.id), false, "news older than 24h is hidden from public list immediately");
  assert.equal(((await (await pub(env, "item/" + oldNews.slug)).json()) as any).state, "ended");
  await expireAndPrune(env, now);
  assert.equal(row(db, oldNews.id).status, "expired");
  assert.equal(row(db, freshNews.id).status, "published");
  assert.equal(row(db, softwareRelease.id).status, "published", "software releases do not auto-expire like 24h news");

  const oldExpiredDeal = insertItem(db, { status: "expired", source_id: "steam-deals", offer_type: "discount", updated_at: now - 91 * 86400 });
  const recentExpiredDeal = insertItem(db, { status: "expired", source_id: "steam-deals", offer_type: "discount", updated_at: now - 30 * 86400 });
  const manualExpiredDeal = insertItem(db, { status: "expired", source_id: "manual", offer_type: "discount", updated_at: now - 400 * 86400 });
  const editedExpiredDeal = insertItem(db, { status: "expired", source_id: "steam-deals", offer_type: "discount", edited: 1, updated_at: now - 400 * 86400 });
  const addMetric = db.raw.prepare("INSERT INTO discover_metrics_daily (item_id,day,views,clicks) VALUES (?, ?, 2, 1)");
  const metricDay = new Date((now - 10 * 86400) * 1000).toISOString().slice(0, 10);
  for (const item of [oldNews, oldExpiredDeal]) addMetric.run(item.id, metricDay);
  await expireAndPrune(env, now);
  assert.equal(row(db, oldExpiredDeal.id), undefined, "expired feed deal older than 90 days is pruned");
  assert.ok(row(db, recentExpiredDeal.id), "recent expired deal remains available for admin review");
  assert.ok(row(db, manualExpiredDeal.id), "manually entered record is protected");
  assert.ok(row(db, editedExpiredDeal.id), "copy-edited expired feed record is protected");

  await expireAndPrune(env, now + 15 * 86400);
  assert.equal(row(db, oldNews.id), undefined, "expired news record is pruned after retention window");
  assert.equal((db.raw.prepare("SELECT COUNT(*) AS n FROM discover_metrics_daily WHERE item_id IN (?,?)").get(oldExpiredDeal.id, oldNews.id) as any).n, 0);
});

await test("REGRESSION 3: open-ended offers without an end date expire under the documented policy; nothing invents a date", async () => {
  const { env, db } = await makeEnv();
  const feedFresh = insertItem(db, { last_verified_at: now - FEED_CONFIRM_SEC + 60 });
  const feedLapsed = insertItem(db, { last_verified_at: now - FEED_CONFIRM_SEC - 60 });
  const manualFresh = insertItem(db, { source_id: "manual", auto_published: 0, last_verified_at: now - MANUAL_CONFIRM_SEC + 60 });
  const manualLapsed = insertItem(db, { source_id: "manual", auto_published: 0, last_verified_at: now - MANUAL_CONFIRM_SEC - 60 });
  const discountLapsed = insertItem(db, { source_id: "manual", auto_published: 0, offer_type: "discount", last_verified_at: now - MANUAL_CONFIRM_SEC - 60 });
  const trialLapsed = insertItem(db, { source_id: "manual", auto_published: 0, offer_type: "free_trial", last_verified_at: now - MANUAL_CONFIRM_SEC - 60 });
  const evergreen = insertItem(db, { source_id: "manual", auto_published: 0, offer_type: "free_software", category: "useful-software", last_verified_at: now - 400 * 86400 });
  const withEnd = insertItem(db, { source_id: "manual", auto_published: 0, ends_at: now + 3600, last_verified_at: now - 400 * 86400 });
  // An offer WITH an end date follows that date, whatever its verification age.
  const ids = (await items(env)).map((i: any) => i.id);
  // Hidden by the public API immediately, before any cron runs.
  for (const hidden of [feedLapsed, manualLapsed, discountLapsed, trialLapsed]) assert.ok(!ids.includes(hidden.id), "hidden: " + hidden.id);
  for (const shown of [feedFresh, manualFresh, evergreen, withEnd]) assert.ok(ids.includes(shown.id), "shown: " + shown.id);
  assert.equal(((await (await pub(env, "item/" + manualLapsed.slug)).json()) as any).state, "unconfirmed");
  await expireAndPrune(env, now);
  for (const gone of [feedLapsed, manualLapsed, discountLapsed, trialLapsed]) assert.equal(row(db, gone.id).status, "expired");
  for (const live of [feedFresh, manualFresh, evergreen]) assert.equal(row(db, live.id).status, "published");
  for (const r of [feedLapsed, manualLapsed]) assert.equal(row(db, r.id).ends_at, null, "no end date was invented");
  // Verify revives a lapsed manual offer, and the policy applies again afterwards.
  db.raw.prepare("UPDATE discover_items SET status='published' WHERE id=?").run(manualLapsed.id);
  assert.equal((await admin(env, "PATCH", "items/" + manualLapsed.id, { action: "verify" })).status, 200);
  assert.ok((await items(env)).some((i: any) => i.id === manualLapsed.id));
});

await test("Steam: one failing appdetails call keeps the apps that verified; every call failing is a source error", async () => {
  const { env, db } = await makeEnv();
  const src = sourceById("steam-free")!;
  const search = { items: [{ name: "A", logo: "https://x/steam/apps/1001/capsule.jpg" }, { name: "B", logo: "https://x/steam/apps/1002/capsule.jpg" }] };
  const good = { "1002": { success: true, data: { type: "game", name: "B Game", price_overview: { currency: "ZAR", initial: 10000, discount_percent: 100 } } } };
  const fetcher = async (url: string) => {
    if (url.includes("appids=1001")) return new Response("boom", { status: 500 });
    if (url.includes("appids=1002")) return new Response(JSON.stringify(good));
    return new Response(JSON.stringify(search));
  };
  const r = await collectSource(env, src, now, fetcher as any);
  assert.equal(r.ok, true);
  assert.equal(r.added, 1);
  assert.equal((db.raw.prepare("SELECT status FROM discover_items").get() as any).status, "pending", "Steam giveaways await manual review");
  db.raw.prepare("UPDATE discover_items SET status='published', published_at=?").run(now);
  const allFail = async (url: string) => url.includes("appdetails") ? new Response("x", { status: 500 }) : new Response(JSON.stringify(search));
  const bad = await collectSource(env, sourceById("steam-free")!, now + 7 * 3600, allFail as any);
  assert.equal(bad.ok, false);
  assert.equal((db.raw.prepare("SELECT status FROM discover_items").get() as any).status, "published", "existing item untouched by a failed run");
});

await test("a source claims its next slot before fetching (a killed run cannot be retried every tick)", async () => {
  const { env, db } = await makeEnv();
  const src = sourceById("epic-free")!;
  const fetcher = async () => { throw new Error("killed"); };
  await collectSource(env, src, now, fetcher as any);
  assert.ok((db.raw.prepare("SELECT next_due_at n FROM discover_sources WHERE id='epic-free'").get() as any).n >= now + 3600);
});

await test("public list: busy categories cannot crowd out others (per-category cap)", async () => {
  const { env, db } = await makeEnv();
  for (let i = 0; i < 130; i++) insertItem(db, { source_id: "manual", auto_published: 0, offer_type: "free_resource", category: "free-finds", published_at: now - i });
  const lone = insertItem(db, { source_id: "manual", auto_published: 0, offer_type: "free_resource", category: "useful-software", published_at: now - 99999 });
  const list = await items(env);
  assert.ok(list.some((i: any) => i.id === lone.id));
  assert.equal(list.filter((i: any) => i.category === "free-finds").length, 40);
});

await test("plainText strips tags in linear time on hostile input", () => {
  const t0 = Date.now();
  assert.equal(typeof plainText("<".repeat(100000), 140), "string");
  assert.equal(plainText("a <b>bold</b> c", 50), "a bold c");
  assert.ok(Date.now() - t0 < 500);
});

await test("admin cannot blank an item's title", async () => {
  const { env, db } = await makeEnv();
  const it = insertItem(db, { source_id: "manual", auto_published: 0, status: "pending", published_at: null });
  assert.equal((await admin(env, "PATCH", "items/" + it.id, { title: "   " })).status, 422);
});

await test("Editor's Picks stay unpublished by default: nothing approved, no badge, page noindex and out of the sitemap", () => {
  const picks = JSON.parse(readSite("discover/data/picks.json"));
  assert.deepEqual(picks.approvedPicks, []);
  for (const f of ["discover/index.html", "discover/editors-picks/index.html"]) {
    assert.ok(existsSync(new URL(f, ROOT)), f + " exists");
    assert.ok(!readSite(f).includes("dc-badge--pick"), "no pick badge on " + f);
  }
  const ep = readSite("discover/editors-picks/index.html");
  assert.match(ep, /noindex/);
  assert.match(ep, /No Editor.s Picks have been published yet/);
  assert.ok(!readSite("sitemap.xml").includes("/discover/editors-picks/"));
});

await test("darktable, KeePassXC and Squoosh are held back: no page, listing, sitemap entry or link anywhere on the public site", () => {
  const picks = JSON.parse(readSite("discover/data/picks.json"));
  for (const slug of ["darktable", "keepassxc", "squoosh"]) {
    assert.equal(picks.picks.find((p: any) => p.slug === slug)?.held, true, slug + " is flagged held");
    assert.ok(!existsSync(new URL(`discover/item/${slug}/index.html`, ROOT)), slug + " page must not exist");
  }
  for (const f of ["sitemap.xml", "discover/index.html", "discover/free-finds/index.html", "discover/useful-software/index.html", "discover/editors-picks/index.html",
    ...["bitwarden", "gimp", "inkscape", "krita", "photopea"].map((s) => `discover/item/${s}/index.html`)]) {
    const t = readSite(f);
    assert.ok(!/\/discover\/item\/(darktable|keepassxc|squoosh)\//.test(t), "no link to a held item in " + f);
    if (f !== "discover/item/krita/index.html") assert.ok(!/KeePassXC|Squoosh|darktable/.test(t), "no mention in " + f);
  }
});

await test("published software guides explain the limits of official-source verification", () => {
  const picks = JSON.parse(readSite("discover/data/picks.json"));
  const published = picks.picks.filter((p: any) => p.held !== true);
  assert.ok(published.length > 0, "at least one published software guide exists");
  for (const pick of published) {
    const html = readSite(`discover/item/${pick.slug}/index.html`);
    assert.match(html, /What “Verified guide” means/, pick.slug + " must explain the verification label");
    assert.match(html, /not mean Boztik has performed a hands-on benchmark, independent security audit or compatibility test/, pick.slug + " must not imply independent testing");
  }
});

await test("Discover software cards use the accurate verified-guide label, not an editorial-pick label", () => {
  for (const f of ["discover/index.html", "discover/useful-software/index.html", "discover/free-finds/index.html", "discover/item/gimp/index.html", "discover/item/krita/index.html", "discover/item/inkscape/index.html", "discover/item/bitwarden/index.html", "discover/item/photopea/index.html"]) {
    const html = readSite(f);
    assert.ok(!html.includes("Verified pick"), "avoid implying an editorial selection in " + f);
    if (html.includes("dc-card--static dc-card--software")) {
      assert.ok(html.includes('class="dc-badge dc-badge--verified">Verified guide</span>'), "use the guide verification label in " + f);
    }
  }
});

await test("homepage showcase CSS only stacks slides when JavaScript is running (html.js), never keyed to a late class", () => {
  const css = readSite("homepage-showcase.css");
  assert.match(css, /html\.js \.homepage \.showcase/);
  assert.ok(!/\.homepage \.showcase\.is-ready/.test(css), "layout must not depend on .is-ready");
});


// ---------------------------------------------------------------------------------------------------------------
// Second review round: admin integrity, analytics integrity, Steam promotion identity.
// ---------------------------------------------------------------------------------------------------------------
import { STEAM_NEW_PROMOTION_GAP_SEC } from "../src/lib/discover-collect.ts";

await test("Approve with unsaved edits: edits and approval are applied together to the latest saved version", async () => {
  const { env, db } = await makeEnv();
  const it = insertItem(db, { source_id: "manual", auto_published: 0, status: "pending", published_at: null, title: "Old title", offer_type: "free_software", category: "useful-software" });
  db.raw.prepare("UPDATE discover_items SET summary='Saved summary that is comfortably longer than forty characters.' WHERE id=?").run(it.id);
  // Another admin tab saved a newer summary in the meantime; the edit below only touches the title.
  db.raw.prepare("UPDATE discover_items SET summary='Newest saved summary, written in another tab, long enough to publish.' WHERE id=?").run(it.id);
  const res = await admin(env, "PATCH", "items/" + it.id, { title: "Edited title", action: "approve" });
  assert.equal(res.status, 200);
  const r = row(db, it.id);
  assert.equal(r.title, "Edited title", "unsaved edit was kept");
  assert.equal(r.status, "published");
  assert.match(r.summary, /^Newest saved summary/, "fields not edited keep the latest saved value");
  assert.equal(r.edited, 1);
  // An invalid edit refuses the approval and publishes nothing.
  const bad = insertItem(db, { source_id: "manual", auto_published: 0, status: "pending", published_at: null, offer_type: "free_software", category: "useful-software" });
  assert.equal((await admin(env, "PATCH", "items/" + bad.id, { title: "", action: "approve" })).status, 422);
  assert.equal(row(db, bad.id).status, "pending");
});

await test("overview 'Active' counts only items visitors can see", async () => {
  const { env, db } = await makeEnv();
  const shown = insertItem(db, { source_id: "manual", auto_published: 0, offer_type: "free_software", category: "useful-software" });
  const hiddenUnavailable = insertItem(db, { source_id: "manual", auto_published: 0, offer_type: "free_software", category: "useful-software" });
  db.raw.prepare("UPDATE discover_items SET availability='unavailable' WHERE id=?").run(hiddenUnavailable.id);
  insertItem(db, { last_verified_at: now - VERIFY_STALE_SEC - 100 });                                   // auto item not re-verified
  insertItem(db, { source_id: "manual", auto_published: 0, last_verified_at: now - MANUAL_CONFIRM_SEC - 100 }); // lapsed open-ended
  insertItem(db, { source_id: "manual", auto_published: 0, offer_type: "news", category: "tech-news", published_at: now - 50 * 86400 }); // old news
  const publicCount = (await items(env)).length;
  const active = ((await (await admin(env, "GET", "overview")).json()) as any).counts.active;
  assert.equal(publicCount, 1);
  assert.equal(active, publicCount, "Active equals what the public API shows");
  assert.ok(shown.id);
});

await test("expiring candidates match the items that are actually visible to visitors", async () => {
  const { env, db } = await makeEnv();
  const visible = insertItem(db, { source_id: "manual", auto_published: 0, offer_type: "free_software", category: "useful-software", ends_at: now + 3600 });
  const unavailable = insertItem(db, { source_id: "manual", auto_published: 0, offer_type: "free_software", category: "useful-software", ends_at: now + 3600 });
  db.raw.prepare("UPDATE discover_items SET availability='unavailable' WHERE id=?").run(unavailable.id);
  insertItem(db, { source_id: "epic-free", auto_published: 1, edited: 0, last_verified_at: now - VERIFY_STALE_SEC - 1, ends_at: now + 3600 });
  insertItem(db, { source_id: "manual", auto_published: 0, offer_type: "free_software", category: "useful-software", ends_at: now + 4 * 86400 });
  const response = await admin(env, "GET", "items?status=expiring");
  assert.equal(response.status, 200);
  const listed = ((await response.json()) as any).items;
  assert.deepEqual(listed.map((item: any) => item.id), [visible.id]);
});

await test("source health never reports an attempted source with no successful collection as healthy", async () => {
  const { env, db } = await makeEnv();
  db.raw.prepare("INSERT INTO discover_sources(id, last_attempt_at, last_success_at, consecutive_failures) VALUES(?,?,NULL,0)")
    .run("epic-free", now);
  db.raw.prepare("INSERT INTO discover_sources(id, last_attempt_at, last_success_at, consecutive_failures, last_error) VALUES(?,?,NULL,2,?)")
    .run("steam-free", now, "Upstream timeout");
  db.raw.prepare("INSERT INTO discover_sources(id, enabled) VALUES(?,0)").run("steam-deals");
  db.raw.prepare("INSERT INTO discover_sources(id, last_attempt_at, last_success_at, consecutive_failures) VALUES(?,?,?,0)")
    .run("mobile-androidcentral", now, now - 60);
  const overview = (await (await admin(env, "GET", "overview")).json()) as any;
  const health = Object.fromEntries(overview.sources.map((s: any) => [s.id, s.health]));
  assert.equal(health["epic-free"], "outdated", "interrupted first run has no successful collection");
  assert.equal(health["steam-free"], "failing", "recorded failures remain failing");
  assert.equal(health["steam-deals"], "paused", "disabled sources remain paused");
  assert.equal(health["mobile-androidcentral"], "ok", "recent successful source remains healthy");
});

await test("ANALYTICS: duplicate, retried or replayed events are counted once; missing event id is rejected", async () => {
  const { env, db } = await makeEnv();
  const it = insertItem(db, { source_id: "manual", auto_published: 0, offer_type: "free_software", category: "useful-software" });
  const post = (body: any) => pub(env, "event", { method: "POST", headers: { "Content-Type": "text/plain", Origin: "https://www.boztik.com" }, body: JSON.stringify(body) });
  const ev = { id: it.id, type: "click", eid: "deadbeefdeadbeef01" };
  assert.equal(((await (await post(ev)).json()) as any).counted, true);
  for (let i = 0; i < 5; i++) assert.equal(((await (await post(ev)).json()) as any).counted, false, "replay " + i);
  assert.equal(((await (await post({ ...ev, type: "view" })).json()) as any).counted, false, "same id cannot be reused for another type");
  assert.equal((await post({ id: it.id, type: "click" })).status, 422, "no event id");
  assert.equal((await post({ ...ev, eid: "not hex!" })).status, 422);
  const m = db.raw.prepare("SELECT SUM(clicks) c, SUM(views) v FROM discover_metrics_daily").get() as any;
  assert.deepEqual([m.c, m.v], [1, 0]);
  // Event ids are forgotten after two days.
  db.raw.prepare("UPDATE discover_event_seen SET seen_at=?").run(now - 3 * 86400);
  await expireAndPrune(env, now);
  assert.equal((db.raw.prepare("SELECT COUNT(*) n FROM discover_event_seen").get() as any).n, 0);
});

await test("Steam: a repeated sighting is the same promotion; a return after a long gap is a new one and is not suppressed", async () => {
  const { env, db } = await makeEnv();
  const src = sourceById("steam-free")!;
  const search = { items: [{ name: "A", logo: "https://x/steam/apps/2001/capsule.jpg" }] };
  const detail = { "2001": { success: true, data: { type: "game", name: "A Game", price_overview: { currency: "ZAR", initial: 10000, discount_percent: 100 } } } };
  const fetcher = async (url: string) => new Response(JSON.stringify(url.includes("appdetails") ? detail : search));
  assert.equal((await collectSource(env, src, now, fetcher as any)).added, 1);
  assert.equal((await collectSource(env, src, now + 6 * 3600, fetcher as any)).added, 0, "repeat sighting");
  assert.equal((await collectSource(env, src, now + 3 * 86400, fetcher as any)).added, 0, "still the same promotion after an outage");
  assert.equal((db.raw.prepare("SELECT COUNT(*) n FROM discover_items").get() as any).n, 1);
  // The promotion ends (item expires), and the app is free again weeks later.
  await expireAndPrune(env, now + 3 * 86400 + 5 * 86400);
  const later = now + 3 * 86400 + STEAM_NEW_PROMOTION_GAP_SEC + 86400;
  await expireAndPrune(env, later);
  assert.equal((await collectSource(env, src, later, fetcher as any)).added, 1, "new promotion becomes a new item");
  const rows = db.raw.prepare("SELECT dedupe_key, status FROM discover_items ORDER BY first_seen_at").all() as any[];
  assert.equal(rows.length, 2);
  assert.equal(rows[0].status, "expired");
  assert.equal(rows[1].status, "pending", "new Steam promotion enters pending queue for manual approval");
  // Repeated sightings of the new promotion keep updating it.
  assert.equal((await collectSource(env, src, later + 6 * 3600, fetcher as any)).added, 0);
  assert.equal((db.raw.prepare("SELECT COUNT(*) n FROM discover_items").get() as any).n, 2);
  // A rejected promotion stays rejected while it is still running.
  db.raw.prepare("UPDATE discover_items SET status='rejected' WHERE status='pending'").run();
  await collectSource(env, src, later + 12 * 3600, fetcher as any);
  assert.equal((db.raw.prepare("SELECT COUNT(*) n FROM discover_items WHERE status='published'").get() as any).n, 0);
});

await test("Discover source mix: gaming, AI, mobile and OS feeds are categorised, CISA removed, and Android Central added", () => {
  assert.ok(!SOURCES.some((s) => s.id === "news-bleeping"), "CISA source removed");
  assert.ok(!SOURCES.some((s) => s.id === "news-cloudflare"));
  assert.ok(!SOURCES.some((s) => s.id === "news-github"), "GitHub Blog news removed");
  for (const id of ["game-pcgamer", "game-gamespot", "game-gamedeveloper", "ai-openai", "ai-huggingface", "ai-deepmind", "mobile-apple", "mobile-samsung", "mobile-androidcentral", "mobile-androidauthority", "os-android", "os-apple", "os-windows", "os-chrome", "os-ubuntu"]) {
    assert.ok(SOURCES.some((s) => s.id === id), "missing source " + id);
  }
  for (const id of ["game-pcgamer", "game-gamespot", "game-gamedeveloper"]) assert.equal(sourceById(id)!.newsStream, "gaming");
  for (const id of ["mobile-androidcentral", "mobile-androidauthority", "os-android", "mobile-samsung", "mobile-apple", "os-windows", "ai-openai", "ai-huggingface", "ai-deepmind"]) {
    assert.equal(sourceById(id)!.newsStream, "tech");
  }
  assert.match(sourceById("mobile-apple")!.publisher, /^Mobile ·/);
  assert.match(sourceById("os-android")!.publisher, /^OS ·/);
  const imageFeed = `<rss><channel><item><title>iOS update</title><link>https://www.apple.com/newsroom/example/</link><pubDate>${new Date(now * 1000).toUTCString()}</pubDate><media:content url="https://www.apple.com/newsroom/images/example.jpg" medium="image"/></item></channel></rss>`;
  const imageCandidate = parseFeed(imageFeed, sourceById("mobile-apple")!, now)[0]!;
  assert.equal(imageCandidate.imageUrl, "https://www.apple.com/newsroom/images/example.jpg");
  const unsafeImageFeed = imageFeed.replace("https://www.apple.com/newsroom/images/example.jpg", "https://untrusted.example/image.jpg");
  assert.equal(parseFeed(unsafeImageFeed, sourceById("mobile-apple")!, now)[0]!.imageUrl, "");
  const samsungFeed = '<rss><channel><item><title>Samsung announces a new home appliance</title><link>https://news.samsung.com/global/example/</link></item></channel></rss>';
  assert.equal(parseFeed(samsungFeed, sourceById("mobile-samsung")!, now).length, 0, "Samsung newsroom non-mobile stories are filtered");
  const galaxyFeed = samsungFeed.replace("Samsung announces a new home appliance", "Samsung introduces the Galaxy S series");
  assert.equal(parseFeed(galaxyFeed, sourceById("mobile-samsung")!, now).length, 1, "Samsung Galaxy releases are retained");
  const macFeed = imageFeed.replace("iOS update", "New MacBook Pro announced");
  assert.equal(parseFeed(macFeed, sourceById("mobile-apple")!, now).length, 0, "Apple newsroom non-mobile stories are filtered");
  assert.equal(sourceById("steam-free-play")!.category, "free-games");
  const body = { "321": { success: true, data: { type: "game", is_free: true, name: "Fresh Free Game",
    short_description: "A new free-to-play game", release_date: { date: "Dec 2026" },
    header_image: "https://cdn.cloudflare.steamstatic.com/steam/apps/321/header.jpg" } } };
  const game = parseSteamFreeToPlay(body, "321")!;
  assert.equal(game.offerType, "free_to_play");
  assert.equal(game.autoPublish, false);
  assert.equal(game.category, "free-games");
  assert.match(game.summary, /Optional purchases/);
  assert.equal(parseSteamFreeToPlay({ "321": { success: true, data: { type: "game", is_free: false, name: "Paid" } } }, "321"), null);
  assert.equal(parseSteamFreeToPlay({ "321": { success: true, data: { type: "dlc", is_free: true, name: "DLC" } } }, "321"), null);
});

// ---------------------------------------------------------------------------------------------------------------
// Boztik Discover 2.0: Automated 24h Tech & Gaming News, Editorial Synthesis, Software Discoveries & Command Centre
// ---------------------------------------------------------------------------------------------------------------
import { scoreNewsCandidate, selectTopNews, synthesizeEditorialCopy } from "../src/lib/discover-editorial.ts";
import { parseFlathub } from "../src/lib/discover-sources.ts";
import { MAX_DAILY_SOFTWARE_CANDIDATES, NEWS_MAX_PER_STREAM, refreshNewsPipeline } from "../src/lib/discover-collect.ts";

await test("Discover 2.0 news: Android Central, Android Authority & Gaming feeds rank, cap at 10 per stream, replace atomically at 24h and preserve fallback on outage", async () => {
  const { env, db } = await makeEnv();
  const techTopics = ["Pixel camera sensor", "Galaxy fold hinge", "Android 18 audio", "Wear OS battery", "Chrome tab groups", "Play Store billing", "Snapdragon thermal tuning", "Material You widgets", "Gemini assistant shortcuts", "Bluetooth Auracast sharing", "Passkey biometric login", "RCS messaging encryption", "Tablet split screen", "Nearby Share speed"];
  const gameTopics = ["Baldur RPG expansion", "Unreal Engine shader cache", "Steam Deck OLED firmware", "Godot 4 physics engine", "Indie roguelike launch", "FPS anti-cheat update", "Strategy sim modding", "Co-op survival patch", "GPU driver frame pacing", "Game studio postmortem", "Controller haptic API", "Save cloud sync fix"];
  const makeItems = (topics: string[], host: string, baseTime = now, ageSec = 1800) =>
    topics.map((topic, i) => `<item><title>${topic} announced with major improvements</title><link>https://${host}/story-${i + 1}</link><pubDate>${new Date((baseTime - ageSec - i * 120) * 1000).toUTCString()}</pubDate><description>${topic} introduces concrete performance, compatibility and usability updates across supported devices.</description></item>`).join("");

  const techFeed = `<rss><channel>${makeItems(techTopics, "www.androidcentral.com")}</channel></rss>`;
  const gameFeed = `<rss><channel>${makeItems(gameTopics, "www.pcgamer.com")}</channel></rss>`;
  const ac = sourceById("mobile-androidcentral")!;
  const pcg = sourceById("game-pcgamer")!;
  await collectSource(env, ac, now, fetcherFor(techFeed));
  await collectSource(env, pcg, now, fetcherFor(gameFeed));

  const resTech = await refreshNewsPipeline(env, "tech", now, fetcherFor(""), { collectSources: false });
  const resGaming = await refreshNewsPipeline(env, "gaming", now, fetcherFor(""), { collectSources: false });
  assert.equal(resTech.ok, true);
  assert.equal(resTech.published, NEWS_MAX_PER_STREAM, "Tech News caps at 10 published articles");
  assert.equal(resGaming.ok, true);
  assert.equal(resGaming.published, NEWS_MAX_PER_STREAM, "Gaming News independently caps at 10 published articles");

  const publicList = await items(env);
  assert.equal(publicList.filter((i) => i.news_stream === "tech").length, 10);
  assert.equal(publicList.filter((i) => i.news_stream === "gaming").length, 10);

  // Outage at +24h: all tech sources fail -> previous 10 tech articles are preserved as temporary fallback.
  const t24 = now + 24 * 3600 + 60;
  const failedRefresh = await refreshNewsPipeline(env, "tech", t24, fetcherFor("down", 503), { collectSources: true });
  assert.equal(failedRefresh.ok, false);
  assert.equal(failedRefresh.fallbackPreserved, true);
  assert.equal(failedRefresh.published, 10, "previous tech articles remain live during outage");
  assert.equal((db.raw.prepare("SELECT fallback_active FROM discover_pipelines WHERE stream='tech'").get() as any).fallback_active, 1);
  assert.equal((await items(env)).filter((i) => i.news_stream === "tech").length, 10, "fallback articles stay visible to public");

  // Recovery at +25h: new fresh batch arrives -> publishes new 10 and retires old 10 atomically.
  const t25 = t24 + 3600;
  const day2Topics = ["Vulkan ray tracing", "Android Auto wireless", "USB4 dock standard", "OpenAI realtime voice", "Hugging Face quantization", "Windows kernel driver", "Apple Silicon compiler", "DeepMind protein folding", "Samsung Exynos modem", "Ubuntu kernel livepatch", "Chrome WebGPU compute", "Developer SDK profiling"];
  const freshTechFeed = `<rss><channel>${makeItems(day2Topics, "www.androidcentral.com", t25, 600).replace(/\/story-/g, "/day2-")}</channel></rss>`;
  const recovered = await refreshNewsPipeline(env, "tech", t25, fetcherFor(freshTechFeed), { collectSources: true });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.published, 10);
  assert.equal(recovered.retired, 10);
  assert.equal((db.raw.prepare("SELECT COUNT(*) n FROM discover_items WHERE news_stream='tech' AND status='expired'").get() as any).n, 10);
  assert.equal((db.raw.prepare("SELECT fallback_active FROM discover_pipelines WHERE stream='tech'").get() as any).fallback_active, 0);
});

await test("Discover 2.0 editorial & ranking: rejects missing dates/stale/clickbait; synthesizes article vs RSS fallback cleanly", async () => {
  const dated = { dedupeKey: "k1", url: "https://www.androidauthority.com/a", title: "Android 18 privacy dashboard update", publisher: "Mobile · Android Authority", sourceId: "mobile-androidauthority", newsStream: "tech" as const, excerpt: "Google is adding new controls.", imageUrl: "https://www.androidauthority.com/a.jpg", startsAt: now - 1200, tier: 1 as const };
  const undated = { ...dated, dedupeKey: "k2", url: "https://www.androidauthority.com/b", startsAt: null };
  const stale = { ...dated, dedupeKey: "k3", url: "https://www.androidauthority.com/c", startsAt: now - 72 * 3600 };
  const clickbait = { ...dated, dedupeKey: "k4", url: "https://www.androidauthority.com/d", title: "You won't believe these 10 deals roundup!" };
  assert.ok(scoreNewsCandidate(dated, now) > 50);
  assert.equal(scoreNewsCandidate(undated, now), -1, "missing publication dates are rejected");
  assert.equal(scoreNewsCandidate(stale, now), -1, "stale articles (>48h) are rejected");
  assert.equal(scoreNewsCandidate(clickbait, now), -1, "clickbait is rejected");

  const dupA = { ...dated, score: 85 };
  const dupB = { ...dated, dedupeKey: "k5", url: "https://www.androidcentral.com/a-copy", title: "Android 18 privacy dashboard update details", score: 75 };
  assert.equal(selectTopNews([dupA, dupB], new Set(), 10).length, 1, "near-duplicate titles are deduplicated");

  const withArticle = await synthesizeEditorialCopy(dated, async () => new Response("<html><head><meta name='description' content='Detailed overview of Android 18 privacy.'></head><body><p>Google introduced per-app permission controls in Android 18 with automatic sensor toggles.</p></body></html>", { headers: { "content-type": "text/html" } }));
  assert.equal(withArticle.summarySource, "article_extract");
  assert.ok(withArticle.summary.length >= 80);
  assert.match(withArticle.metaTitle, /Boztik Discover$/);

  const rssFallback = await synthesizeEditorialCopy(dated, async () => new Response("Forbidden", { status: 403 }));
  assert.equal(rssFallback.summarySource, "rss_metadata");
  assert.match(rssFallback.details, /RSS\/Atom metadata/i);
});

await test("Discover 2.0 software: Flathub validation, licence checks, piracy filtering, manual approval & 10-per-day cap", async () => {
  const { env, db } = await makeEnv();
  const flathubSrc = sourceById("software-flathub-popular")!;
  const hits = [
    ...Array.from({ length: 12 }, (_, i) => ({
      app_id: `org.example.App${i}`, name: `Useful App ${i}`, developer_name: "Example Org",
      project_license: "GPL-3.0", is_free_license: true, verification_verified: true,
      summary: "A practical open-source tool for productivity.", main_categories: "Office",
      installs_last_month: 50000 - i * 100, icon: "https://dl.flathub.org/media/icons/128x128/app.png",
    })),
    { app_id: "org.bad.Crack", name: "Photoshop Crack Keygen", developer_name: "Bad", project_license: "MIT", is_free_license: true, verification_verified: false, summary: "Free cracked activator" },
  ];
  const parsed = parseFlathub({ hits }, now);
  assert.equal(parsed.length, 12, "piracy/keygen item filtered out");
  assert.equal(parsed[0]!.verificationStatus, "verified_publisher");
  assert.equal(parsed[0]!.autoPublish, false);

  const added = await storeCandidates(env, flathubSrc, parsed, now);
  assert.equal(added, MAX_DAILY_SOFTWARE_CANDIDATES, "software queue caps at 10 candidates per daily cycle");
  assert.equal((await items(env)).length, 0, "software candidates require manual admin approval");

  const softItem = db.raw.prepare("SELECT * FROM discover_items LIMIT 1").get() as any;
  assert.equal(softItem.licence, "GPL-3.0");
  assert.equal(softItem.software_category, "Productivity");
});

await test("Discover 2.0 Command Centre API: pipeline pause/refresh, news replace, auth checks & UI structure", async () => {
  const { env } = await makeEnv();
  assert.equal((await admin(env, "POST", "pipelines/tech/refresh", {}, "")).status, 401);
  assert.equal((await admin(env, "PATCH", "pipelines/gaming", { paused: true }, "wrong")).status, 401);
  assert.equal((await admin(env, "PATCH", "pipelines/tech", { paused: true })).status, 200);
  const ov = (await (await admin(env, "GET", "overview")).json()) as any;
  assert.equal(ov.pipelines.find((p: any) => p.stream === "tech").paused, true);
  assert.equal(ov.capabilities.delete_permanent, true);

  const dmJs = readSite("deliver-v3/js/discover-manager.js");
  for (const label of ["Publishing Overview", "Automated News", "Free Games", "Software Discoveries", "Delete permanently", "Pause auto-publishing"]) {
    assert.ok(dmJs.includes(label), "Command Centre UI includes " + label);
  }
});

await test("Discover 2.0 software discounts & database migration 0034: preserves existing rows, backfills news_stream and expires ended software deals", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { readdirSync } = await import("node:fs");
  const migDir = new URL("../migrations/", import.meta.url);
  const preDb = new DatabaseSync(":memory:");
  for (const f of readdirSync(migDir).filter((n) => n.endsWith(".sql") && n < "0034").sort()) {
    preDb.exec(readFileSync(new URL(f, migDir), "utf8"));
  }
  preDb.prepare("INSERT INTO discover_items (id,slug,dedupe_key,source_id,source_url,canonical_url,title,summary,category,offer_type,publisher,status,first_seen_at,published_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run("dc-11111111111111111111", "old-tech", "k1", "mobile-apple", "https://apple.com/a", "https://apple.com/a", "Old Tech", "Original summary long enough for news item.", "tech-news", "news", "Mobile · Apple Newsroom", "published", now, now, now);
  preDb.prepare("INSERT INTO discover_items (id,slug,dedupe_key,source_id,source_url,canonical_url,title,summary,category,offer_type,publisher,status,first_seen_at,published_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run("dc-22222222222222222222", "old-game", "k2", "game-pcgamer", "https://pcgamer.com/b", "https://pcgamer.com/b", "Old Gaming", "Original summary long enough for gaming news.", "tech-news", "news", "Gaming · PC Gamer", "published", now, now, now);
  preDb.exec(readFileSync(new URL("0034_discover_2.sql", migDir), "utf8"));
  assert.equal((preDb.prepare("SELECT news_stream FROM discover_items WHERE id='dc-11111111111111111111'").get() as any).news_stream, "tech");
  assert.equal((preDb.prepare("SELECT news_stream FROM discover_items WHERE id='dc-22222222222222222222'").get() as any).news_stream, "gaming");
  const plan = preDb.prepare("EXPLAIN QUERY PLAN SELECT * FROM discover_items WHERE news_stream='tech' AND status='published' ORDER BY published_at DESC LIMIT 10").all() as any[];
  assert.match(plan.map((p) => p.detail).join(" "), /idx_discover_items_stream/);

  const { env, db } = await makeEnv();
  const softDeal = insertItem(db, {
    source_id: "manual", auto_published: 0, category: "software-deals", offer_type: "discount",
    status: "published", price_minor: 1900, original_minor: 4900, currency: "USD", discount_percent: 61, ends_at: now - 10,
  });
  assert.equal((await items(env)).some((x) => x.id === softDeal.id), false, "expired software discount is hidden publicly");
  await expireAndPrune(env, now);
  assert.equal(row(db, softDeal.id).status, "expired");
});

await test("Discover public revamp: SEO metadata, CollectionPage/ItemList schema, lead layout & no intrusive popup", () => {
  const html = readSite("discover/index.html");
  assert.match(html, /<title>Discover Technology News, Gaming, Free Games &amp; Software \| Boztik<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/www\.boztik\.com\/discover\/">/);
  assert.match(html, /name="robots" content="index, follow, max-image-preview:large"/);
  assert.doesNotMatch(html, /discover-promotions\.js/, "intrusive popup script must not load on Discover");

  const ldMatches = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]!));
  assert.ok(ldMatches.some((j) => j["@type"] === "BreadcrumbList"), "BreadcrumbList present");
  const col = ldMatches.find((j) => j["@type"] === "CollectionPage");
  assert.ok(col, "CollectionPage schema present");
  assert.equal(col.mainEntity["@type"], "ItemList");
  assert.ok(!ldMatches.some((j) => j["@type"] === "NewsArticle"), "collection page must not declare itself a NewsArticle");

  const gimpHtml = readSite("discover/item/gimp/index.html");
  const gimpLd = [...gimpHtml.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]!));
  assert.ok(gimpLd.some((j) => j["@type"] === "SoftwareApplication"), "SoftwareApplication schema on item page");

  for (const id of ["tech-news", "gaming-news", "free-games", "free-software"]) {
    assert.ok(html.includes(`id="${id}"`), "section anchor present: " + id);
  }
  for (const [path, phrase] of [
    ["discover/tech-news/index.html", "Daily 24-hour briefings summarise selected technology coverage"],
    ["discover/gaming-news/index.html", "Daily 24-hour briefings summarise selected gaming coverage"],
  ]) {
    const page = readSite(path);
    assert.ok(page.includes(phrase), path + " explains that the feed contains summaries");
    assert.doesNotMatch(page, /Daily original summaries/i, path + " must not imply original reporting");
  }

  const js = readSite("discover/discover.js");
  assert.ok(js.includes("dc-lead"), "featured lead layout implemented");
  assert.ok(js.includes("dc-fallback-art"), "fallback artwork replaces empty image boxes");
  assert.ok(js.includes("wireTechTopics"), "technology topic filtering implemented");
  assert.ok(js.includes("wireJumpbar"), "sticky jumpbar active state implemented");
});

console.log(`\n${passed} passed, 0 failed`);
