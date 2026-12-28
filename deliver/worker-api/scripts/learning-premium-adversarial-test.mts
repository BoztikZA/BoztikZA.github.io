// Boztik Learning Premium — Project 3 adversarial security & resilience test matrix.
// Exercises WP1–WP5 against real Worker handlers, real D1 migrations on SQLite, and in-memory R2.
//   npx tsx scripts/learning-premium-adversarial-test.mts
import assert from "node:assert/strict";
import worker from "../src/index.ts";
import { sessionTokenHash } from "../src/lib/auth.ts";
import { hashLearnerToken } from "../src/learning/core.ts";
import { PREMIUM_COURSES } from "../src/learning/premium/catalogue.ts";
import { PREMIUM_MIGRATIONS } from "../src/learning/premium/database-readiness.ts";
import { putPremiumObject } from "../src/learning/premium/content.ts";
import { activateFromPurchase, type PurchaseRow } from "../src/learning/premium/entitlements.ts";
import { SqliteD1 } from "./lib/sqlite-d1.mts";

const ORIGIN = "https://www.boztik.com";
const SALT = "adversarial-test-salt";
const COURSE = PREMIUM_COURSES[0]!.slug;
const ADMIN = "admin-token";
const now = Math.floor(Date.now() / 1000);

class FakeR2 {
  objects = new Map<string, { bytes: Uint8Array; contentType?: string; customMetadata?: Record<string, string>; checksums?: { sha256?: ArrayBuffer }; uploaded: Date }>();
  async put(key: string, value: Uint8Array, opts?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string>; sha256?: ArrayBuffer | string }) {
    const sha256 = typeof opts?.sha256 === "string" ? Uint8Array.from(opts.sha256.match(/.{2}/g) ?? [], (v) => parseInt(v, 16)).buffer : opts?.sha256?.slice(0);
    this.objects.set(key, { bytes: value, contentType: opts?.httpMetadata?.contentType, customMetadata: opts?.customMetadata, checksums: sha256 ? { sha256 } : undefined, uploaded: new Date() });
    return { key, size: value.byteLength, customMetadata: opts?.customMetadata, checksums: { sha256 } };
  }
  async get(key: string) {
    const o = this.objects.get(key); if (!o) return null;
    return { size: o.bytes.byteLength, customMetadata: o.customMetadata, checksums: o.checksums, body: new Response(o.bytes).body, text: async () => new TextDecoder().decode(o.bytes), arrayBuffer: async () => o.bytes.slice().buffer };
  }
  async delete(key: string) { this.objects.delete(key); }
  async head(key: string) { const o = this.objects.get(key); return o ? { size: o.bytes.byteLength } : null; }
  async list() { return { objects: [], truncated: false, cursor: undefined }; }
}

const makeCourse = (slug: string) => ({
  slug, title: "Adversarial Fixture", subtitle: "s", level: "Intermediate", estimatedHours: "10 hours", outcomes: ["a", "b", "c"], prerequisites: "none",
  modules: [{
    id: "m01", title: "Module one", summary: "Summary one", objectives: ["o1", "o2"],
    lessons: [{
      id: "m01-l01", title: "Lesson one", minutes: 15,
      blocks: [
        { type: "p", text: "Protected premium lesson content." },
        { type: "check", id: "check-1", kind: "single", prompt: "Pick right", options: ["Wrong", "Right"], correct: [1], explain: "Second is right." },
      ],
    }],
  }],
  finalProject: { title: "Project", brief: "Brief", deliverables: ["d1"], criteria: ["c1"] },
  references: [], furtherLearning: ["x"],
});

const adminHash = await sessionTokenHash(ADMIN, SALT);
const ctx = { waitUntil() {}, passThroughOnException() {} } as any;

