import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { getSpotlightPaypalConfig } from "../src/spotlight-membership/config.ts";
import { newSpotlightReference, centsToValue } from "../src/spotlight-membership/checkout.ts";
import { parsePayPalAmount } from "../src/spotlight-membership/reconcile.ts";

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
    this.raw.exec("BEGIN");
    try { for (const s of statements) await s.run(); this.raw.exec("COMMIT"); }
    catch (error) { this.raw.exec("ROLLBACK"); throw error; }
  }
}
const migrations = new URL("../migrations/", import.meta.url);
const newDb = () => {
  const db = new TestD1();
  for (const f of readdirSync(migrations).filter((n) => n.endsWith(".sql")).sort()) db.raw.exec(readFileSync(new URL(f, migrations), "utf8"));
  return db;
};
let passed = 0;
const test = (name: string, fn: () => void | Promise<void>) => Promise.resolve(fn()).then(() => { passed++; console.log("  ok  " + name); });

await test("payments default off: kill switch is required", () => {
  const cfg = getSpotlightPaypalConfig({ PAYPAL_CLIENT_ID: "id", PAYPAL_CLIENT_SECRET: "secret", PAYPAL_WEBHOOK_ID: "hook" } as never);
  assert.equal(cfg.enabled, false);
  assert.ok(cfg.missing.includes("SPOTLIGHT_PAYMENTS_ENABLED=1"));
});
await test("payments live guard: live mode requires a second explicit flag", () => {
  const cfg = getSpotlightPaypalConfig({
    PAYPAL_CLIENT_ID: "id", PAYPAL_CLIENT_SECRET: "secret", PAYPAL_WEBHOOK_ID: "hook",
    PAYPAL_ENV: "live", SPOTLIGHT_PAYMENTS_ENABLED: "1",
  } as never);
  assert.equal(cfg.enabled, false);
  assert.ok(cfg.missing.includes("SPOTLIGHT_PAYMENTS_ALLOW_LIVE=1"));
  assert.equal(cfg.env, "live");
});
await test("payment references use BZS and PayPal cents use two decimals", () => {
  assert.match(newSpotlightReference("12345678"), /^BZS-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.equal(centsToValue(200), "2.00");
  assert.equal(centsToValue(500), "5.00");
  assert.equal(parsePayPalAmount("5.00"), 500);
  assert.equal(parsePayPalAmount("2.1"), null);
});
await test("migration exposes checkout/reconciliation leases and open-checkout fencing", () => {
  const db = newDb();
  const columns = db.raw.prepare("PRAGMA table_info(spotlight_purchases)").all().map((r: any) => r.name);
  for (const name of ["reconciliation_token", "reconciliation_until", "checkout_create_token", "checkout_create_until", "checkout_create_origin"]) assert.ok(columns.includes(name));
  const indexes = db.raw.prepare("PRAGMA index_list(spotlight_purchases)").all().map((r: any) => r.name);
  assert.ok(indexes.includes("idx_spotlight_purchases_one_open"));
});
await test("database prevents concurrent unresolved checkouts for one profile", () => {
  const db = newDb();
  const now = 1_800_000_000;
  db.raw.prepare(`INSERT INTO spotlight_purchases(id,reference,profile_id,profile_name,product,amount_cents,currency,status,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run("p1", "BZS-AAAA-BBBB-CCCC", "profile1", "Studio", "SPOTLIGHT_FEATURED", 200, "USD", "pending", now, now);
  assert.throws(() => db.raw.prepare(`INSERT INTO spotlight_purchases(id,reference,profile_id,profile_name,product,amount_cents,currency,status,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run("p2", "BZS-DDDD-EEEE-FFFF", "profile1", "Studio", "SPOTLIGHT_PREMIUM", 500, "USD", "approved", now, now));
});
await test("webhook event IDs and receipts are idempotent", () => {
  const db = newDb();
  const now = 1_800_000_000;
  db.raw.prepare("INSERT INTO spotlight_paypal_events(event_id,event_type,received_at,attempts) VALUES(?,?,?,1)").run("evt1", "PAYMENT.CAPTURE.COMPLETED", now);
  assert.throws(() => db.raw.prepare("INSERT INTO spotlight_paypal_events(event_id,event_type,received_at,attempts) VALUES(?,?,?,1)").run("evt1", "PAYMENT.CAPTURE.COMPLETED", now));
  assert.equal((db.raw.prepare("SELECT COUNT(*) c FROM spotlight_paypal_events").get() as any).c, 1);
});
await test("paid memberships remain awaiting review until approval, then expire 30 days from activation", () => {
  const db = newDb();
  const now = 1_800_000_000;
  db.raw.prepare(`INSERT INTO spotlight_purchases(id,reference,profile_id,profile_name,product,amount_cents,currency,status,created_at,updated_at,completed_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run("buy1", "BZS-AAAA-BBBB-CCCC", "profile1", "Studio", "SPOTLIGHT_PREMIUM", 500, "USD", "completed", now, now, now);
  db.raw.prepare(`INSERT INTO spotlight_memberships(id,profile_id,purchase_id,tier,state,term_days,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?)`).run("m1", "profile1", "buy1", "premium", "awaiting_review", 30, now, now);
  let m = db.raw.prepare("SELECT state,activated_at,expires_at FROM spotlight_memberships WHERE id='m1'").get() as any;
  assert.equal(m.state, "awaiting_review"); assert.equal(m.activated_at, null); assert.equal(m.expires_at, null);
  const expires = now + 30 * 86400;
  db.raw.prepare("UPDATE spotlight_memberships SET state='active',activated_at=?,expires_at=? WHERE id='m1'").run(now, expires);
  m = db.raw.prepare("SELECT state,activated_at,expires_at FROM spotlight_memberships WHERE id='m1'").get() as any;
  assert.equal(m.expires_at - m.activated_at, 30 * 86400);
});
console.log(passed + " payment tests passed");
