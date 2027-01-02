import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { getSpotlightPaypalConfig } from "../src/spotlight-membership/config.ts";
import { createSpotlightCheckout, newSpotlightReference, centsToValue } from "../src/spotlight-membership/checkout.ts";
import { parsePayPalAmount, reconcileSpotlightPurchase } from "../src/spotlight-membership/reconcile.ts";
import { handleSpotlightPaypalWebhook } from "../src/spotlight-membership/webhook.ts";
import { handleSpotlightMembershipPublic } from "../src/spotlight-membership/routes.ts";
import { approveSpotlightMembership, expireSpotlightMemberships, rejectSpotlightMembership } from "../src/spotlight-membership/activation.ts";
import { getReceiptView, issueReceipt } from "../src/spotlight-membership/receipts.ts";
import { effectiveTier } from "../src/spotlight-membership/eligibility.ts";
import { hashOwnerToken } from "../src/lib/spotlight-owner.ts";
import { HttpError } from "../src/types.ts";

class Statement {
  args: unknown[] = [];
  constructor(readonly db: TestD1, readonly sql: string) {}
  bind(...args: unknown[]) { this.args = args; return this; }
  async first<T = any>() { return (this.db.raw.prepare(this.sql).get(...(this.args as never[])) as T) ?? null; }
  async all<T = any>() { return { results: this.db.raw.prepare(this.sql).all(...(this.args as never[])) as T[] }; }
  async run() {
    const result = this.db.raw.prepare(this.sql).run(...(this.args as never[]));
    return { meta: { changes: Number(result.changes) } };
  }
}
class TestD1 {
  raw = new DatabaseSync(":memory:");
  prepare(sql: string) { return new Statement(this, sql); }
  async batch(statements: Statement[]) {
    const out: unknown[] = [];
    this.raw.exec("BEGIN");
    try {
      for (const statement of statements) out.push(await statement.run());
      this.raw.exec("COMMIT");
      return out;
    } catch (error) {
      this.raw.exec("ROLLBACK");
      throw error;
    }
  }
}
const migrationDir = new URL("../migrations/", import.meta.url);
const newDb = () => {
  const db = new TestD1();
  for (const file of readdirSync(migrationDir).filter(name => name.endsWith(".sql")).sort()) {
    db.raw.exec(readFileSync(new URL(file, migrationDir), "utf8"));
  }
  return db;
};
let passed = 0;
let envNumber = 0;
const NOW = 1_800_000_000;
const DAY = 86_400;
const testOwnerHash = (id: string) => `spotlight-test-owner-hash-${id}`;
const test = async (name: string, fn: () => void | Promise<void>) => {
  await fn();
  passed++;
  console.log("  ok  " + name);
};
const profileId = (n = 1) => String(n).padStart(20, "0");
const baseEnv = (db: TestD1, flags: Record<string, string> = {}) => ({
  DB: db,
  PAYPAL_CLIENT_ID: `spotlight-test-client-${++envNumber}`,
  PAYPAL_CLIENT_SECRET: "fake-secret",
  PAYPAL_WEBHOOK_ID: "fake-webhook",
  PAYPAL_ENV: "sandbox",
  SPOTLIGHT_PAYMENTS_ENABLED: "1",
  PUBLIC_ORIGIN: "https://www.boztik.com",
  ...flags,
}) as never;
const seedProfile = (db: TestD1, id = profileId()) => {
  db.raw.prepare(
    `INSERT INTO spotlight_profiles
      (id,slug,display_name,tagline,description,category,contact_email,status,application_status,created_at,updated_at,published_at,listing_expires_at,owner_token_hash)
     VALUES(?,?,?,?,?,?,?,'published','published',?,?,?,?,?)`,
  ).run(id, `slug-${id}`, `Studio ${id}`, "tag", "A description long enough for a profile.", "creator", `${id}@example.test`,
    NOW - DAY, NOW - DAY, NOW - DAY, NOW + 60 * DAY, testOwnerHash(id));
};
const purchaseRef = (id: string) => newSpotlightReference(id);
const seedPurchase = (db: TestD1, options: {
  id?: string; profile?: string; product?: "SPOTLIGHT_FEATURED" | "SPOTLIGHT_PREMIUM"; status?: string;
  order?: string | null; capture?: string | null; completedAt?: number | null; refunded?: number;
}) => {
  const id = options.id ?? "purchase-1";
  const product = options.product ?? "SPOTLIGHT_PREMIUM";
  const amount = product === "SPOTLIGHT_PREMIUM" ? 500 : 200;
  const order = options.order === undefined ? `ORDER-${id}` : options.order;
  const capture = options.capture === undefined ? `CAP-${id}` : options.capture;
  db.raw.prepare(
    `INSERT INTO spotlight_purchases
      (id,reference,profile_id,profile_name,product,amount_cents,currency,paypal_order_id,paypal_capture_id,status,
       refunded_cents,created_at,updated_at,completed_at)
     VALUES(?,?,?,?,?,?, 'USD', ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, purchaseRef(id), options.profile ?? profileId(), `Studio ${options.profile ?? profileId()}`, product, amount, order, capture, options.status ?? "approved",
    options.refunded ?? 0, NOW - DAY, NOW - DAY, options.completedAt === undefined ? null : options.completedAt);
  return { id, reference: purchaseRef(id), profile: options.profile ?? profileId(), orderId: order, captureId: capture, amount, product };
};
const paypalOrder = (purchase: ReturnType<typeof seedPurchase>, options: {
  status?: string; id?: string; reference?: string; referenceId?: string; invoice?: string;
  orderAmount?: string; orderCurrency?: string; captures?: { id?: string; status?: string; value?: string; currency?: string }[];
} = {}) => ({
  id: options.id ?? purchase.orderId,
  status: options.status ?? "COMPLETED",
  purchase_units: [{
    reference_id: options.referenceId ?? purchase.id,
    custom_id: options.reference ?? purchase.reference,
    invoice_id: options.invoice ?? purchase.reference,
    amount: { value: options.orderAmount ?? centsToValue(purchase.amount), currency_code: options.orderCurrency ?? "USD" },
    payments: { captures: (options.captures ?? [{ id: purchase.captureId ?? undefined, status: "COMPLETED", value: centsToValue(purchase.amount), currency: "USD" }])
      .map(capture => ({ id: capture.id, status: capture.status, amount: { value: capture.value, currency_code: capture.currency } })) },
  }],
});
const apiCapture = (purchase: ReturnType<typeof seedPurchase>, options: { value?: string; currency?: string; id?: string } = {}) =>
  paypalOrder(purchase, {
    captures: [{ id: options.id ?? purchase.captureId ?? undefined, status: "COMPLETED", value: options.value ?? centsToValue(purchase.amount), currency: options.currency ?? "USD" }],
  });
const createdOrderResponse = (init: RequestInit, id: string) => {
  const body = JSON.parse(String(init.body)) as { purchase_units: unknown[] };
  return Response.json({
    id,
    purchase_units: body.purchase_units,
    links: [{ rel: "approve", href: `https://www.sandbox.paypal.com/checkoutnow?token=${id}` }],
  });
};
type FakeRoute = (url: URL, init: RequestInit) => Promise<Response> | Response;
const installFakePaypal = (route: FakeRoute, verificationStatus = "SUCCESS") => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.pathname.endsWith("/v1/oauth2/token")) return Response.json({ access_token: "fake-access-token", expires_in: 300 });
    if (url.pathname.endsWith("/v1/notifications/verify-webhook-signature")) return Response.json({ verification_status: verificationStatus });
    return route(url, init);
  }) as typeof fetch;
  return () => { globalThis.fetch = original; };
};
const webhookRequest = (event: Record<string, unknown>) => new Request("https://worker.test/api/spotlight/paypal/webhook", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "paypal-auth-algo": "SHA256withRSA",
    "paypal-cert-url": "https://api.paypal.com/cert",
    "paypal-transmission-id": "transmission-id",
    "paypal-transmission-sig": "fake-signature",
    "paypal-transmission-time": "2027-01-01T00:00:00Z",
  },
  body: JSON.stringify(event),
});
const validCaptureEvent = (purchase: ReturnType<typeof seedPurchase>, id = "EVENT-1") => ({
  id,
  event_type: "PAYMENT.CAPTURE.COMPLETED",
  resource: {
    id: purchase.captureId,
    custom_id: purchase.reference,
    amount: { value: centsToValue(purchase.amount), currency_code: "USD" },
    supplementary_data: { related_ids: { order_id: purchase.orderId } },
  },
});
const seedMembership = (db: TestD1, purchase: ReturnType<typeof seedPurchase>, state = "active", now = NOW) => {
  db.raw.prepare(
    `INSERT INTO spotlight_memberships(id,profile_id,purchase_id,tier,state,term_days,activated_at,expires_at,created_at,updated_at)
     VALUES(?,?,?,?,?,30,?,?,?,?)`,
  ).run(`membership-${purchase.id}`, purchase.profile, purchase.id, purchase.product === "SPOTLIGHT_PREMIUM" ? "premium" : "featured",
    state, state === "awaiting_review" ? null : now, state === "awaiting_review" ? null : now + 30 * DAY, now, now);
};
const seedVerifiedReceipt = async (db: TestD1, purchase: ReturnType<typeof seedPurchase>) => {
  db.raw.prepare("UPDATE spotlight_purchases SET status='completed',completed_at=? WHERE id=?").run(NOW, purchase.id);
  const receipt = await issueReceipt({ DB: db } as never, purchase.id, NOW);
  return receipt.id;
};
const eventRow = (db: TestD1, id: string) => db.raw.prepare("SELECT * FROM spotlight_paypal_events WHERE event_id=?").get(id) as any;
const purchaseRow = (db: TestD1, id: string) => db.raw.prepare("SELECT * FROM spotlight_purchases WHERE id=?").get(id) as any;