async function setup() {
  const bucket = new FakeR2();
  const db = new SqliteD1();
  db.raw.exec("CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT DEFAULT CURRENT_TIMESTAMP)");
  const ins = db.raw.prepare("INSERT INTO d1_migrations (name) VALUES (?)");
  for (const name of PREMIUM_MIGRATIONS) ins.run(name);
  db.raw.prepare("INSERT INTO sessions(token_hash,email,created_at,expires_at) VALUES(?,?,?,?)").run(adminHash, "admin@example.test", now, now + 3600);
  const env: any = {
    DB: db as any, BUCKET: bucket as any, AUTH_TOKEN_SALT: SALT, ALLOWED_ORIGINS: ORIGIN, PUBLIC_ORIGIN: ORIGIN,
    RATE_LIMIT_PUBLIC_PER_MINUTE: "100000", LEARNING_PREMIUM_ENABLED: "1",
    ADMIN_USERNAME: "a", ADMIN_PASSWORD_HASH: "x", STORAGE_LIMIT_BYTES: "0", MAX_UPLOAD_BYTES: "0",
    MAX_FILES_PER_DELIVERY: "0", SESSION_HOURS: "12", DEFAULT_EXPIRY_HOURS: "24",
    ABANDONED_UPLOAD_GRACE_HOURS: "1", LOGIN_MAX_FAILURES: "8", PAGE_ANALYTICS_ALLOWED: "",
  };

  async function addLearner(id: string, ref: string, token: string, active: boolean) {
    const hash = await hashLearnerToken(env, token);
    db.raw.prepare("INSERT INTO learning_learners(id,public_ref,token_hash,recovery_hash,name,email,created_at,last_seen_at) VALUES(?,?,?,?,?,?,?,?)")
      .run(id, ref, hash, `rec-${id}`, `Learner ${ref}`, `${id}@example.test`, now, now);
    if (active) {
      db.raw.prepare("INSERT INTO learning_entitlements(id,learner_id,course_slug,source,status,granted_at,updated_at) VALUES(?,?,?,?,?,?,?)")
        .run(`ent-${id}`, id, COURSE, "manual", "active", now, now);
    }
  }

  const course = makeCourse(COURSE);
  await putPremiumObject(env, COURSE, "course", new TextEncoder().encode(JSON.stringify(course)), "application/json", "admin@example.test");

  async function call(method: string, path: string, token?: string | null, body?: unknown) {
    const headers: Record<string, string> = { Origin: ORIGIN };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    return worker.fetch(new Request(`https://deliver-api.boztik.com${path}`, {
      method, headers, body: body !== undefined ? JSON.stringify(body) : undefined,
    }), env, ctx);
  }

  return { env, db, addLearner, call };
}

const { env, db, addLearner, call } = await setup();
const TOKEN_A = "a".repeat(44);
const TOKEN_B = "b".repeat(44);
const TOKEN_P = "p".repeat(44);
await addLearner("learner-a", "LN-ADV-A1", TOKEN_A, true);
await addLearner("learner-b", "LN-ADV-B2", TOKEN_B, false);

// WP1: Payment & entitlement replay / duplicate / missing-learner safety.
function insertPurchase(id: string, ref: string, learnerId: string | null): PurchaseRow {
  db.raw.prepare(
    `INSERT INTO learning_purchases (id, reference, learner_id, course_slug, amount_cents, currency, paypal_env, status, activation_status, created_at, updated_at)
     VALUES (?, ?, ?, ?, 500, 'USD', 'sandbox', 'completed', 'none', ?, ?)`,
  ).run(id, ref, learnerId, COURSE, now, now);
  return db.raw.prepare("SELECT * FROM learning_purchases WHERE id = ?").get(id) as PurchaseRow;
}

await addLearner("learner-p", "LN-ADV-P1", TOKEN_P, false);
const p1 = insertPurchase("pur-1", "BZP-ADV1-0001-0001", "learner-p");
assert.equal(await activateFromPurchase(env, p1, "system:test"), "activated");
assert.equal(await activateFromPurchase(env, p1, "system:test"), "already");

// Competing second purchase for same learner/course returns duplicate.
const p2 = insertPurchase("pur-2", "BZP-ADV1-0002-0002", "learner-p");
assert.equal(await activateFromPurchase(env, p2, "system:test"), "duplicate");

