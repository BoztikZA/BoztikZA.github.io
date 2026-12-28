// Boztik Learning Premium: learner exam page, end to end in a real browser.
// The real Worker runs on localhost:8787 (SQLite D1 + in-memory R2), the learning pages are served from the repo on
// localhost:8124, and Chromium drives the exam. Nothing touches PayPal or production.
//   npm run test:learning-premium-exam-ui
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import http from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import worker from "../src/index.ts";
import { sessionTokenHash } from "../src/lib/auth.ts";
import { PREMIUM_COURSES } from "../src/learning/premium/catalogue.ts";
import { PREMIUM_MIGRATIONS } from "../src/learning/premium/database-readiness.ts";
import { putPremiumObject } from "../src/learning/premium/content.ts";
import { SqliteD1 } from "./lib/sqlite-d1.mts";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright") as typeof import("playwright");

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const SCRATCH = process.env.EXAM_UI_SCREENSHOTS ?? "";
const API_PORT = 8787, WEB_PORT = 8124, WEB_ORIGIN = `http://localhost:${WEB_PORT}`;
const SALT = "premium-exam-ui-salt", ADMIN = "admin-token";
const COURSE = PREMIUM_COURSES[0]!.slug;
const now = () => Math.floor(Date.now() / 1000);
const ctx = { waitUntil() {}, passThroughOnException() {} } as any;

// ---------------------------------------------------------------- Fixture exam (answers known to this test only)
type Fx = { id: string; module: string; kind: string; prompt: string; options: string[]; correct: number[]; explain: string };
const QUESTIONS: Fx[] = [
  { id: "q1", module: "m01", kind: "single", prompt: "Pick B for the UI test.", options: ["A", "B", "C"], correct: [1], explain: "B is correct in the UI fixture. A and C are plausible mistakes." },
  { id: "q2", module: "m01", kind: "truefalse", prompt: "Is the UI fixture true?", options: ["True", "False"], correct: [0], explain: "True is correct in the UI fixture. False is the plausible error." },
  { id: "q3", module: "m01", kind: "multi", prompt: "Pick both correct options.", options: ["Yes one", "No", "Yes two", "No again"], correct: [0, 2], explain: "Both correct options are needed in the UI fixture. A partial answer is wrong." },
  { id: "q4", module: "m02", kind: "scenario", prompt: "Choose Right for the UI scenario.", options: ["Wrong", "Right", "Also wrong"], correct: [1], explain: "Right is the answer in this UI fixture scenario. The others are plausible errors." },
  { id: "q5", module: "m02", kind: "single", prompt: "Module two picks C.", options: ["A", "B", "C"], correct: [2], explain: "C is correct for module two in the UI fixture." },
  { id: "q6", module: "m02", kind: "truefalse", prompt: "Module two statement is false.", options: ["True", "False"], correct: [1], explain: "False is correct for this UI fixture statement." },
];
const EXAM = { passMark: 70, questionsPerAttempt: 6, questions: QUESTIONS };
// Minimal published course fixture satisfies the server-side progression gate.
// These tests focus on the exam UI, so each learner is seeded as having completed this lesson.
const COURSE_FIXTURE = {
  title: "Premium exam UI fixture",
  modules: [{ id: "m01", title: "Fixture module", lessons: [{ id: "m01-l01", title: "Completed fixture lesson", minutes: 1, blocks: [{ type: "p", text: "Fixture lesson introduction." }, { type: "exercise", title: "Apply the lesson", intro: "Complete this short practice task.", tasks: ["Review the example and identify the key point."], reflection: "What would you improve?" }, { type: "exercise", title: "Apply the lesson", intro: "Complete a separate practice task.", tasks: ["Identify the risk.", "Record a mitigation."], reflection: "What would you improve next?" }, { type: "check", id: "fixture-check", kind: "single", prompt: "Which option demonstrates a properly labelled answer group?", options: ["A labelled group", "An unlabelled list"], correct: [0], explain: "A labelled group gives assistive technology a meaningful name for the answer choices.", passed: false }] }] }],
};
const answerFor = (prompt: string) => QUESTIONS.find((q) => q.prompt === prompt)!;

// ---------------------------------------------------------------- Environment
class FakeR2 {
  objects = new Map<string, { bytes: Uint8Array; customMetadata?: Record<string, string>; checksums: { sha256: ArrayBuffer } }>();
  async put(key: string, value: Uint8Array, options: { customMetadata?: Record<string, string>; sha256?: ArrayBuffer } = {}) {
    const digest = options.sha256 ?? await crypto.subtle.digest("SHA-256", value);
    this.objects.set(key, { bytes: value.slice(), customMetadata: options.customMetadata, checksums: { sha256: digest } });
    return { key, size: value.byteLength, customMetadata: options.customMetadata, checksums: { sha256: digest } };
  }
  async get(key: string) {
    const o = this.objects.get(key);
    if (!o) return null;
    return {
      size: o.bytes.byteLength,
      customMetadata: o.customMetadata,
      checksums: o.checksums,
      body: new Response(o.bytes).body,
      text: async () => new TextDecoder().decode(o.bytes),
      arrayBuffer: async () => o.bytes.slice().buffer,
    };
  }
  async delete(key: string) { this.objects.delete(key); }
  async head(key: string) { const o = this.objects.get(key); return o ? { size: o.bytes.byteLength } : null; }
  async list(opts: { prefix?: string }) { return { objects: [...this.objects.entries()].filter(([k]) => !opts.prefix || k.startsWith(opts.prefix)).map(([key, o]) => ({ key, size: o.bytes.byteLength, uploaded: new Date() })), truncated: false }; }
}

const db = new SqliteD1();
// The browser fixture exercises normal learner flows against a fully migrated
// Premium schema. Missing-ledger behavior is covered separately by readiness tests.
db.raw.exec("CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT DEFAULT CURRENT_TIMESTAMP)");
const insertMigration = db.raw.prepare("INSERT INTO d1_migrations (name) VALUES (?)");
for (const name of PREMIUM_MIGRATIONS) insertMigration.run(name);
const env: any = {
  DB: db as any, BUCKET: new FakeR2() as any, AUTH_TOKEN_SALT: SALT, ALLOWED_ORIGINS: WEB_ORIGIN, PUBLIC_ORIGIN: WEB_ORIGIN,
  RATE_LIMIT_PUBLIC_PER_MINUTE: "100000", LEARNING_PREMIUM_ENABLED: "1", PAYPAL_CLIENT_ID: "c", PAYPAL_CLIENT_SECRET: "s", PAYPAL_WEBHOOK_ID: "w",
  ADMIN_USERNAME: "a", ADMIN_PASSWORD_HASH: "x", STORAGE_LIMIT_BYTES: "0", MAX_UPLOAD_BYTES: "0", MAX_FILES_PER_DELIVERY: "0", SESSION_HOURS: "12",
  DEFAULT_EXPIRY_HOURS: "24", ABANDONED_UPLOAD_GRACE_HOURS: "1", LOGIN_MAX_FAILURES: "8", PAGE_ANALYTICS_ALLOWED: "",
};
db.raw.prepare("INSERT INTO sessions(token_hash,email,created_at,expires_at) VALUES(?,?,?,?)").run(await sessionTokenHash(ADMIN, SALT), "admin@example.test", now(), now() + 36000);
await putPremiumObject(env, COURSE, "course", new TextEncoder().encode(JSON.stringify(COURSE_FIXTURE)), "application/json", "admin:test");
const masterWorkbook = await PDFDocument.create();
masterWorkbook.addPage([595.28, 841.89]).drawText("Private master workbook fixture");
const MASTER_WORKBOOK_PDF = await masterWorkbook.save();
await putPremiumObject(env, COURSE, "exam", new TextEncoder().encode(JSON.stringify(EXAM)), "application/json", "admin:test");
await putPremiumObject(env, COURSE, "workbook", MASTER_WORKBOOK_PDF, "application/pdf", "admin:test");

// ---------------------------------------------------------------- Servers
const apiServer = http.createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers[k] = v;
  const response = await worker.fetch(new Request(`http://localhost:${API_PORT}${req.url}`, { method: req.method, headers, body: body && req.method !== "GET" ? body : undefined }), env, ctx);
  const out: Record<string, string> = {};
  response.headers.forEach((v, k) => { out[k] = v; });
  res.writeHead(response.status, out);
  res.end(Buffer.from(await response.arrayBuffer()));
});
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".ico": "image/x-icon" };
const webServer = http.createServer(async (req, res) => {
  let p = decodeURIComponent((req.url || "/").split("?")[0]!);
  if (p.endsWith("/")) p += "index.html";
  const file = path.join(REPO, p);
  if (!file.startsWith(REPO) || !existsSync(file)) { res.writeHead(404).end("not found"); return; }
  res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
  res.end(await readFile(file));
});
await new Promise<void>((r) => apiServer.listen(API_PORT, r));
await new Promise<void>((r) => webServer.listen(WEB_PORT, r));

