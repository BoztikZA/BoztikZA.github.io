// Spotlight membership foundation: catalogue, benefit matrix, effective-tier eligibility, serials, receipts and the
// database constraints that back them. Runs every migration against an in-memory SQLite database (no network).
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import {
  SPOTLIGHT_BENEFITS, SPOTLIGHT_PRODUCTS, SPOTLIGHT_TERM_DAYS, SPOTLIGHT_TERM_SECONDS, getSpotlightProduct, productForTier, tierHasBenefit, type SpotlightBenefit, type SpotlightTier,
} from "../src/spotlight-membership/catalogue.ts";
import { effectiveTier, hasBenefit, membershipExpiry, type MembershipFacts, type ProfileFacts } from "../src/spotlight-membership/eligibility.ts";
import { ensureCustomerSerial, formatCustomerSerial, formatReceiptNumber, nextCounter } from "../src/spotlight-membership/serials.ts";
import { getReceiptView, issueReceipt } from "../src/spotlight-membership/receipts.ts";

class Statement {
  args: unknown[] = [];
  constructor(readonly db: TestD1, readonly sql: string) {}
  bind(...args: unknown[]) { this.args = args; return this; }
  async first() { return (this.db.raw.prepare(this.sql).get(...(this.args as never[])) as any) ?? null; }
  async all() { return { results: this.db.raw.prepare(this.sql).all(...(this.args as never[])) as any[] }; }
  async run() { const r = this.db.raw.prepare(this.sql).run(...(this.args as never[])); return { meta: { changes: Number(r.changes) } }; }
}
class TestD1 {
  raw = new DatabaseSync(":memory:");
  prepare(sql: string) { return new Statement(this, sql); }
  async batch(statements: Statement[]) {
    const out: unknown[] = []; this.raw.exec("BEGIN");
    try { for (const s of statements) out.push(await s.run()); this.raw.exec("COMMIT"); return out; } catch (e) { this.raw.exec("ROLLBACK"); throw e; }
  }
}
const migrations = new URL("../migrations/", import.meta.url);
const newDb = () => {
  const db = new TestD1();
  for (const f of readdirSync(migrations).filter((n) => n.endsWith(".sql")).sort()) db.raw.exec(readFileSync(new URL(f, migrations), "utf8"));
  return db;
};
let passed = 0;
const test = async (name: string, fn: () => void | Promise<void>) => { await fn(); passed += 1; console.log("  ok  " + name); };
const NOW = 1_800_000_000;
const DAY = 86400;
const ownerHash = (id: string) => "owner-hash-" + id;

// ---------------------------------------------------------------- catalogue
await test("catalogue: exactly two paid products at USD 2 and USD 5, one-time, 30 days", () => {
  assert.deepEqual(Object.keys(SPOTLIGHT_PRODUCTS).sort(), ["SPOTLIGHT_FEATURED", "SPOTLIGHT_PREMIUM"]);
  assert.equal(SPOTLIGHT_PRODUCTS.SPOTLIGHT_FEATURED.priceCents, 200);
  assert.equal(SPOTLIGHT_PRODUCTS.SPOTLIGHT_PREMIUM.priceCents, 500);
  for (const p of Object.values(SPOTLIGHT_PRODUCTS)) {
    assert.equal(p.currency, "USD");
    assert.equal(p.termDays, 30);
    assert.equal(p.recurring, false, "there is no subscription or automatic renewal");
  }
  assert.equal(SPOTLIGHT_TERM_DAYS, 30);
  assert.equal(SPOTLIGHT_TERM_SECONDS, 30 * DAY);
});
await test("catalogue: the table is frozen so no code path can change a price at runtime", () => {
  assert.ok(Object.isFrozen(SPOTLIGHT_PRODUCTS));
  assert.throws(() => { "use strict"; (SPOTLIGHT_PRODUCTS.SPOTLIGHT_PREMIUM as { priceCents: number }).priceCents = 1; });
});
await test("catalogue: lookup accepts only the two product codes (browser input is never trusted)", () => {
  assert.equal(getSpotlightProduct("SPOTLIGHT_FEATURED").tier, "featured");
  assert.equal(getSpotlightProduct("SPOTLIGHT_PREMIUM").tier, "premium");
  for (const bad of ["spotlight_featured", "SPOTLIGHT_GOLD", "", null, undefined, 5, {}, [], "__proto__", "constructor", "toString", "hasOwnProperty"]) {
    assert.throws(() => getSpotlightProduct(bad), (e: any) => e.status === 400 && e.code === "unknown_product", String(bad));
  }
});
await test("catalogue: tier -> product mapping, and free has no product", () => {
  assert.equal(productForTier("featured").code, "SPOTLIGHT_FEATURED");
  assert.equal(productForTier("premium").code, "SPOTLIGHT_PREMIUM");
  assert.throws(() => productForTier("free" as never));
});

