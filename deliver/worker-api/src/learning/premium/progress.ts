// Server-authoritative Premium lesson progression. The browser never supplies correct answers or completion state.
import type { Env } from "../../types";
import { HttpError } from "../../types";
import { nowSec } from "../core";
import { loadCourseWithVersion } from "./content";

type Lesson = { id: string; minutes: number; blocks: Array<Record<string, any>> };
export type PremiumCourse = { modules: Array<{ lessons: Lesson[] }> };
type Course = PremiumCourse;

function lessonsOf(course: Course): Lesson[] {
  return (course.modules ?? []).flatMap((m) => m.lessons ?? []);
}

function checksOf(lesson: Lesson) {
  return (lesson.blocks ?? []).filter((b) => b?.type === "check");
}

function isValidEpochSec(value: unknown, maxSec: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= maxSec;
}

/** Require a meaningful fraction of the lesson's stated study time, with sensible bounds. */
export function minimumLessonEngagementSec(minutes: number): number {
  return Math.max(90, Math.min(300, Math.ceil((Number(minutes) || 15) * 6)));
}

export async function beginPremiumLessonVisit(
  env: Env, learnerId: string, slug: string, lessonId: string, expectedSha256?: string, suppliedCourse?: Course,
): Promise<void> {
  // The lesson route has already loaded and integrity-checked this exact published version.
  // Reuse it rather than performing a second D1 content lookup and R2 download/hash.
  const published = suppliedCourse && expectedSha256
    ? { course: suppliedCourse, sha256: expectedSha256 }
    : await loadCourseWithVersion(env, slug);
  if (expectedSha256 && published.sha256 !== expectedSha256) {
    throw new HttpError(409, "course_updated", "This course was updated. Reload the lesson before continuing.");
  }
  const { sha256 } = published;
  const course = published.course as Course;
  const lesson = lessonsOf(course).find((l) => l.id === lessonId);
  if (!lesson) throw new HttpError(404, "lesson_not_found", "That lesson does not exist in this course.");
  const now = nowSec();
  // Refreshing a page does not restart a valid timer. Invalid, future-dated, or abandoned (>30m) visits are renewed.
  await env.DB.prepare(
    `INSERT INTO learning_premium_lesson_visits (learner_id, course_slug, course_sha256, lesson_id, started_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(learner_id, course_slug, course_sha256, lesson_id) DO UPDATE SET
       started_at = CASE
         WHEN typeof(learning_premium_lesson_visits.started_at) != 'integer'
           OR learning_premium_lesson_visits.started_at <= 0
           OR learning_premium_lesson_visits.started_at > excluded.started_at
           OR excluded.started_at - learning_premium_lesson_visits.started_at > 1800
         THEN excluded.started_at
         ELSE learning_premium_lesson_visits.started_at
       END`,
  ).bind(learnerId, slug, sha256, lessonId, now).run();
}

