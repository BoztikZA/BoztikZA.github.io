// Boztik Learning Premium: final exam start, grading, explanations, one-time submission and revocation.
// Real handlers, real migrations on SQLite, in-memory R2. No network, no PayPal.
//   npm run test:learning-premium-exam
import assert from "node:assert/strict";
import worker from "../src/index.ts";
import { sessionTokenHash } from "../src/lib/auth.ts";
import { PREMIUM_COURSES } from "../src/learning/premium/catalogue.ts";
import { PREMIUM_MIGRATIONS } from "../src/learning/premium/database-readiness.ts";
import { loadCourseWithVersion, publishedRow, putPremiumObject } from "../src/learning/premium/content.ts";
import { beginPremiumLessonVisit, completePremiumLesson, premiumCourseProgress, submitPremiumLessonCheck } from "../src/learning/premium/progress.ts";
import { isAnswerCorrect, pickQuestionIds, validateAnswers } from "../src/learning/premium/exam.ts";
import { COURSE1_ASSESSMENT_OBJECTIVES } from "../src/learning/premium/assessment-objectives.ts";
import { SqliteD1 } from "./lib/sqlite-d1.mts";

const ORIGIN = "https://www.boztik.com", SALT = "premium-exam-salt", ADMIN = "admin-token";
const COURSE = PREMIUM_COURSES[0]!.slug;
const now = Math.floor(Date.now() / 1000);
const ctx = { waitUntil() {}, passThroughOnException() {} } as any;

class FakeR2 {
  objects = new Map<string, { bytes: Uint8Array }>();
  async put(key: string, value: Uint8Array, options: { customMetadata?: Record<string, string>; sha256?: ArrayBuffer } = {}) {
    this.objects.set(key, { bytes: value });
    const digest = options.sha256 ?? await crypto.subtle.digest("SHA-256", value);
    return { key, size: value.byteLength, customMetadata: options.customMetadata, checksums: { sha256: digest } };
  }
  async get(key: string) { const o = this.objects.get(key); if (!o) return null; return { size: o.bytes.byteLength, body: new Response(o.bytes).body, text: async () => new TextDecoder().decode(o.bytes), arrayBuffer: async () => o.bytes.slice().buffer }; }
  async delete(key: string) { this.objects.delete(key); }
  async head(key: string) { const o = this.objects.get(key); return o ? { size: o.bytes.byteLength } : null; }
  async list(opts: { prefix?: string }) { return { objects: [...this.objects.entries()].filter(([k]) => !opts.prefix || k.startsWith(opts.prefix)).map(([key, o]) => ({ key, size: o.bytes.byteLength, uploaded: new Date() })), truncated: false }; }
}

// Fixture exam: two modules, four questions per module, a mix of kinds. Correct answers are known to the test.
const QUESTIONS = [
  { id: "q1", module: "m01", kind: "single", prompt: "Pick B.", options: ["A", "B", "C"], correct: [1], explain: "B is correct because the fixture says so. A and C are wrong by design." },
  { id: "q2", module: "m01", kind: "truefalse", prompt: "Is this true?", options: ["True", "False"], correct: [0], explain: "True is correct in this fixture. False is the plausible mistake to avoid." },
  { id: "q3", module: "m01", kind: "scenario", prompt: "A scenario with one answer.", options: ["Wrong", "Right", "Also wrong", "Still wrong"], correct: [1], explain: "Right is the only answer that matches the scenario in this fixture. The others are plausible errors." },
  { id: "q4", module: "m01", kind: "multi", prompt: "Pick the two correct.", options: ["Yes one", "No", "Yes two", "No again"], correct: [0, 2], explain: "Both correct options are needed, and a partial selection is still wrong for a multi-answer question." },
  { id: "q5", module: "m02", kind: "single", prompt: "Module two, pick C.", options: ["A", "B", "C"], correct: [2], explain: "C is the answer for module two in this fixture. The others are wrong." },
  { id: "q6", module: "m02", kind: "truefalse", prompt: "Module two false statement?", options: ["True", "False"], correct: [1], explain: "False is correct for this statement. True would be the common mistake." },
  { id: "q7", module: "m02", kind: "scenario", prompt: "Module two scenario.", options: ["First", "Second", "Third"], correct: [0], explain: "First is correct for this scenario. Second and third are plausible mistakes." },
  { id: "q8", module: "m02", kind: "single", prompt: "Module two last question.", options: ["A", "B"], correct: [1], explain: "B is correct for the last question. A is the plausible mistake." },
];
const exam = (questionsPerAttempt = 4) => ({ passMark: 70, questionsPerAttempt, questions: QUESTIONS });
const courseFixture = (revision = "1") => ({
  slug: COURSE,
  title: `Exam fixture ${revision}`,
  modules: [{
    id: "m01",
    lessons: [{
      id: "m01-l01", title: "Completed lesson", minutes: 20,
      blocks: [{ type: "check", id: "ck1", prompt: `Pick B (${revision}).`, options: ["A", "B"], correct: [1], explain: "B is correct." }],
    }],
  }],
});

let bucket = new FakeR2();
let env: any;
let adminHash = "";
const learnerIds = new Map<string, string>();
async function freshEnv() {
  bucket = new FakeR2();
  const db = new SqliteD1();
  // The Premium admin-write guard models production migration readiness. Seed the
  // complete ledger for normal learner/admin integration tests; the dedicated
  // readiness suite covers deliberately incomplete ledgers.
  db.raw.exec("CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT DEFAULT CURRENT_TIMESTAMP)");
  const insertMigration = db.raw.prepare("INSERT INTO d1_migrations (name) VALUES (?)");
  for (const name of PREMIUM_MIGRATIONS) insertMigration.run(name);
  db.raw.prepare("INSERT INTO sessions(token_hash,email,created_at,expires_at) VALUES(?,?,?,?)").run(adminHash, "admin@example.test", now, now + 3600);
  env = { DB: db as any, BUCKET: bucket as any, AUTH_TOKEN_SALT: SALT, ALLOWED_ORIGINS: ORIGIN, PUBLIC_ORIGIN: ORIGIN, RATE_LIMIT_PUBLIC_PER_MINUTE: "100000", LEARNING_PREMIUM_ENABLED: "1", PAYPAL_CLIENT_ID: "c", PAYPAL_CLIENT_SECRET: "s", PAYPAL_WEBHOOK_ID: "w", ADMIN_USERNAME: "a", ADMIN_PASSWORD_HASH: "x", STORAGE_LIMIT_BYTES: "0", MAX_UPLOAD_BYTES: "0", MAX_FILES_PER_DELIVERY: "0", SESSION_HOURS: "12", DEFAULT_EXPIRY_HOURS: "24", ABANDONED_UPLOAD_GRACE_HOURS: "1", LOGIN_MAX_FAILURES: "8", PAGE_ANALYTICS_ALLOWED: "" };
  await putPremiumObject(env, COURSE, "exam", new TextEncoder().encode(JSON.stringify(exam())), "application/json", "admin:test");
  await putPremiumObject(env, COURSE, "course", new TextEncoder().encode(JSON.stringify(courseFixture())), "application/json", "admin:test");
  learnerIds.clear();
  return env;
}

async function call(method: string, path: string, o: { token?: string | null; body?: unknown } = {}) {
  const headers: Record<string, string> = { Origin: ORIGIN };
  if (o.token) headers.Authorization = `Bearer ${o.token}`;
  let body: BodyInit | undefined;
  if (o.body !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(o.body); }
  const res = await worker.fetch(new Request(`https://deliver-api.boztik.com${path}`, { method, headers, body }), env, ctx);
  return { status: res.status, data: (res.headers.get("Content-Type") || "").includes("json") ? await res.json() as any : null };
}
const admin = (method: string, path: string, body?: unknown) => call(method, `/api/admin/learning/${path}`, { token: ADMIN, body });
async function signup(name: string) {
  const r = await call("POST", "/api/learning/premium/signup", { body: { name } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const id = env.DB.raw.prepare("SELECT id FROM learning_learners WHERE public_ref = ?").get(r.data.ref)?.id as string;
  learnerIds.set(r.data.token as string, id);
  return { token: r.data.token as string, ref: r.data.ref as string, id };
}
const grant = async (ref: string) => { const r = await admin("POST", "premium/entitlements/grant", { learnerRef: ref, courseSlug: COURSE, reason: "Exam test grant" }); assert.equal(r.status, 200, JSON.stringify(r.data)); };
const startExam = async (token: string) => {
  const learnerId = learnerIds.get(token);
  if (learnerId) {
    const courseSha = env.DB.raw.prepare("SELECT sha256 FROM learning_premium_content WHERE course_slug = ? AND kind = 'course'").get(COURSE).sha256 as string;
    env.DB.raw.prepare("INSERT OR IGNORE INTO learning_premium_lesson_completions (learner_id, course_slug, course_sha256, lesson_id, completed_at) VALUES (?, ?, ?, ?, ?)")
      .run(learnerId, COURSE, courseSha, "m01-l01", now);
  }
  return call("POST", `/api/learning/premium/courses/${COURSE}/exam/attempts`, { token });
};
const submit = async (token: string, attemptId: string, answers: unknown) => {
  const current = await call("GET", `/api/learning/premium/courses/${COURSE}/exam/attempts/${attemptId}`, { token });
  return call("POST", `/api/learning/premium/courses/${COURSE}/exam/attempts/${attemptId}/submit`, { token, body: { answers, draftVersion: current.data.draftVersion } });
};
const answersForView = (viewQuestions: any[]) => Object.fromEntries(viewQuestions.map((view) => { const original = QUESTIONS.find((q) => q.id === view.id)!; return [view.id, original.correct.map((index) => view.options.indexOf(original.options[index]!)).filter((index) => index >= 0)]; }));
const wrongAnswersForView = (viewQuestions: any[]) => Object.fromEntries(viewQuestions.map((view) => {
  const correct = answersForView([view])[view.id] as number[];
  const wrong = view.options.findIndex((_: string, index: number) => !correct.includes(index));
  return [view.id, [wrong < 0 ? 0 : wrong]];
}));
const getAttempt = (token: string, attemptId: string) => call("GET", `/api/learning/premium/courses/${COURSE}/exam/attempts/${attemptId}`, { token });

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  await freshEnv();
  adminHash = adminHash || "";
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.log(`FAIL ${name}\n     ${(e as Error).message.split("\n").slice(0, 6).join("\n     ")}`); process.exitCode = 1; }
}

adminHash = await sessionTokenHash(ADMIN, SALT);

