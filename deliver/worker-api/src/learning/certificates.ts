// Boztik Learning Hub — certificate issuing, download and public verification.
import type { Env } from "../types";
import { HttpError } from "../types";
import { CERT_ID_RE, cleanName, getCourse, newCertificateId, newRowId, nowSec, type Learner } from "./core";
import { renderCertificatePdf, PREMIUM_CERTIFICATE_SCOPE_NOTE } from "./certificate-pdf";

interface CertRow {
  id: string; certificate_id: string; learner_id: string; course_slug: string; attempt_id: string; learner_name: string;
  course_title: string; score_percent: number; practical_percent: number | null; pass_mark: number; certificate_wording: 'achievement' | 'completion'; issued_at: number;
  public_details: number; revoked_at: number | null; revoked_reason: string | null; download_count: number; verify_count: number;
  certificate_source: "free" | "premium"; course_sha256: string | null; exam_sha256: string | null;
}

export const siteOrigin = (env: Env): string => (env.LEARNING_SITE_ORIGIN || "https://www.boztik.com").replace(/\/$/, "");
export const verifyUrlFor = (env: Env, certificateId: string): string => `${siteOrigin(env)}/learning/verify/?id=${certificateId}`;

export interface CertificateSummary {
  certificateId: string; courseSlug: string; courseTitle: string; learnerName: string; scorePercent: number;
  practicalPercent: number | null; passMark: number; certificateWording: 'achievement' | 'completion'; issuedAt: number; publicDetails: boolean; revoked: boolean; verifyUrl: string;
  source: "free" | "premium";
}
function summary(env: Env, r: CertRow): CertificateSummary {
  return {
    certificateId: r.certificate_id, courseSlug: r.course_slug, courseTitle: r.course_title, learnerName: r.learner_name,
    scorePercent: r.score_percent, practicalPercent: r.practical_percent, passMark: r.pass_mark, certificateWording: r.certificate_wording, issuedAt: r.issued_at,
    publicDetails: r.public_details === 1, revoked: r.revoked_at != null, verifyUrl: verifyUrlFor(env, r.certificate_id),
    source: r.certificate_source ?? "free",
  };
}

