// Boztik Learning Hub — server-side assessments.
// Questions, correct answers and option order live ONLY here / in D1. A browser receives question text and the
// shuffled option strings for an in-progress attempt, and later a percentage breakdown — never the answer key.
import type { Env } from "../types";
import { HttpError } from "../types";
import { ATTEMPT_TIME_LIMIT_SEC, MAX_SUBMITTED_ATTEMPTS_PER_DAY, getCourse, hashLearningEmail, newRowId, nowSec, randomCode, type Learner } from "./core";
import { buildPractical, markPractical } from "./practical-data";
import type { CourseRules, ExamQuestion } from "./types";
import { loadExamBank } from "./exam-bank-store";

// Static imports keep the banks inside the Worker bundle (no dynamic import, no public URL).
import * as aiExam from "./exams/practical-ai-productivity";
import * as cyberExam from "./exams/cybersecurity-digital-safety";
import * as dataExam from "./exams/data-analysis-spreadsheets";
import * as workplaceExam from "./exams/advanced-workplace-productivity";
import * as marketingExam from "./exams/digital-marketing-social-media";
import * as projectExam from "./exams/project-management-coordination";
import * as addedExam1 from "./exams/graphic-design-fundamentals";
import * as addedExam2 from "./exams/small-business-entrepreneurship";
import * as addedExam3 from "./exams/career-launch-professional-readiness";

const BANKS: Record<string, ExamQuestion[]> = {
  "practical-ai-productivity": aiExam.questions,
  "cybersecurity-digital-safety": cyberExam.questions,
  "data-analysis-spreadsheets": dataExam.questions,
  "advanced-workplace-productivity": workplaceExam.questions,
  "digital-marketing-social-media": marketingExam.questions,
  "project-management-coordination": projectExam.questions,
  "graphic-design-fundamentals": addedExam1.questions,
  "small-business-entrepreneurship": addedExam2.questions,
  "career-launch-professional-readiness": addedExam3.questions,
};
export function bankFor(slug: string): ExamQuestion[] {
  const bank = BANKS[slug];
  if (!bank) throw new HttpError(404, "exam_not_found", "This course has no assessment yet.");
  return bank;
}