await test("owner payment status requires POST, JSON, same-site origin and the owning token", async () => {
  const db = newDb();
  const profile = profileId(6);
  seedProfile(db, profile);
  const ownerToken = "P".repeat(43);
  db.raw.prepare("UPDATE spotlight_profiles SET owner_token_hash=? WHERE id=?")
    .run(await hashOwnerToken(ownerToken), profile);
  const purchase = seedPurchase(db, { id: "owner-status-1", profile, status: "completed", completedAt: NOW });
  const env = baseEnv(db, { ALLOWED_ORIGINS: "https://www.boztik.com" });
  const route = (request: Request) => handleSpotlightMembershipPublic(request, ["paypal", "status", purchase.id], env);
  const request = (options: { token?: string; method?: string; origin?: string; contentType?: string; queryToken?: string } = {}) =>
    new Request(`https://worker.test/api/public/spotlight/paypal/status/${purchase.id}${options.queryToken ? `?token=${options.queryToken}` : ""}`, {
      method: options.method ?? "POST",
      headers: {
        Origin: options.origin ?? "https://www.boztik.com",
        "Content-Type": options.contentType ?? "application/json",
      },
      body: options.method === "GET" ? undefined : JSON.stringify(options.token ? { token: options.token } : {}),
    });

  await assert.rejects(() => route(request({ method: "GET" })),
    (error: any) => error instanceof HttpError && error.status === 405);
  await assert.rejects(() => route(request({ token: ownerToken, contentType: "text/plain" })),
    (error: any) => error instanceof HttpError && error.status === 415);
  await assert.rejects(() => route(request({ token: ownerToken, origin: "https://evil.example" })),
    (error: any) => error instanceof HttpError && error.status === 403);
  await assert.rejects(() => route(request()),
    (error: any) => error instanceof HttpError && error.status === 404);
  await assert.rejects(() => route(request({ token: "W".repeat(43) })),
    (error: any) => error instanceof HttpError && error.status === 404);
  await assert.rejects(() => route(request({ queryToken: ownerToken })),
    (error: any) => error instanceof HttpError && error.status === 404);

  const mismatchProfile = profileId(8);
  seedProfile(db, mismatchProfile);
  db.raw.prepare("UPDATE spotlight_profiles SET owner_token_hash=? WHERE id=?")
    .run(await hashOwnerToken("M".repeat(43)), mismatchProfile);
  await assert.rejects(() => route(request({ token: "M".repeat(43) })),
    (error: any) => error instanceof HttpError && error.status === 404);

  const response = await route(request({ token: ownerToken }));
  assert.equal(response?.status, 200);
  const body = await response!.json() as { purchase: { id: string }; membership: unknown };
  assert.equal(body.purchase.id, purchase.id);
});

await test("receipt numbers are not public credentials and only the owning profile token can read them", async () => {
  const db = newDb();
  const profile = profileId(7);
  seedProfile(db, profile);
  const ownerToken = "O".repeat(43);
  const ownerTokenHash = await hashOwnerToken(ownerToken);
  db.raw.prepare("UPDATE spotlight_profiles SET owner_token_hash=? WHERE id=?").run(ownerTokenHash, profile);
  const purchase = seedPurchase(db, { id: "private-receipt", profile, status: "completed", completedAt: NOW });
  await seedVerifiedReceipt(db, purchase);
  const receiptNumber = (db.raw.prepare("SELECT receipt_number FROM spotlight_receipts WHERE purchase_id=?")
    .get(purchase.id) as { receipt_number: string }).receipt_number;
  const env = baseEnv(db, { ALLOWED_ORIGINS: "https://www.boztik.com" });
  const route = (request: Request) => handleSpotlightMembershipPublic(request, ["receipt", receiptNumber], env);
  const request = (token?: string, method = "POST") => new Request(
    `https://worker.test/api/spotlight/receipt/${receiptNumber}`,
    {
      method,
      headers: {
        Origin: "https://www.boztik.com",
        "Content-Type": "application/json",
      },
      ...(method === "POST" ? { body: JSON.stringify(token ? { token } : {}) } : {}),
    },
  );

  await assert.rejects(() => route(request(undefined, "GET")),
    (error: any) => error instanceof HttpError && error.status === 405);
  await assert.rejects(() => route(request()),
    (error: any) => error instanceof HttpError && error.status === 404);
  await assert.rejects(() => route(request("W".repeat(43))),
    (error: any) => error instanceof HttpError && error.status === 404);
  const response = await route(request(ownerToken));
  assert.equal(response?.status, 200);
  const body = await response!.json() as { receipt: { receiptNumber: string; profileName: string; paypalRef: string | null } };
  assert.deepEqual([body.receipt.receiptNumber, body.receipt.profileName, body.receipt.paypalRef],
    [receiptNumber, `Studio ${profile}`, purchase.captureId]);
});