// ---------------------------------------------------------------- Helpers
async function api(method: string, p: string, token?: string, body?: unknown, testClientIp?: string) {
  const headers: Record<string, string> = { Origin: WEB_ORIGIN };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (testClientIp) headers["CF-Connecting-IP"] = testClientIp;
  const res = await fetch(`http://localhost:${API_PORT}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) as any };
}
const admin = (method: string, p: string, body?: unknown) => api(method, `/api/admin/learning/${p}`, ADMIN, body);
let learnerIpSequence = 0;
async function learner(name: string) {
  // Signup is correctly capped at 12 enrolments per source IP per hour. Give each
  // isolated test learner its own documentation-range IP so the suite does not
  // exhaust the real production protection merely by running many scenarios.
  const testClientIp = `192.0.2.${++learnerIpSequence}`;
  const r = await api("POST", "/api/learning/premium/signup", undefined, { name }, testClientIp);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  await admin("POST", "premium/entitlements/grant", { learnerRef: r.data.ref, courseSlug: COURSE, reason: "UI test grant" });
  const id = db.raw.prepare("SELECT id FROM learning_learners WHERE public_ref = ?").get(r.data.ref)!.id as string;
  // The exam UI suite isolates exam behaviour; seed the required completed lesson rather than
  // bypassing the production gate or repeating the full lesson workflow in every browser test.
  const courseSha = db.raw.prepare("SELECT sha256 FROM learning_premium_content WHERE course_slug = ? AND kind = 'course'").get(COURSE).sha256 as string;
  db.raw.prepare("INSERT INTO learning_premium_lesson_completions (learner_id, course_slug, course_sha256, lesson_id, completed_at) VALUES (?, ?, ?, ?, ?)")
    .run(id, COURSE, courseSha, "m01-l01", now());
  return { token: r.data.token as string, ref: r.data.ref as string, id };
}
async function learnerWithoutProgress(name: string) {
  const testClientIp = "192.0.2." + (++learnerIpSequence);
  const r = await api("POST", "/api/learning/premium/signup", undefined, { name }, testClientIp);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  await admin("POST", "premium/entitlements/grant", { learnerRef: r.data.ref, courseSlug: COURSE, reason: "Full learner journey UI test grant" });
  const id = db.raw.prepare("SELECT id FROM learning_learners WHERE public_ref = ?").get(r.data.ref)!.id as string;
  return { token: r.data.token as string, ref: r.data.ref as string, id };
}

async function learnerWithoutEntitlement(name: string) {
  const testClientIp = "192.0.2." + (++learnerIpSequence);
  const r = await api("POST", "/api/learning/premium/signup", undefined, { name }, testClientIp);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const id = db.raw.prepare("SELECT id FROM learning_learners WHERE public_ref = ?").get(r.data.ref)!.id as string;
  return { token: r.data.token as string, ref: r.data.ref as string, id };
}
const examUrl = (attempt?: string) => `${WEB_ORIGIN}/learning/premium/exam/?course=${COURSE}${attempt ? `&attempt=${attempt}` : ""}`;
const dbAnswers = (attemptId: string) => JSON.parse(db.raw.prepare("SELECT answers_json FROM learning_premium_exam_attempts WHERE id = ?").get(attemptId)!.answers_json as string);

async function newPage(browser: any, who: { token: string; ref: string; name: string }, viewport = { width: 1280, height: 900 }, locale?: string) {
  const context = await browser.newContext({ viewport, ...(locale ? { locale } : {}) });
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r: any) => r.abort());
  await context.addInitScript((s: string) => { try { localStorage.setItem("bzl.session.v1", s); } catch { /* ignore */ } }, JSON.stringify(who));
  const page = await context.newPage();
  page.on("pageerror", (e: Error) => { pageErrors.push(e.message); });
  return page;
}

/** Answers the question on screen with its correct option(s). Questions are drawn at random, so the id comes from the page. */
async function answerCurrent(page: any): Promise<{ id: string; chosen: number[] }> {
  const prompt = (await page.textContent(".ex-q-title"))!.trim();
  const q = answerFor(prompt);
  const displayed = await page.locator(".lh-opt span").allTextContents();
  for (const canonicalIndex of q.correct) {
    const optionText = q.options[canonicalIndex]!;
    const displayedIndex = displayed.findIndex((value) => value.trim() === optionText);
    assert.ok(displayedIndex >= 0, "the randomized option list must retain every original option");
    await page.locator(`.ex-card input[value="${displayedIndex}"]`).check();
  }
  // The server persists canonical answer indexes, independent of the displayed order.
  return { id: q.id, chosen: [...q.correct] };
}
async function waitSaved(page: any) { await page.waitForFunction(() => document.querySelector("#ex-save")?.textContent === "All answers saved", null, { timeout: 8000 }); }

// ---------------------------------------------------------------- Tests
let passed = 0;
const pageErrors: string[] = [];
const browser = await chromium.launch();
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { process.exitCode = 1; console.log(`FAIL ${name}\n     ${(e as Error).message.split("\n").slice(0, 8).join("\n     ")}`); }
}

const receiptFixture = (overrides: Record<string, unknown> = {}) => ({
  reference: "BZP-2345-ABCD-EFGH",
  courseSlug: COURSE,
  courseTitle: "Advanced Cybersecurity & Ethical Hacking",
  status: "completed",
  access: "active",
  amountCents: 500,
  refundedCents: 0,
  refundAmountKnown: true,
  currency: "USD",
  createdAt: now(),
  paidAt: now(),
  learnerName: "Receipt Test Learner",
  learnerRef: "LN-ABCD-EFGH",
  paypalOrderId: "PAYPAL-ORDER-123",
  paypalCaptureId: "PAYPAL-CAPTURE-456",
  message: "Payment confirmed. Your access is active.",
  ...overrides,
});

await test("verified Premium payment receipt shows learner identity and prints cleanly", async () => {
  const l = await learner("Receipt Test Learner");
  const purchase = receiptFixture();
  const page = await newPage(browser, { ...l, name: "Receipt Test Learner" });
  await page.route(/\/api\/learning\/premium\/purchases\/[^/]+\/verify$/, (route: any) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, purchase }) }));
  await page.goto(WEB_ORIGIN + "/learning/premium/return/?ref=" + purchase.reference);
  await page.waitForSelector(".lh-receipt");
  const receipt = page.locator(".lh-receipt");
  const text = await receipt.innerText();
  for (const value of ["Receipt Test Learner", "LN-ABCD-EFGH", "Advanced Cybersecurity & Ethical Hacking",
    "$5.00", "BZP-2345-ABCD-EFGH", "PAYPAL-ORDER-123", "PAYPAL-CAPTURE-456", "Completed",
    "Active — lifetime course access"]) assert.ok(text.includes(value), "receipt includes " + value);
  assert.equal(await page.getByRole("button", { name: "Print / Save receipt as PDF" }).count(), 1);
  assert.equal(await receipt.locator("img[alt='Boztik Learning']").count(), 1, "the receipt carries Boztik Learning branding");
  await page.emulateMedia({ media: "print" });
  assert.equal(await page.locator("header").evaluate((el: HTMLElement) => getComputedStyle(el).display), "none");
  assert.equal(await page.locator("footer").evaluate((el: HTMLElement) => getComputedStyle(el).display), "none");
  assert.equal(await page.locator(".lh-receipt").evaluate((el: HTMLElement) => getComputedStyle(el).display), "block");
  assert.equal(await page.locator(".lh-receipt h2").evaluate((el: HTMLElement) => getComputedStyle(el).display), "block");
  assert.equal(await page.locator("#app > .lh-panel > h1").evaluate((el: HTMLElement) => getComputedStyle(el).display), "none");
  assert.equal(await page.locator(".lh-receipt__actions").evaluate((el: HTMLElement) => getComputedStyle(el).display), "none");
  await page.close();
});

await test("verified payment receipt remains available while paid course access is being activated", async () => {
  const l = await learner("Receipt Activation Recovery");
  const purchase = receiptFixture({
    access: "pending",
    message: "Payment confirmed. Access is being set up and will appear shortly.",
  });
  const page = await newPage(browser, { ...l, name: "Receipt Activation Recovery" });
  await page.route(/\/api\/learning\/premium\/purchases\/[^/]+\/verify$/, (route: any) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, purchase }) }));
  await page.goto(WEB_ORIGIN + "/learning/premium/return/?ref=" + purchase.reference);
  await page.waitForSelector(".lh-receipt");
  assert.match(await page.locator("h1").innerText(), /access is being prepared/i);
  const text = await page.locator(".lh-receipt").innerText();
  assert.match(text, /payment has been verified with paypal/i);
  assert.match(text, /access is still being activated/i);
  assert.match(text, /Being activated — not yet available/);
  assert.doesNotMatch(text, /course access is active/i);
  await page.close();
});

await test("a payment held for review is not labelled failed or given a paid receipt", async () => {
  const l = await learner("Payment Review State");
  const purchase = receiptFixture({
    status: "review",
    access: "none",
    paidAt: null,
    message: "This payment needs a manual check. Keep your payment reference and contact us.",
  });
  const page = await newPage(browser, { ...l, name: "Payment Review State" });
  await page.route(/\/api\/learning\/premium\/purchases\/[^/]+\/verify$/, (route: any) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, purchase }) }));
  await page.goto(WEB_ORIGIN + "/learning/premium/return/?ref=" + purchase.reference);
  await page.waitForSelector("h1:has-text('Payment needs review')");
  assert.equal(await page.locator("h1").innerText(), "Payment needs review");
  assert.equal(await page.locator(".lh-receipt").count(), 0, "review-held payments must not show a successful receipt");
  await page.close();
});

await test("partial refunds show the refunded and retained amounts without claiming the full payment is still retained", async () => {
  const l = await learner("Partial Refund Receipt");
  const purchase = receiptFixture({
    status: "partially_refunded",
    access: "active",
    refundedCents: 200,
    refundAmountKnown: true,
    message: "PayPal recorded a partial refund. Your course access remains active while the payment is reviewed.",
  });
  const page = await newPage(browser, { ...l, name: "Partial Refund Receipt" });
  await page.route(/\/api\/learning\/premium\/purchases\/[^/]+\/verify$/, (route: any) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, purchase }) }));
  await page.goto(WEB_ORIGIN + "/learning/premium/return/?ref=" + purchase.reference);
  await page.waitForSelector("h1:has-text('Partial refund recorded')");
  const receipt = page.locator(".lh-receipt");
  const text = await receipt.innerText();
  assert.equal(await page.locator("h1").innerText(), "Partial refund recorded", "the return page clearly identifies the partial-refund state");
  for (const value of ["Original amount paid", "$5.00", "Amount refunded", "$2.00", "Net amount retained", "$3.00", "Partially refunded", "Active — lifetime course access"]) {
    assert.ok(text.includes(value), "partial-refund record includes " + value);
  }
  assert.doesNotMatch(text, /Payment status\s+Completed/);
  assert.equal(await page.getByRole("link", { name: "Open course" }).count(), 1);
  await page.close();

  const unknown = await learner("Unknown Partial Refund Amount");
  const uncertainPurchase = receiptFixture({
    status: "partially_refunded",
    access: "active",
    refundedCents: 1,
    refundAmountKnown: false,
    message: "PayPal reported a partial refund, but the exact amount could not be confirmed.",
  });
  const uncertainPage = await newPage(browser, { ...unknown, name: "Unknown Partial Refund Amount" });
  await uncertainPage.route(/\/api\/learning\/premium\/purchases\/[^/]+\/verify$/, (route: any) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, purchase: uncertainPurchase }) }));
  await uncertainPage.goto(WEB_ORIGIN + "/learning/premium/return/?ref=" + uncertainPurchase.reference);
  await uncertainPage.waitForSelector("h1:has-text('Partial refund recorded')");
  const uncertainText = await uncertainPage.locator(".lh-receipt").innerText();
  assert.match(uncertainText, /exact amount could not be confirmed/i);
  assert.doesNotMatch(uncertainText, /\$0\.01/, "the internal unknown-amount sentinel must never be presented as a real refund");
  assert.doesNotMatch(uncertainText, /Net amount retained/);
  await uncertainPage.close();
});

await test("Premium purchase history links back to the matching payment receipt", async () => {
  const l = await learner("Receipt History Learner");
  const purchase = receiptFixture({ learnerName: "Receipt History Learner", learnerRef: l.ref });
  const page = await newPage(browser, { ...l, name: "Receipt History Learner" });
  await page.route(/\/api\/learning\/premium\/me$/, (route: any) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, owned: [], purchases: [purchase], certificates: [] }) }));
  await page.goto(WEB_ORIGIN + "/learning/premium/");
  await page.waitForSelector("#premium-purchase-history");
  const historyItem = page.locator(".lh-purchase-history__item");
  assert.equal(await historyItem.count(), 1, "the learner should see one purchase-history entry");
  assert.equal((await historyItem.locator("strong").innerText()).trim(), purchase.courseTitle);
  assert.match(await historyItem.innerText(), new RegExp(purchase.reference));
  assert.equal(await historyItem.getByRole("link", { name: "View receipt" }).getAttribute("href"),
    "/learning/premium/return/?ref=" + purchase.reference);
  await page.close();
});

await test("Premium purchase history labels partial refunds and displays the confirmed refund amount", async () => {
  const l = await learner("Partial Refund History");
  const purchase = receiptFixture({
    status: "partially_refunded",
    access: "active",
    refundedCents: 200,
    refundAmountKnown: true,
  });
  const page = await newPage(browser, { ...l, name: "Partial Refund History" });
  await page.route(/\/api\/learning\/premium\/me$/, (route: any) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, owned: [], purchases: [purchase], certificates: [] }) }));
  await page.goto(WEB_ORIGIN + "/learning/premium/");
  await page.waitForSelector("#premium-purchase-history");
  const item = page.locator(".lh-purchase-history__item");
  const text = await item.innerText();
  assert.match(text, /Partially refunded · access active/);
  assert.match(text, /refunded \$2\.00/);
  assert.equal(await item.getByRole("link", { name: "View payment record" }).getAttribute("href"),
    "/learning/premium/return/?ref=" + purchase.reference);
  await page.close();
});

await test("Premium course outline exposes module and lesson progress to assistive technology", async () => {
  const l = await learner("Accessible course outline");
  const page = await newPage(browser, { ...l, name: "Accessible course outline" });
  await page.goto(`${WEB_ORIGIN}/learning/premium/course/?course=${COURSE}`);
  await page.waitForSelector("h1:has-text('Premium exam UI fixture')");
  const module = page.locator("#app section[aria-labelledby]");
  assert.equal(await module.count(), 1, "each module is a named section");
  const headingId = await module.first().getAttribute("aria-labelledby");
  assert.equal(await page.locator(`#${headingId}`).textContent(), "Fixture module");
  const lesson = page.locator("#app ol a").first();
  const statusId = await lesson.getAttribute("aria-describedby");
  assert.ok(statusId, "lesson link describes its progress state");
  assert.match((await page.locator(`#${statusId}`).textContent()) || "", /completed/i);
  const workbookStatus = page.locator("#premium-workbook-status");
  assert.equal(await workbookStatus.getAttribute("role"), "status");
  assert.equal(await workbookStatus.getAttribute("aria-live"), "polite");
  assert.equal(await workbookStatus.getAttribute("aria-atomic"), "true");
  await page.close();
});