// Revoked purchase entitlement cannot be silently resurrected.
db.raw.prepare("UPDATE learning_entitlements SET status = 'revoked', revoke_source = 'refund', revoked_at = ? WHERE purchase_id = ?").run(now, p1.id);
assert.equal(await activateFromPurchase(env, p1, "system:test"), "blocked");

// Missing learner fails closed.
const pGhost = insertPurchase("pur-ghost", "BZP-ADV1-0003-0003", "no-such-learner");
await assert.rejects(() => activateFromPurchase(env, pGhost, "system:test"), /learner_missing/);

// WP2: Unauthenticated & unentitled cross-learner access rejection.
assert.equal((await call("GET", `/api/learning/premium/courses/${COURSE}/outline`, null)).status, 401);
assert.equal((await call("GET", `/api/learning/premium/courses/${COURSE}/outline`, TOKEN_B)).status, 402);
assert.equal((await call("GET", `/api/learning/premium/courses/${COURSE}/lessons/m01-l01`, TOKEN_B)).status, 402);
assert.equal((await call("POST", `/api/learning/premium/courses/${COURSE}/lessons/m01-l01/complete`, TOKEN_B, { exerciseAcknowledged: true })).status, 402);
assert.equal((await call("GET", `/api/learning/premium/courses/${COURSE}/workbook`, TOKEN_B)).status, 402);

// Revoked learner loses access immediately.
assert.equal((await call("GET", `/api/learning/premium/courses/${COURSE}/outline`, TOKEN_P)).status, 402);
assert.equal((await call("GET", `/api/learning/premium/courses/${COURSE}/lessons/m01-l01`, TOKEN_P)).status, 402);

// WP3: Command Centre authentication & validation enforcement.
assert.equal((await call("GET", "/api/admin/learning/premium/overview", null)).status, 401);
assert.equal((await call("POST", "/api/admin/learning/premium/entitlements/grant", TOKEN_A, {
  learnerRef: "LN-ADV-B2", courseSlug: COURSE, reason: "Attempted learner escalation",
})).status, 401);
assert.equal((await call("POST", "/api/admin/learning/premium/entitlements/grant", ADMIN, {
  learnerRef: "LN-ADV-B2", courseSlug: COURSE, reason: "short",
})).status, 400);

// WP4: Rate limiting on Premium outline and lesson completion routes (PR #593).
db.raw.prepare("INSERT INTO auth_throttle (key, window_start, failures) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET window_start = excluded.window_start, failures = excluded.failures")
  .run("learn:premium-outline:learner-a", now, 600);
assert.equal((await call("GET", `/api/learning/premium/courses/${COURSE}/outline`, TOKEN_A)).status, 429);

db.raw.prepare("INSERT INTO auth_throttle (key, window_start, failures) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET window_start = excluded.window_start, failures = excluded.failures")
  .run("learn:premium-lesson-complete:learner-a", now, 120);
assert.equal((await call("POST", `/api/learning/premium/courses/${COURSE}/lessons/m01-l01/complete`, TOKEN_A, { exerciseAcknowledged: true })).status, 429);

db.raw.prepare("INSERT INTO auth_throttle (key, window_start, failures) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET window_start = excluded.window_start, failures = excluded.failures")
  .run("learn:premium-me:learner-a", now, 300);
assert.equal((await call("GET", "/api/learning/premium/me", TOKEN_A)).status, 429);

// WP3 (wildcard safety): admin purchase search treats LIKE wildcards literally.
const wildcardRes = await call("GET", "/api/admin/learning/premium/purchases?q=%25", ADMIN);
assert.equal(wildcardRes.status, 200);
const wildcardBody = await wildcardRes.json() as { ok: boolean; purchases: unknown[] };
assert.equal(wildcardBody.ok, true);
assert.equal(wildcardBody.purchases.length, 0);

console.log("PASS learning-premium-adversarial-test");
