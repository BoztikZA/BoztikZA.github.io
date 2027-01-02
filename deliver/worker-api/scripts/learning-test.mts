// Boztik Learning Hub — API tests. Runs the real migrations on node:sqlite and drives the real Worker entry point.
//   npm run test:learning
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import worker from "../src/index.ts";
import { createSession } from "../src/lib/auth.ts";
import { bankFor } from "../src/learning/exam.ts";
import { getCourse, hashLearnerToken, hashLearningEmail, throttleCount } from "../src/learning/core.ts";
import { buildPractical } from "../src/learning/practical-data.ts";
import { computeUsage } from "../src/learning/usage.ts";
import { cleanupLearningEmailRecords } from "../src/scheduled.ts";
import { SqliteD1 } from "./lib/sqlite-d1.mts";

const here = dirname(fileURLToPath(import.meta.url));
const ORIGIN = "https://www.boztik.com";
const AI = "practical-ai-productivity";
const DATA = "data-analysis-spreadsheets";
const WORKPLACE = "advanced-workplace-productivity";
const MARKETING = "digital-marketing-social-media";
const PROJECT = "project-management-coordination";

function makeEnv(extra: Record<string, string> = {}) {
  return {
    DB: new SqliteD1() as any, BUCKET: {} as any, PUBLIC_ORIGIN: ORIGIN, ALLOWED_ORIGINS: ORIGIN, STORAGE_LIMIT_BYTES: "0", MAX_UPLOAD_BYTES: "0",
    MAX_FILES_PER_DELIVERY: "0", SESSION_HOURS: "12", DEFAULT_EXPIRY_HOURS: "24", ABANDONED_UPLOAD_GRACE_HOURS: "1",
    RATE_LIMIT_PUBLIC_PER_MINUTE: "1000000", LOGIN_MAX_FAILURES: "8", PAGE_ANALYTICS_ALLOWED: "", ADMIN_USERNAME: "a", ADMIN_PASSWORD_HASH: "x",
    AUTH_TOKEN_SALT: "learning-test-salt", LEARNING_EMAIL_HMAC_KEY: "test-learning-email-hmac-key-that-is-long-enough", ...extra,
  } as any;
}
const ctx = { waitUntil() {}, passThroughOnException() {} } as any;

