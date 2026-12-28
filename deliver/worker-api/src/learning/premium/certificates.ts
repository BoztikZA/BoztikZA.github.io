// Premium certificate issuance. Eligibility is checked against the exact currently published course and exam versions.
import type { Env } from "../../types";
import { HttpError } from "../../types";
import { cleanName, newCertificateId, newRowId, nowSec, type Learner } from "../core";
import { verifyUrlFor, type CertificateSummary } from "../certificates";
import { loadCourseWithVersion, publishedRow } from "./content";
import { premiumCourseProgress, type PremiumCourse } from "./progress";
import { getPremiumCourse } from "./catalogue";
import { hasActiveEntitlement } from "./entitlements";
import { getPremiumAttempt } from "./exam";

type PremiumAttempt = {
  id: string;
  learner_id: string;
  course_slug: string;
  exam_sha256: string;
  pass_mark: number;
  started_at: number;
  submitted_at: number | null;
  score_percent: number | null;
  passed: number | null;
};

function lessonIdsOf(course: Record<string, any>): string[] {
  return (course.modules ?? []).flatMap((module: Record<string, any>) =>
    (module.lessons ?? []).map((lesson: Record<string, any>) => lesson.id).filter((id: unknown): id is string => typeof id === "string" && id.length > 0),
  );
}

function premiumSummary(env: Env, row: {
  certificate_id: string; course_slug: string; course_title: string; learner_name: string; score_percent: number;
  pass_mark: number; certificate_wording: "achievement" | "completion"; issued_at: number; public_details: number; revoked_at: number | null;
}): CertificateSummary {
  return {
    certificateId: row.certificate_id,
    courseSlug: row.course_slug,
    courseTitle: row.course_title,
    learnerName: row.learner_name,
    scorePercent: row.score_percent,
    practicalPercent: null,
    passMark: row.pass_mark,
    certificateWording: row.certificate_wording,
    issuedAt: row.issued_at,
    publicDetails: row.public_details === 1,
    revoked: row.revoked_at !== null,
    verifyUrl: verifyUrlFor(env, row.certificate_id),
    source: "premium",
  };
}

const storedCertificate = (env: Env, learnerId: string, attemptId: string) =>
  env.DB.prepare("SELECT * FROM learning_certificates WHERE certificate_source = 'premium' AND learner_id = ? AND attempt_id = ?")
    .bind(learnerId, `premium:${attemptId}`).first<any>();

