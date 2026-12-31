// Boztik Learning Premium: final exam. Sampling, server-side grading, draft answers, time limit and explanations.
// The bank is private Premium content (Supabase primary, verified R2 recovery copy). Answers and explanations are returned only after an attempt is submitted.
import type { Env } from "../../types";
import { HttpError } from "../../types";
import { nowSec } from "../core";
import { requireEntitlement } from "./entitlements";
import { loadExam, publishedRow } from "./content";
import { assertPremiumCourseComplete } from "./progress";
import { COURSE1_ASSESSMENT_OBJECTIVES, type AssessmentObjective } from "./assessment-objectives";

type ExamQuestion = { id: string; module: string; kind: string; prompt: string; options: string[]; correct: number[]; explain: string };
type AttemptRow = {
  id: string;
  learner_id: string;
  course_slug: string;
  exam_sha256: string;
  pass_mark: number;
  question_ids: string;
  option_orders_json: string | null;
  started_at: number;
  expires_at: number | null;
  answers_json: string | null;
  answers_saved_at: number | null;
  draft_version: number;
  submitted_at: number | null;
  score_percent: number | null;
  passed: number | null;
};
type Answers = Record<string, number[]>;

const MAX_OPTIONS = 6;

/** Time allowed for one attempt, measured on the server from the moment the attempt starts. */
export const EXAM_TIME_LIMIT_SEC = 90 * 60;
/** Late submissions inside this window still count their own answers. After it, the saved draft is marked. */
export const EXAM_SUBMIT_GRACE_SEC = 30;

/** What a learner sees before submitting: no answers, no explanations. */
export function examQuestionView(q: ExamQuestion, optionOrder: number[] = q.options.map((_, i) => i)) {
  return { id: q.id, module: q.module, kind: q.kind, prompt: q.prompt, options: optionOrder.map((i) => q.options[i]!) };
}

/** Random integer in [0, max) from the platform's cryptographic source. */
function randomInt(max: number): number {
  const range = 0x1_0000_0000;
  if (!Number.isSafeInteger(max) || max < 1 || max > range) {
    throw new RangeError("Random integer bound must be between 1 and 2^32.");
  }
  // Rejection sampling avoids the modulo bias caused by mapping 2^32 values
  // onto a range whose size does not divide 2^32 evenly.
  const limit = Math.floor(range / max) * max;
  const buf = new Uint32Array(1);
  let value: number;
  do {
    crypto.getRandomValues(buf);
    value = buf[0]!;
  } while (value >= limit);
  return value % max;
}

/**
 * Picks a balanced random sample. When objective metadata is supplied, every
 * objective must be represented while preserving the existing module quotas.
 */
export function pickQuestionIds(
  questions: ExamQuestion[],
  count: number,
  random = randomInt,
  objectives?: readonly AssessmentObjective[],
): string[] {
  if (!Number.isSafeInteger(count) || count < 0) throw new RangeError("Question count must be a non-negative safe integer.");
  const byModule = new Map<string, ExamQuestion[]>();
  const byId = new Map<string, ExamQuestion>();
  for (const q of questions) {
    if (byId.has(q.id)) throw new Error(`Duplicate exam question ID: ${q.id}`);
    byId.set(q.id, q);
    const list = byModule.get(q.module) ?? [];
    list.push(q);
    byModule.set(q.module, list);
  }

  if (objectives) {
    const seen = new Set<string>();
    for (const objective of objectives) {
      if (!objective.id || seen.has(objective.id) || !byModule.has(objective.module)) {
        throw new Error("Assessment objective metadata is invalid.");
      }
      seen.add(objective.id);
      for (const id of objective.questionIds) {
        if (byId.get(id)?.module !== objective.module) {
          throw new Error(`Assessment objective ${objective.id} references missing or cross-module question ${id}.`);
        }
      }
    }
  }

  if (!objectives) {
    const queues = [...byModule.values()].map((list) => {
      const copy = [...list];
      shuffle(copy, random);
      return copy;
    });
    for (let i = queues.length - 1; i > 0; i--) {
      const j = random(i + 1);
      [queues[i], queues[j]] = [queues[j]!, queues[i]!];
    }
    const picked: string[] = [];
    while (picked.length < count && queues.some((queue) => queue.length)) {
      for (const queue of queues) {
        if (picked.length >= count) break;
        const next = queue.shift();
        if (next) picked.push(next.id);
      }
    }
    shuffle(picked, random);
    return picked;
  }

  // Randomise module priority so the two extra places in a 30-question sample
  // are not permanently assigned to the same modules.
  const modules = [...byModule.keys()];
  for (let i = modules.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [modules[i], modules[j]] = [modules[j]!, modules[i]!];
  }
  const moduleCounts = new Map(modules.map((module) => [module, 0]));
  const target = Math.min(count, questions.length);
  for (let i = 0; i < target; i++) {
    const module = modules[i % modules.length]!;
    moduleCounts.set(module, (moduleCounts.get(module) ?? 0) + 1);
  }

  const picked: string[] = [];
  for (const module of modules) {
    const candidates = [...(byModule.get(module) ?? [])];
    const needed = moduleCounts.get(module) ?? 0;
    if (objectives) {
      const moduleObjectives = objectives.filter((objective) => objective.module === module);
      const subset = chooseObjectiveCoveredSubset(candidates, needed, moduleObjectives, random);
      if (!subset) throw new Error(`Cannot satisfy objective coverage for module ${module} with ${needed} questions.`);
      picked.push(...subset.map((q) => q.id));
    } else {
      shuffle(candidates, random);
      picked.push(...candidates.slice(0, needed).map((q) => q.id));
    }
  }
  shuffle(picked, random);
  return picked;
}