await test("Premium lesson completion status is announced to assistive technology", async () => {
  const l = await learner("Accessible lesson completion");
  const page = await newPage(browser, { ...l, name: "Accessible lesson completion" });
  await page.goto(`${WEB_ORIGIN}/learning/premium/learn/?course=${COURSE}&lesson=m01-l01`);
  await page.waitForSelector("text=Lesson completed");
  const feedback = page.locator("#app p[role='status'][aria-live='polite']").filter({ hasText: "Lesson completed. Your progress has been saved." });
  assert.equal(await feedback.count(), 1, "lesson completion feedback has one dedicated polite live region");
  assert.equal(await feedback.getAttribute("aria-atomic"), "true");
  assert.match((await feedback.textContent()) || "", /lesson completed/i);
  await page.close();
});

await test("Premium knowledge checks expose answer choices as a labelled group", async () => {
  const l = await learner("Accessible knowledge check");
  const page = await newPage(browser, { ...l, name: "Accessible knowledge check" });
  await page.goto(`${WEB_ORIGIN}/learning/premium/learn/?course=${COURSE}&lesson=m01-l01`);
  await page.waitForSelector("fieldset legend");
  const group = page.locator("#app fieldset");
  assert.equal(await group.count(), 1);
  assert.equal((await group.locator("legend").textContent())?.trim(), "Which option demonstrates a properly labelled answer group?");
  assert.equal(await group.locator("input[type='radio']").count(), 2);
  assert.equal(await group.locator("input[type='radio']").first().getAttribute("name"), await group.locator("input[type='radio']").nth(1).getAttribute("name"));
  const feedback = page.locator(".lh-check-q [role='status']");
  assert.equal(await feedback.getAttribute("aria-live"), "polite");
  assert.equal(await feedback.getAttribute("aria-atomic"), "true");
  await page.close();
});

await test("exam attempt history formats dates using the learner's browser locale", async () => {
  const l = await learner("Localised history");
  const created = await api("POST", `/api/learning/premium/courses/${COURSE}/exam/attempts`, l.token);
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const page = await newPage(browser, { ...l, name: "Localised history" }, { width: 1280, height: 900 }, "de-DE");
  await page.goto(examUrl());
  await page.waitForSelector("text=Your attempts");
  const expected = await page.evaluate((timestamp: number) =>
    new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(timestamp * 1000)),
    created.data.startedAt,
  );
  const history = page.getByRole("heading", { name: "Your attempts", exact: true })
    .locator("xpath=ancestor::section[1]");
  assert.equal(await history.count(), 1, "the attempt history is scoped to its labelled section");
  assert.equal(await history.locator("ul > li > span").first().textContent(), expected);
  assert.notEqual(expected, new Intl.DateTimeFormat("en-ZA", { dateStyle: "medium", timeStyle: "short" }).format(new Date(created.data.startedAt * 1000)),
    "the fixture date should distinguish the browser locale from the old forced South African locale");
  await page.close();
});