/** Idempotently issues a Premium certificate for a passed attempt and complete current-version course. */
export async function claimPremiumCertificate(
  env: Env,
  learner: Learner,
  slugInput: unknown,
  attemptIdInput: unknown,
  body: { name?: unknown; publicDetails?: unknown },
): Promise<CertificateSummary> {
  const courseMeta = getPremiumCourse(slugInput);
  if (typeof attemptIdInput !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(attemptIdInput)) {
    throw new HttpError(404, "attempt_not_found", "Premium exam attempt not found.");
  }
  const attemptId = attemptIdInput;
  const storedAttemptId = `premium:${attemptId}`;
  const attempt = await env.DB.prepare(
    "SELECT id, learner_id, course_slug, exam_sha256, pass_mark, started_at, submitted_at, score_percent, passed FROM learning_premium_exam_attempts WHERE id = ? AND learner_id = ? AND course_slug = ?",
  ).bind(attemptId, learner.id, courseMeta.slug).first<PremiumAttempt>();
  if (!attempt) throw new HttpError(404, "attempt_not_found", "Premium exam attempt not found.");

  // An already-issued certificate remains valid for the version that was earned, even if content is later updated.
  const existing = await storedCertificate(env, learner.id, attemptId);
  if (existing) return premiumSummary(env, existing);

  // Preserve the established 402 response for new claims without access.
  // The INSERT below independently rechecks entitlement to protect against races.
  if (!(await hasActiveEntitlement(env, learner.id, courseMeta.slug))) {
    throw new HttpError(402, "premium_access_required", "You need access to this Premium course to claim a certificate.");
  }

  const now = nowSec();
  if (attempt.submitted_at === null || attempt.passed !== 1 || !Number.isInteger(attempt.score_percent) ||
      !Number.isInteger(attempt.pass_mark) || !Number.isInteger(attempt.started_at) || attempt.started_at <= 0 ||
      !Number.isInteger(attempt.submitted_at) || attempt.score_percent! < attempt.pass_mark ||
      attempt.submitted_at < attempt.started_at || attempt.submitted_at > now) {
    throw new HttpError(403, "not_passed", "A Premium certificate is available only after passing the submitted final exam.");
  }

  const published = await loadCourseWithVersion(env, courseMeta.slug);
  const examRow = await publishedRow(env, courseMeta.slug, "exam");
  if (!examRow || examRow.sha256 !== attempt.exam_sha256) {
    throw new HttpError(409, "exam_version_changed", "The final exam has been updated. A certificate can only be issued for the current published exam version.");
  }
  // Recompute the submitted result from its pinned attempt answers before issuing an achievement.
  // The stored pass flag and score are eligibility fields, not trusted evidence by themselves.
  const verifiedAttempt = await getPremiumAttempt(env, learner.id, courseMeta.slug, attemptId);
  if (!("passed" in verifiedAttempt) || verifiedAttempt.passed !== true || verifiedAttempt.scorePercent !== attempt.score_percent) {
    throw new HttpError(503, "attempt_integrity_failed", "The saved exam result could not be verified safely. Contact support before claiming this certificate.");
  }
  const course = published.course as PremiumCourse;
  const lessonIds = lessonIdsOf(course);
  if (lessonIds.length === 0 || new Set(lessonIds).size !== lessonIds.length) {
    throw new HttpError(503, "course_content_invalid", "The published course structure is not valid for certificate issuance.");
  }
  const progress = await premiumCourseProgress(env, learner.id, courseMeta.slug, course, published.sha256);
  if (!progress.examUnlocked) {
    throw new HttpError(409, "course_incomplete", "Complete every lesson in the current version of this Premium course before claiming its certificate.", {
      completed: progress.completedLessons, required: progress.totalLessons,
    });
  }

  const name = body.name === undefined || body.name === "" ? cleanName(learner.name) : cleanName(body.name);
  const consent = body.publicDetails === true ? 1 : 0;
  const issuedAt = nowSec();
  const courseTitle = typeof published.course.title === "string" && published.course.title.trim()
    ? published.course.title.trim().slice(0, 180)
    : courseMeta.title;
  const slots = lessonIds.map(() => "?").join(", ");

  for (let retry = 0; retry < 3; retry++) {
    const certificateId = newCertificateId();
    try {
      const inserted = await env.DB.prepare(
        `INSERT INTO learning_certificates
          (id, certificate_id, learner_id, course_slug, attempt_id, learner_name, course_title, score_percent,
           practical_percent, pass_mark, issued_at, public_details, certificate_wording, certificate_source, course_sha256, exam_sha256)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 'achievement', 'premium', ?, ?
          WHERE EXISTS (
            SELECT 1 FROM learning_entitlements
             WHERE learner_id = ? AND course_slug = ? AND status = 'active'
          )
            AND EXISTS (
              SELECT 1 FROM learning_premium_content
               WHERE course_slug = ? AND kind = 'course' AND sha256 = ?
            )
            AND EXISTS (
              SELECT 1 FROM learning_premium_content
               WHERE course_slug = ? AND kind = 'exam' AND sha256 = ?
            )
            AND (SELECT COUNT(DISTINCT lesson_id) FROM learning_premium_lesson_completions
                  WHERE learner_id = ? AND course_slug = ? AND course_sha256 = ?
                    AND typeof(completed_at) = 'integer' AND completed_at > 0 AND completed_at <= ?
                    AND lesson_id IN (${slots})) = ?
            AND EXISTS (
              SELECT 1 FROM learning_premium_exam_attempts
               WHERE id = ? AND learner_id = ? AND course_slug = ? AND exam_sha256 = ?
                 AND typeof(started_at) = 'integer' AND started_at > 0
                 AND typeof(submitted_at) = 'integer' AND submitted_at >= started_at AND submitted_at <= ?
                 AND typeof(score_percent) = 'integer' AND typeof(pass_mark) = 'integer'
                 AND passed = 1 AND score_percent >= pass_mark
            )`,
      ).bind(
        newRowId(), certificateId, learner.id, courseMeta.slug, storedAttemptId, name, courseTitle,
        attempt.score_percent, attempt.pass_mark, issuedAt, consent, published.sha256, examRow.sha256,
        learner.id, courseMeta.slug,
        courseMeta.slug, published.sha256,
        courseMeta.slug, examRow.sha256,
        learner.id, courseMeta.slug, published.sha256, issuedAt, ...lessonIds, lessonIds.length,
        attemptId, learner.id, courseMeta.slug, examRow.sha256, issuedAt,
      ).run();

      if (inserted.meta?.changes === 1) {
        const row = await storedCertificate(env, learner.id, attemptId);
        if (row) return premiumSummary(env, row);
      }
      const raced = await storedCertificate(env, learner.id, attemptId);
      if (raced) return premiumSummary(env, raced);
      throw new HttpError(409, "certificate_requirements_changed", "Course access or completion changed before the certificate could be issued. Reload and try again.");
    } catch (error) {
      const raced = await storedCertificate(env, learner.id, attemptId);
      if (raced) return premiumSummary(env, raced);
      if (retry === 2 || !/UNIQUE/i.test(String((error as Error).message))) throw error;
    }
  }
  throw new HttpError(500, "certificate_issue_failed", "The Premium certificate could not be issued. Please try again.");
}

export async function listPremiumCertificates(env: Env, learner: Learner): Promise<CertificateSummary[]> {
  const rows = await env.DB.prepare(
    "SELECT * FROM learning_certificates WHERE learner_id = ? AND certificate_source = 'premium' ORDER BY issued_at DESC",
  ).bind(learner.id).all<any>();
  return (rows.results ?? []).map((row: any) => premiumSummary(env, row));
}