await test("entitlement gate: no access means no exam, and the start is refused with 402", async () => {
  const l = await signup("No Access");
  const r = await startExam(l.token);
  assert.equal(r.status, 402);
});

await test("lesson visits, checks and completions are written against the published course digest", async () => {
  const l = await signup("Progress writer");
  const published = await loadCourseWithVersion(env, COURSE);
  assert.ok(published.sha256);

  const initialProgress = await premiumCourseProgress(env, l.id, COURSE, published.course as any, published.sha256);
  assert.equal(initialProgress.resumeLessonId, "m01-l01", "an untouched course resumes at its first lesson");
  assert.equal(initialProgress.percent, 0);

  await beginPremiumLessonVisit(env, l.id, COURSE, "m01-l01", published.sha256);
  const visit = env.DB.raw.prepare("SELECT course_sha256 FROM learning_premium_lesson_visits WHERE learner_id = ? AND course_slug = ? AND lesson_id = ?")
    .get(l.id, COURSE, "m01-l01");
  assert.equal(visit.course_sha256, published.sha256);
  env.DB.raw.prepare("UPDATE learning_premium_lesson_visits SET started_at = ? WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?")
    .run(now - 180, l.id, COURSE, published.sha256, "m01-l01");

  const checked = await submitPremiumLessonCheck(env, l.id, COURSE, "m01-l01", "ck1", [1]);
  assert.equal(checked.correct, true);
  const checkRow = env.DB.raw.prepare("SELECT course_sha256 FROM learning_premium_lesson_checks WHERE learner_id = ? AND course_slug = ? AND lesson_id = ? AND check_id = ?")
    .get(l.id, COURSE, "m01-l01", "ck1");
  assert.equal(checkRow.course_sha256, published.sha256);

  const completed = await completePremiumLesson(env, l.id, COURSE, "m01-l01", false);
  assert.equal(completed.completed, true);
  const completion = env.DB.raw.prepare("SELECT course_sha256 FROM learning_premium_lesson_completions WHERE learner_id = ? AND course_slug = ? AND lesson_id = ?")
    .get(l.id, COURSE, "m01-l01");
  assert.equal(completion.course_sha256, published.sha256);

  const finishedProgress = await premiumCourseProgress(env, l.id, COURSE, published.course as any, published.sha256);
  assert.equal(finishedProgress.resumeLessonId, null, "a fully completed course has no unfinished lesson to resume");
  assert.equal(finishedProgress.percent, 100);
  assert.equal(finishedProgress.examUnlocked, true);

  await putPremiumObject(env, COURSE, "course", new TextEncoder().encode(JSON.stringify(courseFixture("writer-republish"))), "application/json", "admin:test");
  const afterRepublish = await premiumCourseProgress(env, l.id, COURSE);
  assert.equal(afterRepublish.examUnlocked, false);
  assert.equal(afterRepublish.lessons[0]?.checksPassed, 0);
});

await test("lesson completion and visit cleanup roll back together when cleanup fails", async () => {
  const l = await signup("Atomic lesson completion");
  const published = await loadCourseWithVersion(env, COURSE);
  await beginPremiumLessonVisit(env, l.id, COURSE, "m01-l01", published.sha256);
  env.DB.raw.prepare("UPDATE learning_premium_lesson_visits SET started_at = ? WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?")
    .run(now - 180, l.id, COURSE, published.sha256, "m01-l01");
  const checked = await submitPremiumLessonCheck(env, l.id, COURSE, "m01-l01", "ck1", [1]);
  assert.equal(checked.correct, true);

  env.DB.raw.exec(`CREATE TRIGGER fail_lesson_visit_cleanup BEFORE DELETE ON learning_premium_lesson_visits
    BEGIN SELECT RAISE(ABORT, 'forced visit cleanup failure'); END;`);
  await assert.rejects(
    () => completePremiumLesson(env, l.id, COURSE, "m01-l01", false),
    /forced visit cleanup failure/,
  );
  const rolledBack = env.DB.raw.prepare("SELECT 1 AS found FROM learning_premium_lesson_completions WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?")
    .get(l.id, COURSE, published.sha256, "m01-l01");
  const visitStillPresent = env.DB.raw.prepare("SELECT 1 AS found FROM learning_premium_lesson_visits WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?")
    .get(l.id, COURSE, published.sha256, "m01-l01");
  assert.equal(rolledBack, undefined);
  assert.ok(visitStillPresent, "the visit must remain when the batch rolls back");

  env.DB.raw.exec("DROP TRIGGER fail_lesson_visit_cleanup");
  const retry = await completePremiumLesson(env, l.id, COURSE, "m01-l01", false);
  assert.equal(retry.completed, true);
  const completion = env.DB.raw.prepare("SELECT 1 AS found FROM learning_premium_lesson_completions WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?")
    .get(l.id, COURSE, published.sha256, "m01-l01");
  const visitRemoved = env.DB.raw.prepare("SELECT 1 AS found FROM learning_premium_lesson_visits WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?")
    .get(l.id, COURSE, published.sha256, "m01-l01");
  assert.ok(completion);
  assert.equal(visitRemoved, undefined);
});

await test("versioned course loader rejects an R2 object that does not match its published digest", async () => {
  const row = await publishedRow(env, COURSE, "course");
  assert.ok(row);
  const mismatched = new TextEncoder().encode(JSON.stringify(courseFixture("uncommitted")));
  bucket.objects.set(row.r2_key, { bytes: mismatched });
  await assert.rejects(() => loadCourseWithVersion(env, COURSE), /being updated/);
});

