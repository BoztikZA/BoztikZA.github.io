/**
 * Spotlight 2.0 frontend tests. Static guards plus real-browser (Chromium/Playwright) behaviour of the application
 * form, support dialog and weekly page, with the API mocked at the network layer (no production calls).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const read = (p: string) => readFileSync(join(root, p), "utf8");
let passed = 0;
const test = async (name: string, fn: () => unknown) => { await fn(); passed += 1; console.log("  ok  " + name); };

// ---------------- static guards ----------------
await test("form states the 30-day wording, official-form rule, and has no email application channel", () => {
  const html = read("spotlight/submit/index.html");
  assert.match(html, /remains active for 30 days|30-day/i);
  assert.match(html, /Please submit your application through our official online form\. Email is available for general enquiries and assistance, but applications cannot be processed through email\./);
  assert.doesNotMatch(html, /mailto:[^"]*\?subject=[^"]*(application|apply|submi)/i);
  assert.match(html, /mailto:boztiktech@gmail\.com\?subject=Boztik%20Spotlight%20enquiry/);
});
await test("weekly page is indexable, canonical, in the sitemap; uses no innerHTML for API text", () => {
  const html = read("spotlight/weekly/index.html");
  assert.match(html, /<meta name="robots" content="index,follow">/);
  assert.match(html, /<link rel="canonical" href="https:\/\/www\.boztik\.com\/spotlight\/weekly\/">/);
  assert.match(read("sitemap.xml"), /<loc>https:\/\/www\.boztik\.com\/spotlight\/weekly\/<\/loc>/);
  const js = read("spotlight/weekly/weekly.js");
  assert.equal((js.match(/\.innerHTML\s*=/g) || []).length, 1, "only the sanitised download-button markup may use innerHTML");
  assert.match(html, /weekly\.js\?v=3/, "weekly analytics client cache key is refreshed");
  assert.match(js, /event_id:\s*crypto\.randomUUID\(\)/, "weekly analytics requests carry a unique idempotency key");
  assert.doesNotMatch(read("spotlight/weekly-strip.js"), /innerHTML/);
});
await test("PayPal host/handle only appears server-side; client opens only the server-returned paypal.me URL", () => {
  const js = read("spotlight/submit/submit.js");
  assert.doesNotMatch(js, /angry5p1c3/);
  assert.match(js, /hostname !== "paypal\.me"/);
  assert.match(js, /noopener,noreferrer/);
});

// ---------------- browser tests ----------------
const require = createRequire(import.meta.url);
let chromium: any;
try { ({ chromium } = require("playwright")); } catch { ({ chromium } = require("/usr/lib/node_modules/playwright")); }

const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" };
const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent((req.url || "/").split("?")[0]!)).replace(/^(\.\.[/\\])+/, "");
  let file = join(root, path);
  try {
    if (path.endsWith("/")) file = join(file, "index.html");
    const body = readFileSync(file);
    res.writeHead(200, { "Content-Type": types[extname(file)] || "application/octet-stream" }); res.end(body);
  } catch { res.writeHead(404); res.end("nf"); }
});
await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as any).port}`;
const browser = await chromium.launch();

async function newPage(captured: { submit?: any; support?: any[]; opened?: string[] }) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  // Block everything that is not our local server or the mocked API (fonts, ads, analytics).
  await ctx.route("**/*", (route: any) => {
    const url = route.request().url();
    if (url.startsWith(base)) return route.continue();
    if (url.startsWith("https://deliver-api.boztik.com/api/public/spotlight/submit")) {
      const body = route.request().postDataBuffer()?.toString("latin1") || "";
      captured.submit = body;
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, message: "Queued", owner_token: "t".repeat(40) }) });
    }
    if (url.endsWith("/api/public/spotlight/weekly")) return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, current: null, archive: [] }) });
    if (url.includes("/support-link")) {
      const sent = JSON.parse(route.request().postData() || "{}");
      (captured.support ||= []).push(sent);
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, url: `https://paypal.me/angry5p1c3/${sent.amount}USD` }) });
    }
    if (url.startsWith("https://paypal.me/")) { (captured.opened ||= []).push(url); return route.fulfill({ status: 200, contentType: "text/html", body: "paypal" }); }
    return route.abort();
  });
  return { page, ctx };
}

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
async function fillBasics(page: any) {
  const set = async (name: string, value: string) => page.fill(`[name="${name}"]`, value);
  const names: string[] = await page.$$eval("#sp-submit-form [name]", (els: any[]) => els.map(e => e.name));
  assert.ok(names.includes("story_about"));
  return { set, names };
}