await test("a learner completes the course journey from first lesson to an unlocked final exam", async () => {
  const l = await learnerWithoutProgress("Complete learner journey");
  const courseUrl = WEB_ORIGIN + "/learning/premium/course/?course=" + COURSE;
  const lessonUrl = WEB_ORIGIN + "/learning/premium/learn/?course=" + COURSE + "&lesson=m01-l01";
  const page = await newPage(browser, { ...l, name: "Complete learner journey" });

  // A newly entitled learner starts at zero, with the exam correctly locked.
  await page.goto(courseUrl);
  await page.waitForSelector("h1:has-text('Premium exam UI fixture')");
  assert.equal(await page.locator("text=0% complete").count(), 1);
  assert.equal(await page.locator("a[href^='/learning/premium/exam/']").count(), 0);
  assert.match((await page.locator("#app").innerText()) || "", /Start learning/);

  // Open the lesson and pass its server-graded knowledge check.
  await page.goto(lessonUrl);
  await page.waitForSelector("fieldset legend");
  const exercises = page.locator(".lh-exercise");
  assert.equal(await exercises.count(), 2, "the fixture includes two exercises with the same title");
  assert.equal(await page.getByText("When browser storage is available, your checklist ticks are saved on this device only. Your lesson completion and course progress are saved securely to your account.").count(), 2,
    "each exercise must disclose that its checklist is device-local while course progress is server-saved");
  await exercises.nth(0).locator("input[type='checkbox']").check();
  await page.reload();
  await page.waitForSelector(".lh-exercise");
  const reloadedExercises = page.locator(".lh-exercise");
  assert.equal(await reloadedExercises.nth(0).locator("input[type='checkbox']").isChecked(), true,
    "the first exercise checklist should persist after reload");
  assert.equal(await reloadedExercises.nth(1).locator("input[type='checkbox']").first().isChecked(), false,
    "a same-title exercise must not inherit another exercise's saved checklist");
  await page.evaluate(() => Object.defineProperty(Storage.prototype, "setItem", {
    configurable: true,
    value() { throw new DOMException("Storage blocked", "SecurityError"); },
  }));
  await reloadedExercises.nth(1).locator("input[type='checkbox']").first().check();
  await page.waitForFunction(() => [...document.querySelectorAll(".lh-exercise [role='status']")]
    .some((node) => node.textContent?.includes("Checklist ticks may not persist after leaving this lesson.")));
  assert.match((await reloadedExercises.nth(1).innerText()) || "", /Browser storage is unavailable or blocked/i,
    "learners must be warned when browser storage prevents checklist persistence");
  const exerciseAcknowledgement = page.locator("#premium-exercise-ack");
  const completeLessonBeforeChecks = page.getByRole("button", { name: "Mark lesson complete" });
  assert.equal(await completeLessonBeforeChecks.isDisabled(), true, "the practical exercise acknowledgement is required");
  await exerciseAcknowledgement.check();
  assert.equal(await completeLessonBeforeChecks.isEnabled(), true);
  await page.locator(".lh-check-q input[value='0']").check();
  await page.getByRole("button", { name: "Check answer" }).click();
  await page.waitForFunction(() => document.querySelector(".lh-check-q [role='status']")?.textContent?.includes("Correct.") === true);
  assert.match((await page.locator(".lh-check-q [role='status']").innerText()) || "", /labelled group/i);
  assert.equal(await exerciseAcknowledgement.isChecked(), true, "a knowledge-check refresh must preserve the exercise acknowledgement");
  assert.equal(await completeLessonBeforeChecks.isEnabled(), true, "the completion button must remain enabled after the progress refresh");

  // Simulate the minimum study interval without making the browser suite wait 90 seconds.
  // The production completion endpoint still evaluates its real persisted visit timestamp.
  const visit = db.raw.prepare("SELECT started_at FROM learning_premium_lesson_visits WHERE learner_id = ? AND course_slug = ? AND lesson_id = ?")
    .get(l.id, COURSE, "m01-l01") as { started_at: number } | undefined;
  assert.ok(visit, "opening the lesson must create a server-side visit");
  db.raw.prepare("UPDATE learning_premium_lesson_visits SET started_at = ? WHERE learner_id = ? AND course_slug = ? AND lesson_id = ?")
    .run(now() - 120, l.id, COURSE, "m01-l01");

  const completeLesson = page.getByRole("button", { name: "Mark lesson complete" });
  assert.equal(await completeLesson.isEnabled(), true, "the earlier acknowledgement should still be active before completion");
  await completeLesson.click();
  await page.waitForSelector("text=Lesson completed");
  assert.match((await page.locator("#app").innerText()) || "", /progress has been saved securely/i);

  // The course outline must now reflect server-recorded completion and unlock the exam.
  await page.goto(courseUrl);
  await page.waitForSelector("text=100% complete");
  const examLink = page.getByRole("link", { name: "Final exam" });
  assert.equal(await examLink.count(), 1);
  await examLink.click();
  await page.waitForSelector("text=Start the final exam");
  await page.getByRole("button", { name: "Start the final exam" }).click();
  await page.waitForSelector("text=Question 1 of 6");
  assert.equal(await page.locator(".ex-qbtn").count(), 6);
  const attemptId = new URL(page.url()).searchParams.get("attempt");
  assert.ok(attemptId, "the learner should have a persisted exam attempt");

  // Finish the attempt through the real exam UI and wait for every answer to be saved.
  for (let i = 0; i < 6; i++) {
    await answerCurrent(page);
    if (i < 5) await page.click("text=Next →");
  }
  await waitSaved(page);
  await page.click("#ex-submit");
  await page.waitForSelector("text=Submit your exam?");
  await page.click("text=Submit now");
  await page.waitForSelector(".ex-score-num");
  assert.equal(await page.textContent(".ex-score-num"), "100%");
  assert.equal(await page.textContent(".ex-score-label"), "Passed");

  // A reload must retain the server-issued pass and allow a single certificate claim.
  await page.reload();
  await page.waitForSelector(".ex-score-num");
  assert.equal(await page.textContent(".ex-score-num"), "100%");
  await page.waitForSelector("text=Claim my certificate");
  assert.equal(await page.locator("#ex-certificate-public-consent").isChecked(), false);
  const certificatePanelText = await page.locator("#app").innerText();
  assert.match(certificatePanelText, /separate capstone project is not submitted to or graded by Boztik/i);
  assert.match(certificatePanelText, /does not verify capstone work or independently certify practical competence/i);
  await page.click("text=Claim my certificate");
  await page.waitForSelector("text=Certificate issued");
  assert.equal(await page.locator("text=Download certificate (PDF)").count(), 1);
  assert.equal(await page.locator("text=View verification page").count(), 1);

  const certificate = db.raw.prepare(
    "SELECT certificate_id, certificate_source, public_details, score_percent FROM learning_certificates WHERE learner_id = ? AND certificate_source = 'premium'",
  ).get(l.id) as { certificate_id: string; certificate_source: string; public_details: number; score_percent: number } | undefined;
  assert.ok(certificate?.certificate_id, "the completed learner should receive a persisted certificate");
  assert.equal(certificate.certificate_source, "premium");
  assert.equal(certificate.public_details, 0, "public identity remains opt-in");
  assert.equal(certificate.score_percent, 100);

  // The Premium hub must expose the newly issued certificate in the learner's private wallet.
  await page.goto(WEB_ORIGIN + "/learning/premium/");
  await page.waitForSelector("text=Your Premium certificates");
  assert.equal(await page.locator("text=Download PDF").count(), 1);
  assert.equal(await page.locator("text=Verify certificate").count(), 1);
  const attempt = db.raw.prepare("SELECT score_percent, passed, submitted_at FROM learning_premium_exam_attempts WHERE id = ?").get(attemptId) as { score_percent: number; passed: number; submitted_at: number } | undefined;
  assert.equal(attempt?.score_percent, 100);
  assert.equal(attempt?.passed, 1);
  assert.ok(attempt?.submitted_at);
  await page.close();
});

await test("learner downloads a personalised workbook from the course outline", async () => {
  const l = await learner("Workbook Browser Learner");
  const page = await newPage(browser, { ...l, name: "Workbook Browser Learner" });
  await page.goto(WEB_ORIGIN + "/learning/premium/course/?course=" + COURSE);
  await page.waitForSelector("h1:has-text('Premium exam UI fixture')");
  const status = page.locator("#premium-workbook-status");
  assert.equal(await status.getAttribute("aria-live"), "polite");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download workbook (PDF)" }).click(),
  ]);
  assert.equal(download.suggestedFilename(), "boztik-" + COURSE + "-workbook.pdf");
  await page.waitForFunction(() => document.querySelector("#premium-workbook-status")?.textContent?.includes("download has been prepared") === true);
  const downloadedPath = await download.path();
  assert.ok(downloadedPath, "the browser must receive a completed PDF download");
  const downloadedBytes = await readFile(downloadedPath);
  const delivered = await PDFDocument.load(downloadedBytes);
  assert.equal(delivered.getPageCount(), 2, "the learner cover page is prepended to the master workbook");
  assert.equal(delivered.getTitle(), "Advanced Cybersecurity and Ethical Hacking | Personal Learner Workbook");
  assert.equal(delivered.getSubject(), "Prepared for Workbook Browser Learner · Learner code " + l.ref);
  const log = db.raw.prepare("SELECT bytes, sha256 FROM learning_workbook_downloads WHERE learner_id = ? AND course_slug = ?").get(l.id, COURSE) as { bytes: number; sha256: string } | undefined;
  assert.ok(log, "successful browser delivery is recorded");
  assert.equal(log.bytes, downloadedBytes.byteLength);
  assert.equal(log.sha256, Buffer.from(await crypto.subtle.digest("SHA-256", downloadedBytes)).toString("hex"));
  const stored = db.raw.prepare("SELECT r2_key FROM learning_premium_content WHERE course_slug = ? AND kind = 'workbook'").get(COURSE) as { r2_key: string };
  assert.deepEqual([...(env.BUCKET as FakeR2).objects.get(stored.r2_key)!.bytes], [...MASTER_WORKBOOK_PDF],
    "the learner-specific download never overwrites the private master");
  await page.close();
});

