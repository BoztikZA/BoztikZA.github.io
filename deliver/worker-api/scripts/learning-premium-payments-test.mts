// Boztik Learning Premium: payment, verification, activation, refund and recovery tests.
// Runs the real migrations on node:sqlite and drives the real Worker entry point. PayPal is a stateful in-process fake
// installed at globalThis.fetch: NO network access and NO real charges. This proves our handling of PayPal's documented
// API shapes; it does not prove behaviour against a real PayPal sandbox account (see the PR for the manual sandbox checklist).
//   npm run test:learning-premium
import assert from "node:assert/strict";
import worker from "../src/index.ts";
import { sessionTokenHash } from "../src/lib/auth.ts";
import { COURSE_RULES } from "../src/learning/manifest.generated.ts";
import { PREMIUM_COURSES, PREMIUM_PRICE_CENTS, PURCHASE_REF_RE } from "../src/learning/premium/catalogue.ts";
import { reconcileOutstandingPurchases } from "../src/learning/premium/purchases.ts";
import { putPremiumObject } from "../src/learning/premium/content.ts";
import { PREMIUM_MIGRATIONS } from "../src/learning/premium/database-readiness.ts";
import { SqliteD1 } from "./lib/sqlite-d1.mts";

const ORIGIN = "https://www.boztik.com";
const ADMIN = "premium-admin-test-token";
const COURSE = PREMIUM_COURSES[0]!.slug;
const COURSE2 = PREMIUM_COURSES[1]!.slug;
const COURSE3 = PREMIUM_COURSES[2]!.slug;
const PP = { PAYPAL_CLIENT_ID: "cid-premium-test", PAYPAL_CLIENT_SECRET: "sec", PAYPAL_WEBHOOK_ID: "WHID", LEARNING_PREMIUM_ENABLED: "1" };

function makeEnv(extra: Record<string, string> = {}) {
  const db = new SqliteD1();
  db.raw.exec("CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT DEFAULT CURRENT_TIMESTAMP)");
  const insertMigration = db.raw.prepare("INSERT INTO d1_migrations (name) VALUES (?)");
  for (const name of PREMIUM_MIGRATIONS) insertMigration.run(name);
  return {
    DB: db as any, BUCKET: { put: async (key: string, value: Uint8Array, options: any) => ({ key, size: value.byteLength, customMetadata: options.customMetadata, checksums: { sha256: options.sha256 } }), get: async () => null } as any, PUBLIC_ORIGIN: ORIGIN, ALLOWED_ORIGINS: ORIGIN, STORAGE_LIMIT_BYTES: "0", MAX_UPLOAD_BYTES: "0",
    MAX_FILES_PER_DELIVERY: "0", SESSION_HOURS: "12", DEFAULT_EXPIRY_HOURS: "24", ABANDONED_UPLOAD_GRACE_HOURS: "1",
    RATE_LIMIT_PUBLIC_PER_MINUTE: "1000000", LOGIN_MAX_FAILURES: "8", PAGE_ANALYTICS_ALLOWED: "", ADMIN_USERNAME: "a", ADMIN_PASSWORD_HASH: "x",
    AUTH_TOKEN_SALT: "premium-test-salt", LEARNING_EMAIL_HMAC_KEY: "test-learning-email-hmac-key-that-is-long-enough", ...extra,
  } as any;
}
const ctx = { waitUntil() {}, passThroughOnException() {} } as any;
let env = makeEnv();

async function call(method: string, path: string, o: { token?: string; body?: unknown; origin?: string | null; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(o.headers ?? {}) };
  if (o.token) headers.Authorization = `Bearer ${o.token}`;
  if (o.origin !== null) headers.Origin = o.origin ?? ORIGIN;
  let body: string | undefined;
  if (o.body !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(o.body); }
  const res = await worker.fetch(new Request(`https://deliver-api.boztik.com${path}`, { method, headers, body }), env, ctx);
  const ct = res.headers.get("Content-Type") || "";
  return { status: res.status, data: (ct.includes("json") ? await res.json() : null) as any };
}

// ------------------------------------------------------------------ stateful PayPal fake
interface FakeOrder {
  id: string; status: "CREATED" | "APPROVED" | "COMPLETED"; customId: string; value: string; currency: string;
  capture?: { id: string; status: string; value: string; currency: string; fee: string };
  refunds: { value: string; status: string }[];
}
class FakePayPal {
  orders = new Map<string, FakeOrder>();
  seq = 0;
  sigValid = true;
  captureOverride: { value?: string; currency?: string; status?: string } | null = null;
  captureDeclines = false;
  failOrderLookup = false;
  failCreateAfterStore = false;
  createRequestIds = new Map<string, string>();
  orderCreateGate: { started: () => void; wait: Promise<void> } | null = null;
  orderLookupGate: { started: () => void; wait: Promise<void> } | null = null;
  customIdOverride: string | null = null;
  calls: { method: string; url: string; body?: string }[] = [];
  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input); const method = (init?.method ?? "GET").toUpperCase();
    this.calls.push({ method, url, body: typeof init?.body === "string" ? init.body : undefined });
    if (url.endsWith("/v1/oauth2/token")) return Response.json({ access_token: "tok", expires_in: 3600 });
    if (url.endsWith("/v1/notifications/verify-webhook-signature")) return Response.json({ verification_status: this.sigValid ? "SUCCESS" : "FAILURE" });
    if (url.endsWith("/v2/checkout/orders") && method === "POST") {
      const requestId = new Headers(init?.headers).get("PayPal-Request-Id") ?? "";
      const priorId = requestId ? this.createRequestIds.get(requestId) : undefined;
      if (priorId) {
        const prior = this.orders.get(priorId)!;
        const replayGate = this.orderCreateGate;
        if (replayGate) {
          this.orderCreateGate = null;
          replayGate.started();
          await replayGate.wait;
        }
        return Response.json({ id: priorId, status: prior.status, links: [{ rel: "payer-action", href: `https://www.sandbox.paypal.com/checkoutnow?token=${priorId}` }] });
      }
      const b = JSON.parse(String(init?.body)); const u = b.purchase_units[0];
      const id = `PP-ORDER-${++this.seq}`;
      this.orders.set(id, { id, status: "CREATED", customId: this.customIdOverride ?? u.custom_id, value: u.amount.value, currency: u.amount.currency_code, refunds: [] });
      if (requestId) this.createRequestIds.set(requestId, id);
      const createGate = this.orderCreateGate;
      if (createGate) {
        this.orderCreateGate = null;
        createGate.started();
        await createGate.wait;
      }
      if (this.failCreateAfterStore) {
        this.failCreateAfterStore = false;
        throw new Error("simulated connection loss after PayPal created the order");
      }
      return Response.json({ id, status: "CREATED", links: [{ rel: "payer-action", href: `https://www.sandbox.paypal.com/checkoutnow?token=${id}` }] });
    }
    const m = url.match(/\/v2\/checkout\/orders\/([^/]+)(\/capture)?$/);
    if (m) {
      const o = this.orders.get(decodeURIComponent(m[1]!));
      if (!o) return Response.json({ name: "RESOURCE_NOT_FOUND" }, { status: 404 });
      if (m[2]) {
        if (o.status === "COMPLETED") return Response.json({ details: [{ issue: "ORDER_ALREADY_CAPTURED" }] }, { status: 422 });
        if (o.status !== "APPROVED") return Response.json({ details: [{ issue: "ORDER_NOT_APPROVED" }] }, { status: 422 });
        if (this.captureDeclines) return Response.json({ details: [{ issue: "INSTRUMENT_DECLINED" }] }, { status: 422 });
        o.status = "COMPLETED";
        o.capture = { id: `CAP-${o.id}`, status: this.captureOverride?.status ?? "COMPLETED", value: this.captureOverride?.value ?? o.value, currency: this.captureOverride?.currency ?? o.currency, fee: "0.50" };
        return Response.json(this.render(o));
      }
      const gate = this.orderLookupGate;
      if (gate) {
        this.orderLookupGate = null;
        gate.started();
        await gate.wait;
      }
      if (this.failOrderLookup) return Response.json({}, { status: 500 });
      return Response.json(this.render(o));
    }
    throw new Error(`unexpected fetch ${method} ${url}`);
  };
  render(o: FakeOrder) {
    return {
      id: o.id, status: o.status,
      purchase_units: [{
        custom_id: o.customId, amount: { currency_code: o.currency, value: o.value },
        payments: o.capture ? {
          captures: [{ id: o.capture.id, status: o.capture.status, status_details: (o.capture as any).reason ? { reason: (o.capture as any).reason } : undefined, amount: { currency_code: o.capture.currency, value: o.capture.value }, seller_receivable_breakdown: { paypal_fee: { value: o.capture.fee, currency_code: "USD" } } }],
          refunds: o.refunds.map((r) => ({ status: r.status, amount: { currency_code: "USD", value: r.value } })),
        } : undefined,
      }],
    };
  }
  approve(orderId: string) { this.orders.get(orderId)!.status = "APPROVED"; }
  refund(orderId: string, value: string, full: boolean) {
    const o = this.orders.get(orderId)!; o.refunds.push({ value, status: "COMPLETED" });
    if (o.capture) o.capture.status = full ? "REFUNDED" : "PARTIALLY_REFUNDED";
  }
  reverse(orderId: string) {
    const o = this.orders.get(orderId)!;
    if (o.capture) o.capture.status = "REVERSED";
  }
}

const HDR = { "paypal-auth-algo": "a", "paypal-cert-url": "https://api.paypal.com/cert", "paypal-transmission-id": "t", "paypal-transmission-sig": "s", "paypal-transmission-time": "2026-12-25T10:00:00Z" };
let pp = new FakePayPal();
const hook = (id: string, type: string, orderId: string, extra: Record<string, unknown> = {}) => {
  const order = pp.orders.get(orderId);
  const resource = type.startsWith("CHECKOUT.ORDER.")
    ? { id: orderId, purchase_units: order ? [{ custom_id: order.customId }] : undefined, ...extra }
    : { id: order?.capture?.id ?? orderId, supplementary_data: { related_ids: { order_id: orderId } }, custom_id: order?.customId, ...extra };
  return call("POST", "/api/learning/paypal/webhook", { origin: null, headers: HDR, body: { id, event_type: type, resource } });
};