/** Issues the certificate for a PASSED attempt that belongs to this learner. Idempotent per attempt. Never requires payment. */
export async function claimCertificate(env: Env, learner: Learner, attemptId: unknown, body: { name?: unknown; publicDetails?: unknown }): Promise<CertificateSummary> {
  if (typeof attemptId !== "string" || !/^[a-z0-9]{16}$/.test(attemptId)) throw new HttpError(404, "attempt_not_found", "Attempt not found.");
  const attempt = await env.DB.prepare(
    "SELECT id, course_slug, status, passed, started_at, submitted_at, written_correct, written_total, practical_correct, practical_total FROM learning_attempts WHERE id = ? AND learner_id = ?",
  ).bind(attemptId, learner.id).first<{
    id: string; course_slug: string; status: string; passed: number | null; started_at: number; submitted_at: number | null;
    written_correct: number | null; written_total: number | null; practical_correct: number | null; practical_total: number | null;
  }>();
  if (!attempt) throw new HttpError(404, "attempt_not_found", "Attempt not found.");
  if (attempt.status !== "submitted") throw new HttpError(403, "not_passed", "A certificate is issued only after a submitted assessment has been passed.");
  const existing = await env.DB.prepare("SELECT * FROM learning_certificates WHERE attempt_id = ?").bind(attempt.id).first<CertRow>();
  if (existing) return summary(env, existing);

  const course = getCourse(attempt.course_slug);
  const validResult = (correct: number | null, total: number | null) =>
    Number.isInteger(correct) && Number.isInteger(total) && total! > 0 && correct! >= 0 && correct! <= total!;
  const writtenPassed = validResult(attempt.written_correct, attempt.written_total)
    && attempt.written_correct! * 100 >= course.passMark * attempt.written_total!;
  const practicalRequired = course.practicalPassMark != null;
  const practicalPassed = !practicalRequired || (
    validResult(attempt.practical_correct, attempt.practical_total)
    && attempt.practical_correct! * 100 >= course.practicalPassMark! * attempt.practical_total!
  );
  if (attempt.passed !== 1 || attempt.submitted_at == null || attempt.submitted_at < attempt.started_at || !writtenPassed || !practicalPassed) {
    throw new HttpError(403, "not_passed", "The submitted assessment results do not meet this course's certificate requirements.");
  }

  // A passed assessment is not sufficient on its own: all current required lessons must still be complete.
  const lessonSlots = course.lessonIds.map(() => "?").join(", ");
  const practicalGuard = practicalRequired
    ? " AND practical_total > 0 AND practical_correct >= 0 AND practical_correct <= practical_total AND practical_correct * 100 >= ? * practical_total"
    : "";
  const completion = await env.DB.prepare(
    `SELECT COUNT(DISTINCT lesson_id) AS completed FROM learning_progress
      WHERE learner_id = ? AND course_slug = ? AND lesson_id IN (${lessonSlots})`,
  ).bind(learner.id, course.slug, ...course.lessonIds).first<{ completed: number }>();
  if ((completion?.completed ?? 0) !== course.lessonIds.length) {
    throw new HttpError(409, "course_incomplete", "Complete every required lesson before claiming this certificate.", {
      completed: completion?.completed ?? 0, required: course.lessonIds.length,
    });
  }
  const enrolled = await env.DB.prepare("SELECT 1 AS x FROM learning_enrolments WHERE learner_id = ? AND course_slug = ?")
    .bind(learner.id, course.slug).first();
  if (!enrolled) throw new HttpError(409, "course_incomplete", "An active course enrolment is required to claim this certificate.");
  const name = body.name === undefined || body.name === "" ? cleanName(learner.name) : cleanName(body.name);
  const consent = body.publicDetails === true ? 1 : 0; // opt-in only
  const now = nowSec();
  for (let i = 0; i < 3; i++) {
    const certificateId = newCertificateId();
    try {
      const res = await env.DB.prepare(
        `INSERT INTO learning_certificates (id, certificate_id, learner_id, course_slug, attempt_id, learner_name, course_title, score_percent, practical_percent, pass_mark, issued_at, public_details, certificate_wording)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE EXISTS (SELECT 1 FROM learning_enrolments WHERE learner_id = ? AND course_slug = ?)
            AND (SELECT COUNT(DISTINCT lesson_id) FROM learning_progress
                  WHERE learner_id = ? AND course_slug = ? AND lesson_id IN (${lessonSlots})) = ?
            AND EXISTS (SELECT 1 FROM learning_attempts
                         WHERE id = ? AND learner_id = ? AND course_slug = ? AND status = 'submitted' AND passed = 1
                           AND submitted_at IS NOT NULL AND submitted_at >= started_at AND submitted_at <= ?
                           AND written_total > 0 AND written_correct >= 0 AND written_correct <= written_total
                           AND written_correct * 100 >= ? * written_total${practicalGuard})`,
      ).bind(
        newRowId(), certificateId, learner.id, course.slug, attempt.id, name, course.title,
        Math.round((attempt.written_correct! / attempt.written_total!) * 100),
        practicalRequired ? Math.round((attempt.practical_correct! / attempt.practical_total!) * 100) : null,
        course.passMark, now, consent, course.certificateWording ?? "achievement",
        learner.id, course.slug, learner.id, course.slug, ...course.lessonIds, course.lessonIds.length,
        attempt.id, learner.id, course.slug, now, course.passMark,
        ...(practicalRequired ? [course.practicalPassMark!] : []),
      ).run();
      if (!res.meta || res.meta.changes !== 1) {
        const raced = await env.DB.prepare("SELECT * FROM learning_certificates WHERE attempt_id = ?").bind(attempt.id).first<CertRow>();
        if (raced) return summary(env, raced);
        throw new HttpError(409, "course_incomplete", "The course requirements changed before the certificate could be issued.");
      }
      break;
    } catch (e) {
      // Concurrent claim for the same attempt → return the winner; id collision → retry.
      const again = await env.DB.prepare("SELECT * FROM learning_certificates WHERE attempt_id = ?").bind(attempt.id).first<CertRow>();
      if (again) return summary(env, again);
      if (i === 2 || !/UNIQUE/i.test(String((e as Error).message))) throw e;
    }
  }
  const row = await env.DB.prepare("SELECT * FROM learning_certificates WHERE attempt_id = ?").bind(attempt.id).first<CertRow>();
  return summary(env, row!);
}

export async function listCertificates(env: Env, learner: Learner): Promise<CertificateSummary[]> {
  const rows = await env.DB.prepare("SELECT * FROM learning_certificates WHERE learner_id = ? ORDER BY issued_at DESC").bind(learner.id).all<CertRow>();
  return (rows.results ?? []).map((r) => summary(env, r));
}

