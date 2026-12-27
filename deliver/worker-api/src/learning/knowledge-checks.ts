// Server-side grading for formative free-course knowledge checks.
// Only the boolean outcome leaves the Worker. Correct indexes and explanations stay in D1.
import type { Env } from "../types";
import { HttpError } from "../types";
import { getCourse, throttleCount, type Learner } from "./core";

const LESSON_ID_RE = /^m\d{2}-l\d{2}$/;
const CHECK_ID_RE = /^m\d{2}-l\d{2}-c[1-9]\d*$/;
const MAX_CHECK_ATTEMPTS = 3;
const CHECK_WINDOW_SEC = 24 * 60 * 60;

interface PrivateCheckKey {
  kind: "single" | "multi" | "truefalse";
  options_count: number;
  correct_indexes_json: string;
}

export async function gradeKnowledgeCheck(
  env: Env,
  learner: Learner,
  courseSlug: string,
  lessonId: unknown,
  checkId: unknown,
  selectedIndexes: unknown,
): Promise<{ correct: boolean }> {
  const course = getCourse(courseSlug);
  if (typeof lessonId !== "string" || !LESSON_ID_RE.test(lessonId) || !course.lessonIds.includes(lessonId)) {
    throw new HttpError(404, "lesson_not_found", "Lesson not found.");
  }
  if (typeof checkId !== "string" || !CHECK_ID_RE.test(checkId) || !checkId.startsWith(lessonId + "-c")) {
    throw new HttpError(404, "knowledge_check_not_found", "Knowledge check not found.");
  }

  const enrolled = await env.DB.prepare(
    "SELECT 1 AS x FROM learning_enrolments WHERE learner_id = ? AND course_slug = ?",
  ).bind(learner.id, courseSlug).first();
  if (!enrolled) throw new HttpError(409, "not_enrolled", "Enrol in this course first.");

  const row = await env.DB.prepare(
    `SELECT k.kind, k.options_count, k.correct_indexes_json
       FROM learning_knowledge_check_keys k
       JOIN learning_knowledge_check_release r
         ON r.id = 1 AND r.active_release_id = k.release_id
      WHERE k.course_slug = ? AND k.lesson_id = ? AND k.check_id = ?`,
  ).bind(courseSlug, lessonId, checkId).first<PrivateCheckKey>();
  if (!row) {
    throw new HttpError(503, "knowledge_checks_unavailable", "Knowledge checks are temporarily unavailable. Please try again later.");
  }

  if (!Array.isArray(selectedIndexes) || selectedIndexes.length < 1 || selectedIndexes.length > row.options_count ||
      selectedIndexes.some((value) => !Number.isInteger(value) || value < 0 || value >= row.options_count) ||
      new Set(selectedIndexes).size !== selectedIndexes.length) {
    throw new HttpError(400, "invalid_selection", "Choose a valid answer before checking.");
  }
  if (row.kind !== "multi" && selectedIndexes.length !== 1) {
    throw new HttpError(400, "invalid_selection", "Choose one answer for this question.");
  }

  let correctIndexes: unknown;
  try { correctIndexes = JSON.parse(row.correct_indexes_json); }
  catch { throw new HttpError(503, "knowledge_checks_unavailable", "Knowledge checks are temporarily unavailable. Please try again later."); }
  if (!Array.isArray(correctIndexes) || correctIndexes.length < 1 ||
      correctIndexes.some((value) => !Number.isInteger(value) || value < 0 || value >= row.options_count) ||
      new Set(correctIndexes).size !== correctIndexes.length ||
      (row.kind !== "multi" && correctIndexes.length !== 1) ||
      (row.kind === "multi" && correctIndexes.length < 2) ||
      (row.kind === "truefalse" && row.options_count !== 2)) {
    throw new HttpError(503, "knowledge_checks_unavailable", "Knowledge checks are temporarily unavailable. Please try again later.");
  }

  // Only syntactically valid submissions consume the strict per-question retry allowance.
  await throttleCount(env, `knowledge-check:${learner.id}:${courseSlug}:${checkId}`, MAX_CHECK_ATTEMPTS, CHECK_WINDOW_SEC);

  const selected = [...selectedIndexes].sort((a, b) => a - b);
  const expected = [...correctIndexes as number[]].sort((a, b) => a - b);
  return { correct: selected.length === expected.length && selected.every((value, index) => value === expected[index]) };
}