let passed = 0, failed = 0;
const realFetch = globalThis.fetch;
async function publishFixtureAsset(slug: string, kind: "course" | "exam" | "workbook") {
  const workbook = kind === "workbook";
  const bytes = new TextEncoder().encode(workbook ? "%PDF-1.4\\nPremium workbook fixture\\n%%EOF" : "{}");
  await putPremiumObject(env, slug, kind, bytes, workbook ? "application/pdf" : "application/json", "admin:test");
}
async function publishFixtureRelease(slug: string) {
  for (const kind of ["course", "exam", "workbook"] as const) await publishFixtureAsset(slug, kind);
}
async function test(name: string, fn: () => Promise<void>, envExtra: Record<string, string> = PP) {
  env = makeEnv(envExtra); pp = new FakePayPal(); globalThis.fetch = pp.fetch as typeof fetch;
  // Checkout requires the complete paid release: lesson content, exam bank and PDF workbook.
  for (const c of PREMIUM_COURSES.slice(0, 2)) await publishFixtureRelease(c.slug);
  try { await fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${String((e as Error).stack ?? e).split("\n").slice(0, 7).join("\n       ")}`); }
  finally { globalThis.fetch = realFetch; }
}

async function signup(name = "Thandi Nkosi") {
  const r = await call("POST", "/api/learning/premium/signup", { body: { name } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data as { token: string; ref: string; name: string };
}
async function checkout(token: string, slug = COURSE) {
  const r = await call("POST", "/api/learning/premium/checkout", { token, body: { courseSlug: slug } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const row = env.DB.raw.prepare("SELECT * FROM learning_purchases WHERE reference = ?").get(r.data.reference) as any;
  return { reference: r.data.reference as string, orderId: row.paypal_order_id as string, id: row.id as string, approveUrl: r.data.approveUrl as string };
}
function seedLegacyCompletedPurchase(learnerId: string, slug: string, suffix: string) {
  const id = `legacy-purchase-${suffix}`;
  const reference = `BZP-LEGACY-${suffix.toUpperCase()}`;
  const orderId = `PP-LEGACY-${suffix.toUpperCase()}`;
  const now = Math.floor(Date.now() / 1000);
  pp.orders.set(orderId, {
    id: orderId, status: "COMPLETED", customId: reference, value: "5.00", currency: "USD",
    capture: { id: `CAP-${orderId}`, status: "COMPLETED", value: "5.00", currency: "USD", fee: "0.50" },
    refunds: [],
  });
  env.DB.raw.prepare(
    `INSERT INTO learning_purchases
      (id, reference, learner_id, course_slug, amount_cents, currency, paypal_order_id, paypal_capture_id,
       paypal_env, status, activation_status, refunded_cents, created_at, updated_at, completed_at)
     VALUES (?, ?, ?, ?, 500, 'USD', ?, ?, 'sandbox', 'completed', 'none', 0, ?, ?, ?)`,
  ).run(id, reference, learnerId, slug, orderId, `CAP-${orderId}`, now, now, now);
  return { id, reference, orderId };
}
async function createContribution() {
  const response = await call("POST", "/api/learning/contributions/public", { body: { amountCents: 500 } });
  assert.equal(response.status, 201, JSON.stringify(response.data));
  const row = env.DB.raw.prepare(
    "SELECT id, paypal_order_id, status, amount_cents, currency, updated_at FROM learning_contributions WHERE id = ?",
  ).get(response.data.contributionId) as {
    id: string; paypal_order_id: string; status: string; amount_cents: number; currency: string; updated_at: number;
  } | undefined;
  assert.ok(row, "the created contribution is stored before PayPal callbacks are processed");
  return row;
}
const purchase = (ref: string) => env.DB.raw.prepare("SELECT * FROM learning_purchases WHERE reference = ?").get(ref) as any;
const entitlements = () => env.DB.raw.prepare("SELECT * FROM learning_entitlements").all() as any[];
const events = () => env.DB.raw.prepare("SELECT * FROM learning_entitlement_events ORDER BY id").all() as any[];
const verify = (token: string, ref: string) => call("POST", `/api/learning/premium/purchases/${ref}/verify`, { token });
async function seedAdminSession() {
  const createdAt = Math.floor(Date.now() / 1000);
  const tokenHash = await sessionTokenHash(ADMIN, "premium-test-salt");
  env.DB.raw.prepare("INSERT INTO sessions(token_hash,email,created_at,expires_at) VALUES(?,?,?,?)")
    .run(tokenHash, "admin@example.test", createdAt, createdAt + 36000);
}

await test("a signed event with a different order ID cannot replace the purchase order link", async () => {
  const learner = await signup();
  const c = await checkout(learner.token);
  const otherId = "PP-ORDER-MISMATCH";
  pp.orders.set(otherId, {
    id: otherId, status: "APPROVED", customId: c.reference, value: "5.00", currency: "USD", refunds: [],
  });
  const result = await hook("EV-ORDER-MISMATCH", "CHECKOUT.ORDER.APPROVED", otherId);
  assert.equal(result.status, 200);
  assert.equal(purchase(c.reference).paypal_order_id, c.orderId, "the stored PayPal order ID must never be overwritten");
  assert.equal(purchase(c.reference).status, "review");
  assert.equal(purchase(c.reference).note, "paypal_order_id_mismatch");
  assert.equal(pp.calls.filter((entry) => entry.method === "POST" && entry.url.endsWith(`/v2/checkout/orders/${otherId}/capture`)).length, 0,
    "an unlinked order must not be captured on the strength of a matching custom ID alone");
});
await test("an early signed webhook may link the order before the checkout response is saved", async () => {
  const learner = await signup();
  let markStarted!: () => void;
  let releaseResponse!: () => void;
  const started = new Promise<void>((resolve) => { markStarted = resolve; });
  const wait = new Promise<void>((resolve) => { releaseResponse = resolve; });
  pp.orderCreateGate = { started: markStarted, wait };

  const checkoutPromise = call("POST", "/api/learning/premium/checkout", { token: learner.token, body: { courseSlug: COURSE } });
  await started;
  const orderId = [...pp.orders.keys()][0]!;
  pp.approve(orderId);
  const webhook = await hook("EV-EARLY-CREATE", "CHECKOUT.ORDER.APPROVED", orderId);
  assert.equal(webhook.status, 200);
  const beforeResponse = env.DB.raw.prepare("SELECT * FROM learning_purchases WHERE paypal_order_id = ?").get(orderId) as any;
  assert.equal(beforeResponse.activation_status, "active");

  releaseResponse();
  const checkoutResult = await checkoutPromise;
  assert.equal(checkoutResult.status, 201);
  const afterResponse = env.DB.raw.prepare("SELECT * FROM learning_purchases WHERE paypal_order_id = ?").get(orderId) as any;
  assert.equal(afterResponse.paypal_order_id, orderId);
  assert.equal(afterResponse.status, "completed", "the delayed create response must not overwrite the webhook result");
});
await test("lost PayPal create response retries the same purchase inside the idempotency window", async () => {
  const learner = await signup();
  pp.failCreateAfterStore = true;
  const result = await call("POST", "/api/learning/premium/checkout", { token: learner.token, body: { courseSlug: COURSE } });
  assert.equal(result.status, 502);
  const held = env.DB.raw.prepare("SELECT * FROM learning_purchases").get() as any;
  assert.equal(held.status, "pending");
  assert.equal(held.note, "create_outcome_unknown");
  assert.equal(held.paypal_order_id, null);
  const orderId = [...pp.orders.keys()][0]!;
  const createCallsBeforeRetry = pp.calls.filter((entry) => entry.method === "POST" && entry.url.endsWith("/v2/checkout/orders")).length;
  const originalOrigin = env.LEARNING_SITE_ORIGIN;
  const expectedOrigin = originalOrigin ?? "https://www.boztik.com";
  env.LEARNING_SITE_ORIGIN = "https://changed-origin.example";

  const retry = await call("POST", "/api/learning/premium/checkout", { token: learner.token, body: { courseSlug: COURSE } });
  env.LEARNING_SITE_ORIGIN = originalOrigin;
  assert.equal(retry.status, 201);
  assert.equal(retry.data.reference, held.reference, "retry must retain the original purchase reference");
  const retryPayload = JSON.parse(pp.calls.filter((entry) => entry.method === "POST" && entry.url.endsWith("/v2/checkout/orders")).at(-1)!.body!);
  assert.ok(retryPayload.payment_source.paypal.experience_context.return_url.startsWith(expectedOrigin), "retry payload must retain the original return origin");
  assert.equal(pp.orders.size, 1, "PayPal idempotency must return the first order rather than create another");
  assert.equal(pp.calls.filter((entry) => entry.method === "POST" && entry.url.endsWith("/v2/checkout/orders")).length, createCallsBeforeRetry + 1);
  assert.equal(purchase(held.reference).paypal_order_id, orderId);

  pp.approve(orderId);
  const recovered = await hook("EV-CREATE-RECOVERY", "CHECKOUT.ORDER.APPROVED", orderId);
  assert.equal(recovered.status, 200);
  const purchaseAfter = purchase(held.reference);
  assert.equal(purchaseAfter.paypal_order_id, orderId);
  assert.equal(purchaseAfter.status, "completed");
  assert.equal(purchaseAfter.activation_status, "active");
  assert.equal(entitlements().filter((entry) => entry.status === "active").length, 1);
});

await test("concurrent recovery requests are serialized and only one retry reaches PayPal", async () => {
  const learner = await signup();
  pp.failCreateAfterStore = true;
  assert.equal((await call("POST", "/api/learning/premium/checkout", { token: learner.token, body: { courseSlug: COURSE } })).status, 502);
  let started!: () => void;
  let release!: () => void;
  const startedPromise = new Promise<void>((resolve) => { started = resolve; });
  const wait = new Promise<void>((resolve) => { release = resolve; });
  pp.orderCreateGate = { started, wait };
  const firstRetry = call("POST", "/api/learning/premium/checkout", { token: learner.token, body: { courseSlug: COURSE } });
  await startedPromise;
  const secondRetry = await call("POST", "/api/learning/premium/checkout", { token: learner.token, body: { courseSlug: COURSE } });
  assert.equal(secondRetry.status, 409, "an active create lease must reject a concurrent retry");
  release();
  const firstResult = await firstRetry;
  assert.equal(firstResult.status, 201);
  assert.equal(pp.orders.size, 1);
  assert.equal(purchase(firstResult.data.reference).paypal_order_id, [...pp.orders.keys()][0]);
});

await test("checkout recovery refuses to retry after PayPal's create-order idempotency window", async () => {
  const learner = await signup();
  pp.failCreateAfterStore = true;
  assert.equal((await call("POST", "/api/learning/premium/checkout", { token: learner.token, body: { courseSlug: COURSE } })).status, 502);
  const row = env.DB.raw.prepare("SELECT * FROM learning_purchases").get() as any;
  const createCalls = pp.calls.filter((entry) => entry.method === "POST" && entry.url.endsWith("/v2/checkout/orders")).length;
  env.DB.raw.prepare("UPDATE learning_purchases SET created_at = created_at - ?1 WHERE id = ?2").run(6 * 60 * 60, row.id);
  const retry = await call("POST", "/api/learning/premium/checkout", { token: learner.token, body: { courseSlug: COURSE } });
  assert.equal(retry.status, 409);
  assert.equal(retry.data.code, "checkout_manual_review");
  assert.equal(purchase(row.reference).note, "create_outcome_expired_manual_review");
  assert.equal(pp.calls.filter((entry) => entry.method === "POST" && entry.url.endsWith("/v2/checkout/orders")).length, createCalls,
    "no create-order request may be sent after PayPal's idempotency retention window");

  const orderId = [...pp.orders.keys()][0]!;
  pp.approve(orderId);
  const lateWebhook = await hook("EV-LATE-CREATE-RECOVERY", "CHECKOUT.ORDER.APPROVED", orderId, { custom_id: row.reference });
  assert.equal(lateWebhook.status, 200);
  assert.equal(purchase(row.reference).paypal_order_id, orderId, "a late verified webhook must still recover the original order");
  assert.equal(purchase(row.reference).activation_status, "active");
});
await test("concurrent checkout requests create only one PayPal order and verification remains idempotent", async () => {
  const learner = await signup();
  const beforeOrders = pp.calls.filter((entry) => entry.method === "POST" && entry.url.endsWith("/v2/checkout/orders")).length;
  const attempts = await Promise.all([
    call("POST", "/api/learning/premium/checkout", { token: learner.token, body: { courseSlug: COURSE } }),
    call("POST", "/api/learning/premium/checkout", { token: learner.token, body: { courseSlug: COURSE } }),
  ]);
  assert.deepEqual(attempts.map((result) => result.status).sort(), [201, 409]);
  const created = attempts.find((result) => result.status === 201)!;
  const firstRow = env.DB.raw.prepare("SELECT * FROM learning_purchases WHERE reference = ?").get(created.data.reference) as any;
  const first = { reference: created.data.reference as string, orderId: firstRow.paypal_order_id as string, id: firstRow.id as string };
  const rejected = attempts.find((result) => result.status === 409)!;
  assert.equal(rejected.data.code, "checkout_in_progress");
  assert.equal(pp.calls.filter((entry) => entry.method === "POST" && entry.url.endsWith("/v2/checkout/orders")).length, beforeOrders + 1,
    "concurrent requests must not create two PayPal orders");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_purchases").get().n, 1);

  pp.approve(first.orderId);
  const samePurchase = await Promise.all([
    verify(learner.token, first.reference),
    verify(learner.token, first.reference),
  ]);
  assert.ok(samePurchase.every((result) => result.status === 200));
  assert.equal(purchase(first.reference).activation_status, "active");
  assert.equal(entitlements().filter((entry) => entry.status === "active").length, 1);
  assert.equal(events().filter((entry) => entry.action === "activate" || entry.action === "restore").length, 1,
    "repeated verification must create only one activation event");

  // Older duplicate paid orders can still exist from before the checkout guard was introduced.
  const learnerId = purchase(first.reference).learner_id as string;
  const legacySecond = seedLegacyCompletedPurchase(learnerId, COURSE, "second");
  const legacyThird = seedLegacyCompletedPurchase(learnerId, COURSE, "third");
  const competing = await Promise.all([
    verify(learner.token, legacySecond.reference),
    verify(learner.token, legacyThird.reference),
  ]);
  assert.ok(competing.every((result) => result.status === 200));
  const purchases = [purchase(legacySecond.reference), purchase(legacyThird.reference)];
  assert.equal(purchases.filter((entry) => entry.activation_status === "active").length, 0);
  assert.equal(purchases.filter((entry) => entry.note === "duplicate_payment" || entry.status === "review").length, 2);
  const active = entitlements().filter((entry) => entry.status === "active");
  assert.equal(active.length, 1);
  assert.equal(active[0].purchase_id, first.id, "the original entitlement owner must remain unchanged");
});

console.log("Learning Premium payments");

await test("public Premium config and catalogue routes do not require learner authentication", async () => {
  env = makeEnv({ ...PP, LEARNING_PREMIUM_ENABLED: "0" });
  const config = await call("GET", "/api/learning/config");
  assert.equal(config.status, 200);
  assert.equal(config.data.premium.enabled, false, "the server feature flag still controls checkout");
  assert.equal(config.data.premium.priceCents, PREMIUM_PRICE_CENTS);
  const catalogue = await call("GET", "/api/learning/premium/catalogue");
  assert.equal(catalogue.status, 200, "the public catalogue is available without a learner token");
  assert.equal(catalogue.data.courses.length, PREMIUM_COURSES.length);
});

await test("catalogue and checkout require lesson content, exam bank and workbook before a course is saleable", async () => {
  const l = await signup();
  for (const kind of ["course", "exam", "workbook"] as const) {
    await env.DB.prepare("DELETE FROM learning_premium_content WHERE course_slug = ? AND kind = ?").bind(COURSE, kind).run();
    const catalogue = await call("GET", "/api/learning/premium/catalogue");
    assert.equal(catalogue.data.courses.find((c: any) => c.slug === COURSE).available, false, `missing ${kind} must keep the course unavailable`);
    const attempt = await call("POST", "/api/learning/premium/checkout", { token: l.token, body: { courseSlug: COURSE } });
    assert.equal(attempt.status, 503);
    assert.equal(attempt.data.code, "course_not_published");
    assert.equal(pp.calls.filter((c) => c.method === "POST" && c.url.endsWith("/v2/checkout/orders")).length, 0, "no PayPal order may be created for an incomplete course");
    await publishFixtureAsset(COURSE, kind);
  }
  const ready = await call("GET", "/api/learning/premium/catalogue");
  assert.equal(ready.data.courses.find((c: any) => c.slug === COURSE).available, true);
  const c = await checkout(l.token);
  assert.ok(c.orderId);
});

await test("Marketing and AI stay Coming Soon and cannot be purchased even if complete content is published", async () => {
  const learner = await signup();
  const beforeOrders = pp.calls.filter((c) => c.method === "POST" && c.url.endsWith("/v2/checkout/orders")).length;
  const catalogue = await call("GET", "/api/learning/premium/catalogue");
  const account = await call("GET", "/api/learning/premium/me", { token: learner.token });
  for (const slug of [COURSE2, COURSE3]) {
    assert.equal(catalogue.data.courses.find((c: any) => c.slug === slug).available, false, `${slug} stays Coming Soon`);
    assert.equal(account.data.catalogue.find((c: any) => c.slug === slug).available, false, `${slug} stays unavailable in the learner account too`);
    const attempt = await call("POST", "/api/learning/premium/checkout", { token: learner.token, body: { courseSlug: slug } });
    assert.equal(attempt.status, 503);
    assert.equal(attempt.data.code, "course_not_available");
  }
  assert.equal(
    pp.calls.filter((c) => c.method === "POST" && c.url.endsWith("/v2/checkout/orders")).length,
    beforeOrders,
    "no PayPal order is created for Coming Soon courses",
  );
});

await test("checkout fails closed when a required production migration is missing", async () => {
  const learner = await signup();
  env.DB.raw.prepare("DELETE FROM d1_migrations WHERE name = ?").run("0053_learning_premium_storage_provider.sql");
  const beforeOrders = pp.calls.filter((c) => c.method === "POST" && c.url.endsWith("/v2/checkout/orders")).length;
  const result = await call("POST", "/api/learning/premium/checkout", { token: learner.token, body: { courseSlug: COURSE } });
  assert.equal(result.status, 503);
  assert.equal(result.data.code, "premium_database_not_ready");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_purchases").get().n, 0, "no pending purchase row is created");
  assert.equal(pp.calls.filter((c) => c.method === "POST" && c.url.endsWith("/v2/checkout/orders")).length, beforeOrders, "PayPal is never called");
});

await test("catalogue: three courses, USD 5.00, slugs never collide with free courses", async () => {
  assert.equal(PREMIUM_COURSES.length, 3);
  assert.equal(PREMIUM_PRICE_CENTS, 500);
  const free = new Set(COURSE_RULES.map((c) => c.slug));
  for (const c of PREMIUM_COURSES) assert.ok(!free.has(c.slug), c.slug);
  const cfg = await call("GET", "/api/learning/config");
  assert.equal(cfg.data.premium.enabled, true);
  assert.equal(cfg.data.premium.priceCents, 500);
  assert.equal(cfg.data.premium.currency, "USD");
});

await test("inert without configuration: no checkout, no webhook, nothing sold", async () => {
  const l = await signup();
  const r = await call("POST", "/api/learning/premium/checkout", { token: l.token, body: { courseSlug: COURSE } });
  assert.equal(r.status, 503);
  assert.equal(r.data.code, "premium_unavailable");
  assert.equal((await call("GET", "/api/learning/config")).data.premium.enabled, false);
  assert.equal((await call("POST", "/api/learning/paypal/webhook", { origin: null, body: { id: "E", event_type: "PAYMENT.CAPTURE.COMPLETED" } })).status, 503);
  assert.equal(pp.calls.length, 0, "no PayPal traffic when disabled");
}, {});

await test("premium needs its own switch: credentials alone, or the contributions switch alone, do not enable it", async () => {
  env = makeEnv({ PAYPAL_CLIENT_ID: "c", PAYPAL_CLIENT_SECRET: "s", PAYPAL_WEBHOOK_ID: "w", LEARNING_CONTRIBUTIONS_ENABLED: "1" });
  assert.equal((await call("GET", "/api/learning/config")).data.premium.enabled, false);
  assert.equal((await call("GET", "/api/learning/config")).data.contributions.enabled, true);
});

await test("checkout: price comes from the server, reference is unique, order carries the reference", async () => {
  const l = await signup();
  const r = await call("POST", "/api/learning/premium/checkout", { token: l.token, body: { courseSlug: COURSE, amountCents: 1, price: "0.01", currency: "ZAR" } });
  assert.equal(r.status, 201);
  assert.match(r.data.reference, PURCHASE_REF_RE);
  assert.ok(r.data.approveUrl.startsWith("https://www.sandbox.paypal.com/"));
  const create = JSON.parse(pp.calls.find((c) => c.url.endsWith("/v2/checkout/orders") && c.method === "POST")!.body!);
  assert.equal(create.purchase_units[0].amount.value, "5.00");
  assert.equal(create.purchase_units[0].amount.currency_code, "USD");
  assert.equal(create.purchase_units[0].custom_id, r.data.reference);
  assert.ok(pp.calls.every((c) => !c.url.includes("api-m.paypal.com/")), "sandbox by default");
  const row = purchase(r.data.reference);
  assert.equal(row.amount_cents, 500); assert.equal(row.status, "pending"); assert.equal(row.activation_status, "none");
  const second = await call("POST", "/api/learning/premium/checkout", { token: l.token, body: { courseSlug: COURSE } });
  assert.notEqual(second.data.reference, r.data.reference);
});

await test("checkout: needs a learner session, a real premium course, and refuses courses already owned", async () => {
  assert.equal((await call("POST", "/api/learning/premium/checkout", { body: { courseSlug: COURSE } })).status, 401);
  const l = await signup();
  assert.equal((await call("POST", "/api/learning/premium/checkout", { token: l.token, body: { courseSlug: "practical-ai-productivity" } })).status, 404, "a free course is not purchasable");
  assert.equal((await call("POST", "/api/learning/premium/checkout", { token: l.token, body: { courseSlug: "nope" } })).status, 404);
  assert.equal((await call("POST", "/api/learning/premium/checkout", { token: l.token, body: { courseSlug: COURSE }, origin: "https://evil.example" })).status, 403);
  const c = await checkout(l.token); pp.approve(c.orderId); assert.equal((await verify(l.token, c.reference)).data.purchase.access, "active");
  const again = await call("POST", "/api/learning/premium/checkout", { token: l.token, body: { courseSlug: COURSE } });
  assert.equal(again.status, 409); assert.equal(again.data.code, "already_owned");
});

await test("a redirect is not proof: verifying before PayPal approves grants nothing", async () => {
  const l = await signup(); const c = await checkout(l.token);
  const v = await verify(l.token, c.reference);
  assert.equal(v.status, 200); assert.equal(v.data.purchase.access, "pending"); assert.equal(v.data.purchase.status, "pending");
  assert.equal(entitlements().length, 0);
});

await test("return-page verification: PayPal approved → server captures → activates once, idempotently", async () => {
  const l = await signup(); const c = await checkout(l.token); pp.approve(c.orderId);
  const v = await verify(l.token, c.reference);
  assert.equal(v.data.purchase.access, "active"); assert.equal(v.data.purchase.status, "completed");
  assert.equal(v.data.purchase.learnerName, l.name);
  assert.equal(v.data.purchase.learnerRef, l.ref);
  assert.equal(v.data.purchase.courseTitle, PREMIUM_COURSES[0]!.title);
  assert.equal(v.data.purchase.paypalCaptureId, `CAP-${c.orderId}`);
  assert.ok(v.data.purchase.paidAt, "receipt date must come from the verified capture completion");
  const p = purchase(c.reference);
  assert.equal(p.status, "completed"); assert.equal(p.activation_status, "active"); assert.equal(p.paypal_capture_id, `CAP-${c.orderId}`); assert.equal(p.paypal_fee_cents, 50);
  assert.ok(p.completed_at && p.activated_at);
  assert.equal(entitlements().length, 1);
  await verify(l.token, c.reference); await verify(l.token, c.reference);
  assert.equal(entitlements().length, 1, "no duplicate entitlement");
  assert.equal(events().filter((e) => e.action === "activate").length, 1, "one activation event");
  assert.equal(pp.calls.filter((x) => x.url.endsWith("/capture")).length, 1, "captured exactly once");
  const me = await call("GET", "/api/learning/premium/me", { token: l.token });
  assert.deepEqual(me.data.owned.map((o: any) => o.courseSlug), [COURSE]);
  assert.equal(me.data.purchases[0].reference, c.reference);
  assert.equal(me.data.purchases[0].learnerName, l.name);
  assert.equal(me.data.purchases[0].learnerRef, l.ref);
  assert.equal(me.data.purchases[0].access, "active");
});

await test("Command Centre can search Premium payments by learner name and see learner identity in detail", async () => {
  await seedAdminSession();
  const l = await signup("Receipt Search Learner");
  const c = await checkout(l.token);
  pp.approve(c.orderId);
  assert.equal((await verify(l.token, c.reference)).data.purchase.access, "active");

  const list = await call("GET", `/api/admin/learning/premium/purchases?q=${encodeURIComponent(l.name)}`, { token: ADMIN });
  assert.equal(list.status, 200, JSON.stringify(list.data));
  assert.equal(list.data.purchases.length, 1);
  assert.equal(list.data.purchases[0].learner_name, l.name);
  assert.equal(list.data.purchases[0].learner_ref, l.ref);

  const detail = await call("GET", `/api/admin/learning/premium/purchases/${c.reference}`, { token: ADMIN });
  assert.equal(detail.status, 200, JSON.stringify(detail.data));
  assert.equal(detail.data.learnerName, l.name);
  assert.equal(detail.data.learnerRef, l.ref);
});

await test("another learner cannot verify or read someone else's purchase", async () => {
  const a = await signup("Alice A"); const b = await signup("Bob B");
  const c = await checkout(a.token); pp.approve(c.orderId);
  assert.equal((await verify(b.token, c.reference)).status, 404);
  assert.equal(entitlements().length, 0);
  assert.equal((await verify(a.token, "BZP-BADBADBAD")).status, 404);
});

await test("webhook path: signed APPROVED event captures and activates; duplicates are no-ops", async () => {
  const l = await signup(); const c = await checkout(l.token); pp.approve(c.orderId);
  const first = await hook("EV-1", "CHECKOUT.ORDER.APPROVED", c.orderId);
  assert.equal(first.status, 200); assert.equal(purchase(c.reference).status, "completed"); assert.equal(entitlements().length, 1);
  const dup = await hook("EV-1", "CHECKOUT.ORDER.APPROVED", c.orderId);
  assert.equal(dup.status, 200); assert.equal(entitlements().length, 1);
  const done = await hook("EV-2", "PAYMENT.CAPTURE.COMPLETED", c.orderId, { custom_id: c.reference });
  assert.equal(done.status, 200); assert.equal(entitlements().length, 1); assert.equal(events().length, 1);
  const rows = env.DB.raw.prepare("SELECT processed_at FROM learning_premium_events").all() as any[];
  assert.equal(rows.length, 2); assert.ok(rows.every((r) => r.processed_at));
});

await test("Premium webhook claims reject concurrent duplicates and recover expired claims", async () => {
  const l = await signup();
  const c = await checkout(l.token);
  pp.approve(c.orderId);
  const now = Math.floor(Date.now() / 1000);
  env.DB.raw.prepare(
    `INSERT INTO learning_premium_events
      (event_id, event_type, order_id, received_at, attempts, processing_token, processing_until)
     VALUES (?, ?, ?, ?, 1, ?, ?)`,
  ).run("EV-CLAIM-LEASE", "CHECKOUT.ORDER.APPROVED", c.orderId, now, "worker-already-processing", now + 120);

  const lookupsBefore = pp.calls.filter((entry) => entry.method === "GET" && entry.url.includes("/v2/checkout/orders/")).length;
  const duplicate = await hook("EV-CLAIM-LEASE", "CHECKOUT.ORDER.APPROVED", c.orderId);
  assert.equal(duplicate.status, 503, "an active claim asks PayPal to retry instead of acknowledging an event that could still be abandoned");
  assert.equal(pp.calls.filter((entry) => entry.method === "GET" && entry.url.includes("/v2/checkout/orders/")).length, lookupsBefore,
    "a second worker does not call PayPal while another worker owns the unexpired claim");
  const held = env.DB.raw.prepare("SELECT processed_at, attempts, processing_token FROM learning_premium_events WHERE event_id = ?")
    .get("EV-CLAIM-LEASE") as any;
  assert.equal(held.processed_at, null);
  assert.equal(held.attempts, 1);
  assert.equal(held.processing_token, "worker-already-processing");

  env.DB.raw.prepare("UPDATE learning_premium_events SET processing_until = ? WHERE event_id = ?")
    .run(now - 1, "EV-CLAIM-LEASE");
  const recovered = await hook("EV-CLAIM-LEASE", "CHECKOUT.ORDER.APPROVED", c.orderId);
  assert.equal(recovered.status, 200);
  assert.equal(purchase(c.reference).activation_status, "active");
  const completed = env.DB.raw.prepare("SELECT processed_at, attempts, processing_token, processing_until FROM learning_premium_events WHERE event_id = ?")
    .get("EV-CLAIM-LEASE") as any;
  assert.ok(completed.processed_at);
  assert.equal(completed.attempts, 2);
  assert.equal(completed.processing_token, null);
  assert.equal(completed.processing_until, null);
});

await test("expired Premium purchase reconciliation leases are reclaimed", async () => {
  const learner = await signup();
  const c = await checkout(learner.token);
  pp.approve(c.orderId);
  const now = Math.floor(Date.now() / 1000);
  env.DB.raw.prepare(
    "UPDATE learning_purchases SET reconciliation_token = ?, reconciliation_until = ? WHERE id = ?",
  ).run("crashed-worker", now - 1, c.id);

  const result = await verify(learner.token, c.reference);
  assert.equal(result.status, 200);
  assert.equal(purchase(c.reference).activation_status, "active");
  assert.equal(purchase(c.reference).reconciliation_token, null);
  assert.equal(purchase(c.reference).reconciliation_until, null);
});

await test("different PayPal event IDs for one order serialize on the purchase and retry safely", async () => {
  const learner = await signup();
  const c = await checkout(learner.token);
  pp.approve(c.orderId);
  let markStarted!: () => void;
  let releaseLookup!: () => void;
  const started = new Promise<void>((resolve) => { markStarted = resolve; });
  const wait = new Promise<void>((resolve) => { releaseLookup = resolve; });
  pp.orderLookupGate = { started: markStarted, wait };

  const firstPromise = hook("EV-PURCHASE-LOCK-A", "CHECKOUT.ORDER.APPROVED", c.orderId);
  await started;
  const competing = await hook("EV-PURCHASE-LOCK-B", "PAYMENT.CAPTURE.COMPLETED", c.orderId);
  assert.equal(competing.status, 503, "a different event ID must not start a second reconciliation for the same order");
  const held = env.DB.raw.prepare(
    "SELECT processed_at, processing_token, last_error FROM learning_premium_events WHERE event_id = ?",
  ).get("EV-PURCHASE-LOCK-B") as any;
  assert.equal(held.processed_at, null);
  assert.equal(held.processing_token, null, "the failed competing event claim is released for PayPal retry");
  assert.match(held.last_error, /already being checked/i);

  releaseLookup();
  assert.equal((await firstPromise).status, 200);
  assert.equal(purchase(c.reference).activation_status, "active");
  assert.equal((await hook("EV-PURCHASE-LOCK-B", "PAYMENT.CAPTURE.COMPLETED", c.orderId)).status, 200);
  assert.ok((env.DB.raw.prepare("SELECT processed_at FROM learning_premium_events WHERE event_id = ?")
    .get("EV-PURCHASE-LOCK-B") as any).processed_at);
});

await test("Premium webhook failure releases its claim for immediate PayPal retry", async () => {
  const l = await signup();
  const c = await checkout(l.token);
  pp.approve(c.orderId);
  pp.failOrderLookup = true;
  const failed = await hook("EV-CLAIM-RETRY", "CHECKOUT.ORDER.APPROVED", c.orderId);
  assert.equal(failed.status, 502);
  const released = env.DB.raw.prepare("SELECT processed_at, processing_token, processing_until, last_error FROM learning_premium_events WHERE event_id = ?")
    .get("EV-CLAIM-RETRY") as any;
  assert.equal(released.processed_at, null);
  assert.equal(released.processing_token, null);
  assert.equal(released.processing_until, null);
  assert.ok(released.last_error);

  pp.failOrderLookup = false;
  const retried = await hook("EV-CLAIM-RETRY", "CHECKOUT.ORDER.APPROVED", c.orderId);
  assert.equal(retried.status, 200);
  assert.equal(purchase(c.reference).activation_status, "active");
  const done = env.DB.raw.prepare("SELECT processed_at, attempts, processing_token FROM learning_premium_events WHERE event_id = ?")
    .get("EV-CLAIM-RETRY") as any;
  assert.ok(done.processed_at);
  assert.equal(done.attempts, 2);
  assert.equal(done.processing_token, null);
});

await test("webhook security: unsigned and badly signed calls change nothing", async () => {
  const l = await signup(); const c = await checkout(l.token); pp.approve(c.orderId);
  assert.equal((await call("POST", "/api/learning/paypal/webhook", { origin: null, body: { id: "E1", event_type: "PAYMENT.CAPTURE.COMPLETED", resource: { custom_id: c.reference } } })).status, 401, "no signature headers");
  pp.sigValid = false;
  assert.equal((await hook("E2", "PAYMENT.CAPTURE.COMPLETED", c.orderId, { custom_id: c.reference })).status, 401, "PayPal rejects the signature");
  assert.equal(purchase(c.reference).status, "pending"); assert.equal(entitlements().length, 0);
});

await test("verified Premium refund webhooks continue after checkout switches are disabled", async () => {
  const l = await signup(); const c = await checkout(l.token); pp.approve(c.orderId);
  assert.equal((await verify(l.token, c.reference)).status, 200);
  env.LEARNING_PREMIUM_ENABLED = "0";
  env.LEARNING_CONTRIBUTIONS_ENABLED = "0";
  pp.refund(c.orderId, "5.00", true);
  const result = await hook("EV-FLAGS-OFF", "PAYMENT.CAPTURE.REFUNDED", c.orderId);
  assert.equal(result.status, 200, "checkout feature flags do not block a signed, existing purchase event");
  assert.equal(purchase(c.reference).status, "refunded");
  assert.equal(purchase(c.reference).activation_status, "revoked");
  assert.equal(entitlements()[0].status, "revoked");
  assert.equal((await call("POST", "/api/learning/premium/checkout", { token: l.token, body: { courseSlug: COURSE } })).status, 503,
    "disabled feature flags still prevent new checkout");
});

await test("contribution APPROVED webhook does not capture or mutate a pending contribution when disabled", async () => {
  env.LEARNING_CONTRIBUTIONS_ENABLED = "1";
  const contribution = await createContribution();
  pp.approve(contribution.paypal_order_id);
  const captureCallsBefore = pp.calls.filter((call) => call.url.endsWith("/capture")).length;
  env.LEARNING_CONTRIBUTIONS_ENABLED = "0";

  const result = await hook("EV-CONTRIB-APPROVED-OFF", "CHECKOUT.ORDER.APPROVED", contribution.paypal_order_id);
  const after = env.DB.raw.prepare("SELECT status, updated_at FROM learning_contributions WHERE id = ?")
    .get(contribution.id) as { status: string; updated_at: number };
  assert.equal(result.status, 200);
  assert.equal(after.status, "created");
  assert.equal(after.updated_at, contribution.updated_at);
  assert.equal(pp.orders.get(contribution.paypal_order_id)?.capture, undefined, "the approved order is never captured");
  assert.equal(pp.calls.filter((call) => call.url.endsWith("/capture")).length, captureCallsBefore);
  assert.equal((env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_webhook_events").get() as any).n, 0,
    "disabled contribution events are not persisted for idempotency");
});

await test("contribution COMPLETED webhook does not mutate an existing contribution when disabled", async () => {
  env.LEARNING_CONTRIBUTIONS_ENABLED = "1";
  const contribution = await createContribution();
  env.LEARNING_CONTRIBUTIONS_ENABLED = "0";

  const result = await hook("EV-CONTRIB-COMPLETED-OFF", "PAYMENT.CAPTURE.COMPLETED", contribution.paypal_order_id, {
    custom_id: contribution.id,
    amount: { value: "5.00", currency_code: "USD" },
  });
  const after = env.DB.raw.prepare("SELECT status, completed_at, updated_at FROM learning_contributions WHERE id = ?")
    .get(contribution.id) as { status: string; completed_at: number | null; updated_at: number };
  assert.equal(result.status, 200);
  assert.equal(after.status, "created");
  assert.equal(after.completed_at, null);
  assert.equal(after.updated_at, contribution.updated_at);
  assert.equal((env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_webhook_events").get() as any).n, 0);
});

await test("contribution REFUNDED webhook does not mutate an existing completed contribution when disabled", async () => {
  env.LEARNING_CONTRIBUTIONS_ENABLED = "1";
  const contribution = await createContribution();
  pp.approve(contribution.paypal_order_id);
  assert.equal((await hook("EV-CONTRIB-APPROVED-ON", "CHECKOUT.ORDER.APPROVED", contribution.paypal_order_id)).status, 200);
  assert.equal((await hook("EV-CONTRIB-COMPLETED-ON", "PAYMENT.CAPTURE.COMPLETED", contribution.paypal_order_id, {
    custom_id: contribution.id,
    amount: { value: "5.00", currency_code: "USD" },
  })).status, 200);
  const before = env.DB.raw.prepare("SELECT status, updated_at FROM learning_contributions WHERE id = ?")
    .get(contribution.id) as { status: string; updated_at: number };
  assert.equal(before.status, "completed");

  env.LEARNING_CONTRIBUTIONS_ENABLED = "0";
  pp.refund(contribution.paypal_order_id, "5.00", true);
  const result = await hook("EV-CONTRIB-REFUNDED-OFF", "PAYMENT.CAPTURE.REFUNDED", contribution.paypal_order_id);
  const after = env.DB.raw.prepare("SELECT status, updated_at FROM learning_contributions WHERE id = ?")
    .get(contribution.id) as { status: string; updated_at: number };
  assert.equal(result.status, 200);
  assert.equal(after.status, "completed");
  assert.equal(after.updated_at, before.updated_at);
  assert.equal((env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_webhook_events").get() as any).n, 2,
    "only the earlier enabled APPROVED and COMPLETED events were recorded");
});

await test("a forged-but-signed claim of payment cannot grant access: PayPal's own order state decides", async () => {
  const l = await signup(); const c = await checkout(l.token); // buyer never approved: order is CREATED
  const r = await hook("EV-F", "PAYMENT.CAPTURE.COMPLETED", c.orderId, { custom_id: c.reference, amount: { value: "5.00", currency_code: "USD" }, status: "COMPLETED" });
  assert.equal(r.status, 200);
  assert.equal(purchase(c.reference).status, "pending"); assert.equal(entitlements().length, 0);
});

await test("wrong amount or currency captured: held for review, no access", async () => {
  for (const override of [{ value: "1.00" }, { currency: "ZAR" }]) {
    env = makeEnv(PP); pp = new FakePayPal(); globalThis.fetch = pp.fetch as typeof fetch;
    for (const c of PREMIUM_COURSES.slice(0, 2)) await publishFixtureRelease(c.slug);
    const l = await signup(); const c = await checkout(l.token); pp.approve(c.orderId); pp.captureOverride = override;
    const v = await verify(l.token, c.reference);
    assert.equal(v.data.purchase.access, "none");
    const p = purchase(c.reference); assert.equal(p.status, "review"); assert.equal(p.note, "amount_mismatch");
    assert.equal(entitlements().length, 0);
    assert.ok(env.DB.raw.prepare("SELECT 1 FROM learning_audit WHERE action = 'purchase_amount_mismatch'").get());
  }
});

await test("order whose custom_id is not our reference is never activated (account mismatch)", async () => {
  const l = await signup(); pp.customIdOverride = "BZP-AAAA-BBBB-CCCC";
  const c = await checkout(l.token); pp.approve(c.orderId);
  await verify(l.token, c.reference);
  assert.equal(purchase(c.reference).status, "review"); assert.equal(purchase(c.reference).note, "reference_mismatch");
  assert.equal(entitlements().length, 0);
});

await test("verified full refund revokes access even when PayPal custom_id mismatches", async () => {
  const l = await signup(); const c = await checkout(l.token); pp.approve(c.orderId);
  assert.equal((await verify(l.token, c.reference)).data.purchase.access, "active");
  // The stored PayPal order ID remains the identity for this purchase, but PayPal now
  // reports an inconsistent custom_id. A confirmed full refund must still remove access.
  pp.orders.get(c.orderId)!.customId = "BZP-OTHER-REFERENCE";
  pp.refund(c.orderId, "5.00", true);
  assert.equal((await verify(l.token, c.reference)).status, 200);
  const row = purchase(c.reference);
  assert.equal(row.status, "review", "reference mismatch remains visible for manual investigation");
  assert.equal(row.note, "payment_refunded_reference_mismatch");
  assert.equal(row.refunded_cents, 500, "exact capture refund is included in the refund ledger");
  assert.equal(row.activation_status, "revoked");
  assert.equal(entitlements()[0].status, "revoked", "a confirmed full refund must not leave paid access active");
  assert.ok(env.DB.raw.prepare("SELECT 1 FROM learning_audit WHERE action = 'purchase_refunded_reference_mismatch' AND target = ?").get(c.reference));
});

await test("declined card: failed, no access, buyer can try again", async () => {
  const l = await signup(); const c = await checkout(l.token); pp.approve(c.orderId); pp.captureDeclines = true;
  const v = await verify(l.token, c.reference);
  assert.equal(v.data.purchase.status, "failed"); assert.equal(v.data.purchase.access, "failed"); assert.equal(entitlements().length, 0);
  pp.captureDeclines = false;
  const retry = await checkout(l.token); pp.approve(retry.orderId);
  assert.equal((await verify(l.token, retry.reference)).data.purchase.access, "active");
});

await test("pending capture (e.g. eCheck/review): no access until PayPal says COMPLETED", async () => {
  const l = await signup(); const c = await checkout(l.token); pp.approve(c.orderId); pp.captureOverride = { status: "PENDING" };
  const v = await verify(l.token, c.reference);
  assert.equal(v.data.purchase.access, "pending"); assert.equal(entitlements().length, 0);
  pp.orders.get(c.orderId)!.capture!.status = "COMPLETED";
  assert.equal((await verify(l.token, c.reference)).data.purchase.access, "active");
});

await test("paid but activation failed: recorded, event stays retryable, recovered by redelivery and by cron", async () => {
  const l = await signup(); const c = await checkout(l.token); pp.approve(c.orderId);
  env.DB.raw.exec("ALTER TABLE learning_entitlements RENAME TO learning_entitlements_hidden"); // simulate a database failure at activation time
  const r = await hook("EV-A", "CHECKOUT.ORDER.APPROVED", c.orderId);
  assert.equal(r.status, 500, "PayPal is told to retry");
  let p = purchase(c.reference);
  assert.equal(p.status, "completed", "the money is recorded even though access failed");
  assert.equal(p.activation_status, "failed"); assert.ok(p.activation_error);
  assert.equal((env.DB.raw.prepare("SELECT processed_at FROM learning_premium_events WHERE event_id = 'EV-A'").get() as any).processed_at, null, "event not marked processed");
  env.DB.raw.exec("ALTER TABLE learning_entitlements_hidden RENAME TO learning_entitlements"); // database recovers
  const pending = await verify(l.token, c.reference); // the paid-but-not-active state is explained to the learner
  assert.equal(pending.data.purchase.status, "completed");
  assert.equal(pending.data.purchase.access, "active", "the learner's own return-page check retries activation");
  const redo = await hook("EV-A", "CHECKOUT.ORDER.APPROVED", c.orderId);
  assert.equal(redo.status, 200);
  p = purchase(c.reference); assert.equal(p.activation_status, "active"); assert.equal(entitlements().length, 1);
  assert.ok((env.DB.raw.prepare("SELECT processed_at, attempts FROM learning_premium_events WHERE event_id = 'EV-A'").get() as any).processed_at);

  // Same failure, recovered by the cron instead of a redelivery.
  const l2 = await signup("Second Learner"); const c2 = await checkout(l2.token, COURSE); pp.approve(c2.orderId);
  env.DB.raw.exec("ALTER TABLE learning_entitlements RENAME TO learning_entitlements_hidden");
  await verify(l2.token, c2.reference);
  assert.equal(purchase(c2.reference).activation_status, "failed");
  env.DB.raw.exec("ALTER TABLE learning_entitlements_hidden RENAME TO learning_entitlements");
  env.DB.raw.prepare("UPDATE learning_purchases SET last_checked_at = 0").run();
  const tick = await reconcileOutstandingPurchases(env);
  assert.equal(tick.checked, 1);
  assert.equal(purchase(c2.reference).activation_status, "active");
});

await test("PayPal unreachable during a webhook: 502 so PayPal redelivers, and the event is not lost", async () => {
  const l = await signup(); const c = await checkout(l.token); pp.approve(c.orderId); pp.failOrderLookup = true;
  assert.equal((await hook("EV-L", "CHECKOUT.ORDER.APPROVED", c.orderId)).status, 502);
  assert.equal((env.DB.raw.prepare("SELECT processed_at FROM learning_premium_events WHERE event_id = 'EV-L'").get() as any).processed_at, null);
  assert.equal(purchase(c.reference).reconciliation_token, null, "a failed PayPal lookup releases the purchase lease immediately");
  assert.equal(purchase(c.reference).reconciliation_until, null);
  pp.failOrderLookup = false;
  assert.equal((await hook("EV-L", "CHECKOUT.ORDER.APPROVED", c.orderId)).status, 200);
  assert.equal(entitlements().length, 1);
});

await test("legacy duplicate payment is held for refund without disturbing the first entitlement", async () => {
  const l = await signup(); const a = await checkout(l.token);
  pp.approve(a.orderId);
  await verify(l.token, a.reference);
  const b = seedLegacyCompletedPurchase(purchase(a.reference).learner_id, COURSE, "refund-duplicate");
  await verify(l.token, b.reference);
  assert.equal(purchase(a.reference).activation_status, "active");
  assert.equal(purchase(b.reference).status, "review"); assert.equal(purchase(b.reference).note, "duplicate_payment");
  assert.equal(entitlements().length, 1);
  pp.refund(b.orderId, "5.00", true);
  await hook("EV-R", "PAYMENT.CAPTURE.REFUNDED", b.orderId);
  assert.equal(purchase(b.reference).status, "refunded");
  assert.equal(entitlements()[0].status, "active", "refunding the duplicate must not revoke the first purchase's access");
});

await test("full refund revokes access but preserves an already-earned certificate", async () => {
  const l = await signup(); const c = await checkout(l.token); pp.approve(c.orderId); await verify(l.token, c.reference);
  const learnerId = purchase(c.reference).learner_id;
  const certId = "BZL-FULL-REFUND-TEST-1234";
  env.DB.raw.prepare(
    `INSERT INTO learning_certificates
      (id, certificate_id, learner_id, course_slug, attempt_id, learner_name, course_title, score_percent, pass_mark, issued_at, certificate_source)
     VALUES ('CERT-REFUND', ?, ?, ?, 'premium:00000000-0000-4000-8000-000000000002', 'Thandi Nkosi', 'Premium Test Course', 90, 70, ?, 'premium')`,
  ).run(certId, learnerId, COURSE, Math.floor(Date.now() / 1000));
  pp.refund(c.orderId, "5.00", true);
  // A failed audit write must roll back the purchase update and keep access intact.
  env.DB.raw.exec("CREATE TRIGGER fail_purchase_refund_audit BEFORE INSERT ON learning_audit WHEN NEW.action = 'purchase_refunded' BEGIN SELECT RAISE(ABORT, 'forced refund audit failure'); END");
  assert.equal((await hook("EV-REF-AUDIT-FAIL", "PAYMENT.CAPTURE.REFUNDED", c.orderId)).status, 500);
  assert.equal(purchase(c.reference).status, "completed");
  assert.equal(entitlements()[0].status, "active");
  assert.equal(events().filter((e) => e.action === "revoke").length, 0);
  env.DB.raw.exec("DROP TRIGGER fail_purchase_refund_audit");
  // A failed entitlement-history write must roll back both the entitlement and purchase transition.
  env.DB.raw.exec("CREATE TRIGGER fail_purchase_revoke_event BEFORE INSERT ON learning_entitlement_events WHEN NEW.action = 'revoke' BEGIN SELECT RAISE(ABORT, 'forced entitlement event failure'); END");
  assert.equal((await hook("EV-REF-EVENT-FAIL", "PAYMENT.CAPTURE.REFUNDED", c.orderId)).status, 500);
  assert.equal(purchase(c.reference).status, "completed");
  assert.equal(entitlements()[0].status, "active");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_audit WHERE action = 'purchase_refunded' AND target = ?").get(c.reference).n, 0);
  env.DB.raw.exec("DROP TRIGGER fail_purchase_revoke_event");
  assert.equal((await hook("EV-REF", "PAYMENT.CAPTURE.REFUNDED", c.orderId)).status, 200);
  const p = purchase(c.reference);
  assert.equal(p.status, "refunded"); assert.equal(p.refunded_cents, 500); assert.equal(p.activation_status, "revoked"); assert.ok(p.refunded_at);
  assert.equal(entitlements()[0].status, "revoked");
  assert.equal(entitlements()[0].revoke_source, "refund");
  const cert = env.DB.raw.prepare("SELECT revoked_at FROM learning_certificates WHERE certificate_id = ?").get(certId) as any;
  assert.equal(cert.revoked_at, null, "a completed refund removes course access, not an already-earned certificate");
  assert.ok(events().some((e) => e.action === "revoke"));
  await hook("EV-LATE", "PAYMENT.CAPTURE.COMPLETED", c.orderId, { custom_id: c.reference });
  await verify(l.token, c.reference);
  assert.equal(entitlements()[0].status, "revoked");
  assert.equal(((await call("GET", "/api/learning/premium/me", { token: l.token })).data.owned).length, 0);
});

await test("PayPal capture reversal removes access, is reported separately, and leaves an earned certificate valid", async () => {
  const l = await signup(); const c = await checkout(l.token); pp.approve(c.orderId); await verify(l.token, c.reference);
  const learnerId = purchase(c.reference).learner_id;
  const certId = "BZL-REVERSAL-TEST-1234";
  env.DB.raw.prepare(
    `INSERT INTO learning_certificates
      (id, certificate_id, learner_id, course_slug, attempt_id, learner_name, course_title, score_percent, pass_mark, issued_at, certificate_source)
     VALUES ('CERT-REV', ?, ?, ?, 'premium:00000000-0000-4000-8000-000000000001', 'Thandi Nkosi', 'Premium Test Course', 90, 70, ?, 'premium')`,
  ).run(certId, learnerId, COURSE, Math.floor(Date.now() / 1000));
  pp.reverse(c.orderId);
  assert.equal((await hook("EV-REV", "PAYMENT.CAPTURE.REVERSED", c.orderId)).status, 200);
  const p = purchase(c.reference);
  assert.equal(p.status, "completed", "the captured payment remains recorded as gross captured");
  assert.equal(p.note, "payment_reversed");
  assert.equal(p.reversed_cents, 500); assert.ok(p.reversed_at);
  assert.equal(p.activation_status, "revoked");
  assert.equal(entitlements()[0].status, "revoked");
  assert.equal(entitlements()[0].revoke_source, "reversal");
  assert.ok(events().some((e) => e.action === "revoke" && /reversal/i.test(e.reason)));
  const cert = env.DB.raw.prepare("SELECT revoked_at, certificate_source FROM learning_certificates WHERE certificate_id = ?").get(certId) as any;
  assert.equal(cert.revoked_at, null, "payment reversal does not erase an earned academic achievement");
  assert.equal(cert.certificate_source, "premium");
  const status = await verify(l.token, c.reference);
  assert.equal(status.data.purchase.access, "none");
  assert.equal(((await call("GET", "/api/learning/premium/me", { token: l.token })).data.owned).length, 0);
  await hook("EV-REV-DUP", "PAYMENT.CAPTURE.REVERSED", c.orderId);
  assert.equal(events().filter((e) => e.action === "revoke").length, 1, "duplicate reversal is idempotent");
});

await test("partial refund: recorded and flagged, access kept for a human decision", async () => {
  const l = await signup(); const c = await checkout(l.token); pp.approve(c.orderId); await verify(l.token, c.reference);
  pp.refund(c.orderId, "2.00", false);
  await hook("EV-P", "PAYMENT.CAPTURE.REFUNDED", c.orderId);
  const p = purchase(c.reference);
  assert.equal(p.status, "partially_refunded"); assert.equal(p.refunded_cents, 200); assert.equal(p.note, "partial_refund");
  assert.equal(entitlements()[0].status, "active");
  const learnerView = await verify(l.token, c.reference);
  assert.equal(learnerView.data.purchase.status, "partially_refunded");
  assert.equal(learnerView.data.purchase.refundedCents, 200);
  assert.equal(learnerView.data.purchase.refundAmountKnown, true);
  assert.match(learnerView.data.purchase.message, /partial refund/i);
});

await test("over-capture refund totals are quarantined instead of over-crediting the refund ledger", async () => {
  const l = await signup(); const c = await checkout(l.token); pp.approve(c.orderId);
  await verify(l.token, c.reference);
  const order = pp.orders.get(c.orderId)!;
  order.capture!.status = "PARTIALLY_REFUNDED";
  order.refunds.push({ value: "3.00", status: "COMPLETED" });
  order.refunds.push({ value: "3.00", status: "COMPLETED" });
  const result = await verify(l.token, c.reference);
  const p = purchase(c.reference);
  assert.equal(result.data.purchase.status, "review");
  assert.equal(result.data.purchase.refundAmountKnown, false);
  assert.match(result.data.purchase.message, /refund details need a manual check/i);
  assert.equal(p.status, "review");
  assert.equal(p.note, "refund_amount_unknown");
  assert.equal(p.refunded_cents, 0, "uncertain totals must not be booked as a confirmed refund");
  assert.equal(p.activation_status, "active", "uncertain partial-refund data must not automatically revoke course access");
  assert.equal(entitlements()[0].status, "active");
});

await test("REFUNDED capture with malformed refund details revokes access but keeps refund value uncredited", async () => {
  const l = await signup(); const c = await checkout(l.token); pp.approve(c.orderId);
  await verify(l.token, c.reference);
  const order = pp.orders.get(c.orderId)!;
  order.capture!.status = "REFUNDED";
  order.refunds.push({ value: "bad", status: "COMPLETED" });
  const result = await verify(l.token, c.reference);
  const p = purchase(c.reference);
  assert.equal(result.data.purchase.status, "review");
  assert.equal(result.data.purchase.refundAmountKnown, false);
  assert.equal(p.status, "review");
  assert.equal(p.note, "payment_refunded_amount_unknown");
  assert.equal(p.refunded_cents, 0);
  assert.equal(p.activation_status, "revoked");
  assert.equal(entitlements()[0].status, "revoked");
});

await test("partial refund amount confidence recovers when PayPal later supplies the exact amount", async () => {
  const l = await signup(); const c = await checkout(l.token); pp.approve(c.orderId); await verify(l.token, c.reference);
  const order = pp.orders.get(c.orderId)!;
  order.capture!.status = "PARTIALLY_REFUNDED";
  const uncertain = await verify(l.token, c.reference);
  assert.equal(uncertain.data.purchase.refundAmountKnown, false);
  assert.equal(purchase(c.reference).note, "refund_amount_unknown");
  order.refunds.push({ value: "0.01", status: "COMPLETED" });
  const confirmed = await verify(l.token, c.reference);
  assert.equal(confirmed.data.purchase.refundAmountKnown, true);
  assert.equal(confirmed.data.purchase.refundedCents, 1);
  assert.equal(purchase(c.reference).note, "partial_refund");
});

await test("learner deleted before activation: failure is recorded, nothing is granted to a ghost", async () => {
  const l = await signup(); const c = await checkout(l.token); pp.approve(c.orderId);
  env.DB.raw.prepare("DELETE FROM learning_learners").run();
  assert.equal((await verify(l.token, c.reference)).status, 401, "the deleted learner's token no longer works");
  env.DB.raw.prepare("UPDATE learning_purchases SET created_at = created_at - 1800").run();
  await reconcileOutstandingPurchases(env);
  const p = purchase(c.reference);
  assert.equal(p.status, "completed"); assert.equal(p.activation_status, "failed"); assert.match(p.activation_error, /learner_missing/);
  assert.equal(entitlements().length, 0);
});

await test("deleting a learner session keeps the financial record (unlinked) and removes access", async () => {
  const l = await signup(); const c = await checkout(l.token); pp.approve(c.orderId); await verify(l.token, c.reference);
  const del = await call("DELETE", "/api/learning/me", { token: l.token, body: { confirm: true } });
  assert.equal(del.status, 200);
  const p = purchase(c.reference);
  assert.equal(p.learner_id, null); assert.equal(p.amount_cents, 500); assert.equal(p.status, "completed"); assert.equal(p.activation_status, "revoked");
  assert.equal(entitlements().length, 0);
  assert.ok(events().every((e) => e.learner_id === null));
});

await test("unknown orders and unrelated event types are acknowledged without effect; contributions keep working", async () => {
  const eventCount = (env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_webhook_events").get() as any).n;
  assert.equal((await hook("EV-U", "PAYMENT.CAPTURE.COMPLETED", "NOT-OURS")).status, 200,
    "an unknown verified event is acknowledged while contributions are disabled");
  assert.equal((env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_webhook_events").get() as any).n, eventCount,
    "unknown events are not persisted when contributions are disabled");
  env = makeEnv({ ...PP, LEARNING_CONTRIBUTIONS_ENABLED: "1" });
  for (const c of PREMIUM_COURSES.slice(0, 2)) await publishFixtureRelease(c.slug);
  const u = await hook("EV-U2", "PAYMENT.CAPTURE.COMPLETED", "NOT-OURS");
  assert.equal(u.status, 200);
  const l = await signup(); const c = await checkout(l.token);
  assert.equal((await hook("EV-O", "BILLING.SUBSCRIPTION.CREATED", c.orderId)).status, 200);
  assert.equal(entitlements().length, 0);
  // an existing-style contribution still goes through the original path
  const contrib = await call("POST", "/api/learning/contributions/public", { body: { amountCents: 500 } });
  assert.equal(contrib.status, 201);
  pp.approve("PP-ORDER-2");
  const cid = (env.DB.raw.prepare("SELECT id, paypal_order_id FROM learning_contributions").get() as any);
  assert.equal((await hook("EV-C", "PAYMENT.CAPTURE.COMPLETED", cid.paypal_order_id, { custom_id: cid.id, amount: { value: "5.00", currency_code: "USD" } })).status, 200);
  assert.equal((env.DB.raw.prepare("SELECT status FROM learning_contributions").get() as any).status, "completed");
  assert.equal((env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_purchases").get() as any).n, 1, "contribution did not become a purchase");
});

await test("learner return and cron safely defer while another worker owns purchase reconciliation", async () => {
  const learner = await signup();
  const c = await checkout(learner.token);
  const now = Math.floor(Date.now() / 1000);
  env.DB.raw.prepare(
    "UPDATE learning_purchases SET created_at = ?, last_checked_at = 0, reconciliation_token = ?, reconciliation_until = ? WHERE id = ?",
  ).run(now - 600, "worker-already-reconciling", now + 120, c.id);

  const returned = await verify(learner.token, c.reference);
  assert.equal(returned.status, 200, "the return page should show the last stored state instead of surfacing a transient lock");
  assert.equal(returned.data.purchase.status, "pending");
  const cron = await reconcileOutstandingPurchases(env);
  assert.equal(cron.checked, 0, "cron must skip a purchase owned by another reconciliation worker");
  const held = purchase(c.reference);
  assert.equal(held.reconciliation_token, "worker-already-reconciling");
  assert.equal(held.reconciliation_until, now + 120);
});

await test("cron holds an old purchase without a saved PayPal order ID for review", async () => {
  const learner = await signup();
  const c = await checkout(learner.token);
  const now = Math.floor(Date.now() / 1000);
  env.DB.raw.prepare("UPDATE learning_purchases SET paypal_order_id = NULL, created_at = ?, last_checked_at = 0 WHERE id = ?")
    .run(now - 7200, c.id);
  const result = await reconcileOutstandingPurchases(env);
  assert.equal(result.heldForReview, 1);
  assert.equal(result.checked, 0);
  assert.equal(purchase(c.reference).status, "review");
  assert.equal(purchase(c.reference).note, "create_outcome_unknown");
  const ordersBeforeRecovery = pp.orders.size;
  const second = await call("POST", "/api/learning/premium/checkout", { token: learner.token, body: { courseSlug: COURSE } });
  assert.equal(second.status, 201, "the uncertain purchase should recover through the original idempotency key");
  assert.equal(second.data.reference, c.reference, "recovery must reuse the original purchase row");
  assert.equal(pp.orders.size, ordersBeforeRecovery, "recovery must not create a second PayPal order");
  assert.equal(purchase(c.reference).paypal_order_id, c.orderId);
});
await test("cron re-verifies old PayPal orders before expiring never-approved checkouts", async () => {
  const l = await signup(); const staleLearner = await signup("Stale Checkout Learner");
  const paid = await checkout(l.token); const stale = await checkout(staleLearner.token);
  pp.approve(paid.orderId);
  const old = Math.floor(Date.now() / 1000) - 8 * 24 * 3600;
  env.DB.raw.prepare("UPDATE learning_purchases SET created_at = ? WHERE reference = ?").run(old, stale.reference);
  env.DB.raw.prepare("UPDATE learning_purchases SET created_at = ? WHERE reference = ?").run(Math.floor(Date.now() / 1000) - 1800, paid.reference);
  const r = await reconcileOutstandingPurchases(env);
  assert.equal(r.heldForReview, 0, "an order-backed purchase is never failed without checking PayPal first");
  assert.equal(r.checked, 2);
  assert.equal(purchase(paid.reference).activation_status, "active");
  assert.equal(purchase(stale.reference).status, "failed");
  assert.equal(purchase(stale.reference).note, "order_expired");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_purchases").get().n, 2);
});

await test("purchase rows carry the minimum: no payer name, email, address or card data columns exist", async () => {
  const cols = (env.DB.raw.prepare("PRAGMA table_info(learning_purchases)").all() as any[]).map((c) => c.name);
  for (const forbidden of ["payer_email", "payer_name", "email", "address", "card", "raw_payload"]) assert.ok(!cols.includes(forbidden), forbidden);
});

await test("documented PayPal PENDING + CHARGEBACK status_details revokes entitlement and blocks reactivation", async () => {
  const l = await signup();
  const c = await checkout(l.token);
  pp.approve(c.orderId);
  assert.equal((await call("POST", `/api/learning/premium/purchases/${c.reference}/verify`, { token: l.token })).status, 200);
  assert.equal(purchase(c.reference).activation_status, "active");

  // Simulate documented PayPal chargeback capture state: PENDING with status_details.reason = CHARGEBACK
  const order = pp.orders.get(c.orderId)!;
  order.capture!.status = "PENDING";
  (order.capture as any).reason = "CHARGEBACK";

  // Trigger actual reconciliation via signed PAYMENT.CAPTURE.REVERSED webhook
  assert.equal((await hook("EV-CB-1", "PAYMENT.CAPTURE.REVERSED", c.orderId)).status, 200);
  const pAfter = purchase(c.reference);
  assert.equal(pAfter.activation_status, "revoked");
  assert.equal(pAfter.note, "payment_reversed");
  assert.equal(pAfter.reversed_cents, 500);
  assert.equal((env.DB.raw.prepare("SELECT status FROM learning_entitlements WHERE purchase_id = ?").get(pAfter.id) as any).status, "revoked");

  // Repeated chargeback event is idempotent and keeps access revoked
  assert.equal((await hook("EV-CB-2", "PAYMENT.CAPTURE.REVERSED", c.orderId)).status, 200);
  assert.equal(purchase(c.reference).activation_status, "revoked");

  // Out-of-order PAYMENT.CAPTURE.COMPLETED after reversal cannot restore access
  assert.equal((await hook("EV-CB-3", "PAYMENT.CAPTURE.COMPLETED", c.orderId)).status, 200);
  assert.equal(purchase(c.reference).activation_status, "revoked");
  assert.equal((env.DB.raw.prepare("SELECT status FROM learning_entitlements WHERE purchase_id = ?").get(pAfter.id) as any).status, "revoked");
});

await test("activateFromPurchase refuses to grant or restore access for refunded or reversed purchases", async () => {
  const { activateFromPurchase } = await import("../src/learning/premium/entitlements.ts");
  const l = await signup();
  const c = await checkout(l.token);
  pp.approve(c.orderId);
  assert.equal((await call("POST", `/api/learning/premium/purchases/${c.reference}/verify`, { token: l.token })).status, 200);
  const pRow = purchase(c.reference);

  // Mark purchase as refunded in DB while passing a stale completed PurchaseRow
  env.DB.raw.prepare("UPDATE learning_purchases SET status = 'refunded', refunded_cents = 500, refunded_at = 12345, activation_status = 'revoked' WHERE id = ?").run(pRow.id);
  env.DB.raw.prepare("UPDATE learning_entitlements SET status = 'revoked', revoke_source = 'refund' WHERE purchase_id = ?").run(pRow.id);
  const resRefund = await activateFromPurchase(env, pRow, "test-race");
  assert.equal(resRefund, "blocked");
  assert.equal((env.DB.raw.prepare("SELECT status FROM learning_entitlements WHERE purchase_id = ?").get(pRow.id) as any).status, "revoked");

  // Mark purchase as reversed in DB while passing a stale completed PurchaseRow
  const c2 = await checkout(l.token, COURSE);
  pp.approve(c2.orderId);
  assert.equal((await call("POST", `/api/learning/premium/purchases/${c2.reference}/verify`, { token: l.token })).status, 200);
  const pRow2 = purchase(c2.reference);
  env.DB.raw.prepare("UPDATE learning_purchases SET note = 'payment_reversed', reversed_cents = 500, reversed_at = 12345, activation_status = 'revoked' WHERE id = ?").run(pRow2.id);
  env.DB.raw.prepare("UPDATE learning_entitlements SET status = 'revoked', revoke_source = 'reversal' WHERE purchase_id = ?").run(pRow2.id);
  const resRev = await activateFromPurchase(env, pRow2, "test-race");
  assert.equal(resRev, "blocked");
  assert.equal((env.DB.raw.prepare("SELECT status FROM learning_entitlements WHERE purchase_id = ?").get(pRow2.id) as any).status, "revoked");
});

await test("refund accounting flags currency mismatch, malformed amounts, and totals exceeding capture", async () => {
  const { normaliseOrder } = await import("../src/learning/premium/purchases.ts");
  const curMismatch = normaliseOrder({
    status: "COMPLETED",
    purchase_units: [{
      custom_id: "REF-1",
      payments: {
        captures: [{ id: "C1", status: "COMPLETED", amount: { value: "5.00", currency_code: "USD" } }],
        refunds: [{ status: "COMPLETED", amount: { value: "2.00", currency_code: "EUR" } }],
      },
    }],
  });
  assert.equal(curMismatch.refundAmountUnknown, true);

  const missingRefundCurrency = normaliseOrder({
    status: "COMPLETED",
    purchase_units: [{
      custom_id: "REF-1B",
      payments: {
        captures: [{ id: "C1B", status: "COMPLETED", amount: { value: "5.00", currency_code: "USD" } }],
        refunds: [{ status: "COMPLETED", amount: { value: "2.00" } }],
      },
    }],
  });
  assert.equal(missingRefundCurrency.refundAmountUnknown, true,
    "a refund without an explicit currency must not be treated as a confirmed USD refund");

  const malformed = normaliseOrder({
    status: "COMPLETED",
    purchase_units: [{
      custom_id: "REF-2",
      payments: {
        captures: [{ id: "C2", status: "COMPLETED", amount: { value: "5.00", currency_code: "USD" } }],
        refunds: [{ status: "COMPLETED", amount: { value: "bad", currency_code: "USD" } }],
      },
    }],
  });
  assert.equal(malformed.refundAmountUnknown, true);

  const exceeded = normaliseOrder({
    status: "COMPLETED",
    purchase_units: [{
      custom_id: "REF-3",
      payments: {
        captures: [{ id: "C3", status: "COMPLETED", amount: { value: "5.00", currency_code: "USD" } }],
        refunds: [
          { status: "COMPLETED", amount: { value: "3.00", currency_code: "USD" } },
          { status: "COMPLETED", amount: { value: "3.00", currency_code: "USD" } },
          { status: "PENDING", amount: { value: "5.00", currency_code: "USD" } },
        ],
      },
    }],
  });
  assert.equal(exceeded.refundedCents, 600);
  assert.equal(exceeded.refundAmountUnknown, true);
});

await test("sandbox/live environment isolation blocks reconciling a purchase against the wrong PayPal environment", async () => {
  const l = await signup();
  const c = await checkout(l.token);
  pp.approve(c.orderId);
  env.DB.raw.prepare("UPDATE learning_purchases SET paypal_env = 'live' WHERE reference = ?").run(c.reference);
  const res = await call("POST", `/api/learning/premium/purchases/${c.reference}/verify`, { token: l.token });
  assert.equal(res.status, 409);
  assert.equal(res.data.code, "paypal_env_mismatch");
  const pMismatch = purchase(c.reference);
  assert.equal(pMismatch.status, "pending");
  assert.equal(pMismatch.activation_status, "none");
  assert.equal(entitlements().length, 0);
});

await test("PAYPAL_ENV validation: explicit sandbox/live, unset defaults to sandbox, invalid fails closed, and LEARNING_PREMIUM_ENABLED=1 required", async () => {
  const { paypalConfig } = await import("../src/learning/paypal.ts");
  const { premiumConfig } = await import("../src/learning/premium/catalogue.ts");
  const baseEnv = { PAYPAL_CLIENT_ID: "id", PAYPAL_CLIENT_SECRET: "sec", PAYPAL_WEBHOOK_ID: "wh", LEARNING_PREMIUM_ENABLED: "1" } as any;

  assert.equal(premiumConfig({ ...baseEnv, PAYPAL_ENV: "sandbox" }).enabled, true);
  assert.equal(premiumConfig({ ...baseEnv, PAYPAL_ENV: "sandbox" }).base, "https://api-m.sandbox.paypal.com");
  assert.equal(premiumConfig({ ...baseEnv, PAYPAL_ENV: "live" }).enabled, true);
  assert.equal(premiumConfig({ ...baseEnv, PAYPAL_ENV: "live" }).base, "https://api-m.paypal.com");
  assert.equal(premiumConfig({ ...baseEnv }).env, "sandbox");
  assert.equal(premiumConfig({ ...baseEnv, PAYPAL_ENV: "sandbx" }).enabled, false);
  assert.ok(paypalConfig({ ...baseEnv, PAYPAL_ENV: "sandbx" }).missing.includes("PAYPAL_ENV(invalid)"));
  assert.equal(premiumConfig({ ...baseEnv, PAYPAL_ENV: "sandbox", LEARNING_PREMIUM_ENABLED: "0" }).enabled, false);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