function shuffle<T>(values: T[], random: (max: number) => number): void {
  for (let i = values.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [values[i], values[j]] = [values[j]!, values[i]!];
  }
}

/** Randomised exhaustive search is bounded by the small per-module bank (15 choose 7/8). */
function chooseObjectiveCoveredSubset(
  candidates: ExamQuestion[],
  count: number,
  objectives: readonly AssessmentObjective[],
  random: (max: number) => number,
): ExamQuestion[] | null {
  if (count === 0) return objectives.length === 0 ? [] : null;
  shuffle(candidates, random);
  const covers: Set<string>[] = objectives.map((objective) => new Set<string>(objective.questionIds));
  const selected: ExamQuestion[] = [];
  const covered = covers.map(() => false);
  let answer: ExamQuestion[] | null = null;

  const search = (start: number): boolean => {
    if (selected.length === count) {
      if (covered.every(Boolean)) {
        answer = [...selected];
        return true;
      }
      return false;
    }
    const remaining = count - selected.length;
    if (candidates.length - start < remaining) return false;
    // Prune when an uncovered objective has no remaining candidate.
    for (let oi = 0; oi < covers.length; oi++) {
      if (!covered[oi] && !candidates.slice(start).some((q) => covers[oi]!.has(q.id))) return false;
    }
    for (let i = start; i <= candidates.length - remaining; i++) {
      const q = candidates[i]!;
      const newlyCovered: number[] = [];
      for (let oi = 0; oi < covers.length; oi++) {
        if (!covered[oi] && covers[oi]!.has(q.id)) {
          covered[oi] = true;
          newlyCovered.push(oi);
        }
      }
      selected.push(q);
      if (search(i + 1)) return true;
      selected.pop();
      for (const oi of newlyCovered) covered[oi] = false;
    }
    return false;
  };
  return search(0) ? answer : null;
}

