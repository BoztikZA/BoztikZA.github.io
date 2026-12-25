// Boztik Learning Premium: final exam. Sampling, server-side grading and explanations.
// The bank is private R2 content. Answers and explanations are returned only after an attempt is submitted.
import type { Env } from "../../types";
import { HttpError } from "../../types";
import { nowSec } from "../core";
import { requireEntitlement } from "./entitlements";
import { loadExam, publishedRow } from "./content";

type ExamQuestion = { id: string; module: string; kind: string; prompt: string; options: string[]; correct: number[]; explain: string };
type AttemptRow = { id: string; learner_id: string; course_slug: string; exam_sha256: string; pass_mark: number; question_ids: string; started_at: number; submitted_at: number | null; score_percent: number | null; passed: number | null };

const MAX_OPTIONS = 6;

/** What a learner sees before submitting: no answers, no explanations. */
export function examQuestionView(q: ExamQuestion) {
  return { id: q.id, module: q.module, kind: q.kind, prompt: q.prompt, options: q.options };
}

/** Random integer in [0, max) from the platform's cryptographic source. */
function randomInt(max: number): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0]! % max;
}

/**
 * Picks `count` questions, spreading them across modules so that every module is represented as evenly as possible.
 * Within a module, questions are shuffled with a Fisher-Yates pass using the platform random source.
 */
export function pickQuestionIds(questions: ExamQuestion[], count: number): string[] {
  const byModule = new Map<string, ExamQuestion[]>();
  for (const q of questions) {
    const list = byModule.get(q.module) ?? [];
    list.push(q);
    byModule.set(q.module, list);
  }
  const queues = [...byModule.values()].map((list) => {
    const copy = [...list];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [copy[i], copy[j]] = [copy[j]!, copy[i]!];
    }
    return copy;
  });
  const picked: string[] = [];
  let round = 0;
  while (picked.length < count && queues.some((q) => q.length)) {
    for (const queue of queues) {
      if (picked.length >= count) break;
      const next = queue.shift();
      if (next) picked.push(next.id);
    }
    round++;
    if (round > 10_000) break;
  }
  return picked;
}

/** Grades one answer. The answer must match the correct set exactly; a partial match of a multi-answer question is wrong. */
export function isAnswerCorrect(q: ExamQuestion, chosen: number[]): boolean {
  const a = [...new Set(chosen)].sort((x, y) => x - y);
  const b = [...q.correct].sort((x, y) => x - y);
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export function validateAnswers(input: unknown, allowedIds: Set<string>, questions: Map<string, ExamQuestion>): Record<string, number[]> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new HttpError(400, "answers_required", "Send your answers as an object keyed by question id.");
  const out: Record<string, number[]> = {};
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

export async function startPremiumExam(env: Env, learnerId: string, slugInput: unknown) {
  const slug = await requireEntitlement(env, learnerId, slugInput);
  const row = await publishedRow(env, slug, "exam");
  if (!row) throw new HttpError(503, "exam_not_published", "The exam for this course is not available yet.");
  const exam = await loadExam(env, slug);
  const questions = (exam.questions ?? []) as ExamQuestion[];
  const count = Math.min(Number(exam.questionsPerAttempt) || questions.length, questions.length);
  const ids = pickQuestionIds(questions, count);
  const attemptId = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO learning_premium_exam_attempts (id, learner_id, course_slug, exam_sha256, pass_mark, question_ids, started_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).bind(attemptId, learnerId, slug, row.sha256, Number(exam.passMark), JSON.stringify(ids), nowSec()).run();
  const byId = new Map(questions.map((q) => [q.id, q]));
  return {
    attemptId,
    courseSlug: slug,
    passMark: Number(exam.passMark),
    questionCount: ids.length,
    questions: ids.map((id) => examQuestionView(byId.get(id)!)),
  };
}

export async function submitPremiumExam(env: Env, learnerId: string, slugInput: unknown, attemptId: string, body: Record<string, unknown>) {
  const slug = await requireEntitlement(env, learnerId, slugInput);
  const attempt = await env.DB.prepare("SELECT * FROM learning_premium_exam_attempts WHERE id = ? AND learner_id = ? AND course_slug = ?")
    .bind(attemptId, learnerId, slug).first<AttemptRow>();
  if (!attempt) throw new HttpError(404, "attempt_not_found", "That exam attempt does not exist.");
  if (attempt.submitted_at !== null) throw new HttpError(409, "already_submitted", "This attempt has already been marked. Start a new attempt to sit the exam again.");
  const row = await publishedRow(env, slug, "exam");
  if (!row || row.sha256 !== attempt.exam_sha256) {
    throw new HttpError(409, "exam_updated", "The exam was updated after you started this attempt. Start a new attempt to sit the updated exam.");
  }
  const exam = await loadExam(env, slug);
  const all = (exam.questions ?? []) as ExamQuestion[];
  const byId = new Map(all.map((q) => [q.id, q]));
  const ids = JSON.parse(attempt.question_ids) as string[];
  const allowed = new Set(ids);
  const answers = validateAnswers(body.answers ?? {}, allowed, byId);

  const results = ids.map((id) => {
    const q = byId.get(id)!;
    const chosen = answers[id] ?? [];
    const correct = isAnswerCorrect(q, chosen);
    return { id, module: q.module, kind: q.kind, prompt: q.prompt, options: q.options, chosen, correct, correctIndexes: q.correct, explain: q.explain };
  });
  const correctCount = results.filter((r) => r.correct).length;
  const scorePercent = Math.round((100 * correctCount) / results.length);
  const passed = scorePercent >= attempt.pass_mark;

  // The WHERE clause makes marking a one-time event even if two submissions arrive together.
  const update = await env.DB.prepare(
    "UPDATE learning_premium_exam_attempts SET submitted_at = ?, score_percent = ?, passed = ? WHERE id = ? AND submitted_at IS NULL",
  ).bind(nowSec(), scorePercent, passed ? 1 : 0, attemptId).run();
  const changes = (update as { meta?: { changes?: number } }).meta?.changes;
  if (changes === 0) throw new HttpError(409, "already_submitted", "This attempt has already been marked. Start a new attempt to sit the exam again.");

  const byModule: Record<string, { total: number; correct: number }> = {};
  for (const r of results) {
    const m = (byModule[r.module] ??= { total: 0, correct: 0 });
    m.total++;
    if (r.correct) m.correct++;
  }
  return { attemptId, courseSlug: slug, scorePercent, passMark: attempt.pass_mark, passed, correctCount, total: results.length, byModule, results };
}
