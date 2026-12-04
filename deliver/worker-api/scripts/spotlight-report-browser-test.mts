/**
 * Command Centre browser test for programme dashboard, review flags, analytics and report downloads. Runs the REAL Worker (src/index.ts) on http://localhost:8787 over a disposable in-memory
 * SQLite database seeded with test data, serves the real dashboard files, and drives them with Chromium.
 * Nothing here touches production: no network access beyond localhost, no real database, no real bucket.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import worker from "../src/index.ts";
import { TestD1 } from "./support/test-d1.mts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const now = () => Math.floor(Date.now() / 1000);
let passed = 0;
const test = async (name: string, fn: () => Promise<void>) => { try { await fn(); passed += 1; console.log("  ok  " + name); } catch (e) { console.error("  FAIL " + name); throw e; } };

// ---- disposable environment -------------------------------------------------------------------------------------
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const store = new Map<string, Uint8Array>();
const bucket = {
  async put(k: string, v: any) { store.set(k, new Uint8Array(v)); },
  async get(k: string) { const v = store.get(k); return v ? { body: new Blob([v]).stream(), size: v.byteLength, httpEtag: '"t"', writeHttpMetadata() {} } : null; },
  async head(k: string) { const v = store.get(k); return v ? { size: v.byteLength } : null; },
  async delete(k: string) { store.delete(k); },
  async list() { return { objects: [...store].map(([key, v]) => ({ key, size: v.byteLength, uploaded: new Date() })), truncated: false }; },
};
const salt = "ab".repeat(16), iterations = 100000, password = "correct horse battery";
const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: Buffer.from(salt, "hex"), iterations }, key, 256));
const STATIC_PORT = 5188;
const db = new TestD1();
const env: any = {
  DB: db, BUCKET: bucket, PUBLIC_ORIGIN: "http://localhost:" + STATIC_PORT, ALLOWED_ORIGINS: "http://localhost:" + STATIC_PORT,
  STORAGE_LIMIT_BYTES: "3221225472", MAX_UPLOAD_BYTES: "94371840", MAX_FILES_PER_DELIVERY: "20", SESSION_HOURS: "12",
  DEFAULT_EXPIRY_HOURS: "24", ABANDONED_UPLOAD_GRACE_HOURS: "6", RATE_LIMIT_PUBLIC_PER_MINUTE: "120", LOGIN_MAX_FAILURES: "8", PAGE_ANALYTICS_ALLOWED: "1",
  ADMIN_USERNAME: "admin@example.test", ADMIN_PASSWORD_HASH: `pbkdf2$${iterations}$${salt}$${Buffer.from(bits).toString("hex")}`, AUTH_TOKEN_SALT: "s".repeat(64),
};
const ctx = { waitUntil() {}, passThroughOnException() {} } as any;

const t0 = now();
const hex = (n: number) => n.toString(16).padStart(20, "0");
const story = JSON.stringify({ about: "About text here ok.", inspiration: "Inspiration text.", challenge: "Challenge text ok.", proud: "Proud text here ok.", different: "Different text ok.", ambitions: "Ambitions text ok.", advice: "Advice text here ok.", extra: "" });
let n = 0;
function seed(over: Record<string, unknown>) {
  n += 1;
  const row: Record<string, unknown> = {
    id: hex(n), slug: "studio-" + n, display_name: "Studio " + n, tagline: "Tagline " + n, description: "A description long enough for the listing.", category: "creator",
    contact_email: `o${n}@example.test`, social_links: "{}", status: "published", application_status: "published", created_at: t0 - 9000 + n, updated_at: t0 - 9000 + n,
    published_at: t0 - 9000 + n, listing_expires_at: t0 + 20 * 86400, owner_token_hash: "h" + n, ...over,
  };
  const cols = Object.keys(row);
  db.raw.prepare(`INSERT INTO spotlight_profiles(${cols.join(",")}) VALUES(${cols.map(() => "?").join(",")})`).run(...(Object.values(row) as never[]));
  return hex(n);
}
for (let i = 0; i < 6; i += 1) seed({});                                                    // 1..6 plain published
const candA = seed({ display_name: "Candidate Alpha", editorial_opt_in: 1, editorial_status: "candidate", editorial_category: "creator", editorial_story: story, editorial_image_key: "spotlight/aaaaaaaaaaaaaaaaaaaa/bbbbbbbbbbbbbbbb", editorial_image_content_type: "image/png", editorial_consent_at: t0 });
const ending = seed({ display_name: "Ending Soon", listing_expires_at: t0 + 3 * 86400 });
const candB = seed({ display_name: "Candidate Beta", editorial_opt_in: 1, editorial_status: "approved", editorial_category: "startup", editorial_story: story });
seed({ display_name: "Expired Gamma", status: "archived", application_status: "expired", archived_at: t0 - 100, redacted_at: t0 - 50, contact_email: "" });
store.set("spotlight/aaaaaaaaaaaaaaaaaaaa/bbbbbbbbbbbbbbbb", new Uint8Array(PNG));

// ---- servers ----------------------------------------------------------------------------------------------------
const api = createServer(async (req, res) => {
  const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const request = new Request("http://localhost:8787" + req.url, { method: req.method, headers: req.headers as any, body: ["GET", "HEAD"].includes(req.method || "") ? undefined : body });
  const response = await worker.fetch(request, env, ctx);
  const headers: Record<string, string> = {}; response.headers.forEach((v, k) => { headers[k] = v; });
  res.writeHead(response.status, headers); res.end(Buffer.from(await response.arrayBuffer()));
});
await new Promise<void>(r => api.listen(8787, "127.0.0.1", r));
const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json" };
const site = createServer((req, res) => {
  const p = normalize(decodeURIComponent((req.url || "/").split("?")[0]!)).replace(/^(\.\.[/\\])+/, "");
  try { const f = p.endsWith("/") ? join(root, p, "index.html") : join(root, p); const b = readFileSync(f); res.writeHead(200, { "Content-Type": types[extname(f)] || "application/octet-stream" }); res.end(b); }
  catch { res.writeHead(404); res.end("nf"); }
});
await new Promise<void>(r => site.listen(STATIC_PORT, "127.0.0.1", r));

const require = createRequire(import.meta.url);
let chromium: any; try { ({ chromium } = require("playwright")); } catch { ({ chromium } = require("/usr/lib/node_modules/playwright")); }
const browser = await chromium.launch();
const errors: string[] = [], failed: string[] = [];
async function openPanel(viewport = { width: 1280, height: 900 }) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  page.on("pageerror", (e: Error) => errors.push(e.message));
  page.on("console", (m: any) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on("response", (r: any) => { if (r.url().startsWith("http://localhost:8787") && r.status() >= 400) failed.push(r.status() + " " + r.request().method() + " " + r.url().replace("http://localhost:8787", "")); });
  await page.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (r: any) => r.abort());
  await page.goto(`http://localhost:${STATIC_PORT}/deliver-v3/dashboard.html`);
  await page.fill("#dash-email", "admin@example.test"); await page.fill("#dash-password", password);
  await page.click("#dash-login-btn");
  await page.click("#tab-spotlight");
  await page.waitForSelector(".sp-programme-tiles");
  return { page, context };
}

const target = candA; // Candidate Alpha: Feature of the Week applicant
const day = (back: number) => new Date(Date.now() + 7200000 - back * 86400000).toISOString().slice(0, 10);
for (let i = 0; i < 20; i += 1) {
  db.raw.prepare("INSERT INTO spotlight_daily_metrics(profile_id,day,views,unique_views,outbound_clicks,website_clicks,social_clicks,featured_impressions) VALUES(?,?,?,?,?,?,?,?)").run(target, day(i), 5 + (i * 7) % 11, 4, 3, 1, 1, 6);
  db.raw.prepare("INSERT INTO spotlight_link_daily(profile_id,day,link_key,clicks) VALUES(?,?,?,?)").run(target, day(i), "website", 1);
  db.raw.prepare("INSERT INTO spotlight_link_daily(profile_id,day,link_key,clicks) VALUES(?,?,?,?)").run(target, day(i), "download:google_play", 1);
  db.raw.prepare("INSERT INTO spotlight_source_daily(profile_id,day,source,views) VALUES(?,?,'search',2)").run(target, day(i));
}
const pending = seed({ display_name: "Pending Weekly Applicant", status: "pending", application_status: "under_review", published_at: null, listing_expires_at: null, editorial_opt_in: 1, editorial_status: "candidate", editorial_category: "business", editorial_story: story, review_expires_at: t0 + 3600 });
seed({ display_name: "Rejected Delta", status: "pending", application_status: "declined", published_at: null, listing_expires_at: null });

console.log("Spotlight management and reports — Command Centre in Chromium (real Worker, disposable DB)");
const { page, context } = await openPanel();
const shot = async (p: any, name: string) => { if (process.env.SHOT_DIR) await p.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` }); };
const tile = async (key: string) => Number(await page.textContent(`.sp-tile[data-filter="${key}"] strong`));

await test("programme dashboard counts match the database", async () => {
  assert.equal(await tile("all"), 12); assert.equal(await tile("live"), 9); assert.equal(await tile("pending"), 1);
  assert.equal(await tile("rejected"), 1); assert.equal(await tile("expired"), 1); assert.equal(await tile("weekly"), 3);
  await page.waitForSelector(".sp-programme-columns"); await page.locator(".sp-programme").scrollIntoViewIfNeeded(); await shot(page, "dashboard");
});
await test("Feature of the Week is flagged in the list and filterable; standard listings are labelled", async () => {
  await page.click('.sp-tile[data-filter="weekly"]');
  assert.equal(await page.locator(".sp-admin-row").count(), 3);
  assert.equal(await page.locator(".sp-admin-row .sp-type-both").count(), 3);
  await page.click('.sp-queue-filters [data-filter="all"]');
  assert.equal(await page.locator(".sp-admin-row .sp-type-standard").count(), 9);
  await page.locator(".sp-admin-row.is-weekly").first().scrollIntoViewIfNeeded(); await shot(page, "queue");
});
await test("review view states the requested type, and approval leaves the weekly application separate", async () => {
  await page.click(`button[data-action="review"][data-id="${pending}"]`);
  await page.waitForSelector(".sp-review-banner-both");
  const text = await page.textContent(".sp-review-banner");
  assert.match(text!, /FEATURE OF THE WEEK \+ STANDARD/); assert.match(text!, /approves the 30-day listing only/);
  await page.waitForSelector("text=Previous Spotlight history"); await shot(page, "review");
  await page.click("[data-review-approve]");
  await page.waitForFunction(() => /Application approved/.test(document.querySelector("#sp-admin-feedback")?.textContent || ""));
  const r = db.raw.prepare("SELECT application_status a,editorial_status e FROM spotlight_profiles WHERE id=?").get(pending) as any;
  assert.deepEqual([r.a, r.e], ["approved", "candidate"]);
});
await test("rejected view is marked rejected", async () => {
  await page.click('.sp-queue-filters [data-filter="rejected"]');
  assert.equal(await page.locator(".sp-admin-row .sp-state-rejected").count(), 1);
  assert.equal(await page.locator(".sp-admin-row .sp-admin-state.is-live").count(), 0, "a rejected application must not be badged LIVE");
  assert.equal(await page.$$eval("#panel-spotlight header.cc-card-head", (h: Element[]) => h.filter(e => getComputedStyle(e).position === "sticky").length), 0);
  await page.click('.sp-queue-filters [data-filter="all"]');
});
const kpi = (label: string) => page.locator(".sp-report-kpis > div", { has: page.locator(`dt:text-is("${label}")`) }).locator("dd").textContent();
const sum = (since: string) => db.raw.prepare("SELECT SUM(views) v,SUM(outbound_clicks) c FROM spotlight_daily_metrics WHERE profile_id=? AND day>=?").get(target, since) as any;
await test("analytics figures equal the recorded rows for each date filter", async () => {
  await page.click(`button[data-action="stats"][data-id="${target}"]`);
  await page.waitForSelector(".sp-report-kpis");
  assert.equal(Number(await kpi("Profile views")), sum(day(29)).v); assert.equal(Number(await kpi("App / download clicks")), 20);
  await shot(page, "analytics");
  await page.click('[data-period="7d"]');
  await page.waitForFunction(() => document.querySelectorAll(".sp-trend span").length === 7);
  assert.equal(Number(await kpi("Profile views")), sum(day(6)).v);
  await page.click('[data-period="custom"]');
  await page.fill('.sp-report-custom [name="from"]', day(2)); await page.fill('.sp-report-custom [name="to"]', day(0));
  await page.click('.sp-report-custom button[type="submit"]');
  await page.waitForFunction(() => document.querySelectorAll(".sp-trend span").length === 3);
  assert.equal(Number(await kpi("Profile views")), sum(day(2)).v);
  await page.click('[data-period="all"]'); await page.waitForSelector(".sp-report-kpis"); await page.click('[data-unit="month"]');
  assert.ok(await page.locator(".sp-trend span").count() <= 2);
});
await test("PDF and CSV download from the panel", async () => {
  await page.click('[data-period="30d"]'); await page.waitForSelector('[data-download="pdf"]:not([disabled])');
  for (const format of ["pdf", "csv"]) {
    const [download] = await Promise.all([page.waitForEvent("download"), page.click(`[data-download="${format}"]`)]);
    assert.ok(download.suggestedFilename().endsWith("." + format));
    const bytes = readFileSync(await download.path());
    if (format === "pdf") { assert.equal(bytes.subarray(0, 5).toString(), "%PDF-"); if (process.env.SHOT_DIR) writeFileSync(process.env.SHOT_DIR + "/report.pdf", bytes); }
    else assert.ok(bytes.toString().includes(`"Total",${sum(day(29)).v},`));
  }
  await page.keyboard.press("Escape");
  assert.equal(await page.isVisible(".sp-report-modal"), false);
});
await test("against a Worker without the report endpoint, the original 7/30/90-day analytics still show", async () => {
  const old = await openPanel();
  // Exactly what the previously deployed Worker answers for an unknown admin route.
  await old.page.route(/\/profile\/[0-9a-f]+\/report\?/, (r: any) => r.fulfill({ status: 404, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "http://localhost:" + STATIC_PORT }, body: '{"ok":false,"error":"Not found"}' }));
  await old.page.click(`button[data-action="stats"][data-id="${target}"]`);
  await old.page.waitForSelector(".sp-report-kpis");
  const views = () => old.page.locator(".sp-report-kpis dt:text-is('Profile views') + dd").textContent();
  assert.equal(Number(await views()), sum(day(29)).v);
  assert.equal(await old.page.isDisabled('[data-download="pdf"]'), true);
  assert.equal(await old.page.isDisabled('[data-period="all"]'), true);
  await old.page.click('[data-period="7d"]');
  await old.page.waitForFunction(() => document.querySelectorAll(".sp-trend span").length === 7);
  assert.equal(Number(await views()), sum(day(6)).v);
  await old.context.close();
  failed.splice(0, failed.length, ...failed.filter(f => !/\/report\?/.test(f)));
});
await test("renewal email: offered only when due, quotes recorded figures, keeps edits, sends nothing", async () => {
  const r = await openPanel();
  assert.equal(await r.page.locator('button[data-action="renewal"]').count(), 1);
  db.raw.prepare("INSERT INTO spotlight_daily_metrics(profile_id,day,views,outbound_clicks) VALUES(?,?,41,7)").run(ending, day(0));
  const outbox = () => (db.raw.prepare("SELECT COUNT(*) n FROM spotlight_email_outbox").get() as any).n;
  const before = outbox();
  await r.page.click(`button[data-action="renewal"][data-id="${ending}"]`);
  await r.page.waitForSelector(".sp-renewal:not([hidden])");
  const body = await r.page.inputValue('.sp-renewal [name="body"]');
  assert.match(body, /41 profile views/); assert.match(body, /7 clicks/); assert.doesNotMatch(body, /featured placement/);
  assert.equal(await r.page.inputValue('.sp-renewal [name="to"]'), (db.raw.prepare("SELECT contact_email e FROM spotlight_profiles WHERE id=?").get(ending) as any).e);
  await r.page.fill('.sp-renewal [name="body"]', "Edited & checked");
  await r.page.click('[data-period="7d"]'); await r.page.waitForSelector(".sp-report-kpis");
  assert.equal(await r.page.inputValue('.sp-renewal [name="body"]'), "Edited & checked");
  await r.page.$eval("[data-renewal-mail]", (a: Element) => a.addEventListener("click", e => e.preventDefault()));
  await r.page.click("[data-renewal-mail]");
  assert.match((await r.page.getAttribute("[data-renewal-mail]", "href"))!, /body=Edited%20%26%20checked$/);
  const [file] = await Promise.all([r.page.waitForEvent("download"), r.page.click("[data-renewal-pdf]")]);
  assert.equal(readFileSync(await file.path()).subarray(0, 5).toString(), "%PDF-");
  await shot(r.page, "renewal");
  await r.page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await r.page.$eval(".sp-report-modal .sp-review-card", (e: Element) => e.scrollWidth - e.clientWidth <= 1));
  await shot(r.page, "renewal-mobile");
  assert.equal(outbox(), before);
  await r.context.close();
});
await test("mobile: dashboard and report fit a 390px screen", async () => {
  const m = await openPanel({ width: 390, height: 844 });
  const overflow = () => m.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(await overflow() <= 1, "dashboard overflow " + await overflow());
  await m.page.locator(".sp-programme").scrollIntoViewIfNeeded(); await shot(m.page, "mobile-dashboard");
  const open = m.page.locator(`button[data-action="stats"][data-id="${target}"]`);
  await open.dispatchEvent("click"); await m.page.waitForSelector(".sp-report-kpis");
  assert.ok(await m.page.evaluate(() => { const e = document.querySelector(".sp-report-modal .sp-review-card")!; return e.scrollWidth - e.clientWidth <= 1; }));
  await shot(m.page, "mobile-report");
  await m.context.close();
});
await test("no JavaScript errors or failed API calls", async () => { assert.deepEqual(errors, []); assert.deepEqual(failed.filter(f => !/^404 GET .*\/image$/.test(f)), []); /* profiles without an image answer 404 */ });
await context.close(); await browser.close(); api.close(); site.close();
console.log(`${passed} spotlight report browser tests passed`);
process.exit(0);