/** Grades one answer. The answer must match the correct set exactly; a partial match of a multi-answer question is wrong. */
export function isAnswerCorrect(q: ExamQuestion, chosen: number[]): boolean {
  const a = [...new Set(chosen)].sort((x, y) => x - y);
  const b = [...q.correct].sort((x, y) => x - y);
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export function validateAnswers(input: unknown, allowedIds: Set<string>, questions: Map<string, ExamQuestion>): Answers {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new HttpError(400, "answers_required", "Send your answers as an object keyed by question id.");
  const out: Answers = {};
  for (const [qid, value] of Object.entries(input as Record<string, unknown>)) {
    if (!allowedIds.has(qid)) throw new HttpError(400, "unknown_question", "One of the answers is for a question that is not part of this attempt.");
    if (!Array.isArray(value) || value.length > MAX_OPTIONS) throw new HttpError(400, "invalid_answer", "Each answer must be a short list of option numbers.");
    const q = questions.get(qid)!;
    const indexes: number[] = [];
    for (const v of value) {
      if (!Number.isInteger(v) || v < 0 || v >= q.options.length) throw new HttpError(400, "invalid_answer", "An answer refers to an option that does not exist.");
      indexes.push(v as number);
    }
    out[qid] = [...new Set(indexes)].sort((x, y) => x - y);
  }
  return out;
}

function examQuestionCount(exam: { questionsPerAttempt?: unknown }, questions: ExamQuestion[]): number {
  const configured = Number(exam.questionsPerAttempt);
  return Math.min(Number.isSafeInteger(configured) && configured > 0 ? configured : questions.length, questions.length);
}

/** Validate the persisted attempt envelope against the exact exam version before it can be resumed or graded. */
function assertAttemptMetadata(attempt: AttemptRow, exam: { passMark?: unknown }): void {
  const configuredPassMark = Number(exam.passMark);
  const validTimestamp = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0;
  const hasScore = attempt.score_percent !== null;
  const hasPassed = attempt.passed !== null;
  if (!Number.isInteger(configuredPassMark) || configuredPassMark < 0 || configuredPassMark > 100 ||
      attempt.pass_mark !== configuredPassMark ||
      !validTimestamp(attempt.started_at) ||
      (attempt.expires_at !== null &&
        (!validTimestamp(attempt.expires_at) || attempt.expires_at !== attempt.started_at + EXAM_TIME_LIMIT_SEC)) ||
      !Number.isSafeInteger(attempt.draft_version) || attempt.draft_version < 0 ||
      (attempt.answers_saved_at !== null && !validTimestamp(attempt.answers_saved_at)) ||
      (attempt.submitted_at !== null && !validTimestamp(attempt.submitted_at)) ||
      hasScore !== hasPassed ||
      (attempt.submitted_at === null && (hasScore || hasPassed)) ||
      (hasScore && (!Number.isInteger(attempt.score_percent) || attempt.score_percent! < 0 || attempt.score_percent! > 100)) ||
      (hasPassed && attempt.passed !== 0 && attempt.passed !== 1)) {
    throw new HttpError(503, "attempt_integrity_failed", "This exam attempt's saved details could not be verified safely. Contact support before continuing.");
  }
}

function expiryOf(a: AttemptRow): number {
  return a.expires_at ?? a.started_at + EXAM_TIME_LIMIT_SEC;
}

function pastGrace(a: AttemptRow, now: number): boolean {
  return now > expiryOf(a) + EXAM_SUBMIT_GRACE_SEC;
}

/** Validate persisted drafts too: storage corruption must never reach grading as an unchecked shape. */
function parseDraft(a: AttemptRow, allowedIds: Set<string>, questions: Map<string, ExamQuestion>): Answers {
  if (!a.answers_json) return {};
  let value: unknown;
  try {
    value = JSON.parse(a.answers_json);
  } catch {
    throw new HttpError(503, "attempt_integrity_failed", "This exam attempt's saved answers could not be safely recovered. Contact support before continuing.");
  }
  try {
    return validateAnswers(value, allowedIds, questions);
  } catch {
    // Never turn a damaged saved draft into an empty submission or silently discard learner answers.
    throw new HttpError(503, "attempt_integrity_failed", "This exam attempt's saved answers could not be safely recovered. Contact support before continuing.");
  }
}

function questionMap(questions: ExamQuestion[]): Map<string, ExamQuestion> {
  return new Map(questions.map((q) => [q.id, q]));
}

/** Parse the immutable question selection and reject damaged rows before they can be graded or displayed. */
function attemptQuestionIds(attempt: AttemptRow, byId: Map<string, ExamQuestion>, expectedCount: number): string[] {
  let ids: unknown;
  try {
    ids = JSON.parse(attempt.question_ids);
  } catch {
    throw new HttpError(503, "attempt_integrity_failed", "This exam attempt could not be safely recovered. Contact support before continuing.");
  }
  if (!Number.isSafeInteger(expectedCount) || expectedCount < 1 ||
      !Array.isArray(ids) || ids.length !== expectedCount ||
      !ids.every((id) => typeof id === "string" && id.length > 0 && byId.has(id)) ||
      new Set(ids).size !== ids.length) {
    throw new HttpError(503, "attempt_integrity_failed", "This exam attempt could not be safely recovered. Contact support before continuing.");
  }
  return ids as string[];
}

/**
 * Rebuild the exact display order used by an attempt. The empty-object default
 * is the documented legacy representation and means original option order.
 * Once randomized metadata exists, malformed or incomplete permutations must
 * fail closed: silently falling back could change what a saved answer means.
 */
function optionOrdersOf(attempt: AttemptRow, byId: Map<string, ExamQuestion>, ids: string[]): Record<string, number[]> {
  let stored: Record<string, unknown> = {};
  try {
    const parsed = attempt.option_orders_json ? JSON.parse(attempt.option_orders_json) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid option-order object");
    stored = parsed;
  } catch {
    throw new HttpError(503, "attempt_integrity_failed", "This exam attempt could not be safely recovered. Contact support before continuing.");
  }

  const legacyOrder = Object.keys(stored).length === 0;
  if (!legacyOrder && (Object.keys(stored).length !== ids.length || ids.some((id) => !Object.prototype.hasOwnProperty.call(stored, id)))) {
    throw new HttpError(503, "attempt_integrity_failed", "This exam attempt could not be safely recovered. Contact support before continuing.");
  }

  const orders: Record<string, number[]> = {};
  for (const id of ids) {
    const q = byId.get(id);
    if (!q) throw new HttpError(503, "attempt_integrity_failed", "This exam attempt could not be safely recovered. Contact support before continuing.");
    const candidate = stored[id];
    const valid = Array.isArray(candidate)
      && candidate.length === q.options.length
      && candidate.every((v) => Number.isInteger(v) && v >= 0 && v < q.options.length)
      && new Set(candidate).size === q.options.length;
    if (!legacyOrder && !valid) {
      throw new HttpError(503, "attempt_integrity_failed", "This exam attempt could not be safely recovered. Contact support before continuing.");
    }
    orders[id] = legacyOrder ? q.options.map((_, i) => i) : candidate as number[];
  }
  return orders;
}

function createOptionOrders(ids: string[], byId: Map<string, ExamQuestion>): Record<string, number[]> {
  const orders: Record<string, number[]> = {};
  for (const id of ids) {
    const order = byId.get(id)!.options.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [order[i], order[j]] = [order[j]!, order[i]!];
    }
    orders[id] = order;
  }
  return orders;
}

function answersToCanonical(input: unknown, allowed: Set<string>, byId: Map<string, ExamQuestion>, orders: Record<string, number[]>): Answers {
  const displayed = validateAnswers(input, allowed, byId);
  return Object.fromEntries(Object.entries(displayed).map(([id, indexes]) => [
    id,
    indexes.map((displayIndex) => orders[id]![displayIndex]!).sort((a, b) => a - b),
  ]));
}

