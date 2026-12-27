// Boztik Learning Premium: the PUBLIC course preview and its purchase gating, in the real page scripts.
// Bundles the real learning/premium/js/catalogue.js and course.js with esbuild and runs them against a small fake DOM and a
// mocked fetch. No network, no PayPal, no browser, nothing is deployed. Server-side guarantees (no entitlement without a
// verified PayPal event, Coming Soon courses cannot be bought, private routes need a learner) are covered by
// learning-premium-payments-test.mts and learning-premium-access-test.mts; this file covers what a visitor sees.
//   npm run test:learning-premium-preview
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const COURSE = "advanced-cybersecurity-ethical-hacking";
const MARKETING_COURSES = ["professional-digital-marketing-seo-social-media", "practical-ai-business-automation"];
const MARKETING_JSON = readFileSync(path.join(REPO, "learning/premium/data/courses.json"), "utf8");
const TMP = mkdtempSync(path.join(tmpdir(), "boztik-premium-preview-"));

// ---------------------------------------------------------------- Minimal fake DOM (just what the page scripts touch)
class TextNode { nodeType = 3; constructor(public data: string) {} get textContent() { return this.data; } }
class El {
  nodeType = 1;
  attrs = new Map<string, string>();
  children: Array<El | TextNode> = [];
  className = "";
  listeners = new Map<string, Function[]>();
  scrolled = 0;
  focused = 0;
  constructor(public tag: string) {}
  setAttribute(k: string, v: string) { this.attrs.set(k, v); }
  getAttribute(k: string) { return k === "class" ? this.className : this.attrs.get(k) ?? null; }
  get id() { return this.attrs.get("id") ?? ""; }
  get href() { return this.attrs.get("href") ?? ""; }
  set textContent(v: string) { this.children = [new TextNode(String(v))]; }
  get textContent(): string { return this.children.map((c) => c.textContent).join(""); }
  // Like the real DOM: anything that is not a Node is converted to a string, so append(null) renders the text "null".
  append(...kids: unknown[]) { for (const k of kids) this.children.push(k instanceof El || k instanceof TextNode ? k : new TextNode(String(k))); }
  replaceChildren() { this.children = []; }
  addEventListener(type: string, fn: Function) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  removeEventListener() {}
  hasClass(c: string) { return this.className.split(/\s+/).includes(c); }
  get classList() {
    const el = this;
    return {
      add(c: string) { if (!el.hasClass(c)) el.className = `${el.className} ${c}`.trim(); },
      remove(c: string) { el.className = el.className.split(/\s+/).filter((x) => x && x !== c).join(" "); },
      contains: (c: string) => el.hasClass(c),
      toggle(c: string, on?: boolean) { const want = on ?? !el.hasClass(c); if (want) this.add(c); else this.remove(c); },
    };
  }
  scrollIntoView() { this.scrolled += 1; }
  focus() { this.focused += 1; }
  remove() {}
  *descendants(): Generator<El> { for (const c of this.children) if (c instanceof El) { yield c; yield* c.descendants(); } }
  matches(sel: string) {
    if (sel.startsWith("#")) return this.id === sel.slice(1);
    if (sel.startsWith(".")) return this.hasClass(sel.slice(1));
    if (/^[a-z0-9]+$/.test(sel)) return this.tag === sel;
    throw new Error(`fake DOM does not support selector ${sel}`);
  }
  querySelectorAll(sel: string) { return [...this.descendants()].filter((e) => e.matches(sel)); }
  querySelector(sel: string) { return this.querySelectorAll(sel)[0] ?? null; }
}

const textOf = (el: El) => el.textContent.replace(/\s+/g, " ").trim();
const buttons = (el: El) => el.querySelectorAll("button");
const links = (el: El) => el.querySelectorAll("a");

interface Opts {
  script: "catalogue" | "course";
  hash?: string;
  search?: string;
  signedIn?: boolean;
  premiumConfig?: Record<string, unknown>;
  legacyWorker?: boolean;
  catalogueStatus?: number;
  catalogueSlugs?: string[];
  available?: string[];
  outline?: { status: number; body: Record<string, unknown> };
}