await test("republishing a course invalidates visits, checks and completions from the previous digest", async () => {
  const l = await signup("Versioned progress");
  await grant(l.ref);
  const initial = await loadCourseWithVersion(env, COURSE);
  env.DB.raw.prepare("INSERT INTO learning_premium_lesson_visits (learner_id, course_slug, course_sha256, lesson_id, started_at) VALUES (?, ?, ?, ?, ?)")
    .run(l.id, COURSE, initial.sha256, "m01-l01", now - 120);
  env.DB.raw.prepare("INSERT INTO learning_premium_lesson_checks (learner_id, course_slug, course_sha256, lesson_id, check_id, completed_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(l.id, COURSE, initial.sha256, "m01-l01", "ck1", now);
  env.DB.raw.prepare("INSERT INTO learning_premium_lesson_completions (learner_id, course_slug, course_sha256, lesson_id, completed_at) VALUES (?, ?, ?, ?, ?)")
    .run(l.id, COURSE, initial.sha256, "m01-l01", now);

  const before = await premiumCourseProgress(env, l.id, COURSE);
  assert.equal(before.examUnlocked, true);
  assert.equal(before.lessons[0]?.checksPassed, 1);

  await putPremiumObject(env, COURSE, "course", new TextEncoder().encode(JSON.stringify(courseFixture())), "application/json", "admin:test");
  const identical = await loadCourseWithVersion(env, COURSE);
  assert.equal(identical.sha256, initial.sha256);
  assert.equal((await premiumCourseProgress(env, l.id, COURSE)).examUnlocked, true);

  await putPremiumObject(env, COURSE, "course", new TextEncoder().encode(JSON.stringify(courseFixture("2"))), "application/json", "admin:test");
  const blocked = await call("POST", `/api/learning/premium/courses/${COURSE}/exam/attempts`, { token: l.token });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.data.code, "course_incomplete");
  const after = await premiumCourseProgress(env, l.id, COURSE);
  assert.equal(after.completedLessons, 0);
  assert.equal(after.lessons[0]?.checksPassed, 0);
  assert.equal(after.examUnlocked, false);

  const current = await loadCourseWithVersion(env, COURSE);
  env.DB.raw.prepare("INSERT INTO learning_premium_lesson_visits (learner_id, course_slug, course_sha256, lesson_id, started_at) VALUES (?, ?, ?, ?, ?)")
    .run(l.id, COURSE, current.sha256, "m01-l01", now - 120);
  env.DB.raw.prepare("INSERT INTO learning_premium_lesson_checks (learner_id, course_slug, course_sha256, lesson_id, check_id, completed_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(l.id, COURSE, current.sha256, "m01-l01", "ck1", now);
  env.DB.raw.prepare("INSERT INTO learning_premium_lesson_completions (learner_id, course_slug, course_sha256, lesson_id, completed_at) VALUES (?, ?, ?, ?, ?)")
    .run(l.id, COURSE, current.sha256, "m01-l01", now);
  const restored = await premiumCourseProgress(env, l.id, COURSE);
  assert.equal(restored.examUnlocked, true);
  const unlocked = await call("POST", `/api/learning/premium/courses/${COURSE}/exam/attempts`, { token: l.token });
  assert.equal(unlocked.status, 201);
});

await test("final exam stays locked until every Premium lesson is recorded as complete", async () => {
  const l = await signup("Incomplete learner");
  await grant(l.ref);
  const r = await call("POST", `/api/learning/premium/courses/${COURSE}/exam/attempts`, { token: l.token });
  assert.equal(r.status, 409);
  assert.equal(r.data.code, "course_incomplete");
});

await test("start returns a sample with no answers or explanations, balanced across modules", async () => {
  const l = await signup("Starter");
  await grant(l.ref);
  const r = await startExam(l.token);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const text = JSON.stringify(r.data);
  assert.ok(!text.includes('"correct"'), "correct answers must not be sent before submission");
  assert.ok(!text.includes('"explain"'), "explanations must not be sent before submission");
  assert.equal(r.data.questions.length, 4);
  const mods = new Set(r.data.questions.map((q: any) => q.module));
  assert.equal(mods.size, 2, "both modules should be represented");
  assert.equal(r.data.passMark, 70);
});

await test("legacy empty option-order metadata resumes using the original option order", async () => {
  const l = await signup("Legacy option order");
  await grant(l.ref);
  const started = await startExam(l.token);
  assert.equal(started.status, 201);
  env.DB.raw.prepare("UPDATE learning_premium_exam_attempts SET option_orders_json = '{}' WHERE id = ?").run(started.data.attemptId);
  const resumed = await getAttempt(l.token, started.data.attemptId);
  assert.equal(resumed.status, 200, JSON.stringify(resumed.data));
  for (const view of resumed.data.questions) {
    const source = QUESTIONS.find((q) => q.id === view.id)!;
    assert.deepEqual(view.options, source.options, "legacy attempts retain their original option order");
  }
});

await test("corrupted randomized option-order metadata fails closed instead of changing saved-answer meaning", async () => {
  const l = await signup("Corrupt option order");
  await grant(l.ref);
  const started = await startExam(l.token);
  assert.equal(started.status, 201);
  const ids = JSON.parse(env.DB.raw.prepare("SELECT question_ids FROM learning_premium_exam_attempts WHERE id = ?").get(started.data.attemptId).question_ids as string) as string[];
  env.DB.raw.prepare("UPDATE learning_premium_exam_attempts SET option_orders_json = ? WHERE id = ?")
    .run("{malformed", started.data.attemptId);
  const malformed = await getAttempt(l.token, started.data.attemptId);
  assert.equal(malformed.status, 503);
  assert.equal(malformed.data.code, "attempt_integrity_failed");
  const draftSave = await call("PUT", `/api/learning/premium/courses/${COURSE}/exam/attempts/${started.data.attemptId}/answers`, {
    token: l.token, body: { answers: {}, draftVersion: 0 },
  });
  assert.equal(draftSave.status, 503);
  assert.equal(draftSave.data.code, "attempt_integrity_failed");

  const invalidPermutation = Object.fromEntries(ids.map((id) => {
    const question = QUESTIONS.find((q) => q.id === id)!;
    return [id, question.options.map((_, index) => index)];
  }));
  invalidPermutation[ids[0]!] = QUESTIONS.find((q) => q.id === ids[0])!.options.map(() => 0);
  env.DB.raw.prepare("UPDATE learning_premium_exam_attempts SET option_orders_json = ? WHERE id = ?")
    .run(JSON.stringify(invalidPermutation), started.data.attemptId);
  const invalid = await getAttempt(l.token, started.data.attemptId);
  assert.equal(invalid.status, 503);
  assert.equal(invalid.data.code, "attempt_integrity_failed");
});

await test("corrupted saved exam drafts fail closed instead of silently becoming unanswered", async () => {
  const l = await signup("Corrupt saved draft");
  await grant(l.ref);
  const started = await startExam(l.token);
  assert.equal(started.status, 201);
  env.DB.raw.prepare("UPDATE learning_premium_exam_attempts SET answers_json = ? WHERE id = ?")
    .run("{malformed", started.data.attemptId);

  const resumed = await getAttempt(l.token, started.data.attemptId);
  assert.equal(resumed.status, 503);
  assert.equal(resumed.data.code, "attempt_integrity_failed");

  const submittedWithoutAnswers = await call("POST", `/api/learning/premium/courses/${COURSE}/exam/attempts/${started.data.attemptId}/submit`, {
    token: l.token, body: { draftVersion: 0 },
  });
  assert.equal(submittedWithoutAnswers.status, 503);
  assert.equal(submittedWithoutAnswers.data.code, "attempt_integrity_failed");

  env.DB.raw.prepare("UPDATE learning_premium_exam_attempts SET answers_json = ? WHERE id = ?")
    .run(JSON.stringify({ [started.data.questions[0].id]: [999] }), started.data.attemptId);
  const invalidStoredOption = await getAttempt(l.token, started.data.attemptId);
  assert.equal(invalidStoredOption.status, 503);
  assert.equal(invalidStoredOption.data.code, "attempt_integrity_failed");
});

await test("corrupted attempt question selections fail closed on resume and submission", async () => {
  const l = await signup("Corrupt question selection");
  await grant(l.ref);
  const started = await startExam(l.token);
  assert.equal(started.status, 201);
  const validIds = JSON.parse(env.DB.raw.prepare("SELECT question_ids FROM learning_premium_exam_attempts WHERE id = ?").get(started.data.attemptId).question_ids as string) as string[];
  for (const invalidIds of [[validIds[0], validIds[0]], ["question-not-in-this-exam"], validIds.slice(0, -1)]) {
    env.DB.raw.prepare("UPDATE learning_premium_exam_attempts SET question_ids = ? WHERE id = ?")
      .run(JSON.stringify(invalidIds), started.data.attemptId);
    const resumed = await getAttempt(l.token, started.data.attemptId);
    assert.equal(resumed.status, 503);
    assert.equal(resumed.data.code, "attempt_integrity_failed");
    const saved = await call("PUT", `/api/learning/premium/courses/${COURSE}/exam/attempts/${started.data.attemptId}/answers`, {
      token: l.token, body: { answers: {}, draftVersion: 0 },
    });
    assert.equal(saved.status, 503);
    assert.equal(saved.data.code, "attempt_integrity_failed");
    const submitted = await call("POST", `/api/learning/premium/courses/${COURSE}/exam/attempts/${started.data.attemptId}/submit`, {
      token: l.token, body: { answers: {}, draftVersion: 0 },
    });
    assert.equal(submitted.status, 503);
    assert.equal(submitted.data.code, "attempt_integrity_failed");
  }
});

await test("concurrent exam starts create only one active attempt and both requests resume it", async () => {
  const l = await signup("Concurrent starts");
  await grant(l.ref);
  const [first, second] = await Promise.all([startExam(l.token), startExam(l.token)]);
  assert.ok([200, 201].includes(first.status), JSON.stringify(first.data));
  assert.ok([200, 201].includes(second.status), JSON.stringify(second.data));
  assert.equal(first.data.attemptId, second.data.attemptId, "both requests must resolve to the same active attempt");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_premium_exam_attempts WHERE learner_id = ? AND course_slug = ? AND submitted_at IS NULL").get(l.id, COURSE).n, 1);
});

await test("failed exams enforce a 30-minute retake cooldown and a three-attempt rolling 24-hour limit", async () => {
  const l = await signup("Retake policy");
  await grant(l.ref);
  const first = await startExam(l.token);
  assert.equal(first.status, 201);
  const firstResult = await submit(l.token, first.data.attemptId, {});
  assert.equal(firstResult.data.passed, false);
  assert.equal(firstResult.data.answerReviewAvailable, false);
  assert.equal("results" in firstResult.data, false, "failed first attempt must not reveal question answers or explanations");
  const firstReload = await getAttempt(l.token, first.data.attemptId);
  assert.equal(firstReload.data.answerReviewAvailable, false);
  assert.equal("results" in firstReload.data, false, "direct result reload must not reveal the answer key");

  // A future-dated row must not count toward the rolling review-release threshold.
  env.DB.raw.prepare("UPDATE learning_premium_exam_attempts SET started_at = ?, expires_at = ? WHERE id = ?").run(now + 60 * 60, now + 60 * 60 + 90 * 60, first.data.attemptId);
  const futureDatedReload = await getAttempt(l.token, first.data.attemptId);
  assert.equal(futureDatedReload.data.answerReviewAvailable, false, "future-dated attempts must not unlock detailed review");
  env.DB.raw.prepare("UPDATE learning_premium_exam_attempts SET started_at = ?, expires_at = ? WHERE id = ?").run(now, now + 90 * 60, first.data.attemptId);

  const cooling = await startExam(l.token);
  assert.equal(cooling.status, 429);
  assert.equal(cooling.data.code, "exam_retake_cooldown");

  env.DB.raw.prepare("UPDATE learning_premium_exam_attempts SET submitted_at = ? WHERE id = ?").run(now - 31 * 60, first.data.attemptId);
  const second = await startExam(l.token);
  assert.equal(second.status, 201, JSON.stringify(second.data));
  const secondResult = await submit(l.token, second.data.attemptId, {});
  assert.equal(secondResult.data.passed, false);
  assert.equal(secondResult.data.answerReviewAvailable, false, "second failed attempt still withholds the answer key");
  assert.equal("results" in secondResult.data, false);
  env.DB.raw.prepare("UPDATE learning_premium_exam_attempts SET submitted_at = ? WHERE id = ?").run(now - 31 * 60, second.data.attemptId);

  const third = await startExam(l.token);
  assert.equal(third.status, 201, JSON.stringify(third.data));
  const thirdResult = await submit(l.token, third.data.attemptId, {});
  assert.equal(thirdResult.data.passed, false);
  assert.equal(thirdResult.data.answerReviewAvailable, true, "the detailed answer key is released after the third failed attempt");
  assert.equal(thirdResult.data.results.length, 4);
  const firstAfterLimit = await getAttempt(l.token, first.data.attemptId);
  assert.equal(firstAfterLimit.data.answerReviewAvailable, true, "past attempts become reviewable after the daily allowance is used");
  assert.equal(firstAfterLimit.data.results.length, 4);
  const examSha = env.DB.raw.prepare("SELECT exam_sha256 FROM learning_premium_exam_attempts WHERE id = ?").get(first.data.attemptId).exam_sha256;
  const unlockCount = env.DB.raw.prepare(
    "SELECT COUNT(*) AS n FROM learning_premium_exam_review_unlocks WHERE learner_id = ? AND course_slug = ? AND exam_sha256 = ?",
  ).get(l.id, COURSE, examSha).n;
  assert.equal(unlockCount, 1, "exhausting the allowance creates one durable unlock for this exam version");
  env.DB.raw.prepare("UPDATE learning_premium_exam_attempts SET submitted_at = ? WHERE id = ?").run(now - 31 * 60, third.data.attemptId);
  const limited = await startExam(l.token);
  assert.equal(limited.status, 429);
  assert.equal(limited.data.code, "exam_attempt_limit");

  // Simulate the rolling 24-hour window expiring. Previously unlocked answer
  // reviews must remain available rather than disappearing with the count.
  env.DB.raw.prepare("UPDATE learning_premium_exam_attempts SET started_at = ?, expires_at = CASE WHEN expires_at IS NULL THEN NULL ELSE ? END WHERE learner_id = ? AND course_slug = ?").run(now - 25 * 60 * 60, now - 25 * 60 * 60 + 90 * 60, l.id, COURSE);
  const firstAfterWindow = await getAttempt(l.token, first.data.attemptId);
  assert.equal(firstAfterWindow.data.answerReviewAvailable, true, "answer review remains unlocked after the rolling window resets");
  assert.equal(firstAfterWindow.data.results.length, 4);
});

await test("a perfect attempt scores 100, passes, and returns explanations only after submission", async () => {
  const l = await signup("Perfect");
  await grant(l.ref);
  const started = await startExam(l.token);
  const answers = answersForView(started.data.questions);
  const r = await submit(l.token, started.data.attemptId, answers);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.scorePercent, 100);
  assert.equal(r.data.passed, true);
  assert.equal(r.data.correctCount, 4);
  assert.ok(r.data.results.every((x: any) => x.correct && typeof x.explain === "string" && x.explain.length > 20));
  const repeat = await startExam(l.token);
  assert.equal(repeat.status, 409, "a passed learner cannot start another attempt for the same exam version");
  assert.equal(repeat.data.code, "exam_already_passed");
  await putPremiumObject(env, COURSE, "exam", new TextEncoder().encode(JSON.stringify({ ...exam(), passMark: 80 })), "application/json", "admin:test");
  const updated = await startExam(l.token);
  assert.equal(updated.status, 201, "a newly published exam version permits a fresh attempt");
  const history = await call("GET", `/api/learning/premium/courses/${COURSE}/exam/attempts`, { token: l.token });
  const oldPass = history.data.attempts.find((a: any) => a.attemptId === r.data.attemptId);
  assert.equal(oldPass.passed, false, "a pass on an older exam version must not lock the current exam");
});

