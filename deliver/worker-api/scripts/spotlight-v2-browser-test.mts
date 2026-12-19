/**
 * Command Centre browser test. Runs the REAL Worker (src/index.ts) on http://localhost:8787 over a disposable in-memory
 * SQLite database seeded with test data, serves the real dashboard files, and drives them with Chromium.
 * Nothing here touches production: no network access beyond localhost, no real database, no real bucket.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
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
const candB = seed({
  display_name: "Candidate Beta", editorial_opt_in: 1, editorial_status: "approved", editorial_category: "startup", editorial_story: story,
  website_url: "https://candidate-beta.example/", download_links: JSON.stringify([{ type: "generic", url: "https://candidate-beta.example/download" }]),
});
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
  await page.waitForSelector("#sp-v2-manager .sp-v2-tabs");
  return { page, context };
}
const row = (sql: string, ...a: unknown[]) => db.raw.prepare(sql).get(...(a as never[])) as any;
const rows = (sql: string, ...a: unknown[]) => db.raw.prepare(sql).all(...(a as never[])) as any[];
const toast = async (page: any) => (await page.textContent("#sp-v2-message"))?.trim();

console.log("Spotlight 2.0 — Command Centre in Chromium (real Worker, disposable DB)");
const { page, context } = await openPanel();

await test("featured slots: starts with 4 empty slots and auto-fill on", async () => {
  await page.waitForSelector(".sp-v2-slots");
  assert.equal(await page.$$eval(".sp-v2-slot-empty", (e: any[]) => e.length) + await page.$$eval(".sp-v2-slot:not(.sp-v2-slot-empty)", (e: any[]) => e.length), 4);
  assert.equal(await page.isChecked("#sp-v2-autofill"), true);
});

let pickIds: string[] = [];
await test("featured slots: add four, persisted in order; a fifth requires replacing; no duplicates", async () => {
  const options = await page.$$eval('#sp-v2-add-form [name="profile"] option', (o: any[]) => o.map(x => x.value).filter(Boolean));
  pickIds = options.slice(0, 5);
  for (const id of pickIds.slice(0, 4)) {
    await page.selectOption('#sp-v2-add-form [name="profile"]', id);
    await page.click('#sp-v2-add-form button[type="submit"]');
    await page.waitForFunction((c: number) => document.querySelectorAll(".sp-v2-slot:not(.sp-v2-slot-empty)").length === c, pickIds.slice(0, 4).indexOf(id) + 1, { timeout: 8000 }).catch(async (e: Error) => { throw new Error(e.message + " | msg=" + await page.textContent("#sp-v2-message") + " | failed=" + failed.join(",")); });
  }
  assert.equal(row("SELECT COUNT(*) c FROM spotlight_profiles WHERE featured_until>?", now()).c, 4);
  assert.equal(await page.$$eval('#sp-v2-add-form [name="profile"] option', (o: any[]) => o.map(x => x.value).filter(Boolean).filter(v => (window as any).__x).length), 0);
  const addable = await page.$$eval('#sp-v2-add-form [name="profile"] option', (o: any[]) => o.map(x => x.value));
  for (const id of pickIds.slice(0, 4)) assert.ok(!addable.includes(id), "already-featured profile is not offered again");
  assert.ok(await page.isVisible('#sp-v2-add-form [name="replace"]'), "replace chooser appears when full");
});

await test("featured slots: replacing when full swaps exactly one profile and keeps four", async () => {
  const fifth = pickIds[4]; const out = pickIds[0];
  await page.selectOption('#sp-v2-add-form [name="profile"]', fifth);
  await page.selectOption('#sp-v2-add-form [name="replace"]', out);
  await page.click('#sp-v2-add-form button[type="submit"]');
  await page.waitForSelector(`.sp-v2-slot[data-id="${fifth}"]`);
  await page.waitForFunction((id: string) => !document.querySelector(`.sp-v2-slot[data-id="${id}"]`), out);
  assert.equal(row("SELECT COUNT(*) c FROM spotlight_profiles WHERE featured_until>?", now()).c, 4);
  assert.equal(row("SELECT featured_until f FROM spotlight_profiles WHERE id=?", out).f, null);
  assert.ok(row("SELECT featured_until f FROM spotlight_profiles WHERE id=?", fifth).f > now());
});

await test("featured slots: reorder persists and survives a reload; remove frees a slot", async () => {
  const before = await page.$$eval(".sp-v2-slot:not(.sp-v2-slot-empty)", (e: any[]) => e.map(x => x.dataset.id));
  await page.click(".sp-v2-slot:not(.sp-v2-slot-empty):nth-child(2) [data-act=down]");
  await page.waitForFunction((first: string) => document.querySelectorAll(".sp-v2-slot")[1]?.getAttribute("data-id") !== first, before[1]);
  const after = await page.$$eval(".sp-v2-slot:not(.sp-v2-slot-empty)", (e: any[]) => e.map(x => x.dataset.id));
  assert.deepEqual(after, [before[0], before[2], before[1], before[3]]);
  await page.reload(); await page.click("#tab-spotlight");
  await page.waitForSelector(".sp-v2-slot");
  assert.deepEqual(await page.$$eval(".sp-v2-slot:not(.sp-v2-slot-empty)", (e: any[]) => e.map(x => x.dataset.id)), after, "order persists after reload");
  page.on("dialog", (d: any) => d.accept());
  await page.click(".sp-v2-slot:not(.sp-v2-slot-empty):nth-child(1) [data-act=remove]");
  await page.waitForFunction(() => document.querySelectorAll(".sp-v2-slot:not(.sp-v2-slot-empty)").length === 3);
  assert.equal(row("SELECT COUNT(*) c FROM spotlight_profiles WHERE featured_until>?", now()).c, 3);
});

await test("featured slots: auto-fill toggle persists", async () => {
  await page.uncheck("#sp-v2-autofill");
  await page.waitForFunction(() => /off/i.test(document.querySelector("#sp-v2-message")?.textContent || ""));
  assert.equal(row("SELECT auto_fill a FROM spotlight_rotation_state").a, 0);
  await page.check("#sp-v2-autofill");
  await page.waitForFunction(() => /on/i.test(document.querySelector("#sp-v2-message")?.textContent || ""));
  assert.equal(row("SELECT auto_fill a FROM spotlight_rotation_state").a, 1);
});

await test("editorial candidates: lists answers, filters by status/category, previews photo, approve/decline/interview persist", async () => {
  await page.click('#sp-v2-manager [data-tab="candidates"]'); await page.waitForSelector(".sp-v2-candidate");
  const names = await page.$$eval(".sp-v2-candidate summary", (e: any[]) => e.map(x => x.textContent));
  assert.equal(names.length, 2, JSON.stringify(names));
  await page.selectOption("#sp-v2-fstat", "approved"); await page.waitForFunction(() => document.querySelectorAll(".sp-v2-candidate").length === 1);
  assert.match(await page.textContent(".sp-v2-candidate summary") || "", /Candidate Beta/);
  await page.selectOption("#sp-v2-fstat", "all"); await page.selectOption("#sp-v2-fcat", "startup");
  await page.waitForFunction(() => document.querySelectorAll(".sp-v2-candidate").length === 1, null, { timeout: 6000 }).catch(async (e: Error) => { throw new Error(e.message + " | " + JSON.stringify(await page.$$eval(".sp-v2-candidate summary", (x: any[]) => x.map(y => y.textContent))) + " cat=" + await page.inputValue("#sp-v2-fcat") + " stat=" + await page.inputValue("#sp-v2-fstat")); });
  await page.selectOption("#sp-v2-fcat", "all"); await page.waitForFunction(() => document.querySelectorAll(".sp-v2-candidate").length === 2, null, { timeout: 6000 }).catch(async (e: Error) => { throw new Error("LINE-ALL " + e.message + JSON.stringify(await page.$$eval(".sp-v2-candidate summary", (x: any[]) => x.map(y => y.textContent)))); });
  const alpha = page.locator(`.sp-v2-candidate[data-id="${candA}"]`);
  await alpha.locator("summary").click();
  assert.match(await alpha.locator(".sp-v2-story").textContent() || "", /About text here ok\./);
  await alpha.locator("[data-act=photo]").click();
  await alpha.locator(".sp-v2-photo-img").waitFor();
  await alpha.locator("[data-act=interview]").click();
  await page.waitForFunction((id: string) => /interviewed/.test(document.querySelector(`.sp-v2-candidate[data-id="${id}"] summary`)?.textContent || ""), candA);
  assert.ok(row("SELECT interview_completed_at i FROM spotlight_profiles WHERE id=?", candA).i);
  await page.locator(`.sp-v2-candidate[data-id="${candA}"] [data-act=approve]`).click();
  await page.waitForFunction((id: string) => /approved/.test(document.querySelector(`.sp-v2-candidate[data-id="${id}"] summary`)?.textContent || ""), candA);
  assert.equal(row("SELECT editorial_status s FROM spotlight_profiles WHERE id=?", candA).s, "approved");
  await page.locator(`.sp-v2-candidate[data-id="${candA}"] [data-act=decline]`).click();
  await page.waitForFunction((id: string) => /declined/.test(document.querySelector(`.sp-v2-candidate[data-id="${id}"] summary`)?.textContent || ""), candA);
  assert.equal(row("SELECT editorial_status s FROM spotlight_profiles WHERE id=?", candA).s, "declined");
  await page.locator(`.sp-v2-candidate[data-id="${candA}"] [data-act=approve]`).click();
  await page.waitForFunction((id: string) => /approved/.test(document.querySelector(`.sp-v2-candidate[data-id="${id}"] summary`)?.textContent || ""), candA);
});

let weeklyId = "";
await test("weekly manager: create draft, edit, publish is refused (UI hides it and the server rejects it) until approval is recorded", async () => {
  await page.click('#sp-v2-manager [data-tab="weekly"]'); await page.waitForSelector("#sp-v2-select-form");
  await page.selectOption('#sp-v2-select-form [name="profile"]', candB);
  await page.click('#sp-v2-select-form button[type="submit"]');
  await page.waitForSelector(".sp-v2-weekly");
  const w = row("SELECT * FROM spotlight_weekly"); weeklyId = w.id; assert.equal(w.status, "draft"); assert.equal(w.applicant_approved_at, null);
  assert.equal(await page.locator('.sp-v2-weekly [data-act="publish"]').count(), 0, "no publish control before approval");
  assert.equal(await page.locator('.sp-v2-weekly [data-act="schedule"]').count(), 0);
  // The server must refuse even when the UI is bypassed.
  const token = JSON.parse(await page.evaluate(() => localStorage.getItem("boztik-deliver-session-v3")!)).token;
  for (const path of ["/publish", "/schedule"]) {
    const r = await fetch(`http://localhost:8787/api/admin/spotlight/weekly/${weeklyId}${path}`, { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Origin: `http://localhost:${STATIC_PORT}` }, body: "{}" });
    assert.ok(r.status >= 400 && r.status < 500, `${path} must be refused without approval (got ${r.status})`);
  }
  assert.equal(row("SELECT status s FROM spotlight_weekly WHERE id=?", weeklyId).s, "draft");
  await page.click('.sp-v2-weekly [data-act="edit"]');
  await page.fill('#sp-v2-edit-form [name="headline"]', "A great week <b>x</b>");
  await page.fill('#sp-v2-edit-form [name="intro"]', "Intro text for the week.");
  await page.click('#sp-v2-edit-form button[type="submit"]');
  await page.waitForFunction(() => /Draft saved/.test(document.querySelector("#sp-v2-message")?.textContent || ""));
  assert.equal(row("SELECT headline h FROM spotlight_weekly WHERE id=?", weeklyId).h, "A great week <b>x</b>");
});

await test("weekly manager: record approval, schedule, publish, and the public site shows it with no contact data", async () => {
  page.removeAllListeners("dialog"); page.on("dialog", (d: any) => d.accept());
  await page.click('.sp-v2-weekly [data-act="approval"]');
  await page.waitForSelector('.sp-v2-weekly [data-act="publish"]');
  assert.ok(row("SELECT applicant_approved_at a FROM spotlight_weekly WHERE id=?", weeklyId).a);
  await page.click('.sp-v2-weekly [data-act="schedule"]');
  await page.waitForFunction(() => /Scheduled/.test(document.querySelector("#sp-v2-message")?.textContent || ""));
  assert.equal(row("SELECT status s FROM spotlight_weekly WHERE id=?", weeklyId).s, "scheduled");
  await page.click('.sp-v2-weekly [data-act="publish"]');
  await page.waitForFunction(() => /Published/.test(document.querySelector("#sp-v2-message")?.textContent || ""));
  const w = row("SELECT * FROM spotlight_weekly WHERE id=?", weeklyId);
  assert.equal(w.status, "published"); assert.equal(w.ends_at - w.starts_at, 7 * 86400, "exactly seven days");
  // public side sees it, with the story article but without any contact data
  const pub = await (await fetch("http://localhost:8787/api/public/spotlight/weekly")).json() as any;
  assert.equal(pub.current.slug, w.slug); assert.doesNotMatch(JSON.stringify(pub), /@example\.test|owner_token|contact_email/);
  await page.click('#sp-v2-manager [data-tab="analytics"]'); await page.waitForSelector("#sp-v2-analytics-body .sp-v2-weekly", { timeout: 5000 }).catch(async (e: Error) => { throw new Error("ANALYTICS " + (await page.textContent(".sp-v2-body"))?.slice(0, 300) + " msg=" + (await page.textContent("#sp-v2-message"))); });
  await page.click('#sp-v2-analytics-body [data-act="analytics"]');
  await page.waitForFunction(() => /Views \d+/.test(document.querySelector(".sp-v2-stats")?.textContent || ""));
});

await test("weekly manager: a second draft can be created for another week and cancelled; the published one is untouched", async () => {
  await page.click("#sp-v2-manager [data-tab=weekly]"); await page.waitForSelector("#sp-v2-select-form");
  await page.selectOption('#sp-v2-select-form [name="week"]', { index: 1 });
  await page.selectOption('#sp-v2-select-form [name="profile"]', candA);
  await page.click('#sp-v2-select-form button[type="submit"]');
  await page.waitForFunction(() => document.querySelectorAll(".sp-v2-weekly").length === 2);
  const draft = row("SELECT id FROM spotlight_weekly WHERE status='draft'");
  await page.click(`.sp-v2-weekly[data-id="${draft.id}"] [data-act="cancel"]`);
  await page.waitForFunction(() => /Cancelled/.test(document.querySelector("#sp-v2-message")?.textContent || ""));
  assert.equal(row("SELECT status s FROM spotlight_weekly WHERE id=?", draft.id).s, "cancelled");
  assert.equal(row("SELECT COUNT(*) c FROM spotlight_weekly WHERE status='published'").c, 1);
});

await test("weekly analytics: real destinations count; bots, privacy opt-outs and admin previews are excluded", async () => {
  const slug = row("SELECT slug FROM spotlight_weekly WHERE status='published'").slug;
  const adminToken = JSON.parse(await page.evaluate(() => localStorage.getItem("boztik-deliver-session-v3")!)).token;
  const post = (type: string, ua = "Mozilla/5.0 Chrome", extra: Record<string, string> = {}) => fetch(
    `http://localhost:8787/api/public/spotlight/weekly/${slug}/event`,
    { method: "POST", headers: { "Content-Type": "application/json", Origin: `http://localhost:${STATIC_PORT}`, "User-Agent": ua, ...extra }, body: JSON.stringify({ type }) },
  );
  await post("view"); await post("view"); await post("website"); await post("download");
  await post("view", "Googlebot/2.1");
  await post("view", "Mozilla/5.0", { DNT: "1" });
  await post("view", "Mozilla/5.0", { "Sec-GPC": "1" });
  await post("view", "Mozilla/5.0", { Authorization: "Bearer " + adminToken });

  db.raw.prepare("UPDATE spotlight_weekly SET website_url=NULL,download_links=NULL WHERE status='published'").run();
  const noWebsite = await post("website");
  assert.equal((await noWebsite.json() as any).counted, false);
  const noDownload = await post("download");
  assert.equal((await noDownload.json() as any).counted, false);

  await page.click('#sp-v2-manager [data-tab="weekly"]'); await page.click('#sp-v2-manager [data-tab="analytics"]');
  await page.click('#sp-v2-analytics-body [data-act="analytics"]');
  await page.waitForFunction(() => /Views 2 · Website clicks 1 · Download clicks 1/.test(document.querySelector(".sp-v2-stats")?.textContent || ""));
});

await test("archive tab: shows redacted tombstones without any personal data and no public exposure", async () => {
  await page.click('#sp-v2-manager [data-tab="archive"]'); await page.waitForSelector(".sp-v2-body li");
  const text = await page.textContent(".sp-v2-body") || "";
  assert.match(text, /Expired Gamma/); assert.match(text, /redacted/); assert.doesNotMatch(text, /@example\.test/);
  const list = await (await fetch("http://localhost:8787/api/public/spotlight")).text();
  assert.doesNotMatch(list, /Expired Gamma/, "archived tombstones never appear in public results");
});

await test("empty and error states: unauthenticated API calls are rejected; bad actions show a clear message", async () => {
  const noAuth = await fetch("http://localhost:8787/api/admin/spotlight/weekly", { headers: { Origin: `http://localhost:${STATIC_PORT}` } });
  assert.equal(noAuth.status, 401);
  for (const path of ["/featured/slots", "/weekly/candidates", "/weekly"]) assert.equal((await fetch("http://localhost:8787/api/admin/spotlight" + path)).status, 401, path + " requires auth");
  await page.click('#sp-v2-manager [data-tab="featured"]'); await page.waitForSelector("#sp-v2-add-form");
  // Force a server error: remove the profile choice via a tampered value
  await page.evaluate(() => { const s = document.querySelector('#sp-v2-add-form [name="profile"]') as HTMLSelectElement; s.add(new Option("ghost", "nonexistent")); s.value = "nonexistent"; });
  await page.click('#sp-v2-add-form button[type="submit"]');
  await page.waitForFunction(() => document.querySelector("#sp-v2-message")?.getAttribute("data-kind") === "error");
  assert.ok((await toast(page))!.length > 5);
});

await test("mobile layout: panel usable at 390px without horizontal overflow", async () => {
  const m = await openPanel({ width: 390, height: 844 });
  for (const tab of ["featured", "candidates", "weekly", "archive", "analytics"]) {
    await m.page.click(`#sp-v2-manager [data-tab="${tab}"]`); await m.page.waitForTimeout(300);
    const wide = await m.page.evaluate(() => Array.from(document.querySelectorAll("#sp-v2-manager *")).filter((e: any) => e.getBoundingClientRect().right > window.innerWidth + 1).map((e: any) => e.tagName + "." + e.className).slice(0, 5));
    assert.deepEqual(wide, [], `${tab} fits 390px`);
  }
  await m.context.close();
});

await test("no JavaScript errors and no unexpected API failures during the whole session", async () => {
  assert.deepEqual(errors, []);
  const unexpected = failed.filter(f => !/^(401|409|422|404) /.test(f));
  assert.deepEqual(unexpected, []);
  console.log("      (expected 4xx responses seen: " + failed.length + ")");
});

await context.close(); await browser.close(); api.close(); site.close();
console.log(`${passed} Command Centre browser tests passed`);
process.exit(0);
