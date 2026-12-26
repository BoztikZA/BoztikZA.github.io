// Boztik Learning Premium: content access, workbook delivery, Command Centre permissions and audit.
// Real handlers, real migrations on SQLite, in-memory R2. No network, no PayPal.
//   npm run test:learning-premium-access
import assert from "node:assert/strict";
import worker from "../src/index.ts";
import { sumR2Bytes } from "../src/lib/r2.ts";
import { sessionTokenHash } from "../src/lib/auth.ts";
import { PREMIUM_COURSES } from "../src/learning/premium/catalogue.ts";
import { putPremiumObject, premiumKey, assertPremiumKey, publishedCourseSlugs, loadExam, publishedRow } from "../src/learning/premium/content.ts";
import { SqliteD1 } from "./lib/sqlite-d1.mts";

const ORIGIN = "https://www.boztik.com", SALT = "premium-access-salt", ADMIN = "admin-token";
const COURSE = PREMIUM_COURSES[0]!.slug, COURSE2 = PREMIUM_COURSES[1]!.slug;
const now = Math.floor(Date.now() / 1000);
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, ...new TextEncoder().encode("1.7 fixture workbook body")]);

class FakeR2 {
  objects = new Map<string, { bytes: Uint8Array; contentType?: string; customMetadata?: Record<string, string>; checksums?: { sha256?: ArrayBuffer } }>();
  getCalls = 0;
  putResultMode: "normal" | "missing-checksum" | "wrong-checksum" | "wrong-size" | "wrong-key" = "normal";
  async put(key: string, value: Uint8Array, opts?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string>; sha256?: ArrayBuffer | string }) {
    const sha256 = typeof opts?.sha256 === "string" ? Uint8Array.from(opts.sha256.match(/.{2}/g) ?? [], (v) => parseInt(v, 16)).buffer : opts?.sha256?.slice(0);
    const object = { bytes: value, contentType: opts?.httpMetadata?.contentType, customMetadata: opts?.customMetadata, checksums: sha256 ? { sha256 } : undefined };
    this.objects.set(key, object);
    const wrongSha = new Uint8Array(32).buffer;
    return {
      key: this.putResultMode === "wrong-key" ? "unexpected-key" : key,
      size: this.putResultMode === "wrong-size" ? value.byteLength + 1 : value.byteLength,
      customMetadata: opts?.customMetadata,
      checksums: this.putResultMode === "missing-checksum" ? undefined : { sha256: this.putResultMode === "wrong-checksum" ? wrongSha : sha256 },
    };
  }
  async get(key: string) {
    this.getCalls++;
    const o = this.objects.get(key); if (!o) return null;
    return { size: o.bytes.byteLength, customMetadata: o.customMetadata, checksums: o.checksums, body: new Response(o.bytes).body, text: async () => new TextDecoder().decode(o.bytes), arrayBuffer: async () => o.bytes.slice().buffer };
  }
  async delete(key: string) { this.objects.delete(key); }
  async head(key: string) { const o = this.objects.get(key); return o ? { size: o.bytes.byteLength } : null; }
  async list(opts: { prefix?: string }) {
    const objects = [...this.objects.entries()].filter(([k]) => !opts.prefix || k.startsWith(opts.prefix))
      .map(([key, o]) => ({ key, size: o.bytes.byteLength, uploaded: new Date() }));
    return { objects, truncated: false };
  }
}

const fixtureCourse = (slug: string) => ({
  slug, title: "Fixture course", subtitle: "s", level: "Intermediate", estimatedHours: "10 hours", outcomes: ["a", "b", "c"], prerequisites: "none",
  modules: [
    { id: "m01", title: "Module one", summary: "Summary one", objectives: ["o1", "o2"], lessons: [
      { id: "m01-l01", title: "Lesson one", minutes: 20, blocks: [
        { type: "p", text: "Secret lesson body for m01-l01." },
        { type: "check", id: "check-1", kind: "single", prompt: "Choose the correct answer.", options: ["Wrong", "Right"], correct: [1], explain: "The second option is correct because this is the validated fixture answer." },
        { type: "check", id: "check-2", kind: "multi", prompt: "Choose both correct answers.", options: ["First", "Wrong", "Third", "Wrong again"], correct: [0, 2], explain: "The first and third options are the complete correct set in this fixture." },
        { type: "exercise", title: "Practical task", intro: "Complete the task.", tasks: ["Task one", "Task two"], reflection: "What did you learn?" },
      ] },
      { id: "m01-l02", title: "Lesson two", minutes: 25, blocks: [
        { type: "p", text: "Secret lesson body for m01-l02." },
        { type: "check", id: "check-1", kind: "single", prompt: "Choose the correct answer.", options: ["Wrong", "Right"], correct: [1], explain: "The second option is correct because this is the validated fixture answer." },
        { type: "check", id: "check-2", kind: "multi", prompt: "Choose both correct answers.", options: ["First", "Wrong", "Third", "Wrong again"], correct: [0, 2], explain: "The first and third options are the complete correct set in this fixture." },
        { type: "exercise", title: "Practical task", intro: "Complete the task.", tasks: ["Task one", "Task two"], reflection: "What did you learn?" },
      ] } ] },
    { id: "m02", title: "Module two", summary: "Summary two", objectives: ["o3", "o4"], lessons: [
      { id: "m02-l01", title: "Lesson three", minutes: 30, blocks: [
        { type: "p", text: "Secret lesson body for m02-l01." },
        { type: "check", id: "check-1", kind: "single", prompt: "Choose the correct answer.", options: ["Wrong", "Right"], correct: [1], explain: "The second option is correct because this is the validated fixture answer." },
        { type: "check", id: "check-2", kind: "multi", prompt: "Choose both correct answers.", options: ["First", "Wrong", "Third", "Wrong again"], correct: [0, 2], explain: "The first and third options are the complete correct set in this fixture." },
        { type: "exercise", title: "Practical task", intro: "Complete the task.", tasks: ["Task one", "Task two"], reflection: "What did you learn?" },
      ] } ] },
  ],
  finalProject: { title: "Project", brief: "Brief", deliverables: ["d1", "d2", "d3", "d4"], criteria: ["c1", "c2", "c3", "c4"] },
  references: [], furtherLearning: ["x", "y", "z"],
});

