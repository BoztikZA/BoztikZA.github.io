// Boztik Learning Premium: content access, workbook delivery, Command Centre permissions and audit.
// Real handlers, real migrations on SQLite, in-memory R2. No network, no PayPal.
//   npm run test:learning-premium-access
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import worker from "../src/index.ts";
import { sumR2Bytes } from "../src/lib/r2.ts";
import { sessionTokenHash } from "../src/lib/auth.ts";
import { PREMIUM_COURSES } from "../src/learning/premium/catalogue.ts";
import { putPremiumObject, premiumKey, assertPremiumKey, publishedCourseSlugs, loadExam, publishedRow } from "../src/learning/premium/content.ts";
import { getPublishedWorkbookBytes, inventorySupabaseWorkbookOrphans, migratePublishedWorkbookToSupabase, restorePublishedWorkbookToR2 } from "../src/learning/premium/storage.ts";
import { PREMIUM_MIGRATIONS } from "../src/learning/premium/database-readiness.ts";
import { startPremiumExam, saveExamDraft, getPremiumAttempt, listPremiumAttempts, submitPremiumExam } from "../src/learning/premium/exam.ts";
import { SqliteD1 } from "./lib/sqlite-d1.mts";

const ORIGIN = "https://www.boztik.com", SALT = "premium-access-salt", ADMIN = "admin-token";
const COURSE = PREMIUM_COURSES[0]!.slug, COURSE2 = PREMIUM_COURSES[1]!.slug, COURSE3 = PREMIUM_COURSES[2]!.slug;
const now = Math.floor(Date.now() / 1000);
const masterPdf = await PDFDocument.create();
const masterPage = masterPdf.addPage([595.28, 841.89]);
masterPage.drawText("Fixture master workbook");
const PDF = await masterPdf.save();