await test("tampered persisted exam scores and pass flags fail closed on reload and certificate claim", async () => {
  const scoreLearner = await signup("Tampered score");
  await grant(scoreLearner.ref);
  const scoreAttempt = await startExam(scoreLearner.token);
  const scoreAnswers = answersForView(scoreAttempt.data.questions);
  const scoreSubmitted = await submit(scoreLearner.token, scoreAttempt.data.attemptId, scoreAnswers);
  assert.equal(scoreSubmitted.data.scorePercent, 100);
  env.DB.raw.prepare("UPDATE learning_premium_exam_attempts SET score_percent = 99 WHERE id = ?").run(scoreAttempt.data.attemptId);

  const scoreReload = await getAttempt(scoreLearner.token, scoreAttempt.data.attemptId);
  assert.equal(scoreReload.status, 503);
  assert.equal(scoreReload.data.code, "attempt_integrity_failed");

  const certificateClaim = await call("POST", `/api/learning/premium/courses/${COURSE}/certificates/${scoreAttempt.data.attemptId}`, {
    token: scoreLearner.token, body: {},
  });
  assert.equal(certificateClaim.status, 503);
  assert.equal(certificateClaim.data.code, "attempt_integrity_failed");

  const flagLearner = await signup("Tampered pass flag");
  await grant(flagLearner.ref);
  const flagAttempt = await startExam(flagLearner.token);
  const flagSubmitted = await submit(flagLearner.token, flagAttempt.data.attemptId, answersForView(flagAttempt.data.questions));
  assert.equal(flagSubmitted.data.passed, true);
  env.DB.raw.prepare("UPDATE learning_premium_exam_attempts SET passed = 0 WHERE id = ?").run(flagAttempt.data.attemptId);

  const flagReload = await getAttempt(flagLearner.token, flagAttempt.data.attemptId);
  assert.equal(flagReload.status, 503);
  assert.equal(flagReload.data.code, "attempt_integrity_failed");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_certificates WHERE certificate_source = 'premium'").get().n, 0);
});

await test("scoring: 3 of 4 passes at 70, 2 of 4 fails, and a partial multi-answer is wrong", async () => {
  const l = await signup("Scorer");
  await grant(l.ref);
  const s1 = await startExam(l.token);
  const ids = s1.data.questions.map((q: any) => q.id) as string[];
  const correct = answersForView(s1.data.questions);
  const wrongFor = (id: string, views: any[], correctMap: Record<string, number[]>) => {
    const view = views.find((q) => q.id === id)!;
    const correctIndexes = new Set(correctMap[id] ?? []);
    const wrong = view.options.findIndex((_: string, i: number) => !correctIndexes.has(i));
    return wrong >= 0 ? [wrong] : [];
  };
  const threeRight = Object.fromEntries(ids.map((id, i) => [id, i === 0 ? wrongFor(id, s1.data.questions, correct) : correct[id]]));
  const r1 = await submit(l.token, s1.data.attemptId, threeRight);
  assert.equal(r1.data.scorePercent, 75);
  assert.equal(r1.data.passed, true);

  const l2 = await signup("Failer");
  await grant(l2.ref);
  const s2 = await startExam(l2.token);
  const correct2 = answersForView(s2.data.questions);
  const twoRight = Object.fromEntries(s2.data.questions.map((q: any, i: number) => [q.id, i < 2 ? correct2[q.id] : wrongFor(q.id, s2.data.questions, correct2)]));
  const r2 = await submit(l2.token, s2.data.attemptId, twoRight);
  assert.equal(r2.data.scorePercent, 50);
  assert.equal(r2.data.passed, false);

  assert.equal(isAnswerCorrect(QUESTIONS[3]!, [0]), false, "partial selection of a multi-answer question is wrong");
  assert.equal(isAnswerCorrect(QUESTIONS[3]!, [2, 0]), true, "order does not matter");
});

await test("a repeated submission safely returns the original marked result without changing answers", async () => {
  const l = await signup("Submission recovery");
  await grant(l.ref);
  const s = await startExam(l.token);
  const originalAnswers = wrongAnswersForView(s.data.questions);
  const first = await submit(l.token, s.data.attemptId, originalAnswers);
  assert.equal(first.status, 200);
  assert.equal(first.data.passed, false);
  assert.equal(first.data.scorePercent, 0);

  // A retry with a different payload must return the first committed result, not re-grade it.
  const retry = await submit(l.token, s.data.attemptId, answersForView(s.data.questions));
  assert.equal(retry.status, 200, JSON.stringify(retry.data));
  assert.equal(retry.data.attemptId, first.data.attemptId);
  assert.equal(retry.data.scorePercent, first.data.scorePercent);
  assert.equal(retry.data.passed, first.data.passed);

  const stored = env.DB.raw.prepare("SELECT score_percent, passed, answers_json FROM learning_premium_exam_attempts WHERE id = ?").get(s.data.attemptId);
  assert.equal(stored.score_percent, first.data.scorePercent);
  assert.equal(stored.passed, 0);
  assert.deepEqual(JSON.parse(stored.answers_json), Object.fromEntries(
    Object.entries(originalAnswers).map(([id, displayed]) => {
      const order = JSON.parse(env.DB.raw.prepare("SELECT option_orders_json FROM learning_premium_exam_attempts WHERE id = ?").get(s.data.attemptId).option_orders_json)[id];
      return [id, (displayed as number[]).map((index) => order[index]).sort((a, b) => a - b)];
    }),
  ), "a retry must not replace the canonical answers stored by the first submission");
});

await test("simultaneous exam submissions converge on the one committed result", async () => {
  const l = await signup("Concurrent submission recovery");
  await grant(l.ref);
  const s = await startExam(l.token);
  const [first, second] = await Promise.all([
    submit(l.token, s.data.attemptId, wrongAnswersForView(s.data.questions)),
    submit(l.token, s.data.attemptId, answersForView(s.data.questions)),
  ]);
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(second.status, 200, JSON.stringify(second.data));
  assert.equal(first.data.scorePercent, second.data.scorePercent, "both callers must receive the committed score");
  assert.equal(first.data.passed, second.data.passed, "both callers must receive the committed pass state");
  const stored = env.DB.raw.prepare("SELECT score_percent, passed FROM learning_premium_exam_attempts WHERE id = ?").get(s.data.attemptId);
  assert.equal(first.data.scorePercent, stored.score_percent);
  assert.equal(first.data.passed, stored.passed === 1);
});

await test("answers must belong to the attempt and point at real options", async () => {
  const l = await signup("Validator");
  await grant(l.ref);
  const s = await startExam(l.token);
  const id = s.data.questions[0].id;
  const other = QUESTIONS.find((q) => !s.data.questions.some((x: any) => x.id === q.id))!;
  assert.equal((await submit(l.token, s.data.attemptId, { [other.id]: [0] })).data.code, "unknown_question");
  assert.equal((await submit(l.token, s.data.attemptId, { [id]: [9] })).data.code, "invalid_answer");
  assert.equal((await submit(l.token, s.data.attemptId, "not an object")).data.code, "answers_required");
  assert.equal((await submit(l.token, s.data.attemptId, { [id]: "1" })).data.code, "invalid_answer");
});

await test("another learner cannot read, submit, or claim a certificate from someone else's attempt", async () => {
  const owner = await signup("Attempt Owner");
  await grant(owner.ref);
  const s = await startExam(owner.token);
  assert.equal(s.status, 201);
  const passed = await submit(owner.token, s.data.attemptId, answersForView(s.data.questions));
  assert.equal(passed.status, 200);
  assert.equal(passed.data.passed, true);

  const intruder = await signup("Attempt Intruder");
  await grant(intruder.ref);
  const read = await getAttempt(intruder.token, s.data.attemptId);
  assert.equal(read.status, 404, "attempt details must not disclose another learner's exam");
  const submitAttempt = await call("POST", `/api/learning/premium/courses/${COURSE}/exam/attempts/${s.data.attemptId}/submit`, {
    token: intruder.token, body: { answers: {}, draftVersion: 0 },
  });
  assert.equal(submitAttempt.status, 404, "another learner cannot submit the owner's attempt");
  const claim = await call("POST", `/api/learning/premium/courses/${COURSE}/certificates/${s.data.attemptId}`, {
    token: intruder.token, body: {},
  });
  assert.equal(claim.status, 404, "another learner cannot claim a certificate from the owner's passed attempt");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_certificates WHERE certificate_source = 'premium'").get().n, 0,
    "unauthorized requests must not create a certificate");
});

await test("if the exam is republished after a start, the old attempt is refused with a clear reason", async () => {
  const l = await signup("Republished");
  await grant(l.ref);
  const s = await startExam(l.token);
  await putPremiumObject(env, COURSE, "exam", new TextEncoder().encode(JSON.stringify({ ...exam(), passMark: 80 })), "application/json", "admin:test");
  const r = await submit(l.token, s.data.attemptId, {});
  assert.equal(r.status, 409);
  assert.equal(r.data.code, "exam_updated");
});

await test("a republished exam closes the old attempt neutrally and allows a fresh attempt", async () => {
  const l = await signup("Exam version update");
  await grant(l.ref);
  const old = await startExam(l.token);
  assert.equal(old.status, 201);
  await putPremiumObject(env, COURSE, "exam", new TextEncoder().encode(JSON.stringify({ ...exam(), passMark: 80 })), "application/json", "admin:test");
  const fresh = await startExam(l.token);
  assert.equal(fresh.status, 201, JSON.stringify(fresh.data));
  assert.notEqual(fresh.data.attemptId, old.data.attemptId);
  const previous = await getAttempt(l.token, old.data.attemptId);
  assert.equal(previous.data.status, "exam_updated");
  const list = await call("GET", `/api/learning/premium/courses/${COURSE}/exam/attempts`, { token: l.token });
  assert.equal(list.data.attempts.find((a: any) => a.attemptId === old.data.attemptId).status, "superseded");
});

await test("revoked access stops a learner from starting or submitting", async () => {
  const l = await signup("Revoked");
  await grant(l.ref);
  const s = await startExam(l.token);
  const rv = await admin("POST", "premium/entitlements/revoke", { learnerRef: l.ref, courseSlug: COURSE, reason: "Exam revocation test" });
  assert.equal(rv.status, 200, JSON.stringify(rv.data));
  assert.equal((await startExam(l.token)).status, 402);
  assert.equal((await submit(l.token, s.data.attemptId, {})).status, 402);
});