const bundles = new Map<string, string>();
async function bundled(script: "catalogue" | "course") {
  const cached = bundles.get(script);
  if (cached) return cached;
  const entry = path.join(REPO, "learning/premium/js", `${script}.js`);
  const out = await build({ entryPoints: [entry], bundle: true, format: "esm", write: false, platform: "neutral", logLevel: "silent" });
  const file = path.join(TMP, `${script}.mjs`);
  writeFileSync(file, out.outputFiles[0]!.text);
  bundles.set(script, file);
  return file;
}

let runCounter = 0;
async function runPage(opts: Opts) {
  const app = new El("div");
  app.setAttribute("id", "app");
  const body = new El("body");
  const calls: Array<{ url: string; method: string; authorised: boolean }> = [];
  const unexpected: string[] = [];
  const define = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

  const doc = {
    body,
    activeElement: null,
    createElement: (tag: string) => new El(tag),
    createTextNode: (t: string) => new TextNode(t),
    createDocumentFragment: () => new El("#fragment"),
    querySelector: (sel: string) => (sel === "#app" ? app : app.querySelector(sel) ?? body.querySelector(sel)),
    querySelectorAll: (sel: string) => [...app.querySelectorAll(sel), ...body.querySelectorAll(sel)],
    getElementById: (id: string) => (id === "app" ? app : app.querySelector(`#${id}`)),
    addEventListener() {},
    removeEventListener() {},
  };
  define("document", doc);
  define("window", { addEventListener() {}, dispatchEvent() { return true; }, matchMedia: () => ({ matches: false }) });
  define("location", { hostname: "www.boztik.com", hash: opts.hash ?? "", search: opts.search ?? "", pathname: "/" });
  define("localStorage", {
    getItem: () => (opts.signedIn ? JSON.stringify({ token: "learner-token", ref: "BZL-TEST", name: "Test Learner" }) : null),
    setItem() {}, removeItem() {},
  });
  define("fetch", async (input: unknown, init: { method?: string; headers?: Record<string, string> } = {}) => {
    const url = String(input);
    calls.push({ url, method: init.method ?? "GET", authorised: Boolean(init.headers?.Authorization) });
    const reply = (status: number, data: unknown) => ({ ok: status < 400, status, json: async () => data });
    if (url.endsWith("/learning/premium/data/courses.json")) return reply(200, JSON.parse(MARKETING_JSON));
    if (url.endsWith("/api/learning/config")) return reply(200, opts.legacyWorker
      ? { ok: true }
      : { ok: true, premium: opts.premiumConfig ?? { enabled: true, priceCents: 500 } });
    if (url.endsWith("/api/learning/premium/catalogue")) {
      if (opts.catalogueStatus) return reply(opts.catalogueStatus, { ok: false, code: "invalid_session", error: "This private link is not valid." });
      const open = new Set(opts.available ?? []);
      return reply(200, { ok: true, courses: (opts.catalogueSlugs ?? [COURSE, ...MARKETING_COURSES]).map((slug) => ({ slug, available: open.has(slug) })) });
    }
    if (/\/api\/learning\/premium\/courses\/[a-z0-9-]+\/outline$/.test(url)) return reply(opts.outline?.status ?? 401, opts.outline?.body ?? { ok: false, code: "unauthorised", error: "Sign in." });
    unexpected.push(url);
    return reply(500, { ok: false });
  });

  const file = await bundled(opts.script);
  await import(`${pathToFileURL(file).href}?run=${++runCounter}`);
  for (let i = 0; i < 200; i++) {
    await new Promise((r) => setTimeout(r, 2));
    const t = textOf(app);
    if (t && !t.startsWith("Loading")) break;
  }
  return { app, calls, unexpected, text: textOf(app) };
}

const card = (app: El, slug: string) => app.querySelector(`#course-${slug}`);
let passed = 0;
async function test(name: string, fn: () => Promise<void>) { await fn(); passed += 1; console.log("  ok ", name); }