await test("a failed workbook request can be retried successfully without a false delivery audit", async () => {
  const l = await learner("Workbook Retry Learner");
  const page = await newPage(browser, { ...l, name: "Workbook Retry Learner" });
  await page.goto(WEB_ORIGIN + "/learning/premium/course/?course=" + COURSE);
  await page.waitForSelector("h1:has-text('Premium exam UI fixture')");
  const routePattern = new RegExp("/api/learning/premium/courses/" + COURSE + "/workbook$");
  await page.route(routePattern, (route: any) => route.abort());
  const button = page.getByRole("button", { name: "Download workbook (PDF)" });
  await button.click();
  await page.waitForFunction(() => {
    const text = document.querySelector("#premium-workbook-status")?.textContent || "";
    return text.length > 0 && !text.includes("Preparing your workbook");
  });
  const failedAudit = db.raw.prepare("SELECT COUNT(*) AS n FROM learning_workbook_downloads WHERE learner_id = ? AND course_slug = ?").get(l.id, COURSE) as { n: number };
  assert.equal(failedAudit.n, 0, "a failed request is not logged as delivered");
  assert.equal(await button.isEnabled(), true, "the learner can retry");
  await page.unroute(routePattern);
  const [download] = await Promise.all([page.waitForEvent("download"), button.click()]);
  assert.equal(download.suggestedFilename(), "boztik-" + COURSE + "-workbook.pdf");
  await page.waitForFunction(() => document.querySelector("#premium-workbook-status")?.textContent?.includes("download has been prepared") === true);
  const downloadedPath = await download.path();
  assert.ok(downloadedPath);
  const delivered = await PDFDocument.load(await readFile(downloadedPath));
  assert.equal(delivered.getPageCount(), 2);
  assert.equal(delivered.getSubject(), "Prepared for Workbook Retry Learner · Learner code " + l.ref);
  const audit = db.raw.prepare("SELECT bytes, sha256 FROM learning_workbook_downloads WHERE learner_id = ? AND course_slug = ?").get(l.id, COURSE) as { bytes: number; sha256: string } | undefined;
  assert.ok(audit, "the successful retry is recorded");
  assert.equal(audit.bytes, (await readFile(downloadedPath)).byteLength);
  await page.close();
});

await test("personalised workbook download works on a narrow mobile viewport", async () => {
  const l = await learner("Mobile Workbook Learner");
  const page = await newPage(browser, { ...l, name: "Mobile Workbook Learner" }, { width: 390, height: 844 });
  await page.goto(WEB_ORIGIN + "/learning/premium/course/?course=" + COURSE);
  await page.waitForSelector("h1:has-text('Premium exam UI fixture')");
  const status = page.locator("#premium-workbook-status");
  assert.equal(await status.getAttribute("role"), "status");
  assert.equal(await status.getAttribute("aria-live"), "polite");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true,
    "the course outline must not require horizontal scrolling on a phone");
  const button = page.getByRole("button", { name: "Download workbook (PDF)" });
  assert.equal(await button.isVisible(), true);
  const [download] = await Promise.all([page.waitForEvent("download"), button.click()]);
  assert.equal(download.suggestedFilename(), "boztik-" + COURSE + "-workbook.pdf");
  const downloadedPath = await download.path();
  assert.ok(downloadedPath);
  const delivered = await PDFDocument.load(await readFile(downloadedPath));
  assert.equal(delivered.getPageCount(), 2);
  assert.equal(delivered.getSubject(), "Prepared for Mobile Workbook Learner · Learner code " + l.ref);
  const audit = db.raw.prepare("SELECT COUNT(*) AS n FROM learning_workbook_downloads WHERE learner_id = ? AND course_slug = ?").get(l.id, COURSE) as { n: number };
  assert.equal(audit.n, 1);
  await page.close();
});

await test("a stale course page cannot download a workbook after entitlement revocation", async () => {
  const l = await learner("Workbook Revocation Learner");
  const page = await newPage(browser, { ...l, name: "Workbook Revocation Learner" });
  await page.goto(WEB_ORIGIN + "/learning/premium/course/?course=" + COURSE);
  await page.waitForSelector("h1:has-text('Premium exam UI fixture')");
  const button = page.getByRole("button", { name: "Download workbook (PDF)" });
  assert.equal(await button.isVisible(), true, "the entitled learner initially sees the workbook action");

  // Revoke access after the outline has loaded to exercise a stale browser page.
  const revoked = await admin("POST", "premium/entitlements/revoke", {
    learnerRef: l.ref, courseSlug: COURSE, reason: "Browser test: revoke before workbook download",
  });
  assert.equal(revoked.status, 200, JSON.stringify(revoked.data));

  const [downloadResponse] = await Promise.all([
    page.waitForResponse((response: any) =>
      response.url().endsWith("/api/learning/premium/courses/" + COURSE + "/workbook") && response.request().method() === "GET"),
    button.click(),
  ]);
  assert.equal(downloadResponse.status(), 402, "the Worker must re-check the entitlement at download time");
  await page.waitForFunction(() => {
    const text = document.querySelector("#premium-workbook-status")?.textContent || "";
    return text.length > 0 && !text.includes("Preparing your workbook");
  });
  assert.match((await page.locator("#premium-workbook-status").textContent()) || "", /access to this course is no longer active/i,
    "the learner receives a clear access-revoked message");
  const audit = db.raw.prepare("SELECT COUNT(*) AS n FROM learning_workbook_downloads WHERE learner_id = ? AND course_slug = ?")
    .get(l.id, COURSE) as { n: number };
  assert.equal(audit.n, 0, "a denied download is never recorded as a successful delivery");
  assert.equal(await button.isEnabled(), true, "the stale page remains usable and does not get stuck loading");
  await page.close();
});

await test("final exam answer choices expose correctly labelled radio and checkbox groups", async () => {
  const l = await learner("Accessible exam answer groups");
  const page = await newPage(browser, { ...l, name: "Accessible exam answer groups" });
  await page.goto(examUrl());
  await page.click("text=Start the final exam");
  await page.waitForSelector("fieldset.ex-fieldset legend.ex-q-title");

  const visited = new Set<string>();
  for (let index = 0; index < QUESTIONS.length; index++) {
    const prompt = (await page.locator("fieldset.ex-fieldset legend").textContent())?.trim() || "";
    const question = QUESTIONS.find((item) => item.prompt === prompt);
    assert.ok(question, `the displayed prompt belongs to the fixture question bank: ${prompt}`);
    assert.equal(visited.has(question.id), false, "the randomized exam does not repeat a question");
    visited.add(question.id);

    const group = page.locator("fieldset.ex-fieldset");
    assert.equal(await group.count(), 1, "each question has one semantic answer group");
    assert.equal((await group.locator("legend").textContent())?.trim(), question.prompt,
      "the question prompt names its answer group");

    const inputs = group.locator("input");
    assert.equal(await inputs.count(), question.options.length);
    const expectedType = question.kind === "multi" ? "checkbox" : "radio";
    const names = new Set<string>();
    const displayedOptions: string[] = [];
    for (let option = 0; option < question.options.length; option++) {
      const input = inputs.nth(option);
      assert.equal(await input.getAttribute("type"), expectedType,
        "single-answer and multi-answer questions use the appropriate control");
      names.add((await input.getAttribute("name")) || "");
      const inputId = await input.getAttribute("id");
      assert.ok(inputId, "every answer control has a stable label target");
      const label = group.locator(`label[for="${inputId}"]`);
      assert.equal(await label.count(), 1, "every answer control has exactly one explicit label");
      displayedOptions.push((await label.innerText()).trim());
    }
    assert.deepEqual([...displayedOptions].sort(), [...question.options].sort(),
      "every shuffled option remains visible as its control's accessible label");
    assert.equal(names.size, 1, "all choices in a question belong to the same control group");
    assert.ok(!names.has(""), "the answer group has a non-empty shared name");

    if (index < QUESTIONS.length - 1) {
      await page.getByRole("button", { name: "Next →" }).click();
      await page.waitForFunction((previous: string) =>
        document.querySelector("fieldset.ex-fieldset legend")?.textContent?.trim() !== previous, prompt);
    }
  }
  assert.equal(visited.size, QUESTIONS.length, "the accessibility check covers single, true/false, scenario and multi-select items");
  await page.close();
});

await test("intro explains the rules and starts an attempt without revealing answers", async () => {
  const l = await learner("Intro");
  const page = await newPage(browser, { ...l, name: "Intro" });
  await page.goto(examUrl());
  await page.waitForSelector("text=Final exam");
  assert.equal(await page.locator("text=You get one submission").count(), 1);
  await page.click("text=Start the final exam");
  await page.waitForSelector("text=Question 1 of 6");
  const html = await page.content();
  const leaked = QUESTIONS.filter((q) => html.includes(q.explain)).map((q) => q.id);
  assert.deepEqual(leaked, [], "no explanation text is in the page before submit");
  assert.ok(!html.includes('"correctIndexes"') && !html.includes("correctIndexes"), "no answer key in the page");
  assert.equal(await page.locator(".ex-qbtn").count(), 6);
  assert.equal(await page.locator("#ex-progress").getAttribute("aria-live"), "polite", "screen readers should announce answer-count changes");
  assert.equal(await page.locator("#ex-progress").getAttribute("aria-atomic"), "true", "the complete progress count should be announced");
  await page.close();
});

await test("question navigation moves focus and announces the new question status", async () => {
  const l = await learner("Accessible navigation");
  const page = await newPage(browser, { ...l, name: "Accessible navigation" });
  await page.goto(examUrl());
  await page.click("text=Start the final exam");
  await page.waitForSelector("text=Question 1 of 6");
  await page.locator(".ex-qbtn").nth(1).click();
  await page.waitForFunction(() => document.activeElement?.id === "ex-q-title");
  assert.equal(await page.locator(".ex-qbtn").nth(1).getAttribute("aria-current"), "step");
  assert.equal(await page.locator("#ex-announce").textContent(), "Question 2 of 6. Not answered.");
  await page.locator(".ex-qbtn").first().click();
  await page.waitForFunction(() => document.activeElement?.id === "ex-q-title");
  assert.equal(await page.locator("#ex-announce").textContent(), "Question 1 of 6. Not answered.");
  const flag = page.locator(".ex-card-actions button");
  await flag.click();
  await page.waitForFunction(() => document.activeElement?.textContent === "Flagged for review");
  assert.equal(await flag.getAttribute("aria-pressed"), "true", "flag state is exposed as pressed");
  assert.equal(await page.locator("#ex-announce").textContent(), "Question 1 flagged for review.");
  await flag.click();
  await page.waitForFunction(() => document.activeElement?.textContent === "Flag for review");
  assert.equal(await flag.getAttribute("aria-pressed"), "false", "unflagged state is exposed");
  assert.equal(await page.locator("#ex-announce").textContent(), "Question 1 removed from review flags.");
  await page.close();
});