await test("deleting the account removes exam attempts", async () => {
  const l = await signup("Leaver");
  await grant(l.ref);
  await startExam(l.token);
  const before = env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_premium_exam_attempts WHERE learner_id = ?").get(l.id).n;
  assert.equal(before, 1);
  const del = await call("DELETE", "/api/learning/me", { token: l.token, body: { confirm: true } });
  assert.equal(del.status, 200, JSON.stringify(del.data));
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_premium_exam_attempts WHERE learner_id = ?").get(l.id).n, 0);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_premium_lesson_completions WHERE learner_id = ?").get(l.id).n, 0, "Premium lesson progress is deleted with the learner");
});

const saveDraft = (token: string, attemptId: string, answers: unknown, draftVersion = 0) => call("PUT", `/api/learning/premium/courses/${COURSE}/exam/attempts/${attemptId}/answers`, { token, body: { answers, draftVersion } });
const setAttemptExpiry = (attemptId: string, expiresAt: number) => env.DB.raw.prepare("UPDATE learning_premium_exam_attempts SET started_at = ?, expires_at = ? WHERE id = ?").run(expiresAt - 90 * 60, expiresAt, attemptId);
const pickedAnswers = (viewQuestions: any[]) => answersForView(viewQuestions);

await test("draft answers are saved, a reload resumes the same attempt, and open attempts never show answers", async () => {
  const l = await signup("Drafter");
  await grant(l.ref);
  const s = await startExam(l.token);
  assert.equal(s.status, 201);
  const ids: string[] = s.data.questions.map((q: { id: string }) => q.id);
  const first = await saveDraft(l.token, s.data.attemptId, { [ids[0]!]: [0] });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.answered, 1);
  const open = await getAttempt(l.token, s.data.attemptId);
  assert.equal(open.status, 200);
  assert.equal(open.data.status, "open");
  assert.deepEqual(open.data.questions, s.data.questions, "resume must preserve the same randomized option order");
  assert.deepEqual(open.data.savedAnswers, { [ids[0]!]: [0] });
  const storedOrders = JSON.parse(env.DB.raw.prepare("SELECT option_orders_json FROM learning_premium_exam_attempts WHERE id = ?").get(s.data.attemptId).option_orders_json as string);
  for (const q of s.data.questions) {
    const order = storedOrders[q.id];
    assert.equal(order.length, q.options.length);
    assert.deepEqual([...order].sort((a: number, b: number) => a - b), q.options.map((_: string, i: number) => i), "stored order must be a complete permutation");
  }
  const raw = JSON.stringify(open.data);
  assert.ok(!raw.includes('"explain"') && !raw.includes('"correct"') && !raw.includes('"correctIndexes"'), "open attempt must not expose answers or explanations");
  const again = await startExam(l.token);
  assert.equal(again.status, 200, "a second start while one is open resumes it");
  assert.equal(again.data.attemptId, s.data.attemptId);
  assert.equal(again.data.resumed, undefined, "internal flag must not leak");
  passed++;
});

await test("stale autosaves are rejected and cannot replace a newer server draft", async () => {
  const l = await signup("Draft version race");
  await grant(l.ref);
  const started = await startExam(l.token);
  const version = started.data.draftVersion;
  const ids: string[] = started.data.questions.map((q: { id: string }) => q.id);
  const first = await call("PUT", `/api/learning/premium/courses/${COURSE}/exam/attempts/${started.data.attemptId}/answers`, {
    token: l.token, body: { answers: { [ids[0]!]: [0] }, draftVersion: version },
  });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.draftVersion, version + 1);

  const stale = await call("PUT", `/api/learning/premium/courses/${COURSE}/exam/attempts/${started.data.attemptId}/answers`, {
    token: l.token, body: { answers: { [ids[1]!]: [1] }, draftVersion: version },
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.code, "draft_conflict");
  const latest = await getAttempt(l.token, started.data.attemptId);
  assert.equal(latest.data.draftVersion, version + 1);
  assert.deepEqual(latest.data.savedAnswers, { [ids[0]!]: [0] }, "the stale request must not erase or replace the committed draft");
});

await test("a stale tab cannot submit over a newer draft", async () => {
  const l = await signup("Stale submit");
  await grant(l.ref);
  const started = await startExam(l.token);
  const version = started.data.draftVersion;
  const ids: string[] = started.data.questions.map((q: { id: string }) => q.id);
  const saved = await call("PUT", `/api/learning/premium/courses/${COURSE}/exam/attempts/${started.data.attemptId}/answers`, {
    token: l.token, body: { answers: { [ids[0]!]: [0] }, draftVersion: version },
  });
  assert.equal(saved.status, 200);
  const staleSubmit = await call("POST", `/api/learning/premium/courses/${COURSE}/exam/attempts/${started.data.attemptId}/submit`, {
    token: l.token, body: { answers: answersForView(started.data.questions), draftVersion: version },
  });
  assert.equal(staleSubmit.status, 409);
  assert.equal(staleSubmit.data.code, "draft_conflict");
  const stillOpen = await getAttempt(l.token, started.data.attemptId);
  assert.equal(stillOpen.data.status, "open", "a stale submission must not mark the attempt");
  assert.equal(stillOpen.data.draftVersion, version + 1);
});

await test("draft saves reject invalid answers, other learners, and marked attempts", async () => {
  const owner = await signup("Owner");
  const other = await signup("Other");
  await grant(owner.ref);
  await grant(other.ref);
  const s = await startExam(owner.token);
  const ids: string[] = s.data.questions.map((q: { id: string }) => q.id);
  assert.equal((await saveDraft(owner.token, s.data.attemptId, { [ids[0]!]: [99] })).data.code, "invalid_answer");
  assert.equal((await saveDraft(owner.token, s.data.attemptId, { notInAttempt: [0] })).data.code, "unknown_question");
  assert.equal((await saveDraft(other.token, s.data.attemptId, {})).status, 404);
  assert.equal((await getAttempt(other.token, s.data.attemptId)).status, 404);
  assert.equal((await submit(owner.token, s.data.attemptId, pickedAnswers(s.data.questions))).status, 200);
  const late = await saveDraft(owner.token, s.data.attemptId, { [ids[0]!]: [0] });
  assert.equal(late.status, 409);
  assert.equal(late.data.code, "already_submitted");
  passed++;
});

await test("a submitted attempt returns the same results on reload and cannot be marked twice", async () => {
  const l = await signup("Reviewer");
  await grant(l.ref);
  const s = await startExam(l.token);
  const ids: string[] = s.data.questions.map((q: { id: string }) => q.id);
  const done = await submit(l.token, s.data.attemptId, pickedAnswers(s.data.questions));
  assert.equal(done.status, 200);
  assert.equal(done.data.scorePercent, 100);
  const reload = await getAttempt(l.token, s.data.attemptId);
  assert.equal(reload.status, 200);
  assert.equal(reload.data.status, "submitted");
  assert.equal(reload.data.scorePercent, 100);
  assert.equal(reload.data.expired, false);
  assert.ok(reload.data.results.every((r: { explain: string }) => r.explain.length > 0), "explanations are returned after submission");
  assert.deepEqual(reload.data.results.map((q: any) => q.options), s.data.questions.map((q: any) => q.options), "review must use the same option order as the attempt");
  const retry = await submit(l.token, s.data.attemptId, pickedAnswers(s.data.questions));
  assert.equal(retry.status, 200, "a repeated submit returns the committed result");
  assert.equal(retry.data.scorePercent, done.data.scorePercent);
  assert.equal(retry.data.passed, done.data.passed);
  const list = await call("GET", `/api/learning/premium/courses/${COURSE}/exam/attempts`, { token: l.token });
  assert.equal(list.status, 200);
  assert.equal(list.data.attempts[0].status, "submitted");
  assert.equal(list.data.attempts[0].passed, true);
  passed++;
});

await test("time limit: a submit just after the deadline still counts; far past it, the saved draft is marked", async () => {
  const within = await signup("Within grace");
  await grant(within.ref);
  const w = await startExam(within.token);
  const wIds: string[] = w.data.questions.map((q: { id: string }) => q.id);
  setAttemptExpiry(w.data.attemptId, now - 10);
  const late = await submit(within.token, w.data.attemptId, pickedAnswers(w.data.questions));
  assert.equal(late.status, 200, JSON.stringify(late.data));
  assert.equal(late.data.expired, false, "inside the 30 second grace the learner's own answers count");
  assert.equal(late.data.scorePercent, 100);

  const past = await signup("Past grace");
  await grant(past.ref);
  const p = await startExam(past.token);
  const pIds: string[] = p.data.questions.map((q: { id: string }) => q.id);
  assert.equal((await saveDraft(past.token, p.data.attemptId, pickedAnswers(p.data.questions))).status, 200);
  setAttemptExpiry(p.data.attemptId, now - 600);
  assert.equal((await saveDraft(past.token, p.data.attemptId, {}, 1)).data.code, "attempt_expired");
  const reloaded = await getAttempt(past.token, p.data.attemptId);
  assert.equal(reloaded.data.status, "submitted", "opening an expired attempt marks it from the saved draft");
  assert.equal(reloaded.data.expired, true);
  assert.equal(reloaded.data.scorePercent, 100, "the saved draft, not an empty body, is what gets marked");
  const retry = await submit(past.token, p.data.attemptId, {});
  assert.equal(retry.status, 200, "an expired, already-marked attempt also returns its committed result");
  assert.equal(retry.data.scorePercent, reloaded.data.scorePercent);
  assert.equal(retry.data.passed, reloaded.data.passed);
  passed++;
});

await test("a late submit cannot replace the saved draft with a body sent after the window closed", async () => {
  const l = await signup("Late body");
  await grant(l.ref);
  const s = await startExam(l.token);
  const ids: string[] = s.data.questions.map((q: { id: string }) => q.id);
  setAttemptExpiry(s.data.attemptId, now - 600);
  const res = await submit(l.token, s.data.attemptId, pickedAnswers(s.data.questions));
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.expired, true);
  assert.equal(res.data.scorePercent, 0, "nothing was saved, so the late body is ignored");
  passed++;
});