// ---------------------------------------------------------------------------
// Seeded shuffle (deterministic given the stored seed, so a refresh shows the same order)
// ---------------------------------------------------------------------------
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
function mulberry32(a: number): () => number {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function shuffled<T>(items: readonly T[], rand: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

interface AttemptRow {
  id: string; learner_id: string; course_slug: string; bank_version: string | null; status: "in_progress" | "submitted" | "expired";
  seed: string; question_order: string; option_orders: string; started_at: number; expires_at: number;
  submitted_at: number | null; written_correct: number | null; written_total: number | null; written_percent: number | null;
  module_breakdown: string | null; practical_seed: string | null; practical_correct: number | null; practical_total: number | null;
  practical_percent: number | null; practical_detail: string | null; passed: number | null;
}

export interface AttemptView {
  attemptId: string;
  courseSlug: string;
  startedAt: number;
  expiresAt: number;
  passMark: number;
  practicalPassMark: number | null;
  questions: { id: string; kind: ExamQuestion["kind"]; prompt: string; options: string[]; multi: boolean }[];
  practical: null | { csv: string; tasks: { id: string; kind: string; prompt: string; hint: string }[] };
}

async function lessonsRemaining(env: Env, learnerId: string, course: CourseRules): Promise<number> {
  const done = await env.DB.prepare("SELECT lesson_id FROM learning_progress WHERE learner_id = ? AND course_slug = ?")
    .bind(learnerId, course.slug).all<{ lesson_id: string }>();
  // Only ids that still exist in the course count (a lesson removed later must not unlock early or block forever).
  const valid = new Set(course.lessonIds);
  const n = (done.results ?? []).filter((r) => valid.has(r.lesson_id)).length;
  return course.lessonIds.length - n;
}

async function viewOf(env: Env, row: AttemptRow, course: CourseRules): Promise<AttemptView> {
  const source = row.bank_version ? await loadExamBank(env, course.slug, row.bank_version) : null;
  const bank = new Map((source?.questions ?? bankFor(course.slug)).map((q) => [q.id, q]));
  const order = JSON.parse(row.question_order) as string[];
  const optionOrders = JSON.parse(row.option_orders) as Record<string, number[]>;
  const questions = order.map((id) => {
    const q = bank.get(id)!;
    const perm = optionOrders[id] ?? q.options.map((_, i) => i);
    return { id, kind: q.kind, prompt: q.prompt, options: perm.map((i) => q.options[i]!), multi: q.correct.length > 1 };
  });
  let practical: AttemptView["practical"] = null;
  if (row.practical_seed) {
    const p = buildPractical(row.practical_seed);
    practical = { csv: p.csv, tasks: p.tasks.map((t) => ({ id: t.id, kind: t.kind, prompt: t.prompt, hint: t.hint })) };
  }
  return {
    attemptId: row.id, courseSlug: course.slug, startedAt: row.started_at, expiresAt: row.expires_at,
    passMark: course.passMark, practicalPassMark: course.practicalPassMark, questions, practical,
  };
}

export async function startAttempt(env: Env, learner: Learner, slug: string): Promise<AttemptView> {
  const course = getCourse(slug);
  const enrol = await env.DB.prepare("SELECT 1 AS x FROM learning_enrolments WHERE learner_id = ? AND course_slug = ?")
    .bind(learner.id, slug).first();
  if (!enrol) throw new HttpError(409, "not_enrolled", "Enrol in this course first.");
  const remaining = await lessonsRemaining(env, learner.id, course);
  if (remaining > 0) {
    throw new HttpError(409, "lessons_incomplete", `Finish the remaining ${remaining} lesson${remaining === 1 ? "" : "s"} to unlock the assessment.`, { remaining });
  }
  const now = nowSec();
  let verifiedEmailHash: string | null = null;
  if (course.attemptPolicy?.requireVerifiedEmail) {
    if (!learner.email) throw new HttpError(403, "email_verification_required", "Verify an email address before starting this assessment.");
    verifiedEmailHash = await hashLearningEmail(env, "email:v1:" + learner.email.trim().toLowerCase());
    const verified = await env.DB.prepare("SELECT 1 AS x FROM learning_learner_emails WHERE learner_id = ? AND email_hash = ?")
      .bind(learner.id, verifiedEmailHash).first();
    if (!verified) throw new HttpError(403, "email_verification_required", "Verify an email address before starting this assessment.");
  }
  // Resume an open attempt rather than creating a second one.
  const open = await env.DB.prepare("SELECT * FROM learning_attempts WHERE learner_id = ? AND course_slug = ? AND status = 'in_progress' ORDER BY started_at DESC LIMIT 1")
    .bind(learner.id, slug).first<AttemptRow>();
  if (open) {
    if (open.expires_at + 15 * 60 > now) return await viewOf(env, open, course);
    await env.DB.prepare("UPDATE learning_attempts SET status = 'expired' WHERE id = ? AND status = 'in_progress'").bind(open.id).run();
  }
  // Only load the active private bank after enrolment/unlock checks and after confirming
  // there is no existing attempt to resume. This avoids unnecessary sensitive reads.
  const activeBank = env.LEARNING_EXAM_BANKS_D1?.trim() === "1" ? await loadExamBank(env, slug) : null;
  const bankVersion = activeBank?.version ?? null;
  const bank = activeBank?.questions ?? bankFor(slug);
  if (verifiedEmailHash) {
    const otherOpen = await env.DB.prepare(
      `SELECT a.learner_id FROM learning_exam_ledger l
         JOIN learning_attempts a ON a.id = l.attempt_id
        WHERE l.email_hash = ? AND l.course_slug = ? AND a.status = 'in_progress' AND a.expires_at + 15 * 60 > ?
        LIMIT 1`,
    ).bind(verifiedEmailHash, slug, now).first<{ learner_id: string }>();
    if (otherOpen && otherOpen.learner_id !== learner.id) {
      throw new HttpError(409, "assessment_in_progress_elsewhere", "An assessment is already in progress for this verified email in another private session. Resume it there or wait for it to expire.");
    }
  }
  const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM learning_attempts WHERE learner_id = ? AND course_slug = ? AND started_at > ? AND status <> 'expired'")
    .bind(learner.id, slug, now - 86400).first<{ n: number }>();
  if ((recent?.n ?? 0) >= MAX_SUBMITTED_ATTEMPTS_PER_DAY) {
    throw new HttpError(429, "attempt_limit", "You have used today's attempts for this course. Review the lessons and try again tomorrow.", { retry_after: 3600 });
  }
  const seed = randomCode(20);
  const rand = mulberry32(fnv1a(seed));
  // New courses draw a balanced 30-question sample from the larger private bank.
  // Existing courses have no questionsPerAttempt override and retain their original full-bank exam.
  let order: string[];
  if (course.questionsPerAttempt) {
    const perModule = Math.floor(course.questionsPerAttempt / course.moduleIds.length);
    const remainder = course.questionsPerAttempt % course.moduleIds.length;
    const moduleOrder = shuffled(course.moduleIds, rand);
    const selected: string[] = [];
    for (let i = 0; i < moduleOrder.length; i++) {
      const moduleId = moduleOrder[i]!;
      const candidates = shuffled(bank.filter((q) => q.module === moduleId), rand);
      const take = perModule + (i < remainder ? 1 : 0);
      if (candidates.length < take) throw new HttpError(500, "exam_bank_invalid", "The assessment question bank is not configured correctly.");
      selected.push(...candidates.slice(0, take).map((q) => q.id));
    }
    order = shuffled(selected, rand);
  } else {
    order = shuffled(bank.map((q) => q.id), rand);
  }
  const selectedIds = new Set(order);
  const optionOrders: Record<string, number[]> = {};
  for (const q of bank) {
    if (!selectedIds.has(q.id)) continue;
    const idx = q.options.map((_, i) => i);
    optionOrders[q.id] = q.kind === "truefalse" ? idx : shuffled(idx, rand); // True/False keep their natural order
  }
  const practicalSeed = course.practicalPassMark != null ? randomCode(14) : null;
  const id = newRowId();
  if (verifiedEmailHash && course.attemptPolicy) {
    // D1 batch is transactional: the guarded attempt insert and its email ledger row commit together.
    // Expired and abandoned attempts still consume an allowance, so creating fresh private links cannot reset the cap.
    const writes = await env.DB.batch([
      // Expire stale attempts across every private learner link sharing this verified email.
      // The same-learner cleanup above cannot see abandoned attempts created through another link.
      env.DB.prepare(
        `UPDATE learning_attempts SET status = 'expired'
          WHERE status = 'in_progress'
            AND expires_at + 15 * 60 <= ?
            AND id IN (
              SELECT a.id FROM learning_exam_ledger l
                JOIN learning_attempts a ON a.id = l.attempt_id
               WHERE l.email_hash = ? AND l.course_slug = ?
            )`,
      ).bind(now, verifiedEmailHash, slug),
      env.DB.prepare(
        `INSERT INTO learning_attempts (id, learner_id, course_slug, status, seed, question_order, option_orders, started_at, expires_at, practical_seed, bank_version)
         SELECT ?1, ?2, ?3, 'in_progress', ?4, ?5, ?6, ?7, ?8, ?9, ?10
         WHERE (SELECT COUNT(*) FROM learning_exam_ledger WHERE email_hash = ?11 AND course_slug = ?3)
               < ?12 + COALESCE((SELECT SUM(extra_attempts) FROM learning_exam_allowances WHERE email_hash = ?11 AND course_slug = ?3), 0)
           AND EXISTS (SELECT 1 FROM learning_learner_emails WHERE learner_id = ?13 AND email_hash = ?11)
           AND (SELECT COUNT(*) FROM learning_attempts
                 WHERE learner_id = ?13 AND course_slug = ?3 AND started_at > ?7 AND status <> 'expired') < ?14
           AND NOT EXISTS (
             SELECT 1 FROM learning_exam_ledger l
               JOIN learning_attempts a ON a.id = l.attempt_id
              WHERE l.email_hash = ?11 AND l.course_slug = ?3
                AND a.status = 'in_progress' AND a.expires_at + 15 * 60 > ?7
           )`,
      ).bind(id, learner.id, slug, seed, JSON.stringify(order), JSON.stringify(optionOrders), now, now + ATTEMPT_TIME_LIMIT_SEC, practicalSeed, bankVersion, verifiedEmailHash, course.attemptPolicy.maxAttempts, learner.id, MAX_SUBMITTED_ATTEMPTS_PER_DAY),
      env.DB.prepare(
        `INSERT INTO learning_exam_ledger (email_hash, course_slug, attempt_id, started_at)
         SELECT ?1, ?2, ?3, ?4
         WHERE EXISTS (SELECT 1 FROM learning_attempts WHERE id = ?3 AND learner_id = ?5 AND course_slug = ?2)`,
      ).bind(verifiedEmailHash, slug, id, now, learner.id),
      env.DB.prepare(
        "UPDATE learning_verified_emails SET last_used_at = ? WHERE email_hash = ? AND EXISTS (SELECT 1 FROM learning_exam_ledger WHERE attempt_id = ?)",
      ).bind(now, verifiedEmailHash, id),
    ]);
    // Batch order: [stale-attempt cleanup, attempt insert, ledger insert, last-used update].
    // Cleanup can legitimately affect zero or many rows; only the guarded attempt insert
    // determines whether this start succeeded.
    if ((writes[1]?.meta?.changes ?? 0) !== 1) {
      // Re-check after the atomic insert guard: another private link may have won the race
      // between the earlier friendly pre-check and this transaction.
      const active = await env.DB.prepare(
        `SELECT a.* FROM learning_exam_ledger l
           JOIN learning_attempts a ON a.id = l.attempt_id
          WHERE l.email_hash = ? AND l.course_slug = ? AND a.status = 'in_progress'
            AND a.expires_at + 15 * 60 > ? LIMIT 1`,
      ).bind(verifiedEmailHash, slug, now).first<AttemptRow>();
      if (active) {
        if (active.learner_id === learner.id) return await viewOf(env, active, course);
        throw new HttpError(409, "assessment_in_progress_elsewhere", "An assessment is already in progress for this verified email in another private session. Resume it there or wait for it to expire.");
      }
      throw new HttpError(429, "attempt_limit", "You have used all " + course.attemptPolicy.maxAttempts + " assessment attempts allowed for this course with this verified email. Please contact Boztik if you believe this is an error.");
    }
    if ((writes[2]?.meta?.changes ?? 0) !== 1) throw new HttpError(500, "attempt_ledger_failed", "We could not safely record this assessment attempt. Please try again.");
  } else {
    // Guard the insert in the database, not only in the earlier read. Two tabs can
    // otherwise both observe "no open attempt" and create parallel assessments.
    const writes = await env.DB.batch([
      env.DB.prepare(
        `UPDATE learning_attempts SET status = 'expired'
          WHERE learner_id = ? AND course_slug = ? AND status = 'in_progress'
            AND expires_at + 15 * 60 <= ?`,
      ).bind(learner.id, slug, now),
      env.DB.prepare(
        `INSERT INTO learning_attempts (id, learner_id, course_slug, status, seed, question_order, option_orders, started_at, expires_at, practical_seed, bank_version)
         SELECT ?1, ?2, ?3, 'in_progress', ?4, ?5, ?6, ?7, ?8, ?9, ?10
          WHERE NOT EXISTS (
            SELECT 1 FROM learning_attempts
             WHERE learner_id = ?2 AND course_slug = ?3 AND status = 'in_progress'
               AND expires_at + 15 * 60 > ?7
          )
            AND (SELECT COUNT(*) FROM learning_attempts
                  WHERE learner_id = ?2 AND course_slug = ?3 AND started_at > ?7 AND status <> 'expired') < ?11`,
      ).bind(id, learner.id, slug, seed, JSON.stringify(order), JSON.stringify(optionOrders), now, now + ATTEMPT_TIME_LIMIT_SEC, practicalSeed, bankVersion, MAX_SUBMITTED_ATTEMPTS_PER_DAY),
    ]);
    if ((writes[1]?.meta?.changes ?? 0) !== 1) {
      // A concurrent tab may have created the attempt after our initial read.
      const active = await env.DB.prepare(
        `SELECT * FROM learning_attempts
          WHERE learner_id = ? AND course_slug = ? AND status = 'in_progress'
            AND expires_at + 15 * 60 > ? ORDER BY started_at DESC LIMIT 1`,
      ).bind(learner.id, slug, now).first<AttemptRow>();
      if (active) return await viewOf(env, active, course);
      const recentCount = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM learning_attempts WHERE learner_id = ? AND course_slug = ? AND started_at > ? AND status <> 'expired'",
      ).bind(learner.id, slug, now - 86400).first<{ n: number }>();
      if ((recentCount?.n ?? 0) >= MAX_SUBMITTED_ATTEMPTS_PER_DAY) {
        throw new HttpError(429, "attempt_limit", "You have used today's attempts for this course. Review the lessons and try again tomorrow.", { retry_after: 3600 });
      }
      throw new HttpError(409, "assessment_start_conflict", "Another assessment start is being processed. Please try again.");
    }
  }
  const row = await env.DB.prepare("SELECT * FROM learning_attempts WHERE id = ?").bind(id).first<AttemptRow>();
  return await viewOf(env, row!, course);
}

export async function getOpenAttempt(env: Env, learner: Learner, attemptId: string): Promise<AttemptView> {
  const row = await ownedAttempt(env, learner, attemptId);
  if (row.status !== "in_progress") throw new HttpError(409, "attempt_closed", "This attempt has already been submitted.");
  if (row.expires_at + 15 * 60 <= nowSec()) {
    // Persist the terminal state when a learner returns to an expired attempt.
    // This keeps stored lifecycle state consistent with the list and submit paths.
    await env.DB.prepare("UPDATE learning_attempts SET status = 'expired' WHERE id = ? AND status = 'in_progress'")
      .bind(row.id).run();
    throw new HttpError(410, "attempt_expired", "This attempt timed out. Start a new one.");
  }
  return await viewOf(env, row, getCourse(row.course_slug));
}

async function ownedAttempt(env: Env, learner: Learner, attemptId: string): Promise<AttemptRow> {
  if (typeof attemptId !== "string" || !/^[a-z0-9]{16}$/.test(attemptId)) throw new HttpError(404, "attempt_not_found", "Attempt not found.");
  const row = await env.DB.prepare("SELECT * FROM learning_attempts WHERE id = ? AND learner_id = ?").bind(attemptId, learner.id).first<AttemptRow>();
  if (!row) throw new HttpError(404, "attempt_not_found", "Attempt not found.");
  return row;
}

// ---------------------------------------------------------------------------
// Marking
// ---------------------------------------------------------------------------
export interface AttemptResult {
  attemptId: string;
  courseSlug: string;
  passed: boolean;
  written: { correct: number; total: number; percent: number; passMark: number; passed: boolean };
  modules: Record<string, { correct: number; total: number; percent: number }>;
  practical: null | { correct: number; total: number; percent: number; passMark: number; passed: boolean; perTask: Record<string, boolean> };
  submittedAt: number;
  certificateId: string | null;
}

function parseAnswers(raw: unknown, valid: Map<string, number>): Map<string, number[]> {
  const out = new Map<string, number[]>();
  if (raw == null) return out;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, "invalid_answers", "Answers must be an object.");
  for (const [qid, v] of Object.entries(raw as Record<string, unknown>)) {
    const optionCount = valid.get(qid);
    if (optionCount === undefined) throw new HttpError(400, "invalid_answers", "Unknown question in submission.");
    if (!Array.isArray(v) || v.length > optionCount) throw new HttpError(400, "invalid_answers", "Invalid answer format.");
    const picks = new Set<number>();
    for (const n of v) {
      if (!Number.isInteger(n) || (n as number) < 0 || (n as number) >= optionCount) throw new HttpError(400, "invalid_answers", "Invalid answer format.");
      picks.add(n as number);
    }
    out.set(qid, [...picks]);
  }
  return out;
}