await test("submission review summarizes unanswered and flagged questions and offers direct review", async () => {
  const l = await learner("Submission review");
  const page = await newPage(browser, { ...l, name: "Submission review" });
  await page.goto(examUrl());
  await page.click("text=Start the final exam");
  await page.waitForSelector("text=Question 1 of 6");

  await answerCurrent(page);
  await waitSaved(page);
  await page.locator(".ex-qbtn").nth(2).click();
  await page.locator(".ex-card-actions button").click();
  await page.locator(".ex-qbtn").nth(4).click();
  await page.locator(".ex-card-actions button").click();

  await page.locator("#ex-submit").click();
  const dialog = page.getByRole("dialog", { name: "Submit your exam?" });
  await dialog.waitFor();
  assert.equal(await dialog.getAttribute("aria-modal"), "true");
  const summary = (await dialog.innerText()).replace(/\s+/g, " ");
  assert.match(summary, /answered 1 of 6 questions/i);
  assert.match(summary, /5 are still unanswered/i);
  assert.match(summary, /2 questions for review/i);
  assert.equal(await dialog.getByRole("button", { name: "Go to first unanswered" }).count(), 1);
  assert.equal(await dialog.getByRole("button", { name: "Review first flagged question" }).count(), 1);

  await dialog.getByRole("button", { name: "Review first flagged question" }).click();
  await page.waitForFunction(() => document.activeElement?.id === "ex-q-title");
  assert.match(await page.textContent(".ex-meta") || "", /Question 3 of 6/);

  await page.locator("#ex-submit").click();
  await page.getByRole("dialog", { name: "Submit your exam?" }).waitFor();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.activeElement?.id === "ex-submit");
  await page.close();
});

await test("answers save as you go, a reload resumes the same attempt, and the saved answer is restored", async () => {
  const l = await learner("Reload");
  const page = await newPage(browser, { ...l, name: "Reload" });
  await page.goto(examUrl());
  await page.click("text=Start the final exam");
  await page.waitForSelector("text=Question 1 of 6");
  const attempt = new URL(page.url()).searchParams.get("attempt")!;
  assert.ok(attempt, "attempt id is in the address bar so a reload resumes it");
  const first = await answerCurrent(page);
  await waitSaved(page);
  assert.deepEqual(dbAnswers(attempt), { [first.id]: first.chosen });
  await page.reload();
  await page.waitForSelector("text=Question 2 of 6");
  assert.equal(await page.textContent("#ex-progress"), "1 of 6 answered");
  await page.goto(examUrl());
  await page.click("text=Resume your attempt");
  await page.waitForSelector("text=1 of 6 answered");
  assert.equal(await page.locator(".ex-qbtn").first().getAttribute("aria-label"), "Question 1, answered");
  await page.close();
});

await test("stale tab saves are rejected and the learner must choose which draft to keep", async () => {
  const l = await learner("Two tabs");
  const firstTab = await newPage(browser, { ...l, name: "Two tabs" });
  await firstTab.goto(examUrl());
  await firstTab.click("text=Start the final exam");
  await firstTab.waitForSelector("text=Question 1 of 6");
  const attempt = new URL(firstTab.url()).searchParams.get("attempt")!;

  const secondTab = await firstTab.context().newPage();
  await secondTab.goto(examUrl(attempt));
  await secondTab.waitForSelector("text=Question 1 of 6");
  await secondTab.click("text=Next →");

  const firstAnswer = await answerCurrent(firstTab);
  await waitSaved(firstTab);
  const secondAnswer = await answerCurrent(secondTab);
  await secondTab.waitForSelector("text=This exam was updated in another tab", { timeout: 8000 });
  assert.equal(await secondTab.locator("text=Keep this tab's answers").count(), 1);
  await secondTab.click("text=Use latest saved answers");
  assert.deepEqual(dbAnswers(attempt), { [firstAnswer.id]: firstAnswer.chosen }, "the older tab cannot silently replace the newer server draft");
  assert.equal(await secondTab.textContent("#ex-progress"), "1 of 6 answered");
  assert.notEqual(firstAnswer.id, secondAnswer.id);
  await firstTab.close();
  await secondTab.close();
});

await test("a network drop keeps answers on screen, shows a warning, and saves once the connection returns", async () => {
  const l = await learner("Offline");
  const page = await newPage(browser, { ...l, name: "Offline" });
  await page.goto(examUrl());
  await page.click("text=Start the final exam");
  await page.waitForSelector("text=Question 1 of 6");
  const attempt = new URL(page.url()).searchParams.get("attempt")!;
  await page.route(/\/exam\/attempts\/[^/]+\/answers$/, (r: any) => r.abort());
  const offline = await answerCurrent(page);
  await page.waitForSelector("text=Not saved yet", { timeout: 8000 });
  assert.equal(await page.textContent("#ex-progress"), "1 of 6 answered", "the answer stays on screen");
  await page.unroute(/\/exam\/attempts\/[^/]+\/answers$/);
  await waitSaved(page);
  assert.deepEqual(dbAnswers(attempt), { [offline.id]: offline.chosen });
  await page.close();
});

await test("blocked browser storage gives an honest offline warning and recovers when the server returns", async () => {
  const l = await learner("Storage blocked");
  const page = await newPage(browser, { ...l, name: "Storage blocked" });
  await page.goto(examUrl());
  await page.click("text=Start the final exam");
  await page.waitForSelector("text=Question 1 of 6");
  const attempt = new URL(page.url()).searchParams.get("attempt")!;

  // Simulate browser privacy settings or a storage quota failure for exam drafts.
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (String(key).startsWith("bzl.exam.draft.")) throw new DOMException("Storage unavailable", "QuotaExceededError");
      return original.call(this, key, value);
    };
  });
  await page.route(/\/exam\/attempts\/[^/]+\/answers$/, (r: any) => r.abort());
  const answer = await answerCurrent(page);
  await page.waitForFunction(() => document.querySelector("#ex-save")?.textContent?.includes("Browser storage is unavailable"), null, { timeout: 8000 });
  const warning = await page.textContent("#ex-save") || "";
  assert.match(warning, /keep this tab open/i);
  assert.doesNotMatch(warning, /kept on this device/i, "the UI must not claim a local recovery copy exists");
  assert.equal(await page.textContent("#ex-progress"), "1 of 6 answered", "the answer remains visible in the open tab");

  await page.unroute(/\/exam\/attempts\/[^/]+\/answers$/);
  await waitSaved(page);
  assert.deepEqual(dbAnswers(attempt), { [answer.id]: answer.chosen }, "the server receives the answer after connectivity returns");
  await page.close();
});

await test("submission failure does not claim answers are stored locally when browser storage is blocked", async () => {
  const l = await learner("Storage blocked submit");
  const page = await newPage(browser, { ...l, name: "Storage blocked submit" });
  await page.goto(examUrl());
  await page.click("text=Start the final exam");
  await page.waitForSelector("text=Question 1 of 6");

  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (String(key).startsWith("bzl.exam.draft.")) throw new DOMException("Storage unavailable", "QuotaExceededError");
      return original.call(this, key, value);
    };
  });
  await page.route(new RegExp("/exam/attempts/[^/]+/answers$"), (r: any) => r.abort());
  await page.route(new RegExp("/exam/attempts/[^/]+/submit$"), (r: any) => r.abort());
  await answerCurrent(page);
  await page.click("#ex-submit");
  await page.getByRole("button", { name: "Submit now" }).click();
  await page.waitForFunction(() => document.querySelector("#ex-notice")?.textContent?.includes("Browser storage is unavailable"), null, { timeout: 8000 });
  const notice = await page.textContent("#ex-notice") || "";
  assert.match(notice, /remain only in this open tab/i);
  assert.match(notice, /do not close or reload/i);
  assert.doesNotMatch(notice, /answers are saved on this device/i);

  await page.unroute(new RegExp("/exam/attempts/[^/]+/submit$"));
  await page.unroute(new RegExp("/exam/attempts/[^/]+/answers$"));
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.waitForSelector("#ex-result-title", { timeout: 15000 });
  await page.close();
});

