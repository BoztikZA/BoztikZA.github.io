// Migration 0057 (Spotlight membership) against a disposable database that already holds production-shaped data.
// Proves: existing profiles/history/remaining days are untouched, no paid entitlement is created, the file is
// re-applicable, the Learning tables are untouched, and the documented rollback removes only the new tables.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";

const dir = new URL("../migrations/", import.meta.url);
const files = readdirSync(dir).filter((n) => n.endsWith(".sql")).sort();
const FILE = "0057_spotlight_membership.sql";
const COMPLETION_FILE = "0058_spotlight_backend_completion.sql";
const NEW_TABLES = ["spotlight_counters", "spotlight_customers", "spotlight_purchases", "spotlight_memberships", "spotlight_membership_events", "spotlight_receipts", "spotlight_paypal_events"];
let passed = 0;
const test = (name: string, fn: () => void) => { fn(); passed += 1; console.log("  ok  " + name); };

const db = new DatabaseSync(":memory:");
db.exec("PRAGMA foreign_keys=ON");
for (const f of files.filter((n) => n < FILE)) db.exec(readFileSync(new URL(f, dir), "utf8"));

const t = Math.floor(Date.now() / 1000);
const DAY = 86400;
const mk = (id: string, extra: Record<string, unknown> = {}) => {
  const row: Record<string, unknown> = {
    id, slug: "slug-" + id, display_name: "Profile " + id, tagline: "tag", description: "A description that is long enough.",
    category: "creator", contact_email: id + "@example.test", social_links: "{\\"instagram\\":\\"https://instagram.com/x\\"}", status: "published",
    application_status: "published", created_at: t - 20 * DAY, updated_at: t - 5 * DAY, published_at: t - 20 * DAY,
    listing_expires_at: t + 10 * DAY, owner_token_hash: "hash" + id, featured_until: null, ...extra,
  };
  const cols = Object.keys(row);
  db.prepare(`INSERT INTO spotlight_profiles(${cols.join(",")}) VALUES(${cols.map(() => "?").join(",")})`).run(...(Object.values(row) as never[]));
};
// Representative mix: a long-standing free listing, an admin-curated Featured slot, a Spotlight of the Week candidate,
// a pending application, a declined one and an archived tombstone. Remaining days differ so any reset would be visible.
mk("p1");
mk("p2", { featured_until: t + 2 * 3600, featured_source: "manual", listing_expires_at: t + 3 * DAY + 123 });
mk("p3", { editorial_opt_in: 1, editorial_status: "approved", listing_expires_at: t + 29 * DAY });
mk("p4", { status: "pending", application_status: "new", published_at: null, listing_expires_at: null });
mk("p5", { status: "archived", application_status: "declined", decline_reason: "not a fit" });
mk("p6", { status: "archived", application_status: "expired", archived_at: t - DAY, redacted_at: t - DAY, listing_expires_at: t - DAY });
db.prepare("INSERT INTO spotlight_daily_metrics(profile_id,day,views,unique_views,outbound_clicks) VALUES(?,?,?,?,?)").run("p1", "2026-12-01", 40, 30, 7);
db.prepare("INSERT INTO learning_purchases(id,reference,learner_id,course_slug,amount_cents,currency,paypal_env,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
  .run("lp1", "BZP-AAAA-BBBB-CCCC", "learner1", "cybersecurity-essentials-premium", 500, "USD", "live", "completed", t - DAY, t - DAY);

const existingObjects = () => db.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all().map((r) => ({ ...r })) as { type: string; name: string; sql: string }[];
const tableNames = (objs: { type: string; name: string }[]) => objs.filter((o) => o.type === "table").map((o) => o.name);
const dump = (tables: string[]) => Object.fromEntries(tables.map((n) => [n, db.prepare(`SELECT * FROM "${n}" ORDER BY rowid`).all().map((r) => ({ ...r }))]));

const objectsBefore = existingObjects();
const tablesBefore = tableNames(objectsBefore);
const dataBefore = JSON.stringify(dump(tablesBefore));
const profilesBefore = db.prepare("SELECT * FROM spotlight_profiles ORDER BY id").all().map((r) => ({ ...r })) as any[];
console.log("Migration " + FILE + " on a database holding existing Spotlight and Learning data (" + profilesBefore.length + " profiles)");

db.exec(readFileSync(new URL(FILE, dir), "utf8"));

test("0057 remains present in sequence before backend completion migration 0058", () => {
  assert.ok(files.includes(FILE), FILE + " must remain in the migration history");
  assert.ok(files.includes(COMPLETION_FILE), COMPLETION_FILE + " must remain in the migration history");
  assert.ok(files.indexOf(COMPLETION_FILE) > files.indexOf(FILE), "0058 must follow 0057 without renumbering either migration");
  assert.ok(files.includes("0054_learning_premium_webhook_claims.sql"));
});
test("it creates exactly the seven new tables", () => {
  const after = tableNames(existingObjects());
  assert.deepEqual(after.filter((n) => !tablesBefore.includes(n)).sort(), [...NEW_TABLES].sort());
});
test("every pre-existing table, index and trigger definition is byte-for-byte unchanged", () => {
  const after = existingObjects();
  for (const o of objectsBefore) assert.deepEqual(after.find((a) => a.type === o.type && a.name === o.name), o, `${o.type} ${o.name} changed`);
});
test("every pre-existing row in every pre-existing table is identical (profiles, history, metrics, Learning payments)", () => {
  assert.equal(JSON.stringify(dump(tablesBefore)), dataBefore);
});
test("profile ids, names, categories, links, owner hashes and URLs (slugs) are preserved", () => {
  const after = db.prepare("SELECT * FROM spotlight_profiles ORDER BY id").all().map((r) => ({ ...r })) as any[];
  assert.equal(after.length, profilesBefore.length);
  for (const [i, row] of profilesBefore.entries()) assert.deepEqual(after[i], row);
});
test("remaining days are preserved to the second for every profile (no reset, extension or shortening)", () => {
  const after = db.prepare("SELECT id,listing_expires_at FROM spotlight_profiles ORDER BY id").all() as any[];
  for (const [i, row] of profilesBefore.entries()) assert.equal(after[i].listing_expires_at, row.listing_expires_at);
});
test("no paid entitlement, purchase, receipt, serial or event exists after migrating", () => {
  for (const n of ["spotlight_customers", "spotlight_purchases", "spotlight_memberships", "spotlight_membership_events", "spotlight_receipts", "spotlight_paypal_events"]) {
    assert.equal((db.prepare(`SELECT COUNT(*) c FROM ${n}`).get() as any).c, 0, n + " must start empty");
  }
});
test("counters are seeded at zero so the first customer is BZ-SP-000001 and the first receipt BZ-RC-000001", () => {
  const rows = db.prepare("SELECT name,value FROM spotlight_counters ORDER BY name").all().map((r) => ({ ...r }));
  assert.deepEqual(rows, [{ name: "customer", value: 0 }, { name: "receipt", value: 0 }]);
});
test("a profile with no membership row is Free: the previous admin Featured slot grants no new tier", () => {
  const live = db.prepare("SELECT COUNT(*) c FROM spotlight_memberships WHERE profile_id IN ('p1','p2','p3')").get() as any;
  assert.equal(live.c, 0);
  const p2 = db.prepare("SELECT featured_until,featured_source FROM spotlight_profiles WHERE id='p2'").get() as any;
  assert.ok(p2.featured_until > t, "the existing placement data is still there for the owner of that decision to review");
});
test("the file is re-applicable: running it again changes nothing and does not error", () => {
  const snapshot = JSON.stringify(dump(tableNames(existingObjects())));
  db.exec(readFileSync(new URL(FILE, dir), "utf8"));
  assert.equal(JSON.stringify(dump(tableNames(existingObjects()))), snapshot);
});
test("foreign-key and integrity checks are clean", () => {
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.deepEqual(db.prepare("PRAGMA integrity_check").all().map((r) => ({ ...r })), [{ integrity_check: "ok" }]);
});
test("the migration file itself contains no statement that can touch existing data", () => {
  const sql = readFileSync(new URL(FILE, dir), "utf8").replace(/--.*$/gm, "");
  assert.doesNotMatch(sql, /\\bALTER\\s+TABLE\\b/i);
  assert.doesNotMatch(sql, /\\bUPDATE\\b/i);
  assert.doesNotMatch(sql, /\\bDELETE\\b/i);
  assert.doesNotMatch(sql, /\\bDROP\\b/i);
  for (const m of sql.matchAll(/\\bINSERT\\s+(?:OR\\s+\\w+\\s+)?INTO\\s+(\\w+)/gi)) assert.equal(m[1], "spotlight_counters");
});
test("rollback SQL removes only the new tables and leaves every existing object and row as it was", () => {
  db.exec(readFileSync(new URL("../docs/spotlight-membership-0057-rollback.sql", import.meta.url), "utf8"));
  assert.deepEqual(existingObjects(), objectsBefore);
  assert.equal(JSON.stringify(dump(tablesBefore)), dataBefore);
  // And the migration can be applied again afterwards.
  db.exec(readFileSync(new URL(FILE, dir), "utf8"));
  assert.deepEqual(tableNames(existingObjects()).filter((n) => !tablesBefore.includes(n)).sort(), [...NEW_TABLES].sort());
});
test("rollback script is not inside migrations/, so wrangler can never apply it", () => {
  assert.ok(!files.some((f) => /rollback/i.test(f)));
});
console.log(passed + " migration tests passed");