await test("payments default off: the Spotlight kill switch is required", () => {
  const cfg = getSpotlightPaypalConfig({ PAYPAL_CLIENT_ID: "id", PAYPAL_CLIENT_SECRET: "secret", PAYPAL_WEBHOOK_ID: "hook" } as never);
  assert.equal(cfg.enabled, false);
  assert.ok(cfg.missing.includes("SPOTLIGHT_PAYMENTS_ENABLED=1"));
});
await test("payments live guard: live mode requires a separate explicit flag", () => {
  const cfg = getSpotlightPaypalConfig({
    PAYPAL_CLIENT_ID: "id", PAYPAL_CLIENT_SECRET: "secret", PAYPAL_WEBHOOK_ID: "hook",
    PAYPAL_ENV: "live", SPOTLIGHT_PAYMENTS_ENABLED: "1",
  } as never);
  assert.equal(cfg.enabled, false);
  assert.ok(cfg.missing.includes("SPOTLIGHT_PAYMENTS_ALLOW_LIVE=1"));
  assert.equal(cfg.env, "live");
});
await test("references and money use server-side BZS references and exact cents", () => {
  assert.match(newSpotlightReference("12345678"), /^BZS-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.equal(centsToValue(200), "2.00");
  assert.equal(centsToValue(500), "5.00");
  assert.equal(parsePayPalAmount("5.00"), 500);
  assert.equal(parsePayPalAmount("2.1"), null);
  assert.equal(parsePayPalAmount("999999999999999999999.00"), null);
});
await test("migration has checkout and reconciliation leases and fences unresolved checkouts", () => {
  const db = newDb();
  const columns = db.raw.prepare("PRAGMA table_info(spotlight_purchases)").all().map((row: any) => row.name);
  for (const name of ["reconciliation_token", "reconciliation_until", "checkout_create_token", "checkout_create_until", "checkout_create_origin"]) assert.ok(columns.includes(name));
  const indexes = db.raw.prepare("PRAGMA index_list(spotlight_purchases)").all().map((row: any) => row.name);
  assert.ok(indexes.includes("idx_spotlight_purchases_one_open"));
  const openIndex = db.raw.prepare("SELECT sql FROM sqlite_master WHERE name='idx_spotlight_purchases_one_open'").get() as { sql: string };
  assert.match(openIndex.sql, /'review'/);
  const now = NOW;
  db.raw.prepare(
    `INSERT INTO spotlight_purchases(id,reference,profile_id,profile_name,product,amount_cents,currency,status,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?)`,
  ).run("reviewed", "BZS-AAAA-BBBB-CCCC", profileId(), "Studio", "SPOTLIGHT_FEATURED", 200, "USD", "review", now, now);
  assert.throws(() => db.raw.prepare(
    `INSERT INTO spotlight_purchases(id,reference,profile_id,profile_name,product,amount_cents,currency,status,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?)`,
  ).run("second", "BZS-DDDD-EEEE-FFFF", profileId(), "Studio", "SPOTLIGHT_PREMIUM", 500, "USD", "pending", now, now));
});

await test("conflicting webhook reference and order identifiers cannot match a purchase", async () => {
  const db = newDb(); seedProfile(db);
  const purchase = seedPurchase(db, { id: "identity-mismatch", status: "approved" });
  const env = baseEnv(db);
  const restore = installFakePaypal(() => Response.json({}));
  try {
    const event = {
      id: "EV-IDENTITY-MISMATCH", event_type: "PAYMENT.CAPTURE.DENIED",
      resource: { custom_id: "BZS-WRNG-WRNG-WRNG", supplementary_data: { related_ids: { order_id: purchase.orderId } } },
    };
    assert.equal((await handleSpotlightPaypalWebhook(env, webhookRequest(event), NOW, () => NOW)).reason, "unknown_purchase");
    assert.equal(eventRow(db, "EV-IDENTITY-MISMATCH").processed_at, null);
    assert.equal(purchaseRow(db, purchase.id).status, "approved");
  } finally { restore(); }
});

await test("invalid webhook signatures and malformed payloads never claim an event", async () => {
  const db = newDb();
  const env = baseEnv(db);
  const restore = installFakePaypal(url => url.pathname.endsWith("/verify-webhook-signature")
    ? Response.json({ verification_status: "FAILURE" })
    : Response.json({}), "FAILURE");
  try {
    await assert.rejects(() => handleSpotlightPaypalWebhook(env, webhookRequest({ id: "EV-1", event_type: "X" }), NOW, () => NOW),
      (error: any) => error instanceof HttpError && error.status === 401);
    for (const body of ["null", "[]", "{\"id\":5,\"event_type\":\"X\"}", "{\"id\":\"x\",\"event_type\":\"X\",\"resource\":[]}"]) {
      await assert.rejects(() => handleSpotlightPaypalWebhook(env, new Request("https://worker.test/hook", {
        method: "POST", headers: webhookRequest({}).headers, body,
      }), NOW, () => NOW), (error: any) => error instanceof HttpError && error.status === 400);
    }
    assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_paypal_events").get() as any).c, 0);
  } finally { restore(); }
});

await test("different webhook IDs racing on one purchase create one membership and receipt", async () => {
  const db = newDb(); seedProfile(db);
  const purchase = seedPurchase(db, { id: "two-events", status: "approved" });
  const env = baseEnv(db);
  let entered!: () => void;
  let resume!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const restore = installFakePaypal(async url => {
    if (url.pathname.endsWith(`/v2/checkout/orders/${purchase.orderId}`)) {
      entered();
      await gate;
      return Response.json(apiCapture(purchase));
    }
    return Response.json({});
  });
  try {
    const first = handleSpotlightPaypalWebhook(env, webhookRequest(validCaptureEvent(purchase, "EV-TWO-A")), NOW, () => NOW);
    await waiting;
    const second = await handleSpotlightPaypalWebhook(env, webhookRequest(validCaptureEvent(purchase, "EV-TWO-B")), NOW, () => NOW);
    assert.equal(second.reason, "reconciliation_in_progress");
    resume();
    assert.equal((await first).handled, true);
    assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_memberships WHERE purchase_id=?").get(purchase.id) as any).c, 1);
    assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_receipts WHERE purchase_id=?").get(purchase.id) as any).c, 1);
    assert.equal(eventRow(db, "EV-TWO-B").processed_at, null, "a contending event remains retryable");
  } finally { resume(); restore(); }
});

await test("webhook duplicate delivery is idempotent after successful processing", async () => {
  const db = newDb(); seedProfile(db);
  const purchase = seedPurchase(db, { id: "duplicate", status: "approved" });
  const env = baseEnv(db);
  const restore = installFakePaypal(url => {
    if (url.pathname.includes("/v2/checkout/orders/")) return Response.json(paypalOrder(purchase, { status: "VOIDED", captures: [] }));
    return Response.json({});
  });
  try {
    const event = { id: "EV-DUP", event_type: "CHECKOUT.ORDER.APPROVED", resource: { id: purchase.orderId, custom_id: purchase.reference, purchase_units: [{ reference_id: purchase.id, custom_id: purchase.reference, invoice_id: purchase.reference, amount: { value: "5.00", currency_code: "USD" } }] } };
    const first = await handleSpotlightPaypalWebhook(env, webhookRequest(event), NOW, () => NOW);
    const duplicate = await handleSpotlightPaypalWebhook(env, webhookRequest(event), NOW + 1, () => NOW + 1);
    assert.equal(first.handled, true);
    assert.equal(duplicate.reason, "duplicate_event");
    assert.equal(eventRow(db, "EV-DUP").attempts, 1);
    assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_paypal_events WHERE processed_at IS NOT NULL").get() as any).c, 1);
  } finally { restore(); }
});

await test("an expired webhook processing lease is reclaimed and increments attempts", async () => {
  const db = newDb(); seedProfile(db);
  const purchase = seedPurchase(db, { id: "event-lease", status: "approved" });
  db.raw.prepare(
    "INSERT INTO spotlight_paypal_events(event_id,event_type,order_id,received_at,attempts,processing_token,processing_until) VALUES(?,?,?,?,?,?,?)",
  ).run("EV-LEASE-RECOVER", "PAYMENT.CAPTURE.DENIED", purchase.orderId, NOW - 400, 1, "crashed-worker", NOW - 1);
  const env = baseEnv(db);
  const restore = installFakePaypal(() => Response.json({}));
  try {
    const event = {
      id: "EV-LEASE-RECOVER", event_type: "PAYMENT.CAPTURE.DENIED",
      resource: { custom_id: purchase.reference, supplementary_data: { related_ids: { order_id: purchase.orderId } } },
    };
    assert.equal((await handleSpotlightPaypalWebhook(env, webhookRequest(event), NOW, () => NOW)).handled, true);
    assert.equal(eventRow(db, "EV-LEASE-RECOVER").attempts, 2);
    assert.equal(eventRow(db, "EV-LEASE-RECOVER").processed_at, NOW);
    assert.equal(purchaseRow(db, purchase.id).status, "failed");
  } finally { restore(); }
});

await test("an unknown purchase stays retryable and matches after its order is recorded", async () => {
  const db = newDb(); seedProfile(db);
  const env = baseEnv(db);
  const id = "late-purchase"; const reference = purchaseRef(id); const orderId = `ORDER-${id}`; const captureId = `CAP-${id}`;
  const event = {
    id: "EV-LATE", event_type: "CHECKOUT.ORDER.APPROVED",
    resource: { id: orderId, purchase_units: [{ reference_id: id, custom_id: reference, invoice_id: reference }] },
  };
  const restore = installFakePaypal(url => {
    if (url.pathname.endsWith(`/v2/checkout/orders/${orderId}`)) return Response.json({
      id: orderId, status: "COMPLETED", purchase_units: [{
        reference_id: id, custom_id: reference, invoice_id: reference,
        amount: { value: "5.00", currency_code: "USD" },
        payments: { captures: [{ id: captureId, status: "COMPLETED", amount: { value: "5.00", currency_code: "USD" } }] },
      }],
    });
    return Response.json({});
  });
  try {
    assert.equal((await handleSpotlightPaypalWebhook(env, webhookRequest(event), NOW, () => NOW)).reason, "unknown_purchase");
    assert.equal(eventRow(db, "EV-LATE").processed_at, null);
    assert.equal(eventRow(db, "EV-LATE").processing_token, null);
    db.raw.prepare(
      `INSERT INTO spotlight_purchases(id,reference,profile_id,profile_name,product,amount_cents,currency,paypal_order_id,status,created_at,updated_at)
       VALUES(?,?,?,?,?,500,'USD',?,'approved',?,?)`,
    ).run(id, reference, profileId(), "Studio", "SPOTLIGHT_PREMIUM", orderId, NOW, NOW);
    const retry = await handleSpotlightPaypalWebhook(env, webhookRequest(event), NOW + 1, () => NOW + 1);
    assert.equal(retry.handled, true);
    assert.equal(purchaseRow(db, id).status, "completed");
    assert.equal(eventRow(db, "EV-LATE").attempts, 2);
    assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_memberships WHERE purchase_id=?").get(id) as any).c, 1);
  } finally { restore(); }
});

await test("webhook processing failures release claims so PayPal retry can complete", async () => {
  const db = newDb(); seedProfile(db);
  const purchase = seedPurchase(db, { id: "retry", status: "approved" });
  const env = baseEnv(db);
  let fail = true;
  const restore = installFakePaypal(url => {
    if (url.pathname.endsWith(`/v2/checkout/orders/${purchase.orderId}`)) {
      if (fail) return new Response("temporary error", { status: 503 });
      return Response.json({
        id: purchase.orderId, status: "COMPLETED", purchase_units: [{
          reference_id: purchase.id, custom_id: purchase.reference, invoice_id: purchase.reference,
          amount: { value: "5.00", currency_code: "USD" },
          payments: { captures: [{ id: purchase.captureId, status: "COMPLETED", amount: { value: "5.00", currency_code: "USD" } }] },
        }],
      });
    }
    return Response.json({});
  });
  try {
    const event = validCaptureEvent(purchase, "EV-RETRY");
    await assert.rejects(() => handleSpotlightPaypalWebhook(env, webhookRequest(event), NOW, () => NOW),
      (error: any) => error instanceof HttpError && error.status === 502);
    assert.equal(eventRow(db, "EV-RETRY").processed_at, null);
    assert.equal(eventRow(db, "EV-RETRY").processing_token, null);
    fail = false;
    assert.equal((await handleSpotlightPaypalWebhook(env, webhookRequest(event), NOW + 1, () => NOW + 1)).handled, true);
    assert.equal(eventRow(db, "EV-RETRY").attempts, 2);
    assert.equal(purchaseRow(db, purchase.id).status, "completed");
  } finally { restore(); }
});

await test("concurrent duplicate webhook claims have exactly one active processor", async () => {
  const db = newDb(); seedProfile(db);
  const purchase = seedPurchase(db, { id: "claim", status: "approved" });
  const env = baseEnv(db);
  let entered!: () => void;
  let resume!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const restore = installFakePaypal(async url => {
    if (url.pathname.endsWith(`/v2/checkout/orders/${purchase.orderId}`)) {
      entered();
      await gate;
      return Response.json({
        id: purchase.orderId, status: "COMPLETED", purchase_units: [{
          reference_id: purchase.id, custom_id: purchase.reference, invoice_id: purchase.reference,
          amount: { value: "5.00", currency_code: "USD" },
          payments: { captures: [{ id: purchase.captureId, status: "COMPLETED", amount: { value: "5.00", currency_code: "USD" } }] },
        }],
      });
    }
    return Response.json({});
  });
  try {
    const event = validCaptureEvent(purchase, "EV-CONCURRENT");
    const first = handleSpotlightPaypalWebhook(env, webhookRequest(event), NOW, () => NOW);
    await waiting;
    const second = await handleSpotlightPaypalWebhook(env, webhookRequest(event), NOW, () => NOW);
    assert.equal(second.reason, "event_in_progress");
    resume();
    assert.equal((await first).handled, true);
    assert.equal(eventRow(db, "EV-CONCURRENT").attempts, 1);
    assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_memberships WHERE purchase_id=?").get(purchase.id) as any).c, 1);
  } finally { resume(); restore(); }
});

await test("a stale reconciliation owner cannot create a membership or receipt", async () => {
  const db = newDb(); seedProfile(db);
  const purchase = seedPurchase(db, { id: "stale", status: "approved" });
  const env = baseEnv(db);
  const restore = installFakePaypal(async url => {
    if (url.pathname.endsWith(`/v2/checkout/orders/${purchase.orderId}`)) {
      await db.prepare("UPDATE spotlight_purchases SET reconciliation_token='new-owner',reconciliation_until=? WHERE id=?")
        .bind(NOW + 600, purchase.id).run();
      return Response.json({
        id: purchase.orderId, status: "COMPLETED", purchase_units: [{
          reference_id: purchase.id, custom_id: purchase.reference, invoice_id: purchase.reference,
          amount: { value: "5.00", currency_code: "USD" },
          payments: { captures: [{ id: purchase.captureId, status: "COMPLETED", amount: { value: "5.00", currency_code: "USD" } }] },
        }],
      });
    }
    return Response.json({});
  });
  try {
    await reconcileSpotlightPurchase(env, purchase.id, NOW, () => NOW);
    assert.equal(purchaseRow(db, purchase.id).status, "approved");
    assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_memberships WHERE purchase_id=?").get(purchase.id) as any).c, 0);
    assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_receipts WHERE purchase_id=?").get(purchase.id) as any).c, 0);
    assert.equal(purchaseRow(db, purchase.id).reconciliation_token, "new-owner");
  } finally { restore(); }
});

await test("a second capture ID for the same order quarantines and revokes the entitlement", async () => {
  const db = newDb(); seedProfile(db);
  const purchase = seedPurchase(db, { id: "second-capture", status: "completed", completedAt: NOW });
  seedMembership(db, purchase, "active", NOW);
  const env = baseEnv(db);
  const restore = installFakePaypal(() => Response.json({}));
  try {
    const event = {
      id: "EV-SECOND-CAPTURE", event_type: "PAYMENT.CAPTURE.COMPLETED",
      resource: {
        id: "CAP-DIFFERENT", custom_id: purchase.reference, amount: { value: "5.00", currency_code: "USD" },
        supplementary_data: { related_ids: { order_id: purchase.orderId } },
      },
    };
    assert.equal((await handleSpotlightPaypalWebhook(env, webhookRequest(event), NOW, () => NOW)).reason, "capture_id_mismatch");
    assert.deepEqual([purchaseRow(db, purchase.id).status, purchaseRow(db, purchase.id).note], ["review", "capture_event_mismatch"]);
    const membership = db.raw.prepare("SELECT state,resolution FROM spotlight_memberships WHERE purchase_id=?").get(purchase.id) as any;
    assert.deepEqual([membership.state, membership.resolution], ["revoked", "disputed"]);
  } finally { restore(); }
});

await test("an expired reconciliation lease is not allowed to commit an otherwise valid capture", async () => {
  const db = newDb(); seedProfile(db);
  const purchase = seedPurchase(db, { id: "expired-lease", status: "approved" });
  const env = baseEnv(db);
  let now = NOW;
  const restore = installFakePaypal(url => url.pathname.endsWith(`/v2/checkout/orders/${purchase.orderId}`)
    ? (now = NOW + 301, Response.json({
      id: purchase.orderId, status: "COMPLETED", purchase_units: [{
        reference_id: purchase.id, custom_id: purchase.reference, invoice_id: purchase.reference,
        amount: { value: "5.00", currency_code: "USD" },
        payments: { captures: [{ id: purchase.captureId, status: "COMPLETED", amount: { value: "5.00", currency_code: "USD" } }] },
      }],
    }))
    : Response.json({}));
  try {
    await reconcileSpotlightPurchase(env, purchase.id, NOW, () => now);
    assert.equal(purchaseRow(db, purchase.id).status, "approved");
    assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_memberships WHERE purchase_id=?").get(purchase.id) as any).c, 0);
    assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_receipts WHERE purchase_id=?").get(purchase.id) as any).c, 0);
  } finally { restore(); }
});

await test("order identity, reference, amount, currency, and capture amount mismatches go to review", async () => {
  const cases = [
    ["order id", (p: ReturnType<typeof seedPurchase>) => paypalOrder(p, { id: "OTHER-ORDER" })],
    ["custom reference", (p: ReturnType<typeof seedPurchase>) => paypalOrder(p, { reference: "BZS-WRNG-WRNG-WRNG" })],
    ["purchase reference id", (p: ReturnType<typeof seedPurchase>) => paypalOrder(p, { referenceId: "other-purchase" })],
    ["order amount", (p: ReturnType<typeof seedPurchase>) => paypalOrder(p, { orderAmount: "4.99" })],
    ["order currency", (p: ReturnType<typeof seedPurchase>) => paypalOrder(p, { orderCurrency: "ZAR" })],
    ["capture amount", (p: ReturnType<typeof seedPurchase>) => apiCapture(p, { value: "4.99" })],
    ["capture currency", (p: ReturnType<typeof seedPurchase>) => apiCapture(p, { currency: "ZAR" })],
  ] as const;
  for (const [label, buildOrder] of cases) {
    const db = newDb(); seedProfile(db);
    const purchase = seedPurchase(db, { id: `mismatch-${label.replace(/\W/g, "")}`, status: "approved" });
    const env = baseEnv(db);
    const order = buildOrder(purchase);
    const restore = installFakePaypal(url => url.pathname.endsWith(`/v2/checkout/orders/${purchase.orderId}`) ? Response.json(order) : Response.json({}));
    try {
      const result = await reconcileSpotlightPurchase(env, purchase.id, NOW, () => NOW);
      assert.equal(result.status, "review", label);
      assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_memberships WHERE purchase_id=?").get(purchase.id) as any).c, 0, label);
      assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_receipts WHERE purchase_id=?").get(purchase.id) as any).c, 0, label);
    } finally { restore(); }
  }
});

await test("unknown PayPal order states are held for review instead of treated as approved", async () => {
  const db = newDb(); seedProfile(db);
  const purchase = seedPurchase(db, { id: "unknown-order-state", status: "approved" });
  const env = baseEnv(db);
  const restore = installFakePaypal(url => url.pathname.endsWith(`/v2/checkout/orders/${purchase.orderId}`)
    ? Response.json(paypalOrder(purchase, { status: "FUTURE_STATUS" }))
    : Response.json({}));
  try {
    assert.equal((await reconcileSpotlightPurchase(env, purchase.id, NOW, () => NOW)).status, "review");
    assert.equal(purchaseRow(db, purchase.id).note, "unknown_order_status");
    assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_memberships WHERE purchase_id=?").get(purchase.id) as any).c, 0);
  } finally { restore(); }
});

await test("malformed PayPal order responses are retried without permanently closing the purchase", async () => {
  const db = newDb(); seedProfile(db);
  const purchase = seedPurchase(db, { id: "malformed-order-response", status: "approved" });
  const env = baseEnv(db);
  let orderGets = 0;
  const restore = installFakePaypal(url => {
    if (!url.pathname.endsWith(`/v2/checkout/orders/${purchase.orderId}`)) return Response.json({});
    orderGets++;
    return orderGets === 1 ? Response.json(null) : Response.json(apiCapture(purchase));
  });
  try {
    await assert.rejects(() => reconcileSpotlightPurchase(env, purchase.id, NOW, () => NOW),
      (error: any) => error instanceof HttpError && error.status === 502);
    assert.deepEqual([purchaseRow(db, purchase.id).status, purchaseRow(db, purchase.id).reconciliation_token], ["approved", null]);
    assert.equal((await reconcileSpotlightPurchase(env, purchase.id, NOW + 1, () => NOW + 1)).status, "completed");
  } finally { restore(); }
});

await test("capture response loss is recovered from PayPal's completed-order state", async () => {
  const db = newDb(); seedProfile(db);
  const purchase = seedPurchase(db, { id: "capture-loss", status: "approved" });
  const env = baseEnv(db);
  let captureRequests = 0;
  let orderGets = 0;
  const requestIds: string[] = [];
  const restore = installFakePaypal((url, init) => {
    if (url.pathname.endsWith(`/v2/checkout/orders/${purchase.orderId}`)) {
      orderGets++;
      return Response.json(paypalOrder(purchase, {
        status: orderGets === 1 ? "APPROVED" : "COMPLETED",
        captures: orderGets === 1 ? [] : [{ id: purchase.captureId ?? undefined, status: "COMPLETED", value: "5.00", currency: "USD" }],
      }));
    }
    if (url.pathname.endsWith("/capture")) {
      captureRequests++;
      requestIds.push(new Headers(init.headers).get("PayPal-Request-Id") ?? "");
      throw new Error("simulated response loss after PayPal capture");
    }
    return Response.json({});
  });
  try {
    await assert.rejects(() => reconcileSpotlightPurchase(env, purchase.id, NOW, () => NOW), (error: any) => error instanceof HttpError && error.status === 502);
    assert.equal(purchaseRow(db, purchase.id).status, "approved");
    const recovered = await reconcileSpotlightPurchase(env, purchase.id, NOW + 1, () => NOW + 1);
    assert.equal(recovered.status, "completed");
    assert.equal(captureRequests, 1, "a completed PayPal order must not be captured a second time");
    assert.deepEqual(requestIds, [`bzs-capture-${purchase.id}`]);
    assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_receipts WHERE purchase_id=?").get(purchase.id) as any).c, 1);
  } finally { restore(); }
});

await test("checkout order response loss retries the same purchase and PayPal idempotency key", async () => {
  const db = newDb(); seedProfile(db);
  const env = baseEnv(db);
  let orderPosts = 0;
  const requestIds: string[] = [];
  const restore = installFakePaypal((url, init) => {
    if (url.pathname.endsWith("/v2/checkout/orders")) {
      orderPosts++;
      requestIds.push(new Headers(init.headers).get("PayPal-Request-Id") ?? "");
      if (orderPosts === 1) throw new Error("simulated order response loss");
      return createdOrderResponse(init, "ORDER-RECOVERED");
    }
    return Response.json({});
  });
  try {
    await assert.rejects(() => createSpotlightCheckout(env, profileId(), "SPOTLIGHT_PREMIUM", NOW), (error: any) => error instanceof HttpError && error.status === 502);
    const row = db.raw.prepare("SELECT * FROM spotlight_purchases").get() as any;
    assert.equal(row.note, "create_outcome_unknown");
    assert.equal(row.paypal_order_id, null);
    const result = await createSpotlightCheckout(env, profileId(), "SPOTLIGHT_PREMIUM", NOW + 1);
    assert.equal(result.purchaseId, row.id);
    assert.equal(result.approveUrl, "https://www.sandbox.paypal.com/checkoutnow?token=ORDER-RECOVERED");
    assert.equal(orderPosts, 2);
    assert.equal(requestIds[0], requestIds[1]);
    assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_purchases").get() as any).c, 1);
  } finally { restore(); }
});

await test("an unexpected PayPal create response blocks a second payable checkout", async () => {
  const db = newDb(); seedProfile(db);
  const env = baseEnv(db);
  const restore = installFakePaypal(url => url.pathname.endsWith("/v2/checkout/orders")
    ? Response.json(null)
    : Response.json({}));
  try {
    await assert.rejects(() => createSpotlightCheckout(env, profileId(), "SPOTLIGHT_PREMIUM", NOW),
      (error: any) => error instanceof HttpError && error.status === 502);
    const row = db.raw.prepare("SELECT status,note,paypal_order_id FROM spotlight_purchases").get() as any;
    assert.deepEqual([row.status, row.note, row.paypal_order_id], ["review", "create_response_unknown", null]);
    await assert.rejects(() => createSpotlightCheckout(env, profileId(), "SPOTLIGHT_PREMIUM", NOW + 1),
      (error: any) => error instanceof HttpError && error.code === "checkout_already_open");
  } finally { restore(); }
});

await test("an unresolved order is not recreated after PayPal's idempotency window", async () => {
  const db = newDb(); seedProfile(db);
  const env = baseEnv(db);
  let orderPosts = 0;
  const restore = installFakePaypal(url => {
    if (url.pathname.endsWith("/v2/checkout/orders")) {
      orderPosts++;
      throw new Error("simulated unknown PayPal create outcome");
    }
    return Response.json({});
  });
  try {
    await assert.rejects(() => createSpotlightCheckout(env, profileId(), "SPOTLIGHT_PREMIUM", NOW));
    await assert.rejects(() => createSpotlightCheckout(env, profileId(), "SPOTLIGHT_PREMIUM", NOW + 6 * 60 * 60),
      (error: any) => error instanceof HttpError && error.code === "checkout_needs_review");
    await assert.rejects(() => createSpotlightCheckout(env, profileId(), "SPOTLIGHT_PREMIUM", NOW + 6 * 60 * 60 + 1),
      (error: any) => error instanceof HttpError && error.code === "checkout_already_open");
    assert.equal(orderPosts, 1);
    assert.equal(purchaseRow(db, (db.raw.prepare("SELECT id FROM spotlight_purchases").get() as any).id).status, "review");
  } finally { restore(); }
});

await test("concurrent checkout creation produces one local purchase and at most one PayPal order", async () => {
  const db = newDb(); seedProfile(db);
  const env = baseEnv(db);
  let orderPosts = 0;
  const restore = installFakePaypal((url, init) => {
    if (url.pathname.endsWith("/v2/checkout/orders")) {
      orderPosts++;
      return createdOrderResponse(init, "ORDER-ONE");
    }
    return Response.json({});
  });
  try {
    const attempts = await Promise.allSettled([
      createSpotlightCheckout(env, profileId(), "SPOTLIGHT_FEATURED", NOW),
      createSpotlightCheckout(env, profileId(), "SPOTLIGHT_FEATURED", NOW),
    ]);
    assert.equal(attempts.filter(result => result.status === "fulfilled").length, 1);
    assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_purchases").get() as any).c, 1);
    assert.equal(orderPosts, 1);
  } finally { restore(); }
});

await test("expired membership preserves history and allows a fresh checkout", async () => {
  const db = newDb(); seedProfile(db);
  const oldPurchase = seedPurchase(db, { id: "expired-old", profile: profileId(), status: "completed", completedAt: NOW - 31 * DAY });
  seedMembership(db, oldPurchase, "active", NOW - 31 * DAY);
  db.raw.prepare("UPDATE spotlight_memberships SET expires_at=? WHERE purchase_id=?").run(NOW - 1, oldPurchase.id);
  const expiredCount = await expireSpotlightMemberships({ DB: db } as never, NOW);
  assert.equal(expiredCount, 1);
  const expired = db.raw.prepare("SELECT state,tier,activated_at,expires_at FROM spotlight_memberships WHERE purchase_id=?").get(oldPurchase.id) as any;
  assert.equal(expired.state, "expired");
  assert.equal(effectiveTier({ tier: expired.tier, state: expired.state, activatedAt: expired.activated_at, expiresAt: expired.expires_at }, {
    published: true, listingExpiresAt: NOW + DAY, suspended: false,
  }, NOW), "free");
  assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_membership_events WHERE membership_id=? AND action='expire'").get(`membership-${oldPurchase.id}`) as any).c, 1);
  assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_profiles WHERE id=?").get(profileId()) as any).c, 1);
  const env = baseEnv(db);
  const restore = installFakePaypal((url, init) => url.pathname.endsWith("/v2/checkout/orders")
    ? createdOrderResponse(init, "ORDER-REPURCHASE")
    : Response.json({}));
  try {
    const next = await createSpotlightCheckout(env, profileId(), "SPOTLIGHT_FEATURED", NOW);
    assert.notEqual(next.purchaseId, oldPurchase.id);
    assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_purchases WHERE profile_id=?").get(profileId()) as any).c, 2);
  } finally { restore(); }
});

await test("an expired membership can be repurchased before the scheduled expiry sweep runs", async () => {
  const db = newDb(); seedProfile(db);
  const old = seedPurchase(db, { id: "unswept-expiry", status: "completed", completedAt: NOW - 31 * DAY });
  seedMembership(db, old, "active", NOW - 31 * DAY);
  const env = baseEnv(db);
  const restore = installFakePaypal((url, init) => url.pathname.endsWith("/v2/checkout/orders")
    ? createdOrderResponse(init, "ORDER-AFTER-EXPIRY")
    : Response.json({}));
  try {
    const checkout = await createSpotlightCheckout(env, profileId(), "SPOTLIGHT_PREMIUM", NOW);
    assert.notEqual(checkout.purchaseId, old.id);
    assert.equal((db.raw.prepare("SELECT state FROM spotlight_memberships WHERE purchase_id=?").get(old.id) as any).state, "expired");
    assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_membership_events WHERE membership_id=? AND action='expire'").get(`membership-${old.id}`) as any).c, 1);
  } finally { restore(); }
});

await test("active and awaiting-review memberships block checkouts, while rejected memberships record refund due", async () => {
  for (const state of ["awaiting_review", "active"] as const) {
    const db = newDb(); seedProfile(db);
    const purchase = seedPurchase(db, { id: `blocked-${state}`, status: "completed", completedAt: NOW });
    seedMembership(db, purchase, state, NOW);
    const env = baseEnv(db);
    await assert.rejects(() => createSpotlightCheckout(env, profileId(), "SPOTLIGHT_PREMIUM", NOW),
      (error: any) => error instanceof HttpError && error.status === 409 && error.code === "membership_already_live");
  }
  const db = newDb(); seedProfile(db);
  const purchase = seedPurchase(db, { id: "reject", status: "completed", completedAt: NOW });
  seedMembership(db, purchase, "awaiting_review", NOW);
  await rejectSpotlightMembership({ DB: db } as never, `membership-${purchase.id}`, "admin", "Not eligible", NOW);
  const membership = db.raw.prepare("SELECT state,resolution FROM spotlight_memberships WHERE purchase_id=?").get(purchase.id) as any;
  assert.deepEqual([membership.state, membership.resolution], ["rejected", "refund_due"]);
  assert.equal(purchaseRow(db, purchase.id).note, "admin_rejected");
});

await test("approval starts the 30-day term only after the admin publishes the profile", async () => {
  const db = newDb(); seedProfile(db);
  const purchase = seedPurchase(db, { id: "approve", status: "completed", completedAt: NOW });
  seedMembership(db, purchase, "awaiting_review", NOW);
  await approveSpotlightMembership({ DB: db } as never, `membership-${purchase.id}`, "admin", NOW + 5 * DAY);
  const membership = db.raw.prepare("SELECT state,activated_at,expires_at FROM spotlight_memberships WHERE purchase_id=?").get(purchase.id) as any;
  assert.deepEqual([membership.state, membership.activated_at, membership.expires_at], ["active", NOW + 5 * DAY, NOW + 35 * DAY]);
  await assert.rejects(() => approveSpotlightMembership({ DB: db } as never, `membership-${purchase.id}`, "admin", NOW + 6 * DAY),
    (error: any) => error instanceof HttpError && error.status === 409);
});

await test("a full refund revokes active benefits and resolves a rejected membership", async () => {
  const db = newDb(); seedProfile(db);
  const purchase = seedPurchase(db, { id: "full-refund", status: "completed", completedAt: NOW });
  seedMembership(db, purchase, "active", NOW);
  const receiptId = await seedVerifiedReceipt(db, purchase);
  const env = baseEnv(db);
  const restore = installFakePaypal(() => Response.json({}));
  try {
    const event = {
      id: "EV-FULL-REFUND", event_type: "PAYMENT.CAPTURE.REFUNDED",
      resource: {
        id: purchase.captureId, custom_id: purchase.reference, amount: { value: "5.00", currency_code: "USD" },
        seller_payable_breakdown: { total_refunded_amount: { value: "5.00", currency_code: "USD" } },
        supplementary_data: { related_ids: { order_id: purchase.orderId } },
      },
    };
    assert.equal((await handleSpotlightPaypalWebhook(env, webhookRequest(event), NOW, () => NOW)).handled, true);
    const updated = purchaseRow(db, purchase.id);
    const membership = db.raw.prepare("SELECT state,resolution FROM spotlight_memberships WHERE purchase_id=?").get(purchase.id) as any;
    assert.deepEqual([updated.status, updated.refunded_cents], ["refunded", 500]);
    assert.deepEqual([membership.state, membership.resolution], ["revoked", "refunded"]);
    assert.equal((await getReceiptView({ DB: db } as never, receiptId, testOwnerHash(purchase.profile)))?.paymentStatus, "refunded");
    assert.equal(effectiveTier({ tier: "premium", state: membership.state, activatedAt: NOW, expiresAt: NOW + 30 * DAY }, {
      published: true, listingExpiresAt: NOW + 60 * DAY, suspended: false,
    }, NOW), "free");
    const lateCapture = validCaptureEvent(purchase, "EV-LATE-AFTER-REFUND");
    assert.equal((await handleSpotlightPaypalWebhook(env, webhookRequest(lateCapture), NOW + 1, () => NOW + 1)).handled, true);
    assert.equal(purchaseRow(db, purchase.id).status, "refunded");
    assert.equal((db.raw.prepare("SELECT state FROM spotlight_memberships WHERE purchase_id=?").get(purchase.id) as any).state, "revoked");

    const rejected = seedPurchase(db, { id: "rejected-refund", profile: profileId(2), status: "completed", completedAt: NOW });
    seedProfile(db, profileId(2));
    seedMembership(db, rejected, "awaiting_review", NOW);
    await rejectSpotlightMembership({ DB: db } as never, `membership-${rejected.id}`, "admin", "Rejected", NOW);
    db.raw.prepare("UPDATE spotlight_purchases SET paypal_capture_id=? WHERE id=?").run("CAP-rejected", rejected.id);
    const rejectedEvent = {
      id: "EV-REJECTED-REFUND", event_type: "PAYMENT.CAPTURE.REFUNDED",
      resource: {
        id: "CAP-rejected", custom_id: rejected.reference, amount: { value: "5.00", currency_code: "USD" },
        seller_payable_breakdown: { total_refunded_amount: { value: "5.00", currency_code: "USD" } },
        supplementary_data: { related_ids: { order_id: rejected.orderId } },
      },
    };
    assert.equal((await handleSpotlightPaypalWebhook(env, webhookRequest(rejectedEvent), NOW + 1, () => NOW + 1)).handled, true);
    assert.equal((db.raw.prepare("SELECT resolution FROM spotlight_memberships WHERE purchase_id=?").get(rejected.id) as any).resolution, "refunded");
  } finally { restore(); }
});

await test("partial refunds revoke benefits into a refund-review state and preserve cumulative totals", async () => {
  const db = newDb(); seedProfile(db);
  const purchase = seedPurchase(db, { id: "partial", status: "completed", completedAt: NOW });
  seedMembership(db, purchase, "active", NOW);
  const env = baseEnv(db);
  const restore = installFakePaypal(() => Response.json({}));
  try {
    const event = (id: string, value: string) => ({
      id, event_type: "PAYMENT.CAPTURE.REFUNDED",
      resource: {
        id: purchase.captureId, custom_id: purchase.reference, amount: { value, currency_code: "USD" },
        seller_payable_breakdown: { total_refunded_amount: { value, currency_code: "USD" } },
        supplementary_data: { related_ids: { order_id: purchase.orderId } },
      },
    });
    assert.equal((await handleSpotlightPaypalWebhook(env, webhookRequest(event("EV-PARTIAL", "2.00")), NOW, () => NOW)).reason, "partial_refund_review");
    const partial = purchaseRow(db, purchase.id);
    const membership = db.raw.prepare("SELECT state,resolution FROM spotlight_memberships WHERE purchase_id=?").get(purchase.id) as any;
    assert.deepEqual([partial.status, partial.refunded_cents, partial.note], ["partially_refunded", 200, "partial_refund_review"]);
    assert.deepEqual([membership.state, membership.resolution], ["revoked", "refund_due"]);
    assert.equal((await handleSpotlightPaypalWebhook(env, webhookRequest(event("EV-FULL-AFTER-PARTIAL", "5.00")), NOW + 1, () => NOW + 1)).handled, true);
    assert.deepEqual([purchaseRow(db, purchase.id).status, purchaseRow(db, purchase.id).refunded_cents], ["refunded", 500]);
  } finally { restore(); }
});

await test("unverifiable refund currency revokes benefits and holds payment for review", async () => {
  const db = newDb(); seedProfile(db);
  const purchase = seedPurchase(db, { id: "bad-refund", status: "completed", completedAt: NOW });
  seedMembership(db, purchase, "active", NOW);
  const env = baseEnv(db);
  const restore = installFakePaypal(() => Response.json({}));
  try {
    const event = {
      id: "EV-BAD-REFUND", event_type: "PAYMENT.CAPTURE.REFUNDED",
      resource: {
        id: purchase.captureId, custom_id: purchase.reference,
        amount: { value: "2.00", currency_code: "ZAR" },
        seller_payable_breakdown: { total_refunded_amount: { value: "2.00", currency_code: "ZAR" } },
        supplementary_data: { related_ids: { order_id: purchase.orderId } },
      },
    };
    assert.equal((await handleSpotlightPaypalWebhook(env, webhookRequest(event), NOW, () => NOW)).handled, true);
    assert.deepEqual([purchaseRow(db, purchase.id).status, purchaseRow(db, purchase.id).note], ["review", "refund_verification_failed"]);
    const membership = db.raw.prepare("SELECT state,resolution FROM spotlight_memberships WHERE purchase_id=?").get(purchase.id) as any;
    assert.deepEqual([membership.state, membership.resolution], ["revoked", "refund_due"]);
  } finally { restore(); }
});

await test("capture reversal revokes entitlement; disputes follow documented outcome lifecycle", async () => {
  // 1. PAYMENT.CAPTURE.REVERSED immediately reverses and revokes.
  {
    const db = newDb(); seedProfile(db);
    const purchase = seedPurchase(db, { id: "negative-EV-REVERSAL", status: "completed", completedAt: NOW });
    seedMembership(db, purchase, "active", NOW);
    const env = baseEnv(db);
    const restore = installFakePaypal(() => Response.json({}));
    try {
      const event = {
        id: "EV-REVERSAL", event_type: "PAYMENT.CAPTURE.REVERSED",
        resource: {
          id: purchase.captureId, custom_id: purchase.reference,
          seller_transaction_id: purchase.captureId,
          supplementary_data: { related_ids: { order_id: purchase.orderId } },
        },
      };
      assert.equal((await handleSpotlightPaypalWebhook(env, webhookRequest(event), NOW, () => NOW)).handled, true);
      assert.deepEqual([purchaseRow(db, purchase.id).status, purchaseRow(db, purchase.id).reversed_cents], ["reversed", 500]);
      const membership = db.raw.prepare("SELECT state,resolution FROM spotlight_memberships WHERE purchase_id=?").get(purchase.id) as any;
      assert.deepEqual([membership.state, membership.resolution], ["revoked", "disputed"]);
    } finally { restore(); }
  }
  // 2. CUSTOMER.DISPUTE.CREATED holds for review (does not reverse), and RESOLVED_SELLER_FAVOUR restores.
  {
    const db = newDb(); seedProfile(db);
    const purchase = seedPurchase(db, { id: "dispute-seller-win", status: "completed", completedAt: NOW });
    seedMembership(db, purchase, "active", NOW);
    const before = db.raw.prepare("SELECT expires_at FROM spotlight_memberships WHERE purchase_id=?").get(purchase.id) as any;
    const env = baseEnv(db);
    const restore = installFakePaypal(() => Response.json({}));
    try {
      const created = {
        id: "EV-DISP-OPEN", event_type: "CUSTOMER.DISPUTE.CREATED",
        resource: {
          id: "DISPUTE-1", custom_id: purchase.reference,
          seller_transaction_id: purchase.captureId,
          supplementary_data: { related_ids: { order_id: purchase.orderId } },
        },
      };
      assert.equal((await handleSpotlightPaypalWebhook(env, webhookRequest(created), NOW, () => NOW)).handled, true);
      assert.deepEqual([purchaseRow(db, purchase.id).status, purchaseRow(db, purchase.id).reversed_cents, purchaseRow(db, purchase.id).note], ["review", 0, "dispute_open"]);
      const resolved = {
        id: "EV-DISP-SELLER", event_type: "CUSTOMER.DISPUTE.RESOLVED",
        resource: {
          id: "DISPUTE-1", custom_id: purchase.reference,
          seller_transaction_id: purchase.captureId,
          dispute_outcome: { outcome_code: "RESOLVED_SELLER_FAVOUR" },
          supplementary_data: { related_ids: { order_id: purchase.orderId } },
        },
      };
      assert.equal((await handleSpotlightPaypalWebhook(env, webhookRequest(resolved), NOW + 10, () => NOW + 10)).handled, true);
      assert.equal(purchaseRow(db, purchase.id).status, "completed");
      const after = db.raw.prepare("SELECT state,expires_at FROM spotlight_memberships WHERE purchase_id=?").get(purchase.id) as any;
      assert.deepEqual([after.state, after.expires_at], ["active", before.expires_at]);
    } finally { restore(); }
  }
  // 3. RESOLVED_BUYER_FAVOUR reverses and revokes; unknown outcome holds for review.
  {
    const db = newDb(); seedProfile(db);
    const purchase = seedPurchase(db, { id: "dispute-buyer-win", status: "completed", completedAt: NOW });
    seedMembership(db, purchase, "active", NOW);
    const env = baseEnv(db);
    const restore = installFakePaypal(() => Response.json({}));
    try {
      const resolved = {
        id: "EV-DISP-BUYER", event_type: "CUSTOMER.DISPUTE.RESOLVED",
        resource: {
          id: "DISPUTE-2", custom_id: purchase.reference,
          seller_transaction_id: purchase.captureId,
          dispute_outcome: { outcome_code: "RESOLVED_BUYER_FAVOUR" },
          supplementary_data: { related_ids: { order_id: purchase.orderId } },
        },
      };
      assert.equal((await handleSpotlightPaypalWebhook(env, webhookRequest(resolved), NOW, () => NOW)).handled, true);
      assert.deepEqual([purchaseRow(db, purchase.id).status, purchaseRow(db, purchase.id).reversed_cents], ["reversed", 500]);
      const membership = db.raw.prepare("SELECT state,resolution FROM spotlight_memberships WHERE purchase_id=?").get(purchase.id) as any;
      assert.deepEqual([membership.state, membership.resolution], ["revoked", "disputed"]);
    } finally { restore(); }
  }
});

await test("receipts remain unique when payment reconciliation is retried", async () => {
  const db = newDb(); seedProfile(db);
  const purchase = seedPurchase(db, { id: "receipt-idempotent", status: "approved" });
  const env = baseEnv(db);
  const restore = installFakePaypal(url => url.pathname.endsWith(`/v2/checkout/orders/${purchase.orderId}`)
    ? Response.json(apiCapture(purchase))
    : Response.json({}));
  try {
    await reconcileSpotlightPurchase(env, purchase.id, NOW, () => NOW);
    await reconcileSpotlightPurchase(env, purchase.id, NOW + 1, () => NOW + 1);
    assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_receipts WHERE purchase_id=?").get(purchase.id) as any).c, 1);
    const row = db.raw.prepare("SELECT product_name,amount_cents,currency FROM spotlight_receipts WHERE purchase_id=?").get(purchase.id) as any;
    assert.deepEqual([row.product_name, row.amount_cents, row.currency], ["Premium Spotlight", 500, "USD"]);
  } finally { restore(); }
});

await test("the PayPal adapter removes Learning-specific payment errors", async () => {
  const { paypalFetch } = await import("../src/spotlight-membership/paypal-transport.ts");
  const oldError = console.error;
  const restore = installFakePaypal(() => { throw new Error("network unavailable"); });
  console.error = () => {};
  try {
    await assert.rejects(() => paypalFetch("https://api-m.sandbox.paypal.com/test", { method: "GET" }),
      (error: any) => error instanceof HttpError && !/certificate|skip this step/i.test(error.message) && /Spotlight/.test(error.message));
  } finally { console.error = oldError; restore(); }
});

await test("PUBLIC_ORIGIN validation fails before creating purchases, leases or PayPal orders", async () => {
  const cases = [
    { label: "missing PUBLIC_ORIGIN", flags: { PUBLIC_ORIGIN: "" }, code: "missing_public_origin" },
    { label: "malformed PUBLIC_ORIGIN", flags: { PUBLIC_ORIGIN: "not-a-valid-url" }, code: "invalid_public_origin" },
    {
      label: "HTTP origin in live mode",
      flags: { PAYPAL_ENV: "live", SPOTLIGHT_PAYMENTS_ALLOW_LIVE: "1", PUBLIC_ORIGIN: "http://www.boztik.com" },
      code: "invalid_public_origin",
    },
  ];
  for (const item of cases) {
    const db = newDb(); seedProfile(db);
    let paypalCalls = 0;
    const restore = installFakePaypal(() => { paypalCalls++; return Response.json({}); });
    try {
      const env = baseEnv(db, item.flags);
      await assert.rejects(
        () => createSpotlightCheckout(env, profileId(), "SPOTLIGHT_PREMIUM", NOW),
        (error: any) => error instanceof HttpError && error.status === 500 && error.code === item.code,
        item.label,
      );
      assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_purchases").get() as any).c, 0, item.label);
      assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_purchases WHERE checkout_create_token IS NOT NULL").get() as any).c, 0, item.label);
      assert.equal(paypalCalls, 0, item.label);
    } finally { restore(); }
  }
});

console.log(passed + " Spotlight payment tests passed");