class FakeR2 {
  objects = new Map<string, { bytes: Uint8Array; contentType?: string; customMetadata?: Record<string, string>; checksums?: { sha256?: ArrayBuffer }; uploaded: Date }>();
  getCalls = 0;
  putResultMode: "normal" | "missing-checksum" | "wrong-checksum" | "wrong-size" | "wrong-key" = "normal";
  async put(key: string, value: Uint8Array, opts?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string>; sha256?: ArrayBuffer | string }) {
    const sha256 = typeof opts?.sha256 === "string" ? Uint8Array.from(opts.sha256.match(/.{2}/g) ?? [], (v) => parseInt(v, 16)).buffer : opts?.sha256?.slice(0);
    const object = { bytes: value, contentType: opts?.httpMetadata?.contentType, customMetadata: opts?.customMetadata, checksums: sha256 ? { sha256 } : undefined, uploaded: new Date() };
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
  listPageSize = 1000;
  repeatListCursor = false;
  missingListCursor = false;
  async list(opts: { prefix?: string; limit?: number; cursor?: string }) {
    const all = [...this.objects.entries()].filter(([k]) => !opts.prefix || k.startsWith(opts.prefix))
      .map(([key, o]) => ({ key, size: o.bytes.byteLength, uploaded: o.uploaded }));
    const start = opts.cursor ? Number(opts.cursor) : 0;
    const pageSize = Math.min(opts.limit ?? 1000, this.listPageSize);
    const objects = all.slice(start, start + pageSize);
    const truncated = start + objects.length < all.length;
    const next = String(start + objects.length);
    return {
      objects,
      truncated,
      cursor: truncated ? (this.missingListCursor ? undefined : this.repeatListCursor ? (opts.cursor ?? next) : next) : undefined,
    };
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
  db.raw.exec("CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT DEFAULT CURRENT_TIMESTAMP)");
  const insertMigration = db.raw.prepare("INSERT INTO d1_migrations (name) VALUES (?)");
  for (const name of PREMIUM_MIGRATIONS) insertMigration.run(name);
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

function mockSupabaseWorkbookStorage() {
  env.SUPABASE_URL = "https://boztik-test.supabase.co";
  env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  const objects = new Map<string, Uint8Array>();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/storage/v1/bucket/premium-workbooks")) {
      return new Response(JSON.stringify({
        id: "premium-workbooks", name: "premium-workbooks", public: false,
        file_size_limit: 50 * 1024 * 1024, allowed_mime_types: ["application/pdf"],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    const method = init?.method ?? "GET";
    const key = decodeURIComponent(url.split("/storage/v1/object/premium-workbooks/")[1] ?? "");
    if (!key) throw new Error("Unexpected Supabase workbook request.");
    if (method === "POST") {
      objects.set(key, new Uint8Array(await new Response(init?.body).arrayBuffer()));
      return new Response(JSON.stringify({ Key: key }), { status: 200 });
    }
    const bytes = objects.get(key);
    return bytes
      ? new Response(bytes, { status: 200, headers: { "Content-Type": "application/pdf", "Content-Length": String(bytes.byteLength) } })
      : new Response(null, { status: 404 });
  }) as typeof fetch;
  return () => { globalThis.fetch = originalFetch; };
}

let passed = 0, failed = 0;
async function seedContent() {
  for (const slug of [COURSE, COURSE2, COURSE3]) await putPremiumObject(env, slug, "course", new TextEncoder().encode(JSON.stringify(fixtureCourse(slug))), "application/json", "admin:test");
}
async function test(name: string, fn: () => Promise<void>, { seed = true }: { seed?: boolean } = {}) {
  makeEnv();
  if (seed) await seedContent();
  try { await fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${String((e as Error).stack ?? e).split("\n").slice(0, 6).join("\n       ")}`); }
}

await test("published course availability is loaded with one bounded D1 query", async () => {
  await putPremiumObject(env, COURSE, "course", new TextEncoder().encode(JSON.stringify(fixtureCourse(COURSE))), "application/json", "admin:test");
  await putPremiumObject(env, COURSE, "exam", new TextEncoder().encode("{}"), "application/json", "admin:test");
  await putPremiumObject(env, COURSE, "workbook", PDF, "application/pdf", "admin:test");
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

await test("Premium admin writes fail closed when the production migration ledger is incomplete", async () => {
  env.DB.raw.prepare("DELETE FROM d1_migrations WHERE name = ?").run("0053_learning_premium_storage_provider.sql");
  const response = await admin("POST", `premium/content/${COURSE}/course`, fixtureCourse(COURSE));
  assert.equal(response.status, 503);
  assert.equal(response.data.code, "premium_database_not_ready");
  assert.equal(await publishedRow(env, COURSE, "course"), null, "no content is published while schema readiness is blocked");
}, { seed: false });

await test("database readiness endpoint is admin-only and checks migration records plus real schema", async () => {
  const insert = env.DB.raw.prepare("INSERT OR IGNORE INTO d1_migrations (name) VALUES (?)");
  for (const name of PREMIUM_MIGRATIONS) insert.run(name);
  const anonymous = await call("GET", "/api/admin/learning/premium/database-readiness", { token: null });
  assert.equal(anonymous.status, 401);
  const result = await admin("GET", "premium/database-readiness");
  assert.equal(result.status, 200);
  assert.equal(result.data.readiness.status, "ready");
  assert.equal(result.data.readiness.ready, true);
  assert.equal(result.data.readiness.appliedMigrationCount, 13);
  assert.deepEqual(result.data.readiness.missingMigrations, []);
  assert.deepEqual(result.data.readiness.missingTables, []);
  assert.deepEqual(result.data.readiness.missingColumns, []);
}, { seed: false });

await test("Premium exam: completed learners get a private resumable attempt with versioned drafts and one immutable server-graded result", async () => {
  const learner = await signup("Exam Integrity Learner");
  const learnerId = learnerIdOf(learner.ref);
  const grant = await admin("POST", "premium/entitlements/grant", {
    learnerRef: learner.ref, courseSlug: COURSE, reason: "Test grant for exam attempt integrity",
  });
  assert.equal(grant.status, 200);

  const lessonIds = ["m01-l01", "m01-l02", "m02-l01"];
  for (const lessonId of lessonIds) {
    const lessonPath = `/api/learning/premium/courses/${COURSE}/lessons/${lessonId}`;
    assert.equal((await call("GET", lessonPath, { token: learner.token })).status, 200);
    assert.equal((await call("POST", lessonPath + "/checks/check-1", {
      token: learner.token, body: { answers: [1] },
    })).data.correct, true);
    assert.equal((await call("POST", lessonPath + "/checks/check-2", {
      token: learner.token, body: { answers: [0, 2] },
    })).data.correct, true);
    const courseSha = (await publishedRow(env, COURSE, "course"))!.sha256;
    env.DB.raw.prepare(
      "UPDATE learning_premium_lesson_visits SET started_at = ? WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?",
    ).run(now - 600, learnerId, COURSE, courseSha, lessonId);
    const complete = await call("POST", lessonPath + "/complete", {
      token: learner.token, body: { exerciseAcknowledged: true },
    });
    assert.equal(complete.status, 200, `${lessonId} completion unlocks the final exam`);
  }

  const questions = Array.from({ length: 8 }, (_, index) => {
    const id = `q${index + 1}`;
    return {
      id, module: index < 4 ? "m01" : "m02", kind: "single",
      prompt: `Choose the verified answer for ${id}.`,
      options: [`Wrong A ${id}`, `Correct ${id}`, `Wrong B ${id}`],
      correct: [1], explain: `The verified answer for ${id} is the second option.`,
    };
  });
  await putPremiumObject(env, COURSE, "exam", new TextEncoder().encode(JSON.stringify({
    passMark: 75, questionsPerAttempt: 4, questions,
  })), "application/json", "admin:test");

  await assert.rejects(
    () => startPremiumExam(env, learnerId, COURSE2),
    (error: any) => error?.code === "premium_access_required",
    "a learner cannot start an exam for a course without its entitlement",
  );

  const started = await startPremiumExam(env, learnerId, COURSE);
  assert.equal(started.status, "open");
  assert.equal(started.resumed, false);
  assert.equal(started.questionCount, 4);
  assert.equal(started.questions.length, 4);
  assert.ok(started.questions.every((q: any) =>
    !("correct" in q) && !("explain" in q) && !("correctIndexes" in q)),
  "the live exam never exposes its answer key or explanations");
  assert.equal(started.passMark, 75);
  assert.ok(started.expiresAt > started.startedAt, "the server sets an absolute attempt expiry");

  const bob = await signup("Exam Ownership Bob");
  await admin("POST", "premium/entitlements/grant", {
    learnerRef: bob.ref, courseSlug: COURSE, reason: "Test grant for exam ownership isolation",
  });
  await assert.rejects(
    () => getPremiumAttempt(env, learnerIdOf(bob.ref), COURSE, started.attemptId),
    (error: any) => error?.code === "attempt_not_found",
    "an attempt ID cannot be used to read another learner's exam",
  );

  const resumed = await startPremiumExam(env, learnerId, COURSE);
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.attemptId, started.attemptId, "a second start resumes the same open attempt instead of consuming another attempt");

  const firstQuestion = started.questions[0]!;
  const firstCorrectDisplayIndex = firstQuestion.options.indexOf(`Correct ${firstQuestion.id}`);
  assert.ok(firstCorrectDisplayIndex >= 0, "the displayed option permutation retains the correct answer");
  const partialAnswers = { [firstQuestion.id]: [firstCorrectDisplayIndex] };
  const saved = await saveExamDraft(env, learnerId, COURSE, started.attemptId, {
    draftVersion: 0, answers: partialAnswers,
  });
  assert.equal(saved.draftVersion, 1);
  assert.equal(saved.answered, 1);
  await assert.rejects(
    () => saveExamDraft(env, learnerId, COURSE, started.attemptId, { draftVersion: 0, answers: {} }),
    (error: any) => error?.code === "draft_conflict",
    "a stale tab cannot overwrite a newer saved draft",
  );

  const reopened = await getPremiumAttempt(env, learnerId, COURSE, started.attemptId);
  assert.equal(reopened.status, "open");
  assert.equal(reopened.draftVersion, 1);
  assert.deepEqual(reopened.savedAnswers, partialAnswers, "saved answers are restored using the learner's displayed option order");

  const allCorrect = Object.fromEntries(started.questions.map((question: any) => {
    const index = question.options.indexOf(`Correct ${question.id}`);
    assert.ok(index >= 0);
    return [question.id, [index]];
  }));
  const submitted = await submitPremiumExam(env, learnerId, COURSE, started.attemptId, {
    draftVersion: 1, answers: allCorrect,
  });
  assert.equal(submitted.status, "submitted");
  assert.equal(submitted.scorePercent, 100);
  assert.equal(submitted.passed, true);
  assert.equal(submitted.answerReviewAvailable, true);
  assert.equal(submitted.results.length, 4);
  assert.ok(submitted.results.every((result: any) => result.correct && result.explain),
    "answer explanations are available after the attempt is submitted");

  const retried = await submitPremiumExam(env, learnerId, COURSE, started.attemptId, {
    draftVersion: 1, answers: {},
  });
  assert.equal(retried.status, "submitted");
  assert.equal(retried.scorePercent, 100);
  assert.equal(retried.passed, true, "a duplicate submission returns the committed result and cannot overwrite it");

  const attempts = await listPremiumAttempts(env, learnerId, COURSE);
  assert.equal(attempts.attempts.length, 1);
  assert.equal(attempts.attempts[0]!.status, "submitted");
  assert.equal(attempts.attempts[0]!.passed, true);
  await assert.rejects(
    () => startPremiumExam(env, learnerId, COURSE),
    (error: any) => error?.code === "exam_already_passed",
    "a passed exam version cannot be retaken to improve or replace its result",
  );
});

console.log("Learning Premium access and Command Centre");

await test("key guard: only the premium content and workbook paths are accepted; free and traversal keys are refused", async () => {
  assert.equal(premiumKey("course", COURSE), `learning-premium/content/${COURSE}/course.json`);
  assert.equal(premiumKey("workbook", COURSE), `learning-premium/workbooks/${COURSE}.pdf`);
  assert.match(premiumKey("workbook", COURSE, "a".repeat(64)), /-[a-f0-9]{64}\.pdf$/);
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

await test("admin content: exam is refused before its course; workbook must be a PDF; a valid PDF is verified in private Supabase and R2", async () => {
  const originalFetch = globalThis.fetch;
  const supabaseObjects = new Map<string, Uint8Array>();
  env.SUPABASE_URL = "https://example.supabase.co";
  env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-secret";
  const supabaseFetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === "/storage/v1/bucket/premium-course-content") {
      return new Response(JSON.stringify({ id: "premium-course-content", name: "premium-course-content", public: false, file_size_limit: 3 * 1024 * 1024, allowed_mime_types: ["application/json"] }), { headers: { "Content-Type": "application/json" } });
    }
    if (url.pathname === "/storage/v1/bucket/premium-workbooks") {
      return new Response(JSON.stringify({ id: "premium-workbooks", name: "premium-workbooks", public: false, file_size_limit: 50 * 1024 * 1024, allowed_mime_types: ["application/pdf"] }), { headers: { "Content-Type": "application/json" } });
    }
    const objectPrefix = "/storage/v1/object/";
    assert.ok(url.pathname.startsWith(objectPrefix));
    const rest = url.pathname.slice(objectPrefix.length);
    const [bucketName, ...encodedParts] = rest.split("/");
    const objectKey = encodedParts.map((part) => decodeURIComponent(part)).join("/");
    assert.ok(bucketName === "premium-course-content" || bucketName === "premium-workbooks");
    const method = init?.method ?? "GET";
    if (method === "POST") {
      const uploaded = new Uint8Array(await new Response(init?.body).arrayBuffer());
      supabaseObjects.set(bucketName + "/" + objectKey, uploaded);
      return new Response(JSON.stringify({ Key: objectKey }), { headers: { "Content-Type": "application/json" } });
    }
    const found = supabaseObjects.get(bucketName + "/" + objectKey);
    return found
      ? new Response(found, { headers: { "Content-Length": String(found.byteLength), "Content-Type": bucketName === "premium-workbooks" ? "application/pdf" : "application/json" } })
      : new Response(null, { status: 404 });
  };
  globalThis.fetch = supabaseFetcher as typeof fetch;
  try {
    const examFirst = await admin("POST", `premium/content/${COURSE}/exam`, { passMark: 70, questions: [] });
    assert.equal(examFirst.status, 409, "the course must be published before its exam bank");
    assert.equal(examFirst.data.code, "course_first");

    // Seed a previously validated four-module course document, then prove the
    // actual admin upload route enforces Course 1's exact assessment blueprint.
    await putPremiumObject(env, COURSE, "course", new TextEncoder().encode(JSON.stringify({
      slug: COURSE, modules: ["m01", "m02", "m03", "m04"].map((id) => ({ id })),
    })), "application/json", "admin:test");
    const wrongBlueprint = {
      passMark: 70,
      questionsPerAttempt: 30,
      questions: Array.from({ length: 60 }, (_, i) => ({
        id: `admin-blueprint-q${String(i + 1).padStart(2, "0")}`,
        module: `m${String(Math.floor(i / 15) + 1).padStart(2, "0")}`,
        kind: "single",
        prompt: `Course 1 scenario ${i + 1}: choose the most defensible professional response.`,
        options: ["First defensible response", "Second defensible response", "Third defensible response", "Fourth defensible response"],
        correct: [i % 4],
        explain: "This explanation identifies the relevant evidence and explains why the keyed response is the most defensible choice.",
      })),
    };
    const rejectedBlueprint = await admin("POST", `premium/content/${COURSE}/exam`, wrongBlueprint);
    assert.equal(rejectedBlueprint.status, 422, "the admin upload route must reject an incorrect Course 1 question-kind mix");
    assert.ok(rejectedBlueprint.data.errors.some((message: string) => message.includes("56 single/scenario and 4 multi-select")));
    assert.equal(await publishedRow(env, COURSE, "exam"), null, "a rejected assessment bank must never be stored or published");

    // Keep this regression fixture isolated from the workbook assertions below.
    const seededCourse = await publishedRow(env, COURSE, "course");
    assert.ok(seededCourse?.r2_key, "the temporary course fixture must have a private object key");
    await env.DB.prepare("DELETE FROM learning_premium_content WHERE course_slug = ? AND kind = 'course'").bind(COURSE).run();
    await bucket.delete(seededCourse!.r2_key);

    const notPdf = await call("POST", `/api/admin/learning/premium/content/${COURSE}/workbook`, { token: ADMIN, raw: new TextEncoder().encode("hello world"), type: "application/pdf" });
    assert.equal(notPdf.status, 400);
    const malformedPdf = new TextEncoder().encode("%PDF-1.7\\nnot a real PDF document\\n%%EOF");
    const malformed = await call("POST", `/api/admin/learning/premium/content/${COURSE}/workbook`, { token: ADMIN, raw: malformedPdf, type: "application/pdf" });
    assert.equal(malformed.status, 422, "a PDF header without a readable document must not be published");
    assert.equal(malformed.data.code, "invalid_pdf");
    assert.equal(await publishedRow(env, COURSE, "workbook"), null, "malformed PDFs never become published assets");
    const wrongType = await call("POST", `/api/admin/learning/premium/content/${COURSE}/workbook`, { token: ADMIN, raw: PDF, type: "text/plain" });
    assert.equal(wrongType.status, 415);
    const ok = await call("POST", `/api/admin/learning/premium/content/${COURSE}/workbook`, { token: ADMIN, raw: PDF, type: "application/pdf" });
    assert.equal(ok.status, 201);
    const publishedWorkbook = await publishedRow(env, COURSE, "workbook");
    assert.ok(publishedWorkbook?.r2_key && bucket.objects.has(publishedWorkbook.r2_key), "the verified R2 recovery copy uses its immutable digest key");
    assert.equal(publishedWorkbook?.storage_provider, "supabase");
    assert.ok(supabaseObjects.has("premium-workbooks/" + publishedWorkbook!.r2_key), "the private Supabase workbook copy is read back before publication");
    assert.ok(auditRows().some((r) => r.action === "premium_workbook_published"));
    const meta = await admin("GET", `premium/content/${COURSE}`);
    assert.equal(meta.data.published[0].kind, "workbook");
    assert.equal(meta.data.published[0].provider, "supabase");
  } finally {
    globalThis.fetch = originalFetch;
  }
}, { seed: false });


await test("Premium orphan inventory is read-only, excludes published objects and requires a safe grace period", async () => {
  await seedContent();
  const orphanKey = premiumKey("workbook", COURSE, "a".repeat(64));
  await bucket.put(orphanKey, PDF);
  bucket.objects.get(orphanKey)!.uploaded = new Date(Date.now() - 10 * 86400 * 1000);
  const publishedKeys = env.DB.raw.prepare("SELECT r2_key FROM learning_premium_content").all().map((row: any) => row.r2_key);
  const response = await admin("GET", "premium/content/orphans?graceDays=7&limit=10");
  assert.equal(response.status, 200);
  assert.equal(response.data.inventory.complete, true);
  assert.equal(response.data.inventory.deletionPerformed, false);
  assert.ok(response.data.inventory.candidates.some((item: any) => item.key === orphanKey), "aged unreferenced immutable object is reported");
  for (const key of publishedKeys) {
    assert.ok(!response.data.inventory.candidates.some((item: any) => item.key === key), "published objects are never reported as orphan candidates");
  }
  assert.ok(bucket.objects.has(orphanKey), "inventory does not delete candidate objects");
  assert.equal((await admin("GET", "premium/content/orphans?graceDays=6")).status, 400, "too-short grace periods are rejected");
  assert.equal((await call("GET", "/api/admin/learning/premium/content/orphans", { token: null })).status, 401, "inventory requires an admin session");

  const secondOrphan = premiumKey("workbook", COURSE, "b".repeat(64));
  await bucket.put(secondOrphan, PDF);
  bucket.objects.get(secondOrphan)!.uploaded = new Date(Date.now() - 12 * 86400 * 1000);
  bucket.listPageSize = 1;
  const paged = await admin("GET", "premium/content/orphans?graceDays=7&limit=1");
  assert.equal(paged.status, 200);
  assert.equal(paged.data.inventory.complete, true, "inventory completes across multiple R2 pages");
  assert.equal(paged.data.inventory.candidateCount, 2, "candidate count covers every page even when returned candidates are capped");
  assert.equal(paged.data.inventory.candidates.length, 1, "result limit caps returned candidates only");

  bucket.repeatListCursor = true;
  const repeated = await admin("GET", "premium/content/orphans?graceDays=7&limit=10");
  assert.equal(repeated.status, 503, "a repeated R2 cursor fails closed instead of looping");
  assert.equal(repeated.data.code, "orphan_scan_cursor_repeated");
  assert.ok(bucket.objects.has(orphanKey) && bucket.objects.has(secondOrphan), "failed scans never mutate R2 objects");

  bucket.repeatListCursor = false;
  bucket.missingListCursor = true;
  const missingCursor = await admin("GET", "premium/content/orphans?graceDays=7&limit=10");
  assert.equal(missingCursor.status, 503, "a truncated page without a cursor fails closed");
  assert.equal(missingCursor.data.code, "orphan_scan_incomplete");
}, { seed: false });

await test("Supabase Premium workbook inventory is bounded, audited, read-only and excludes active, recent and unknown-age objects", async () => {
  await putPremiumObject(env, COURSE, "workbook", PDF, "application/pdf", "admin:inventory");
  const active = (await publishedRow(env, COURSE, "workbook"))!;
  const activeKey = active.r2_key;
  await env.DB.prepare("UPDATE learning_premium_content SET storage_provider = 'supabase' WHERE course_slug = ? AND kind = 'workbook'").bind(COURSE).run();

  const orphanKey = premiumKey("workbook", COURSE2, "c".repeat(64));
  const recentKey = premiumKey("workbook", COURSE3, "d".repeat(64));
  const unknownAgeKey = premiumKey("workbook", COURSE, "e".repeat(64));
  const objects = [
    { id: "orphan-id", name: orphanKey, created_at: new Date(Date.now() - 12 * 86400 * 1000).toISOString(), metadata: { size: String(PDF.byteLength) } },
    { id: "recent-id", name: recentKey, created_at: new Date(Date.now() - 2 * 86400 * 1000).toISOString(), metadata: { size: PDF.byteLength } },
    { id: "unknown-age-id", name: unknownAgeKey, created_at: null, metadata: null },
    { id: "active-id", name: activeKey, created_at: new Date(Date.now() - 30 * 86400 * 1000).toISOString(), metadata: { size: PDF.byteLength } },
  ];
  env.SUPABASE_URL = "https://boztik-test.supabase.co";
  env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  let malformed = false;
  let deleteCalls = 0;
  const listRequests: Array<{ prefix: string; limit: number; offset: number; sortBy: any }> = [];
  const storageFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/storage/v1/bucket/premium-workbooks")) {
      return new Response(JSON.stringify({
        id: "premium-workbooks", name: "premium-workbooks", public: false,
        file_size_limit: 10 * 1024 * 1024, allowed_mime_types: ["application/pdf"],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.endsWith("/storage/v1/object/list/premium-workbooks")) {
      if (init?.method !== "POST") throw new Error("inventory must use POST for list API");
      const body = JSON.parse(String(init.body ?? "{}"));
      listRequests.push(body);
      if (malformed) return new Response("{", { status: 200, headers: { "Content-Type": "application/json" } });
      return new Response(JSON.stringify(objects.slice(body.offset, body.offset + body.limit)), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (init?.method === "DELETE") deleteCalls += 1;
    throw new Error("unexpected Supabase storage request");
  };

  assert.equal((await call("POST", "/api/admin/learning/premium/content/supabase-orphans", {
    token: null, body: { graceDays: 7, limit: 10, reason: "Unauthenticated inventory attempt" },
  })).status, 401, "Supabase inventory requires an admin session");
  assert.equal((await admin("POST", "premium/content/supabase-orphans", {
    graceDays: 7, limit: 10,
  })).status, 400, "inventory requires a written audit reason");

  const result = await inventorySupabaseWorkbookOrphans(env, 7, 10, storageFetch);
  assert.equal(result.complete, true);
  assert.equal(result.deletionPerformed, false);
  assert.equal(result.scannedObjects, 4);
  assert.equal(result.candidateCount, 1);
  assert.equal(result.candidates[0]?.key, orphanKey, "only an aged, unreferenced workbook is a candidate");
  assert.equal(result.unknownAgeCount, 1, "missing created_at is reported as unknown, never stale");
  assert.equal(result.unknownSizeCount, 1, "missing size metadata is visible");
  assert.ok(!result.candidates.some((item) => item.key === activeKey), "currently published Supabase object is excluded");
  assert.ok(!result.candidates.some((item) => item.key === recentKey), "recent upload is protected by the grace period");
  assert.equal(listRequests[0]?.prefix, "learning-premium/workbooks/");
  assert.equal(listRequests[0]?.sortBy?.column, "name");
  assert.equal(deleteCalls, 0, "inventory never calls the delete API");

  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = storageFetch;
    const adminResult = await admin("POST", "premium/content/supabase-orphans", {
      graceDays: 7, limit: 10, reason: "Read-only Supabase orphan inventory review",
    });
    assert.equal(adminResult.status, 200);
    assert.ok(auditRows().some((row) => row.action === "premium_supabase_orphan_inventory"), "successful inventory is audited");

    malformed = true;
    const failed = await admin("POST", "premium/content/supabase-orphans", {
      graceDays: 7, limit: 10, reason: "Check malformed inventory response",
    });
    assert.equal(failed.status, 503, "malformed upstream JSON fails closed");
    assert.equal(failed.data.code, "supabase_inventory_invalid");
    assert.ok(auditRows().some((row) => row.action === "premium_supabase_orphan_inventory_failed"), "failed inventory is audited without raw upstream data");
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(deleteCalls, 0);

  malformed = false;
  objects[0]!.name = "outside-the-approved-prefix.pdf";
  await assert.rejects(
    () => inventorySupabaseWorkbookOrphans(env, 7, 10, storageFetch),
    (cause: unknown) => cause instanceof Error && "code" in cause && cause.code === "supabase_inventory_invalid_key",
    "unexpected object keys fail closed",
  );
}, { seed: false });

await test("Supabase Premium workbook inventory paginates by stable name order and counts beyond the display cap", async () => {
  env.SUPABASE_URL = "https://boztik-test.supabase.co";
  env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  const objects = Array.from({ length: 501 }, (_, index) => ({
    id: "page-" + index,
    name: premiumKey("workbook", COURSE2, index.toString(16).padStart(64, "0")),
    created_at: new Date(Date.now() - 14 * 86400 * 1000).toISOString(),
    metadata: { size: "1234" },
  }));
  let listCalls = 0;
  const offsets: number[] = [];
  let repeatFirstPage = false;
  const storageFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/storage/v1/bucket/premium-workbooks")) {
      return new Response(JSON.stringify({
        id: "premium-workbooks", name: "premium-workbooks", public: false,
        file_size_limit: 10 * 1024 * 1024, allowed_mime_types: ["application/pdf"],
      }), { status: 200 });
    }
    if (url.endsWith("/storage/v1/object/list/premium-workbooks")) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      assert.equal(body.sortBy.order, "asc");
      listCalls += 1;
      offsets.push(body.offset);
      const page = repeatFirstPage ? objects.slice(0, body.limit) : objects.slice(body.offset, body.offset + body.limit);
      return new Response(JSON.stringify(page), { status: 200 });
    }
    throw new Error("unexpected Supabase storage request");
  };
  const inventory = await inventorySupabaseWorkbookOrphans(env, 7, 3, storageFetch);
  assert.equal(listCalls, 2, "a full first page is followed by a second bounded page");
  assert.deepEqual(offsets, [0, 500], "pagination advances by the exact number of returned entries");
  assert.equal(inventory.pages, 2);
  assert.equal(inventory.scannedObjects, 501);
  assert.equal(inventory.candidateCount, 501, "candidate totals are independent of the display limit");
  assert.equal(inventory.candidates.length, 3, "only the requested number of candidate details are returned");
  assert.equal(inventory.complete, true);
  assert.equal(inventory.deletionPerformed, false);
  repeatFirstPage = true;
  await assert.rejects(
    () => inventorySupabaseWorkbookOrphans(env, 7, 3, storageFetch),
    (cause: unknown) => cause instanceof Error && "code" in cause && cause.code === "supabase_inventory_duplicate",
    "repeated pages fail closed instead of silently reporting a partial inventory",
  );
}, { seed: false });

await test("Premium publishing verifies the R2 PUT result before switching the published version", async () => {
  const restoreFetch = mockSupabaseWorkbookStorage();
  try {
    const original = await putPremiumObject(env, COURSE, "workbook", PDF, "application/pdf", "admin:test");
    const originalKey = original.r2_key;
    const originalVersion = original.version;
    bucket.putResultMode = "wrong-checksum";
    const replacement = new Uint8Array([...PDF, 0x20]);
    const response = await call("POST", `/api/admin/learning/premium/content/${COURSE}/workbook`, { token: ADMIN, raw: replacement, type: "application/pdf" });
    assert.equal(response.status, 503);
    assert.equal(response.data?.code, "workbook_backup_unverified");
    const stillPublished = await publishedRow(env, COURSE, "workbook");
    assert.equal(stillPublished?.r2_key, originalKey, "failed R2 verification must not change the published object pointer");
    assert.equal(stillPublished?.version, originalVersion, "failed R2 verification must not increment the published version");
    assert.ok(bucket.objects.has(originalKey), "the previous immutable workbook remains stored");
    assert.ok(!auditRows().some((row) => row.action === "premium_workbook_published"), "failed verification is not audited as a successful publication");
  } finally { restoreFetch(); }
});

await test("Premium publishing fails closed when R2 omits the native SHA-256 checksum", async () => {
  const restoreFetch = mockSupabaseWorkbookStorage();
  try {
    bucket.putResultMode = "missing-checksum";
    const response = await call("POST", `/api/admin/learning/premium/content/${COURSE}/workbook`, { token: ADMIN, raw: PDF, type: "application/pdf" });
    assert.equal(response.status, 503);
    assert.equal(response.data?.code, "workbook_backup_unverified");
    assert.equal((await publishedRow(env, COURSE, "workbook")), null, "content without verified R2 checksum must not become published");
  } finally { restoreFetch(); }
});

await test("concurrent Premium publications use compare-and-swap and cannot overwrite the same version", async () => {
  const initialObjectCount = bucket.objects.size; // Includes the two seeded course objects.
  const original = await putPremiumObject(env, COURSE, "workbook", PDF, "application/pdf", "admin:initial");
  const originalKey = original.r2_key;
  const firstBytes = new Uint8Array([...PDF, 0x31]);
  const secondBytes = new Uint8Array([...PDF, 0x32]);

  // Hold both version reads until both publishers have observed the same prior version.
  const realDb = env.DB;
  let reads = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  env.DB = {
    prepare(sql: string) {
      const statement = realDb.prepare(sql);
      if (sql.trim().startsWith("SELECT * FROM learning_premium_content WHERE course_slug = ? AND kind = ?")) {
        return {
          bind(...args: unknown[]) { statement.bind(...args); return this; },
          async first() {
            const row = await statement.first();
            reads += 1;
            if (reads === 2) release();
            await gate;
            return row;
          },
        };
      }
      return statement;
    },
    batch: realDb.batch.bind(realDb),
  };

  let results: PromiseSettledResult<Awaited<ReturnType<typeof putPremiumObject>>>[];
  try {
    results = await Promise.allSettled([
      putPremiumObject(env, COURSE, "workbook", firstBytes, "application/pdf", "admin:first"),
      putPremiumObject(env, COURSE, "workbook", secondBytes, "application/pdf", "admin:second"),
    ]);
  } finally {
    env.DB = realDb;
  }

  assert.equal(results!.filter((result) => result.status === "fulfilled").length, 1, "exactly one concurrent publisher wins");
  const rejected = results!.find((result) => result.status === "rejected") as PromiseRejectedResult;
  assert.equal(rejected.reason?.code, "content_publish_conflict", "the losing publisher receives a clear conflict");
  const current = await publishedRow(env, COURSE, "workbook");
  assert.equal(current?.version, original.version + 1, "concurrent publication increments the version only once");
  assert.notEqual(current?.r2_key, originalKey, "the winning publication advances the content pointer");
  assert.ok(bucket.objects.has(originalKey), "the previous published object remains available");
  assert.ok(bucket.objects.has(current!.r2_key), "the new published object exists in R2");
  assert.equal(bucket.objects.size, initialObjectCount + 3, "the original, winning and losing immutable workbook objects are retained alongside seeded course objects");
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
  assert.ok(r.headers.get("Content-Disposition")?.includes(l.ref), "the download filename includes this learner's unique code");
  const delivered = await PDFDocument.load(new Uint8Array(r.data));
  assert.equal(delivered.getPageCount(), 2, "a learner-specific page is prepended to the unchanged master workbook");
  assert.equal(delivered.getTitle(), `${PREMIUM_COURSES[0]!.title} | Personal Learner Workbook`);
  assert.equal(delivered.getSubject(), `Prepared for Downloader · Learner code ${l.ref}`);
  assert.equal(Number(r.headers.get("Content-Length")), new Uint8Array(r.data).byteLength);
  const deliveredSha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(r.data)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  assert.equal(r.headers.get("X-Content-SHA256"), deliveredSha, "the checksum identifies the personalised download, not the stored master");
  const logged = env.DB.raw.prepare("SELECT bytes, sha256 FROM learning_workbook_downloads WHERE learner_id = ?").get(learnerIdOf(l.ref)) as any;
  assert.equal(logged.bytes, new Uint8Array(r.data).byteLength);
  assert.equal(logged.sha256, deliveredSha);
  assert.deepEqual([...bucket.objects.get((await publishedRow(env, COURSE, "workbook"))!.r2_key)!.bytes], [...PDF], "personalisation never changes the private master workbook in R2");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_workbook_downloads WHERE learner_id = ?").get(learnerIdOf(l.ref)).n, 1);
});

await test("each learner receives a separately personalised workbook while the shared master stays unchanged", async () => {
  await putPremiumObject(env, COURSE, "workbook", PDF, "application/pdf", "admin:test");
  const alice = await signup("Alice Example");
  const bob = await signup("Bob Example");
  for (const l of [alice, bob]) {
    await admin("POST", "premium/entitlements/grant", { learnerRef: l.ref, courseSlug: COURSE, reason: "Test grant for personal workbook isolation" });
  }
  const [aliceResponse, bobResponse] = await Promise.all([
    call("GET", `/api/learning/premium/courses/${COURSE}/workbook`, { token: alice.token }),
    call("GET", `/api/learning/premium/courses/${COURSE}/workbook`, { token: bob.token }),
  ]);
  assert.deepEqual([aliceResponse.status, bobResponse.status], [200, 200]);
  const [alicePdf, bobPdf] = await Promise.all([
    PDFDocument.load(new Uint8Array(aliceResponse.data)),
    PDFDocument.load(new Uint8Array(bobResponse.data)),
  ]);
  assert.equal(alicePdf.getSubject(), `Prepared for Alice Example · Learner code ${alice.ref}`);
  assert.equal(bobPdf.getSubject(), `Prepared for Bob Example · Learner code ${bob.ref}`);
  assert.notEqual(aliceResponse.headers.get("X-Content-SHA256"), bobResponse.headers.get("X-Content-SHA256"));
  assert.ok(aliceResponse.headers.get("Content-Disposition")?.includes(alice.ref));
  assert.ok(bobResponse.headers.get("Content-Disposition")?.includes(bob.ref));
  assert.deepEqual([...bucket.objects.get((await publishedRow(env, COURSE, "workbook"))!.r2_key)!.bytes], [...PDF], "neither learner-specific copy overwrites the R2 master");
});

await test("workbook delivery fails closed for a checksum-valid but malformed PDF and does not log it", async () => {
  const malformed = new TextEncoder().encode("not a PDF document");
  await putPremiumObject(env, COURSE, "workbook", malformed, "application/pdf", "admin:test");
  const l = await signup("Malformed workbook");
  await admin("POST", "premium/entitlements/grant", { learnerRef: l.ref, courseSlug: COURSE, reason: "Test grant for malformed workbook" });
  const r = await call("GET", `/api/learning/premium/courses/${COURSE}/workbook`, { token: l.token });
  assert.equal(r.status, 503);
  assert.equal(r.data?.code, "workbook_personalisation_failed");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_workbook_downloads").get().n, 0);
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

await test("Premium revocation blocks lesson and workbook delivery, while approved restoration preserves learner progress", async () => {
  await putPremiumObject(env, COURSE, "workbook", PDF, "application/pdf", "admin:test");
  const learner = await signup("Revocation Recovery Learner");
  const learnerId = learnerIdOf(learner.ref);
  const grant = await admin("POST", "premium/entitlements/grant", {
    learnerRef: learner.ref, courseSlug: COURSE, reason: "Test grant for revocation recovery",
  });
  assert.equal(grant.status, 200);

  const lessonPath = `/api/learning/premium/courses/${COURSE}/lessons/m01-l01`;
  assert.equal((await call("GET", lessonPath, { token: learner.token })).status, 200);
  assert.equal((await call("POST", lessonPath + "/checks/check-1", {
    token: learner.token, body: { answers: [1] },
  })).data.correct, true);
  assert.equal((await call("POST", lessonPath + "/checks/check-2", {
    token: learner.token, body: { answers: [0, 2] },
  })).data.correct, true);

  const courseSha = env.DB.raw.prepare(
    "SELECT sha256 FROM learning_premium_content WHERE course_slug = ? AND kind = 'course'",
  ).get(COURSE).sha256 as string;
  env.DB.raw.prepare(
    "UPDATE learning_premium_lesson_visits SET started_at = ? WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?",
  ).run(now - 600, learnerId, COURSE, courseSha, "m01-l01");
  const completed = await call("POST", lessonPath + "/complete", {
    token: learner.token, body: { exerciseAcknowledged: true },
  });
  assert.equal(completed.status, 200);
  assert.equal(completed.data.progress.completedLessons, 1);

  const revoke = await admin("POST", "premium/entitlements/revoke", {
    learnerRef: learner.ref, courseSlug: COURSE, reason: "Test temporary access suspension",
  });
  assert.equal(revoke.status, 200);
  for (const [label, response] of [
    ["outline", await call("GET", `/api/learning/premium/courses/${COURSE}/outline`, { token: learner.token })],
    ["lesson", await call("GET", lessonPath, { token: learner.token })],
    ["workbook", await call("GET", `/api/learning/premium/courses/${COURSE}/workbook`, { token: learner.token })],
  ] as const) {
    assert.equal(response.status, 402, `${label} delivery is blocked while entitlement is revoked`);
  }
  assert.equal(env.DB.raw.prepare(
    "SELECT COUNT(*) AS n FROM learning_premium_lesson_completions WHERE learner_id = ? AND course_slug = ?",
  ).get(learnerId, COURSE).n, 1, "temporary revocation does not erase completed learning progress");

  const restore = await admin("POST", "premium/entitlements/restore", {
    learnerRef: learner.ref, courseSlug: COURSE, reason: "Suspension reviewed and access restored",
  });
  assert.equal(restore.status, 200);
  const outline = await call("GET", `/api/learning/premium/courses/${COURSE}/outline`, { token: learner.token });
  assert.equal(outline.status, 200);
  assert.equal(outline.data.progress.completedLessons, 1, "restoration preserves completed lesson progress");
  assert.equal(outline.data.progress.examUnlocked, false, "restoration does not fabricate exam eligibility");
  const resumed = await call("GET", lessonPath, { token: learner.token });
  assert.equal(resumed.status, 200);
  assert.deepEqual(resumed.data.progress.lessons[0].checksPassed, 2, "previously passed checks remain available after restoration");
  const workbook = await call("GET", `/api/learning/premium/courses/${COURSE}/workbook`, { token: learner.token });
  assert.equal(workbook.status, 200, "restored entitlement re-enables personalised workbook delivery");
  assert.equal(env.DB.raw.prepare(
    "SELECT COUNT(*) AS n FROM learning_entitlement_events WHERE learner_id = ?",
  ).get(learnerId).n, 3, "grant, revoke and restore each leave an entitlement history event");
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

await test("one learner can use all three Premium courses without mixing workbooks, lesson checks or progress", async () => {
  const makeWorkbook = async (label: string) => {
    const doc = await PDFDocument.create();
    doc.addPage([595.28, 841.89]).drawText(label);
    return doc.save();
  };
  const workbookOne = await makeWorkbook("Course one master workbook");
  const workbookTwo = await makeWorkbook("Course two master workbook");
  const workbookThree = await makeWorkbook("Course three master workbook");
  await putPremiumObject(env, COURSE, "workbook", workbookOne, "application/pdf", "admin:test");
  await putPremiumObject(env, COURSE2, "workbook", workbookTwo, "application/pdf", "admin:test");
  await putPremiumObject(env, COURSE3, "workbook", workbookThree, "application/pdf", "admin:test");
  const l = await signup("Multi-course learner");
  for (const slug of [COURSE, COURSE2, COURSE3]) {
    const grant = await admin("POST", "premium/entitlements/grant", {
      learnerRef: l.ref, courseSlug: slug, reason: "Test grant for multi-course isolation",
    });
    assert.equal(grant.status, 200, JSON.stringify(grant.data));
  }
  const workbookResponses = await Promise.all([COURSE, COURSE2, COURSE3].map((slug) =>
    call("GET", `/api/learning/premium/courses/${slug}/workbook`, { token: l.token }),
  ));
  assert.deepEqual(workbookResponses.map((r) => r.status), [200, 200, 200]);
  const deliveredPdfs = await Promise.all(workbookResponses.map((r) =>
    PDFDocument.load(new Uint8Array(r.data as ArrayBuffer)),
  ));
  const expectedCourses = [COURSE, COURSE2, COURSE3];
  for (let index = 0; index < expectedCourses.length; index++) {
    const slug = expectedCourses[index]!;
    assert.equal(deliveredPdfs[index]!.getTitle(), `${PREMIUM_COURSES.find((course) => course.slug === slug)!.title} | Personal Learner Workbook`,
      `${slug} receives its own course-specific personalised workbook`);
    assert.equal(deliveredPdfs[index]!.getSubject(), `Prepared for Multi-course learner · Learner code ${l.ref}`);
    const master = (await publishedRow(env, slug, "workbook"))!;
    const stored = bucket.objects.get(master.r2_key)!;
    assert.deepEqual([...stored.bytes], [...[workbookOne, workbookTwo, workbookThree][index]!],
      `${slug} keeps its own unchanged master workbook in private R2`);
  }
  assert.equal(new Set(workbookResponses.map((r) => r.headers.get("X-Content-SHA256"))).size, 3,
    "the three course-specific learner copies have distinct checksums");
  const downloads = env.DB.raw.prepare(
    "SELECT course_slug, COUNT(*) AS total FROM learning_workbook_downloads WHERE learner_id = ? GROUP BY course_slug ORDER BY course_slug",
  ).all(learnerIdOf(l.ref)) as any[];
  assert.deepEqual(downloads.map((r) => [r.course_slug, r.total]), [COURSE, COURSE2, COURSE3].sort().map((slug) => [slug, 1]));
  for (const slug of [COURSE, COURSE2, COURSE3]) {
    const lessonPath = `/api/learning/premium/courses/${slug}/lessons/m01-l01`;
    const lesson = await call("GET", lessonPath, { token: l.token });
    assert.equal(lesson.status, 200, `${slug} lesson loads`);
    const first = await call("POST", lessonPath + "/checks/check-1", { token: l.token, body: { answers: [1] } });
    const second = await call("POST", lessonPath + "/checks/check-2", { token: l.token, body: { answers: [0, 2] } });
    assert.equal(first.data.correct, true, `${slug} first check is stored`);
    assert.equal(second.data.correct, true, `${slug} second check is stored`);
    const courseSha = (await publishedRow(env, slug, "course"))!.sha256;
    env.DB.raw.prepare(
      "UPDATE learning_premium_lesson_visits SET started_at = ? WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?",
    ).run(now - 600, learnerIdOf(l.ref), slug, courseSha, "m01-l01");
    const completed = await call("POST", lessonPath + "/complete", {
      token: l.token, body: { exerciseAcknowledged: true },
    });
    assert.equal(completed.status, 200, `${slug} lesson completion is independent`);
    assert.equal(completed.data.progress.completedLessons, 1);
  }
  const perCourse = env.DB.raw.prepare(
    "SELECT course_slug, COUNT(*) AS total FROM learning_premium_lesson_completions WHERE learner_id = ? GROUP BY course_slug ORDER BY course_slug",
  ).all(learnerIdOf(l.ref)) as any[];
  assert.deepEqual(perCourse.map((r) => [r.course_slug, r.total]), [COURSE, COURSE2, COURSE3].sort().map((slug) => [slug, 1]));
  for (const slug of [COURSE, COURSE2, COURSE3]) {
    const outline = await call("GET", `/api/learning/premium/courses/${slug}/outline`, { token: l.token });
    assert.equal(outline.status, 200);
    assert.equal(outline.data.progress.completedLessons, 1, `${slug} progress is retained separately`);
  }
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


await test("Premium lesson checks, completion and resume progress are isolated between learners", async () => {
  const alice = await signup("Progress isolation Alice");
  const bob = await signup("Progress isolation Bob");
  for (const learner of [alice, bob]) {
    const grant = await admin("POST", "premium/entitlements/grant", {
      learnerRef: learner.ref, courseSlug: COURSE, reason: "Test grant for learner progress isolation",
    });
    assert.equal(grant.status, 200);
  }

  const lessonPath = `/api/learning/premium/courses/${COURSE}/lessons/m01-l01`;
  const aliceLesson = await call("GET", lessonPath, { token: alice.token });
  const bobLesson = await call("GET", lessonPath, { token: bob.token });
  assert.equal(aliceLesson.status, 200);
  assert.equal(bobLesson.status, 200);
  assert.deepEqual(aliceLesson.data.progress.lessons[0].checksPassed, 0);
  assert.deepEqual(bobLesson.data.progress.lessons[0].checksPassed, 0);

  const aliceCheck1 = await call("POST", lessonPath + "/checks/check-1", { token: alice.token, body: { answers: [1] } });
  const aliceCheck2 = await call("POST", lessonPath + "/checks/check-2", { token: alice.token, body: { answers: [2, 0] } });
  assert.equal(aliceCheck1.data.correct, true);
  assert.equal(aliceCheck2.data.correct, true);

  const courseSha = env.DB.raw.prepare("SELECT sha256 FROM learning_premium_content WHERE course_slug = ? AND kind = 'course'").get(COURSE).sha256 as string;
  env.DB.raw.prepare("UPDATE learning_premium_lesson_visits SET started_at = ? WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?")
    .run(now - 600, learnerIdOf(alice.ref), COURSE, courseSha, "m01-l01");
  const aliceComplete = await call("POST", lessonPath + "/complete", { token: alice.token, body: { exerciseAcknowledged: true } });
  assert.equal(aliceComplete.status, 200);
  assert.equal(aliceComplete.data.progress.completedLessons, 1);

  const aliceReload = await call("GET", lessonPath, { token: alice.token });
  const bobReload = await call("GET", lessonPath, { token: bob.token });
  assert.deepEqual(aliceReload.data.progress.lessons[0].checksPassed, 2, "Alice retains her own passed checks");
  assert.equal(aliceReload.data.progress.lessons[0].completed, true, "Alice retains her own completion");
  assert.deepEqual(bobReload.data.progress.lessons[0].checksPassed, 0, "Bob cannot inherit Alice's passed checks");
  assert.equal(bobReload.data.progress.lessons[0].completed, false, "Bob cannot inherit Alice's completion");

  const bobSha = courseSha;
  env.DB.raw.prepare("UPDATE learning_premium_lesson_visits SET started_at = ? WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?")
    .run(now - 600, learnerIdOf(bob.ref), COURSE, bobSha, "m01-l01");
  const bobPrematureComplete = await call("POST", lessonPath + "/complete", { token: bob.token, body: { exerciseAcknowledged: true } });
  assert.equal(bobPrematureComplete.status, 409);
  assert.equal(bobPrematureComplete.data.code, "lesson_checks_required",
    "Alice's successful checks must not satisfy Bob's completion requirements");
  const bobOutline = await call("GET", `/api/learning/premium/courses/${COURSE}/outline`, { token: bob.token });
  assert.equal(bobOutline.data.progress.completedLessons, 0);
  assert.equal(bobOutline.data.progress.examUnlocked, false, "another learner's completion cannot unlock Bob's exam");
});

await test("Premium learner deletion revokes access, clears private progress and preserves certificate verification without public identity", async () => {
  const learner = await signup("Deletion Lifecycle Learner");
  const grant = await admin("POST", "premium/entitlements/grant", {
    learnerRef: learner.ref, courseSlug: COURSE, reason: "Test grant for learner deletion lifecycle",
  });
  assert.equal(grant.status, 200);

  const lessonPath = `/api/learning/premium/courses/${COURSE}/lessons/m01-l01`;
  assert.equal((await call("GET", lessonPath, { token: learner.token })).status, 200);
  assert.equal((await call("POST", lessonPath + "/checks/check-1", {
    token: learner.token, body: { answers: [1] },
  })).data.correct, true);
  assert.equal((await call("POST", lessonPath + "/checks/check-2", {
    token: learner.token, body: { answers: [0, 2] },
  })).data.correct, true);

  const learnerId = learnerIdOf(learner.ref);
  const courseSha = env.DB.raw.prepare(
    "SELECT sha256 FROM learning_premium_content WHERE course_slug = ? AND kind = 'course'",
  ).get(COURSE).sha256 as string;
  env.DB.raw.prepare(
    "UPDATE learning_premium_lesson_visits SET started_at = ? WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?",
  ).run(now - 600, learnerId, COURSE, courseSha, "m01-l01");
  const completed = await call("POST", lessonPath + "/complete", {
    token: learner.token, body: { exerciseAcknowledged: true },
  });
  assert.equal(completed.status, 200);
  assert.equal(completed.data.progress.completedLessons, 1);

  env.DB.raw.prepare(
    `INSERT INTO learning_certificates
      (id, certificate_id, learner_id, course_slug, attempt_id, learner_name, course_title, score_percent, pass_mark, issued_at, public_details)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
  ).run("delete-lifecycle-cert", "BZL-DELE-2345-ABCD", learnerId, COURSE,
    "delete-lifecycle-attempt", "Deletion Lifecycle Learner", PREMIUM_COURSES[0]!.title, 90, 70, now);

  const eventCountBefore = env.DB.raw.prepare(
    "SELECT COUNT(*) AS n FROM learning_entitlement_events WHERE learner_id = ?",
  ).get(learnerId).n as number;
  assert.ok(eventCountBefore > 0, "the entitlement grant creates retained operational history");

  const deletion = await call("DELETE", "/api/learning/me", {
    token: learner.token, body: { confirm: true },
  });
  assert.equal(deletion.status, 200);
  assert.equal(deletion.data.deleted, true);
  assert.equal(deletion.data.certificatesDeleted, false);

  assert.equal((await call("GET", `/api/learning/premium/courses/${COURSE}/outline`, {
    token: learner.token,
  })).status, 401, "the deleted private session can no longer access Premium content");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_learners WHERE id = ?").get(learnerId).n, 0);
  for (const table of [
    "learning_entitlements", "learning_premium_lesson_visits",
    "learning_premium_lesson_checks", "learning_premium_lesson_completions",
    "learning_premium_exam_attempts",
  ]) {
    assert.equal(env.DB.raw.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE learner_id = ?`).get(learnerId).n, 0,
      `${table} no longer retains the deleted learner's private records`);
  }

  const retainedEvents = env.DB.raw.prepare(
    "SELECT COUNT(*) AS n FROM learning_entitlement_events WHERE learner_id IS NULL",
  ).get().n as number;
  assert.ok(retainedEvents >= eventCountBefore, "entitlement audit history is retained without the deleted learner link");

  const certificate = env.DB.raw.prepare(
    "SELECT public_details FROM learning_certificates WHERE certificate_id = ?",
  ).get("BZL-DELE-2345-ABCD") as { public_details: number } | undefined;
  assert.equal(certificate?.public_details, 0, "retained certificates stop publicly exposing learner identity");
  const verification = await call("GET", "/api/learning/verify/BZL-DELE-2345-ABCD");
  assert.equal(verification.status, 200);
  assert.equal(verification.data.valid, true, "the retained certificate remains verifiable");
  assert.equal(verification.data.detailsShared, false);
  assert.equal(verification.data.learnerName, undefined, "verification no longer exposes the deleted learner's name");
}, { seed: true });

await test("Supabase workbook migration verifies a fresh read-back before switching D1 and retains R2 rollback", async () => {
  const master = await PDFDocument.create();
  master.addPage([595.28, 841.89]).drawText("Supabase migration fixture");
  const bytes = await master.save();
  await putPremiumObject(env, COURSE, "workbook", bytes, "application/pdf", "admin:test");
  const row = (await publishedRow(env, COURSE, "workbook"))!;
  const objects = new Map<string, Uint8Array>();
  let reads = 0;
  let bucketChecks = 0;
  const fakeFetch: typeof fetch = async (_input, init) => {
    const url = String(_input);
    if (url.endsWith("/storage/v1/bucket/premium-workbooks")) {
      bucketChecks++;
      return new Response(JSON.stringify({
        id: "premium-workbooks",
        name: "premium-workbooks",
        public: false,
        file_size_limit: 10 * 1024 * 1024,
        allowed_mime_types: ["application/pdf"],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    const key = decodeURIComponent(url.split("/premium-workbooks/")[1] ?? "");
    if (init?.method === "POST") {
      objects.set(key, new Uint8Array(await new Response(init.body).arrayBuffer()));
      return new Response(null, { status: 200 });
    }
    reads++;
    const saved = objects.get(key);
    return saved ? new Response(saved.slice().buffer, { status: 200 }) : new Response(null, { status: 404 });
  };
  env.SUPABASE_URL = "https://boztik-test.supabase.co";
  env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  const result = await migratePublishedWorkbookToSupabase(env, row, fakeFetch);
  assert.equal(result.provider, "supabase");
  assert.equal(result.alreadyMigrated, false);
  assert.equal(reads, 1, "migration performs a separate authenticated read-back");
  assert.ok(bucketChecks >= 2, "bucket privacy and restrictions are checked before upload and again before read-back");
  const current = (await publishedRow(env, COURSE, "workbook"))!;
  assert.equal(current.storage_provider, "supabase", "D1 switches only after read-back succeeds");
  assert.ok(bucket.objects.has(row.r2_key), "the original R2 object remains for rollback");
  assert.deepEqual([...await getPublishedWorkbookBytes(env, current, fakeFetch)], [...bytes]);
  const retry = await migratePublishedWorkbookToSupabase(env, current, fakeFetch);
  assert.equal(retry.alreadyMigrated, true, "retries verify and safely recognise an already-migrated object");
  const rollback = await restorePublishedWorkbookToR2(env, current);
  assert.equal(rollback.provider, "r2");
  assert.equal(rollback.alreadyOnR2, false);
  assert.equal(((await publishedRow(env, COURSE, "workbook"))!).storage_provider, "r2");
  assert.ok(objects.has(row.r2_key), "rollback leaves the Supabase copy intact");
  await migratePublishedWorkbookToSupabase(env, (await publishedRow(env, COURSE, "workbook"))!, fakeFetch);
  const replacement = await PDFDocument.create();
  replacement.addPage([595.28, 841.89]).drawText("Republished workbook fixture");
  await putPremiumObject(env, COURSE, "workbook", await replacement.save(), "application/pdf", "admin:test");
  assert.equal(((await publishedRow(env, COURSE, "workbook"))!).storage_provider, "r2",
    "publishing a new master resets its provider to R2 until the new version is migrated and verified");
});

await test("Supabase read-back corruption fails closed and leaves R2 as the active provider", async () => {
  const master = await PDFDocument.create();
  master.addPage([595.28, 841.89]).drawText("Corruption fixture");
  await putPremiumObject(env, COURSE, "workbook", await master.save(), "application/pdf", "admin:test");
  const row = (await publishedRow(env, COURSE, "workbook"))!;
  const fakeFetch: typeof fetch = async (_input, init) => {
    const url = String(_input);
    if (url.endsWith("/storage/v1/bucket/premium-workbooks")) {
      return new Response(JSON.stringify({
        id: "premium-workbooks", name: "premium-workbooks", public: false,
        file_size_limit: 10 * 1024 * 1024, allowed_mime_types: ["application/pdf"],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (init?.method === "POST") return new Response(null, { status: 200 });
    return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
  };
  env.SUPABASE_URL = "https://boztik-test.supabase.co";
  env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  await assert.rejects(() => migratePublishedWorkbookToSupabase(env, row, fakeFetch));
  const current = (await publishedRow(env, COURSE, "workbook"))!;
  assert.equal(current.storage_provider ?? "r2", "r2", "a failed checksum must never advance the provider pointer");
  assert.ok(bucket.objects.has(row.r2_key), "R2 remains untouched after failed verification");
});

await test("Supabase workbook reads stop at the published byte limit even when Content-Length is absent", async () => {
  const master = await PDFDocument.create();
  master.addPage([595.28, 841.89]).drawText("Bounded stream fixture");
  await putPremiumObject(env, COURSE, "workbook", await master.save(), "application/pdf", "admin:test");
  const published = (await publishedRow(env, COURSE, "workbook"))!;
  const supabaseRow = { ...published, storage_provider: "supabase" as const };
  // Tests must configure the same server-only settings used by the Supabase adapter.
  env.SUPABASE_URL = "https://boztik-test.supabase.co";
  env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  let deliveredBytes = 0;
  const oversizedFetch: typeof fetch = async (_input) => {
    const url = String(_input);
    if (url.endsWith("/storage/v1/bucket/premium-workbooks")) {
      return new Response(JSON.stringify({
        id: "premium-workbooks", name: "premium-workbooks", public: false,
        file_size_limit: 10 * 1024 * 1024, allowed_mime_types: ["application/pdf"],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(published.size_bytes));
        controller.enqueue(new Uint8Array([1]));
      },
      cancel() { deliveredBytes = published.size_bytes + 1; },
    });
    return new Response(body, { status: 200 });
  };
  await assert.rejects(
    () => getPublishedWorkbookBytes(env, supabaseRow, oversizedFetch),
    (cause: unknown) => cause instanceof Error && "code" in cause && cause.code === "workbook_integrity_failed",
  );
  assert.ok(deliveredBytes <= published.size_bytes + 1,
    "the reader rejects immediately after crossing the published byte limit");
});

await test("Supabase refuses a public or incorrectly restricted Premium bucket before upload", async () => {
  const master = await PDFDocument.create();
  master.addPage([595.28, 841.89]).drawText("Unsafe bucket fixture");
  await putPremiumObject(env, COURSE, "workbook", await master.save(), "application/pdf", "admin:test");
  const row = (await publishedRow(env, COURSE, "workbook"))!;
  let uploads = 0;
  const publicBucketFetch: typeof fetch = async (_input, init) => {
    const url = String(_input);
    if (url.endsWith("/storage/v1/bucket/premium-workbooks")) {
      return new Response(JSON.stringify({
        id: "premium-workbooks", name: "premium-workbooks", public: true,
        file_size_limit: 10 * 1024 * 1024, allowed_mime_types: ["application/pdf"],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (init?.method === "POST") uploads++;
    return new Response(null, { status: 200 });
  };
  env.SUPABASE_URL = "https://boztik-test.supabase.co";
  env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  await assert.rejects(() => migratePublishedWorkbookToSupabase(env, row, publicBucketFetch), /private|10 MiB|PDF/i);
  assert.equal(uploads, 0, "a public bucket is rejected before any workbook bytes are uploaded");
  assert.equal(((await publishedRow(env, COURSE, "workbook"))!).storage_provider ?? "r2", "r2");
});

await test("Supabase migration refuses missing credentials and unsafe project URLs without touching D1", async () => {
  const master = await PDFDocument.create();
  master.addPage([595.28, 841.89]).drawText("Configuration fixture");
  await putPremiumObject(env, COURSE, "workbook", await master.save(), "application/pdf", "admin:test");
  const row = (await publishedRow(env, COURSE, "workbook"))!;
  env.SUPABASE_URL = "http://not-secure.example";
  env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  await assert.rejects(() => migratePublishedWorkbookToSupabase(env, row, async () => new Response(null)));
  assert.equal(((await publishedRow(env, COURSE, "workbook"))!).storage_provider ?? "r2", "r2");
});


await test("admin migration endpoint requires the admin session and records a reasoned audit event", async () => {
  const master = await PDFDocument.create();
  master.addPage([595.28, 841.89]).drawText("Admin route migration fixture");
  const bytes = await master.save();
  await putPremiumObject(env, COURSE, "workbook", bytes, "application/pdf", "admin:test");
  env.SUPABASE_URL = "https://boztik-test.supabase.co";
  env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  const objects = new Map<string, Uint8Array>();
  let publicBucket = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    if (url.endsWith("/storage/v1/bucket/premium-workbooks")) {
      return new Response(JSON.stringify({
        id: "premium-workbooks", name: "premium-workbooks", public: publicBucket,
        file_size_limit: 10 * 1024 * 1024, allowed_mime_types: ["application/pdf"],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    const key = decodeURIComponent(url.split("/premium-workbooks/")[1] ?? "");
    if (init?.method === "POST") {
      objects.set(key, new Uint8Array(await new Response(init.body).arrayBuffer()));
      return new Response(null, { status: 200 });
    }
    const saved = objects.get(key);
    return saved ? new Response(saved.slice().buffer, { status: 200 }) : new Response(null, { status: 404 });
  }) as typeof fetch;
  try {
    const denied = await call("POST", `/api/admin/learning/premium/content/${COURSE}/migrate-workbook`, { token: null, body: { reason: "Approved storage move for workbook" } });
    assert.equal(denied.status, 401, "migration is protected by the existing admin session");
    const missingReason = await admin("POST", `premium/content/${COURSE}/migrate-workbook`, { reason: "short" });
    assert.equal(missingReason.status, 400, "migration requires a meaningful audit reason");
    publicBucket = true;
    const rejected = await admin("POST", `premium/content/${COURSE}/migrate-workbook`, { reason: "Test rejected public bucket configuration" });
    assert.equal(rejected.status, 503, "unsafe bucket settings block migration");
    assert.ok(auditRows().some((r) => r.action === "premium_workbook_migration_failed"),
      "failed migration attempts create an operational audit event");
    publicBucket = false;
    const result = await admin("POST", `premium/content/${COURSE}/migrate-workbook`, { reason: "Move verified workbook to private Supabase storage" });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    assert.equal(result.data.migration.provider, "supabase");
    assert.equal(result.data.migration.r2RollbackCopyRetained, true);
    assert.ok(auditRows().some((r) => r.action === "premium_workbook_migrated"), "successful migration is audited");
    const learner = await signup("Supabase delivery learner");
    const grant = await admin("POST", "premium/entitlements/grant", {
      learnerRef: learner.ref, courseSlug: COURSE, reason: "Grant access for private provider delivery test",
    });
    assert.equal(grant.status, 200);
    const delivered = await call("GET", `/api/learning/premium/courses/${COURSE}/workbook`, { token: learner.token });
    assert.equal(delivered.status, 200, "entitled learner downloads through the Supabase provider");
    const deliveredPdf = await PDFDocument.load(new Uint8Array(delivered.data as ArrayBuffer));
    assert.equal(deliveredPdf.getSubject(), `Prepared for Supabase delivery learner · Learner code ${learner.ref}`);
    assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_workbook_downloads").get().n, 1,
      "provider-backed personalized download is audited");
    const rollback = await admin("POST", `premium/content/${COURSE}/restore-r2`, { reason: "Restore verified R2 copy during rollback test" });
    assert.equal(rollback.status, 200, JSON.stringify(rollback.data));
    assert.equal(rollback.data.rollback.provider, "r2");
    assert.equal(rollback.data.rollback.supabaseCopyRetained, true);
    assert.ok(auditRows().some((r) => r.action === "premium_workbook_restored_r2"), "rollback is audited");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


await test("Supabase workbook reads fail closed on malformed Content-Length and upstream timeouts", async () => {
  const master = await PDFDocument.create();
  master.addPage([595.28, 841.89]).drawText("Malformed response fixture");
  await putPremiumObject(env, COURSE, "workbook", await master.save(), "application/pdf", "admin:test");
  const published = (await publishedRow(env, COURSE, "workbook"))!;
  const supabaseRow = { ...published, storage_provider: "supabase" as const };
  env.SUPABASE_URL = "https://boztik-test.supabase.co";
  env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  const bucketResponse = () => new Response(JSON.stringify({
    id: "premium-workbooks", name: "premium-workbooks", public: false,
    file_size_limit: 10 * 1024 * 1024, allowed_mime_types: ["application/pdf"],
  }), { status: 200, headers: { "Content-Type": "application/json" } });
  const malformedLength: typeof fetch = async (input) => String(input).endsWith("/storage/v1/bucket/premium-workbooks")
    ? bucketResponse()
    : new Response(new Uint8Array(published.size_bytes), { status: 200, headers: { "Content-Length": "not-a-number" } });
  await assert.rejects(
    () => getPublishedWorkbookBytes(env, supabaseRow, malformedLength),
    (cause: unknown) => cause instanceof Error && "code" in cause && cause.code === "workbook_integrity_failed",
  );
  const timeout: typeof fetch = async (input) => {
    if (String(input).endsWith("/storage/v1/bucket/premium-workbooks")) return bucketResponse();
    throw new Error("simulated upstream timeout");
  };
  await assert.rejects(
    () => getPublishedWorkbookBytes(env, supabaseRow, timeout),
    (cause: unknown) => cause instanceof Error && "code" in cause && cause.code === "workbook_storage_unavailable",
  );
});

await test("Supabase migration keeps R2 active when upload fails or the read-back object is missing", async () => {
  const master = await PDFDocument.create();
  master.addPage([595.28, 841.89]).drawText("Interrupted upload fixture");
  await putPremiumObject(env, COURSE, "workbook", await master.save(), "application/pdf", "admin:test");
  const row = (await publishedRow(env, COURSE, "workbook"))!;
  env.SUPABASE_URL = "https://boztik-test.supabase.co";
  env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  const bucketResponse = () => new Response(JSON.stringify({
    id: "premium-workbooks", name: "premium-workbooks", public: false,
    file_size_limit: 10 * 1024 * 1024, allowed_mime_types: ["application/pdf"],
  }), { status: 200, headers: { "Content-Type": "application/json" } });
  const uploadFailure: typeof fetch = async (input, init) => {
    if (String(input).endsWith("/storage/v1/bucket/premium-workbooks")) return bucketResponse();
    if (init?.method === "POST") return new Response("temporary failure", { status: 503 });
    return new Response(null, { status: 404 });
  };
  await assert.rejects(() => migratePublishedWorkbookToSupabase(env, row, uploadFailure));
  assert.equal(((await publishedRow(env, COURSE, "workbook"))!).storage_provider ?? "r2", "r2");
  const missingAfterUpload: typeof fetch = async (input, init) => {
    if (String(input).endsWith("/storage/v1/bucket/premium-workbooks")) return bucketResponse();
    if (init?.method === "POST") return new Response(null, { status: 200 });
    return new Response(null, { status: 404 });
  };
  await assert.rejects(() => migratePublishedWorkbookToSupabase(env, row, missingAfterUpload));
  assert.equal(((await publishedRow(env, COURSE, "workbook"))!).storage_provider ?? "r2", "r2",
    "a successful upload response is not enough to switch the active provider");
});

await test("an upload that succeeds before read-back interruption can be safely retried and completed", async () => {
  const master = await PDFDocument.create();
  master.addPage([595.28, 841.89]).drawText("Recoverable interrupted migration");
  const bytes = await master.save();
  await putPremiumObject(env, COURSE, "workbook", bytes, "application/pdf", "admin:test");
  const row = (await publishedRow(env, COURSE, "workbook"))!;
  env.SUPABASE_URL = "https://boztik-test.supabase.co";
  env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  const objects = new Map<string, Uint8Array>();
  let failReadBack = true;
  let uploadCount = 0;
  const retryableFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/storage/v1/bucket/premium-workbooks")) {
      return new Response(JSON.stringify({
        id: "premium-workbooks", name: "premium-workbooks", public: false,
        file_size_limit: 10 * 1024 * 1024, allowed_mime_types: ["application/pdf"],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    const key = decodeURIComponent(url.split("/premium-workbooks/")[1] ?? "");
    if (init?.method === "POST") {
      uploadCount += 1;
      objects.set(key, new Uint8Array(await new Response(init.body).arrayBuffer()));
      return new Response(null, { status: 200 });
    }
    if (failReadBack) return new Response(null, { status: 503 });
    const saved = objects.get(key);
    return saved ? new Response(saved.slice().buffer, { status: 200 }) : new Response(null, { status: 404 });
  };

  await assert.rejects(
    () => migratePublishedWorkbookToSupabase(env, row, retryableFetch),
    (cause: unknown) => cause instanceof Error && "code" in cause && cause.code === "workbook_storage_unavailable",
  );
  assert.equal(uploadCount, 1, "the first attempt completed the upload before read-back failed");
  assert.equal(objects.size, 1, "the uploaded immutable object remains available for a safe retry");
  assert.equal(((await publishedRow(env, COURSE, "workbook"))!).storage_provider ?? "r2", "r2",
    "an interrupted verification never switches the active provider");

  failReadBack = false;
  const retry = await migratePublishedWorkbookToSupabase(env, row, retryableFetch);
  assert.equal(retry.provider, "supabase");
  assert.equal(retry.alreadyMigrated, false);
  assert.equal(uploadCount, 2, "retry safely upserts the same immutable key before independent read-back");
  assert.deepEqual(objects.get(row.r2_key), bytes, "the retry preserves the exact source bytes");
  const current = (await publishedRow(env, COURSE, "workbook"))!;
  assert.equal(current.storage_provider, "supabase", "the provider changes only after the retry verifies the object");
  assert.equal(current.r2_key, row.r2_key, "the publication identity remains unchanged");
});

await test("R2 rollback refuses a corrupt retained copy without changing the Supabase provider pointer", async () => {
  const master = await PDFDocument.create();
  master.addPage([595.28, 841.89]).drawText("Rollback integrity fixture");
  const bytes = await master.save();
  await putPremiumObject(env, COURSE, "workbook", bytes, "application/pdf", "admin:test");
  const row = (await publishedRow(env, COURSE, "workbook"))!;
  const objects = new Map<string, Uint8Array>();
  env.SUPABASE_URL = "https://boztik-test.supabase.co";
  env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  const validFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/storage/v1/bucket/premium-workbooks")) {
      return new Response(JSON.stringify({
        id: "premium-workbooks", name: "premium-workbooks", public: false,
        file_size_limit: 10 * 1024 * 1024, allowed_mime_types: ["application/pdf"],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    const key = decodeURIComponent(url.split("/premium-workbooks/")[1] ?? "");
    if (init?.method === "POST") {
      objects.set(key, new Uint8Array(await new Response(init.body).arrayBuffer()));
      return new Response(null, { status: 200 });
    }
    const saved = objects.get(key);
    return saved ? new Response(saved.slice().buffer, { status: 200 }) : new Response(null, { status: 404 });
  };
  await migratePublishedWorkbookToSupabase(env, row, validFetch);
  const active = (await publishedRow(env, COURSE, "workbook"))!;
  const retained = await bucket.get(active.r2_key);
  assert.ok(retained);
  await bucket.put(active.r2_key, new Uint8Array([9, 8, 7]), {
    customMetadata: { sha256: active.sha256, sizeBytes: String(active.size_bytes) },
  });
  await assert.rejects(() => restorePublishedWorkbookToR2(env, active));
  assert.equal(((await publishedRow(env, COURSE, "workbook"))!).storage_provider, "supabase",
    "rollback cannot point learners at an R2 copy that fails integrity checks");
});


await test("a concurrent republish wins over an in-flight Supabase migration without stale pointer changes", async () => {
  const first = await PDFDocument.create();
  first.addPage([595.28, 841.89]).drawText("Original workbook before migration");
  const firstBytes = await first.save();
  await putPremiumObject(env, COURSE, "workbook", firstBytes, "application/pdf", "admin:initial");
  const migrationRow = (await publishedRow(env, COURSE, "workbook"))!;
  const storedObjects = new Map<string, Uint8Array>();
  env.SUPABASE_URL = "https://boztik-test.supabase.co";
  env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  let republished = false;
  const raceFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/storage/v1/bucket/premium-workbooks")) {
      return new Response(JSON.stringify({
        id: "premium-workbooks", name: "premium-workbooks", public: false,
        file_size_limit: 10 * 1024 * 1024, allowed_mime_types: ["application/pdf"],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    const key = decodeURIComponent(url.split("/premium-workbooks/")[1] ?? "");
    if (init?.method === "POST") {
      storedObjects.set(key, new Uint8Array(await new Response(init.body).arrayBuffer()));
      return new Response(null, { status: 200 });
    }
    if (!republished) {
      republished = true;
      const newer = await PDFDocument.create();
      newer.addPage([595.28, 841.89]).drawText("Newer workbook published during migration");
      await putPremiumObject(env, COURSE, "workbook", await newer.save(), "application/pdf", "admin:concurrent");
    }
    const saved = storedObjects.get(key);
    return saved ? new Response(saved.slice().buffer, { status: 200 }) : new Response(null, { status: 404 });
  };
  await assert.rejects(
    () => migratePublishedWorkbookToSupabase(env, migrationRow, raceFetch),
    (cause: unknown) => cause instanceof Error && "code" in cause && cause.code === "workbook_migration_conflict",
  );
  const current = (await publishedRow(env, COURSE, "workbook"))!;
  assert.equal(current.version, migrationRow.version + 1, "the concurrent publication remains the current version");
  assert.equal(current.storage_provider ?? "r2", "r2", "the new publication remains on R2");
  assert.notEqual(current.r2_key, migrationRow.r2_key, "the current pointer remains on the newer immutable key");
  assert.ok(bucket.objects.has(current.r2_key), "the newer R2 master remains available");
});



await test("a concurrent republish wins over an in-flight R2 rollback without stale pointer changes", async () => {
  const first = await PDFDocument.create();
  first.addPage([595.28, 841.89]).drawText("Workbook before rollback race");
  await putPremiumObject(env, COURSE, "workbook", await first.save(), "application/pdf", "admin:initial");
  const sourceRow = (await publishedRow(env, COURSE, "workbook"))!;
  const storedObjects = new Map<string, Uint8Array>();
  env.SUPABASE_URL = "https://boztik-test.supabase.co";
  env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  const storageFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/storage/v1/bucket/premium-workbooks")) {
      return new Response(JSON.stringify({
        id: "premium-workbooks", name: "premium-workbooks", public: false,
        file_size_limit: 10 * 1024 * 1024, allowed_mime_types: ["application/pdf"],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    const key = decodeURIComponent(url.split("/premium-workbooks/")[1] ?? "");
    if (init?.method === "POST") {
      storedObjects.set(key, new Uint8Array(await new Response(init.body).arrayBuffer()));
      return new Response(null, { status: 200 });
    }
    const saved = storedObjects.get(key);
    return saved ? new Response(saved.slice().buffer, { status: 200 }) : new Response(null, { status: 404 });
  };
  await migratePublishedWorkbookToSupabase(env, sourceRow, storageFetch);
  const rollbackRow = (await publishedRow(env, COURSE, "workbook"))!;
  assert.equal(rollbackRow.storage_provider, "supabase");

  const originalGet = bucket.get.bind(bucket);
  let republished = false;
  bucket.get = async (key: string) => {
    const existing = await originalGet(key);
    if (!republished) {
      republished = true;
      const newer = await PDFDocument.create();
      newer.addPage([595.28, 841.89]).drawText("Newer workbook published during rollback");
      await putPremiumObject(env, COURSE, "workbook", await newer.save(), "application/pdf", "admin:concurrent");
    }
    return existing;
  };

  await assert.rejects(
    () => restorePublishedWorkbookToR2(env, rollbackRow),
    (cause: unknown) => cause instanceof Error && "code" in cause && cause.code === "workbook_rollback_conflict",
  );
  const current = (await publishedRow(env, COURSE, "workbook"))!;
  assert.equal(current.version, rollbackRow.version + 1, "the concurrent publication remains current");
  assert.equal(current.storage_provider ?? "r2", "r2", "the new publication remains on R2");
  assert.notEqual(current.r2_key, rollbackRow.r2_key, "rollback cannot restore a stale workbook pointer");
  assert.ok(bucket.objects.has(current.r2_key), "the newer R2 master remains available");
});

await test("a workbook request uses one verified provider snapshot even when the active pointer switches", async () => {
  const master = await PDFDocument.create();
  master.addPage([595.28, 841.89]).drawText("Immutable workbook provider snapshot");
  const expectedBytes = await master.save();
  await putPremiumObject(env, COURSE, "workbook", expectedBytes, "application/pdf", "admin:test");
  const r2Snapshot = (await publishedRow(env, COURSE, "workbook"))!;
  const storedObjects = new Map<string, Uint8Array>();
  env.SUPABASE_URL = "https://boztik-test.supabase.co";
  env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  const storageFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/storage/v1/bucket/premium-workbooks")) {
      return new Response(JSON.stringify({
        id: "premium-workbooks", name: "premium-workbooks", public: false,
        file_size_limit: 10 * 1024 * 1024, allowed_mime_types: ["application/pdf"],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    const key = decodeURIComponent(url.split("/premium-workbooks/")[1] ?? "");
    if (init?.method === "POST") {
      storedObjects.set(key, new Uint8Array(await new Response(init.body).arrayBuffer()));
      return new Response(null, { status: 200 });
    }
    const saved = storedObjects.get(key);
    return saved ? new Response(saved.slice().buffer, { status: 200 }) : new Response(null, { status: 404 });
  };

  await migratePublishedWorkbookToSupabase(env, r2Snapshot, storageFetch);
  const r2SnapshotRead = await getPublishedWorkbookBytes(env, r2Snapshot);
  assert.deepEqual(r2SnapshotRead, expectedBytes, "a request holding the R2 snapshot completes from the intact R2 master");

  const supabaseSnapshot = (await publishedRow(env, COURSE, "workbook"))!;
  assert.equal(supabaseSnapshot.storage_provider, "supabase");
  await restorePublishedWorkbookToR2(env, supabaseSnapshot);
  const supabaseSnapshotRead = await getPublishedWorkbookBytes(env, supabaseSnapshot, storageFetch);
  assert.deepEqual(supabaseSnapshotRead, expectedBytes, "a request holding the Supabase snapshot completes from the verified Supabase master");

  const current = (await publishedRow(env, COURSE, "workbook"))!;
  assert.equal(current.storage_provider, "r2", "the active pointer may switch without invalidating an in-flight immutable snapshot");
  assert.equal(current.r2_key, supabaseSnapshot.r2_key, "both provider snapshots refer to the same immutable publication");
});



await test("Premium exam expiry marks only the last saved draft and enforces the retake cooldown", async () => {
  const learner = await signup("Exam Expiry Learner");
  const learnerId = learnerIdOf(learner.ref);
  const grant = await admin("POST", "premium/entitlements/grant", {
    learnerRef: learner.ref, courseSlug: COURSE, reason: "Test grant for exam expiry lifecycle",
  });
  assert.equal(grant.status, 200);

  for (const lessonId of ["m01-l01", "m01-l02", "m02-l01"]) {
    const path = `/api/learning/premium/courses/${COURSE}/lessons/${lessonId}`;
    assert.equal((await call("GET", path, { token: learner.token })).status, 200);
    assert.equal((await call("POST", path + "/checks/check-1", {
      token: learner.token, body: { answers: [1] },
    })).data.correct, true);
    assert.equal((await call("POST", path + "/checks/check-2", {
      token: learner.token, body: { answers: [0, 2] },
    })).data.correct, true);
    const courseSha = (await publishedRow(env, COURSE, "course"))!.sha256;
    env.DB.raw.prepare(
      "UPDATE learning_premium_lesson_visits SET started_at = ? WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?",
    ).run(now - 600, learnerId, COURSE, courseSha, lessonId);
    const completed = await call("POST", path + "/complete", {
      token: learner.token, body: { exerciseAcknowledged: true },
    });
    assert.equal(completed.status, 200);
  }

  const questions = Array.from({ length: 4 }, (_, index) => ({
    id: `expiry-q${index + 1}`, module: "m01", kind: "single",
    prompt: `Expiry question ${index + 1}`,
    options: ["Correct", "Incorrect"], correct: [0],
    explain: "The first option is correct.",
  }));
  await putPremiumObject(env, COURSE, "exam", new TextEncoder().encode(JSON.stringify({
    passMark: 75, questionsPerAttempt: 4, questions,
  })), "application/json", "admin:test");

  const attempt = await startPremiumExam(env, learnerId, COURSE);
  const question = attempt.questions[0]!;
  const correctDisplayIndex = question.options.indexOf("Correct");
  assert.ok(correctDisplayIndex >= 0);
  const saved = await saveExamDraft(env, learnerId, COURSE, attempt.attemptId, {
    draftVersion: 0, answers: { [question.id]: [correctDisplayIndex] },
  });
  assert.equal(saved.draftVersion, 1);

  // Simulate the deadline passing by moving the test attempt's server timestamps together.
  // Keep the persisted 90-minute expiry relationship valid while advancing the clock.
  env.DB.raw.prepare(
    "UPDATE learning_premium_exam_attempts SET started_at = ?, expires_at = ? WHERE id = ?",
  ).run(now - 90 * 60 - 120, now - 120, attempt.attemptId);

  await assert.rejects(
    () => saveExamDraft(env, learnerId, COURSE, attempt.attemptId, {
      draftVersion: 1, answers: Object.fromEntries(attempt.questions.map((q: any) => [q.id, [0]])),
    }),
    (error: any) => error?.code === "attempt_expired",
    "answers sent after expiry cannot replace the last saved draft",
  );

  const expired = await getPremiumAttempt(env, learnerId, COURSE, attempt.attemptId);
  assert.equal(expired.status, "submitted");
  assert.equal(expired.expired, true);
  assert.equal(expired.scorePercent, 25, "expiry grading uses the one saved correct answer and leaves unanswered questions blank");
  assert.equal(expired.passed, false);
  const stored = env.DB.raw.prepare(
    "SELECT submitted_at, score_percent, passed, answers_json FROM learning_premium_exam_attempts WHERE id = ?",
  ).get(attempt.attemptId) as any;
  assert.equal(stored.submitted_at, now - 120, "the expiry timestamp is the durable submission time");
  assert.equal(stored.score_percent, 25);
  assert.equal(stored.passed, 0);
  assert.equal(Object.keys(JSON.parse(stored.answers_json)).length, 1, "late request data never overwrites saved answers");

  await assert.rejects(
    () => startPremiumExam(env, learnerId, COURSE),
    (error: any) => error?.code === "exam_retake_cooldown",
    "a failed expired attempt still enforces the 30-minute retake cooldown",
  );

  env.DB.raw.prepare(
    "UPDATE learning_premium_exam_attempts SET submitted_at = ?, started_at = ? WHERE id = ?",
  ).run(now - 31 * 60, now - 31 * 60, attempt.attemptId);
  const retake = await startPremiumExam(env, learnerId, COURSE);
  assert.equal(retake.status, "open");
  assert.equal(retake.resumed, false, "a new attempt becomes available after the cooldown elapses");
  assert.notEqual(retake.attemptId, attempt.attemptId);
});


await test("publishing a new exam version supersedes open attempts without grading them against changed questions", async () => {
  const learner = await signup("Exam Version Learner");
  const learnerId = learnerIdOf(learner.ref);
  const grant = await admin("POST", "premium/entitlements/grant", {
    learnerRef: learner.ref, courseSlug: COURSE, reason: "Test grant for exam version supersession",
  });
  assert.equal(grant.status, 200);

  for (const lessonId of ["m01-l01", "m01-l02", "m02-l01"]) {
    const path = `/api/learning/premium/courses/${COURSE}/lessons/${lessonId}`;
    assert.equal((await call("GET", path, { token: learner.token })).status, 200);
    assert.equal((await call("POST", path + "/checks/check-1", {
      token: learner.token, body: { answers: [1] },
    })).data.correct, true);
    assert.equal((await call("POST", path + "/checks/check-2", {
      token: learner.token, body: { answers: [0, 2] },
    })).data.correct, true);
    const courseSha = (await publishedRow(env, COURSE, "course"))!.sha256;
    env.DB.raw.prepare(
      "UPDATE learning_premium_lesson_visits SET started_at = ? WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?",
    ).run(now - 600, learnerId, COURSE, courseSha, lessonId);
    const completed = await call("POST", path + "/complete", {
      token: learner.token, body: { exerciseAcknowledged: true },
    });
    assert.equal(completed.status, 200);
  }

  const makeExam = (prompt: string) => ({
    passMark: 75, questionsPerAttempt: 4,
    questions: Array.from({ length: 4 }, (_, index) => ({
      id: `version-q${index + 1}`, module: "m01", kind: "single",
      prompt: `${prompt} ${index + 1}`,
      options: ["Correct", "Incorrect"], correct: [0],
      explain: "The first option is correct.",
    })),
  });
  await putPremiumObject(env, COURSE, "exam", new TextEncoder().encode(JSON.stringify(makeExam("Original exam"))), "application/json", "admin:version-one");

  const original = await startPremiumExam(env, learnerId, COURSE);
  const firstQuestion = original.questions[0]!;
  const saved = await saveExamDraft(env, learnerId, COURSE, original.attemptId, {
    draftVersion: 0,
    answers: { [firstQuestion.id]: [firstQuestion.options.indexOf("Correct")] },
  });
  assert.equal(saved.draftVersion, 1);

  const originalRow = await publishedRow(env, COURSE, "exam");
  assert.ok(originalRow?.sha256);
  await putPremiumObject(env, COURSE, "exam", new TextEncoder().encode(JSON.stringify(makeExam("Revised exam"))), "application/json", "admin:version-two");
  const revisedRow = await publishedRow(env, COURSE, "exam");
  assert.notEqual(revisedRow?.sha256, originalRow!.sha256, "the published exam version has a new immutable digest");

  await assert.rejects(
    () => saveExamDraft(env, learnerId, COURSE, original.attemptId, {
      draftVersion: 1, answers: {},
    }),
    (error: any) => error?.code === "exam_updated",
    "an old attempt cannot save answers against a replacement question bank",
  );
  const staleView = await getPremiumAttempt(env, learnerId, COURSE, original.attemptId);
  assert.equal(staleView.status, "exam_updated", "the learner is told the attempt's exam version is no longer current");

  const replacement = await startPremiumExam(env, learnerId, COURSE);
  assert.equal(replacement.status, "open");
  assert.equal(replacement.resumed, false);
  assert.notEqual(replacement.attemptId, original.attemptId, "a new attempt uses the new exam version");

  const oldRow = env.DB.raw.prepare(
    "SELECT submitted_at, score_percent, passed, answers_json, exam_sha256 FROM learning_premium_exam_attempts WHERE id = ?",
  ).get(original.attemptId) as any;
  assert.ok(oldRow.submitted_at, "the stale open attempt is closed when the new version is started");
  assert.equal(oldRow.score_percent, null, "the stale attempt is not graded using the replacement question bank");
  assert.equal(oldRow.passed, null, "the stale attempt cannot create a pass result");
  assert.equal(oldRow.exam_sha256, originalRow!.sha256, "the attempt retains its original immutable exam digest");
  assert.equal(Object.keys(JSON.parse(oldRow.answers_json)).length, 1, "the last saved draft is preserved for audit");

  const history = await listPremiumAttempts(env, learnerId, COURSE);
  const oldHistory = history.attempts.find((item: any) => item.attemptId === original.attemptId);
  const newHistory = history.attempts.find((item: any) => item.attemptId === replacement.attemptId);
  assert.equal(oldHistory?.status, "superseded");
  assert.equal(oldHistory?.passed, null);
  assert.equal(newHistory?.status, "open");
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