// ---------------------------------------------------------------- benefit matrix (single source of truth for UI and server)
const MATRIX: Record<SpotlightBenefit, SpotlightTier[]> = {
  publicProfile: ["free", "featured", "premium"],
  directoryListing: ["free", "featured", "premium"],
  profileSharing: ["free", "featured", "premium"],
  featuredBadge: ["featured"],
  premiumBadge: ["premium"],
  priorityPlacement: ["featured", "premium"],
  homepageFeaturedStrip: ["featured"],
  homepagePremiumCarousel: ["premium"],
  enhancedGallery: ["premium"],
  premiumPopup: ["premium"],
  socialPromotionEligibility: ["premium"],
  creatorOfTheWeekEligibility: ["premium"],
};
await test("benefits: the matrix lists every benefit and matches the product brief exactly", () => {
  assert.deepEqual([...SPOTLIGHT_BENEFITS].sort(), Object.keys(MATRIX).sort());
  for (const [benefit, tiers] of Object.entries(MATRIX) as [SpotlightBenefit, SpotlightTier[]][]) {
    for (const tier of ["free", "featured", "premium"] as SpotlightTier[]) {
      assert.equal(tierHasBenefit(tier, benefit), tiers.includes(tier), `${tier} / ${benefit}`);
    }
  }
});
await test("benefits: Free never gets any paid promotion, badge or eligibility", () => {
  for (const b of ["featuredBadge", "premiumBadge", "priorityPlacement", "homepageFeaturedStrip", "homepagePremiumCarousel", "premiumPopup", "socialPromotionEligibility", "creatorOfTheWeekEligibility"] as SpotlightBenefit[]) {
    assert.equal(tierHasBenefit("free", b), false, b);
  }
});
await test("benefits: Featured gets none of the Premium-only benefits", () => {
  for (const b of ["homepagePremiumCarousel", "premiumPopup", "socialPromotionEligibility", "creatorOfTheWeekEligibility", "enhancedGallery"] as SpotlightBenefit[]) {
    assert.equal(tierHasBenefit("featured", b), false, b);
  }
});
await test("benefits: unknown tier or benefit fails closed", () => {
  assert.equal(tierHasBenefit("gold" as never, "publicProfile"), false);
  assert.equal(tierHasBenefit("premium", "toString" as never), false);
  assert.equal(tierHasBenefit("premium", "__proto__" as never), false);
});