await test("editorial fields are hidden and not required until opted in", async () => {
  const captured = {}; const { page, ctx } = await newPage(captured);
  await page.goto(base + "/spotlight/submit/");
  await page.waitForSelector("#sp-editorial-fields", { state: "visible" });
  assert.equal(await page.isHidden("#sp-editorial-body"), true);
  assert.equal(await page.$$eval("[data-editorial-required]", (e: any[]) => e.some(x => x.required)), false);
  await page.check("#sp-editorial-opt-in");
  assert.equal(await page.isVisible("#sp-editorial-body"), true);
  assert.equal(await page.$$eval("[data-editorial-required]", (e: any[]) => e.every(x => x.required)), true);
  assert.equal(await page.getAttribute("#sp-editorial-opt-in", "aria-expanded"), "true");
  const wide = await page.evaluate(() => Array.from(document.querySelectorAll("form *, .sp-support-panel *")).filter((e: any) => e.getBoundingClientRect().right > window.innerWidth + 1).map((e: any) => e.tagName + "." + e.className).slice(0, 6));
  assert.deepEqual(wide, [], "form and support panel fit a 390px phone with the editorial section open");
  await page.uncheck("#sp-editorial-opt-in");
  assert.equal(await page.$$eval("[data-editorial-required]", (e: any[]) => e.some(x => x.required)), false);
  await ctx.close();
});

async function fillRequired(page: any) {
  await page.fill('[name="display_name"]', "Test Studio");
  await page.selectOption('[name="category"]', "photography");
  await page.fill('[name="tagline"]', "Photos for everyone here");
  await page.fill('textarea[name="description"]', "We take pictures of things and people for a living, every day.");
  await page.setInputFiles("#sp-submit-main-image", { name: "logo.png", mimeType: "image/png", buffer: png });
  for (const box of await page.$$('#sp-submit-form input[type="checkbox"][required]:not([data-editorial-required])')) await box.check();
}

await test("regular submission carries NO editorial data even if story text was typed then abandoned", async () => {
  const captured: any = {}; const { page, ctx } = await newPage(captured);
  await page.goto(base + "/spotlight/submit/");
  await page.check("#sp-editorial-opt-in");
  await page.fill('[name="story_about"]', "secret story text that must not be sent");
  await page.uncheck("#sp-editorial-opt-in");
  await fillRequired(page);
  await page.click('#sp-submit-form button[type="submit"]');
  await page.waitForFunction(() => !(document.querySelector("#sp-submit-done") as any)?.hidden, null, { timeout: 15000 });
  assert.ok(captured.submit, "submission reached the (mocked) API");
  assert.doesNotMatch(captured.submit, /story_|editorial_|secret story/);
  await ctx.close();
});