let bucket = new FakeR2();
let env: any;
function makeEnv() {
  bucket = new FakeR2();
  const db = new SqliteD1();
  db.raw.prepare("INSERT INTO sessions(token_hash,email,created_at,expires_at) VALUES(?,?,?,?)").run(sessionTokenHash_(ADMIN), "admin@example.test", now, now + 3600);
  env = { DB: db as any, BUCKET: bucket as any, AUTH_TOKEN_SALT: SALT, ALLOWED_ORIGINS: ORIGIN, PUBLIC_ORIGIN: ORIGIN, RATE_LIMIT_PUBLIC_PER_MINUTE: "100000", LEARNING_PREMIUM_ENABLED: "", ADMIN_USERNAME: "a", ADMIN_PASSWORD_HASH: "x", STORAGE_LIMIT_BYTES: "0", MAX_UPLOAD_BYTES: "0", MAX_FILES_PER_DELIVERY: "0", SESSION_HOURS: "12", DEFAULT_EXPIRY_HOURS: "24", ABANDONED_UPLOAD_GRACE_HOURS: "1", LOGIN_MAX_FAILURES: "8", PAGE_ANALYTICS_ALLOWED: "" };
  return env;
}
// sessionTokenHash is async; the seed is computed once below.
let adminHash = "";
function sessionTokenHash_(_t: string) { return adminHash; }
const ctx = { waitUntil() {}, passThroughOnException() {} } as any;

async function call(method: string, path: string, o: { token?: string | null; body?: unknown; origin?: string | null; raw?: Uint8Array; type?: string } = {}) {
  const headers: Record<string, string> = {};
  if (o.token) headers.Authorization = `Bearer ${o.token}`;
  if (o.origin !== null) headers.Origin = o.origin ?? ORIGIN;
  let body: BodyInit | undefined;
  if (o.raw) { headers["Content-Type"] = o.type ?? "application/pdf"; body = o.raw; }
  else if (o.body !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(o.body); }
  const url = path.startsWith("/api/admin/") ? `https://deliver-api.boztik.com${path}` : `https://deliver-api.boztik.com${path}`;
  const res = await worker.fetch(new Request(url, { method, headers, body }), env, ctx);
  const ct = res.headers.get("Content-Type") || "";
  const isPdf = ct.includes("application/pdf");
  return { status: res.status, headers: res.headers, data: (ct.includes("json") ? await res.json() : isPdf ? await res.arrayBuffer() : null) as any };
}
const admin = (method: string, path: string, body?: unknown) => call(method, `/api/admin/learning/${path}`, { token: ADMIN, body });