export async function premiumCourseProgress(
  env: Env, learnerId: string, slug: string, suppliedCourse?: Course, suppliedSha256?: string,
) {
  const published = suppliedCourse && suppliedSha256
    ? { course: suppliedCourse, sha256: suppliedSha256 }
    : await loadCourseWithVersion(env, slug);
  const { sha256 } = published;
  const course = published.course as Course;
  const lessons = lessonsOf(course);
  const now = nowSec();
  const [doneRows, checkRows, visitRows] = await Promise.all([
    env.DB.prepare("SELECT lesson_id, completed_at FROM learning_premium_lesson_completions WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ?")
      .bind(learnerId, slug, sha256).all<{ lesson_id: string; completed_at: unknown }>(),
    env.DB.prepare("SELECT lesson_id, check_id, completed_at FROM learning_premium_lesson_checks WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ?")
      .bind(learnerId, slug, sha256).all<{ lesson_id: string; check_id: string; completed_at: unknown }>(),
    env.DB.prepare("SELECT lesson_id, started_at FROM learning_premium_lesson_visits WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ?")
      .bind(learnerId, slug, sha256).all<{ lesson_id: string; started_at: unknown }>(),
  ]);
  const done = new Set(
    (doneRows.results ?? []).filter((r) => isValidEpochSec(r.completed_at, now)).map((r) => r.lesson_id),
  );
  const checks = new Set(
    (checkRows.results ?? []).filter((r) => isValidEpochSec(r.completed_at, now)).map((r) => `${r.lesson_id}:${r.check_id}`),
  );
  const visits = new Map<string, number>();
  for (const r of visitRows.results ?? []) {
    if (isValidEpochSec(r.started_at, now)) visits.set(r.lesson_id, r.started_at);
  }
  const lessonProgress = lessons.map((lesson) => {
    const requiredChecks = checksOf(lesson);
    const checksPassed = requiredChecks.filter((c) => checks.has(`${lesson.id}:${c.id}`)).length;
    return {
      lessonId: lesson.id,
      completed: done.has(lesson.id),
      checksPassed,
      checksTotal: requiredChecks.length,
      minimumEngagementSec: minimumLessonEngagementSec(lesson.minutes),
      visitStartedAt: visits.get(lesson.id) ?? null,
      exerciseRequired: (lesson.blocks ?? []).some((b) => b?.type === "exercise"),
    };
  });
  const completedLessons = lessonProgress.filter((l) => l.completed).length;
  return {
    completedLessons,
    totalLessons: lessons.length,
    percent: lessons.length ? Math.round(100 * completedLessons / lessons.length) : 0,
    examUnlocked: lessons.length > 0 && completedLessons === lessons.length,
    // The first unfinished lesson is the deterministic resume point for this course version.
    resumeLessonId: lessonProgress.find((lesson) => !lesson.completed)?.lessonId ?? null,
    lessons: lessonProgress,
  };
}

/** Minimal progress for the currently open lesson; avoid scanning every progress row in the course. */
export async function premiumLessonProgress(
  env: Env, learnerId: string, slug: string, course: Course, sha256: string, lessonId: string,
) {
  const lesson = lessonsOf(course).find((item) => item.id === lessonId);
  if (!lesson) throw new HttpError(404, "lesson_not_found", "That lesson does not exist in this course.");
  const now = nowSec();
  const [done, checkRows, visit] = await Promise.all([
    env.DB.prepare("SELECT completed_at FROM learning_premium_lesson_completions WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?")
      .bind(learnerId, slug, sha256, lessonId).first<{ completed_at: unknown }>(),
    env.DB.prepare("SELECT check_id, completed_at FROM learning_premium_lesson_checks WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?")
      .bind(learnerId, slug, sha256, lessonId).all<{ check_id: string; completed_at: unknown }>(),
    env.DB.prepare("SELECT started_at FROM learning_premium_lesson_visits WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?")
      .bind(learnerId, slug, sha256, lessonId).first<{ started_at: unknown }>(),
  ]);
  const passed = new Set(
    (checkRows.results ?? []).filter((row) => isValidEpochSec(row.completed_at, now)).map((row) => row.check_id),
  );
  const requiredChecks = checksOf(lesson);
  const validPassedCheckIds = requiredChecks.filter((check) => passed.has(check.id)).map((check) => check.id);
  return {
    progress: {
      lessons: [{
        lessonId,
        completed: Boolean(done && isValidEpochSec(done.completed_at, now)),
        checksPassed: validPassedCheckIds.length,
        checksTotal: requiredChecks.length,
        minimumEngagementSec: minimumLessonEngagementSec(lesson.minutes),
        visitStartedAt: visit && isValidEpochSec(visit.started_at, now) ? visit.started_at : null,
        exerciseRequired: (lesson.blocks ?? []).some((block) => block?.type === "exercise"),
      }],
    },
    passedCheckIds: validPassedCheckIds,
  };
}