export async function submitAttempt(env: Env, learner: Learner, attemptId: string, body: Record<string, unknown>): Promise<AttemptResult> {
  const row = await ownedAttempt(env, learner, attemptId);
  const course = getCourse(row.course_slug);
  // A learner may retry after a slow response or lost connection. Return the persisted
  // result for an already-submitted attempt instead of turning a successful submission
  // into a misleading error. Ownership is still enforced by ownedAttempt().
  if (row.status === "submitted") return getResult(env, learner, attemptId);
  const now = nowSec();
  if (row.status === "expired" || row.expires_at + 15 * 60 <= now) {
    await env.DB.prepare("UPDATE learning_attempts SET status = 'expired' WHERE id = ? AND status = 'in_progress'").bind(row.id).run();
    throw new HttpError(410, "attempt_expired", "This attempt timed out. Start a new one.");
  }
  const bank = row.bank_version ? (await loadExamBank(env, course.slug, row.bank_version)).questions : bankFor(course.slug);
  // A minimum server-measured duration blocks instant/replayed submissions without trusting a client timer.
  // Three seconds per delivered question, with a 60-second floor, is a conservative baseline.
  const minimumDurationSec = Math.max(60, JSON.parse(row.question_order).length * 3);
  if (now - row.started_at < minimumDurationSec) {
    throw new HttpError(409, "assessment_too_fast", "Please spend more time reviewing and answering the assessment before submitting.", {
      minimum_duration_seconds: minimumDurationSec,
      elapsed_seconds: Math.max(0, now - row.started_at),
      remaining_seconds: minimumDurationSec - Math.max(0, now - row.started_at),
    });
  }
  const byId = new Map(bank.map((q) => [q.id, q]));
  const order = JSON.parse(row.question_order) as string[];
  const optionOrders = JSON.parse(row.option_orders) as Record<string, number[]>;
  const optionCounts = new Map(order.map((id) => [id, byId.get(id)!.options.length]));
  const answers = parseAnswers(body.answers, optionCounts);

  const modules: AttemptResult["modules"] = {};
  for (const m of course.moduleIds) modules[m] = { correct: 0, total: 0, percent: 0 };
  let correct = 0;
  for (const id of order) {
    const q = byId.get(id)!;
    const perm = optionOrders[id] ?? q.options.map((_, i) => i);
    const picked = new Set((answers.get(id) ?? []).map((displayed) => perm[displayed]!)); // displayed index → original index
    const want = new Set(q.correct);
    const ok = picked.size === want.size && [...picked].every((i) => want.has(i));
    const m = modules[q.module] ?? (modules[q.module] = { correct: 0, total: 0, percent: 0 });
    m.total++;
    if (ok) { correct++; m.correct++; }
  }
  for (const m of Object.values(modules)) m.percent = m.total ? Math.round((m.correct / m.total) * 100) : 0;
  const total = order.length;
  const writtenPassed = correct * 100 >= course.passMark * total;
  const roundedPct = Math.round((correct / total) * 100);
  const writtenPercent = writtenPassed ? roundedPct : Math.min(roundedPct, course.passMark - 1);

  let practical: AttemptResult["practical"] = null;
  if (course.practicalPassMark != null && row.practical_seed) {
    const submitted = body.practical && typeof body.practical === "object" && !Array.isArray(body.practical) ? (body.practical as Record<string, unknown>) : {};
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(submitted)) {
      if (!/^p\d{1,2}$/.test(k)) continue;
      if (typeof v === "string") clean[k] = v.slice(0, 80);
      else if (typeof v === "number" && Number.isFinite(v)) clean[k] = v;
    }
    const r = markPractical(row.practical_seed, clean);
    const pPassed = r.correct * 100 >= course.practicalPassMark * r.total;
    const pRounded = r.percent;
    practical = {
      correct: r.correct, total: r.total, percent: pPassed ? pRounded : Math.min(pRounded, course.practicalPassMark - 1),
      passMark: course.practicalPassMark, passed: pPassed, perTask: r.perTask,
    };
  }
  const passed = writtenPassed && (practical ? practical.passed : true);

  // Atomic close: only one concurrent submission can flip in_progress → submitted.
  // Commit the assessment result and its learner-facing course completion state together.
  // Without a batch, a transient failure between these writes can leave a passed attempt
  // recorded while the course still appears incomplete in the learner dashboard.
  const writes = await env.DB.batch([
    env.DB.prepare(
      `UPDATE learning_attempts SET status = 'submitted', submitted_at = ?2, written_correct = ?3, written_total = ?4, written_percent = ?5,
         module_breakdown = ?6, practical_correct = ?7, practical_total = ?8, practical_percent = ?9, practical_detail = ?10, passed = ?11
       WHERE id = ?1 AND status = 'in_progress'`,
    ).bind(row.id, now, correct, total, writtenPercent, JSON.stringify(modules),
      practical?.correct ?? null, practical?.total ?? null, practical?.percent ?? null, practical ? JSON.stringify(practical.perTask) : null, passed ? 1 : 0),
    env.DB.prepare(
      `UPDATE learning_enrolments
          SET last_activity_at = ?3, completed_at = CASE WHEN ?4 = 1 AND completed_at IS NULL THEN ?3 ELSE completed_at END
        WHERE learner_id = ?1 AND course_slug = ?2
          AND EXISTS (SELECT 1 FROM learning_attempts WHERE id = ?5 AND learner_id = ?1 AND course_slug = ?2 AND status = 'submitted' AND passed = 1)`,
    ).bind(learner.id, course.slug, now, passed ? 1 : 0, row.id),
  ]);
  const res = writes[0];
  if (!res?.meta || res.meta.changes !== 1) {
    // Another request may have won the atomic transition. If it submitted successfully,
    // make this retry idempotent; otherwise preserve the closed-attempt conflict.
    const current = await env.DB.prepare("SELECT status FROM learning_attempts WHERE id = ? AND learner_id = ?")
      .bind(row.id, learner.id).first<{ status: string }>();
    if (current?.status === "submitted") return getResult(env, learner, attemptId);
    throw new HttpError(409, "attempt_closed", "This attempt is no longer available for submission.");
  }

  return {
    attemptId: row.id, courseSlug: course.slug, passed,
    written: { correct, total, percent: writtenPercent, passMark: course.passMark, passed: writtenPassed },
    modules, practical, submittedAt: now, certificateId: null,
  };
}