// ---------------------------------------------------------------- effective tier
const liveProfile: ProfileFacts = { published: true, listingExpiresAt: NOW + 20 * DAY, suspended: false };
const active = (tier: "featured" | "premium", activatedAt = NOW - 5 * DAY): MembershipFacts => ({ tier, state: "active", activatedAt, expiresAt: membershipExpiry(activatedAt, 30) });
await test("eligibility: expiry is exactly 30 days after activation, not after payment", () => {
  assert.equal(membershipExpiry(NOW, 30), NOW + 30 * DAY);
});
await test("eligibility: no membership means Free", () => assert.equal(effectiveTier(null, liveProfile, NOW), "free"));
await test("eligibility: an active in-term membership yields its tier", () => {
  assert.equal(effectiveTier(active("featured"), liveProfile, NOW), "featured");
  assert.equal(effectiveTier(active("premium"), liveProfile, NOW), "premium");
});
await test("eligibility: paid but awaiting review is still Free (payment is not approval)", () => {
  assert.equal(effectiveTier({ tier: "premium", state: "awaiting_review", activatedAt: null, expiresAt: null }, liveProfile, NOW), "free");
});
await test("eligibility: the expiry instant itself is already expired; one second earlier is not", () => {
  const m = active("premium", NOW - 30 * DAY);
  assert.equal(effectiveTier(m, liveProfile, NOW - 1), "premium");
  assert.equal(effectiveTier(m, liveProfile, NOW), "free");
});
await test("eligibility: an 'active' row whose date has passed is expired even before the cron flips its state", () => {
  assert.equal(effectiveTier(active("premium", NOW - 31 * DAY), liveProfile, NOW), "free");
});
await test("eligibility: expired, rejected and revoked memberships are Free", () => {
  for (const state of ["expired", "rejected", "revoked"] as const) {
    assert.equal(effectiveTier({ tier: "premium", state, activatedAt: NOW - DAY, expiresAt: NOW + DAY }, liveProfile, NOW), "free", state);
  }
});
await test("eligibility: an active row with a missing or inconsistent clock fails closed", () => {
  assert.equal(effectiveTier({ tier: "premium", state: "active", activatedAt: null, expiresAt: null }, liveProfile, NOW), "free");
  assert.equal(effectiveTier({ tier: "premium", state: "active", activatedAt: NOW, expiresAt: null }, liveProfile, NOW), "free");
  assert.equal(effectiveTier({ tier: "premium", state: "active", activatedAt: NOW, expiresAt: Number.NaN }, liveProfile, NOW), "free");
});
await test("eligibility: unpublished, suspended or lapsed-listing profiles lose paid placement (membership untouched)", () => {
  const m = active("premium");
  assert.equal(effectiveTier(m, { ...liveProfile, published: false }, NOW), "free");
  assert.equal(effectiveTier(m, { ...liveProfile, suspended: true }, NOW), "free");
  assert.equal(effectiveTier(m, { ...liveProfile, listingExpiresAt: NOW - 1 }, NOW), "free");
  assert.equal(effectiveTier(m, { ...liveProfile, listingExpiresAt: null }, NOW), "premium", "a listing with no expiry stays live");
});
await test("eligibility: hasBenefit combines tier state and the matrix (expired Premium is not popup / carousel / Creator eligible)", () => {
  const m = active("premium");
  for (const b of ["homepagePremiumCarousel", "premiumPopup", "creatorOfTheWeekEligibility", "socialPromotionEligibility"] as SpotlightBenefit[]) {
    assert.equal(hasBenefit(b, m, liveProfile, NOW), true, b);
    assert.equal(hasBenefit(b, m, liveProfile, NOW + 40 * DAY), false, b + " after expiry");
    assert.equal(hasBenefit(b, null, liveProfile, NOW), false, b + " free");
    assert.equal(hasBenefit(b, active("featured"), liveProfile, NOW), false, b + " featured");
  }
  assert.equal(hasBenefit("publicProfile", null, liveProfile, NOW), true);
});

// ---------------------------------------------------------------- serials
await test("serials: formats are BZ-SP-000001 and BZ-RC-000001 with at least six digits and no truncation", () => {
  assert.equal(formatCustomerSerial(1), "BZ-SP-000001");
  assert.equal(formatReceiptNumber(1), "BZ-RC-000001");
  assert.equal(formatCustomerSerial(999999), "BZ-SP-999999");
  assert.equal(formatReceiptNumber(1234567), "BZ-RC-1234567");
  for (const bad of [0, -1, 1.5, Number.NaN, Infinity, "1" as never]) assert.throws(() => formatReceiptNumber(bad as number));
});
await test("serials: the counter hands out strictly increasing numbers and 200 concurrent callers never collide", async () => {
  const db = newDb(); const env = { DB: db } as never;
  assert.equal(await nextCounter(env, "receipt"), 1);
  assert.equal(await nextCounter(env, "receipt"), 2);
  assert.equal(await nextCounter(env, "customer"), 1, "counters are independent");
  const numbers = await Promise.all(Array.from({ length: 200 }, () => nextCounter(env, "receipt")));
  assert.equal(new Set(numbers).size, 200);
  assert.deepEqual([...numbers].sort((a, b) => a - b), Array.from({ length: 200 }, (_, i) => i + 3));
});
await test("serials: an unknown counter name is rejected, not created", async () => {
  const db = newDb(); const env = { DB: db } as never;
  await assert.rejects(() => nextCounter(env, "admin" as never));
  assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_counters").get() as any).c, 2);
});
await test("serials: a profile gets one stable customer serial, distinct profiles get distinct ones, even concurrently", async () => {
  const db = newDb(); const env = { DB: db } as never;
  const same = await Promise.all(Array.from({ length: 20 }, () => ensureCustomerSerial(env, "profileA", NOW)));
  assert.equal(new Set(same).size, 1, "twenty racing callers must agree on one serial");
  assert.match(same[0]!, /^BZ-SP-\d{6,}$/);
  assert.equal(await ensureCustomerSerial(env, "profileA", NOW + 99), same[0], "stable on later calls");
  const others = await Promise.all(Array.from({ length: 30 }, (_, i) => ensureCustomerSerial(env, "p" + i, NOW)));
  assert.equal(new Set([...others, same[0]]).size, 31);
  assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_customers").get() as any).c, 31);
});
await test("serials: the customer cannot choose a serial (invalid profile ids are refused)", async () => {
  const env = { DB: newDb() } as never;
  for (const bad of ["", " ", "a".repeat(80), "x'; DROP TABLE spotlight_customers;--", null, undefined]) {
    await assert.rejects(() => ensureCustomerSerial(env, bad as never, NOW), undefined, String(bad));
  }
});