await test("a save or submit without an answers field never wipes the saved draft", async () => {
  const l = await signup("Missing answers");
  await grant(l.ref);
  const s = await startExam(l.token);
  const ids: string[] = s.data.questions.map((q: { id: string }) => q.id);
  const right = { [ids[0]!]: answersForView(s.data.questions)[ids[0]!] ?? [] };
  assert.equal((await saveDraft(l.token, s.data.attemptId, right)).status, 200);
  const beforeBadSave = await getAttempt(l.token, s.data.attemptId);
  assert.equal(beforeBadSave.status, 200);
  assert.equal(Object.values(beforeBadSave.data.savedAnswers).filter((v: any) => v.length > 0).length, 1, "one answer must be saved before the invalid request");
  const bad = await call("PUT", `/api/learning/premium/courses/${COURSE}/exam/attempts/${s.data.attemptId}/answers`, { token: l.token, body: {} });
  assert.equal(bad.status, 400, "a save without answers is refused");
  const afterBadSave = await getAttempt(l.token, s.data.attemptId);
  assert.deepEqual(afterBadSave.data.savedAnswers, beforeBadSave.data.savedAnswers, "a rejected save must leave the exact persisted draft unchanged");
  const done = await call("POST", `/api/learning/premium/courses/${COURSE}/exam/attempts/${s.data.attemptId}/submit`, { token: l.token, body: { draftVersion: 1 } });
  assert.equal(done.status, 200, JSON.stringify(done.data));
  assert.equal(done.data.correctCount, 1, "the submit is marked from the saved draft");
  passed++;
});

await test("Premium certificate is issued only after a passed current-version exam and remains private by default", async () => {
  const l = await signup("Certificate Learner");
  await grant(l.ref);
  const started = await startExam(l.token);
  assert.equal(started.status, 201);
  const submitted = await submit(l.token, started.data.attemptId, answersForView(started.data.questions));
  assert.equal(submitted.status, 200);
  assert.equal(submitted.data.passed, true);

  const issued = await call("POST", `/api/learning/premium/courses/${COURSE}/certificates/${started.data.attemptId}`, { token: l.token, body: {} });
  assert.equal(issued.status, 201, JSON.stringify(issued.data));
  assert.equal(issued.data.certificate.source, "premium");
  assert.equal(issued.data.certificate.publicDetails, false);
  assert.equal(issued.data.certificate.scorePercent, 100);

  const listed = await call("GET", "/api/learning/premium/me", { token: l.token });
  assert.equal(listed.status, 200);
  assert.equal(listed.data.certificates.length, 1);
  assert.equal(listed.data.certificates[0].certificateId, issued.data.certificate.certificateId);

  const pdf = await call("GET", `/api/learning/certificates/${issued.data.certificate.certificateId}/pdf`, { token: l.token });
  assert.equal(pdf.status, 200, "Premium certificate must use the shared PDF download route");

  const verified = await call("GET", `/api/learning/verify/${issued.data.certificate.certificateId}`);
  assert.equal(verified.status, 200);
  assert.equal(verified.data.valid, true);
  assert.equal(verified.data.detailsShared, false);
  assert.equal(verified.data.learnerName, undefined, "public verification must not disclose a learner name without opt-in");

  const consent = await call("PATCH", `/api/learning/certificates/${issued.data.certificate.certificateId}`, { token: l.token, body: { publicDetails: true } });
  assert.equal(consent.status, 200);
  const shared = await call("GET", `/api/learning/verify/${issued.data.certificate.certificateId}`);
  assert.equal(shared.data.detailsShared, true);
  assert.equal(shared.data.learnerName, "Certificate Learner");

  const again = await call("POST", `/api/learning/premium/courses/${COURSE}/certificates/${started.data.attemptId}`, { token: l.token, body: {} });
  assert.equal(again.status, 201);
  assert.equal(again.data.certificate.certificateId, issued.data.certificate.certificateId, "repeated claims must return the same certificate");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_certificates WHERE certificate_source = 'premium'").get().n, 1);

  const adminFound = await admin("GET", `certificates?q=${encodeURIComponent(issued.data.certificate.certificateId)}`);
  assert.equal(adminFound.status, 200);
  assert.equal(adminFound.data.total, 1);
  assert.equal(adminFound.data.certificates[0].certificate_source, "premium");
  const certificateAdminPath = `certificates/${issued.data.certificate.certificateId}`;
  const shortRevoke = await admin("POST", `${certificateAdminPath}/revoke`, { reason: "no" });
  assert.equal(shortRevoke.status, 400, "certificate revocation requires a meaningful reason");
  env.DB.raw.exec("CREATE TRIGGER fail_certificate_revoke_audit BEFORE INSERT ON learning_audit WHEN NEW.action = 'certificate.revoke' BEGIN SELECT RAISE(ABORT, 'forced audit failure'); END");
  const failedRevoke = await admin("POST", `${certificateAdminPath}/revoke`, { reason: "Premium certificate audit failure test" });
  assert.equal(failedRevoke.status, 500, "an audit-write failure must fail the certificate transition");
  const afterFailedRevoke = env.DB.raw.prepare("SELECT revoked_at FROM learning_certificates WHERE certificate_id = ?").get(issued.data.certificate.certificateId);
  assert.equal(afterFailedRevoke.revoked_at, null, "failed audit insertion must roll back certificate revocation");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_audit WHERE target = ? AND action = 'certificate.revoke'").get(issued.data.certificate.certificateId).n, 0);
  env.DB.raw.exec("DROP TRIGGER fail_certificate_revoke_audit");
  const adminRevoked = await admin("POST", `${certificateAdminPath}/revoke`, { reason: "Premium certificate test revocation" });
  assert.equal(adminRevoked.status, 200);
  const duplicateRevoke = await admin("POST", `${certificateAdminPath}/revoke`, { reason: "Duplicate revoke should fail" });
  assert.equal(duplicateRevoke.status, 409, "a second revoke must not overwrite the original revocation state or reason");
  const revokedVerify = await call("GET", `/api/learning/verify/${issued.data.certificate.certificateId}`);
  assert.equal(revokedVerify.data.status, "revoked");
  assert.equal(revokedVerify.data.valid, false);
  assert.equal(revokedVerify.data.learnerName, undefined, "revoked verification must not disclose learner identity");
  const revokedPdf = await call("GET", `/api/learning/certificates/${issued.data.certificate.certificateId}/pdf`, { token: l.token });
  assert.equal(revokedPdf.status, 410, "a revoked certificate must not be downloadable");
  const revokedWallet = await call("GET", "/api/learning/premium/me", { token: l.token });
  assert.equal(revokedWallet.data.certificates[0].revoked, true, "the learner wallet must show the revoked state");

  const shortRestore = await admin("POST", `${certificateAdminPath}/restore`, { reason: "no" });
  assert.equal(shortRestore.status, 400, "certificate restoration also requires a meaningful reason");
  env.DB.raw.exec("CREATE TRIGGER fail_certificate_restore_audit BEFORE INSERT ON learning_audit WHEN NEW.action = 'certificate.restore' BEGIN SELECT RAISE(ABORT, 'forced audit failure'); END");
  const failedRestore = await admin("POST", `${certificateAdminPath}/restore`, { reason: "Premium certificate audit failure test" });
  assert.equal(failedRestore.status, 500, "an audit-write failure must fail the certificate restoration");
  const afterFailedRestore = env.DB.raw.prepare("SELECT revoked_at FROM learning_certificates WHERE certificate_id = ?").get(issued.data.certificate.certificateId);
  assert.ok(afterFailedRestore.revoked_at !== null, "failed audit insertion must roll back certificate restoration");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_audit WHERE target = ? AND action = 'certificate.restore'").get(issued.data.certificate.certificateId).n, 0);
  env.DB.raw.exec("DROP TRIGGER fail_certificate_restore_audit");
  const adminRestored = await admin("POST", `${certificateAdminPath}/restore`, { reason: "Premium certificate test recovery" });
  assert.equal(adminRestored.status, 200);
  const duplicateRestore = await admin("POST", `${certificateAdminPath}/restore`, { reason: "Duplicate restore should fail" });
  assert.equal(duplicateRestore.status, 409, "a certificate that is already valid cannot be restored again");
  const audit = (await admin("GET", "audit")).data.entries;
  const certificateEvents = audit.filter((entry: any) => entry.target === issued.data.certificate.certificateId && /^certificate\.(revoke|restore)$/.test(entry.action));
  assert.deepEqual(certificateEvents.map((entry: any) => entry.action), ["certificate.restore", "certificate.revoke"], "both state transitions must be recorded in the audit log");
  assert.ok(certificateEvents.every((entry: any) => typeof entry.actor === "string" && entry.actor.length > 0), "audit entries must identify the acting admin");
  assert.ok(certificateEvents.every((entry: any) => typeof entry.detail === "string" && entry.detail.length > 0), "audit entries must retain the supplied justification");
  const restoredVerify = await call("GET", `/api/learning/verify/${issued.data.certificate.certificateId}`);
  assert.equal(restoredVerify.data.status, "valid");
  assert.equal(restoredVerify.data.valid, true);
  const restoredPdf = await call("GET", `/api/learning/certificates/${issued.data.certificate.certificateId}/pdf`, { token: l.token });
  assert.equal(restoredPdf.status, 200, "restoring a certificate must restore its PDF download");
  const restoredWallet = await call("GET", "/api/learning/premium/me", { token: l.token });
  assert.equal(restoredWallet.data.certificates[0].revoked, false, "the learner wallet must reflect certificate restoration");
});

await test("Premium certificate cannot be claimed for a failed exam", async () => {
  const l = await signup("Unsuccessful Learner");
  await grant(l.ref);
  const started = await startExam(l.token);
  const submitted = await submit(l.token, started.data.attemptId, wrongAnswersForView(started.data.questions));
  assert.equal(submitted.status, 200);
  assert.equal(submitted.data.passed, false);
  const claim = await call("POST", `/api/learning/premium/courses/${COURSE}/certificates/${started.data.attemptId}`, { token: l.token, body: {} });
  assert.equal(claim.status, 403);
  assert.equal(claim.data.code, "not_passed");
});

await test("Premium certificate is blocked when the course version changes after the exam", async () => {
  const l = await signup("Course Version Learner");
  await grant(l.ref);
  const started = await startExam(l.token);
  await submit(l.token, started.data.attemptId, answersForView(started.data.questions));
  await putPremiumObject(env, COURSE, "course", new TextEncoder().encode(JSON.stringify(courseFixture("new-course-version"))), "application/json", "admin:test");
  const claim = await call("POST", `/api/learning/premium/courses/${COURSE}/certificates/${started.data.attemptId}`, { token: l.token, body: {} });
  assert.equal(claim.status, 409);
  assert.equal(claim.data.code, "course_incomplete");
});