export async function submitPremiumLessonCheck(
  env: Env, learnerId: string, slug: string, lessonId: string, checkId: string, input: unknown,
) {
  const published = await loadCourseWithVersion(env, slug);
  const { sha256 } = published;
  const course = published.course as Course;
  const lesson = lessonsOf(course).find((l) => l.id === lessonId);
  if (!lesson) throw new HttpError(404, "lesson_not_found", "That lesson does not exist in this course.");
  const check = checksOf(lesson).find((b) => b.id === checkId);
  if (!check) throw new HttpError(404, "check_not_found", "That knowledge check does not exist in this lesson.");
  if (!Array.isArray(check.options) || check.options.length < 1 || !Array.isArray(check.correct) || check.correct.length < 1) {
    throw new HttpError(409, "lesson_checks_unavailable", "This lesson's knowledge checks are not configured correctly.");
  }
  if (!Array.isArray(input) || input.length < 1 || input.length > check.options.length ||
      !input.every((n) => Number.isInteger(n) && n >= 0 && n < check.options.length)) {
    throw new HttpError(400, "invalid_check_answer", "Choose one or more valid answers before checking.");
  }
  const chosen = [...new Set(input as number[])].sort((a, b) => a - b);
  const correct = [...check.correct].sort((a: number, b: number) => a - b);
  const passed = chosen.length === correct.length && chosen.every((n, i) => n === correct[i]);
  if (passed) {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO learning_premium_lesson_checks (learner_id, course_slug, course_sha256, lesson_id, check_id, completed_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(learnerId, slug, sha256, lessonId, checkId, nowSec()).run();
  }
  return {
    correct: passed,
    explanation: check.explain,
    progress: (await premiumLessonProgress(env, learnerId, slug, course, sha256, lessonId)).progress,
  };
}

export async function completePremiumLesson(
  env: Env, learnerId: string, slug: string, lessonId: string, exerciseAcknowledged: unknown,
) {
  const published = await loadCourseWithVersion(env, slug);
  const { sha256 } = published;
  const course = published.course as Course;
  const lessons = lessonsOf(course);
  const index = lessons.findIndex((l) => l.id === lessonId);
  if (index < 0) throw new HttpError(404, "lesson_not_found", "That lesson does not exist in this course.");
  const lesson = lessons[index]!;
  const now = nowSec();
  const already = await env.DB.prepare(
    "SELECT completed_at FROM learning_premium_lesson_completions WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?",
  ).bind(learnerId, slug, sha256, lessonId).first<{ completed_at: unknown }>();
  if (already && isValidEpochSec(already.completed_at, now)) {
    return { completed: true, progress: await premiumCourseProgress(env, learnerId, slug, course, sha256) };
  }

  if (index > 0) {
    const previous = lessons[index - 1]!;
    const priorDone = await env.DB.prepare(
      "SELECT completed_at FROM learning_premium_lesson_completions WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?",
    ).bind(learnerId, slug, sha256, previous.id).first<{ completed_at: unknown }>();
    if (!priorDone || !isValidEpochSec(priorDone.completed_at, now)) {
      throw new HttpError(409, "previous_lesson_required", "Complete the previous lesson before marking this one complete.");
    }
  }
  const visit = await env.DB.prepare(
    "SELECT started_at FROM learning_premium_lesson_visits WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?",
  ).bind(learnerId, slug, sha256, lessonId).first<{ started_at: unknown }>();
  const requiredSeconds = minimumLessonEngagementSec(lesson.minutes);
  const validVisitStart = visit && isValidEpochSec(visit.started_at, now) ? visit.started_at : null;
  if (validVisitStart === null || now - validVisitStart < requiredSeconds) {
    throw new HttpError(409, "lesson_engagement_required", "Spend a little more time studying this lesson before completing it.");
  }
  const requiredChecks = checksOf(lesson);
  if (requiredChecks.length < 1) throw new HttpError(409, "lesson_checks_unavailable", "This lesson's knowledge checks are not configured correctly.");
  const checkedRows = await env.DB.prepare(
    "SELECT check_id, completed_at FROM learning_premium_lesson_checks WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?",
  ).bind(learnerId, slug, sha256, lessonId).all<{ check_id: string; completed_at: unknown }>();
  const checked = new Set(
    (checkedRows.results ?? []).filter((r) => isValidEpochSec(r.completed_at, now)).map((r) => r.check_id),
  );
  if (!requiredChecks.every((c) => checked.has(c.id))) {
    throw new HttpError(409, "lesson_checks_required", "Complete every knowledge check correctly before finishing this lesson.");
  }
  const hasExercise = (lesson.blocks ?? []).some((block) => block?.type === "exercise");
  if (hasExercise && exerciseAcknowledged !== true) {
    throw new HttpError(409, "lesson_exercise_required", "Confirm that you have completed the practical exercise before finishing this lesson.");
  }
  // Re-check every persisted prerequisite inside the same D1 batch as the completion write.
  // This closes the gap between the earlier, learner-friendly validation reads and the final state change.
  const conditions = [
    `EXISTS (
      SELECT 1 FROM learning_premium_lesson_visits
       WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?
         AND typeof(started_at) = 'integer' AND started_at > 0 AND started_at <= ?
    )`,
  ];
  const binds: unknown[] = [
    learnerId, slug, sha256, lessonId, now - requiredSeconds,
  ];
  if (index > 0) {
    conditions.push(`EXISTS (
      SELECT 1 FROM learning_premium_lesson_completions
       WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?
         AND typeof(completed_at) = 'integer' AND completed_at > 0 AND completed_at <= ?
    )`);
    binds.push(learnerId, slug, sha256, lessons[index - 1]!.id, now);
  }
  conditions.push(`(
    SELECT COUNT(DISTINCT check_id) FROM learning_premium_lesson_checks
     WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?
       AND typeof(completed_at) = 'integer' AND completed_at > 0 AND completed_at <= ?
       AND check_id IN (${requiredChecks.map(() => "?").join(", ")})
  ) = ?`);
  binds.push(learnerId, slug, sha256, lessonId, now, ...requiredChecks.map((check) => check.id), requiredChecks.length);
  conditions.push("? = 1");
  binds.push(hasExercise ? (exerciseAcknowledged === true ? 1 : 0) : 1);

  await env.DB.batch([
    env.DB.prepare(
      `INSERT OR IGNORE INTO learning_premium_lesson_completions
        (learner_id, course_slug, course_sha256, lesson_id, completed_at)
       SELECT ?, ?, ?, ?, ?
        WHERE ${conditions.join(" AND ")}`,
    ).bind(learnerId, slug, sha256, lessonId, now, ...binds),
    env.DB.prepare(
      `DELETE FROM learning_premium_lesson_visits
        WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?
          AND EXISTS (
            SELECT 1 FROM learning_premium_lesson_completions
             WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?
               AND typeof(completed_at) = 'integer' AND completed_at > 0 AND completed_at <= ?
          )`,
    ).bind(learnerId, slug, sha256, lessonId, learnerId, slug, sha256, lessonId, now),
  ]);
  const stored = await env.DB.prepare(
    "SELECT completed_at FROM learning_premium_lesson_completions WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ? AND lesson_id = ?",
  ).bind(learnerId, slug, sha256, lessonId).first<{ completed_at: unknown }>();
  if (!stored || !isValidEpochSec(stored.completed_at, now)) {
    throw new HttpError(409, "lesson_requirements_changed", "Your lesson requirements changed before completion could be saved. Refresh your progress and try again.");
  }
  return { completed: true, progress: await premiumCourseProgress(env, learnerId, slug, course, sha256) };
}

export async function assertPremiumCourseComplete(env: Env, learnerId: string, slug: string): Promise<void> {
  const progress = await premiumCourseProgress(env, learnerId, slug);
  if (!progress.examUnlocked) {
    throw new HttpError(409, "course_incomplete", "Complete every lesson, including its knowledge checks and practical exercise, before starting the final exam.");
  }
}