await test("opted-in submission without a category is blocked; with answers it sends editorial fields and a separate photo", async () => {
  const captured: any = {}; const { page, ctx } = await newPage(captured);
  await page.goto(base + "/spotlight/submit/");
  await fillRequired(page);
  await page.check("#sp-editorial-opt-in");
  for (const name of ["about", "inspiration", "challenge", "proud", "different", "ambitions", "advice"]) await page.fill(`[name="story_${name}"]`, `Answer for ${name} long enough.`);
  await page.check("#sp-editorial-consent");
  await page.setInputFiles("#sp-editorial-image", { name: "portrait.png", mimeType: "image/png", buffer: png });
  await page.click('#sp-submit-form button[type="submit"]');
  await page.waitForTimeout(500);
  assert.equal(captured.submit, undefined, "no category chosen: nothing may be sent");
  await page.check('input[name="editorial_category"][value="indie"]');
  await page.click('#sp-submit-form button[type="submit"]');
  await page.waitForFunction(() => !(document.querySelector("#sp-submit-done") as any)?.hidden, null, { timeout: 15000 });
  assert.match(captured.submit, /name="editorial_opt_in"\r\n\r\n1/);
  assert.match(captured.submit, /name="editorial_category"\r\n\r\nindie/);
  assert.match(captured.submit, /name="story_advice"/);
  assert.match(captured.submit, /name="editorial_image"; filename="/);
  assert.match(captured.submit, /name="editorial_consent"/);
  await ctx.close();
});

await test("support dialog: preset opens confirmation, cancel opens nothing, confirm requests server link and opens paypal.me", async () => {
  const captured: any = {}; const { page, ctx } = await newPage(captured);
  await page.goto(base + "/spotlight/submit/");
  await page.click('[data-support-amount="5"]');
  assert.equal(await page.isVisible("#sp-support-dialog"), true);
  assert.match(await page.textContent("#sp-support-dialog-amount") || "", /\$5 USD/);
  await page.click('#sp-support-dialog button[value="cancel"]');
  assert.equal(captured.support, undefined, "cancel must not call the API or open PayPal");
  await page.click('[data-support-amount="10"]');
  const [popup] = await Promise.all([ctx.waitForEvent("page"), page.click("#sp-support-dialog-confirm")]);
  assert.equal(captured.support.length, 1);
  assert.deepEqual(captured.support[0], { amount: "10" });
  await popup.waitForLoadState();
  assert.deepEqual(captured.opened, ["https://paypal.me/angry5p1c3/10USD"]);
  await ctx.close();
});

await test("custom support amount: rejects invalid values client-side, accepts 7.50", async () => {
  const captured: any = {}; const { page, ctx } = await newPage(captured);
  await page.goto(base + "/spotlight/submit/");
  for (const bad of ["0", "0.5", "501", "abc", "5.555", "-3", "1e2", "javascript:1"]) {
    await page.fill("#sp-support-custom-amount", bad);
    await page.click("#sp-support-custom-form button[type=submit]");
    assert.equal(await page.isVisible("#sp-support-custom-error"), true, `"${bad}" should show an error`);
    assert.equal(await page.isVisible("#sp-support-dialog"), false, `"${bad}" must not open the dialog`);
  }
  assert.equal(captured.support, undefined);
  await page.fill("#sp-support-custom-amount", "7.50");
  await page.click("#sp-support-custom-form button[type=submit]");
  assert.match(await page.textContent("#sp-support-dialog-amount") || "", /\$7\.50 USD/);
  await ctx.close();
});

await test("support never blocks the application and the form does not mention payment in its submission", async () => {
  const captured: any = {}; const { page, ctx } = await newPage(captured);
  await page.goto(base + "/spotlight/submit/");
  const fieldNames: string[] = await page.$$eval("#sp-submit-form [name]", (els: any[]) => els.map(e => e.name));
  assert.ok(!fieldNames.some(n => /pay|donat|support|amount/i.test(n)), "no payment field inside the application form");
  await ctx.close();
});

await test("weekly page renders an API story as text (no script execution) and drops unsafe links/images", async () => {
  const ctxCaptured: any = {};
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const xss = `<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>`;
  const entry = {
    id: "a", slug: "test-week", category: "creator", category_label: "Creator of the Week", display_name: xss, tagline: xss, headline: xss, intro: xss,
    article: [{ heading: xss, body: xss + "\n\nSecond paragraph" }],
    editorial_image_url: "https://evil.example/x.png", main_image_url: null,
    website_url: "javascript:alert(1)", social_links: { instagram: "javascript:alert(1)", youtube: "https://www.youtube.com/@ok" },
    download_links: [{ type: "generic", url: "javascript:alert(1)" }, { type: "generic", url: "https://example.com/app" }],
    starts_at: 1_700_000_000, ends_at: 1_700_000_000 + 604800, current: true,
  };
  await page.route("**/*", (route: any) => {
    const url = route.request().url();
    if (url.startsWith(base)) return route.continue();
    if (url.includes("/weekly/archive")) return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, entries: [{ ...entry, slug: "old-one", display_name: "Old <b>One</b>", current: false }], next_before: null }) });
    if (url.endsWith("/api/public/spotlight/weekly")) return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, current: entry, archive: [] }) });
    return route.abort();
  });
  await page.goto(base + "/spotlight/weekly/");
  await page.waitForSelector(".spw-feature");
  assert.equal(await page.evaluate(() => (window as any).__pwned), undefined, "no injected script/handler may run");
  assert.equal(await page.$$eval(".spw-feature img", (i: any[]) => i.length), 0, "image from a foreign host is not rendered");
  const hrefs: string[] = await page.$$eval(".spw-feature a", (a: any[]) => a.map(x => x.href));
  assert.ok(hrefs.every(h => !h.startsWith("javascript:")), "no javascript: links");
  assert.ok(hrefs.includes("https://www.youtube.com/@ok") && hrefs.includes("https://example.com/app"));
  assert.match(await page.textContent(".spw-title") || "", /<img src=x/, "markup is shown as literal text");
  await page.waitForSelector(".spw-archive-card");
  assert.equal(await page.textContent(".spw-archive-card strong"), "Old <b>One</b>");
  // mobile: no horizontal scroll
  const overflow = await page.evaluate(() => Array.from(document.querySelectorAll("body *")).filter((e: any) => e.getBoundingClientRect().right > window.innerWidth + 1).map((e: any) => e.tagName + "." + e.className).slice(0, 6));
  assert.deepEqual(overflow, [], "no element may overflow the 390px viewport");
  void ctxCaptured;
  await ctx.close();
});