async function signup(name: string) {
  const r = await call("POST", "/api/learning/premium/signup", { body: { name } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return { token: r.data.token as string, ref: r.data.ref as string };
}
const ent = (learnerId: string, slug: string) => env.DB.raw.prepare("SELECT * FROM learning_entitlements WHERE learner_id = ? AND course_slug = ?").get(learnerId, slug) as any;
const learnerIdOf = (ref: string) => (env.DB.raw.prepare("SELECT id FROM learning_learners WHERE public_ref = ?").get(ref) as any).id as string;
const auditRows = () => env.DB.raw.prepare("SELECT action, target FROM learning_audit ORDER BY id").all() as any[];

let passed = 0, failed = 0;
async function seedContent() {
  for (const slug of [COURSE, COURSE2]) await putPremiumObject(env, slug, "course", new TextEncoder().encode(JSON.stringify(fixtureCourse(slug))), "application/json", "admin:test");
}
async function test(name: string, fn: () => Promise<void>, { seed = true }: { seed?: boolean } = {}) {
  makeEnv();
  if (seed) await seedContent();
  try { await fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${String((e as Error).stack ?? e).split("\n").slice(0, 6).join("\n       ")}`); }
}

await test("published course availability is loaded with one bounded D1 query", async () => {
  await putPremiumObject(env, COURSE, "course", new TextEncoder().encode(JSON.stringify(fixtureCourse(COURSE))), "application/json", "admin:test");
  const originalPrepare = env.DB.prepare.bind(env.DB);
  const availabilityQueries: string[] = [];
  env.DB.prepare = (sql: string) => {
    if (/FROM learning_premium_content/i.test(sql)) availabilityQueries.push(sql);
    return originalPrepare(sql);
  };
  const available = await publishedCourseSlugs(env);
  assert.deepEqual([...available], [COURSE]);
  assert.equal(availabilityQueries.length, 1, "availability for all Premium courses uses one D1 read");
  assert.ok(availabilityQueries[0]!.includes("course_slug IN (?, ?, ?)"), "the query has one placeholder per Premium course");
}, { seed: false });

// Seed the admin session hash once (sessionTokenHash is async).
adminHash = await sessionTokenHash(ADMIN, SALT);

console.log("Learning Premium access and Command Centre");

await test("key guard: only the premium content and workbook paths are accepted; free and traversal keys are refused", async () => {
  assert.equal(premiumKey("course", COURSE), `learning-premium/content/${COURSE}/course.json`);
  assert.equal(premiumKey("workbook", COURSE), `learning-premium/workbooks/${COURSE}.pdf`);
  assert.match(premiumKey("workbook", COURSE, "a".repeat(64)), /-[a-f0-9]{64}\.pdf$/);
  assert.throws(() => premiumKey("workbook", COURSE, "not-a-sha256"));
  assert.match(premiumKey("workbook", COURSE, "a".repeat(64)), new RegExp(`^learning-premium/workbooks/${COURSE}-[a-f0-9]{64}\\.pdf// Boztik Learning Premium: content access, workbook delivery, Command Centre permissions and audit.
// Real handlers, real migrations on SQLite, in-memory R2. No network, no PayPal.
//   npm run test:learning-premium-access
import assert from "node:assert/strict";
import worker from "../src/index.ts";
import { sumR2Bytes } from "../src/lib/r2.ts";
import { sessionTokenHash } from "../src/lib/auth.ts";
import { PREMIUM_COURSES } from "../src/learning/premium/catalogue.ts";
import { putPremiumObject, premiumKey, assertPremiumKey, publishedCourseSlugs, loadExam, publishedRow } from "../src/learning/premium/content.ts";
import { SqliteD1 } from "./lib/sqlite-d1.mts";

const ORIGIN = "https://www.boztik.com", SALT = "premium-access-salt", ADMIN = "admin-token";
const COURSE = PREMIUM_COURSES[0]!.slug, COURSE2 = PREMIUM_COURSES[1]!.slug;
const now = Math.floor(Date.now() / 1000);
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, ...new TextEncoder().encode("1.7 fixture workbook body")]);

class FakeR2 {
  objects = new Map<string, { bytes: Uint8Array; contentType?: string; customMetadata?: Record<string, string>; checksums?: { sha256?: ArrayBuffer } }>();
  getCalls = 0;
  putResultMode: "normal" | "missing-checksum" | "wrong-checksum" | "wrong-size" | "wrong-key" = "normal";
  async put(key: string, value: Uint8Array, opts?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string>; sha256?: ArrayBuffer | string }) {
    const sha256 = typeof opts?.sha256 === "string" ? Uint8Array.from(opts.sha256.match(/.{2}/g) ?? [], (v) => parseInt(v, 16)).buffer : opts?.sha256?.slice(0);
    const object = { bytes: value, contentType: opts?.httpMetadata?.contentType, customMetadata: opts?.customMetadata, checksums: sha256 ? { sha256 } : undefined };
    this.objects.set(key, object);
    const wrongSha = new Uint8Array(32).buffer;
    return {
      key: this.putResultMode === "wrong-key" ? "unexpected-key" : key,
      size: this.putResultMode === "wrong-size" ? value.byteLength + 1 : value.byteLength,
      customMetadata: opts?.customMetadata,
      checksums: this.putResultMode === "missing-checksum" ? undefined : { sha256: this.putResultMode === "wrong-checksum" ? wrongSha : sha256 },
    };
  }
  async get(key: string) {
    this.getCalls++;
    const o = this.objects.get(key); if (!o) return null;
    return { size: o.bytes.byteLength, customMetadata: o.customMetadata, checksums: o.checksums, body: new Response(o.bytes).body, text: async () => new TextDecoder().decode(o.bytes), arrayBuffer: async () => o.bytes.slice().buffer };
  }
  async delete(key: string) { this.objects.delete(key); }
  async head(key: string) { const o = this.objects.get(key); return o ? { size: o.bytes.byteLength } : null; }
  async list(opts: { prefix?: string }) {
    const objects = [...this.objects.entries()].filter(([k]) => !opts.prefix || k.startsWith(opts.prefix))
      .map(([key, o]) => ({ key, size: o.bytes.byteLength, uploaded: new Date() }));
    return { objects, truncated: false };
  }
}

const fixtureCourse = (slug: string) => ({
  slug, title: "Fixture course", subtitle: "s", level: "Intermediate", estimatedHours: "10 hours", outcomes: ["a", "b", "c"], prerequisites: "none",
  modules: [
    { id: "m01", title: "Module one", summary: "Summary one", objectives: ["o1", "o2"], lessons: [
      { id: "m01-l01", title: "Lesson one", minutes: 20, blocks: [
        { type: "p", text: "Secret lesson body for m01-l01." },
        { type: "check", id: "check-1", kind: "single", prompt: "Choose the correct answer.", options: ["Wrong", "Right"], correct: [1], explain: "The second option is correct because this is the validated fixture answer." },
        { type: "check", id: "check-2", kind: "multi", prompt: "Choose both correct answers.", options: ["First", "Wrong", "Third", "Wrong again"], correct: [0, 2], explain: "The first and third options are the complete correct set in this fixture." },
        { type: "exercise", title: "Practical task", intro: "Complete the task.", tasks: ["Task one", "Task two"], reflection: "What did you learn?" },
      ] },
      { id: "m01-l02", title: "Lesson two", minutes: 25, blocks: [
        { type: "p", text: "Secret lesson body for m01-l02." },
        { type: "check", id: "check-1", kind: "single", prompt: "Choose the correct answer.", options: ["Wrong", "Right"], correct: [1], explain: "The second option is correct because this is the validated fixture answer." },
        { type: "check", id: "check-2", kind: "multi", prompt: "Choose both correct answers.", options: ["First", "Wrong", "Third", "Wrong again"], correct: [0, 2], explain: "The first and third options are the complete correct set in this fixture." },
        { type: "exercise", title: "Practical task", intro: "Complete the task.", tasks: ["Task one", "Task two"], reflection: "What did you learn?" },
      ] } ] },
    { id: "m02", title: "Module two", summary: "Summary two", objectives: ["o3", "o4"], lessons: [
      { id: "m02-l01", title: "Lesson three", minutes: 30, blocks: [
        { type: "p", text: "Secret lesson body for m02-l01." },
        { type: "check", id: "check-1", kind: "single", prompt: "Choose the correct answer.", options: ["Wrong", "Right"], correct: [1], explain: "The second option is correct because this is the validated fixture answer." },
        { type: "check", id: "check-2", kind: "multi", prompt: "Choose both correct answers.", options: ["First", "Wrong", "Third", "Wrong again"], correct: [0, 2], explain: "The first and third options are the complete correct set in this fixture." },
        { type: "exercise", title: "Practical task", intro: "Complete the task.", tasks: ["Task one", "Task two"], reflection: "What did you learn?" },
      ] } ] },
  ],
  finalProject: { title: "Project", brief: "Brief", deliverables: ["d1", "d2", "d3", "d4"], criteria: ["c1", "c2", "c3", "c4"] },
  references: [], furtherLearning: ["x", "y", "z"],
});

let bucket = new FakeR2();
let env: any;
function makeEnv() {
  bucket = new FakeR2();
  const db = new SqliteD1();
  db.raw.prepare("INSERT INTO sessions(token_hash,email,created_at,expires_at) VALUES(?,?,?,?)").run(sessionTokenHash_(ADMIN), "admin@example.test", now, now + 3600);
  env = { DB: db as any, BUCKET: bucket as any, AUTH_TOKEN_SALT: SALT, ALLOWED_ORIGINS: ORIGIN, PUBLIC_ORIGIN: ORIGIN, RATE_LIMIT_PUBLIC_PER_MINUTE: "100000", LEARNING_PREMIUM_ENABLED: "", ADMIN_USERNAME: "a", ADMIN_PASSWORD_HASH: "x", STORAGE_LIMIT_BYTES: "0", MAX_UPLOAD_BYTES: "0", MAX_FILES_PER_DELIVERY: "0", SESSION_HOURS: "12", DEFAULT_EXPIRY_HOURS: "24", ABANDONED_UPLOAD_GRACE_HOURS: "1", LOGIN_MAX_FAILURES: "8", PAGE_ANALYTICS_ALLOWED: "" };
  return env;
}
// sessionTokenHash is async; the seed is computed once below.
let adminHash = "";
function sessionTokenHash_(_t: string) { return adminHash; }
const ctx = { waitUntil() {}, passThroughOnException() {} } as any;

async function call(method: string, path: string, o: { token?: string | null; body?: unknown; origin?: string | null; raw?: Uint8Array; type?: string } = {}) {
  const headers: Record<string, string> = {};
  if (o.token) headers.Authorization = `Bearer ${o.token}`;
  if (o.origin !== null) headers.Origin = o.origin ?? ORIGIN;
  let body: BodyInit | undefined;
  if (o.raw) { headers["Content-Type"] = o.type ?? "application/pdf"; body = o.raw; }
  else if (o.body !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(o.body); }
  const url = path.startsWith("/api/admin/") ? `https://deliver-api.boztik.com${path}` : `https://deliver-api.boztik.com${path}`;
  const res = await worker.fetch(new Request(url, { method, headers, body }), env, ctx);
  const ct = res.headers.get("Content-Type") || "";
  const isPdf = ct.includes("application/pdf");
  return { status: res.status, headers: res.headers, data: (ct.includes("json") ? await res.json() : isPdf ? await res.arrayBuffer() : null) as any };
}
const admin = (method: string, path: string, body?: unknown) => call(method, `/api/admin/learning/${path}`, { token: ADMIN, body });

async function signup(name: string) {
  const r = await call("POST", "/api/learning/premium/signup", { body: { name } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return { token: r.data.token as string, ref: r.data.ref as string };
}
const ent = (learnerId: string, slug: string) => env.DB.raw.prepare("SELECT * FROM learning_entitlements WHERE learner_id = ? AND course_slug = ?").get(learnerId, slug) as any;
const learnerIdOf = (ref: string) => (env.DB.raw.prepare("SELECT id FROM learning_learners WHERE public_ref = ?").get(ref) as any).id as string;
const auditRows = () => env.DB.raw.prepare("SELECT action, target FROM learning_audit ORDER BY id").all() as any[];

let passed = 0, failed = 0;
async function seedContent() {
  for (const slug of [COURSE, COURSE2]) await putPremiumObject(env, slug, "course", new TextEncoder().encode(JSON.stringify(fixtureCourse(slug))), "application/json", "admin:test");
}
async function test(name: string, fn: () => Promise<void>, { seed = true }: { seed?: boolean } = {}) {
  makeEnv();
  if (seed) await seedContent();
  try { await fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${String((e as Error).stack ?? e).split("\n").slice(0, 6).join("\n       ")}`); }
}

await test("published course availability is loaded with one bounded D1 query", async () => {
  await putPremiumObject(env, COURSE, "course", new TextEncoder().encode(JSON.stringify(fixtureCourse(COURSE))), "application/json", "admin:test");
  const originalPrepare = env.DB.prepare.bind(env.DB);
  const availabilityQueries: string[] = [];
  env.DB.prepare = (sql: string) => {
    if (/FROM learning_premium_content/i.test(sql)) availabilityQueries.push(sql);
    return originalPrepare(sql);
  };
  const available = await publishedCourseSlugs(env);
  assert.deepEqual([...available], [COURSE]);
  assert.equal(availabilityQueries.length, 1, "availability for all Premium courses uses one D1 read");
  assert.ok(availabilityQueries[0]!.includes("course_slug IN (?, ?, ?)"), "the query has one placeholder per Premium course");
}, { seed: false });

// Seed the admin session hash once (sessionTokenHash is async).
adminHash = await sessionTokenHash(ADMIN, SALT);

console.log("Learning Premium access and Command Centre");

await test("key guard: only the premium content and workbook paths are accepted; free and traversal keys are refused", async () => {
  assert.equal(premiumKey("course", COURSE), `learning-premium/content/${COURSE}/course.json`);
));
  assert.throws(() => premiumKey("workbook", COURSE, "not-a-sha256"));
  for (const bad of ["deliveries/x", "learning-premium/../deliveries/x", "learning-premium/content/../course.json", "learning-premium/workbooks/a.pdf/../../x", "learning-premium/content/A/course.json"]) {
    assert.throws(() => assertPremiumKey(bad), undefined, bad);
  }
  assert.throws(() => premiumKey("course", "practical-ai-productivity"), undefined, "free slug");
}, { seed: false });

await test("R2 accounting: premium files do not count toward the delivery storage cap", async () => {
  await putPremiumObject(env, COURSE, "workbook", PDF, "application/pdf", "admin:test");
  await bucket.put("deliveries/abc/file.bin", new Uint8Array(100));
  const sum = await sumR2Bytes(env);
  assert.equal(sum.bytes, 100); assert.equal(sum.objects, 1);
}, { seed: false });

await test("admin content: unknown learner routes and non-admins are refused; invalid course JSON is rejected with reasons", async () => {
  const anon = await call("POST", `/api/admin/learning/premium/content/${COURSE}/course`, { token: null, body: {} });
  assert.equal(anon.status, 401);
  const forged = await call("POST", `/api/admin/learning/premium/content/${COURSE}/course`, { token: "forged", body: {} });
  assert.equal(forged.status, 401);
  const bad = await admin("POST", `premium/content/${COURSE}/course`, { slug: COURSE, modules: [] });
  assert.equal(bad.status, 422); assert.ok(bad.data.errors.length > 0);
  const wrongSlug = await admin("POST", `premium/content/${COURSE}/course`, fixtureCourse("other"));
  assert.equal(wrongSlug.status, 422);
  const freeSlug = await admin("POST", "premium/content/practical-ai-productivity/course", fixtureCourse("practical-ai-productivity"));
  assert.equal(freeSlug.status, 404);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_premium_content").get().n, 0, "nothing stored when validation fails");
}, { seed: false });

await test("admin content: exam is refused before its course; workbook must be a PDF; a valid PDF is stored privately and audited", async () => {
  const examFirst = await admin("POST", `premium/content/${COURSE}/exam`, { passMark: 70, questions: [] });
  assert.equal(examFirst.status, 409, "the course must be published before its exam bank");
  assert.equal(examFirst.data.code, "course_first");
  const notPdf = await call("POST", `/api/admin/learning/premium/content/${COURSE}/workbook`, { token: ADMIN, raw: new TextEncoder().encode("hello world"), type: "application/pdf" });
  assert.equal(notPdf.status, 400);
  const wrongType = await call("POST", `/api/admin/learning/premium/content/${COURSE}/workbook`, { token: ADMIN, raw: PDF, type: "text/plain" });
  assert.equal(wrongType.status, 415);
  const ok = await call("POST", `/api/admin/learning/premium/content/${COURSE}/workbook`, { token: ADMIN, raw: PDF, type: "application/pdf" });
  assert.equal(ok.status, 201);
  const publishedWorkbook = await publishedRow(env, COURSE, "workbook");
  assert.ok(publishedWorkbook?.r2_key && bucket.objects.has(publishedWorkbook.r2_key), "the published workbook uses its immutable digest key");
  assert.ok(auditRows().some((r) => r.action === "premium_workbook_published"));
  const meta = await admin("GET", `premium/content/${COURSE}`);
  assert.equal(meta.data.published[0].kind, "workbook");
}, { seed: false });


await test("Premium publishing verifies the R2 PUT result before switching the published version", async () => {
  const original = await putPremiumObject(env, COURSE, "workbook", PDF, "application/pdf", "admin:test");
  const originalKey = original.r2_key;
  const originalVersion = original.version;
  bucket.putResultMode = "wrong-checksum";
  const replacement = new Uint8Array([...PDF, 0x20]);
  const response = await call("POST", `/api/admin/learning/premium/content/${COURSE}/workbook`, { token: ADMIN, raw: replacement, type: "application/pdf" });
  assert.equal(response.status, 503);
  assert.equal(response.data?.code, "content_store_unverified");
  const stillPublished = await publishedRow(env, COURSE, "workbook");
  assert.equal(stillPublished?.r2_key, originalKey, "failed R2 verification must not change the published object pointer");
  assert.equal(stillPublished?.version, originalVersion, "failed R2 verification must not increment the published version");
  assert.ok(bucket.objects.has(originalKey), "the previous immutable workbook remains stored");
  assert.ok(!auditRows().some((row) => row.action === "premium_workbook_published"), "failed verification is not audited as a successful publication");
});

await test("Premium publishing fails closed when R2 omits the native SHA-256 checksum", async () => {
  bucket.putResultMode = "missing-checksum";
  const response = await call("POST", `/api/admin/learning/premium/content/${COURSE}/workbook`, { token: ADMIN, raw: PDF, type: "application/pdf" });
  assert.equal(response.status, 503);
  assert.equal(response.data?.code, "content_store_unverified");
  assert.equal((await publishedRow(env, COURSE, "workbook")), null, "content without verified R2 checksum must not become published");
});


await test("Premium publishing verifies the R2 PUT result before switching the published version", async () => {
  const original = await putPremiumObject(env, COURSE, "workbook", PDF, "application/pdf", "admin:test");
  const originalKey = original.r2_key;
  const originalVersion = original.version;
  bucket.putResultMode = "wrong-checksum";
  const replacement = new Uint8Array([...PDF, 0x20]);
  const response = await call("POST", `/api/admin/learning/premium/content/${COURSE}/workbook`, { token: ADMIN, raw: replacement, type: "application/pdf" });
  assert.equal(response.status, 503);
  assert.equal(response.data?.code, "content_store_unverified");
  const stillPublished = await publishedRow(env, COURSE, "workbook");
  assert.equal(stillPublished?.r2_key, originalKey, "failed R2 verification must not change the published object pointer");
  assert.equal(stillPublished?.version, originalVersion, "failed R2 verification must not increment the published version");
  assert.ok(bucket.objects.has(originalKey), "the previous immutable workbook remains stored");
  assert.ok(!auditRows().some((row) => row.action === "premium_workbook_published"), "failed verification is not audited as a successful publication");
});

await test("Premium publishing fails closed when R2 omits the native SHA-256 checksum", async () => {
  bucket.putResultMode = "missing-checksum";
  const response = await call("POST", `/api/admin/learning/premium/content/${COURSE}/workbook`, { token: ADMIN, raw: PDF, type: "application/pdf" });
  assert.equal(response.status, 503);
  assert.equal(response.data?.code, "content_store_unverified");
  assert.equal((await publishedRow(env, COURSE, "workbook")), null, "content without verified R2 checksum must not become published");
});

await test("checkout is refused until the course content is published (never sell what cannot be delivered)", async () => {
  const l = await signup("Early Buyer");
  const r = await call("POST", "/api/learning/premium/checkout", { token: l.token, body: { courseSlug: COURSE } });
  assert.equal(r.status, 503); assert.equal(r.data.code, "premium_unavailable", "premium switch is off in this fixture");
  Object.assign(env, { LEARNING_PREMIUM_ENABLED: "1", PAYPAL_CLIENT_ID: "c", PAYPAL_CLIENT_SECRET: "s", PAYPAL_WEBHOOK_ID: "w" });
  const r2 = await call("POST", "/api/learning/premium/checkout", { token: l.token, body: { courseSlug: COURSE } });
  assert.equal(r2.status, 503); assert.equal(r2.data.code, "course_not_published");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_purchases").get().n, 0, "no order row for an unpublished course");
}, { seed: false });

await test("content is locked: no entitlement means no outline, lesson or workbook; anonymous is 401", async () => {
  const l = await signup("No Access");
  for (const p of [`/api/learning/premium/courses/${COURSE}/outline`, `/api/learning/premium/courses/${COURSE}/lessons/m01-l01`, `/api/learning/premium/courses/${COURSE}/workbook`]) {
    const r = await call("GET", p, { token: l.token });
    assert.equal(r.status, 402, p);
    assert.equal(r.data?.code ?? "", "premium_access_required", p);
    assert.equal((await call("GET", p, { token: null })).status, 401, `${p} anonymous`);
    const raw = JSON.stringify(r.data ?? "");
    assert.ok(!raw.includes("Secret lesson body"), "no lesson text leaks in a refusal");
  }
});

await test("entitled learner reads the outline, one lesson at a time, and the workbook; unknown lessons are 404", async () => {
  const l = await signup("Paid Learner");
  await admin("POST", "premium/entitlements/grant", { learnerRef: l.ref, courseSlug: COURSE, reason: "Test grant for access check" });
  const outline = await call("GET", `/api/learning/premium/courses/${COURSE}/outline`, { token: l.token });
  assert.equal(outline.status, 200);
  assert.equal(outline.data.modules[0].lessons.length, 2);
  assert.ok(!JSON.stringify(outline.data).includes("Secret lesson body"), "outline has no lesson bodies");
  bucket.getCalls = 0;
  const lesson = await call("GET", `/api/learning/premium/courses/${COURSE}/lessons/m01-l02`, { token: l.token });
  assert.equal(lesson.status, 200); assert.equal(lesson.data.lesson.blocks[0].text, "Secret lesson body for m01-l02.");
  assert.equal(bucket.getCalls, 1, "lesson content is fetched from R2 once; visit tracking reuses the verified course object");
  assert.deepEqual(lesson.data.navigation, {
    previous: { id: "m01-l01", title: "Lesson one" },
    next: { id: "m02-l01", title: "Lesson three" },
  }, "lesson response provides adjacent navigation without requiring an outline request");
  const firstLesson = await call("GET", `/api/learning/premium/courses/${COURSE}/lessons/m01-l01`, { token: l.token });
  assert.equal(firstLesson.status, 200);
  assert.equal(firstLesson.data.navigation.previous, null, "first lesson has no previous lesson");
  assert.deepEqual(firstLesson.data.navigation.next, { id: "m01-l02", title: "Lesson two" });
  const lastLesson = await call("GET", `/api/learning/premium/courses/${COURSE}/lessons/m02-l01`, { token: l.token });
  assert.equal(lastLesson.status, 200);
  assert.deepEqual(lastLesson.data.navigation.previous, { id: "m01-l02", title: "Lesson two" });
  assert.equal(lastLesson.data.navigation.next, null, "last lesson has no next lesson");
  assert.equal((await call("GET", `/api/learning/premium/courses/${COURSE}/lessons/m09-l99`, { token: l.token })).status, 404);
  // Access is per course: the same learner does not get the second course.
  assert.equal((await call("GET", `/api/learning/premium/courses/${COURSE2}/outline`, { token: l.token })).status, 402);
  // A free course is not a premium course, whoever asks.
  assert.equal((await call("GET", "/api/learning/premium/courses/practical-ai-productivity/outline", { token: l.token })).status, 404);
});

await test("a learner cannot use another learner's entitlement (tokens are per learner)", async () => {
  const a = await signup("Owner"); const b = await signup("Neighbour");
  await admin("POST", "premium/entitlements/grant", { learnerRef: a.ref, courseSlug: COURSE, reason: "Test grant for isolation" });
  assert.equal((await call("GET", `/api/learning/premium/courses/${COURSE}/outline`, { token: a.token })).status, 200);
  assert.equal((await call("GET", `/api/learning/premium/courses/${COURSE}/outline`, { token: b.token })).status, 402);
});

await test("workbook: entitled learner gets an attachment with no-store caching, and the download is logged", async () => {
  await putPremiumObject(env, COURSE, "workbook", PDF, "application/pdf", "admin:test");
  const l = await signup("Downloader");
  await admin("POST", "premium/entitlements/grant", { learnerRef: l.ref, courseSlug: COURSE, reason: "Test grant for download" });
  const r = await call("GET", `/api/learning/premium/courses/${COURSE}/workbook`, { token: l.token });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("Content-Type"), "application/pdf");
  assert.match(r.headers.get("Content-Disposition") ?? "", /^attachment; filename="/);
  assert.equal(r.headers.get("Cache-Control"), "private, no-store");
  assert.equal(new Uint8Array(r.data).byteLength, PDF.byteLength);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_workbook_downloads WHERE learner_id = ?").get(learnerIdOf(l.ref)).n, 1);
});

await test("workbook delivery refuses an R2 object whose size differs from published metadata", async () => {
  await putPremiumObject(env, COURSE, "workbook", PDF, "application/pdf", "admin:test");
  const l = await signup("Changed workbook object");
  await admin("POST", "premium/entitlements/grant", { learnerRef: l.ref, courseSlug: COURSE, reason: "Test grant for changed workbook object" });
  bucket.objects.get((await publishedRow(env, COURSE, "workbook"))!.r2_key)!.bytes = new Uint8Array([...PDF, 0x20]);
  const r = await call("GET", `/api/learning/premium/courses/${COURSE}/workbook`, { token: l.token });
  assert.ok(r.status >= 500);
  assert.equal(r.data?.code, "workbook_updating");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_workbook_downloads").get().n, 0, "invalid object is not logged as a delivered download");
});

await test("workbook delivery refuses same-size object tampering when the R2 checksum metadata no longer matches", async () => {
  await putPremiumObject(env, COURSE, "workbook", PDF, "application/pdf", "admin:test");
  const l = await signup("Same-size changed workbook");
  await admin("POST", "premium/entitlements/grant", { learnerRef: l.ref, courseSlug: COURSE, reason: "Test grant for same-size workbook tampering" });
  const changed = PDF.slice();
  changed[changed.length - 1] = changed[changed.length - 1]! ^ 1;
  const stored = bucket.objects.get((await publishedRow(env, COURSE, "workbook"))!.r2_key)!;
  stored.bytes = changed;
  // Model a replacement upload: R2's native checksum changes with the object bytes,
  // while the published D1 digest and old custom metadata remain trusted and unchanged.
  assert.ok(stored.checksums?.sha256, "FakeR2 must retain the native SHA-256 checksum from putPremiumObject");
  const originalDigest = new Uint8Array(stored.checksums.sha256);
  const changedDigest = new Uint8Array(await crypto.subtle.digest("SHA-256", changed));
  assert.notDeepEqual([...originalDigest], [...changedDigest], "replacement bytes must produce a different native checksum");
  stored.checksums = { sha256: changedDigest.buffer };
  assert.deepEqual([...new Uint8Array(stored.checksums.sha256)], [...changedDigest], "FakeR2 must expose the replacement object's native checksum");
  const r = await call("GET", `/api/learning/premium/courses/${COURSE}/workbook`, { token: l.token });
  assert.equal(r.status, 503, `tampered workbook should fail closed; got HTTP ${r.status} with body ${JSON.stringify(r.data)}`);
  assert.equal(r.data?.code, "workbook_updating");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_workbook_downloads").get().n, 0, "tampered workbook is not logged as delivered");
});

await test("exam JSON refuses content that no longer matches its published SHA-256 digest", async () => {
  const exam = { passMark: 70, questions: [{ id: "q1", prompt: "Fixture?", options: ["A", "B"], correct: [0] }] };
  await putPremiumObject(env, COURSE, "exam", new TextEncoder().encode(JSON.stringify(exam)), "application/json", "admin:test");
  const key = (await publishedRow(env, COURSE, "exam"))!.r2_key;
  bucket.objects.get(key)!.bytes = new TextEncoder().encode(JSON.stringify({ ...exam, passMark: 10 }));
  await assert.rejects(() => loadExam(env, COURSE), /This Premium course is being updated/);
});

await test("workbook delivery refuses a valid Premium key belonging to a different course", async () => {
  await putPremiumObject(env, COURSE, "workbook", PDF, "application/pdf", "admin:test");
  const l = await signup("Corrupt workbook metadata");
  await admin("POST", "premium/entitlements/grant", { learnerRef: l.ref, courseSlug: COURSE, reason: "Test grant for corrupt workbook metadata" });
  env.DB.raw.prepare("UPDATE learning_premium_content SET r2_key = ? WHERE course_slug = ? AND kind = 'workbook'")
    .run(`learning-premium/workbooks/${COURSE2}.pdf`, COURSE);
  bucket.getCalls = 0;
  const r = await call("GET", `/api/learning/premium/courses/${COURSE}/workbook`, { token: l.token });
  assert.ok(r.status >= 500, "unsafe published metadata must fail closed");
  assert.equal(bucket.getCalls, 0, "the untrusted key is rejected before any R2 read");
});

await test("course content refuses a valid Premium object key belonging to a different course", async () => {
  await seedContent();
  const l = await signup("Cross-course content key");
  await admin("POST", "premium/entitlements/grant", { learnerRef: l.ref, courseSlug: COURSE, reason: "Test grant for cross-course key validation" });
  env.DB.raw.prepare("UPDATE learning_premium_content SET r2_key = ? WHERE course_slug = ? AND kind = 'course'")
    .run(`learning-premium/content/${COURSE2}/course.json`, COURSE);
  bucket.getCalls = 0;
  const r = await call("GET", `/api/learning/premium/courses/${COURSE}/outline`, { token: l.token });
  assert.ok(r.status >= 500, "mismatched published metadata must fail closed");
  assert.equal(bucket.getCalls, 0, "the other course's object is never read");
});

await test("grant / revoke / restore: justification is required, each step is logged, and access follows the rules", async () => {
  const l = await signup("Admin Test");
  const id = learnerIdOf(l.ref);
  assert.equal((await admin("POST", "premium/entitlements/grant", { learnerRef: l.ref, courseSlug: COURSE, reason: "short" })).status, 400, "reason too short");
  assert.equal((await admin("POST", "premium/entitlements/grant", { learnerRef: l.ref, courseSlug: "practical-ai-productivity", reason: "A valid reason here" })).status, 404, "free course");
  assert.equal((await admin("POST", "premium/entitlements/grant", { learnerRef: "LN-NOPE0000", courseSlug: COURSE, reason: "A valid reason here" })).status, 404, "unknown learner");
  assert.equal((await admin("POST", "premium/entitlements/restore", { learnerRef: l.ref, courseSlug: COURSE, reason: "Nothing to restore here" })).status, 409);
  assert.equal((await admin("POST", "premium/entitlements/grant", { learnerRef: l.ref, courseSlug: COURSE, reason: "Customer support case 12" })).status, 200);
  assert.equal((await admin("POST", "premium/entitlements/grant", { learnerRef: l.ref, courseSlug: COURSE, reason: "Customer support case 12" })).status, 409, "no double grant");
  assert.equal((await call("GET", `/api/learning/premium/courses/${COURSE}/outline`, { token: l.token })).status, 200);
  assert.equal((await admin("POST", "premium/entitlements/revoke", { learnerRef: l.ref, courseSlug: COURSE, reason: "Chargeback investigation" })).status, 200);
  assert.equal(ent(id, COURSE).status, "revoked"); assert.equal(ent(id, COURSE).revoke_source, "admin");
  assert.equal((await call("GET", `/api/learning/premium/courses/${COURSE}/outline`, { token: l.token })).status, 402);
  assert.equal((await admin("POST", "premium/entitlements/grant", { learnerRef: l.ref, courseSlug: COURSE, reason: "Trying to skip restore" })).status, 409, "grant does not silently restore");
  assert.equal((await admin("POST", "premium/entitlements/restore", { learnerRef: l.ref, courseSlug: COURSE, reason: "Chargeback closed in our favour" })).status, 200);
  assert.equal((await call("GET", `/api/learning/premium/courses/${COURSE}/outline`, { token: l.token })).status, 200);
  const actions = (env.DB.raw.prepare("SELECT action FROM learning_entitlement_events WHERE learner_id = ? ORDER BY id").all(id) as any[]).map((r) => r.action);
  assert.deepEqual(actions, ["grant", "revoke", "restore"]);
  const audited = auditRows().filter((r) => r.target === `${l.ref}:${COURSE}`).map((r) => r.action);
  assert.deepEqual(audited, ["premium_grant", "premium_revoke", "premium_restore"]);
});

await test("refund-based removal cannot be restored by hand; PayPal state decides", async () => {
  const l = await signup("Refunded");
  const id = learnerIdOf(l.ref);
  env.DB.raw.prepare("INSERT INTO learning_purchases (id, reference, learner_id, course_slug, amount_cents, currency, status, activation_status, created_at, updated_at) VALUES ('p1','BZP-AAAA-BBBB-CCCC', ?, ?, 500, 'USD', 'refunded', 'revoked', ?, ?)").run(id, COURSE, now, now);
  env.DB.raw.prepare("INSERT INTO learning_entitlements (id, learner_id, course_slug, source, purchase_id, status, revoke_source, granted_at, revoked_at, updated_at) VALUES ('e1', ?, ?, 'purchase', 'p1', 'revoked', 'refund', ?, ?, ?)").run(id, COURSE, now, now, now);
  const r = await admin("POST", "premium/entitlements/restore", { learnerRef: l.ref, courseSlug: COURSE, reason: "Customer says the refund was wrong" });
  assert.equal(r.status, 409); assert.equal(r.data.code, "refund_revocation");
  assert.equal(ent(id, COURSE).status, "revoked");
});

await test("overview: gross, refunded and net are computed from captured money, and PayPal fees are shown separately", async () => {
  const ins = (ref: string, status: string, refunded: number, fee: number | null, amount = 500, activation = "active") =>
    env.DB.raw.prepare("INSERT INTO learning_purchases (id, reference, course_slug, amount_cents, currency, status, activation_status, refunded_cents, paypal_fee_cents, created_at, updated_at) VALUES (?, ?, ?, ?, 'USD', ?, ?, ?, ?, ?, ?)")
      .run(ref, ref, COURSE, amount, status, activation, refunded, fee, now, now);
  ins("r1", "completed", 0, 50); ins("r2", "refunded", 500, 50); ins("r3", "partially_refunded", 200, 30);
  ins("r4", "completed", 0, null, 500, "failed"); ins("r5", "review", 0, null);
  const ov = await admin("GET", "premium/overview");
  assert.equal(ov.status, 200);
  assert.equal(ov.data.revenue.grossCents, 2000, "captured money counts, including completed-but-not-activated; review rows do not");
  assert.equal(ov.data.revenue.refundedCents, 700);
  assert.equal(ov.data.revenue.netCents, 2000 - 700);
  assert.equal(ov.data.revenue.paypalFeesCents, 130);
  assert.equal(ov.data.attention.paidNotActive, 1);
  assert.equal(ov.data.attention.inReview, 1);
  const inc = await admin("GET", "premium/inconsistencies");
  assert.equal(inc.data.paidNotActive.length, 1);
});

await test("purchase detail shows status and history but never payer details or raw PayPal payloads", async () => {
  env.DB.raw.prepare("INSERT INTO learning_purchases (id, reference, course_slug, amount_cents, currency, status, activation_status, created_at, updated_at) VALUES ('d1','BZP-DDDD-EEEE-FFFF', ?, 500, 'USD', 'pending', 'none', ?, ?)").run(COURSE, now, now);
  const r = await admin("GET", "premium/purchases/BZP-DDDD-EEEE-FFFF");
  assert.equal(r.status, 200);
  const text = JSON.stringify(r.data);
  for (const forbidden of ["payer", "email", "address", "raw", "token_hash", "recovery"]) assert.ok(!text.toLowerCase().includes(forbidden), forbidden);
});

await test("published content is served only to entitled learners even after another course is published", async () => {
  const l = await signup("Mixed");
  await admin("POST", "premium/entitlements/grant", { learnerRef: l.ref, courseSlug: COURSE2, reason: "Test grant for second course" });
  assert.equal((await call("GET", `/api/learning/premium/courses/${COURSE2}/outline`, { token: l.token })).status, 200);
  assert.equal((await call("GET", `/api/learning/premium/courses/${COURSE}/outline`, { token: l.token })).status, 402);
});

await test("Premium progression: server grades checks, hides answer keys, enforces order and engagement, and keeps the exam locked", async () => {
  const l = await signup("Progress learner");
  await admin("POST", "premium/entitlements/grant", { learnerRef: l.ref, courseSlug: COURSE, reason: "Test grant for progression" });
  const outline = await call("GET", `/api/learning/premium/courses/${COURSE}/outline`, { token: l.token });
  assert.equal(outline.status, 200); assert.equal(outline.data.progress.completedLessons, 0); assert.equal(outline.data.progress.examUnlocked, false);
  const firstPath = `/api/learning/premium/courses/${COURSE}/lessons/m01-l01`;
  const lesson = await call("GET", firstPath, { token: l.token });
  assert.equal(lesson.status, 200);
  assert.equal(lesson.data.progress.lessons.length, 1, "lesson view returns only the active lesson's progress");
  assert.equal(lesson.data.progress.lessons[0].lessonId, "m01-l01");
  const checks = lesson.data.lesson.blocks.filter((b: any) => b.type === "check");
  assert.equal(checks.length, 2); assert.ok(checks.every((b: any) => !("correct" in b) && !("explain" in b)), "answer keys and explanations must stay server-side");
  const wrong = await call("POST", firstPath + "/checks/check-1", { token: l.token, body: { answers: [0] } });
  assert.equal(wrong.status, 200); assert.equal(wrong.data.correct, false);
  const afterWrong = await call("GET", firstPath, { token: l.token });
  assert.equal(afterWrong.data.lesson.blocks.find((b: any) => b.id === "check-1").passed, false, "wrong answers are not persisted as passed");
  const right1 = await call("POST", firstPath + "/checks/check-1", { token: l.token, body: { answers: [1] } });
  assert.equal(right1.status, 200); assert.equal(right1.data.correct, true);
  assert.equal(right1.data.progress.lessons.length, 1, "knowledge-check response avoids loading all course progress rows");
  assert.equal(right1.data.progress.lessons[0].checksPassed, 1);
  const right2 = await call("POST", firstPath + "/checks/check-2", { token: l.token, body: { answers: [2, 0] } });
  assert.equal(right2.status, 200); assert.equal(right2.data.correct, true);
  const refreshedLesson = await call("GET", firstPath, { token: l.token });
  const refreshedChecks = refreshedLesson.data.lesson.blocks.filter((b: any) => b.type === "check");
  assert.deepEqual(refreshedChecks.map((b: any) => b.passed), [true, true], "passed checks survive a page reload");
  assert.equal(refreshedLesson.data.progress.lessons[0].checksPassed, 2, "lesson progress and rendered passed state use the same saved check records");
  assert.ok(refreshedChecks.every((b: any) => !("correct" in b) && !("explain" in b)), "restoring state must not expose answer keys");
  const tooSoon = await call("POST", firstPath + "/complete", { token: l.token, body: { exerciseAcknowledged: true } });
  assert.equal(tooSoon.status, 409); assert.equal(tooSoon.data.code, "lesson_engagement_required");
  const courseSha = env.DB.raw.prepare("SELECT sha256 FROM learning_premium_content WHERE course_slug = ? AND kind = 'course'").get(COURSE).sha256 as string;
  env.DB.raw.prepare("UPDATE learning_premium_lesson_visits SET started_at = ? WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?")
    .run(now - 600, learnerIdOf(l.ref), COURSE, courseSha, "m01-l01");
  const noAck = await call("POST", firstPath + "/complete", { token: l.token, body: { exerciseAcknowledged: false } });
  assert.equal(noAck.status, 409); assert.equal(noAck.data.code, "lesson_exercise_required");
  const done = await call("POST", firstPath + "/complete", { token: l.token, body: { exerciseAcknowledged: true } });
  assert.equal(done.status, 200); assert.equal(done.data.progress.completedLessons, 1);
  const secondPath = `/api/learning/premium/courses/${COURSE}/lessons/m02-l01`;
  await call("GET", secondPath, { token: l.token });
  const skip = await call("POST", secondPath + "/complete", { token: l.token, body: { exerciseAcknowledged: true } });
  assert.equal(skip.status, 409); assert.equal(skip.data.code, "previous_lesson_required");
  assert.equal((await call("GET", `/api/learning/premium/courses/${COURSE}/outline`, { token: l.token })).data.progress.examUnlocked, false);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
