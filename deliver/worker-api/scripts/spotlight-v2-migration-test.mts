// Migration 0027 test against a disposable database that already holds pre-0027 Spotlight data.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";

const dir = new URL("../migrations/", import.meta.url);
const files = readdirSync(dir).filter(n => n.endsWith(".sql")).sort();
const last = files[files.length - 1]!;
let passed = 0;
const test = (n: string, f: () => void) => { f(); passed += 1; console.log("  ok  " + n); };

const db = new DatabaseSync(":memory:");
db.exec("PRAGMA foreign_keys=ON");
for (const f of files.filter(f => f < "0027")) db.exec(readFileSync(new URL(f, dir), "utf8"));

const t = Math.floor(Date.now() / 1000);
const cols = db.prepare("PRAGMA table_info(spotlight_profiles)").all() as any[];
const before = new Set(cols.map(c => c.name));
const mk = (id: string, extra: Record<string, unknown> = {}) => {
  const row: Record<string, unknown> = { id, slug: "s" + id, display_name: "Old " + id, tagline: "tag", description: "desc long enough", category: "creator", contact_email: id + "@example.test", social_links: "{}", status: "published", application_status: "published", created_at: t, updated_at: t, published_at: t, listing_expires_at: t + 86400 * 10, owner_token_hash: "h" + id, featured_until: t + 3600, ...extra };
  const c = Object.keys(row);
  db.prepare(`INSERT INTO spotlight_profiles(${c.join(",")}) VALUES(${c.map(() => "?").join(",")})`).run(...(Object.values(row) as never[]));
};
mk("a1"); mk("a2", { status: "pending", application_status: "new", published_at: null, featured_until: null }); mk("a3", { status: "archived", application_status: "declined" });
db.prepare("INSERT OR IGNORE INTO spotlight_rotation_state(id,updated_at) VALUES(1,0)").run();
for (const [i, kind] of ["new_submission", "approved", "declined"].entries()) {
  db.prepare("INSERT INTO spotlight_email_outbox(id,profile_id,kind,ref,recipient,state,attempts,next_attempt_at,created_at,sent_at,last_error) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run("e" + i, "a" + (i + 1), kind, "r" + i, "x@example.test", i === 1 ? "sent" : "pending", i, t + i, t, i === 1 ? t : null, i === 2 ? "email_provider_http_500" : null);
}
const snapshot = () => ({
  profiles: db.prepare("SELECT * FROM spotlight_profiles ORDER BY id").all() as any[],
  outbox: db.prepare("SELECT * FROM spotlight_email_outbox ORDER BY id").all() as any[],
});
const pre = snapshot();
console.log("Migration 0027 (newest: " + last + ")" + " on a database holding existing Spotlight data");

db.exec(readFileSync(new URL("0027_spotlight_2.sql", dir), "utf8"));
const post = snapshot();

test("0027 follows 0026 and 0028 follows 0027 (ordering)", () => assert.deepEqual(files.slice(25, 28).map(f => f.slice(0, 4)), ["0026", "0027", "0028"]));
test("existing profiles are intact: every pre-existing column value is unchanged, none deleted", () => {
  assert.equal(post.profiles.length, pre.profiles.length);
  for (const [i, old] of pre.profiles.entries()) for (const c of before) assert.deepEqual(post.profiles[i][c], old[c], `column ${c}`);
});
test("new profile columns take safe defaults for existing rows", () => {
  for (const p of post.profiles) {
    assert.equal(p.editorial_opt_in, 0); assert.equal(p.editorial_status, "none"); assert.equal(p.editorial_story, null);
    assert.equal(p.archived_at, null); assert.equal(p.redacted_at, null); assert.equal(p.editorial_image_size, 0);
  }
});
test("rebuilt email outbox keeps every row and value; new kinds are accepted, unknown kinds rejected", () => {
  assert.deepEqual(post.outbox, pre.outbox);
  db.prepare("INSERT INTO spotlight_email_outbox(id,profile_id,kind,ref,state,attempts,next_attempt_at,created_at) VALUES('n1','a1','expiry_reminder','1','pending',0,0,0)").run();
  assert.throws(() => db.prepare("INSERT INTO spotlight_email_outbox(id,profile_id,kind,ref,state,attempts,next_attempt_at,created_at) VALUES('n2','a1','bogus','',  'pending',0,0,0)").run());
  assert.throws(() => db.prepare("INSERT INTO spotlight_email_outbox(id,profile_id,kind,ref,state,attempts,next_attempt_at,created_at) VALUES('n3','a1','expiry_reminder','1','pending',0,0,0)").run(), /UNIQUE/);
});
test("outbox still cascades from its profile (foreign key preserved)", () => {
  mk("zz"); db.prepare("INSERT INTO spotlight_email_outbox(id,profile_id,kind,ref,state,attempts,next_attempt_at,created_at) VALUES('c1','zz','approved','','pending',0,0,0)").run();
  db.prepare("DELETE FROM spotlight_profiles WHERE id='zz'").run();
  assert.equal((db.prepare("SELECT COUNT(*) c FROM spotlight_email_outbox WHERE id='c1'").get() as any).c, 0);
});
test("foreign_key_check reports no violations and integrity_check is ok", () => {
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.equal((db.prepare("PRAGMA integrity_check").get() as any).integrity_check, "ok");
});
test("CHECK constraints reject bad editorial values; existing rows unaffected", () => {
  assert.throws(() => db.prepare("UPDATE spotlight_profiles SET editorial_status='weird' WHERE id='a1'").run());
  assert.throws(() => db.prepare("UPDATE spotlight_profiles SET editorial_category='nope' WHERE id='a1'").run());
});
test("one published weekly feature is enforced by the database", () => {
  const ins = (id: string, wk: string, status: string) => db.prepare("INSERT INTO spotlight_weekly(id,week_start,profile_id,category,status,slug,display_name,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)").run(id, wk, "a1", "creator", status, "sl" + id, "n", t, t);
  ins("w1", "2027-01-04", "published");
  assert.throws(() => ins("w2", "2027-01-11", "published"), /UNIQUE/);
  ins("w3", "2027-01-18", "archived"); ins("w4", "2027-01-25", "draft");
  assert.throws(() => ins("w5", "2027-01-04", "draft"), /UNIQUE/, "one row per week");
});
test("deleting a profile nulls weekly.profile_id rather than deleting the permanent archive row", () => {
  db.prepare("DELETE FROM spotlight_profiles WHERE id='a1'").run();
  assert.equal((db.prepare("SELECT profile_id p FROM spotlight_weekly WHERE id='w1'").get() as any).p, null);
});
test("re-running 0027 fails loudly (ALTER ADD COLUMN is not idempotent) and leaves data unchanged — documented limitation", () => {
  const rows = (db.prepare("SELECT COUNT(*) c FROM spotlight_profiles").get() as any).c;
  assert.throws(() => db.exec(readFileSync(new URL("0027_spotlight_2.sql", dir), "utf8")), /duplicate column/i);
  assert.equal((db.prepare("SELECT COUNT(*) c FROM spotlight_profiles").get() as any).c, rows);
});
test("no destructive statements other than the documented rebuild of the leaf outbox table", () => {
  const sql = readFileSync(new URL("0027_spotlight_2.sql", dir), "utf8").replace(/--.*$/gm, "");
  const drops = sql.match(/\bDROP\s+\w+\s+\w+/gi) || [];
  assert.deepEqual(drops.map(d => d.toLowerCase()), ["drop table spotlight_email_outbox"]);
  assert.doesNotMatch(sql, /\bDELETE\s+FROM|\bTRUNCATE|UPDATE\s+spotlight_profiles/i);
});
test("0028 is additive: one new table, no change to existing rows", () => {
  const sql = readFileSync(new URL("0028_spotlight_link_analytics.sql", dir), "utf8").replace(/--.*$/gm, "");
  assert.doesNotMatch(sql, /\b(DROP|ALTER|INSERT|DELETE\s+FROM)\b|\bUPDATE\s+\w/i);
  const rows = snapshot();
  db.exec(sql); db.exec(sql);
  assert.deepEqual(snapshot(), rows);
});
test("0037 weekly event idempotency migration is ordered, additive and safe to reapply", () => {
  assert.ok(files.includes("0037_spotlight_weekly_event_ids.sql"), "0037 weekly event migration remains present");
  const sql = readFileSync(new URL("0037_spotlight_weekly_event_ids.sql", dir), "utf8").replace(/--.*$/gm, "");
  assert.doesNotMatch(sql, /\b(DROP|ALTER|UPDATE|DELETE\s+FROM)\b/i);
  db.exec(sql); db.exec(sql);
  const columns = (db.prepare("PRAGMA table_info(spotlight_weekly_events)").all() as any[]).map(c => c.name);
  assert.deepEqual(columns, ["event_id", "weekly_id", "event_type", "created_at"]);
  const insert = db.prepare("INSERT OR IGNORE INTO spotlight_weekly_events(event_id,weekly_id,event_type,created_at) VALUES(?,?,?,?)");
  assert.equal(insert.run("event-a", "w1", "view", t).changes, 1);
  assert.equal(insert.run("event-a", "w1", "view", t).changes, 0, "duplicate event IDs are ignored per weekly feature");
  const strictInsert = db.prepare("INSERT INTO spotlight_weekly_events(event_id,weekly_id,event_type,created_at) VALUES(?,?,?,?)");
  assert.throws(() => strictInsert.run("event-b", "w1", "bogus", t), /CHECK/);
  assert.throws(() => strictInsert.run("event-c", "missing-week", "view", t), /FOREIGN KEY/);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});
test("0038 Spotlight rotation queue index is additive and safely re-applicable", () => {
  assert.ok(files.includes("0038_spotlight_rotation_queue_index.sql"), "0038 rotation index migration remains present");
  assert.ok(files.indexOf("0038_spotlight_rotation_queue_index.sql") < files.indexOf("0039_spotlight_retention_queue_index.sql"), "0038 precedes 0039");
  const sql = readFileSync(new URL("0038_spotlight_rotation_queue_index.sql", dir), "utf8").replace(/--.*$/gm, "");
  assert.match(sql, /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS/i);
  assert.doesNotMatch(sql, /\b(DROP|ALTER|UPDATE|DELETE\s+FROM)\b/i);
  db.exec(sql); db.exec(sql);
  const index = db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_spotlight_profiles_rotation_queue'").get() as any;
  assert.match(String(index?.sql || ""), /COALESCE\(published_at, created_at\)/i);
});
test("0040 Spotlight cleanup retry table is additive, independently keyed and safely re-applicable", () => {
  assert.ok(files.includes("0040_spotlight_cleanup_retries.sql"), "0040 cleanup retry migration remains present");
  assert.ok(files.indexOf("0039_spotlight_retention_queue_index.sql") < files.indexOf("0040_spotlight_cleanup_retries.sql"), "0039 precedes 0040");
  const sql = readFileSync(new URL("0040_spotlight_cleanup_retries.sql", dir), "utf8").replace(/--.*$/gm, "");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS spotlight_cleanup_retries/i);
  assert.match(sql, /ON DELETE CASCADE/i);
  assert.doesNotMatch(sql, /\\b(DROP|ALTER|UPDATE|DELETE\\s+FROM)\\b/i);
  db.exec(sql); db.exec(sql);
  const insert = db.prepare("INSERT INTO spotlight_cleanup_retries(profile_id,task,attempts,next_attempt_at,last_error,updated_at) VALUES(?,?,?,?,?,?)");
  insert.run("a1","expiry",1,t+300,"expiry_cleanup_failed",t);
  insert.run("a1","retention",2,t+600,"retention_redaction_failed",t);
  assert.equal((db.prepare("SELECT COUNT(*) c FROM spotlight_cleanup_retries WHERE profile_id='a1'").get() as any).c,2);
  assert.throws(() => insert.run("a1","unknown",1,t+300,"expiry_cleanup_failed",t));
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(),[]);
  db.prepare("DELETE FROM spotlight_profiles WHERE id='a1'").run();
  assert.equal((db.prepare("SELECT COUNT(*) c FROM spotlight_cleanup_retries WHERE profile_id='a1'").get() as any).c,0);
});
test("0039 Spotlight retention queue index is additive, re-applicable and matches the scheduled query", () => {
  assert.ok(files.includes("0039_spotlight_retention_queue_index.sql"), "0039 remains present");
  assert.ok(files.indexOf("0039_spotlight_retention_queue_index.sql") < files.indexOf("0040_spotlight_cleanup_retries.sql"), "0039 precedes 0040");
  const sql = readFileSync(new URL("0039_spotlight_retention_queue_index.sql", dir), "utf8").replace(/--.*$/gm, "");
  assert.match(sql, /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS/i);
  assert.doesNotMatch(sql, /\b(DROP|ALTER|UPDATE|DELETE\s+FROM)\b/i);
  db.exec(sql); db.exec(sql);
  const index = db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_spotlight_profiles_retention_queue'").get() as any;
  assert.match(String(index?.sql || ""), /COALESCE\(archived_at, updated_at\)/i);
  const plan = db.prepare(`EXPLAIN QUERY PLAN
    SELECT id FROM spotlight_profiles
     WHERE status='archived' AND redacted_at IS NULL
       AND (published_at IS NOT NULL OR COALESCE(archived_at,updated_at)<=?)
     ORDER BY COALESCE(archived_at,updated_at) LIMIT ?`).all(t - 30 * 86400, 25) as any[];
  const details = plan.map(row => String(row.detail || "")).join(" | ");
  assert.match(details, /idx_spotlight_profiles_retention_queue/i, "retention sweep uses the matching expression index");
  assert.doesNotMatch(details, /USE TEMP B-TREE FOR ORDER BY/i, "retention sweep avoids a temporary sort");
});
console.log(`${passed} migration tests passed`);