async function ownedCertificate(env: Env, learner: Learner, certificateId: string): Promise<CertRow> {
  if (!CERT_ID_RE.test(certificateId)) throw new HttpError(404, "certificate_not_found", "Certificate not found.");
  const row = await env.DB.prepare("SELECT * FROM learning_certificates WHERE certificate_id = ? AND learner_id = ?").bind(certificateId, learner.id).first<CertRow>();
  if (!row) throw new HttpError(404, "certificate_not_found", "Certificate not found.");
  return row;
}

export async function setCertificateConsent(env: Env, learner: Learner, certificateId: string, publicDetails: unknown): Promise<CertificateSummary> {
  const row = await ownedCertificate(env, learner, certificateId);
  if (typeof publicDetails !== "boolean") throw new HttpError(400, "invalid_body", "publicDetails must be true or false.");
  await env.DB.prepare("UPDATE learning_certificates SET public_details = ? WHERE id = ?").bind(publicDetails ? 1 : 0, row.id).run();
  return summary(env, { ...row, public_details: publicDetails ? 1 : 0 });
}

export async function certificatePdf(env: Env, learner: Learner, certificateId: string): Promise<{ bytes: Uint8Array; filename: string }> {
  const row = await ownedCertificate(env, learner, certificateId);
  if (row.revoked_at) throw new HttpError(410, "certificate_revoked", "This certificate has been revoked.");
  const practicalPassMark = row.certificate_source === "premium" ? null : getCourse(row.course_slug).practicalPassMark;
  const bytes = await renderCertificatePdf({
    certificateId: row.certificate_id, learnerName: row.learner_name, courseTitle: row.course_title, issuedAt: row.issued_at,
    scorePercent: row.score_percent, passMark: row.pass_mark, practicalPercent: row.practical_percent, practicalPassMark,
    verifyUrl: verifyUrlFor(env, row.certificate_id), certificateWording: row.certificate_wording,
    scopeNote: row.certificate_source === "premium" ? PREMIUM_CERTIFICATE_SCOPE_NOTE : undefined,
  });
  await env.DB.prepare("UPDATE learning_certificates SET download_count = download_count + 1 WHERE id = ?").bind(row.id).run();
  return { bytes, filename: `Boztik-Learning-Certificate-${row.certificate_id}.pdf` };
}

// ---------------------------------------------------------------------------
// Public verification — minimal disclosure.
//   Always:        validity, course title, completion date.
//   With consent:  learner name and score (the learner ticks "show my details" — default is OFF).
//   Without it:    a verifier who already holds the certificate can type the printed name to CONFIRM it matches;
//                  the page never reveals a name it was not given.
// ---------------------------------------------------------------------------
const normName = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z]/g, "");

export interface Verification {
  valid: boolean;
  status: "valid" | "revoked" | "not_found";
  certificateId: string;
  courseTitle?: string;
  completedOn?: number;
  passMark?: number;
  certificateWording?: 'achievement' | 'completion';
  learnerName?: string;
  scorePercent?: number;
  detailsShared?: boolean;
  nameMatch?: boolean;
}

export async function verifyCertificate(env: Env, id: unknown, claimedName?: unknown): Promise<Verification> {
  const certificateId = typeof id === "string" ? id.trim().toUpperCase() : "";
  if (!CERT_ID_RE.test(certificateId)) return { valid: false, status: "not_found", certificateId: certificateId.slice(0, 20) };
  const row = await env.DB.prepare("SELECT * FROM learning_certificates WHERE certificate_id = ?").bind(certificateId).first<CertRow>();
  if (!row) return { valid: false, status: "not_found", certificateId };
  await env.DB.prepare("UPDATE learning_certificates SET verify_count = verify_count + 1 WHERE id = ?").bind(row.id).run();
  const revoked = row.revoked_at != null;
  const out: Verification = {
    valid: !revoked, status: revoked ? "revoked" : "valid", certificateId, courseTitle: row.course_title, completedOn: row.issued_at,
    passMark: row.pass_mark, certificateWording: row.certificate_wording, detailsShared: row.public_details === 1,
  };
  if (revoked) return { valid: false, status: "revoked", certificateId, courseTitle: row.course_title, detailsShared: false };
  if (row.public_details === 1) { out.learnerName = row.learner_name; out.scorePercent = row.score_percent; }
  else if (typeof claimedName === "string" && claimedName.trim()) out.nameMatch = normName(claimedName) !== "" && normName(claimedName) === normName(row.learner_name);
  return out;
}