export async function getResult(env: Env, learner: Learner, attemptId: string): Promise<AttemptResult> {
  const row = await ownedAttempt(env, learner, attemptId);
  if (row.status !== "submitted") throw new HttpError(409, "attempt_open", "This attempt has not been submitted yet.");
  const course = getCourse(row.course_slug);
  const cert = await env.DB.prepare("SELECT certificate_id FROM learning_certificates WHERE attempt_id = ?").bind(row.id).first<{ certificate_id: string }>();
  const pPassed = course.practicalPassMark != null && row.practical_correct != null && row.practical_total
    ? row.practical_correct * 100 >= course.practicalPassMark * row.practical_total : false;
  return {
    attemptId: row.id, courseSlug: course.slug, passed: row.passed === 1,
    written: {
      correct: row.written_correct ?? 0, total: row.written_total ?? 0, percent: row.written_percent ?? 0, passMark: course.passMark,
      passed: (row.written_correct ?? 0) * 100 >= course.passMark * (row.written_total ?? 1),
    },
    modules: row.module_breakdown ? JSON.parse(row.module_breakdown) : {},
    practical: course.practicalPassMark != null && row.practical_total != null
      ? { correct: row.practical_correct ?? 0, total: row.practical_total, percent: row.practical_percent ?? 0, passMark: course.practicalPassMark, passed: pPassed, perTask: row.practical_detail ? JSON.parse(row.practical_detail) : {} }
      : null,
    submittedAt: row.submitted_at ?? 0, certificateId: cert?.certificate_id ?? null,
  };
}

export async function listAttempts(env: Env, learner: Learner, slug: string): Promise<{ attemptId: string; status: string; startedAt: number; submittedAt: number | null; writtenPercent: number | null; practicalPercent: number | null; passed: boolean | null }[]> {
  getCourse(slug);
  // An in-progress attempt past its 15-minute grace period is dead even before a later start marks it expired:
  // listing it would offer "Resume" and hide the reapplication panel.
  const rows = await env.DB.prepare("SELECT id, status, started_at, submitted_at, written_percent, practical_percent, passed FROM learning_attempts WHERE learner_id = ? AND course_slug = ? AND status <> 'expired' AND NOT (status = 'in_progress' AND expires_at + 15 * 60 <= ?) ORDER BY started_at DESC LIMIT 20")
    .bind(learner.id, slug, nowSec()).all<{ id: string; status: string; started_at: number; submitted_at: number | null; written_percent: number | null; practical_percent: number | null; passed: number | null }>();
  return (rows.results ?? []).map((r) => ({
    attemptId: r.id, status: r.status, startedAt: r.started_at, submittedAt: r.submitted_at,
    writtenPercent: r.written_percent, practicalPercent: r.practical_percent, passed: r.passed == null ? null : r.passed === 1,
  }));
}