function answersToDisplay(canonical: Answers, orders: Record<string, number[]>): Answers {
  return Object.fromEntries(Object.entries(canonical).map(([id, indexes]) => [
    id,
    indexes.map((canonicalIndex) => orders[id]!.indexOf(canonicalIndex)).filter((i) => i >= 0).sort((a, b) => a - b),
  ]));
}

function resultForDisplay(graded: ReturnType<typeof gradeAttempt>, orders: Record<string, number[]>) {
  return {
    ...graded,
    results: graded.results.map((result) => {
      const order = orders[result.id]!;
      return {
        ...result,
        options: order.map((i) => result.options[i]!),
        chosen: result.chosen.map((i) => order.indexOf(i)).filter((i) => i >= 0).sort((a, b) => a - b),
        correctIndexes: result.correctIndexes.map((i) => order.indexOf(i)).filter((i) => i >= 0).sort((a, b) => a - b),
      };
    }),
  };
}

function gradeAttempt(ids: string[], byId: Map<string, ExamQuestion>, answers: Answers) {
  const results = ids.map((id) => {
    const q = byId.get(id)!;
    const chosen = answers[id] ?? [];
    const correct = isAnswerCorrect(q, chosen);
    return { id, module: q.module, kind: q.kind, prompt: q.prompt, options: q.options, chosen, correct, correctIndexes: q.correct, explain: q.explain };
  });
  const correctCount = results.filter((r) => r.correct).length;
  const scorePercent = results.length ? Math.round((100 * correctCount) / results.length) : 0;
  const byModule: Record<string, { total: number; correct: number }> = {};
  for (const r of results) {
    const m = (byModule[r.module] ??= { total: 0, correct: 0 });
    m.total++;
    if (r.correct) m.correct++;
  }
  return { results, correctCount, scorePercent, byModule };
}

async function loadAttempt(env: Env, learnerId: string, slug: string, attemptId: string): Promise<AttemptRow> {
  const attempt = await env.DB.prepare("SELECT * FROM learning_premium_exam_attempts WHERE id = ? AND learner_id = ? AND course_slug = ?")
    .bind(attemptId, learnerId, slug).first<AttemptRow>();
  if (!attempt) throw new HttpError(404, "attempt_not_found", "That exam attempt does not exist.");
  return attempt;
}

/** The learner's open attempt for this course, if one exists and is still inside its submit window. */
async function findOpenAttempt(env: Env, learnerId: string, slug: string, now: number): Promise<AttemptRow | null> {
  const rows = await env.DB.prepare(
    "SELECT * FROM learning_premium_exam_attempts WHERE learner_id = ? AND course_slug = ? AND submitted_at IS NULL ORDER BY started_at DESC LIMIT 5",
  ).bind(learnerId, slug).all<AttemptRow>();
  return (rows.results ?? []).find((a) => !pastGrace(a, now)) ?? null;
}

/**
 * Marks an attempt once and only against the draft revision the caller observed.
 * Returns false when another request saved a newer draft or already marked the attempt.
 */
async function markAttempt(env: Env, attemptId: string, answers: Answers, scorePercent: number, passed: boolean, now: number, expectedDraftVersion: number): Promise<boolean> {
  const update = await env.DB.prepare(
    "UPDATE learning_premium_exam_attempts SET submitted_at = ?, score_percent = ?, passed = ?, answers_json = ?, answers_saved_at = ?, draft_version = draft_version + 1 WHERE id = ? AND submitted_at IS NULL AND draft_version = ?",
  ).bind(now, scorePercent, passed ? 1 : 0, JSON.stringify(answers), now, attemptId, expectedDraftVersion).run();
  const changes = (update as { meta?: { changes?: number } }).meta?.changes;
  return changes !== 0;
}

/** Close expired or superseded attempts before creating a new one. This also frees the single-open-attempt index. */
async function closeStaleAttempts(env: Env, learnerId: string, slug: string, currentExamSha: string, passMark: number, questions: ExamQuestion[], expectedCount: number, now: number): Promise<void> {
  const rows = await env.DB.prepare(
    "SELECT * FROM learning_premium_exam_attempts WHERE learner_id = ? AND course_slug = ? AND submitted_at IS NULL ORDER BY started_at DESC",
  ).bind(learnerId, slug).all<AttemptRow>();
  const byId = questionMap(questions);
  for (const attempt of rows.results ?? []) {
    if (!pastGrace(attempt, now) && attempt.exam_sha256 === currentExamSha) continue;
    if (attempt.exam_sha256 === currentExamSha) {
      assertAttemptMetadata(attempt, { passMark });
      const ids = attemptQuestionIds(attempt, byId, expectedCount);
      const answers = parseDraft(attempt, new Set(ids), byId);
      const graded = gradeAttempt(ids, byId, answers);
      const marked = await markAttempt(env, attempt.id, answers, graded.scorePercent, graded.scorePercent >= attempt.pass_mark, expiryOf(attempt), attempt.draft_version);
      if (!marked) {
        // A save that began just before expiry may finish after this scan. Reload its revision and
        // mark that latest persisted draft rather than leaving a stale open row behind.
        const current = await loadAttempt(env, learnerId, slug, attempt.id);
        if (current.submitted_at === null) {
          const latestAnswers = parseDraft(current, new Set(ids), byId);
          const latestGraded = gradeAttempt(ids, byId, latestAnswers);
          await markAttempt(env, attempt.id, latestAnswers, latestGraded.scorePercent, latestGraded.scorePercent >= current.pass_mark, expiryOf(current), current.draft_version);
        }
      }
    } else {
      // The original question bank is no longer published, so it cannot be fairly regraded.
      await env.DB.prepare(
        "UPDATE learning_premium_exam_attempts SET submitted_at = ?, score_percent = NULL, passed = NULL WHERE id = ? AND submitted_at IS NULL",
      ).bind(now, attempt.id).run();
    }
  }
}

