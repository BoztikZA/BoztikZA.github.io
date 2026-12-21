// Command Centre 2.0: review history and schedule, activity log, Editorial Selection and Discover feed rules.
// Real handlers and real migrations on SQLite; no network.
import assert from "node:assert/strict";
import { SqliteD1 } from "./lib/sqlite-d1.mts";
import { parseFeed, parseGitHubTrending, sourceById, sourceUrl } from "../src/lib/discover-sources.ts";
import { sessionTokenHash } from "../src/lib/auth.ts";
import { ACTIVITY_KEEP, describeActivity, recordActivity } from "../src/lib/activity.ts";
import { REVIEW_INTERVAL_SEC, reviewSchedule } from "../src/routes/reviews.ts";
import worker from "../src/index.ts";

let passed = 0;
const test = async (name: string, fn: () => unknown) => { await fn(); passed += 1; console.log("  ok ", name); };
const now = Math.floor(Date.now() / 1000);
const SALT = "test-salt", ORIGIN = "https://www.boztik.com";

async function makeEnv() {
  const db = new SqliteD1();
  db.raw.prepare("INSERT INTO sessions(token_hash,email,created_at,expires_at) VALUES(?,?,?,?)").run(await sessionTokenHash("admin-token", SALT), "admin@example.test", now, now + 3600);
  return { db, env: { DB: db, AUTH_TOKEN_SALT: SALT, RATE_LIMIT_PUBLIC_PER_MINUTE: "100000", ALLOWED_ORIGINS: ORIGIN, PUBLIC_ORIGIN: ORIGIN } as any };
}
const call = async (env: any, method: string, path: string, body?: unknown, token: string | null = "admin-token") => {
  const res = await worker.fetch(new Request(`https://worker.test/api/admin/${path}`, {
    method,
    headers: { Origin: ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env, undefined as any);
  return { status: res.status, headers: res.headers, body: (await res.json()) as any };
};
const report = (over: Record<string, unknown> = {}) => ({ period_from: "2026-11-27", period_to: "2026-12-11", report_md: "# Review", data: { views: 10 }, notes: "", ...over });
function item(db: SqliteD1, over: Record<string, unknown> = {}) {
  const hex = crypto.randomUUID().replace(/-/g, "").slice(0, 20);
  const row: Record<string, unknown> = {
    id: `dc-${hex}`, slug: `item-${hex}`, dedupe_key: `k:${hex}`, source_id: "manual", source_url: `https://example.com/${hex}`, canonical_url: `https://example.com/${hex}`,
    title: "Sample tool", summary: "A summary long enough to be publishable for a normal listing.", category: "useful-software", offer_type: "free_software",
    status: "published", availability: "verified", first_seen_at: now - 100, published_at: now - 100, last_verified_at: now, updated_at: now - 100, ...over,
  };
  db.raw.prepare(`INSERT INTO discover_items (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`).run(...(Object.values(row) as any[]));
  return row as { id: string };
}
const read = (db: SqliteD1, id: string) => db.raw.prepare("SELECT * FROM discover_items WHERE id=?").get(id) as any;

console.log("\nCommand Centre 2.0");

await test("review and activity routes reject anonymous and forged sessions", async () => {
  const { env } = await makeEnv();
  for (const [method, path] of [["GET", "reviews"], ["POST", "reviews"], ["GET", "activity"], ["GET", "reviews/rv-00000000000000000000"], ["PATCH", "reviews/rv-00000000000000000000"]] as const) {
    for (const token of [null, "forged"]) assert.equal((await call(env, method, path, method === "GET" ? undefined : report(), token)).status, 401, `${method} ${path}`);
  }
});
await test("Learning dashboard summary is authenticated and returns only lightweight learner metrics", async () => {
  const { env, db } = await makeEnv();
  assert.equal((await call(env, "GET", "learning/summary", undefined, null)).status, 401);
  const empty = await call(env, "GET", "learning/summary");
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body.learners, { total: 0, new7d: 0, new30d: 0, activeNow: 0, active7d: 0, revokedSessions: 0 });
  const rows = [
    ["ln-a", "LN-AAAA0001", "hash-a", "recovery-a", "Active recent", now - 3600, now - 60, null],
    ["ln-b", "LN-BBBB0002", "hash-b", "recovery-b", "Active week", now - 8 * 86400, now - 2 * 86400, null],
    ["ln-c", "LN-CCCC0003", "hash-c", "recovery-c", "Revoked", now - 86400, now - 30, now - 20],
    ["ln-d", "LN-DDDD0004", "hash-d", "recovery-d", "Inactive", now - 2 * 86400, now - 8 * 86400, null],
  ];
  const insert = db.raw.prepare("INSERT INTO learning_learners (id, public_ref, token_hash, recovery_hash, name, created_at, last_seen_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  for (const row of rows) insert.run(...row);
  const result = await call(env, "GET", "learning/summary");
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.learners, { total: 3, new7d: 2, new30d: 3, activeNow: 1, active7d: 2, revokedSessions: 1 });
  assert.deepEqual(Object.keys(result.body).sort(), ["learners", "ok"]);
});

await test("schedule: due when never completed, then 15 days after the last completion", () => {
  assert.equal(reviewSchedule(null, null, now).due, true);
  const s = reviewSchedule(now, now, now);
  assert.equal(s.next_due_at, now + REVIEW_INTERVAL_SEC);
  assert.equal(s.due, false);
  assert.equal(reviewSchedule(now, now - REVIEW_INTERVAL_SEC, now).due, true);
});

await test("generating and reading never move the due date; completing does, once", async () => {
  const { env, db } = await makeEnv();
  const created = await call(env, "POST", "reviews", report({ notes: "keep me" }));
  assert.equal(created.status, 201);
  assert.equal(created.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  const again = await call(env, "POST", "reviews", report({ report_md: "# Newer" }));
  assert.equal(again.body.id, created.body.id);
  assert.equal(again.body.replaced, true);
  let list = (await call(env, "GET", "reviews")).body;
  assert.equal(list.reviews.length, 1);
  assert.equal(list.schedule.due, true);
  assert.equal(list.schedule.next_due_at, null);
  assert.equal(list.reviews[0].notes, "keep me", "regenerating with empty notes keeps the earlier ones");

  assert.equal((await call(env, "PATCH", `reviews/${created.body.id}`, { completed: true })).status, 200);
  const first = (await call(env, "GET", `reviews/${created.body.id}`)).body.review;
  assert.equal(first.report_md, "# Newer");
  db.raw.prepare("UPDATE performance_reviews SET completed_at=? WHERE id=?").run(now - 500, created.body.id);
  await call(env, "PATCH", `reviews/${created.body.id}`, { completed: true });
  list = (await call(env, "GET", "reviews")).body;
  assert.equal(list.schedule.next_due_at, now - 500 + REVIEW_INTERVAL_SEC);
  assert.equal(list.schedule.due, false);
  // A completed review is history: the same period now starts a new draft instead of overwriting it.
  assert.equal((await call(env, "POST", "reviews", report())).body.replaced, false);
});

await test("review input is validated and bounded", async () => {
  const { env } = await makeEnv();
  for (const bad of [{ period_from: "2026-13-01" }, { period_from: "2026-12-12", period_to: "2026-12-01" }, { period_from: "2024-01-01" }, { report_md: "  " }, { report_md: "x".repeat(100_001) }, { notes: 4 }]) {
    assert.equal((await call(env, "POST", "reviews", report(bad))).status, 422, JSON.stringify(bad).slice(0, 60));
  }
  assert.equal((await call(env, "PATCH", "reviews/rv-00000000000000000000", { completed: true })).status, 404);
});

await test("Editorial Selection toggles a published item without republishing, re-ordering or content checks", async () => {
  const { env, db } = await makeEnv();
  const short = item(db, { summary: "Short.", published_at: now - 5000 });
  const res = await call(env, "PATCH", `discover/items/${short.id}`, { editors_pick: true });
  assert.equal(res.status, 200);
  const after = read(db, short.id);
  assert.deepEqual([after.editors_pick, after.status, after.published_at, after.edited], [1, "published", now - 5000, 0]);
  // A real content edit is still held to the publishing rules.
  assert.equal((await call(env, "PATCH", `discover/items/${short.id}`, { editors_pick: false, summary: "Tiny" })).status, 422);
});

await test("an older Editorial Selection pick stays in the public list when its category is busy", async () => {
  const { env, db } = await makeEnv();
  const pick = item(db, { editors_pick: 1, published_at: now - 90_000 });
  const plain = item(db, { published_at: now - 90_001 });
  for (let i = 0; i < 45; i++) item(db, { published_at: now - i });
  const res = await worker.fetch(new Request("https://worker.test/api/public/discover"), env, undefined as any);
  const ids = ((await res.json()) as any).items.map((i: any) => i.id);
  assert.ok(ids.includes(pick.id));
  assert.ok(!ids.includes(plain.id));
  assert.equal(new Set(ids).size, ids.length, "no duplicates");
});

await test("admin list search and picks filter treat wildcards literally", async () => {
  const { env, db } = await makeEnv();
  item(db, { title: "100% Editor", editors_pick: 1 });
  item(db, { title: "1000 Editor" });
  item(db, { title: "Other", publisher: "Acme_Labs" });
  const titles = async (query: string) => (await call(env, "GET", `discover/items?${query}`)).body.items.map((i: any) => i.title).sort();
  assert.deepEqual(await titles("status=published&q=100%25"), ["100% Editor"]);
  assert.deepEqual(await titles("status=published&q=acme_labs"), ["Other"]);
  assert.deepEqual(await titles("status=published&picks=1"), ["100% Editor"]);
  assert.deepEqual(await titles("status=published&picks=1&q=editor"), ["100% Editor"]);
  assert.deepEqual(await titles("status=expiring&q=zzz"), []);
  assert.equal((await titles("status=published")).length, 3);
});

await test("release feeds skip routine patch releases but keep minor, major and security ones", () => {
  const entry = (title: string, body = "") => `<entry><title>${title}</title><link href="https://github.com/o/r/releases/tag/${encodeURIComponent(title)}"/><updated>${new Date(now * 1000).toISOString()}</updated><content>${body}</content></entry>`;
  const atom = `<feed>${entry("2.7.11")}${entry("v5.2.13")}${entry("3.0.0")}${entry("3.1")}${entry("31.0.2", "Fixes CVE-2026-1234")}${entry("Version 4.4.1 security update")}</feed>`;
  const titles = parseFeed(atom, sourceById("release-krita")!, now).map((c) => c.title.replace("Krita release: ", ""));
  assert.deepEqual(titles, ["3.0.0", "3.1", "31.0.2", "Version 4.4.1 security update"]);
});

await test("trending software means new repositories, and piracy bait never enters the queue", () => {
  assert.equal(sourceById("trending-software"), undefined, "GitHub Trending software feed is disabled");
  const url = sourceUrl({ id: "trending-test", label: "test", kind: "github-trending", publisher: "GitHub", category: "useful-software", intervalSec: 43200, url: "https://api.github.com/search/repositories?q=created%3A%3E{since90}+stars%3A%3E500&sort=stars&order=desc&per_page=20" }, Date.UTC(2026, 11, 12) / 1000);
  assert.match(url, /created%3A%3E2026-09-13/);
  const repo = (name: string, description = "A tool") => ({ id: name, full_name: name, html_url: `https://github.com/${name}`, description, license: { spdx_id: "MIT" }, stargazers_count: 900 });
  const out = parseGitHubTrending({ items: [repo("acme/useful"), repo("x/photoshop-crack"), repo("x/tool", "Free download keygen"), repo("acme/cracker-barrel-api")] });
  assert.deepEqual(out.map((c) => c.title), ["acme/useful", "acme/cracker-barrel-api"]);
});

await test("activity: successful changes are recorded with safe labels only", async () => {
  const { env, db } = await makeEnv();
  const target = item(db);
  await call(env, "PATCH", `discover/items/${target.id}`, { editors_pick: true });
  await call(env, "PATCH", `discover/items/${target.id}`, { action: "unpublish" });
  await call(env, "PATCH", `discover/items/${target.id}`, { action: "explode" }); // rejected: not recorded
  await call(env, "POST", "reviews", report({ notes: "secret client note" }));
  await call(env, "GET", "activity");
  const rows = (await call(env, "GET", "activity")).body.items;
  assert.deepEqual(rows.map((r: any) => [r.area, r.action]), [["reviews", "created or run"], ["discover", "items: unpublish"], ["discover", "items: added to Editorial Selection"]]);
  assert.equal(rows[2].target, target.id);
  assert.ok(!JSON.stringify(rows).includes("secret"));
});

await test("activity: reads, uploads and unknown auth calls are ignored; the table stays bounded", async () => {
  assert.equal(describeActivity("GET", "/api/admin/deliveries", {}), null);
  assert.equal(describeActivity("PUT", "/api/admin/uploads/abc", {}), null);
  assert.equal(describeActivity("POST", "/api/auth/forgot-password", {}), null);
  assert.equal(describeActivity("POST", "/api/auth/login", {})?.action, "Signed in");
  const { env, db } = await makeEnv();
  const insert = db.raw.prepare("INSERT INTO admin_activity (at, area, action) VALUES (1,'x','y')");
  for (let i = 0; i < ACTIVITY_KEEP + 5; i++) insert.run();
  await recordActivity(env, "DELETE", "/api/admin/deliveries/BZ-ABC123", {});
  assert.equal((db.raw.prepare("SELECT COUNT(*) AS n FROM admin_activity").get() as any).n, ACTIVITY_KEEP);
});

await test("activity: a missing table never breaks the action it describes", async () => {
  const { env, db } = await makeEnv();
  const target = item(db);
  db.raw.exec("DROP TABLE admin_activity");
  const warn = console.warn; console.warn = () => {};
  try { assert.equal((await call(env, "PATCH", `discover/items/${target.id}`, { editors_pick: true })).status, 200); }
  finally { console.warn = warn; }
});

console.log(`\n${passed} passed, 0 failed`);