// ---------------------------------------------------------------- receipts
const seedProfile = (db: TestD1, id: string) =>
  db.raw.prepare("INSERT INTO spotlight_profiles(id,slug,display_name,tagline,description,category,contact_email,status,application_status,created_at,updated_at,published_at,listing_expires_at,owner_token_hash) VALUES(?,?,?,?,?,?,?,'published','published',?,?,?,?,?)")
    .run(id, "s-" + id, "Studio " + id, "t", "A description that is long enough.", "creator", id + "@example.test", NOW - DAY, NOW - DAY, NOW - DAY, NOW + 20 * DAY, ownerHash(id));
const seedPurchase = (db: TestD1, o: { id: string; profile: string; product?: string; status?: string; completedAt?: number | null; refunded?: number; capture?: string | null }) =>
  db.raw.prepare("INSERT INTO spotlight_purchases(id,reference,profile_id,profile_name,product,amount_cents,paypal_order_id,paypal_capture_id,status,refunded_cents,created_at,updated_at,completed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(o.id, "BZS-" + o.id.toUpperCase().padEnd(12, "X").slice(0, 4) + "-AAAA-BBBB", o.profile, "Studio " + o.profile, o.product ?? "SPOTLIGHT_PREMIUM", (o.product ?? "SPOTLIGHT_PREMIUM") === "SPOTLIGHT_PREMIUM" ? 500 : 200,
      "ORDER-" + o.id, o.capture === undefined ? "CAP-" + o.id : o.capture, o.status ?? "completed", o.refunded ?? 0, NOW - 100, NOW - 100, o.completedAt === undefined ? NOW - 50 : o.completedAt);