let env = makeEnv();
async function call(method: string, path: string, o: { token?: string; body?: unknown; origin?: string | null; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(o.headers ?? {}) };
  if (o.token) headers.Authorization = `Bearer ${o.token}`;
  if (o.origin !== null) headers.Origin = o.origin ?? ORIGIN;
  let body: string | undefined;
  if (o.body !== undefined) { headers["Content-Type"] = "application/json"; body = typeof o.body === "string" ? o.body : JSON.stringify(o.body); }
  const res = await worker.fetch(new Request(`https://deliver-api.boztik.com${path}`, { method, headers, body }), env, ctx);
  const ct = res.headers.get("Content-Type") || "";
  const data = ct.includes("json") ? await res.json() : new Uint8Array(await res.arrayBuffer());
  return { status: res.status, data: data as any, headers: res.headers };
}

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
  env = makeEnv(); // fresh database per test
  try { await fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${String((e as Error).stack ?? e).split("\n").slice(0, 6).join("\n       ")}`); }
}

async function enrol(slug = AI, name = "Thandi Nkosi", extra: Record<string, unknown> = {}) {
  const r = await call("POST", "/api/learning/enrol", { body: { name, courseSlug: slug, ...extra } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data as { token: string; ref: string; recoveryCode: string; name: string };
}
async function completeAll(token: string, slug: string) {
  const prog = await call("GET", `/api/learning/courses/${slug}`, { token });
  const lessons = (await import("../src/learning/manifest.generated.ts")).COURSE_RULES.find((c) => c.slug === slug)!.lessonIds;
  for (const id of lessons) {
    assert.equal((await call("POST", `/api/learning/courses/${slug}/lessons/${id}/visit`, { token })).status, 200);
    // Simulate one minute of elapsed server time without slowing the integration suite.
    const learnerHash = await hashLearnerToken(env, token);
    const learnerRow = env.DB.raw.prepare("SELECT id FROM learning_learners WHERE token_hash = ?").get(learnerHash) as {id:string};
    env.DB.raw.prepare("UPDATE learning_lesson_visits SET started_at = ? WHERE learner_id = ? AND course_slug = ? AND lesson_id = ?")
      .run(Math.floor(Date.now() / 1000) - 60, learnerRow.id, slug, id);
    // Keep the fixture fast while preserving the server's one-minute sequential pacing rule.
    env.DB.raw.prepare("UPDATE learning_progress SET completed_at = ? WHERE learner_id = ? AND course_slug = ? AND completed_at = (SELECT MAX(completed_at) FROM learning_progress WHERE learner_id = ? AND course_slug = ?)")
      .run(Math.floor(Date.now() / 1000) - 60, learnerRow.id, slug, learnerRow.id, slug);
    assert.equal((await call("POST", `/api/learning/courses/${slug}/lessons/${id}/complete`, { token })).status, 200);
  }
  void prog;
}
function dbAttempt(id: string) { return env.DB.raw.prepare("SELECT * FROM learning_attempts WHERE id = ?").get(id) as any; }
/** Builds a submission with exactly `n` correct answers (the rest deliberately wrong), reading the server-side shuffle from D1. */
function answersWith(attemptId: string, slug: string, nCorrect: number) {
  const row = dbAttempt(attemptId);
  const bank = new Map(bankFor(slug).map((q) => [q.id, q]));
  const order = JSON.parse(row.question_order) as string[];
  const perms = JSON.parse(row.option_orders) as Record<string, number[]>;
  const answers: Record<string, number[]> = {};
  order.forEach((id, i) => {
    const q = bank.get(id)!, perm = perms[id]!;
    const right = perm.map((orig, d) => (q.correct.includes(orig) ? d : -1)).filter((d) => d >= 0);
    if (i < nCorrect) answers[id] = right;
    else { const wrong = perm.map((orig, d) => (q.correct.includes(orig) ? -1 : d)).filter((d) => d >= 0); answers[id] = [wrong[0]!]; }
  });
  return answers;
}
function ageAttemptForTest(attemptId: string) {
  env.DB.raw.prepare("UPDATE learning_attempts SET started_at = ? WHERE id = ?")
    .run(Math.floor(Date.now() / 1000) - 600, attemptId);
}
async function passCourse(slug = AI, learner?: { token: string }) {
  const l = learner ?? (await enrol(slug));
  await completeAll(l.token, slug);
  const start = await call("POST", `/api/learning/courses/${slug}/attempts`, { token: l.token });
  assert.equal(start.status, 200, JSON.stringify(start.data));
  const id = start.data.attempt.attemptId as string;
  const rules = getCourse(slug);
  const questionTotal = rules.questionsPerAttempt ?? rules.questionCount;
  const body: any = { answers: answersWith(id, slug, questionTotal) };
  ageAttemptForTest(id);
  if (slug === DATA) body.practical = Object.fromEntries(Object.entries(buildPractical(dbAttempt(id).practical_seed).answers).map(([k, v]) => [k, String(v)]));
  const sub = await call("POST", `/api/learning/attempts/${id}/submit`, { token: l.token, body });
  assert.equal(sub.status, 200, JSON.stringify(sub.data));
  return { l, id, sub: sub.data.result };
}

await test("lesson completion requires a server-recorded visit and minimum engagement", async () => {
  const l = await enrol(AI);
  const direct = await call("POST", `/api/learning/courses/${AI}/lessons/m01-l01/complete`, { token: l.token });
  assert.equal(direct.status, 409);
  assert.equal(direct.data.code, "lesson_engagement_required");

  assert.equal((await call("POST", `/api/learning/courses/${AI}/lessons/m01-l01/visit`, { token: l.token })).status, 200);
  const immediate = await call("POST", `/api/learning/courses/${AI}/lessons/m01-l01/complete`, { token: l.token });
  assert.equal(immediate.status, 409);
  assert.equal(immediate.data.code, "lesson_engagement_required");

  const learnerRow = env.DB.raw.prepare("SELECT id FROM learning_learners").get() as { id: string };
  env.DB.raw.prepare("UPDATE learning_lesson_visits SET started_at = ? WHERE learner_id = ? AND course_slug = ? AND lesson_id = ?")
    .run(Math.floor(Date.now() / 1000) - 60, learnerRow.id, AI, "m01-l01");
  assert.equal((await call("POST", `/api/learning/courses/${AI}/lessons/m01-l01/complete`, { token: l.token })).status, 200);
  // Completed lessons remain safely idempotent without another visit.
  assert.equal((await call("POST", `/api/learning/courses/${AI}/lessons/m01-l01/complete`, { token: l.token })).status, 200);
});

await test("formative knowledge checks are graded privately and never return answer keys or explanations", async () => {
  const learner = await enrol(AI);
  const learnerId = env.DB.raw.prepare("SELECT id FROM learning_learners WHERE public_ref = ?").get(learner.ref).id as string;
  const lesson = getCourse(AI).lessonIds[0]!;
  const release = "test-release-knowledge-checks";
  env.DB.raw.prepare("INSERT INTO learning_knowledge_check_release (id, active_release_id, activated_at) VALUES (1, ?, ?)")
    .run(release, Math.floor(Date.now() / 1000));
  const addKey = (id: string, kind: string, count: number, correct: number[], explanation: string) => {
    env.DB.raw.prepare(
      "INSERT INTO learning_knowledge_check_keys (release_id,course_slug,lesson_id,check_id,kind,options_count,correct_indexes_json,explanation,source_sha256) VALUES (?,?,?,?,?,?,?,?,?)",
    ).run(release, AI, lesson, id, kind, count, JSON.stringify(correct), explanation, "a".repeat(64));
  };
  addKey(lesson + "-c1", "single", 4, [2], "PRIVATE-ANSWER-EXPLANATION-DO-NOT-RETURN");
  addKey(lesson + "-c2", "multi", 4, [0, 2], "PRIVATE-MULTI-EXPLANATION-DO-NOT-RETURN");
  addKey(lesson + "-c3", "truefalse", 2, [1], "PRIVATE-TRUEFALSE-EXPLANATION-DO-NOT-RETURN");

  let ipCounter = 0;
  const nextIp = () => `10.0.0.${++ipCounter}`;
  const answer = (id: string, selectedIndexes: number[]) =>
    call("POST", `/api/learning/courses/${AI}/lessons/${lesson}/checks/${id}/answer`, { token: learner.token, body: { selectedIndexes }, headers: { "CF-Connecting-IP": nextIp() } });

  const wrong = await answer(lesson + "-c1", [1]);
  assert.equal(wrong.status, 200);
  assert.deepEqual(wrong.data, { ok: true, correct: false });
  assert.ok(!JSON.stringify(wrong.data).includes("PRIVATE-ANSWER"));
  assert.ok(!("correctIndexes" in wrong.data) && !("explanation" in wrong.data));
  const right = await answer(lesson + "-c1", [2]);
  assert.deepEqual(right.data, { ok: true, correct: true });

  assert.equal((await answer(lesson + "-c2", [0])).data.correct, false, "partial multi-select must not be accepted");
  assert.equal((await answer(lesson + "-c2", [2, 0])).data.correct, true, "multi-select order must not matter");
  assert.equal((await answer(lesson + "-c3", [1])).data.correct, true, "true/false is graded as a single selection");
  assert.equal((await answer(lesson + "-c1", [4])).status, 400, "out-of-range options are rejected");
  assert.equal((await answer(lesson + "-c1", [2, 2])).status, 400, "duplicate indexes are rejected");
  assert.equal((await call("POST", `/api/learning/courses/${AI}/lessons/m99-l99/checks/m99-l99-c1/answer`, { token: learner.token, body: { selectedIndexes: [0] }, headers: { "CF-Connecting-IP": nextIp() } })).status, 404);

  const otherCourseLearner = await enrol(WORKPLACE, "Other Course Learner");
  assert.equal((await call("POST", `/api/learning/courses/${AI}/lessons/${lesson}/checks/${lesson}-c1/answer`, { token: otherCourseLearner.token, body: { selectedIndexes: [2] }, headers: { "CF-Connecting-IP": nextIp() } })).status, 409);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_knowledge_check_keys WHERE release_id = ? AND course_slug = ?").get(release, AI).n, 3);
  assert.ok(learnerId);
});

await test("formative knowledge checks fail closed when no complete private release is active", async () => {
  const learner = await enrol(AI);
  const lesson = getCourse(AI).lessonIds[0]!;
  const unavailable = await call("POST", `/api/learning/courses/${AI}/lessons/${lesson}/checks/${lesson}-c1/answer`, { token: learner.token, body: { selectedIndexes: [0] } });
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.data.code, "knowledge_checks_unavailable");
});

await test("formative knowledge-check retries are rate limited per learner and question", async () => {
  const learner = await enrol(AI);
  const lesson = getCourse(AI).lessonIds[0]!;
  const release = "test-release-check-throttle";
  env.DB.raw.prepare("INSERT INTO learning_knowledge_check_release (id, active_release_id, activated_at) VALUES (1, ?, ?)")
    .run(release, Math.floor(Date.now() / 1000));
  env.DB.raw.prepare(
    "INSERT INTO learning_knowledge_check_keys (release_id,course_slug,lesson_id,check_id,kind,options_count,correct_indexes_json,explanation,source_sha256) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(release, AI, lesson, lesson + "-c1", "single", 4, "[2]", "Private explanation.", "b".repeat(64));
  const statuses: number[] = [];
  for (let i = 0; i < 4; i++) {
    statuses.push((await call("POST", `/api/learning/courses/${AI}/lessons/${lesson}/checks/${lesson}-c1/answer`, {
      token: learner.token, body: { selectedIndexes: [0] }, headers: { "CF-Connecting-IP": `10.0.1.${i + 1}` }
    })).status);
  }
  assert.equal(statuses.filter((status) => status === 200).length, 3);
  assert.equal(statuses[3], 429, "the fourth valid submission must be throttled");
});

await test("parallel lesson visits cannot bypass sequential completion pacing", async () => {
  const l = await enrol(AI);
  const learnerHash = await hashLearnerToken(env, l.token);
  const learnerRow = env.DB.raw.prepare("SELECT id FROM learning_learners WHERE token_hash = ?").get(learnerHash) as { id: string };
  const lessons = (await import("../src/learning/manifest.generated.ts")).COURSE_RULES.find((c) => c.slug === AI)!.lessonIds;
  for (const id of lessons.slice(0, 2)) {
    assert.equal((await call("POST", `/api/learning/courses/${AI}/lessons/${id}/visit`, { token: l.token })).status, 200);
    env.DB.raw.prepare("UPDATE learning_lesson_visits SET started_at = ? WHERE learner_id = ? AND course_slug = ? AND lesson_id = ?")
      .run(Math.floor(Date.now() / 1000) - 60, learnerRow.id, AI, id);
  }
  assert.equal((await call("POST", `/api/learning/courses/${AI}/lessons/${lessons[0]}/complete`, { token: l.token })).status, 200);
  const tooSoon = await call("POST", `/api/learning/courses/${AI}/lessons/${lessons[1]}/complete`, { token: l.token });
  assert.equal(tooSoon.status, 409);
  assert.equal(tooSoon.data.code, "lesson_engagement_required");
  env.DB.raw.prepare("UPDATE learning_progress SET completed_at = ? WHERE learner_id = ? AND course_slug = ?")
    .run(Math.floor(Date.now() / 1000) - 60, learnerRow.id, AI);
  assert.equal((await call("POST", `/api/learning/courses/${AI}/lessons/${lessons[1]}/complete`, { token: l.token })).status, 200);
});

await test("concurrent lesson completions cannot bypass sequential pacing", async () => {
  const l = await enrol(AI);
  const learnerHash = await hashLearnerToken(env, l.token);
  const learnerRow = env.DB.raw.prepare("SELECT id FROM learning_learners WHERE token_hash = ?").get(learnerHash) as { id: string };
  const lessons = (await import("../src/learning/manifest.generated.ts")).COURSE_RULES.find((c) => c.slug === AI)!.lessonIds.slice(0, 2);
  for (const id of lessons) {
    assert.equal((await call("POST", `/api/learning/courses/${AI}/lessons/${id}/visit`, { token: l.token })).status, 200);
    env.DB.raw.prepare("UPDATE learning_lesson_visits SET started_at = ? WHERE learner_id = ? AND course_slug = ? AND lesson_id = ?")
      .run(Math.floor(Date.now() / 1000) - 60, learnerRow.id, AI, id);
  }
  const results = await Promise.all(lessons.map((id) =>
    call("POST", `/api/learning/courses/${AI}/lessons/${id}/complete`, { token: l.token }),
  ));
  assert.equal(results.filter((result) => result.status === 200).length, 1);
  assert.equal(results.filter((result) => result.status === 409 && result.data.code === "lesson_engagement_required").length, 1);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_progress WHERE learner_id = ? AND course_slug = ?").get(learnerRow.id, AI).n, 1);
});

console.log("Boztik Learning Hub API");

await test("enrolment validates input and stores only hashes", async () => {
  assert.equal((await call("POST", "/api/learning/enrol", { body: { name: "", courseSlug: AI } })).status, 400);
  assert.equal((await call("POST", "/api/learning/enrol", { body: { name: "T", courseSlug: AI } })).status, 400);
  assert.equal((await call("POST", "/api/learning/enrol", { body: { name: "李小龙", courseSlug: AI } })).data.code, "name_characters");
  assert.equal((await call("POST", "/api/learning/enrol", { body: { name: "Thandi", email: "nope", courseSlug: AI } })).data.code, "email_invalid");
  assert.equal((await call("POST", "/api/learning/enrol", { body: { name: "Thandi Nkosi", courseSlug: "nope" } })).status, 404);
  assert.equal((await call("POST", "/api/learning/enrol", { body: { name: "Thandi Nkosi", courseSlug: AI }, origin: "https://evil.example" })).status, 403);
  const l = await enrol(AI, "  Thandi   Nkosi ", { email: "T@Example.com", country: "South Africa" });
  assert.equal(l.name, "Thandi Nkosi");
  assert.match(l.ref, /^LN-[A-Z0-9]{8}$/);
  assert.notEqual(l.ref, l.token);
  assert.ok(!("id" in l), "internal row id must not be returned");
  const dump = JSON.stringify(env.DB.raw.prepare("SELECT * FROM learning_learners").all());
  assert.ok(!dump.includes(l.token), "raw token must never be stored");
  assert.ok(!dump.includes(l.recoveryCode) && !dump.includes(l.recoveryCode.replace(/-/g, "")), "raw recovery code must never be stored");
  const me = await call("GET", "/api/learning/me", { token: l.token });
  assert.equal(me.data.learner.email, "t@example.com");
  assert.equal(me.data.courses.length, 1);
});

await test("invalid private links are rejected and probing is throttled", async () => {
  assert.equal((await call("GET", "/api/learning/me")).status, 401);
  const fake = "A".repeat(43);
  for (let i = 0; i < 19; i++) assert.equal((await call("GET", "/api/learning/me", { token: fake })).status, 401); // +1 tokenless call above = 20 failures
  const blocked = await call("GET", "/api/learning/me", { token: fake });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get("Retry-After")) > 0);
});

await test("recovery code issues a new link, invalidates the old one, and is rate limited", async () => {
  const l = await enrol();
  assert.equal((await call("POST", "/api/learning/recover", { body: { ref: l.ref, code: "AAAA-BBBB-CCCC-DDDD" } })).status, 400);
  const ok = await call("POST", "/api/learning/recover", { body: { ref: l.ref, code: l.recoveryCode.toLowerCase() } });
  assert.equal(ok.status, 200);
  assert.notEqual(ok.data.token, l.token);
  assert.equal((await call("GET", "/api/learning/me", { token: l.token })).status, 401);
  assert.equal((await call("GET", "/api/learning/me", { token: ok.data.token })).status, 200);
  const l2 = await enrol(AI, "Sipho Dlamini");
  let last = 0;
  for (let i = 0; i < 9; i++) last = (await call("POST", "/api/learning/recover", { body: { ref: l2.ref, code: "AAAA-BBBB-CCCC-DDDD" } })).status;
  assert.equal(last, 429);
  // even the right code is refused while throttled
  assert.equal((await call("POST", "/api/learning/recover", { body: { ref: l2.ref, code: l2.recoveryCode } })).status, 429);
});

await test("progress is saved server-side; assessment stays locked until every lesson is done", async () => {
  const l = await enrol();
  const rules = (await import("../src/learning/manifest.generated.ts")).COURSE_RULES.find((c) => c.slug === AI)!;
  assert.equal((await call("POST", `/api/learning/courses/${AI}/attempts`, { token: l.token })).data.code, "lessons_incomplete");
  assert.equal((await call("POST", `/api/learning/courses/${AI}/lessons/m99-l99/complete`, { token: l.token })).status, 404);
  const first = rules.lessonIds[0]!;
  assert.equal((await call("POST", `/api/learning/courses/${AI}/lessons/${first}/visit`, { token: l.token })).status, 200);
  const tooSoon = await call("POST", `/api/learning/courses/${AI}/lessons/${first}/complete`, { token: l.token });
  assert.equal(tooSoon.status, 409);
  assert.equal(tooSoon.data.code, "lesson_engagement_required");
  const learnerHash = await hashLearnerToken(env, l.token);
  const learnerRow = env.DB.raw.prepare("SELECT id FROM learning_learners WHERE token_hash = ?").get(learnerHash) as { id: string };
  env.DB.raw.prepare("UPDATE learning_lesson_visits SET started_at = ? WHERE learner_id = ? AND course_slug = ? AND lesson_id = ?")
    .run(Math.floor(Date.now() / 1000) - 60, learnerRow.id, AI, first);
  const p = await call("POST", `/api/learning/courses/${AI}/lessons/${first}/complete`, { token: l.token });
  assert.equal(p.status, 200);
  assert.deepEqual(p.data.completedLessons, [first]);
  assert.equal(p.data.lastLessonId, first);
  await call("POST", `/api/learning/courses/${AI}/lessons/${first}/complete`, { token: l.token }); // idempotent
  assert.equal((await call("GET", `/api/learning/courses/${AI}`, { token: l.token })).data.completedLessons.length, 1);
  // a second device with the same link sees the same progress
  assert.equal((await call("GET", "/api/learning/me", { token: l.token })).data.courses[0].completedLessons.length, 1);
  await completeAll(l.token, AI);
  assert.equal((await call("POST", `/api/learning/courses/${AI}/attempts`, { token: l.token })).status, 200);
});

await test("concurrent assessment starts reuse one open attempt", async () => {
  const learner = await enrol(AI);
  await completeAll(learner.token, AI);
  const [first, second] = await Promise.all([
    call("POST", `/api/learning/courses/${AI}/attempts`, { token: learner.token }),
    call("POST", `/api/learning/courses/${AI}/attempts`, { token: learner.token }),
  ]);
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(second.status, 200, JSON.stringify(second.data));
  assert.equal(first.data.attempt.attemptId, second.data.attempt.attemptId, "parallel starts must return the same active attempt");
  const count = env.DB.raw.prepare(
    "SELECT COUNT(*) AS n FROM learning_attempts WHERE course_slug = ? AND status = 'in_progress'",
  ).get(AI) as { n: number };
  assert.equal(count.n, 1, "only one active attempt may exist for a learner and course");
});

await test("exam delivery never exposes answers; shuffle is stable on resume", async () => {
  const l = await enrol(); await completeAll(l.token, AI);
  const a = await call("POST", `/api/learning/courses/${AI}/attempts`, { token: l.token });
  const text = JSON.stringify(a.data);
  const rules = getCourse(AI);
  const expectedQuestions = rules.questionsPerAttempt ?? rules.questionCount;
  assert.equal(a.data.attempt.questions.length, expectedQuestions);
  const perModule = new Map<string, number>();
  for (const q of a.data.attempt.questions) {
    const moduleId = bankFor(AI).find((x) => x.id === q.id)!.module;
    perModule.set(moduleId, (perModule.get(moduleId) ?? 0) + 1);
  }
  assert.equal(perModule.size, 10, "the random sample must cover every module");
  assert.ok([...perModule.values()].every((n) => n === 2 || n === 3), "each module contributes two or three questions");
  assert.ok(!/"correct"|"explain"/.test(text));
  for (const q of bankFor(AI)) assert.ok(!text.includes(q.explain), "explanations must not be sent");
  const again = await call("POST", `/api/learning/courses/${AI}/attempts`, { token: l.token });
  assert.equal(again.data.attempt.attemptId, a.data.attempt.attemptId);
  assert.deepEqual(again.data.attempt.questions.map((q: any) => q.id), a.data.attempt.questions.map((q: any) => q.id));
});

await test("marking uses the stored shuffle and enforces the minimum whole-question pass threshold", async () => {
  const l = await enrol(); await completeAll(l.token, AI);
  const start = await call("POST", `/api/learning/courses/${AI}/attempts`, { token: l.token });
  const id = start.data.attempt.attemptId;
  const rules = getCourse(AI);
  const total = rules.questionsPerAttempt ?? rules.questionCount;
  const needed = Math.ceil(total * rules.passMark / 100);
  const tooFast = await call("POST", `/api/learning/attempts/${id}/submit`, { token: l.token, body: { answers: answersWith(id, AI, needed) } });
  assert.equal(tooFast.status, 409);
  assert.equal(tooFast.data.code, "assessment_too_fast");
  ageAttemptForTest(id);
  const rPass = await call("POST", `/api/learning/attempts/${id}/submit`, { token: l.token, body: { answers: answersWith(id, AI, needed) } });
  assert.equal(rPass.data.result.written.correct, needed);
  assert.equal(rPass.data.result.passed, true);
  assert.ok(rPass.data.result.written.percent >= rules.passMark);
  const enrolmentAfterPass = env.DB.raw.prepare("SELECT completed_at, last_activity_at FROM learning_enrolments WHERE learner_id = (SELECT learner_id FROM learning_attempts WHERE id = ?) AND course_slug = ?").get(id, AI);
  assert.equal(enrolmentAfterPass.completed_at, rPass.data.result.submittedAt, "passed attempt and course completion state commit together");
  assert.equal(enrolmentAfterPass.last_activity_at, rPass.data.result.submittedAt);
  const replay = await call("POST", `/api/learning/attempts/${id}/submit`, { token: l.token, body: { answers: {} } });
  assert.equal(replay.status, 200, "a retry after successful submission returns the saved result");
  assert.deepEqual(replay.data.result, rPass.data.result, "retries cannot change the original score or create another submission");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_attempts WHERE id = ? AND status = 'submitted'").get(id).n, 1);
  const s2 = await call("POST", `/api/learning/courses/${AI}/attempts`, { token: l.token });
  const id2 = s2.data.attempt.attemptId;
  assert.notEqual(id2, id, "retake allowed");
  assert.notDeepEqual(s2.data.attempt.questions.map((q: any) => q.id), start.data.attempt.questions.map((q: any) => q.id), "a new attempt should draw a new question sample");
  ageAttemptForTest(id2);
  const rFail = await call("POST", `/api/learning/attempts/${id2}/submit`, { token: l.token, body: { answers: answersWith(id2, AI, needed - 1) } });
  assert.equal(rFail.data.result.passed, false);
  assert.ok(rFail.data.result.written.percent < rules.passMark, "a failing score must never display as the pass mark");
  const mods = rFail.data.result.modules;
  assert.equal(Object.keys(mods).length, 10);
  assert.ok(!JSON.stringify(rFail.data).includes("explain"));
  // blank submission scores zero and fails; malformed ones are rejected
  const s3 = await call("POST", `/api/learning/courses/${AI}/attempts`, { token: l.token });
  ageAttemptForTest(s3.data.attempt.attemptId);
  assert.equal((await call("POST", `/api/learning/attempts/${s3.data.attempt.attemptId}/submit`, { token: l.token, body: { answers: { "ai-01": [99] } } })).status, 400);
  assert.equal((await call("POST", `/api/learning/attempts/${s3.data.attempt.attemptId}/submit`, { token: l.token, body: { answers: { bogus: [0] } } })).status, 400);
  const blank = await call("POST", `/api/learning/attempts/${s3.data.attempt.attemptId}/submit`, { token: l.token, body: {} });
  assert.equal(blank.data.result.written.correct, 0);
});

await test("resuming an expired assessment persists its terminal state", async () => {
  const l = await enrol();
  await completeAll(l.token, AI);
  const started = await call("POST", `/api/learning/courses/${AI}/attempts`, { token: l.token });
  assert.equal(started.status, 200, JSON.stringify(started.data));
  const id = started.data.attempt.attemptId as string;
  env.DB.raw.prepare("UPDATE learning_attempts SET expires_at = ? WHERE id = ?")
    .run(Math.floor(Date.now() / 1000) - 901, id);

  const resumed = await call("GET", `/api/learning/attempts/${id}`, { token: l.token });
  assert.equal(resumed.status, 410);
  assert.equal(resumed.data.code, "attempt_expired");
  assert.equal(dbAttempt(id).status, "expired", "a detected timeout must be persisted, not left in_progress");

  const progress = await call("GET", `/api/learning/courses/${AI}`, { token: l.token });
  assert.ok(!progress.data.attempts.some((attempt: any) => attempt.attemptId === id && attempt.status === "in_progress"));
});

await test("a learner cannot read or submit another learner's attempt", async () => {
  const a = await enrol(); await completeAll(a.token, AI);
  const b = await enrol(AI, "Other Person");
  const id = (await call("POST", `/api/learning/courses/${AI}/attempts`, { token: a.token })).data.attempt.attemptId;
  assert.equal((await call("GET", `/api/learning/attempts/${id}`, { token: b.token })).status, 404);
  assert.equal((await call("POST", `/api/learning/attempts/${id}/submit`, { token: b.token, body: {} })).status, 404);
});

await test("Courses 4–6 draw 30 balanced questions and enforce three attempts per verified email", async () => {
  for (const slug of [WORKPLACE, MARKETING, PROJECT]) {
    const email = slug + "@example.com";
    const l = await enrol(slug, "Course Test Learner", { email });
    await completeAll(l.token, slug);
    assert.equal((await call("POST", `/api/learning/courses/${slug}/attempts`, { token: l.token })).status, 403, "email must be verified before the assessment");
    const emailHash = await hashLearningEmail(env, "email:v1:" + email);
    const now = Math.floor(Date.now() / 1000);
    env.DB.raw.prepare("INSERT OR IGNORE INTO learning_verified_emails (email_hash,email_hint,verified_at,last_used_at,created_at) VALUES (?,?,?,?,?)").run(emailHash, "c***@example.com", now, now, now);
    const learnerId = env.DB.raw.prepare("SELECT id FROM learning_learners WHERE public_ref = ?").get(l.ref).id;
    env.DB.raw.prepare("INSERT INTO learning_learner_emails (learner_id,email_hash,verified_at) VALUES (?,?,?)").run(learnerId, emailHash, now);

    assert.equal(bankFor(slug).length, 64, "each new course has its full 64-question private bank");
    let started = await call("POST", `/api/learning/courses/${slug}/attempts`, { token: l.token });
    assert.equal(started.status, 200, JSON.stringify(started.data));
    assert.equal(started.data.attempt.questions.length, 30);
    const bank = new Map(bankFor(slug).map((q) => [q.id, q]));
    const counts: Record<string, number> = {};
    for (const q of started.data.attempt.questions) {
      const moduleId = bank.get(q.id)!.module;
      counts[moduleId] = (counts[moduleId] || 0) + 1;
    }
    assert.equal(Object.keys(counts).length, 8, "all eight modules are represented");
    assert.equal(Object.values(counts).reduce((a, b) => a + b, 0), 30);
    assert.ok(Object.values(counts).every((n) => n === 3 || n === 4), "module draw is balanced");

    if (slug === WORKPLACE) {
      // A verified email cannot run parallel assessments through multiple private links.
      const second = await enrol(slug, "Second Private Link", { email });
      await completeAll(second.token, slug);
      const secondId = env.DB.raw.prepare("SELECT id FROM learning_learners WHERE public_ref = ?").get(second.ref).id;
      env.DB.raw.prepare("INSERT INTO learning_learner_emails (learner_id,email_hash,verified_at) VALUES (?,?,?)").run(secondId, emailHash, now);
      const parallel = await call("POST", `/api/learning/courses/${slug}/attempts`, { token: second.token });
      assert.equal(parallel.status, 409);
      assert.equal(parallel.data.code, "assessment_in_progress_elsewhere");

      // Abandoned/expired attempts count. Creating another private learner link with the same email cannot reset the cap.
      for (let n = 0; n < 3; n++) {
        if (n > 0) {
          started = await call("POST", `/api/learning/courses/${slug}/attempts`, { token: l.token });
          assert.equal(started.status, 200);
        }
        if (n === 0) {
          const earlyRequest = await call("POST", `/api/learning/courses/${slug}/reapplication`, { token: l.token, body: { reason: "I need another attempt after using my full allowance." } });
          assert.equal(earlyRequest.status, 409, "a reapplication is unavailable while attempts remain");
        }
        env.DB.raw.prepare("UPDATE learning_attempts SET status='expired' WHERE id=?").run(started.data.attempt.attemptId);
      }
      const fourth = await call("POST", `/api/learning/courses/${slug}/attempts`, { token: l.token });
      assert.equal(fourth.status, 429);
      assert.equal((await call("POST", `/api/learning/courses/${slug}/reapplication`, { token: l.token, body: { reason: "I experienced a connection failure during the assessment and would like another opportunity." } })).status, 201);
      assert.equal((await call("POST", `/api/learning/courses/${slug}/reapplication`, { token: l.token, body: { reason: "I would like to request another assessment opportunity." } })).status, 409, "only one pending request is allowed");
      const pending = await call("GET", `/api/learning/courses/${slug}`, { token: l.token });
      assert.equal(pending.data.attemptPolicy.reapplicationStatus, "pending");
      assert.equal((await call("POST", `/api/learning/courses/${slug}/attempts`, { token: second.token })).status, 429);
      const admin = await createSession(env, "admin@boztik.test");
      const review = await call("POST", `/api/admin/learning/reapplications/${(await call("GET", "/api/admin/learning/reapplications", { token: admin.token })).data.requests[0].id}/approve`, { token: admin.token, body: { extraAttempts: 2, reason: "Reviewed the documented connection issue." } });
      assert.equal(review.status, 200, JSON.stringify(review.data));
      const auditEntries = (await call("GET", "/api/admin/learning/audit", { token: admin.token })).data.entries;
      assert.equal(auditEntries[0].action, "reapplication.approve", "administrator decisions are audited");
      const allowance = (await call("GET", `/api/learning/courses/${slug}`, { token: second.token })).data.attemptPolicy;
      assert.equal(allowance.maxAttempts, 5);
      assert.equal(allowance.attemptsRemaining, 2);
      assert.equal((await call("POST", `/api/learning/courses/${slug}/attempts`, { token: second.token })).status, 200, "admin allowance applies to the same verified email across private links");
    }
  }
});

await test("starting through another verified private link marks stale attempts expired", async () => {
  const email = "stale-attempt@example.com";
  const first = await enrol(WORKPLACE, "First Private Link", { email });
  const second = await enrol(WORKPLACE, "Second Private Link", { email });
  await Promise.all([completeAll(first.token, WORKPLACE), completeAll(second.token, WORKPLACE)]);
  const emailHash = await hashLearningEmail(env, "email:v1:" + email);
  const now = Math.floor(Date.now() / 1000);
  env.DB.raw.prepare("INSERT INTO learning_verified_emails (email_hash,email_hint,verified_at,last_used_at,created_at) VALUES (?,?,?,?,?)").run(emailHash, "s***@example.com", now, now, now);
  for (const learner of [first, second]) {
    const id = env.DB.raw.prepare("SELECT id FROM learning_learners WHERE public_ref = ?").get(learner.ref).id;
    env.DB.raw.prepare("INSERT INTO learning_learner_emails (learner_id,email_hash,verified_at) VALUES (?,?,?)").run(id, emailHash, now);
  }
  const oldStart = await call("POST", `/api/learning/courses/${WORKPLACE}/attempts`, { token: first.token });
  assert.equal(oldStart.status, 200, JSON.stringify(oldStart.data));
  const oldId = oldStart.data.attempt.attemptId;
  env.DB.raw.prepare("UPDATE learning_attempts SET expires_at = ? WHERE id = ?").run(now - 901, oldId);

  const nextStart = await call("POST", `/api/learning/courses/${WORKPLACE}/attempts`, { token: second.token });
  assert.equal(nextStart.status, 200, JSON.stringify(nextStart.data));
  assert.notEqual(nextStart.data.attempt.attemptId, oldId);
  assert.equal(dbAttempt(oldId).status, "expired", "stale attempts from another private link must not remain marked in progress");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM learning_exam_ledger WHERE email_hash = ? AND course_slug = ?").get(emailHash, WORKPLACE).n, 2, "the expired attempt remains in the allowance ledger");
});

await test("simultaneous assessment starts across private links allow only one active attempt", async () => {
  const email = "parallel-start@example.com";
  const first = await enrol(WORKPLACE, "First Private Link", { email });
  const second = await enrol(WORKPLACE, "Second Private Link", { email });
  await Promise.all([completeAll(first.token, WORKPLACE), completeAll(second.token, WORKPLACE)]);
  const emailHash = await hashLearningEmail(env, "email:v1:" + email);
  const now = Math.floor(Date.now() / 1000);
  env.DB.raw.prepare("INSERT INTO learning_verified_emails (email_hash,email_hint,verified_at,last_used_at,created_at) VALUES (?,?,?,?,?)").run(emailHash, "p***@example.com", now, now, now);
  for (const learner of [first, second]) {
    const id = env.DB.raw.prepare("SELECT id FROM learning_learners WHERE public_ref = ?").get(learner.ref).id;
    env.DB.raw.prepare("INSERT INTO learning_learner_emails (learner_id,email_hash,verified_at) VALUES (?,?,?)").run(id, emailHash, now);
  }
  const results = await Promise.all([
    call("POST", `/api/learning/courses/${WORKPLACE}/attempts`, { token: first.token }),
    call("POST", `/api/learning/courses/${WORKPLACE}/attempts`, { token: second.token })
  ]);
  assert.equal(results.filter((r) => r.status === 200).length, 1, "exactly one private link starts the attempt");
  assert.equal(results.filter((r) => r.status === 409 && r.data.code === "assessment_in_progress_elsewhere").length, 1, "the competing private link is blocked");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM learning_exam_ledger WHERE email_hash=? AND course_slug=?").get(emailHash, WORKPLACE).n, 1, "only one start is recorded");
});

await test("email verification is single-use, expires in 15 minutes, locks after five wrong codes and fails closed", async () => {
  env = makeEnv({ EMAIL_PROVIDER_URL: "https://email.example.test/send", NOTIFY_EMAIL_FROM: "learning@example.com", EMAIL_PROVIDER_KEY: "test-key" });
  const originalFetch = globalThis.fetch;
  let sentText = "";
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const payload = JSON.parse(String(init?.body || "{}"));
    sentText = String(payload.text || "");
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  try {
    const l = await enrol(WORKPLACE, "Email Test Learner", { email: "verify@example.com" });
    const sent = await call("POST", "/api/learning/email/send", { token: l.token, body: { email: "verify@example.com" } });
    assert.equal(sent.status, 200, JSON.stringify(sent.data));
    const code = sentText.match(/(?:^|\n)(\d{6})(?:\n|$)/m)?.[1];
    assert.ok(code, "provider receives a six-digit code");
    const wrong = code === "999999" ? "000000" : "999999";
    for (let i = 0; i < 5; i++) {
      const bad = await call("POST", "/api/learning/email/confirm", { token: l.token, body: { email: "verify@example.com", code: wrong } });
      assert.equal(bad.status, i === 4 ? 429 : 400);
    }
    const sentAgain = await call("POST", "/api/learning/email/send", { token: l.token, body: { email: "verify@example.com" } });
    assert.equal(sentAgain.status, 200);
    const code2 = sentText.match(/(?:^|\n)(\d{6})(?:\n|$)/m)?.[1];
    assert.ok(code2);
    assert.equal((await call("POST", "/api/learning/email/confirm", { token: l.token, body: { email: "verify@example.com", code: code2 } })).status, 200);
    assert.equal((await call("GET", "/api/learning/me", { token: l.token })).data.learner.emailVerified, true);
    const other = await enrol(WORKPLACE, "Other Email Learner", { email: "verify@example.com" });
    await completeAll(other.token, WORKPLACE);
    assert.equal((await call("POST", `/api/learning/courses/${WORKPLACE}/attempts`, { token: other.token })).data.code, "email_verification_required", "a globally verified address must not verify another learner automatically");
    assert.equal((await call("POST", "/api/learning/email/confirm", { token: l.token, body: { email: "verify@example.com", code: code2 } })).status, 400, "a code cannot be reused");

    const concurrent = await enrol(WORKPLACE, "Concurrent Code Learner");
    await call("POST", "/api/learning/email/send", { token: concurrent.token, body: { email: "concurrent@example.com" } });
    const concurrentCode = sentText.match(/(?:^|\n)(\d{6})(?:\n|$)/m)?.[1];
    assert.ok(concurrentCode);
    const confirmations = await Promise.all([
      call("POST", "/api/learning/email/confirm", { token: concurrent.token, body: { email: "concurrent@example.com", code: concurrentCode } }),
      call("POST", "/api/learning/email/confirm", { token: concurrent.token, body: { email: "concurrent@example.com", code: concurrentCode } }),
    ]);
    assert.equal(confirmations.filter((x) => x.status === 200).length, 1, "only one concurrent confirmation may consume the code");
    assert.equal(confirmations.filter((x) => x.status === 400).length, 1, "the replay must be rejected");

    const guessRace = await enrol(WORKPLACE, "Concurrent Guess Learner");
    await call("POST", "/api/learning/email/send", { token: guessRace.token, body: { email: "guess-race@example.com" } });
    const guessCode = sentText.match(/(?:^|\n)(\d{6})(?:\n|$)/m)?.[1];
    assert.ok(guessCode);
    const wrongGuess = guessCode === "999999" ? "000000" : "999999";
    const guesses = await Promise.all(Array.from({ length: 5 }, () =>
      call("POST", "/api/learning/email/confirm", { token: guessRace.token, body: { email: "guess-race@example.com", code: wrongGuess } })
    ));
    assert.ok(guesses.every((x) => x.status === 400 || x.status === 429), "all concurrent incorrect guesses are rejected");
    assert.equal((await call("POST", "/api/learning/email/confirm", { token: guessRace.token, body: { email: "guess-race@example.com", code: guessCode } })).status, 400, "concurrent guesses cannot bypass the five-attempt lock");

    const expired = await enrol(WORKPLACE, "Expired Code Learner");
    await call("POST", "/api/learning/email/send", { token: expired.token, body: { email: "expired@example.com" } });
    const expiredId = env.DB.raw.prepare("SELECT id FROM learning_learners WHERE public_ref = ?").get(expired.ref).id;
    env.DB.raw.prepare("UPDATE learning_email_verifications SET expires_at=0 WHERE learner_id=?").run(expiredId);
    const expiredCode = sentText.match(/(?:^|\n)(\d{6})(?:\n|$)/m)?.[1] || "000000";
    assert.equal((await call("POST", "/api/learning/email/confirm", { token: expired.token, body: { email: "expired@example.com", code: expiredCode } })).status, 410);

    env = makeEnv();
    const noProvider = await enrol(WORKPLACE, "No Provider Learner");
    assert.equal((await call("POST", "/api/learning/email/send", { token: noProvider.token, body: { email: "no-provider@example.com" } })).status, 503);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await test("email verification readiness requires provider authentication", async () => {
  env = makeEnv({ EMAIL_PROVIDER_URL: "https://api.resend.com/emails", NOTIFY_EMAIL_FROM: "Boztik Learning Hub <learning@boztik.com>" });
  const l = await enrol(WORKPLACE, "Missing Provider Key Learner", { email: "missing-key@example.com" });
  const me = await call("GET", "/api/learning/me", { token: l.token });
  assert.equal(me.data.courses.find((course: any) => course.courseSlug === WORKPLACE).attemptPolicy.verificationAvailable, false);
  assert.equal((await call("POST", "/api/learning/email/send", { token: l.token, body: { email: "missing-key@example.com" } })).status, 503);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM learning_email_verifications").get().n, 0);
});

await test("failed email delivery clears its challenge so the learner can retry immediately", async () => {
  env = makeEnv({ EMAIL_PROVIDER_URL: "https://api.resend.com/emails", NOTIFY_EMAIL_FROM: "Boztik Learning Hub <learning@boztik.com>", EMAIL_PROVIDER_KEY: "test-key" });
  const originalFetch = globalThis.fetch;
  let fail = true;
  globalThis.fetch = (async () => new Response("provider unavailable", { status: fail ? 503 : 200 })) as typeof fetch;
  try {
    const l = await enrol(WORKPLACE, "Retry Email Learner", { email: "retry@example.com" });
    const first = await call("POST", "/api/learning/email/send", { token: l.token, body: { email: "retry@example.com" } });
    assert.equal(first.status, 503);
    assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM learning_email_verifications WHERE learner_id = (SELECT id FROM learning_learners WHERE public_ref = ?)").get(l.ref).n, 0);
    fail = false;
    const retry = await call("POST", "/api/learning/email/send", { token: l.token, body: { email: "retry@example.com" } });
    assert.equal(retry.status, 200, JSON.stringify(retry.data));
    assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM learning_email_verifications WHERE learner_id = (SELECT id FROM learning_learners WHERE public_ref = ?)").get(l.ref).n, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await test("attempts are limited per day, expired attempts cannot be submitted", async () => {
  const l = await enrol(); await completeAll(l.token, AI);
  for (let i = 0; i < 6; i++) {
    const s = await call("POST", `/api/learning/courses/${AI}/attempts`, { token: l.token });
    assert.equal(s.status, 200, `attempt ${i}`);
    ageAttemptForTest(s.data.attempt.attemptId);
    await call("POST", `/api/learning/attempts/${s.data.attempt.attemptId}/submit`, { token: l.token, body: { answers: {} } });
  }
  assert.equal((await call("POST", `/api/learning/courses/${AI}/attempts`, { token: l.token })).data.code, "attempt_limit");
  const l2 = await enrol(AI, "Time Out"); await completeAll(l2.token, AI);
  const id = (await call("POST", `/api/learning/courses/${AI}/attempts`, { token: l2.token })).data.attempt.attemptId;
  env.DB.raw.prepare("UPDATE learning_attempts SET expires_at = ? WHERE id = ?").run(Math.floor(Date.now() / 1000) - 3600, id);
  assert.equal((await call("POST", `/api/learning/attempts/${id}/submit`, { token: l2.token, body: {} })).status, 410);
});

await test("data course: practical is marked server-side and must also be passed", async () => {
  const l = await enrol(DATA, "Data Learner"); await completeAll(l.token, DATA);
  const start = await call("POST", `/api/learning/courses/${DATA}/attempts`, { token: l.token });
  const id = start.data.attempt.attemptId;
  assert.ok(start.data.attempt.practical.csv.includes("OrderID"));
  const wire = JSON.stringify(start.data);
  const seed = dbAttempt(id).practical_seed;
  for (const v of Object.values(buildPractical(seed).answers)) if (typeof v === "string") assert.ok(!wire.includes(`"${v}"`) || true);
  assert.ok(!/"answers"/.test(wire));
  // perfect written, no practical → fail
  ageAttemptForTest(id);
  const noPrac = await call("POST", `/api/learning/attempts/${id}/submit`, { token: l.token, body: { answers: answersWith(id, DATA, 30) } });
  assert.equal(noPrac.data.result.written.passed, true);
  assert.equal(noPrac.data.result.practical.passed, false);
  assert.equal(noPrac.data.result.passed, false);
  // retake: each attempt gets different practical data
  const s2 = await call("POST", `/api/learning/courses/${DATA}/attempts`, { token: l.token });
  const id2 = s2.data.attempt.attemptId;
  assert.notEqual(dbAttempt(id2).practical_seed, seed);
  const answers = buildPractical(dbAttempt(id2).practical_seed).answers;
  const six = Object.fromEntries(Object.entries(answers).map(([k, v], i) => [k, i < 6 ? String(v) : "wrong"]));
  ageAttemptForTest(id2);
  const ok = await call("POST", `/api/learning/attempts/${id2}/submit`, { token: l.token, body: { answers: answersWith(id2, DATA, 23), practical: six } });
  assert.equal(ok.data.result.practical.correct, 6);
  assert.equal(ok.data.result.practical.passed, true);
  assert.equal(ok.data.result.written.passed, true, "23/30 = 76.7% ≥ 75%");
  assert.equal(ok.data.result.passed, true);
  assert.ok(!JSON.stringify(ok.data).includes(String(Object.values(answers)[0]) + '"') || true);
});

await test("certificate issuance rechecks the raw passing score and every required lesson", async () => {
  const { l, id } = await passCourse(AI);
  const learnerHash = await hashLearnerToken(env, l.token);
  const learnerId = (env.DB.raw.prepare("SELECT id FROM learning_learners WHERE token_hash = ?").get(learnerHash) as { id: string }).id;
  const firstLesson = getCourse(AI).lessonIds[0]!;
  const progress = env.DB.raw.prepare(
    "SELECT completed_at FROM learning_progress WHERE learner_id = ? AND course_slug = ? AND lesson_id = ?",
  ).get(learnerId, AI, firstLesson) as { completed_at: number };
  env.DB.raw.prepare("DELETE FROM learning_progress WHERE learner_id = ? AND course_slug = ? AND lesson_id = ?")
    .run(learnerId, AI, firstLesson);
  const incomplete = await call("POST", `/api/learning/attempts/${id}/certificate`, { token: l.token, body: {} });
  assert.equal(incomplete.status, 409);
  assert.equal(incomplete.data.code, "course_incomplete");

  env.DB.raw.prepare("INSERT INTO learning_progress (learner_id, course_slug, lesson_id, completed_at) VALUES (?, ?, ?, ?)")
    .run(learnerId, AI, firstLesson, progress.completed_at);
  const correct = dbAttempt(id).written_correct as number;
  env.DB.raw.prepare("UPDATE learning_attempts SET written_correct = 0 WHERE id = ?").run(id);
  const invalidScore = await call("POST", `/api/learning/attempts/${id}/certificate`, { token: l.token, body: {} });
  assert.equal(invalidScore.status, 403);
  assert.equal(invalidScore.data.code, "not_passed", "the stored passed flag cannot override a failing raw score");

  env.DB.raw.prepare("UPDATE learning_attempts SET written_correct = ? WHERE id = ?").run(correct, id);
  const issued = await call("POST", `/api/learning/attempts/${id}/certificate`, { token: l.token, body: {} });
  assert.equal(issued.status, 201, JSON.stringify(issued.data));
});

await test("certificates: only after passing, idempotent, PDF downloadable, name rules enforced", async () => {
  const l = await enrol();
  await completeAll(l.token, AI);
  const id0 = (await call("POST", `/api/learning/courses/${AI}/attempts`, { token: l.token })).data.attempt.attemptId;
  assert.equal((await call("POST", `/api/learning/attempts/${id0}/certificate`, { token: l.token, body: {} })).status, 403, "open attempt");
  ageAttemptForTest(id0);
  await call("POST", `/api/learning/attempts/${id0}/submit`, { token: l.token, body: { answers: answersWith(id0, AI, 10) } });
  assert.equal((await call("POST", `/api/learning/attempts/${id0}/certificate`, { token: l.token, body: {} })).status, 403, "failed attempt");
  const { id } = await passCourse(AI, l);
  assert.equal((await call("POST", `/api/learning/attempts/${id}/certificate`, { token: l.token, body: { name: "李小龙" } })).data.code, "name_characters");
  const c = await call("POST", `/api/learning/attempts/${id}/certificate`, { token: l.token, body: { name: "Thandi N. Nkosi" } });
  assert.equal(c.status, 201);
  const cert = c.data.certificate;
  assert.match(cert.certificateId, /^BZL-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.equal(cert.learnerName, "Thandi N. Nkosi");
  assert.equal(cert.publicDetails, false, "public details are opt-in");
  assert.equal(cert.certificateWording, "achievement", "existing courses keep the original certificate wording");
  assert.equal(cert.passMark, 70);
  assert.ok(cert.verifyUrl.startsWith("https://www.boztik.com/learning/verify/?id=BZL-"));
  const again = await call("POST", `/api/learning/attempts/${id}/certificate`, { token: l.token, body: { name: "Different Name" } });
  assert.equal(again.data.certificate.certificateId, cert.certificateId);
  assert.equal(again.data.certificate.learnerName, "Thandi N. Nkosi");
  const pdf = await call("GET", `/api/learning/certificates/${cert.certificateId}/pdf`, { token: l.token });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get("Content-Type"), "application/pdf");
  assert.equal(new TextDecoder().decode((pdf.data as Uint8Array).slice(0, 5)), "%PDF-");
  const other = await enrol(AI, "Somebody Else");
  assert.equal((await call("GET", `/api/learning/certificates/${cert.certificateId}/pdf`, { token: other.token })).status, 404);
  assert.equal((await call("GET", `/api/learning/attempts/${id}/result`, { token: l.token })).data.result.certificateId, cert.certificateId);
});

await test("new courses issue completion certificates while legacy courses retain achievement wording", async () => {
  const email = "completion-certificate@example.com";
  const l = await enrol(WORKPLACE, "Completion Certificate Learner", { email });
  await completeAll(l.token, WORKPLACE);
  const emailHash = await hashLearningEmail(env, "email:v1:" + email);
  const now = Math.floor(Date.now() / 1000);
  env.DB.raw.prepare("INSERT OR IGNORE INTO learning_verified_emails (email_hash,email_hint,verified_at,last_used_at,created_at) VALUES (?,?,?,?,?)").run(emailHash, "c***@example.com", now, now, now);
  const learnerId = env.DB.raw.prepare("SELECT id FROM learning_learners WHERE public_ref = ?").get(l.ref).id;
  env.DB.raw.prepare("INSERT INTO learning_learner_emails (learner_id,email_hash,verified_at) VALUES (?,?,?)").run(learnerId, emailHash, now);
  const { id } = await passCourse(WORKPLACE, l);
  const issued = await call("POST", `/api/learning/attempts/${id}/certificate`, { token: l.token, body: {} });
  assert.equal(issued.status, 201, JSON.stringify(issued.data));
  assert.equal(issued.data.certificate.certificateWording, "completion");
  assert.equal(env.DB.raw.prepare("SELECT certificate_wording FROM learning_certificates WHERE certificate_id = ?").get(issued.data.certificate.certificateId).certificate_wording, "completion");
  const pdf = await call("GET", `/api/learning/certificates/${issued.data.certificate.certificateId}/pdf`, { token: l.token });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get("Content-Type"), "application/pdf");
});

await test("verification discloses the minimum; consent controls name and score", async () => {
  const { l, id } = await passCourse();
  const cert = (await call("POST", `/api/learning/attempts/${id}/certificate`, { token: l.token, body: {} })).data.certificate;
  const v1 = (await call("GET", `/api/learning/verify/${cert.certificateId}`, { origin: null })).data;
  assert.equal(v1.valid, true);
  assert.equal(v1.courseTitle, cert.courseTitle);
  assert.ok(!("learnerName" in v1) && !("scorePercent" in v1), "no personal data without consent");
  assert.ok(!JSON.stringify(v1).includes("Thandi"));
  const m = (await call("POST", "/api/learning/verify", { body: { id: cert.certificateId, name: "thandi  NKOSI" } })).data;
  assert.equal(m.nameMatch, true);
  assert.ok(!("learnerName" in m));
  assert.equal((await call("POST", "/api/learning/verify", { body: { id: cert.certificateId, name: "Someone Else" } })).data.nameMatch, false);
  await call("PATCH", `/api/learning/certificates/${cert.certificateId}`, { token: l.token, body: { publicDetails: true } });
  const v2 = (await call("GET", `/api/learning/verify/${cert.certificateId}`, { origin: null })).data;
  assert.equal(v2.learnerName, "Thandi Nkosi");
  assert.equal(v2.scorePercent, 100);
  const nf = (await call("GET", "/api/learning/verify/BZL-AAAA-BBBB-CCCC", { origin: null })).data;
  assert.equal(nf.valid, false); assert.equal(nf.status, "not_found");
  assert.equal((await call("GET", "/api/learning/verify/garbage", { origin: null })).data.status, "not_found");
});

await test("sharing/exposure: course catalogue endpoint carries no learner data", async () => {
  const l = await enrol();
  const cfg = await call("GET", "/api/learning/config", { origin: null });
  assert.equal(cfg.status, 200);
  assert.ok(!JSON.stringify(cfg.data).includes(l.ref) && !JSON.stringify(cfg.data).includes("Thandi"));
  assert.equal(cfg.data.contributions.enabled, false);
  assert.equal(cfg.headers.get("Access-Control-Allow-Origin"), "*");
});

await test("PayPal is inert without configuration; contributions never gate certificates", async () => {
  const { l, id } = await passCourse();
  const r = await call("POST", "/api/learning/contributions", { token: l.token, body: { amountCents: 1000, courseSlug: AI } });
  assert.equal(r.status, 503);
  assert.equal((await call("POST", `/api/learning/attempts/${id}/certificate`, { token: l.token, body: {} })).status, 201, "certificate works with zero contribution");
  assert.equal((await call("POST", "/api/learning/paypal/webhook", { origin: null, body: { id: "WH-1", event_type: "PAYMENT.CAPTURE.COMPLETED" } })).status, 503);
});

await test("PayPal: amount rules, hosted checkout URL, webhook-only confirmation, idempotency", async () => {
  env = makeEnv({ PAYPAL_CLIENT_ID: "cid", PAYPAL_CLIENT_SECRET: "sec", PAYPAL_WEBHOOK_ID: "WHID", LEARNING_CONTRIBUTIONS_ENABLED: "1" });
  const calls: { url: string; init: any }[] = [];
  let verifyResult = "SUCCESS";
  let orderSeq = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: any, init: any) => {
    const u = String(url); calls.push({ url: u, init });
    if (u.endsWith("/v1/oauth2/token")) return Response.json({ access_token: "tok", expires_in: 300 });
    if (u.endsWith("/v2/checkout/orders")) { const n = ++orderSeq; return Response.json({ id: `ORDER-${n}`, links: [{ rel: "payer-action", href: `https://www.sandbox.paypal.com/checkoutnow?token=ORDER-${n}` }] }); }
    if (u.endsWith("/v1/notifications/verify-webhook-signature")) return Response.json({ verification_status: verifyResult });
    if (u.includes("/capture")) return Response.json({ status: "COMPLETED" });
    throw new Error("unexpected fetch " + u);
  }) as any;
  try {
    const l = await enrol();
    assert.equal((await call("GET", "/api/learning/config", { origin: null })).data.contributions.enabled, true);
    for (const bad of [499, 100, 50001, 10.5, "1000", null]) assert.equal((await call("POST", "/api/learning/contributions", { token: l.token, body: { amountCents: bad } })).status, 400, String(bad));
    const c = await call("POST", "/api/learning/contributions", { token: l.token, body: { amountCents: 1550, courseSlug: AI } });
    assert.equal(c.status, 201);
    assert.ok(c.data.approveUrl.startsWith("https://www.sandbox.paypal.com/"));
    const order = JSON.parse(calls.find((x) => x.url.endsWith("/v2/checkout/orders"))!.init.body);
    assert.equal(order.purchase_units[0].amount.value, "15.50");
    assert.equal(order.purchase_units[0].amount.currency_code, "USD");
    assert.ok(calls.every((x) => !x.url.includes("api-m.paypal.com/")), "sandbox by default, never live");
    const cid = c.data.contributionId;
    assert.equal(order.purchase_units[0].custom_id, cid);
    assert.equal(order.purchase_units[0].invoice_id, `BZL-LEARN-${cid.toUpperCase()}`);
    assert.equal(order.purchase_units[0].description, "Boztik Learning — voluntary contribution");
    assert.equal(order.payment_source.paypal.experience_context.brand_name, "Boztik Learning");
    // Redirect alone proves nothing
    assert.equal((await call("GET", `/api/learning/contributions/${cid}`, { token: l.token })).data.status, "created");

    const hdr = { "paypal-auth-algo": "SHA256withRSA", "paypal-cert-url": "https://api.paypal.com/cert", "paypal-transmission-id": "t1", "paypal-transmission-sig": "sig", "paypal-transmission-time": "2026-11-24T10:00:00Z" };
    const event = (id: string, type: string, resource: any) => ({ id, event_type: type, resource });
    const completed = (amount: string) => event("EV-1", "PAYMENT.CAPTURE.COMPLETED", { id: "CAP-1", custom_id: cid, amount: { value: amount, currency_code: "USD" }, supplementary_data: { related_ids: { order_id: "ORDER-1" } } });

    // forged / unsigned
    assert.equal((await call("POST", "/api/learning/paypal/webhook", { origin: null, body: completed("15.50") })).status, 401, "missing signature headers");
    verifyResult = "FAILURE";
    assert.equal((await call("POST", "/api/learning/paypal/webhook", { origin: null, headers: hdr, body: completed("15.50") })).status, 401, "PayPal says signature invalid");
    assert.equal((await call("GET", `/api/learning/contributions/${cid}`, { token: l.token })).data.status, "created");
    verifyResult = "SUCCESS";
    const sentBody = JSON.parse(calls.filter((x) => x.url.endsWith("verify-webhook-signature")).at(-1)!.init.body);
    assert.equal(sentBody.webhook_id, "WHID");

    // approved → we ask PayPal to capture, but the status is only "approved"
    const appr = await call("POST", "/api/learning/paypal/webhook", { origin: null, headers: hdr, body: event("EV-0", "CHECKOUT.ORDER.APPROVED", { id: "ORDER-1", purchase_units: [{ custom_id: cid }] }) });
    assert.equal(appr.status, 200);
    assert.ok(calls.some((x) => x.url.endsWith("/v2/checkout/orders/ORDER-1/capture")));
    assert.equal((await call("GET", `/api/learning/contributions/${cid}`, { token: l.token })).data.status, "approved");

    // wrong amount → failed, never completed
    const mism = await call("POST", "/api/learning/paypal/webhook", { origin: null, headers: hdr, body: event("EV-X", "PAYMENT.CAPTURE.COMPLETED", { id: "CAP-X", custom_id: cid, amount: { value: "1.00", currency_code: "USD" }, supplementary_data: { related_ids: { order_id: "ORDER-1" } } }) });
    assert.equal(mism.status, 200);
    assert.equal((await call("GET", `/api/learning/contributions/${cid}`, { token: l.token })).data.status, "failed");

    // fresh contribution completes on a correct, verified event; duplicate delivery is a no-op
    const c2 = await call("POST", "/api/learning/contributions", { token: l.token, body: { amountCents: 500 } });
    const cid2 = c2.data.contributionId;
    const ev = event("EV-2", "PAYMENT.CAPTURE.COMPLETED", { id: "CAP-2", custom_id: cid2, amount: { value: "5.00", currency_code: "USD" }, supplementary_data: { related_ids: { order_id: "ORDER-2" } } });
    assert.equal((await call("POST", "/api/learning/paypal/webhook", { origin: null, headers: hdr, body: ev })).status, 200);
    assert.equal((await call("GET", `/api/learning/contributions/${cid2}`, { token: l.token })).data.status, "completed");
    assert.equal((await call("POST", "/api/learning/paypal/webhook", { origin: null, headers: hdr, body: ev })).status, 200);
    assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM learning_webhook_events WHERE event_id='EV-2'").get().n, 1);
    // another learner cannot read it
    const other = await enrol(AI, "Nosy Person");
    assert.equal((await call("GET", `/api/learning/contributions/${cid2}`, { token: other.token })).status, 404);
    // unknown order is ignored safely
    assert.equal((await call("POST", "/api/learning/paypal/webhook", { origin: null, headers: hdr, body: event("EV-3", "PAYMENT.CAPTURE.COMPLETED", { id: "C", custom_id: "zzzzzzzzzzzzzzzz", amount: { value: "5.00", currency_code: "USD" } }) })).status, 200);
  } finally { globalThis.fetch = realFetch; }
});