await test("Premium certificate is blocked when the exam version changes after a passed attempt", async () => {
  const l = await signup("Exam Version Learner");
  await grant(l.ref);
  const started = await startExam(l.token);
  await submit(l.token, started.data.attemptId, answersForView(started.data.questions));
  await putPremiumObject(env, COURSE, "exam", new TextEncoder().encode(JSON.stringify({ ...exam(), passMark: 80 })), "application/json", "admin:test");
  const claim = await call("POST", `/api/learning/premium/courses/${COURSE}/certificates/${started.data.attemptId}`, { token: l.token, body: {} });
  assert.equal(claim.status, 409);
  assert.equal(claim.data.code, "exam_version_changed");
});

await test("Premium certificate claim requires active entitlement", async () => {
  const l = await signup("Revoked Certificate Learner");
  await grant(l.ref);
  const started = await startExam(l.token);
  await submit(l.token, started.data.attemptId, answersForView(started.data.questions));
  const revoked = await admin("POST", "premium/entitlements/revoke", { learnerRef: l.ref, courseSlug: COURSE, reason: "Certificate entitlement test" });
  assert.equal(revoked.status, 200);
  const claim = await call("POST", `/api/learning/premium/courses/${COURSE}/certificates/${started.data.attemptId}`, { token: l.token, body: {} });
  assert.equal(claim.status, 402);
});

// Pure functions: sampling and validation without HTTP.
{
  const bank = Array.from({ length: 48 }, (_, i) => ({ id: `x${i}`, module: `m0${(i % 4) + 1}`, kind: "single", prompt: "p", options: ["a", "b"], correct: [0], explain: "e" }));
  const picked = pickQuestionIds(bank as any, 30);
  assert.equal(picked.length, 30);
  assert.equal(new Set(picked).size, 30, "no duplicates");
  const perModule = new Map<string, number>();
  for (const id of picked) { const m = bank.find((q) => q.id === id)!.module; perModule.set(m, (perModule.get(m) ?? 0) + 1); }
  assert.ok([...perModule.values()].every((n) => n >= 7 && n <= 8), `balanced: ${JSON.stringify([...perModule.entries()])}`);
  passed++;
  console.log("ok   sampling: 30 of 48 is balanced across four modules with no duplicates");
  const qmap = new Map(bank.map((q) => [q.id, q as any]));
  assert.deepEqual(validateAnswers({ x1: [1, 1, 0] }, new Set(["x1"]), qmap), { x1: [0, 1] }, "duplicates removed and sorted");
  passed++;
  console.log("ok   answer normalisation removes duplicates and sorts");

  const realBankShape = Array.from({ length: 52 }, (_, i) => ({
    id: `course-q${i + 1}`,
    module: `m${String(Math.floor(i / 13) + 1).padStart(2, "0")}`,
    kind: "single", prompt: "p", options: ["a", "b"], correct: [0], explain: "e",
  }));
  for (let run = 0; run < 25; run++) {
    const sample = pickQuestionIds(realBankShape as any, 30);
    assert.equal(sample.length, 30, "a 30-question attempt must contain exactly 30 questions");
    assert.equal(new Set(sample).size, 30, "a sample must never repeat a question");
    const counts = new Map<string, number>();
    for (const id of sample) {
      const module = realBankShape.find((q) => q.id === id)!.module;
      counts.set(module, (counts.get(module) ?? 0) + 1);
    }
    assert.deepEqual([...counts.values()].sort((a, b) => a - b), [7, 7, 8, 8],
      `the 52-question, four-module blueprint must allocate 7/8 questions per module: ${JSON.stringify([...counts.entries()])}`);
  }
  assert.equal(pickQuestionIds(realBankShape as any, 999).length, 52,
    "requesting more questions than exist must return the complete bank without duplicates");
  assert.deepEqual(pickQuestionIds(realBankShape as any, 0), [],
    "a zero-question request must return an empty sample");
  assert.throws(() => pickQuestionIds(realBankShape as any, -1), RangeError,
    "negative question counts must be rejected");
  assert.throws(() => pickQuestionIds(realBankShape as any, 1.5), RangeError,
    "fractional question counts must be rejected");
  passed++;
  console.log("ok   52-question course blueprint: repeated 30-question samples remain balanced and unique");

  // Course 1 Revision 2.2 uses 60 questions: 15 in each of four modules.
  // Keep this separate from the legacy 52-question blueprint test above.
  const course1Rev22BankShape = Array.from({ length: 60 }, (_, i) => ({
    id: `course1-rev22-q${String(i + 1).padStart(2, "0")}`,
    module: `m${String(Math.floor(i / 15) + 1).padStart(2, "0")}`,
    kind: "single", prompt: "p", options: ["a", "b"], correct: [0], explain: "e",
  }));
  for (let run = 0; run < 25; run++) {
    const sample = pickQuestionIds(course1Rev22BankShape as any, 30);
    assert.equal(sample.length, 30, "Course 1 Rev 2.2 must produce exactly 30 questions per attempt");
    assert.equal(new Set(sample).size, 30, "Course 1 Rev 2.2 samples must never repeat a question");
    const counts = new Map<string, number>();
    for (const id of sample) {
      const module = course1Rev22BankShape.find((q) => q.id === id)!.module;
      counts.set(module, (counts.get(module) ?? 0) + 1);
    }
    assert.deepEqual([...counts.values()].sort((a, b) => a - b), [7, 7, 8, 8],
      `the 60-question Course 1 Rev 2.2 bank must allocate 7/8 questions per module: ${JSON.stringify([...counts.entries()])}`);
  }
  // Build the fixture's module assignments from the same objective map being tested.
  // Course 1 question IDs are not grouped into sequential blocks of 15 by module.
  const objectiveModuleByQuestion = new Map<string, string>();
  for (const objective of COURSE1_ASSESSMENT_OBJECTIVES) {
    for (const id of objective.questionIds) {
      const previous = objectiveModuleByQuestion.get(id);
      assert.ok(!previous || previous === objective.module, `question ${id} cannot map to two modules`);
      objectiveModuleByQuestion.set(id, objective.module);
    }
  }
  const remainingModuleSlots = new Map([["m01", 15], ["m02", 15], ["m03", 15], ["m04", 15]]);
  for (const module of objectiveModuleByQuestion.values()) {
    remainingModuleSlots.set(module, remainingModuleSlots.get(module)! - 1);
  }
  const objectiveAwareBank = Array.from({ length: 60 }, (_, i) => {
    const id = `q${String(i + 1).padStart(2, "0")}`;
    let module = objectiveModuleByQuestion.get(id);
    if (!module) {
      module = [...remainingModuleSlots].find(([, remaining]) => remaining > 0)![0];
      remainingModuleSlots.set(module, remainingModuleSlots.get(module)! - 1);
    }
    return {
      id, module,
      kind: "single", prompt: "p", options: ["a", "b"], correct: [0], explain: "e",
    };
  });
  assert.ok([...remainingModuleSlots.values()].every((remaining) => remaining === 0),
    "the objective fixture must allocate exactly 15 questions to each module");
  for (let run = 0; run < 100; run++) {
    const sample = pickQuestionIds(objectiveAwareBank as any, 30, undefined, COURSE1_ASSESSMENT_OBJECTIVES);
    assert.equal(sample.length, 30, "objective-aware attempts must contain exactly 30 questions");
    assert.equal(new Set(sample).size, 30, "objective-aware attempts must not repeat questions");
    for (const objective of COURSE1_ASSESSMENT_OBJECTIVES) {
      assert.ok(sample.some((id) => objective.questionIds.includes(id)),
        `attempt ${run + 1} must cover objective ${objective.id}`);
    }
    const counts = new Map<string, number>();
    for (const id of sample) {
      const module = objectiveAwareBank.find((q) => q.id === id)!.module;
      counts.set(module, (counts.get(module) ?? 0) + 1);
    }
    assert.deepEqual([...counts.values()].sort((a, b) => a - b), [7, 7, 8, 8],
      "objective-aware attempts must preserve the existing 7/8 module allocation");
  }
  assert.throws(
    () => pickQuestionIds(objectiveAwareBank.slice(0, 59) as any, 30, undefined, COURSE1_ASSESSMENT_OBJECTIVES),
    /missing or cross-module question/,
    "a stale objective blueprint must fail closed instead of silently dropping coverage",
  );
  passed++;
  console.log("ok   Course 1 objective-aware sampling: 100 attempts cover all 14 objectives and retain 7/8 module quotas");

  assert.equal(pickQuestionIds(course1Rev22BankShape as any, 999).length, 60,
    "requesting more questions than exist must return the complete 60-question bank without duplicates");
  passed++;
  console.log("ok   60-question Course 1 Rev 2.2 bank shape: repeated 30-question samples remain balanced and unique");

  // Deterministically move the module order so the two remainder questions go
  // to modules 3 and 4. The four within-module shuffles consume 48 calls first.
  let randomCalls = 0;
  const forceLaterModulesToReceiveRemainder = (max: number) => {
    randomCalls++;
    if (randomCalls === 49) return 1; // Fisher-Yates: [m01,m04,m03,m02]
    if (randomCalls === 50) return 0; // [m03,m04,m01,m02]
    if (randomCalls === 51) return 1; // unchanged
    if (randomCalls === 52) return 0; // first final-sample shuffle swaps the first and last selected questions
    return max - 1;
  };
  const reorderedSample = pickQuestionIds(realBankShape as any, 30, forceLaterModulesToReceiveRemainder);
  const reorderedModules = reorderedSample.map((id) => realBankShape.find((q) => q.id === id)!.module);
  assert.notDeepEqual(
    reorderedModules.slice(0, 4),
    ["m03", "m04", "m01", "m02"],
    "the final question order must not remain the predictable module round-robin sequence",
  );
  const reorderedCounts = new Map<string, number>();
  for (const id of reorderedSample) {
    const module = realBankShape.find((q) => q.id === id)!.module;
    reorderedCounts.set(module, (reorderedCounts.get(module) ?? 0) + 1);
  }
  assert.deepEqual(
    [...reorderedCounts].filter(([, n]) => n === 8).map(([module]) => module).sort(),
    ["m03", "m04"],
    "the two remainder questions must follow the shuffled module order, not always favour the first modules",
  );
  passed++;
  console.log("ok   module remainder allocation: deterministic shuffle can assign the extra questions to later modules");

  const multi = {
    id: "multi-exact-set", module: "m01", kind: "multi", prompt: "Choose both controls.",
    options: ["MFA", "Disable logging", "Least privilege", "Share credentials"],
    correct: [0, 2], explain: "Both MFA and least privilege are required.",
  } as any;
  assert.equal(isAnswerCorrect(multi, [0, 2]), true, "the exact correct set passes");
  assert.equal(isAnswerCorrect(multi, [2, 0]), true, "selection order does not affect correctness");
  assert.equal(isAnswerCorrect(multi, [0]), false, "a partial multi-select answer fails");
  assert.equal(isAnswerCorrect(multi, [0, 1, 2]), false, "an extra incorrect selection fails");
  assert.equal(isAnswerCorrect(multi, []), false, "an unanswered multi-select question fails");
  assert.deepEqual(validateAnswers({ "multi-exact-set": [2, 0, 2] },
    new Set(["multi-exact-set"]), new Map([[multi.id, multi]])),
    { "multi-exact-set": [0, 2] }, "duplicate selections normalise to the exact canonical set");
  passed++;
  console.log("ok   multi-select grading: exact-set semantics reject partial and extra selections");
}