await test("receipts: refused for a purchase PayPal has not verified (pending, failed, review, abandoned, or unknown)", async () => {
  const db = newDb(); const env = { DB: db } as never;
  for (const status of ["pending", "approved", "failed", "review", "abandoned"]) {
    const profile = "p-" + status;
    seedProfile(db, profile);
    seedPurchase(db, { id: "x" + status, profile, status, completedAt: null, capture: null });
    await assert.rejects(() => issueReceipt(env, "x" + status, NOW), (e: any) => e.status === 409 && e.code === "payment_not_verified", status);
  }
  await assert.rejects(() => issueReceipt(env, "missing", NOW), (e: any) => e.status === 404);
  assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_receipts").get() as any).c, 0);
  assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_customers").get() as any).c, 0, "no serial is minted for an unpaid attempt");
});
await test("receipts: a verified purchase gets exactly one receipt even when 25 duplicate webhooks race", async () => {
  const db = newDb(); const env = { DB: db } as never; seedProfile(db, "p1"); seedPurchase(db, { id: "buy1", profile: "p1" });
  const all = await Promise.all(Array.from({ length: 25 }, () => issueReceipt(env, "buy1", NOW)));
  assert.equal(new Set(all.map((r) => r.receipt_number)).size, 1);
  assert.equal(new Set(all.map((r) => r.id)).size, 1);
  assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_receipts").get() as any).c, 1);
  assert.match(all[0]!.receipt_number, /^BZ-RC-\d{6,}$/);
  assert.match(all[0]!.user_serial, /^BZ-SP-\d{6,}$/);
});
await test("receipts: receipt numbers are unique across purchases; the customer serial is reused for the same profile", async () => {
  const db = newDb(); const env = { DB: db } as never; seedProfile(db, "p1"); seedProfile(db, "p2");
  seedPurchase(db, { id: "a1", profile: "p1" }); seedPurchase(db, { id: "a2", profile: "p1", product: "SPOTLIGHT_FEATURED" }); seedPurchase(db, { id: "b1", profile: "p2" });
  const [r1, r2, r3] = await Promise.all([issueReceipt(env, "a1", NOW), issueReceipt(env, "a2", NOW), issueReceipt(env, "b1", NOW)]);
  assert.equal(new Set([r1!.receipt_number, r2!.receipt_number, r3!.receipt_number]).size, 3);
  assert.equal(r1!.user_serial, r2!.user_serial, "same customer, same serial");
  assert.notEqual(r1!.user_serial, r3!.user_serial, "different customer, different serial");
});
await test("receipts: the stored receipt carries the catalogue price and product name, never browser data", async () => {
  const db = newDb(); const env = { DB: db } as never; seedProfile(db, "p1");
  seedPurchase(db, { id: "f1", profile: "p1", product: "SPOTLIGHT_FEATURED" }); seedPurchase(db, { id: "g1", profile: "p1", product: "SPOTLIGHT_PREMIUM" });
  const f = await issueReceipt(env, "f1", NOW); const g = await issueReceipt(env, "g1", NOW);
  assert.deepEqual([f.product_name, f.amount_cents, f.currency, f.term_days], ["Featured Spotlight", 200, "USD", 30]);
  assert.deepEqual([g.product_name, g.amount_cents, g.currency, g.term_days], ["Premium Spotlight", 500, "USD", 30]);
});
await test("receipts: the view separates payment confirmation from publication approval and activation", async () => {
  const db = newDb(); const env = { DB: db } as never; seedProfile(db, "p1"); seedPurchase(db, { id: "buy1", profile: "p1" });
  const r = await issueReceipt(env, "buy1", NOW);
  let v = (await getReceiptView(env, r.id, ownerHash("p1")))!;
  assert.equal(v.paymentStatus, "confirmed");
  assert.equal(v.approvalStatus, "pending", "no membership row yet");
  assert.equal(v.activatedAt, null); assert.equal(v.expiresAt, null);
  assert.equal(v.paymentType, "One-time payment"); assert.equal(v.termDays, 30); assert.equal(v.amountDisplay, "$5.00");
  assert.equal(v.productName, "Premium Spotlight"); assert.equal(v.profileName, "Studio p1"); assert.equal(v.paypalRef, "CAP-buy1");
  const mid = db.raw.prepare("INSERT INTO spotlight_memberships(id,profile_id,purchase_id,tier,state,created_at,updated_at) VALUES('m1','p1','buy1','premium','awaiting_review',?,?)");
  mid.run(NOW, NOW);
  v = (await getReceiptView(env, r.id, ownerHash("p1")))!;
  assert.equal(v.approvalStatus, "awaiting_review"); assert.equal(v.activatedAt, null, "no clock while waiting");
  db.raw.prepare("UPDATE spotlight_memberships SET state='active',activated_at=?,expires_at=? WHERE id='m1'").run(NOW + 3 * DAY, NOW + 33 * DAY);
  v = (await getReceiptView(env, r.id, ownerHash("p1")))!;
  assert.equal(v.approvalStatus, "approved"); assert.equal(v.activatedAt, NOW + 3 * DAY); assert.equal(v.expiresAt, NOW + 33 * DAY);
  db.raw.prepare("UPDATE spotlight_memberships SET state='rejected',activated_at=NULL,expires_at=NULL,resolution='refund_due' WHERE id='m1'").run();
  v = (await getReceiptView(env, r.id, ownerHash("p1")))!;
  assert.equal(v.approvalStatus, "rejected"); assert.equal(v.resolution, "refund_due");
});
await test("receipts: payment status follows refunds and reversals without rewriting the receipt", async () => {
  const db = newDb(); const env = { DB: db } as never; seedProfile(db, "p1"); seedPurchase(db, { id: "buy1", profile: "p1" });
  const r = await issueReceipt(env, "buy1", NOW);
  for (const [status, expected] of [["partially_refunded", "partially_refunded"], ["refunded", "refunded"], ["reversed", "reversed"], ["review", "under_review"]] as const) {
    db.raw.prepare("UPDATE spotlight_purchases SET status=? WHERE id='buy1'").run(status);
    assert.equal((await getReceiptView(env, r.id, ownerHash("p1")))!.paymentStatus, expected, status);
  }
  assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_receipts").get() as any).c, 1);
});
await test("receipts: the view never leaks contact details, tokens or internal notes", async () => {
  const db = newDb(); const env = { DB: db } as never; seedProfile(db, "p1"); seedPurchase(db, { id: "buy1", profile: "p1" });
  db.raw.prepare("UPDATE spotlight_purchases SET note='amount_mismatch' WHERE id='buy1'").run();
  const r = await issueReceipt(env, "buy1", NOW);
  const json = JSON.stringify(await getReceiptView(env, r.id, ownerHash("p1")));
  assert.doesNotMatch(json, /@example\.test|owner_token|amount_mismatch|note|contact/i);
  assert.equal(await getReceiptView(env, "does-not-exist", ownerHash("p1")), null);
});