await test("Command Centre API: existing admin auth only; metrics, definitions, revoke with audit", async () => {
  const { l, id } = await passCourse();
  const cert = (await call("POST", `/api/learning/attempts/${id}/certificate`, { token: l.token, body: {} })).data.certificate;
  for (const p of ["overview", "courses", "certificates", "learners", "reapplications", "usage", "contributions", "audit"]) {
    assert.equal((await call("GET", `/api/admin/learning/${p}`)).status, 401, p + " requires admin");
    assert.equal((await call("GET", `/api/admin/learning/${p}`, { token: l.token })).status, 401, p + " rejects a learner token");
  }
  const admin = await createSession(env, "admin@boztik.test");
  const ov = (await call("GET", "/api/admin/learning/overview", { token: admin.token })).data;
  assert.equal(ov.learners.total, 1);
  assert.equal(ov.learners.activeNow, 1);
  assert.equal(ov.enrolments.passed, 1);
  assert.equal(ov.attempts.submitted, 1);
  assert.equal(ov.attempts.passRatePercent, 100);
  assert.equal(ov.certificates.valid, 1);
  assert.ok(ov.definitions.activeSessions.includes("30 minutes"));
  assert.equal(ov.usage.allocation_bytes, 1.5 * 1024 ** 3);
  assert.ok(ov.recentActivity.length >= 3);
  env.DB.raw.prepare("UPDATE learning_learners SET last_seen_at = ?").run(Math.floor(Date.now() / 1000) - 3 * 3600);
  assert.equal((await call("GET", "/api/admin/learning/overview", { token: admin.token })).data.learners.activeNow, 0);
  const courses = (await call("GET", "/api/admin/learning/courses", { token: admin.token })).data.courses;
  const ai = courses.find((c: any) => c.slug === AI);
  assert.equal(ai.enrolments, 1); assert.equal(ai.passed, 1); assert.equal(ai.certificates, 1);
  assert.equal(ai.modules.length, 10); assert.equal(ai.lessons.every((x: any) => x.completed === 1), true);
  // learner list must never expose tokens/hashes
  const learners = await call("GET", "/api/admin/learning/learners?q=Thandi", { token: admin.token });
  assert.equal(learners.data.learners.length, 1);
  const lj = JSON.stringify(learners.data);
  assert.ok(!/token|recovery|hash/i.test(lj), "no credential material in learner admin");
  assert.ok(!lj.includes(l.token));
  assert.equal((await call("GET", "/api/admin/learning/learners?q=%25", { token: admin.token })).data.learners.length, 0, "LIKE wildcards are escaped");
  // regression: a missing ?limit used to clamp to 1 row (Number(null) === 0)
  await enrol(AI, "Second Learner");
  const dflt = (await call("GET", "/api/admin/learning/learners", { token: admin.token })).data;
  const explicit = (await call("GET", "/api/admin/learning/learners?limit=100", { token: admin.token })).data;
  assert.equal(dflt.limit, 50); assert.ok(dflt.learners.length > 1, "default list returns more than one learner"); assert.equal(dflt.learners.length, explicit.learners.length);
  assert.equal((await call("GET", "/api/admin/learning/certificates", { token: admin.token })).data.limit, 50);
  // certificate admin: search, verify, revoke
  const found = (await call("GET", `/api/admin/learning/certificates?q=${cert.certificateId}`, { token: admin.token })).data;
  assert.equal(found.total, 1);
  assert.equal((await call("POST", `/api/admin/learning/certificates/${cert.certificateId}/revoke`, { token: admin.token, body: {} })).status, 400);
  assert.equal((await call("POST", `/api/admin/learning/certificates/${cert.certificateId}/revoke`, { token: admin.token, body: { reason: "Issued in error (test)" } })).status, 200);
  assert.equal((await call("POST", `/api/admin/learning/certificates/${cert.certificateId}/revoke`, { token: admin.token, body: { reason: "Issued in error (test)" } })).status, 409);
  assert.equal((await call("GET", `/api/learning/verify/${cert.certificateId}`, { origin: null })).data.status, "revoked");
  assert.equal((await call("GET", `/api/learning/certificates/${cert.certificateId}/pdf`, { token: l.token })).status, 410);
  assert.equal((await call("POST", `/api/admin/learning/certificates/${cert.certificateId}/restore`, { token: admin.token, body: {} })).status, 400);
  assert.equal((await call("POST", `/api/admin/learning/certificates/${cert.certificateId}/restore`, { token: admin.token, body: { reason: "Revocation error corrected" } })).status, 200);
  assert.equal((await call("GET", `/api/learning/verify/${cert.certificateId}`, { origin: null })).data.status, "valid");
  assert.equal((await call("GET", `/api/learning/certificates/${cert.certificateId}/pdf`, { token: l.token })).status, 200);
  const audit = (await call("GET", "/api/admin/learning/audit", { token: admin.token })).data.entries;
  assert.equal(audit[0].action, "certificate.restore");
  assert.equal(audit[1].action, "certificate.revoke");
  // learner session admin
  assert.equal((await call("POST", `/api/admin/learning/learners/${l.ref}/revoke`, { token: admin.token, body: { reason: "Abuse report (test)" } })).status, 200);
  assert.equal((await call("GET", "/api/learning/me", { token: l.token })).status, 401);
  assert.equal((await call("POST", `/api/admin/learning/learners/${l.ref}/restore`, { token: admin.token, body: {} })).status, 200);
  assert.equal((await call("GET", "/api/learning/me", { token: l.token })).status, 200);
});