await test("legacy exam draft metadata survives a failed local-storage migration", async () => {
  const l = await learner("Legacy draft migration");
  const page = await newPage(browser, { ...l, name: "Legacy draft migration" });
  await page.goto(examUrl());
  await page.click("text=Start the final exam");
  await page.waitForSelector("text=Question 1 of 6");
  const attempt = new URL(page.url()).searchParams.get("attempt")!;
  const answer = await answerCurrent(page);
  await waitSaved(page);

  await page.evaluate(({ attemptId, questionId }) => {
    const tabId = sessionStorage.getItem("bzl.exam.tab");
    if (tabId) localStorage.removeItem(`bzl.exam.draft.${attemptId}.${tabId}`);
    localStorage.setItem(`bzl.exam.draft.${attemptId}`, JSON.stringify({
      answers: {}, flagged: [questionId], dirty: false, draftVersion: 0,
    }));
  }, { attemptId: attempt, questionId: answer.id });
  await page.addInitScript(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (String(key).startsWith("bzl.exam.draft.") && String(key).split(".").length > 4) {
        throw new DOMException("Storage unavailable", "QuotaExceededError");
      }
      return original.call(this, key, value);
    };
  });
  await page.reload();
  await page.waitForSelector("#ex-card");
  const migrationState = await page.evaluate((attemptId) => {
    const tabId = sessionStorage.getItem("bzl.exam.tab");
    return {
      tabIdPresent: !!tabId,
      legacyDraftRetained: localStorage.getItem(`bzl.exam.draft.${attemptId}`) !== null,
      scopedDraftAbsent: !!tabId && localStorage.getItem(`bzl.exam.draft.${attemptId}.${tabId}`) === null,
    };
  }, attempt);
  assert.deepEqual(migrationState, { tabIdPresent: true, legacyDraftRetained: true, scopedDraftAbsent: true },
    "a failed migration must leave the readable legacy draft intact without creating a scoped copy");
  const flaggedQuestion = page.locator(".ex-qbtn[aria-label*=', flagged']");
  assert.equal(await flaggedQuestion.count(), 1,
    "the legacy review flag must be restored in the question navigator");
  await flaggedQuestion.click();
  assert.equal(await page.locator(".ex-card-actions button[aria-pressed='true']").count(), 1,
    "opening the flagged question must expose its active review control");
  await page.close();
});

await test("a failed attempt gives diagnostic module feedback without implying per-module pass thresholds or revealing locked answers", async () => {
  const l = await learner("Diagnostic module feedback");
  const page = await newPage(browser, { ...l, name: "Diagnostic module feedback" });
  await page.goto(examUrl());
  await page.click("text=Start the final exam");
  await page.waitForSelector("text=Question 1 of 6");
  const attempt = new URL(page.url()).searchParams.get("attempt")!;
  await waitSaved(page);
  await page.click("#ex-submit");
  await page.waitForSelector("text=Submit your exam?");
  await page.click("text=Submit now");
  await page.waitForSelector(".ex-score-num");
  assert.equal(await page.textContent(".ex-score-num"), "0%");
  assert.equal(await page.textContent(".ex-score-label"), "Not passed yet");
  assert.equal(await page.locator(".lh-modbar").count(), 2, "both module breakdowns remain available");
  assert.equal(await page.locator(".lh-modbar.weak").count(), 0,
    "a module below the overall pass mark is not presented as an independent module failure");
  assert.match((await page.locator("#app").innerText()) || "",
    /module scores are diagnostic feedback.*pass mark applies to your overall exam score.*do not have separate pass thresholds/i);
  assert.equal(await page.locator("text=Detailed answer review is not available yet").count(), 1,
    "correct answers stay withheld while review is locked");
  const html = await page.content();
  assert.equal(QUESTIONS.some((q) => html.includes(q.explain)), false,
    "no explanation is exposed in the locked review state");
  const stored = db.raw.prepare("SELECT score_percent, passed FROM learning_premium_exam_attempts WHERE id = ?").get(attempt) as any;
  assert.equal(stored.score_percent, 0);
  assert.equal(stored.passed, 0);
  await page.close();
});

await test("a full attempt is submitted once, scored, explained, and still shows the same result after a reload", async () => {
  const l = await learner("Full");
  const page = await newPage(browser, { ...l, name: "Full" });
  await page.goto(examUrl());
  await page.click("text=Start the final exam");
  await page.waitForSelector("text=Question 1 of 6");
  const attempt = new URL(page.url()).searchParams.get("attempt")!;
  for (let i = 0; i < 6; i++) {
    await answerCurrent(page);
    if (i < 5) await page.click("text=Next →");
  }
  await waitSaved(page);
  await page.click("#ex-submit");
  await page.waitForSelector("text=Submit your exam?");
  await page.click("text=Submit now");
  await page.waitForSelector(".ex-score-num");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "ex-result-title", "focus moves to the result heading after submission");
  assert.equal(await page.locator("#ex-result-title").evaluate((el: HTMLElement) => el.tagName), "H1");
  assert.equal(await page.locator(".ex-score").getAttribute("aria-labelledby"), "ex-result-title");
  assert.equal(await page.textContent(".ex-score-num"), "100%");
  assert.equal(await page.textContent(".ex-score-label"), "Passed");
  assert.equal(await page.locator(".ex-score-label").getAttribute("aria-live"), "polite");
  assert.match(await page.locator(".lh-bar[role='progressbar']").first().getAttribute("aria-valuetext") || "", /correct/);
  assert.ok((await page.content()).includes("in the UI fixture"), "explanations appear after submission");
  await page.reload();
  await page.waitForSelector(".ex-score-num");
  assert.equal(await page.textContent(".ex-score-num"), "100%");
  await page.waitForSelector("text=Claim my certificate");
  assert.equal(await page.locator("label[for='ex-certificate-name']").count(), 1, "certificate name has an associated label");
  assert.equal(await page.locator("label[for='ex-certificate-public-consent']").count(), 1, "public identity consent has an associated label");
  assert.equal(await page.locator("#ex-certificate-public-consent").isChecked(), false, "public identity sharing stays opt-in");
  await page.click("text=Claim my certificate");
  await page.waitForSelector("text=Certificate issued");
  assert.equal(await page.locator("text=Download certificate (PDF)").count(), 1);
  assert.equal(await page.locator("text=View verification page").count(), 1);
  const cert = db.raw.prepare("SELECT certificate_id, certificate_source, public_details, score_percent FROM learning_certificates WHERE learner_id = ? AND certificate_source = 'premium'").get(l.id);
  assert.ok(cert.certificate_id, "the passed learner receives a certificate");
  assert.equal(cert.certificate_source, "premium");
  assert.equal(cert.public_details, 0, "public identity details stay private unless the learner opts in");
  assert.equal(cert.score_percent, 100);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.click("text=Download certificate (PDF)"),
  ]);
  assert.match(download.suggestedFilename(), /boztik-premium-certificate-.*\.pdf$/);
  await page.goto(`${WEB_ORIGIN}/learning/premium/`);
  await page.waitForSelector("text=Your Premium certificates");
  assert.equal(await page.locator("text=Download PDF").count(), 1, "the Premium hub provides a certificate wallet");
  assert.equal(await page.locator("text=Verify certificate").count(), 1);
  const row = db.raw.prepare("SELECT submitted_at, score_percent FROM learning_premium_exam_attempts WHERE id = ?").get(attempt);
  assert.equal(row.score_percent, 100);
  await page.close();
});

await test("submit that fails on the network can be retried without marking twice", async () => {
  const l = await learner("Retry");
  const page = await newPage(browser, { ...l, name: "Retry" });
  await page.goto(examUrl());
  await page.click("text=Start the final exam");
  await page.waitForSelector("text=Question 1 of 6");
  const attempt = new URL(page.url()).searchParams.get("attempt")!;
  await answerCurrent(page);
  await waitSaved(page);
  let aborted = false;
  await page.route(/\/exam\/attempts\/[^/]+\/submit$/, (r: any) => { if (!aborted) { aborted = true; return r.abort(); } return r.continue(); });
  await page.click("#ex-submit");
  await page.click("text=Submit now");
  await page.waitForSelector("text=We could not submit", { timeout: 8000 });
  await page.unroute(/\/exam\/attempts\/[^/]+\/submit$/);
  await page.click("#ex-submit");
  await page.click("text=Submit now");
  await page.waitForSelector(".ex-score-num");
  const row = db.raw.prepare("SELECT COUNT(*) AS n FROM learning_premium_exam_attempts WHERE id = ? AND submitted_at IS NOT NULL").get(attempt);
  assert.equal(row.n, 1);
  await page.close();
});

await test("revoked access stops the exam with a clear message and nothing is shown", async () => {
  const l = await learner("Revoked mid exam");
  const page = await newPage(browser, { ...l, name: "Revoked" });
  await page.goto(examUrl());
  await page.click("text=Start the final exam");
  await page.waitForSelector("text=Question 1 of 6");
  const rv = await admin("POST", "premium/entitlements/revoke", { learnerRef: l.ref, courseSlug: COURSE, reason: "UI test revoke" });
  assert.equal(rv.status, 200, JSON.stringify(rv.data));
  await answerCurrent(page);
  await page.waitForSelector("text=Your access to this course is not active", { timeout: 8000 });
  assert.equal(await page.locator(".ex-card").count(), 0, "question view is gone");
  await page.close();
});

await test("an expired attempt is marked from its saved answers when it is opened", async () => {
  const l = await learner("Expired");
  const page = await newPage(browser, { ...l, name: "Expired" });
  await page.goto(examUrl());
  await page.click("text=Start the final exam");
  await page.waitForSelector("text=Question 1 of 6");
  const attempt = new URL(page.url()).searchParams.get("attempt")!;
  await answerCurrent(page);
  await waitSaved(page);
  const simulatedExpiry = now() - 900;
  db.raw.prepare("UPDATE learning_premium_exam_attempts SET started_at = ?, expires_at = ? WHERE id = ?").run(simulatedExpiry - 90 * 60, simulatedExpiry, attempt);
  await page.goto(examUrl(attempt));
  await page.waitForSelector(".ex-score-num");
  assert.ok((await page.content()).includes("Time ran out"), "the expiry note is shown");
  await page.close();
});

await test("when the clock runs out the page submits the saved answers on its own", async () => {
  const l = await learner("Timer");
  const page = await newPage(browser, { ...l, name: "Timer" });
  await page.goto(examUrl());
  await page.click("text=Start the final exam");
  await page.waitForSelector("text=Question 1 of 6");
  const attempt = new URL(page.url()).searchParams.get("attempt")!;
  await answerCurrent(page);
  await waitSaved(page);
  const simulatedExpiry = now() + 3;
  db.raw.prepare("UPDATE learning_premium_exam_attempts SET started_at = ?, expires_at = ? WHERE id = ?").run(simulatedExpiry - 90 * 60, simulatedExpiry, attempt);
  await page.reload();
  await page.waitForSelector(".ex-score-num", { timeout: 15000 });
  assert.equal(await page.textContent(".ex-score-num"), "17%", "one of six answered correctly");
  await page.close();
});