// ---------------------------------------------------------------- Public marketing data never carries private content
await test("public courses.json holds marketing copy only, never lesson bodies, exam banks or workbooks", async () => {
  const data = JSON.parse(MARKETING_JSON);
  const allowed = new Set(["slug", "title", "category", "level", "summary", "targetLearner", "outcomes", "skills", "modules", "notFor"]);
  for (const c of data.courses) {
    for (const key of Object.keys(c)) assert.ok(allowed.has(key), `${c.slug}: unexpected public field "${key}"`);
    assert.ok(c.modules.every((m: unknown) => typeof m === "string"), `${c.slug}: modules are titles only`);
  }
  const cyber = data.courses.find((c: any) => c.slug === COURSE);
  for (const key of ["title", "summary", "level", "targetLearner", "outcomes", "skills", "modules"]) assert.ok(cyber[key]?.length, `Cybersecurity overview needs ${key}`);
  assert.doesNotMatch(MARKETING_JSON, /"(?:blocks|lessons|questions|correct|answers|workbook[A-Za-z]*)"\s*:/);
});

// ---------------------------------------------------------------- Public visitor sees the overview and can buy
await test("a visitor with no private link sees the full Cybersecurity overview, highlighted, with no sign-in prompt", async () => {
  const { app, calls, unexpected, text } = await runPage({ script: "catalogue", hash: `#course-${COURSE}`, available: [COURSE] });
  assert.deepEqual(unexpected, [], "the public page makes no unexpected requests");
  assert.ok(calls.every((c) => !c.authorised), "a visitor without a session sends no credentials");
  assert.ok(!calls.some((c) => c.url.includes("/premium/me")), "no learner-only call for a visitor");
  assert.doesNotMatch(text, /Open your private link|private link or recovery code on this device/i);
  assert.doesNotMatch(text, /\bnull\b|\bundefined\b/, "no stray null/undefined text on the public page");

  const cyber = card(app, COURSE);
  assert.ok(cyber, "the course has a stable anchor id: course-<slug>");
  assert.ok(cyber.hasClass("lh-premium-target"), "the linked course is highlighted");
  assert.ok(cyber.scrolled >= 1 && cyber.focused >= 1, "the linked course is scrolled to and focused");
  const t = textOf(cyber);
  for (const expected of [
    "Advanced Cybersecurity and Ethical Hacking", "Intermediate to advanced",
    "Authorised, controlled-lab security testing",                // description
    "IT and security staff",                                       // intended audience
    "Plan a security test with written scope",                     // learning outcome
    "Authorised testing foundations",                              // module
    "Skills you will develop", "Report writing",                   // skills
    "$5", "(USD)", "lifetime access", "PDF workbook",              // price and what is included
    "verified", "public course overview",                          // public/private distinction
  ]) assert.ok(t.includes(expected), `overview should include "${expected}"`);
  const buy = buttons(cyber);
  assert.equal(buy.length, 1);
  assert.equal(textOf(buy[0]!), "Buy for $5 (USD)");
});

await test("public previews remain available when the deployed Worker lacks Premium catalogue support", async () => {
  const { app, calls, unexpected, text } = await runPage({
    script: "catalogue",
    hash: `#course-${COURSE}`,
    signedIn: true,
    legacyWorker: true,
    catalogueStatus: 401,
  });
  assert.deepEqual(unexpected, []);
  assert.ok(calls.every((c) => !c.authorised), "the public page does not send learner credentials");
  assert.ok(!calls.some((c) => c.url.includes("/premium/me")), "learner account APIs are not called when public readiness checks fail");
  assert.match(text, /Public course previews remain available/);
  assert.match(text, /server could not confirm course readiness/);
  assert.doesNotMatch(text, /This private link is not valid|Premium is unavailable right now/);
  assert.match(textOf(card(app, COURSE)!), /release status cannot be confirmed/);
  assert.equal(buttons(card(app, COURSE)!).length, 0, "unknown readiness never enables purchase");
  for (const slug of MARKETING_COURSES) {
    const c = card(app, slug)!;
    assert.match(textOf(c), /Coming soon/);
    assert.equal(buttons(c).length, 0, `${slug} remains non-purchasable`);
  }
});