async function enforceRetakePolicy(env: Env, learnerId: string, slug: string, examSha: string, now: number): Promise<void> {
  const priorPass = await env.DB.prepare(
    "SELECT submitted_at FROM learning_premium_exam_attempts WHERE learner_id = ? AND course_slug = ? AND exam_sha256 = ? AND passed = 1 ORDER BY submitted_at DESC LIMIT 1",
  ).bind(learnerId, slug, examSha).first<{ submitted_at: number }>();
  if (priorPass) {
    throw new HttpError(409, "exam_already_passed", "You have already passed this exam version. Your result is final, and no further attempts are available unless the exam is updated.");
  }
  const recent = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM learning_premium_exam_attempts WHERE learner_id = ? AND course_slug = ? AND exam_sha256 = ? AND started_at >= ? AND started_at <= ?",
  ).bind(learnerId, slug, examSha, now - 24 * 60 * 60, now).first<{ total: number }>();
  if ((recent?.total ?? 0) >= 3) {
    throw new HttpError(429, "exam_attempt_limit", "You have used the three available exam attempts in the last 24 hours. Please try again when the 24-hour window has passed.");
  }
  const lastFailure = await env.DB.prepare(
    "SELECT submitted_at FROM learning_premium_exam_attempts WHERE learner_id = ? AND course_slug = ? AND exam_sha256 = ? AND submitted_at IS NOT NULL AND passed = 0 ORDER BY submitted_at DESC LIMIT 1",
  ).bind(learnerId, slug, examSha).first<{ submitted_at: number }>();
  if (lastFailure?.submitted_at && now - lastFailure.submitted_at < 30 * 60) {
    const minutes = Math.ceil((30 * 60 - (now - lastFailure.submitted_at)) / 60);
    throw new HttpError(429, "exam_retake_cooldown", `Please review your results and wait about ${minutes} minute(s) before your next attempt.`);
  }
}

function openView(attempt: AttemptRow, questions: ExamQuestion[], expectedCount: number, now: number) {
  const byId = questionMap(questions);
  const ids = attemptQuestionIds(attempt, byId, expectedCount);
  const orders = optionOrdersOf(attempt, byId, ids);
  return {
    status: "open" as const,
    attemptId: attempt.id,
    courseSlug: attempt.course_slug,
    passMark: attempt.pass_mark,
    questionCount: ids.length,
    timeLimitSec: EXAM_TIME_LIMIT_SEC,
    startedAt: attempt.started_at,
    expiresAt: expiryOf(attempt),
    serverTime: now,
    draftVersion: attempt.draft_version,
    savedAnswers: answersToDisplay(parseDraft(attempt, new Set(ids), byId), orders),
    questions: ids.map((id) => examQuestionView(byId.get(id)!, orders[id])),
  };
}

/** Release detailed review after a pass or exhaustion of the rolling allowance.
 * The unlock is durable for this exact exam version: rolling limits may reset, but
 * learners must not lose review access to an attempt they have already unlocked.
 */
async function shouldReleaseAnswerReview(env: Env, learnerId: string, slug: string, examSha: string, passed: boolean, now: number): Promise<boolean> {
  if (passed) return true;

  const existing = await env.DB.prepare(
    "SELECT 1 AS unlocked FROM learning_premium_exam_review_unlocks WHERE learner_id = ? AND course_slug = ? AND exam_sha256 = ? LIMIT 1",
  ).bind(learnerId, slug, examSha).first<{ unlocked: number }>();
  if (existing) return true;

  const recent = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM learning_premium_exam_attempts WHERE learner_id = ? AND course_slug = ? AND exam_sha256 = ? AND started_at >= ? AND started_at <= ?",
  ).bind(learnerId, slug, examSha, now - 24 * 60 * 60, now).first<{ total: number }>();

  if ((recent?.total ?? 0) < 3) return false;

  await env.DB.prepare(
    "INSERT OR IGNORE INTO learning_premium_exam_review_unlocks (learner_id, course_slug, exam_sha256, unlocked_at) VALUES (?, ?, ?, ?)",
  ).bind(learnerId, slug, examSha, now).run();
  return true;
}

function resultView(attempt: AttemptRow, slug: string, graded: ReturnType<typeof gradeAttempt>, now: number, expired: boolean, orders: Record<string, number[]>, answerReviewAvailable: boolean) {
  return {
    status: "submitted" as const,
    attemptId: attempt.id,
    courseSlug: slug,
    scorePercent: graded.scorePercent,
    passMark: attempt.pass_mark,
    passed: graded.scorePercent >= attempt.pass_mark,
    correctCount: graded.correctCount,
    total: graded.results.length,
    byModule: graded.byModule,
    answerReviewAvailable,
    ...(answerReviewAvailable ? { results: resultForDisplay(graded, orders).results } : {}),
    submittedAt: attempt.submitted_at,
    expired,
    serverTime: now,
  };
}