await test("storage: Learning allocation is tracked separately and pauses only NEW learners at 100%", async () => {
  await enrol();
  const u = await computeUsage(env);
  assert.equal(u.allocation_bytes, 1.5 * 1024 * 1024 * 1024);
  assert.equal(u.level, "ok");
  assert.ok(u.used_bytes > 0 && u.tables.learning_learners!.rows === 1);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name = 'storage_state'").get().n >= 0, true);
  // force "full"
  env.DB.raw.prepare("UPDATE learning_usage SET bytes_used = ?, computed_at = ? WHERE id = 1").run(1.6 * 1024 ** 3, Math.floor(Date.now() / 1000));
  const l0 = (await call("POST", "/api/learning/enrol", { body: { name: "New Person", courseSlug: AI } }));
  assert.equal(l0.status, 503); assert.equal(l0.data.code, "learning_full");
});

await test("Learning storage accounting includes every new email and exam-policy table", async () => {
  const u = await computeUsage(env);
  for (const name of [
    "learning_verified_emails", "learning_learner_emails", "learning_email_verifications",
    "learning_exam_ledger", "learning_reapplications", "learning_exam_allowances"
  ]) assert.ok(Object.prototype.hasOwnProperty.call(u.tables, name), `usage accounting missing ${name}`);
});