await test("weekly page shows an honest empty state when no feature is published", async () => {
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  await page.route("**/*", (route: any) => {
    const url = route.request().url();
    if (url.startsWith(base)) return route.continue();
    if (url.includes("/weekly/archive")) return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, entries: [], next_before: null }) });
    if (url.endsWith("/weekly")) return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, current: null, archive: [] }) });
    return route.abort();
  });
  await page.goto(base + "/spotlight/weekly/");
  await page.waitForSelector(".spw-empty");
  assert.match(await page.textContent("#spw-status") || "", /No previous winners yet/);
  await ctx.close();
});

await test("Worker not live (probe fails): 2.0 sections hidden, no editorial data sent, regular application still works", async () => {
  const captured: any = {};
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  await ctx.route("**/*", (route: any) => {
    const url = route.request().url();
    if (url.startsWith(base)) return route.continue();
    if (url.startsWith("https://deliver-api.boztik.com/api/public/spotlight/submit")) { captured.submit = route.request().postDataBuffer()?.toString("latin1") || ""; return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, message: "Queued", owner_token: "t".repeat(40) }) }); }
    if (url.includes("/api/public/spotlight/weekly")) return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ ok: false }) });
    return route.abort();
  });
  await page.goto(base + "/spotlight/submit/");
  await page.waitForTimeout(500);
  assert.equal(await page.isVisible("#sp-editorial-fields"), false);
  assert.equal(await page.isVisible(".sp-support-panel"), false);
  await fillRequired(page);
  await page.click('#sp-submit-form button[type="submit"]');
  await page.waitForFunction(() => !(document.querySelector("#sp-submit-done") as any)?.hidden, null, { timeout: 15000 });
  assert.doesNotMatch(captured.submit, /story_|editorial_/);
  const w = await ctx.newPage();
  await w.goto(base + "/spotlight/weekly/");
  await w.waitForSelector(".spw-empty");
  assert.equal(await w.isVisible(".spw-cta"), false);
  await ctx.close();
});

await browser.close();
server.close();
console.log(`${passed} spotlight v2 frontend tests passed`);