// ---------------------------------------------------------------- database constraints
await test("database: only one live membership per profile (duplicate purchase protection) but history is allowed", () => {
  const db = newDb(); seedProfile(db, "p1");
  for (const id of ["u1", "u2", "u3"]) seedPurchase(db, { id, profile: "p1" });
  const ins = (id: string, purchase: string, state: string, a: number | null, e: number | null) =>
    db.raw.prepare("INSERT INTO spotlight_memberships(id,profile_id,purchase_id,tier,state,activated_at,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)").run(id, "p1", purchase, "premium", state, a, e, NOW, NOW);
  ins("m1", "u1", "active", NOW, NOW + 30 * DAY);
  assert.throws(() => ins("m2", "u2", "awaiting_review", null, null), /UNIQUE/i, "a second live membership is impossible");
  db.raw.prepare("UPDATE spotlight_memberships SET state='expired' WHERE id='m1'").run();
  ins("m2", "u2", "awaiting_review", null, null);
  assert.throws(() => ins("m3", "u3", "active", NOW, NOW + 30 * DAY), /UNIQUE/i);
});
await test("database: one payment can create at most one membership (idempotent activation)", () => {
  const db = newDb(); seedProfile(db, "p1"); seedPurchase(db, { id: "u1", profile: "p1" });
  const ins = (id: string) => db.raw.prepare("INSERT INTO spotlight_memberships(id,profile_id,purchase_id,tier,state,created_at,updated_at) VALUES(?,?,?,?,?,?,?)").run(id, "p1", "u1", "premium", "rejected", NOW, NOW);
  ins("m1"); assert.throws(() => ins("m2"), /UNIQUE/i);
});
await test("database: no paid clock can run before approval, and an active row must have a valid future-ward clock", () => {
  const db = newDb(); seedProfile(db, "p1"); seedPurchase(db, { id: "u1", profile: "p1" });
  const ins = (state: string, a: number | null, e: number | null, tier = "premium") =>
    db.raw.prepare("INSERT INTO spotlight_memberships(id,profile_id,purchase_id,tier,state,activated_at,expires_at,created_at,updated_at) VALUES('m',?,?,?,?,?,?,?,?)").run("p1", "u1", tier, state, a, e, NOW, NOW);
  assert.throws(() => ins("awaiting_review", NOW, NOW + DAY), /CHECK/i, "awaiting review cannot carry a clock");
  assert.throws(() => ins("active", null, null), /CHECK/i);
  assert.throws(() => ins("active", NOW, NOW), /CHECK/i, "expiry must be after activation");
  assert.throws(() => ins("active", NOW, NOW + DAY, "free"), /CHECK/i, "free is not a purchasable tier");
  assert.throws(() => ins("lifetime", NOW, NOW + DAY), /CHECK/i);
});
await test("database: purchases enforce product codes, USD, unique references and unique PayPal ids", () => {
  const db = newDb(); seedProfile(db, "p1");
  const ins = (o: Record<string, unknown>) => {
    const row = { id: "a", reference: "BZS-AAAA-BBBB-CCCC", profile_id: "p1", profile_name: "n", product: "SPOTLIGHT_PREMIUM", amount_cents: 500, currency: "USD", paypal_order_id: "O1", paypal_capture_id: "C1", paypal_env: "sandbox", status: "pending", created_at: NOW, updated_at: NOW, ...o };
    const c = Object.keys(row); db.raw.prepare(`INSERT INTO spotlight_purchases(${c.join(",")}) VALUES(${c.map(() => "?").join(",")})`).run(...(Object.values(row) as never[]));
  };
  ins({});
  assert.throws(() => ins({ id: "b", product: "SPOTLIGHT_GOLD", reference: "BZS-2", paypal_order_id: "O2", paypal_capture_id: "C2" }), /CHECK/i);
  assert.throws(() => ins({ id: "b", currency: "ZAR", reference: "BZS-2", paypal_order_id: "O2", paypal_capture_id: "C2" }), /CHECK/i);
  assert.throws(() => ins({ id: "b", amount_cents: 0, reference: "BZS-2", paypal_order_id: "O2", paypal_capture_id: "C2" }), /CHECK/i);
  assert.throws(() => ins({ id: "b", status: "paid", reference: "BZS-2", paypal_order_id: "O2", paypal_capture_id: "C2" }), /CHECK/i);
  assert.throws(() => ins({ id: "b", paypal_order_id: "O2", paypal_capture_id: "C2" }), /UNIQUE/i, "reference");
  assert.throws(() => ins({ id: "b", reference: "BZS-2", paypal_capture_id: "C2" }), /UNIQUE/i, "order id");
  assert.throws(() => ins({ id: "b", reference: "BZS-2", paypal_order_id: "O2" }), /UNIQUE/i, "capture id: one capture can never fund two purchases");
});
await test("database: serial and receipt number formats are enforced by the schema", () => {
  const db = newDb();
  assert.throws(() => db.raw.prepare("INSERT INTO spotlight_customers(profile_id,serial,created_at) VALUES('p','USER-1',?)").run(NOW), /CHECK/i);
  assert.throws(() => db.raw.prepare("INSERT INTO spotlight_receipts(id,receipt_number,purchase_id,profile_id,user_serial,product,product_name,amount_cents,term_days,purchased_at,issued_at) VALUES('r','R-1','p','p','BZ-SP-000001','SPOTLIGHT_PREMIUM','Premium Spotlight',500,30,?,?)").run(NOW, NOW), /CHECK/i);
});
await test("database: the reconciliation and expiry queries use their partial indexes (no full scans)", () => {
  const db = newDb();
  const plan = (sql: string) => (db.raw.prepare("EXPLAIN QUERY PLAN " + sql).all() as any[]).map((r) => r.detail).join(" | ");
  assert.match(plan("SELECT id FROM spotlight_purchases WHERE status IN ('pending','approved') ORDER BY created_at LIMIT 10"), /idx_spotlight_purchases_open|idx_spotlight_purchases_status/);
  assert.match(plan("SELECT id FROM spotlight_memberships WHERE state='active' AND expires_at<=1 LIMIT 50"), /idx_spotlight_memberships_(expiry|active_tier)/);
  assert.match(plan("SELECT id FROM spotlight_memberships WHERE state='active' AND tier='premium' AND expires_at>1"), /idx_spotlight_memberships_active_tier/);
  assert.match(plan("SELECT id FROM spotlight_memberships WHERE profile_id='p' AND state IN ('awaiting_review','active')"), /idx_spotlight_memberships_one_live/);
  for (const q of ["SELECT id FROM spotlight_memberships WHERE state='active' AND expires_at<=1", "SELECT id FROM spotlight_purchases WHERE status IN ('pending','approved')"]) assert.doesNotMatch(plan(q), /SCAN spotlight_(memberships|purchases)\b(?! USING)/);
});

// ---------------------------------------------------------------- structural isolation from Learning
await test("isolation: only paypal-transport.ts may import from Learning", () => {
  const dir = new URL("../src/spotlight-membership/", import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".ts"))) {
    const source = readFileSync(new URL(f, dir), "utf8");
    if (f === "paypal-transport.ts") {
      const imports = [...source.matchAll(/import\s+(?:type\s+)?(?:{[^}]*}|\w+)\s+from\s+["']([^"']+)["']/g)].map((m) => m[1]);
      assert.ok(imports.every((p) => !p.includes("learning/") || p === "../learning/paypal"), f + " may use only the approved transport adapter");
    } else {
      assert.doesNotMatch(source, /from\s+["'][^"']*learning\//, f + " must not import Learning modules");
    }
  }
});
console.log(passed + " membership tests passed");