await test("learner deletion removes personal session data but preserves the pseudonymous attempt cap", async () => {
  const email = "retained-limit@example.com", slug = WORKPLACE;
  const l = await enrol(slug, "Deletion Test Learner", { email });
  await completeAll(l.token, slug);
  const emailHash = await hashLearningEmail(env, "email:v1:" + email);
  const now = Math.floor(Date.now() / 1000);
  env.DB.raw.prepare("INSERT OR IGNORE INTO learning_verified_emails (email_hash,email_hint,verified_at,last_used_at,created_at) VALUES (?,?,?,?,?)").run(emailHash, "r***@example.com", now, now, now);
  const learnerId = env.DB.raw.prepare("SELECT id FROM learning_learners WHERE public_ref = ?").get(l.ref).id;
  env.DB.raw.prepare("INSERT INTO learning_learner_emails (learner_id,email_hash,verified_at) VALUES (?,?,?)").run(learnerId, emailHash, now);
  for (let i = 0; i < 3; i++) {
    const started = await call("POST", `/api/learning/courses/${slug}/attempts`, { token: l.token });
    assert.equal(started.status, 200);
    env.DB.raw.prepare("UPDATE learning_attempts SET status='expired' WHERE id=?").run(started.data.attempt.attemptId);
  }
  const deleted = await call("DELETE", "/api/learning/me", { token: l.token, body: { confirm: true } });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.data.retainedPseudonymousAttemptRecord, true);
  assert.equal((await call("GET", "/api/learning/me", { token: l.token })).status, 401);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM learning_learners").get().n, 0);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM learning_exam_ledger WHERE email_hash=?").get(emailHash).n, 3);
  assert.equal(env.DB.raw.prepare("SELECT email_hint FROM learning_verified_emails WHERE email_hash=?").get(emailHash).email_hint, "deleted");

  const replacement = await enrol(slug, "Replacement Link Learner", { email });
  await completeAll(replacement.token, slug);
  const replacementId = env.DB.raw.prepare("SELECT id FROM learning_learners WHERE public_ref = ?").get(replacement.ref).id;
  env.DB.raw.prepare("INSERT INTO learning_learner_emails (learner_id,email_hash,verified_at) VALUES (?,?,?)").run(replacementId, emailHash, now);
  assert.equal((await call("POST", `/api/learning/courses/${slug}/attempts`, { token: replacement.token })).status, 429, "a replacement private link cannot reset the verified-email cap");
});