export async function startPremiumExam(env: Env, learnerId: string, slugInput: unknown) {
  const slug = await requireEntitlement(env, learnerId, slugInput);
  await assertPremiumCourseComplete(env, learnerId, slug);
  const row = await publishedRow(env, slug, "exam");
  if (!row) throw new HttpError(503, "exam_not_published", "The exam for this course is not available yet.");
  const exam = await loadExam(env, slug);
  const questions = (exam.questions ?? []) as ExamQuestion[];
  const now = nowSec();

  const count = examQuestionCount(exam, questions);

  // Resolve expired/old-version rows first so they cannot block a legitimate retake.
  await closeStaleAttempts(env, learnerId, slug, row.sha256, Number(exam.passMark), questions, count, now);

  // An active attempt is always resumed before applying retake limits.
  const open = await findOpenAttempt(env, learnerId, slug, now);
  if (open && open.exam_sha256 === row.sha256) {
    assertAttemptMetadata(open, exam);
    return { resumed: true, ...openView(open, questions, count, now) };
  }

  await enforceRetakePolicy(env, learnerId, slug, row.sha256, now);

  // Course 1 objective metadata describes its canonical 30-question assessment. Small synthetic banks used by legacy integration fixtures are not that assessment and retain the generic sampler; the published Course 1 upload validator independently enforces the 60-question bank and 30-question attempt contract.\n  const objectives = slug === "advanced-cybersecurity-ethical-hacking" && count === 30\n    ? COURSE1_ASSESSMENT_OBJECTIVES\n    : undefined;\n  const ids = pickQuestionIds(questions, count, randomInt, objectives);
  const byId = questionMap(questions);
  const optionOrders = createOptionOrders(ids, byId);
  const attemptId = crypto.randomUUID();
  const expiresAt = now + EXAM_TIME_LIMIT_SEC;
  try {
    await env.DB.prepare(
      "INSERT INTO learning_premium_exam_attempts (id, learner_id, course_slug, exam_sha256, pass_mark, question_ids, option_orders_json, started_at, expires_at, answers_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(attemptId, learnerId, slug, row.sha256, Number(exam.passMark), JSON.stringify(ids), JSON.stringify(optionOrders), now, expiresAt, "{}").run();
  } catch (error) {
    // Only recover from the partial unique index. Other database errors must remain visible.
    if (!String(error).includes("UNIQUE constraint failed")) throw error;
    const raced = await findOpenAttempt(env, learnerId, slug, now);
    if (raced && raced.exam_sha256 === row.sha256) return { resumed: true, ...openView(raced, questions, count, now) };
    throw error;
  }
  const attempt: AttemptRow = {
    id: attemptId, learner_id: learnerId, course_slug: slug, exam_sha256: row.sha256, pass_mark: Number(exam.passMark),
    question_ids: JSON.stringify(ids), option_orders_json: JSON.stringify(optionOrders), started_at: now, expires_at: expiresAt, answers_json: "{}", answers_saved_at: null, draft_version: 0,
    submitted_at: null, score_percent: null, passed: null,
  };
  return { resumed: false, ...openView(attempt, questions, count, now) };
}

/** Saves the learner's answers so far. Called on every change, so a dropped connection loses at most the last change. */
export async function saveExamDraft(env: Env, learnerId: string, slugInput: unknown, attemptId: string, body: Record<string, unknown>) {
  const slug = await requireEntitlement(env, learnerId, slugInput);
  const attempt = await loadAttempt(env, learnerId, slug, attemptId);
  if (attempt.submitted_at !== null) throw new HttpError(409, "already_submitted", "This attempt has already been marked. Start a new attempt to sit the exam again.");
  const now = nowSec();
  if (pastGrace(attempt, now)) throw new HttpError(409, "attempt_expired", "The time for this attempt has run out. Your saved answers are being marked.");
  const row = await publishedRow(env, slug, "exam");
  if (!row || row.sha256 !== attempt.exam_sha256) throw new HttpError(409, "exam_updated", "The exam was updated after you started this attempt. Start a new attempt to sit the updated exam.");
  const exam = await loadExam(env, slug);
  const questions = (exam.questions ?? []) as ExamQuestion[];
  assertAttemptMetadata(attempt, exam);
  const byId = questionMap(questions);
  const ids = attemptQuestionIds(attempt, byId, examQuestionCount(exam, questions));
  const allowed = new Set(ids);
  // A save must say what the answers are. A missing field is a bad request, never an instruction to clear the draft.
  const expectedDraftVersion = body.draftVersion;
  if (!Number.isInteger(expectedDraftVersion) || (expectedDraftVersion as number) < 0) {
    throw new HttpError(400, "draft_version_required", "Reload this attempt before saving your answers.");
  }
  if (expectedDraftVersion !== attempt.draft_version) {
    throw new HttpError(409, "draft_conflict", "This exam was updated in another tab. Reload the latest saved answers before continuing.");
  }
  const answers = answersToCanonical(body.answers, allowed, byId, optionOrdersOf(attempt, byId, ids));
  const update = await env.DB.prepare(
    "UPDATE learning_premium_exam_attempts SET answers_json = ?, answers_saved_at = ?, draft_version = draft_version + 1 WHERE id = ? AND submitted_at IS NULL AND draft_version = ?",
  ).bind(JSON.stringify(answers), now, attemptId, expectedDraftVersion).run();
  if ((update as { meta?: { changes?: number } }).meta?.changes === 0) {
    const current = await loadAttempt(env, learnerId, slug, attemptId);
    if (current.submitted_at !== null) throw new HttpError(409, "already_submitted", "This attempt has already been marked.");
    throw new HttpError(409, "draft_conflict", "This exam was updated in another tab. Reload the latest saved answers before continuing.");
  }
  return {
    attemptId,
    savedAt: now,
    draftVersion: (expectedDraftVersion as number) + 1,
    answered: Object.values(answers).filter((v) => v.length > 0).length,
    expiresAt: expiryOf(attempt),
    serverTime: now,
  };
}

/**
 * Returns the attempt in whatever state it is in: open (questions and saved answers), submitted (results with explanations),
 * or an expired attempt that is marked now from its saved answers.
 */
export async function getPremiumAttempt(env: Env, learnerId: string, slugInput: unknown, attemptId: string) {
  const slug = await requireEntitlement(env, learnerId, slugInput);
  const attempt = await loadAttempt(env, learnerId, slug, attemptId);
  const now = nowSec();
  const row = await publishedRow(env, slug, "exam");
  const sameExam = !!row && row.sha256 === attempt.exam_sha256;
  const exam = await loadExam(env, slug);
  const questions = (exam.questions ?? []) as ExamQuestion[];
  const byId = questionMap(questions);
  const expectedCount = examQuestionCount(exam, questions);

  if (attempt.submitted_at !== null) {
    if (attempt.score_percent === null && attempt.passed === null) {
      return { status: "exam_updated" as const, attemptId, courseSlug: slug, serverTime: now };
    }
    if (!sameExam) {
      return { status: "submitted" as const, attemptId, courseSlug: slug, passMark: attempt.pass_mark, scorePercent: attempt.score_percent, passed: attempt.passed === 1, resultsAvailable: false, serverTime: now };
    }
    assertAttemptMetadata(attempt, exam);
    if (!Number.isInteger(attempt.score_percent) || attempt.score_percent! < 0 || attempt.score_percent! > 100 ||
        (attempt.passed !== 0 && attempt.passed !== 1) || !Number.isInteger(attempt.pass_mark) ||
        attempt.pass_mark < 0 || attempt.pass_mark > 100 || !Number.isSafeInteger(attempt.started_at) || attempt.started_at <= 0 ||
        !Number.isSafeInteger(attempt.submitted_at) || attempt.submitted_at! <= 0) {
      throw new HttpError(503, "attempt_integrity_failed", "This exam result could not be verified safely. Contact support before relying on this result.");
    }
    const ids = attemptQuestionIds(attempt, byId, expectedCount);
    const graded = gradeAttempt(ids, byId, parseDraft(attempt, new Set(ids), byId));
    const expectedPassed = graded.scorePercent >= attempt.pass_mark;
    if (graded.scorePercent !== attempt.score_percent || expectedPassed !== (attempt.passed === 1)) {
      throw new HttpError(503, "attempt_integrity_failed", "The saved exam result does not match its recorded answers. Contact support before relying on this result.");
    }
    const answerReviewAvailable = await shouldReleaseAnswerReview(env, learnerId, slug, attempt.exam_sha256, attempt.passed === 1, now);
    // Expiry-driven marking stores the scheduled expiry timestamp; preserve that state on retries.
    const expired = attempt.submitted_at === expiryOf(attempt);
    return resultView(attempt, slug, graded, now, expired, optionOrdersOf(attempt, byId, ids), answerReviewAvailable);
  }

  if (!sameExam) {
    return { status: "exam_updated" as const, attemptId, courseSlug: slug, serverTime: now };
  }
  assertAttemptMetadata(attempt, exam);
  const ids = attemptQuestionIds(attempt, byId, expectedCount);
  if (pastGrace(attempt, now)) {
    const graded = gradeAttempt(ids, byId, parseDraft(attempt, new Set(ids), byId));
    const passed = graded.scorePercent >= attempt.pass_mark;
    const expiredAt = expiryOf(attempt);
    if (!(await markAttempt(env, attemptId, parseDraft(attempt, new Set(ids), byId), graded.scorePercent, passed, expiredAt, attempt.draft_version))) {
      const current = await loadAttempt(env, learnerId, slug, attemptId);
      if (current.submitted_at !== null) return getPremiumAttempt(env, learnerId, slug, attemptId);
      if (current.draft_version !== attempt.draft_version) return openView(current, questions, expectedCount, now);
      throw new HttpError(409, "already_submitted", "This attempt could not be marked. Refresh the attempt and try again.");
    }
    const answerReviewAvailable = await shouldReleaseAnswerReview(env, learnerId, slug, attempt.exam_sha256, passed, now);
    return resultView({ ...attempt, submitted_at: expiredAt, score_percent: graded.scorePercent, passed: passed ? 1 : 0 }, slug, graded, now, true, optionOrdersOf(attempt, byId, ids), answerReviewAvailable);
  }
  return openView(attempt, questions, expectedCount, now);
}

/** Recent attempts for one course, newest first. Used to offer resume and past results. */
export async function listPremiumAttempts(env: Env, learnerId: string, slugInput: unknown) {
  const slug = await requireEntitlement(env, learnerId, slugInput);
  const currentExam = await publishedRow(env, slug, "exam");
  const exam = currentExam ? await loadExam(env, slug) : null;
  const now = nowSec();
  const rows = await env.DB.prepare(
    "SELECT * FROM learning_premium_exam_attempts WHERE learner_id = ? AND course_slug = ? ORDER BY started_at DESC LIMIT 10",
  ).bind(learnerId, slug).all<AttemptRow>();
  return {
    courseSlug: slug,
    timeLimitSec: EXAM_TIME_LIMIT_SEC,
    attempts: (rows.results ?? []).map((a) => {
      if (exam && currentExam && a.exam_sha256 === currentExam.sha256) assertAttemptMetadata(a, exam);
      return {
        attemptId: a.id,
        startedAt: a.started_at,
        expiresAt: expiryOf(a),
        submittedAt: a.submitted_at,
        status: a.submitted_at !== null
          ? a.score_percent === null && a.passed === null ? "superseded" : "submitted"
          : pastGrace(a, now) ? "expired" : "open",
        scorePercent: a.score_percent,
        passed: a.passed === null ? null : a.passed === 1 && a.exam_sha256 === currentExam?.sha256,
        passMark: a.pass_mark,
      };
    }),
    serverTime: now,
  };
}

export async function submitPremiumExam(env: Env, learnerId: string, slugInput: unknown, attemptId: string, body: Record<string, unknown>) {
  const slug = await requireEntitlement(env, learnerId, slugInput);
  const attempt = await loadAttempt(env, learnerId, slug, attemptId);
  // A retried request may arrive after the server committed the first submission but its response was lost.
  // Return the stored result; never re-grade or overwrite it with the retry's request body.
  if (attempt.submitted_at !== null) return getPremiumAttempt(env, learnerId, slug, attemptId);
  const row = await publishedRow(env, slug, "exam");
  if (!row || row.sha256 !== attempt.exam_sha256) {
    throw new HttpError(409, "exam_updated", "The exam was updated after you started this attempt. Start a new attempt to sit the updated exam.");
  }
  const exam = await loadExam(env, slug);
  const questions = (exam.questions ?? []) as ExamQuestion[];
  assertAttemptMetadata(attempt, exam);
  const byId = questionMap(questions);
  const ids = attemptQuestionIds(attempt, byId, examQuestionCount(exam, questions));
  const allowed = new Set(ids);
  const expectedDraftVersion = body.draftVersion;
  if (!Number.isInteger(expectedDraftVersion) || (expectedDraftVersion as number) < 0) {
    throw new HttpError(400, "draft_version_required", "Reload this attempt before submitting your answers.");
  }
  if (expectedDraftVersion !== attempt.draft_version) {
    throw new HttpError(409, "draft_conflict", "Your saved answers changed in another tab. Reload the latest answers before submitting.");
  }
  const now = nowSec();

  // Late submissions are marked from the last saved draft, never from a body sent after the window closed.
  // A submit without an answers field also falls back to the saved draft, so a bad request cannot blank the attempt.
  const late = now > expiryOf(attempt) + EXAM_SUBMIT_GRACE_SEC;
  const orders = optionOrdersOf(attempt, byId, ids);
  const answers = late || body.answers === undefined ? parseDraft(attempt, new Set(ids), byId) : answersToCanonical(body.answers, allowed, byId, orders);
  const graded = gradeAttempt(ids, byId, answers);
  const passed = graded.scorePercent >= attempt.pass_mark;
  const submittedAt = late ? expiryOf(attempt) : now;
  if (!(await markAttempt(env, attemptId, answers, graded.scorePercent, passed, submittedAt, expectedDraftVersion as number))) {
    // Another request may have won the one-time mark. Recover its committed result instead of
    // turning a normal duplicate/network retry into a dead end for the learner.
    const current = await loadAttempt(env, learnerId, slug, attemptId);
    if (current.submitted_at !== null) return getPremiumAttempt(env, learnerId, slug, attemptId);
    if (current.draft_version !== expectedDraftVersion) throw new HttpError(409, "draft_conflict", "Your saved answers changed in another tab. Reload the latest answers before submitting.");
    throw new HttpError(409, "already_submitted", "This attempt could not be marked. Refresh the attempt and try again.");
  }
  const answerReviewAvailable = await shouldReleaseAnswerReview(env, learnerId, slug, attempt.exam_sha256, passed, now);
  return resultView({ ...attempt, submitted_at: submittedAt, score_percent: graded.scorePercent, passed: passed ? 1 : 0 }, slug, graded, now, late, orders, answerReviewAvailable);
}