await test("incomplete release-status data fails closed even when Cybersecurity is marked available", async () => {
  const { app, calls, text } = await runPage({
    script: "catalogue",
    hash: `#course-${COURSE}`,
    signedIn: true,
    catalogueSlugs: [COURSE],
    available: [COURSE],
  });
  assert.match(text, /server could not confirm course readiness/);
  assert.equal(buttons(card(app, COURSE)!).length, 0, "partial catalogue data never enables checkout");
  assert.ok(!calls.some((c) => c.url.includes("/premium/me")), "learner details wait until all public readiness data is valid");
});

await test("Digital Marketing and Practical AI stay Coming Soon with no purchase action", async () => {
  const { app } = await runPage({ script: "catalogue", hash: `#course-${COURSE}`, available: [COURSE] });
  for (const slug of MARKETING_COURSES) {
    const c = card(app, slug)!;
    assert.ok(c, `${slug} keeps its own card`);
    assert.match(textOf(c), /Coming soon/);
    assert.equal(buttons(c).length, 0, `${slug} must not be purchasable`);
    assert.equal(links(c).length, 0, `${slug} must not link to a private course`);
  }
  assert.equal(buttons(app).length, 1, "only the launched course can be bought");
});

await test("no Buy button when purchasing is not enabled on the server", async () => {
  const { app } = await runPage({ script: "catalogue", hash: `#course-${COURSE}`, available: [COURSE], premiumConfig: { enabled: false, priceCents: 500 } });
  assert.equal(buttons(app).length, 0, "no misleading purchase button while checkout is off");
  assert.match(textOf(card(app, COURSE)!), /Purchasing opens soon/);
});

await test("no Buy button for a course whose private content is not published", async () => {
  const { app } = await runPage({ script: "catalogue", hash: `#course-${COURSE}`, available: [] });
  assert.equal(buttons(app).length, 0);
  assert.match(textOf(card(app, COURSE)!), /Coming soon/);
});

await test("a malformed or unknown anchor never breaks the catalogue or highlights anything", async () => {
  for (const hash of ["#course-%E0%A4%A", "#course-../../etc", "#not-a-course", "#course-does-not-exist"]) {
    const { app, text } = await runPage({ script: "catalogue", hash, available: [COURSE] });
    assert.match(text, /Boztik Learning Premium/);
    assert.equal(app.querySelectorAll(".lh-premium-target").length, 0, `${hash} highlights nothing`);
  }
});

// ---------------------------------------------------------------- Private course page stays private
await test("the private course page shows no course content without a session and points visitors to the public overview", async () => {
  const { app, calls, text } = await runPage({ script: "course", search: `?course=${COURSE}`, outline: { status: 401, body: { ok: false, code: "unauthorised", error: "Sign in." } } });
  assert.match(text, /Open your private link/);
  assert.match(text, /private learner area/i);
  assert.ok(links(app).some((a) => a.href === `/learning/premium/#course-${COURSE}`), "offers the public overview");
  assert.doesNotMatch(text, /Download workbook|Final exam|Start learning|Continue learning|Your progress/);
  assert.equal(calls.filter((c) => c.url.includes("/outline")).length, 1);
  assert.ok(calls.every((c) => !c.authorised));
});

await test("a signed-in learner without a purchase gets no lessons or workbook from the private course page", async () => {
  const { app, calls, text } = await runPage({ script: "course", search: `?course=${COURSE}`, signedIn: true, outline: { status: 402, body: { ok: false, code: "premium_access_required", error: "Purchase required." } } });
  assert.match(text, /do not have access to this course yet/);
  assert.doesNotMatch(text, /Download workbook|Final exam|Start learning|Continue learning/);
  assert.ok(calls.some((c) => c.url.includes("/outline") && c.authorised), "the entitlement decision is made by the server");
  assert.ok(links(app).every((a) => !a.href.includes("/learn/") && !a.href.includes("/exam/")), "no lesson or exam links are rendered");
});

rmSync(TMP, { recursive: true, force: true });
console.log(`\n${passed} premium preview tests passed`);