await test("revoking course access does not revoke an already-earned Premium certificate", async () => {
  const l = await signup("Earned Certificate Learner");
  await grant(l.ref);
  const started = await startExam(l.token);
  const submitted = await submit(l.token, started.data.attemptId, answersForView(started.data.questions));
  assert.equal(submitted.status, 200);
  assert.equal(submitted.data.passed, true);

  const issued = await call("POST", `/api/learning/premium/courses/${COURSE}/certificates/${started.data.attemptId}`, { token: l.token, body: {} });
  assert.equal(issued.status, 201, JSON.stringify(issued.data));
  const certificateId = issued.data.certificate.certificateId;

  const revoked = await admin("POST", "premium/entitlements/revoke", {
    learnerRef: l.ref, courseSlug: COURSE, reason: "Remove course access after certificate issuance",
  });
  assert.equal(revoked.status, 200, JSON.stringify(revoked.data));
  assert.equal((await startExam(l.token)).status, 402, "revoking access must still block further course activity");

  const verified = await call("GET", `/api/learning/verify/${certificateId}`);
  assert.equal(verified.status, 200);
  assert.equal(verified.data.status, "valid", "an earned certificate remains valid after course access is removed");
  assert.equal(verified.data.valid, true);
  const pdf = await call("GET", `/api/learning/certificates/${certificateId}/pdf`, { token: l.token });
  assert.equal(pdf.status, 200, "the learner must retain access to the already-earned certificate PDF");

  const wallet = await call("GET", "/api/learning/premium/me", { token: l.token });
  assert.equal(wallet.status, 200);
  const walletCertificate = wallet.data.certificates.find((item: any) => item.certificateId === certificateId);
  assert.ok(walletCertificate, "the earned certificate remains in the learner wallet");
  assert.equal(walletCertificate.revoked, false);

  const repeatedClaim = await call("POST", `/api/learning/premium/courses/${COURSE}/certificates/${started.data.attemptId}`, { token: l.token, body: {} });
  assert.equal(repeatedClaim.status, 201);
  assert.equal(repeatedClaim.data.certificate.certificateId, certificateId, "an idempotent re-claim must return the existing earned certificate");
});


await test("concurrent claims for one passed attempt issue exactly one stable Premium certificate", async () => {
  const learner = await signup("Concurrent certificate claims");
  await grant(learner.ref);
  const started = await startExam(learner.token);
  assert.equal(started.status, 201);
  const submitted = await submit(learner.token, started.data.attemptId, answersForView(started.data.questions));
  assert.equal(submitted.status, 200);
  assert.equal(submitted.data.passed, true);

  const path = `/api/learning/premium/courses/${COURSE}/certificates/${started.data.attemptId}`;
  const [first, second] = await Promise.all([
    call("POST", path, { token: learner.token, body: {} }),
    call("POST", path, { token: learner.token, body: {} }),
  ]);
  assert.ok([201, 200].includes(first.status), JSON.stringify(first.data));
  assert.ok([201, 200].includes(second.status), JSON.stringify(second.data));
  assert.equal(first.data.certificate.certificateId, second.data.certificate.certificateId,
    "simultaneous claims must converge on one certificate identity");
  const stored = env.DB.raw.prepare("SELECT certificate_id, learner_id, certificate_source FROM learning_certificates WHERE certificate_source = 'premium'").all();
  assert.equal(stored.length, 1, "one passed attempt must never produce duplicate Premium certificates");
  assert.equal(stored[0].certificate_id, first.data.certificate.certificateId);
  assert.equal(stored[0].learner_id, learner.id);
});

await test("invalid persisted exam drafts fail closed on resume and expiry without marking", async () => {
  const l = await signup("Damaged saved draft");
  await grant(l.ref);
  const started = await startExam(l.token);
  assert.equal(started.status, 201, JSON.stringify(started.data));
  const attemptId = started.data.attemptId as string;
  const firstQuestionId = started.data.questions[0].id as string;
  const corruptedDraft = JSON.stringify({ [firstQuestionId]: 7, injected_question: [0] });

  // Simulate a damaged row that bypassed the validated save endpoint.
  env.DB.raw.prepare("UPDATE learning_premium_exam_attempts SET answers_json = ? WHERE id = ?")
    .run(corruptedDraft, attemptId);

  const resumed = await getAttempt(l.token, attemptId);
  assert.equal(resumed.status, 503, JSON.stringify(resumed.data));
  assert.equal(resumed.data.code, "attempt_integrity_failed");

  setAttemptExpiry(attemptId, now - 60);
  const expired = await getAttempt(l.token, attemptId);
  assert.equal(expired.status, 503, JSON.stringify(expired.data));
  assert.equal(expired.data.code, "attempt_integrity_failed");

  const stored = env.DB.raw.prepare("SELECT answers_json, submitted_at FROM learning_premium_exam_attempts WHERE id = ?")
    .get(attemptId) as any;
  assert.equal(stored.answers_json, corruptedDraft, "the original damaged record must not be silently overwritten");
  assert.equal(stored.submitted_at, null, "an integrity failure must never mark the attempt");
});


await test("a corrupted persisted pass mark fails closed before resume or submission", async () => {
  const learner = await signup("Attempt metadata integrity");
  await grant(learner.ref);
  const started = await startExam(learner.token);
  assert.equal(started.status, 201, JSON.stringify(started.data));
  const attemptId = started.data.attemptId as string;

  // The database already constrains draft_version to a non-negative integer;
  // exercise a metadata field that can be corrupted despite the schema checks.
  env.DB.raw.prepare("UPDATE learning_premium_exam_attempts SET pass_mark = 0 WHERE id = ?").run(attemptId);
  const resumed = await getAttempt(learner.token, attemptId);
  assert.equal(resumed.status, 503, JSON.stringify(resumed.data));
  assert.equal(resumed.data.code, "attempt_integrity_failed");

  const submitResult = await call("POST", `/api/learning/premium/courses/${COURSE}/exam/attempts/${attemptId}/submit`, {
    token: learner.token,
    body: { draftVersion: 0, answers: answersForView(started.data.questions) },
  });
  assert.equal(submitResult.status, 503, JSON.stringify(submitResult.data));
  assert.equal(submitResult.data.code, "attempt_integrity_failed");
  const stored = env.DB.raw.prepare("SELECT submitted_at, pass_mark, draft_version FROM learning_premium_exam_attempts WHERE id = ?").get(attemptId) as any;
  assert.equal(stored.submitted_at, null, "invalid attempt metadata must never be graded or marked");
  assert.equal(stored.pass_mark, 0, "the corrupted row must not be silently rewritten");
  assert.equal(stored.draft_version, 0);
});

await test("corrupted expiry metadata cannot prematurely expire or extend an open exam", async () => {
  const learner = await signup("Expiry metadata integrity");
  await grant(learner.ref);
  const started = await startExam(learner.token);
  assert.equal(started.status, 201, JSON.stringify(started.data));
  const attemptId = started.data.attemptId as string;
  const original = env.DB.raw.prepare("SELECT started_at, expires_at FROM learning_premium_exam_attempts WHERE id = ?")
    .get(attemptId) as any;

  // Both values are valid positive timestamps, but neither matches the server-issued 90-minute window.
  for (const corruptedExpiry of [original.started_at + 1, original.started_at + 3 * 60 * 60]) {
    env.DB.raw.prepare("UPDATE learning_premium_exam_attempts SET expires_at = ? WHERE id = ?")
      .run(corruptedExpiry, attemptId);
    const resumed = await getAttempt(learner.token, attemptId);
    assert.equal(resumed.status, 503, JSON.stringify(resumed.data));
    assert.equal(resumed.data.code, "attempt_integrity_failed");

    const submitted = await call("POST", `/api/learning/premium/courses/${COURSE}/exam/attempts/${attemptId}/submit`, {
      token: learner.token,
      body: { draftVersion: 0, answers: answersForView(started.data.questions) },
    });
    assert.equal(submitted.status, 503, JSON.stringify(submitted.data));
    assert.equal(submitted.data.code, "attempt_integrity_failed");
  }

  const stored = env.DB.raw.prepare("SELECT submitted_at, expires_at, draft_version FROM learning_premium_exam_attempts WHERE id = ?")
    .get(attemptId) as any;
  assert.equal(stored.submitted_at, null, "corrupt expiry metadata must never auto-submit the attempt");
  assert.equal(stored.expires_at, original.started_at + 3 * 60 * 60, "the damaged expiry must not be silently rewritten");
  assert.equal(stored.draft_version, 0);
});

await test("a tampered pass mark cannot turn a stored passing result into certificate eligibility", async () => {
  const learner = await signup("Certificate pass mark integrity");
  await grant(learner.ref);
  const started = await startExam(learner.token);
  const submitted = await submit(learner.token, started.data.attemptId, answersForView(started.data.questions));
  assert.equal(submitted.status, 200);
  assert.equal(submitted.data.passed, true);

  env.DB.raw.prepare("UPDATE learning_premium_exam_attempts SET pass_mark = 0 WHERE id = ?").run(started.data.attemptId);
  const result = await getAttempt(learner.token, started.data.attemptId);
  assert.equal(result.status, 503, JSON.stringify(result.data));
  assert.equal(result.data.code, "attempt_integrity_failed");

  const claim = await call("POST", `/api/learning/premium/courses/${COURSE}/certificates/${started.data.attemptId}`, {
    token: learner.token, body: {},
  });
  assert.equal(claim.status, 503, JSON.stringify(claim.data));
  assert.equal(claim.data.code, "attempt_integrity_failed");
  const certificates = env.DB.raw.prepare("SELECT 1 FROM learning_certificates WHERE certificate_source = 'premium'").all();
  assert.equal(certificates.length, 0, "a result with a tampered pass mark must not issue a certificate");
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ", 0 failed"}`);