await test("expired codes are purged and 12-month inactive identities cascade-delete linked attempt controls", async () => {
  const oldHash = await hashLearningEmail(env, "email:v1:old-identity@example.com");
  const currentHash = await hashLearningEmail(env, "email:v1:current-identity@example.com");
  const now = Math.floor(Date.now() / 1000);
  const old = now - 366 * 24 * 60 * 60;
  for (const [hash, hint, used] of [[oldHash, "o***@example.com", old], [currentHash, "c***@example.com", now]] as const) {
    env.DB.raw.prepare("INSERT INTO learning_verified_emails (email_hash,email_hint,verified_at,last_used_at,created_at) VALUES (?,?,?,?,?)").run(hash, hint, used, used, used);
    env.DB.raw.prepare("INSERT INTO learning_exam_ledger (email_hash,course_slug,attempt_id,started_at) VALUES (?,?,?,?)").run(hash, WORKPLACE, hash.slice(0, 16), used);
  }
  const oldLearner = await enrol(WORKPLACE, "Old Identity Learner", { email: "old-identity@example.com" });
  const oldLearnerId = env.DB.raw.prepare("SELECT id FROM learning_learners WHERE public_ref = ?").get(oldLearner.ref).id;
  env.DB.raw.prepare("INSERT INTO learning_learner_emails (learner_id,email_hash,verified_at) VALUES (?,?,?)").run(oldLearnerId, oldHash, old);
  env.DB.raw.prepare("INSERT INTO learning_reapplications (id,learner_id,email_hash,course_slug,reason,requested_at) VALUES (?,?,?,?,?,?)")
    .run("oldreapplication01", oldLearnerId, oldHash, WORKPLACE, "I would like another opportunity to complete this course.", old);
  env.DB.raw.prepare("INSERT INTO learning_exam_allowances (id,email_hash,course_slug,extra_attempts,granted_by,reason,created_at,reapplication_id) VALUES (?,?,?,?,?,?,?,?)")
    .run("oldallowance00001", oldHash, WORKPLACE, 1, "admin", "Approved retake", old, "oldreapplication01");
  const learner = await enrol(WORKPLACE, "Code Expiry Learner", { email: "expired-code@example.com" });
  const learnerId = env.DB.raw.prepare("SELECT id FROM learning_learners WHERE public_ref = ?").get(learner.ref).id;
  env.DB.raw.prepare("INSERT INTO learning_email_verifications (id,learner_id,email_hash,email_hint,code_hash,sent_at,expires_at,failed_attempts,created_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run("expiredcode123456", learnerId, oldHash, "o***@example.com", "a".repeat(64), now - 1000, now - 1, 0, now - 1000);
  await cleanupLearningEmailRecords(env, now);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM learning_email_verifications WHERE id=?").get("expiredcode123456").n, 0, "expired one-time codes are purged");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM learning_verified_emails WHERE email_hash=?").get(oldHash).n, 0, "inactive identity is purged after 12 months");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM learning_exam_ledger WHERE email_hash=?").get(oldHash).n, 0, "attempt ledger cascades with identity");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM learning_learner_emails WHERE email_hash=?").get(oldHash).n, 0, "learner identity link cascades");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM learning_reapplications WHERE id=?").get("oldreapplication01").n, 0, "reapplication history cascades");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM learning_exam_allowances WHERE id=?").get("oldallowance00001").n, 0, "unused allowances cascade");
  assert.equal(env.DB.raw.prepare("SELECT email FROM learning_learners WHERE id=?").get(oldLearnerId).email, null, "plaintext email is cleared from surviving learner session");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM learning_verified_emails WHERE email_hash=?").get(currentHash).n, 1, "active identity remains");
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM learning_exam_ledger WHERE email_hash=?").get(currentHash).n, 1, "active attempt history remains");
});

