// Boztik Learning Premium: broad progress integrity hardening regression tests.
// Real handlers/helpers, real migrations on SQLite, in-memory R2. No network, no PayPal.
//   npx tsx scripts/learning-premium-progress-integrity-test.mts
import assert from "node:assert/strict";
import worker from "../src/index.ts";
import { sessionTokenHash } from "../src/lib/auth.ts";
import { PREMIUM_COURSES } from "../src/learning/premium/catalogue.ts";
import { PREMIUM_MIGRATIONS } from "../src/learning/premium/database-readiness.ts";
import { putPremiumObject } from "../src/learning/premium/content.ts";
import { assertPremiumCourseComplete, beginPremiumLessonVisit, completePremiumLesson, premiumCourseProgress, premiumLessonProgress, submitPremiumLessonCheck } from "../src/learning/premium/progress.ts";
import { SqliteD1 } from "./lib/sqlite-d1.mts";

const ORIGIN = "https://www.boztik.com";
const SALT = "progress-integrity-salt";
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

const makeCourse = (slug: string, versionTag = "v1") => ({
  slug, title: `Fixture ${versionTag}`, subtitle: "s", level: "Intermediate", estimatedHours: "10 hours", outcomes: ["a", "b", "c"], prerequisites: "none",
  modules: [
    {
      id: "m01", title: "Module one", summary: "Summary one", objectives: ["o1", "o2"],
      lessons: [
        {
          id: "m01-l01", title: "Lesson one", minutes: 15,
          blocks: [
            { type: "p", text: `Lesson one body ${versionTag}.` },
            { type: "check", id: "check-1", kind: "single", prompt: "Pick right", options: ["Wrong", "Right"], correct: [1], explain: "Second is right." },
            { type: "exercise", title: "Task", intro: "Do it", tasks: ["Step 1"], reflection: "Done?" },
          ],
        },
        {
          id: "m01-l02", title: "Lesson two", minutes: 15,
          blocks: [
            { type: "p", text: `Lesson two body ${versionTag}.` },
            { type: "check", id: "check-1", kind: "single", prompt: "Pick right", options: ["Wrong", "Right"], correct: [1], explain: "Second is right." },
          ],
        },
      ],
    },
  ],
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
  const learnerId = "learner-progress-1";
  const learnerToken = "learner-session-token-1";
  const learnerHash = await sessionTokenHash(learnerToken, SALT);
  db.raw.prepare("INSERT INTO learning_learners(id,public_ref,token_hash,recovery_hash,name,email,created_at,last_seen_at) VALUES(?,?,?,?,?,?,?,?)")
    .run(learnerId, "LRN-PROG1", learnerHash, "recovery-hash-1", "Test Learner", "learner@example.test", now, now);
  db.raw.prepare("INSERT INTO learning_entitlements(id,learner_id,course_slug,source,status,granted_at,updated_at) VALUES(?,?,?,?,?,?,?)")
    .run("ent-prog-1", learnerId, COURSE, "manual", "active", now, now);

  async function publishCourse(versionTag: string) {
    const course = makeCourse(COURSE, versionTag);
    const bytes = new TextEncoder().encode(JSON.stringify(course));
    const { sha256 } = await putPremiumObject(env, COURSE, "course", bytes, "application/json", "admin@example.test");
    return { course, sha256 };
  }

  return { env, db, learnerId, learnerToken, publishCourse };
}

async function expectHttpError(fn: () => Promise<unknown>, status: number, code: string) {
  await assert.rejects(fn, (err: any) => err?.status === status && err?.code === code, `Expected ${status} ${code}`);
}

const { env, db, learnerId, publishCourse } = await setup();
const v1 = await publishCourse("v1");
const t0 = Math.floor(Date.now() / 1000);

// 1. Invalid lesson ID and check ID.
await expectHttpError(() => beginPremiumLessonVisit(env, learnerId, COURSE, "no-such-lesson", v1.sha256, v1.course), 404, "lesson_not_found");
await expectHttpError(() => submitPremiumLessonCheck(env, learnerId, COURSE, "m01-l01", "no-such-check", [1]), 404, "check_not_found");
await expectHttpError(() => completePremiumLesson(env, learnerId, COURSE, "no-such-lesson", true), 404, "lesson_not_found");

// 2. Begin visit; cannot complete before engagement period or without checks.
await beginPremiumLessonVisit(env, learnerId, COURSE, "m01-l01", v1.sha256, v1.course);
await expectHttpError(() => completePremiumLesson(env, learnerId, COURSE, "m01-l01", true), 409, "lesson_engagement_required");

// 3. Corrupted visit timestamps: zero, negative, future, non-integer.
for (const badTs of [0, -100, t0 + 99999, "not-a-timestamp"]) {
  db.raw.prepare("UPDATE learning_premium_lesson_visits SET started_at = ? WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?")
    .run(badTs as any, learnerId, COURSE, v1.sha256, "m01-l01");
  const lp = await premiumLessonProgress(env, learnerId, COURSE, v1.course, v1.sha256, "m01-l01");
  assert.equal(lp.progress.lessons[0]!.visitStartedAt, null, `Invalid visit timestamp ${String(badTs)} must be hidden`);
  await expectHttpError(() => completePremiumLesson(env, learnerId, COURSE, "m01-l01", true), 409, "lesson_engagement_required");
  // Refreshing the lesson repairs the corrupted visit timestamp.
  await beginPremiumLessonVisit(env, learnerId, COURSE, "m01-l01", v1.sha256, v1.course);
  const repaired = db.raw.prepare("SELECT started_at FROM learning_premium_lesson_visits WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?")
    .get(learnerId, COURSE, v1.sha256, "m01-l01") as { started_at: number };
  assert.ok(typeof repaired.started_at === "number" && repaired.started_at >= t0, `Expected repaired timestamp for ${String(badTs)}`);
}

// 4. Backdate valid visit past 90s engagement threshold; still blocked without check.
db.raw.prepare("UPDATE learning_premium_lesson_visits SET started_at = ? WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?")
  .run(t0 - 120, learnerId, COURSE, v1.sha256, "m01-l01");
await expectHttpError(() => completePremiumLesson(env, learnerId, COURSE, "m01-l01", true), 409, "lesson_checks_required");

// 5. Out-of-sequence completion is blocked.
await expectHttpError(() => completePremiumLesson(env, learnerId, COURSE, "m01-l02", false), 409, "previous_lesson_required");

// 6. Corrupted check timestamp and stray check_id do not count.
db.raw.prepare("INSERT INTO learning_premium_lesson_checks (learner_id, course_slug, course_sha256, lesson_id, check_id, completed_at) VALUES (?, ?, ?, ?, ?, ?)")
  .run(learnerId, COURSE, v1.sha256, "m01-l01", "check-1", 0);
db.raw.prepare("INSERT INTO learning_premium_lesson_checks (learner_id, course_slug, course_sha256, lesson_id, check_id, completed_at) VALUES (?, ?, ?, ?, ?, ?)")
  .run(learnerId, COURSE, v1.sha256, "m01-l01", "stray-check", t0 - 10);
const lpBadCheck = await premiumLessonProgress(env, learnerId, COURSE, v1.course, v1.sha256, "m01-l01");
assert.equal(lpBadCheck.progress.lessons[0]!.checksPassed, 0);
assert.deepEqual(lpBadCheck.passedCheckIds, []);
await expectHttpError(() => completePremiumLesson(env, learnerId, COURSE, "m01-l01", true), 409, "lesson_checks_required");

// 7. Submit valid check (overwriting bad timestamp via delete first).
db.raw.prepare("DELETE FROM learning_premium_lesson_checks WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ? AND check_id = ?")
  .run(learnerId, COURSE, v1.sha256, "m01-l01", "check-1");
const wrongCheck = await submitPremiumLessonCheck(env, learnerId, COURSE, "m01-l01", "check-1", [0]);
assert.equal(wrongCheck.correct, false);
const rightCheck = await submitPremiumLessonCheck(env, learnerId, COURSE, "m01-l01", "check-1", [1]);
assert.equal(rightCheck.correct, true);
assert.equal(rightCheck.progress.lessons[0]!.checksPassed, 1);

// 8. Missing practical exercise acknowledgement is rejected.
await expectHttpError(() => completePremiumLesson(env, learnerId, COURSE, "m01-l01", false), 409, "lesson_exercise_required");

// 9. Valid completion succeeds and is idempotent on repeat.
const done1 = await completePremiumLesson(env, learnerId, COURSE, "m01-l01", true);
assert.equal(done1.completed, true);
assert.equal(done1.progress.completedLessons, 1);
assert.equal(done1.progress.examUnlocked, false);
const done1Repeat = await completePremiumLesson(env, learnerId, COURSE, "m01-l01", true);
assert.equal(done1Repeat.completed, true);
assert.equal(done1Repeat.progress.completedLessons, 1);
await expectHttpError(() => assertPremiumCourseComplete(env, learnerId, COURSE), 409, "course_incomplete");

// 10. Corrupted completion record (future timestamp & stray lesson_id) does NOT unlock exam.
db.raw.prepare("INSERT INTO learning_premium_lesson_completions (learner_id, course_slug, course_sha256, lesson_id, completed_at) VALUES (?, ?, ?, ?, ?)")
  .run(learnerId, COURSE, v1.sha256, "m01-l02", t0 + 99999);
db.raw.prepare("INSERT INTO learning_premium_lesson_completions (learner_id, course_slug, course_sha256, lesson_id, completed_at) VALUES (?, ?, ?, ?, ?)")
  .run(learnerId, COURSE, v1.sha256, "ghost-lesson", t0 - 10);
const progCorrupt = await premiumCourseProgress(env, learnerId, COURSE, v1.course, v1.sha256);
assert.equal(progCorrupt.completedLessons, 1);
assert.equal(progCorrupt.examUnlocked, false);
await expectHttpError(() => assertPremiumCourseComplete(env, learnerId, COURSE), 409, "course_incomplete");

// 11. Legitimately complete lesson 2 (after clearing corrupt completion row) -> exam unlocks!
db.raw.prepare("DELETE FROM learning_premium_lesson_completions WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?")
  .run(learnerId, COURSE, v1.sha256, "m01-l02");
await beginPremiumLessonVisit(env, learnerId, COURSE, "m01-l02", v1.sha256, v1.course);
db.raw.prepare("UPDATE learning_premium_lesson_visits SET started_at = ? WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?")
  .run(t0 - 120, learnerId, COURSE, v1.sha256, "m01-l02");
await submitPremiumLessonCheck(env, learnerId, COURSE, "m01-l02", "check-1", [1]);
const done2 = await completePremiumLesson(env, learnerId, COURSE, "m01-l02", false);
assert.equal(done2.completed, true);
assert.equal(done2.progress.completedLessons, 2);
assert.equal(done2.progress.examUnlocked, true);
await assertPremiumCourseComplete(env, learnerId, COURSE);

// 12. Cross-version isolation: publishing v2 locks exam again and resets current-version progress.
const v2 = await publishCourse("v2");
assert.notEqual(v2.sha256, v1.sha256);
const progV2 = await premiumCourseProgress(env, learnerId, COURSE, v2.course, v2.sha256);
assert.equal(progV2.completedLessons, 0);
assert.equal(progV2.examUnlocked, false);
await expectHttpError(() => assertPremiumCourseComplete(env, learnerId, COURSE), 409, "course_incomplete");

console.log("PASS learning-premium-progress-integrity-test");