await test("automatic expiry closes an open submission dialog before showing the result", async () => {
  const l = await learner("Expiry with open review");
  const page = await newPage(browser, { ...l, name: "Expiry with open review" });
  await page.goto(examUrl());
  await page.click("text=Start the final exam");
  await page.waitForSelector("text=Question 1 of 6");
  const attempt = new URL(page.url()).searchParams.get("attempt")!;
  await answerCurrent(page);
  await waitSaved(page);
  await page.click("#ex-submit");
  await page.waitForSelector("text=Submit your exam?");
  assert.equal(await page.locator(".lh-modal").count(), 1, "submission review dialog is open");
  await page.evaluate(() => {
    const originalNow = Date.now;
    Date.now = () => originalNow() + 2 * 60 * 60 * 1000;
  });
  await page.waitForSelector(".ex-score-num", { timeout: 15000 });
  assert.equal(await page.locator(".lh-modal").count(), 0,
    "the expired exam result must not remain covered by the submission dialog");
  const row = db.raw.prepare("SELECT submitted_at FROM learning_premium_exam_attempts WHERE id = ?").get(attempt);
  assert.ok(row.submitted_at, "the attempt is submitted when the timer expires");
  await page.close();
});

await test("submitting locks question navigation and answer controls until the server responds", async () => {
  const l = await learner("Submit busy state");
  const page = await newPage(browser, { ...l, name: "Submit busy state" });
  await page.goto(examUrl());
  await page.click("text=Start the final exam");
  await page.waitForSelector("text=Question 1 of 6");
  await answerCurrent(page);
  await waitSaved(page);
  let releaseRequest: (() => void) | undefined;
  let markRequestStarted!: () => void;
  const requestStarted = new Promise<void>((resolve) => { markRequestStarted = resolve; });
  await page.route(/\/exam\/attempts\/[^/]+\/submit$/, async (route: any) => {
    markRequestStarted();
    await new Promise<void>((done) => { releaseRequest = done; });
    await route.continue();
  });
  await page.click("#ex-submit");
  await page.getByRole("button", { name: "Submit now" }).click();
  await requestStarted;
  assert.equal(await page.locator(".ex-card").getAttribute("aria-busy"), "true");
  assert.equal(await page.locator(".ex-card input:not([disabled])").count(), 0);
  assert.equal(await page.locator(".ex-card button:not([disabled])").count(), 0,
    "flag and question pager controls are disabled while submitting");
  assert.equal(await page.locator(".ex-nav-grid button:not([disabled])").count(), 0,
    "question navigation is disabled while submitting");
  assert.equal(await page.locator("#ex-submit").isDisabled(), true);
  releaseRequest?.();
  await page.waitForSelector(".ex-score-num", { timeout: 15000 });
  await page.close();
});

await test("timer warnings announce only when a running attempt crosses the threshold", async () => {
  const l = await learner("Timer threshold");
  const page = await newPage(browser, { ...l, name: "Timer threshold" });
  await page.goto(examUrl());
  await page.click("text=Start the final exam");
  await page.waitForSelector("text=Question 1 of 6");
  const attempt = new URL(page.url()).searchParams.get("attempt")!;

  // Reload with nine minutes remaining: the page must not falsely announce that
  // ten minutes remain simply because it has loaded below that threshold.
  const simulatedExpiry = now() + 540;
  db.raw.prepare("UPDATE learning_premium_exam_attempts SET started_at = ?, expires_at = ? WHERE id = ?").run(simulatedExpiry - 90 * 60, simulatedExpiry, attempt);
  await page.goto(examUrl(attempt));
  await page.waitForSelector("#ex-timer");
  assert.equal((await page.textContent("#ex-announce"))?.trim(), "");
  await page.waitForTimeout(1200);
  assert.equal((await page.textContent("#ex-announce"))?.trim(), "", "loading below a threshold does not trigger a stale warning");

  // Reload just above one minute, then let the live timer cross 60 seconds.
  // Leave enough headroom for the browser navigation and app bootstrap; the
  // previous 62-second window could expire past the threshold before the timer
  // started on slower CI runners, making this a timing-dependent test.
  const simulatedOneMinuteExpiry = now() + 90;
  db.raw.prepare("UPDATE learning_premium_exam_attempts SET started_at = ?, expires_at = ? WHERE id = ?").run(simulatedOneMinuteExpiry - 90 * 60, simulatedOneMinuteExpiry, attempt);
  await page.goto(examUrl(attempt));
  await page.waitForSelector("#ex-timer");
  assert.equal((await page.textContent("#ex-announce"))?.trim(), "");
  await page.waitForFunction(() => document.querySelector("#ex-announce")?.textContent === "One minute remaining.", null, { timeout: 40000 });
  assert.notEqual((await page.textContent("#ex-announce"))?.trim(), "Ten minutes remaining.");
  await page.close();
});

await test("the exam fits a phone screen without sideways scrolling", async () => {
  const l = await learner("Phone");
  const page = await newPage(browser, { ...l, name: "Phone" }, { width: 390, height: 844 });
  await page.goto(examUrl());
  await page.click("text=Start the final exam");
  await page.waitForSelector("text=Question 1 of 6");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 0, `page scrolls sideways by ${overflow}px`);
  if (SCRATCH) { await mkdir(SCRATCH, { recursive: true }); await page.screenshot({ path: path.join(SCRATCH, "exam-phone.png"), fullPage: false }); }
  await page.close();
});

await test("desktop layout shows the navigator beside the question", async () => {
  const l = await learner("Desk");
  const page = await newPage(browser, { ...l, name: "Desk" });
  await page.goto(examUrl());
  await page.click("text=Start the final exam");
  await page.waitForSelector("text=Question 1 of 6");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 0, `page scrolls sideways by ${overflow}px`);
  const navBox = await page.locator(".ex-nav").boundingBox();
  const cardBox = await page.locator(".ex-card").boundingBox();
  assert.ok(navBox && cardBox && navBox.x < cardBox.x, "navigator sits to the left of the question on desktop");
  assert.ok(cardBox && cardBox.width >= 600, `question card should fill its column on desktop, got ${cardBox?.width}px`);
  if (SCRATCH) { await page.screenshot({ path: path.join(SCRATCH, "exam-desktop.png"), fullPage: false }); }
  await page.close();
});


await test("workbook download rechecks a learner session that expires after the course page loads", async () => {
  const l = await learner("Expired workbook session");
  const page = await newPage(browser, { ...l, name: "Expired workbook session" });
  await page.goto(WEB_ORIGIN + "/learning/premium/course/?course=" + COURSE);
  await page.waitForSelector("h1:has-text('Premium exam UI fixture')");
  await page.evaluate(() => localStorage.removeItem("bzl.session.v1"));
  const button = page.getByRole("button", { name: "Download workbook (PDF)" });
  const responsePromise = page.waitForResponse((response: any) =>
    response.url().includes("/api/learning/premium/courses/" + COURSE + "/workbook"));
  await button.click();
  const response = await responsePromise;
  assert.equal(response.status(), 401, "a stale page cannot use a session that has been removed");
  await page.waitForFunction(() => {
    const text = document.querySelector("#premium-workbook-status")?.textContent || "";
    return text.length > 0 && !text.includes("Preparing your workbook");
  });
  assert.equal(await button.isEnabled(), true, "the control remains usable after the session error");
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM learning_workbook_downloads WHERE learner_id = ?").get(l.id)!.n, 0,
    "an unauthenticated request creates no delivery audit");
  await page.close();
});

await test("workbook download follows the current session identity, not the identity from a stale page", async () => {
  const owner = await learner("Workbook page owner");
  const other = await learnerWithoutEntitlement("Different learner without entitlement");
  const page = await newPage(browser, { ...owner, name: "Workbook page owner" });
  await page.goto(WEB_ORIGIN + "/learning/premium/course/?course=" + COURSE);
  await page.waitForSelector("h1:has-text('Premium exam UI fixture')");
  await page.evaluate((session: string) => localStorage.setItem("bzl.session.v1", session),
    JSON.stringify({ token: other.token, ref: other.ref, name: "Different learner without entitlement" }));
  const button = page.getByRole("button", { name: "Download workbook (PDF)" });
  const responsePromise = page.waitForResponse((response: any) =>
    response.url().includes("/api/learning/premium/courses/" + COURSE + "/workbook"));
  await button.click();
  const response = await responsePromise;
  assert.equal(response.status(), 402, "the current learner's missing entitlement is enforced at download time");
  await page.waitForFunction(() => {
    const text = document.querySelector("#premium-workbook-status")?.textContent || "";
    return text.length > 0 && !text.includes("Preparing your workbook");
  });
  assert.equal(await button.isEnabled(), true, "the learner can retry after obtaining access");
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM learning_workbook_downloads WHERE learner_id IN (?, ?)")
    .get(owner.id, other.id)!.n, 0, "neither the stale page owner nor the current unentitled learner gets a delivery audit");
  await page.close();
});

await browser.close();
if (pageErrors.length) { process.exitCode = 1; console.log(`FAIL uncaught page errors:\n     ${pageErrors.join("\n     ")}`); }
apiServer.close();
webServer.close();
console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ", 0 failed"}`);