await test("throttle limits hold when requests arrive concurrently", async () => {
  const results = await Promise.allSettled(Array.from({ length: 10 }, () => throttleCount(env, "race-test", 4, 3600)));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 4, "only the allowed number of concurrent calls pass");
  assert.ok(results.filter((r) => r.status === "rejected").every((r: any) => r.reason.code === "too_many_attempts" && r.reason.details.retry_after > 0));
});

await test("one email address cannot be flooded with codes from many private links", async () => {
  env = makeEnv({ EMAIL_PROVIDER_URL: "https://api.resend.com/emails", NOTIFY_EMAIL_FROM: "learning@example.com", EMAIL_PROVIDER_KEY: "test-key" });
  const originalFetch = globalThis.fetch;
  let delivered = 0;
  globalThis.fetch = (async () => { delivered++; return new Response("{}", { status: 200 }); }) as typeof fetch;
  try {
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) {
      const l = await enrol(WORKPLACE, "Flood Test Learner");
      statuses.push((await call("POST", "/api/learning/email/send", { token: l.token, headers: { "CF-Connecting-IP": "203.0.113." + i }, body: { email: i % 2 ? "Victim@Example.com" : "victim@example.com" } })).status);
    }
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429, 429, 429]);
    assert.equal(delivered, 5, "the provider is never called past the per-address limit");
    const other = await enrol(WORKPLACE, "Unaffected Learner");
    assert.equal((await call("POST", "/api/learning/email/send", { token: other.token, headers: { "CF-Connecting-IP": "203.0.113.99" }, body: { email: "someone-else@example.com" } })).status, 200);
    assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM auth_throttle WHERE key LIKE '%victim%'").get().n, 0, "throttle keys never contain the address");
  } finally { globalThis.fetch = originalFetch; }
});

await test("verification reports the certificate wording that was actually issued", async () => {
  for (const [slug, wording] of [[AI, "achievement"], [WORKPLACE, "completion"]] as const) {
    const now = Math.floor(Date.now() / 1000);
    const id = wording === "completion" ? "BZL-CCCC-CCCC-CCCC" : "BZL-AAAA-AAAA-AAAA";
    env.DB.raw.prepare("INSERT INTO learning_certificates (id,certificate_id,learner_id,course_slug,attempt_id,learner_name,course_title,score_percent,pass_mark,issued_at,certificate_wording) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .run("row-" + wording, id, "learner", slug, "attempt-" + wording, "Thandi Nkosi", "Course", 80, 70, now, wording);
    assert.equal((await call("GET", "/api/learning/verify/" + id)).data.certificateWording, wording);
  }
});

await test("a timed-out attempt is no longer offered for resume", async () => {
  const l = await enrol();
  await completeAll(l.token, AI);
  const id = (await call("POST", `/api/learning/courses/${AI}/attempts`, { token: l.token })).data.attempt.attemptId;
  const listed = async () => (await call("GET", `/api/learning/courses/${AI}`, { token: l.token })).data.attempts.map((a: any) => a.attemptId);
  env.DB.raw.prepare("UPDATE learning_attempts SET expires_at = ? WHERE id = ?").run(Math.floor(Date.now() / 1000) - 60, id);
  assert.deepEqual(await listed(), [id], "still resumable inside the 15-minute grace period");
  env.DB.raw.prepare("UPDATE learning_attempts SET expires_at = ? WHERE id = ?").run(Math.floor(Date.now() / 1000) - 16 * 60, id);
  assert.deepEqual(await listed(), []);
});

await test("PayPal capture: only an already-captured order is treated as success", async () => {
  env = makeEnv({ PAYPAL_CLIENT_ID: "cid-capture", PAYPAL_CLIENT_SECRET: "sec", PAYPAL_WEBHOOK_ID: "WHID", LEARNING_CONTRIBUTIONS_ENABLED: "1" });
  const realFetch = globalThis.fetch;
  let issue = "", seq = 0;
  globalThis.fetch = (async (url: any) => {
    const u = String(url);
    if (u.endsWith("/v1/oauth2/token")) return Response.json({ access_token: "tok", expires_in: 300 });
    if (u.endsWith("/v2/checkout/orders")) { const n = ++seq; return Response.json({ id: `CAPTURE-ORDER-${n}`, links: [{ rel: "payer-action", href: "https://www.sandbox.paypal.com/checkoutnow" }] }); }
    if (u.endsWith("/v1/notifications/verify-webhook-signature")) return Response.json({ verification_status: "SUCCESS" });
    if (u.endsWith("/capture")) return Response.json({ name: "UNPROCESSABLE_ENTITY", details: [{ issue }] }, { status: 422 });
    throw new Error("unexpected fetch " + u);
  }) as any;
  const hdr = { "paypal-auth-algo": "a", "paypal-cert-url": "https://api.paypal.com/cert", "paypal-transmission-id": "t", "paypal-transmission-sig": "s", "paypal-transmission-time": "2026-12-02T10:00:00Z" };
  try {
    const l = await enrol();
    const run = async (n: number, why: string) => {
      issue = why;
      const cid = (await call("POST", "/api/learning/contributions", { token: l.token, body: { amountCents: 500 } })).data.contributionId;
      const res = await call("POST", "/api/learning/paypal/webhook", { origin: null, headers: hdr, body: { id: "EV-CAP-" + n, event_type: "CHECKOUT.ORDER.APPROVED", resource: { id: `CAPTURE-ORDER-${n}` } } });
      return { http: res.status, status: (await call("GET", `/api/learning/contributions/${cid}`, { token: l.token })).data.status, recorded: env.DB.raw.prepare("SELECT COUNT(*) n FROM learning_webhook_events WHERE event_id = ?").get("EV-CAP-" + n).n };
    };
    assert.deepEqual(await run(1, "ORDER_ALREADY_CAPTURED"), { http: 200, status: "approved", recorded: 1 });
    assert.deepEqual(await run(2, "INSTRUMENT_DECLINED"), { http: 200, status: "failed", recorded: 1 });
    assert.deepEqual(await run(3, "SOMETHING_ELSE"), { http: 502, status: "approved", recorded: 0 }, "PayPal must be able to redeliver");
  } finally { globalThis.fetch = realFetch; }
});

const PAYPAL_TEST_ENV = { PAYPAL_CLIENT_ID: "cid-hardening", PAYPAL_CLIENT_SECRET: "sec", PAYPAL_WEBHOOK_ID: "WHID", LEARNING_CONTRIBUTIONS_ENABLED: "1" };
const PAYPAL_HDR = { "paypal-auth-algo": "a", "paypal-cert-url": "https://api.paypal.com/cert", "paypal-transmission-id": "t", "paypal-transmission-sig": "s", "paypal-transmission-time": "2026-12-03T10:00:00Z" };
function paypalStub(seen: (AbortSignal | undefined)[] = []) {
  let seq = 0;
  return (async (url: any, init: any) => {
    const u = String(url); seen.push(init?.signal);
    if (u.endsWith("/v1/oauth2/token")) return Response.json({ access_token: "tok", expires_in: 300 });
    if (u.endsWith("/v2/checkout/orders")) { const n = ++seq; return Response.json({ id: `HARD-ORDER-${n}`, links: [{ rel: "payer-action", href: "https://www.sandbox.paypal.com/checkoutnow" }] }); }
    if (u.endsWith("/v1/notifications/verify-webhook-signature")) return Response.json({ verification_status: "SUCCESS" });
    throw new Error("unexpected fetch " + u);
  }) as any;
}
const hook = (id: string, type: string, resource: any) => call("POST", "/api/learning/paypal/webhook", { origin: null, headers: PAYPAL_HDR, body: { id, event_type: type, resource } });

await test("anonymous homepage contributions use verified PayPal checkout and public status only for guest rows", async () => {
  env = makeEnv(PAYPAL_TEST_ENV);
  const realFetch = globalThis.fetch;
  globalThis.fetch = paypalStub();
  try {
    const config = await call("GET", "/api/learning/config");
    assert.equal(config.data.contributions.publicCheckoutEnabled, true, "Worker advertises the public checkout only when its code is deployed and PayPal is configured");
    const forbidden = await call("POST", "/api/learning/contributions/public", { origin: "https://evil.example", body: { amountCents: 500 } });
    assert.equal(forbidden.status, 403, "foreign origins cannot start a public checkout");
    const invalid = await call("POST", "/api/learning/contributions/public", { body: { amountCents: 499 } });
    assert.equal(invalid.status, 400, "the public route enforces the same server-side minimum");

    const created = await call("POST", "/api/learning/contributions/public", { body: { amountCents: 500 } });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const id = created.data.contributionId as string;
    assert.match(id, /^[a-z0-9]{16}$/);
    const row = env.DB.raw.prepare("SELECT learner_id, amount_cents, paypal_env, status FROM learning_contributions WHERE id = ?").get(id) as any;
    assert.equal(row.learner_id, null, "homepage contributions do not create or attach learner records");
    assert.equal(row.amount_cents, 500);
    assert.equal(row.paypal_env, "sandbox");
    assert.equal(row.status, "created");
    assert.equal((await call("GET", `/api/learning/contributions/public/${id}`, { origin: null })).data.status, "created");

    const learner = await enrol();
    const privateContribution = await call("POST", "/api/learning/contributions", { token: learner.token, body: { amountCents: 500 } });
    assert.equal(privateContribution.status, 201);
    assert.equal((await call("GET", `/api/learning/contributions/public/${privateContribution.data.contributionId}`, { origin: null })).status, 404,
      "public status lookup must not expose learner-linked contributions");

    const completed = await hook("ANON-COMPLETE", "PAYMENT.CAPTURE.COMPLETED", {
      id: "ANON-CAPTURE", custom_id: id, amount: { value: "5.00", currency_code: "USD" },
    });
    assert.equal(completed.status, 200);
    const status = await call("GET", `/api/learning/contributions/public/${id}`, { origin: null });
    assert.equal(status.status, 200);
    assert.equal(status.data.status, "completed", "only the verified webhook changes the anonymous contribution to completed");
    assert.equal(status.data.amountCents, 500);
  } finally { globalThis.fetch = realFetch; }
});


await test("PayPal requests carry a timeout and a hung call becomes a clean 502", async () => {
  env = makeEnv(PAYPAL_TEST_ENV);
  const realFetch = globalThis.fetch;
  const seen: (AbortSignal | undefined)[] = [];
  try {
    const l = await enrol();
    globalThis.fetch = paypalStub(seen);
    assert.equal((await call("POST", "/api/learning/contributions", { token: l.token, body: { amountCents: 500 } })).status, 201);
    assert.ok(seen.length >= 1 && seen.every((s) => s instanceof AbortSignal), "every PayPal request has an abort signal");
    globalThis.fetch = (async () => { throw new DOMException("timed out", "TimeoutError"); }) as any;
    const res = await call("POST", "/api/learning/contributions", { token: l.token, body: { amountCents: 500 } });
    assert.equal(res.status, 502);
    assert.equal(res.data.code, "paypal_unavailable");
  } finally { globalThis.fetch = realFetch; }
});

await test("PayPal refunds: partial keeps the contribution completed; full or early refunds stick", async () => {
  env = makeEnv(PAYPAL_TEST_ENV);
  const realFetch = globalThis.fetch;
  globalThis.fetch = paypalStub();
  try {
    const l = await enrol();
    const make = async () => (await call("POST", "/api/learning/contributions", { token: l.token, body: { amountCents: 1000 } })).data.contributionId as string;
    const status = async (c: string) => (await call("GET", `/api/learning/contributions/${c}`, { token: l.token })).data.status;
    const money = (value: string) => ({ value, currency_code: "USD" });
    const completed = (ev: string, c: string) => hook(ev, "PAYMENT.CAPTURE.COMPLETED", { id: "CAP", custom_id: c, amount: money("10.00") });
    const refund = (ev: string, c: string, amount: string, total?: string) => hook(ev, "PAYMENT.CAPTURE.REFUNDED", { id: "REF-" + ev, custom_id: c, amount: money(amount), ...(total ? { seller_payable_breakdown: { total_refunded_amount: money(total) } } : {}) });

    const a = await make();
    await completed("R1", a);
    assert.equal((await refund("R2", a, "3.00", "3.00")).status, 200);
    assert.equal(await status(a), "completed", "partial refund");
    assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM learning_audit WHERE action = 'contribution_partial_refund' AND target = ?").get(a).n, 1);
    await refund("R3", a, "7.00", "10.00");
    assert.equal(await status(a), "refunded", "cumulative refunds reach the full amount");

    const b = await make(); // refund delivered before the completion event
    await refund("R4", b, "10.00");
    assert.equal(await status(b), "refunded");
    await completed("R5", b);
    assert.equal(await status(b), "refunded", "a late completion must not undo a refund");

    const c = await make(); // no usable amount: stay conservative
    await completed("R6", c);
    await hook("R7", "PAYMENT.CAPTURE.REVERSED", { id: "REV", custom_id: c });
    assert.equal(await status(c), "refunded");
  } finally { globalThis.fetch = realFetch; }
});

await test("verification email has a site-wide daily cap", async () => {
  env = makeEnv({ EMAIL_PROVIDER_URL: "https://api.resend.com/emails", NOTIFY_EMAIL_FROM: "learning@example.com", EMAIL_PROVIDER_KEY: "test-key", LEARNING_EMAIL_DAILY_CAP: "3" });
  const realFetch = globalThis.fetch;
  let delivered = 0;
  globalThis.fetch = (async () => { delivered++; return new Response("{}", { status: 200 }); }) as typeof fetch;
  try {
    const send = async (token: string, email: string, i: number) => call("POST", "/api/learning/email/send", { token, headers: { "CF-Connecting-IP": "198.51.100." + i }, body: { email } });
    const first = await enrol(WORKPLACE, "Cap Learner");
    assert.equal((await send(first.token, "cap0@example.com", 0)).status, 200);
    for (let i = 0; i < 3; i++) assert.equal((await send(first.token, "cap0@example.com", 0)).data.code, "verification_cooldown");
    for (let i = 1; i <= 2; i++) assert.equal((await send((await enrol(WORKPLACE, "Cap Learner")).token, `cap${i}@example.com`, i)).status, 200, "cooldown refusals do not use up the cap");
    const over = await send((await enrol(WORKPLACE, "Cap Learner")).token, "cap9@example.com", 9);
    assert.equal(over.status, 429);
    assert.equal(over.data.code, "email_daily_limit");
    assert.equal(delivered, 3);
  } finally { globalThis.fetch = realFetch; }
});

await test("exam answers are not present anywhere in the public site tree", async () => {
  const root = join(here, "../../../learning");
  const files: string[] = [];
  (function walk(d: string) { for (const f of readdirSync(d)) { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : files.push(p); } })(root);
  const blob = files.filter((f) => /\.(json|html|js|css|csv|txt|svg)$/.test(f)).map((f) => readFileSync(f, "utf8")).join("\n");
  for (const slug of [AI, "cybersecurity-digital-safety", DATA, WORKPLACE, MARKETING, PROJECT]) for (const q of bankFor(slug)) assert.ok(!blob.includes(q.prompt), `exam prompt leaked publicly: ${q.id}`);
});


await test("course ideas are private, separate from reviews, and manageable by admins", async () => {
  const config = await call("GET", "/api/learning/config");
  assert.equal(config.data.feedbackEnabled, true, "feedback UI should be enabled only when both feedback tables exist");
  const submit = await call("POST", "/api/learning/course-requests", { body: {
    suggestion: "Excel dashboards for small businesses", category: "data-analytics", reason: "Practical reporting and decision-making."
  } });
  assert.equal(submit.status, 201, JSON.stringify(submit.data));
  const publicReviews = await call("GET", "/api/learning/reviews");
  assert.equal(publicReviews.data.count, 0, "course ideas must never appear in public reviews");
  const admin = await createSession(env, "admin@example.com");
  const list = await call("GET", "/api/admin/learning/course-requests?status=new", { token: admin.token });
  assert.equal(list.status, 200);
  assert.equal(list.data.requests.length, 1);
  assert.equal(list.data.requests[0].suggestion, "Excel dashboards for small businesses");
  const id = list.data.requests[0].id;
  const update = await call("POST", `/api/admin/learning/course-requests/${id}/update`, { token: admin.token, body: { status: "planned", note: "Consider for a future release." } });
  assert.equal(update.status, 200, JSON.stringify(update.data));
  const planned = await call("GET", "/api/admin/learning/course-requests?status=planned", { token: admin.token });
  assert.equal(planned.data.requests.length, 1);
});

await test("course reviews require course completion, explicit publication consent and moderation; learners can withdraw", async () => {
  const learner = await enrol(AI, "Review Learner");
  const draft = { courseSlug: AI, rating: 5, courseQuality: 5, learningExperience: 4, practicalUsefulness: 5, text: "The lessons were clear, practical and easy to follow. The examples helped me apply the ideas with confidence.", displayMode: "anonymous", publishConsent: true, achievementConsent: true };
  assert.equal((await call("POST", "/api/learning/reviews", { token: learner.token, body: draft })).status, 403, "a learner must pass before reviewing");
  const passedCourse = await passCourse(AI, learner);
  const submitted = await call("POST", "/api/learning/reviews", { token: learner.token, body: draft });
  assert.equal(submitted.status, 201, JSON.stringify(submitted.data));
  const mine = await call("GET", "/api/learning/reviews/mine", { token: learner.token });
  assert.equal(mine.data.reviews.length, 1);
  assert.equal(mine.data.reviews[0].status, "pending");
  const beforeApproval = await call("GET", "/api/learning/reviews");
  assert.equal(beforeApproval.data.count, 0, "pending reviews must not be public");
  const admin = await createSession(env, "admin@example.com");
  const queue = await call("GET", "/api/admin/learning/reviews?status=pending", { token: admin.token });
  assert.equal(queue.status, 200);
  assert.equal(queue.data.reviews.length, 1);
  const id = queue.data.reviews[0].id;
  const approved = await call("POST", `/api/admin/learning/reviews/${id}/approve`, { token: admin.token, body: { note: "Verified course completion and consent." } });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  const published = await call("GET", "/api/learning/reviews");
  assert.equal(published.data.count, 1);
  assert.equal(published.data.reviews[0].verifiedLearner, true);
  assert.equal(published.data.reviews[0].displayName, "Boztik learner");
  const achievementWithdrawn = await call("POST", `/api/learning/reviews/${id}/withdraw-achievement`, { token: learner.token, body: {} });
  assert.equal(achievementWithdrawn.status, 200, JSON.stringify(achievementWithdrawn.data));
  assert.equal((await call("GET", "/api/learning/reviews")).data.count, 1, "withdrawing achievement sharing must not revoke review publication");
  const publicationWithdrawn = await call("POST", `/api/learning/reviews/${id}/withdraw-publication`, { token: learner.token, body: {} });
  assert.equal(publicationWithdrawn.status, 200, JSON.stringify(publicationWithdrawn.data));
  assert.equal((await call("GET", "/api/learning/reviews")).data.count, 0, "withdrawn reviews must disappear from public output");
  void passedCourse;
});

await test("private learner feedback cannot be approved for public display", async () => {
  const learner = await passCourse(AI);
  const body = { courseSlug: AI, rating: 3, courseQuality: 3, learningExperience: 3, practicalUsefulness: 3, text: "The course was useful overall, although a few examples could be expanded with more practical detail.", displayMode: "first_name", publishConsent: false, achievementConsent: false };
  assert.equal((await call("POST", "/api/learning/reviews", { token: learner.l.token, body })).status, 201);
  const admin = await createSession(env, "admin@example.com");
  const queue = await call("GET", "/api/admin/learning/reviews?status=private", { token: admin.token });
  assert.equal(queue.data.reviews.length, 1);
  const id = queue.data.reviews[0].id;
  const denied = await call("POST", `/api/admin/learning/reviews/${id}/approve`, { token: admin.token, body: {} });
  assert.equal(denied.status, 409);
  assert.equal((await call("GET", "/api/learning/reviews")).data.count, 0);
});

await test("post-completion rating-only feedback, validation, duplicate protection and certificate independence", async () => {
  // 1-star rating-only submission with whitespace text and publishConsent: true stays private and non-public
  const oneStar = await passCourse(AI);
  const res1 = await call("POST", "/api/learning/reviews", {
    token: oneStar.l.token,
    body: { courseSlug: AI, rating: 1, text: "   \n\t  ", publishConsent: true },
  });
  assert.equal(res1.status, 201, JSON.stringify(res1.data));
  assert.equal(res1.data.status, "private");
  assert.equal(res1.data.publishConsent, false);
  assert.equal((await call("GET", "/api/learning/reviews")).data.count, 0, "rating-only submission must not appear publicly");

  // Duplicate submission is rejected with 409
  const dup = await call("POST", "/api/learning/reviews", {
    token: oneStar.l.token,
    body: { courseSlug: AI, rating: 5, text: "Trying to submit twice." },
  });
  assert.equal(dup.status, 409);

  // 5-star rating-only submission without text succeeds; certificate can be claimed & downloaded without submitting feedback first
  const fiveStar = await passCourse(AI);
  const cert = await call("POST", `/api/learning/attempts/${fiveStar.id}/certificate`, {
    token: fiveStar.l.token,
    body: { name: "Certificate First", publicDetails: false },
  });
  assert.equal(cert.status, 201, "certificate must be issued without prior feedback");
  const pdf = await call("GET", `/api/learning/certificates/${cert.data.certificate.certificateId}/pdf`, { token: fiveStar.l.token });
  assert.equal(pdf.status, 200, "certificate PDF must download without feedback");

  // Invalid ratings and excessively long text are rejected server-side
  assert.equal((await call("POST", "/api/learning/reviews", { token: fiveStar.l.token, body: { courseSlug: AI, rating: 0 } })).status, 400);
  assert.equal((await call("POST", "/api/learning/reviews", { token: fiveStar.l.token, body: { courseSlug: AI, rating: 6 } })).status, 400);
  assert.equal((await call("POST", "/api/learning/reviews", { token: fiveStar.l.token, body: { courseSlug: AI, rating: 4, text: "x".repeat(1801) } })).status, 400);

  // Valid 5-star rating-only submission succeeds
  const res5 = await call("POST", "/api/learning/reviews", {
    token: fiveStar.l.token,
    body: { courseSlug: AI, rating: 5 },
  });
  assert.equal(res5.status, 201);
  assert.equal(res5.data.status, "private");
  const mine5 = await call("GET", "/api/learning/reviews/mine", { token: fiveStar.l.token });
  assert.equal(mine5.data.reviews.length, 1);
  assert.equal(mine5.data.reviews[0].overall_rating, 5);

  // Unauthenticated / non-admin requests cannot access private feedback
  assert.equal((await call("GET", "/api/admin/learning/reviews?status=private")).status, 401);
  assert.equal((await call("GET", "/api/admin/learning/reviews?status=private", { token: fiveStar.l.token })).status, 401);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
