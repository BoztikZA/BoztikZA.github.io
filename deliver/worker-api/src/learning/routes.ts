// Boztik Learning Hub — learner-facing API. Mounted at /api/learning/* (see src/index.ts).
//   Authentication: the learner's private link token, sent as `Authorization: Bearer <token>`. No cookies.
import type { Env } from "../types";
import { HttpError } from "../types";
import { assertSameSiteOrigin, checkPublicRate, clientIp, error, json, readJson, requireJson, segments, wrap } from "../routes/util";
import {
  createLearner, getCourse, hashLearningEmail, listCourses, newRowId, nowSec, recoverLearner, requireLearner, throttleCount, type Learner,
} from "./core";
import { getOpenAttempt, getResult, listAttempts, startAttempt, submitAttempt } from "./exam";
import { confirmLearningEmailCode, sendLearningEmailCode } from "./email-verification";
import { certificatePdf, claimCertificate, listCertificates, setCertificateConsent, verifyCertificate } from "./certificates";
import { anonymousContributionStatus, contributionStatus, createContribution, handlePaypalWebhook, publicContributionConfig } from "./paypal";
import { assertCapacityForNewLearner } from "./usage";
import { handleLearnerFeedback, publicReviews, submitCourseRequest } from "./feedback";
import { gradeKnowledgeCheck } from "./knowledge-checks";
import { publicPremiumConfig } from "./premium/catalogue";
import { premiumWebhookHook } from "./premium/purchases";
import { handlePremiumLearner, premiumCatalogueStatus } from "./premium/learner";

const LESSON_ID_RE = /^m\d{2}-l\d{2}$/;

async function enrol(env: Env, learnerId: string, slug: string): Promise<void> {
  const now = nowSec();
  await env.DB.prepare("INSERT OR IGNORE INTO learning_enrolments (learner_id, course_slug, enrolled_at, last_activity_at) VALUES (?, ?, ?, ?)")
    .bind(learnerId, slug, now, now).run();
}

async function courseProgress(env: Env, learner: Learner, slug: string) {
  const course = getCourse(slug);
  const en = await env.DB.prepare("SELECT enrolled_at, last_activity_at, last_lesson_id, completed_at FROM learning_enrolments WHERE learner_id = ? AND course_slug = ?")
    .bind(learner.id, slug).first<{ enrolled_at: number; last_activity_at: number; last_lesson_id: string | null; completed_at: number | null }>();
  if (!en) return { enrolled: false as const, courseSlug: slug };
  const done = await env.DB.prepare("SELECT lesson_id FROM learning_progress WHERE learner_id = ? AND course_slug = ? ORDER BY completed_at")
    .bind(learner.id, slug).all<{ lesson_id: string }>();
  const valid = new Set(course.lessonIds);
  const completed = (done.results ?? []).map((r) => r.lesson_id).filter((id) => valid.has(id));
  const attempts = await listAttempts(env, learner, slug);
  const certs = (await listCertificates(env, learner)).filter((c) => c.courseSlug === slug);
  let attemptPolicy: null | {
    baseAttempts: number; maxAttempts: number; extraAttempts: number; verifiedEmail: boolean;
    attemptsUsed: number; attemptsRemaining: number | null; verificationAvailable: boolean; reapplicationStatus: string | null; activeElsewhere: boolean;
  } = null;
  if (course.attemptPolicy) {
    const verificationAvailable = Boolean(env.LEARNING_EMAIL_HMAC_KEY?.trim() && env.EMAIL_PROVIDER_URL?.trim() && env.NOTIFY_EMAIL_FROM?.trim() && env.EMAIL_PROVIDER_KEY?.trim());
    let verifiedEmail = false, attemptsUsed = 0, extraAttempts = 0, activeElsewhere = false;
    let reapplicationStatus: string | null = null;
    if (env.LEARNING_EMAIL_HMAC_KEY?.trim() && learner.email) {
      const emailHash = await hashLearningEmail(env, "email:v1:" + learner.email.trim().toLowerCase());
      const link = await env.DB.prepare("SELECT 1 AS x FROM learning_learner_emails WHERE learner_id = ? AND email_hash = ?")
        .bind(learner.id, emailHash).first();
      verifiedEmail = Boolean(link);
      if (verifiedEmail) {
        const counts = await env.DB.prepare(
          "SELECT (SELECT COUNT(*) FROM learning_exam_ledger WHERE email_hash = ?1 AND course_slug = ?2) AS used, " +
          "(SELECT COALESCE(SUM(extra_attempts), 0) FROM learning_exam_allowances WHERE email_hash = ?1 AND course_slug = ?2) AS extra",
        ).bind(emailHash, slug).first<{ used: number; extra: number }>();
        attemptsUsed = counts?.used ?? 0;
        extraAttempts = counts?.extra ?? 0;
        const latest = await env.DB.prepare("SELECT status FROM learning_reapplications WHERE email_hash = ? AND course_slug = ? ORDER BY requested_at DESC LIMIT 1")
          .bind(emailHash, slug).first<{ status: string }>();
        reapplicationStatus = latest?.status ?? null;
        const active = await env.DB.prepare(
          `SELECT 1 AS x FROM learning_exam_ledger l
             JOIN learning_attempts a ON a.id = l.attempt_id
            WHERE l.email_hash = ? AND l.course_slug = ? AND a.status = 'in_progress'
              AND a.learner_id <> ? AND a.expires_at + 15 * 60 > ? LIMIT 1`,
        ).bind(emailHash, slug, learner.id, nowSec()).first();
        activeElsewhere = Boolean(active);
      }
    }
    const maxAttempts = course.attemptPolicy.maxAttempts + extraAttempts;
    attemptPolicy = {
      baseAttempts: course.attemptPolicy.maxAttempts, maxAttempts, extraAttempts, verifiedEmail, attemptsUsed,
      attemptsRemaining: verifiedEmail ? Math.max(0, maxAttempts - attemptsUsed) : null,
      verificationAvailable, reapplicationStatus, activeElsewhere,
    };
  }
  return {
    enrolled: true as const,
    courseSlug: slug,
    enrolledAt: en.enrolled_at,
    lastActivityAt: en.last_activity_at,
    lastLessonId: en.last_lesson_id && valid.has(en.last_lesson_id) ? en.last_lesson_id : null,
    completedLessons: completed,
    lessonsTotal: course.lessonIds.length,
    percent: Math.round((completed.length / course.lessonIds.length) * 100),
    assessmentUnlocked: completed.length >= course.lessonIds.length,
    passed: en.completed_at != null,
    completedAt: en.completed_at,
    attempts,
    attemptPolicy,
    certificates: certs.filter((c) => !c.revoked).map((c) => c.certificateId),
  };
}

export async function handleLearning(request: Request, path: string, env: Env): Promise<Response> {
  return wrap(async () => {
    const seg = segments(path);
    const method = request.method;
    const ip = clientIp(request);
    const [a, b, c, d] = seg;

    // Anonymous homepage contributions. Their random contribution id is the only public status capability.
    if (a === "contributions" && b === "public" && !c && method === "POST") {
      assertSameSiteOrigin(request, env); requireJson(request);
      checkPublicRate(request, env, "learn-pp-create", 0.25);
      await throttleCount(env, `contribution:${ip}`, 5, 60 * 60);
      const body = await readJson(request, 1024);
      if (body.courseSlug != null) throw new HttpError(400, "invalid_contribution", "Homepage contributions cannot be linked to a course.");
      return json({ ok: true, ...(await createContribution(env, null, body)) }, 201);
    }
    if (a === "contributions" && b === "public" && c && !d && method === "GET") {
      checkPublicRate(request, env, "learn-pp-status", 0.5);
      return json({ ok: true, ...(await anonymousContributionStatus(env, c)) });
    }

    // ---------------------------------------------------------------- unauthenticated
    if (a === "reviews" && !b && method === "GET") return publicReviews(request, env);
    if (a === "course-requests" && !b && method === "POST") return submitCourseRequest(request, env, ip);

    if (a === "config" && method === "GET") {
      checkPublicRate(request, env, "learn-cfg");
      const feedbackTables = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('learning_reviews', 'learning_course_requests')").all<{ name: string }>();
      const feedbackEnabled = (feedbackTables.results ?? []).length === 2;
      return json({
        ok: true,
        feedbackEnabled,
        contributions: publicContributionConfig(env),
        premium: publicPremiumConfig(env),
        courses: listCourses().map((x) => ({ slug: x.slug, title: x.title, category: x.category, passMark: x.passMark, practicalPassMark: x.practicalPassMark, questionCount: x.questionCount, lessonCount: x.lessonIds.length })),
      });
    }

    if (a === "paypal" && b === "webhook" && method === "POST") {
      checkPublicRate(request, env, "learn-pp", 2);
      await handlePaypalWebhook(env, request, premiumWebhookHook);
      return json({ ok: true });
    }

    if (a === "verify" && method === "GET" && b) {
      checkPublicRate(request, env, "learn-verify", 0.5);
      return json({ ok: true, ...(await verifyCertificate(env, b)) });
    }
    if (a === "verify" && !b && method === "POST") {
      assertSameSiteOrigin(request, env); requireJson(request);
      checkPublicRate(request, env, "learn-verify", 0.5);
      const body = await readJson(request, 2048);
      return json({ ok: true, ...(await verifyCertificate(env, body.id, body.name)) });
    }

    if (a === "enrol" && !b && method === "POST") {
      assertSameSiteOrigin(request, env); requireJson(request);
      checkPublicRate(request, env, "learn-enrol", 0.25);
      await throttleCount(env, `enrol:${ip}`, 12, 60 * 60);
      const body = await readJson(request, 4096);
      const course = getCourse(body.courseSlug);
      await assertCapacityForNewLearner(env);
      const created = await createLearner(env, body);
      await enrol(env, created.id, course.slug);
      const { id: _internalId, ...publicPart } = created; // the internal row id is never sent to the browser
      return json({ ok: true, ...publicPart, courseSlug: course.slug }, 201);
    }

    // Premium sign-up: creates a learner (private link) without enrolling in a free course, so a buyer can pay first.
    if (a === "premium" && b === "catalogue" && !c && method === "GET") return json({ ok: true, ...(await premiumCatalogueStatus(env)) });

    if (a === "premium" && b === "signup" && !c && method === "POST") {
      assertSameSiteOrigin(request, env); requireJson(request);
      checkPublicRate(request, env, "learn-enrol", 0.25);
      await throttleCount(env, `enrol:${ip}`, 12, 60 * 60);
      const body = await readJson(request, 4096);
      await assertCapacityForNewLearner(env);
      const created = await createLearner(env, body);
      const { id: _internalId, ...publicPart } = created;
      return json({ ok: true, ...publicPart }, 201);
    }

    if (a === "recover" && !b && method === "POST") {
      assertSameSiteOrigin(request, env); requireJson(request);
      checkPublicRate(request, env, "learn-recover", 0.25);
      const body = await readJson(request, 1024);
      return json({ ok: true, ...(await recoverLearner(env, ip, body.ref, body.code)) });
    }

    // ---------------------------------------------------------------- authenticated learner
    if (!a) return error("Not found", 404);
    checkPublicRate(request, env, "learn-api", 2);
    const learner = await requireLearner(request, env, ip);
    const mutating = method !== "GET" && method !== "HEAD";
    if (mutating) assertSameSiteOrigin(request, env);
    if (a === "reviews") return handleLearnerFeedback(request, path, env, learner);

    if (a === "email" && b === "send" && !c && method === "POST") {
      requireJson(request);
      const body = await readJson(request, 2048);
      await throttleCount(env, "learning-email-send:" + learner.id, 4, 60 * 60);
      await throttleCount(env, "learning-email-send-ip:" + ip, 12, 60 * 60);
      return json({ ok: true, ...(await sendLearningEmailCode(env, learner, body.email)) });
    }

    if (a === "email" && b === "confirm" && !c && method === "POST") {
      requireJson(request);
      const body = await readJson(request, 2048);
      await throttleCount(env, "learning-email-confirm:" + learner.id, 12, 60 * 60);
      await throttleCount(env, "learning-email-confirm-ip:" + ip, 30, 60 * 60);
      return json({ ok: true, ...(await confirmLearningEmailCode(env, learner, body.email, body.code)) });
    }

    if (a === "premium") return handlePremiumLearner(request, seg.slice(1), env, learner, ip);

    if (a === "me" && !b && method === "GET") {
      const rows = await env.DB.prepare("SELECT course_slug FROM learning_enrolments WHERE learner_id = ? ORDER BY enrolled_at").bind(learner.id).all<{ course_slug: string }>();
      const courses = [];
      for (const r of rows.results ?? []) courses.push(await courseProgress(env, learner, r.course_slug));
      let emailVerified = false;
      if (learner.email && env.LEARNING_EMAIL_HMAC_KEY?.trim()) {
        const emailHash = await hashLearningEmail(env, "email:v1:" + learner.email.trim().toLowerCase());
        const verified = await env.DB.prepare("SELECT 1 AS x FROM learning_learner_emails WHERE learner_id = ? AND email_hash = ?")
          .bind(learner.id, emailHash).first();
        emailVerified = Boolean(verified);
      }
      return json({
        ok: true,
        learner: { ref: learner.public_ref, name: learner.name, email: learner.email, emailVerified, country: learner.country, createdAt: learner.created_at },
        courses,
        certificates: await listCertificates(env, learner),
      });
    }

    if (a === "me" && !b && method === "DELETE") {
      requireJson(request);
      const body = await readJson(request, 512);
      if (body.confirm !== true) throw new HttpError(400, "confirmation_required", "Send {\"confirm\": true} to delete your session and data.");
      const alsoCerts = body.alsoDeleteCertificates === true;
      const identities = await env.DB.prepare("SELECT email_hash FROM learning_learner_emails WHERE learner_id = ?")
        .bind(learner.id).all<{ email_hash: string }>();
      const deletion = [
        env.DB.prepare("DELETE FROM learning_progress WHERE learner_id = ?").bind(learner.id),
        env.DB.prepare("DELETE FROM learning_enrolments WHERE learner_id = ?").bind(learner.id),
        env.DB.prepare("DELETE FROM learning_email_verifications WHERE learner_id = ?").bind(learner.id),
        // Keep the pseudonymous attempt ledger so deleting and recreating a private link cannot reset the email's allowance.
        env.DB.prepare("UPDATE learning_reapplications SET learner_id = NULL, reason = 'Learner session deleted', review_note = CASE WHEN review_note IS NULL THEN NULL ELSE 'Learner session deleted' END WHERE learner_id = ?").bind(learner.id),
        env.DB.prepare("DELETE FROM learning_premium_lesson_visits WHERE learner_id = ?").bind(learner.id),
        env.DB.prepare("DELETE FROM learning_premium_lesson_checks WHERE learner_id = ?").bind(learner.id),
        env.DB.prepare("DELETE FROM learning_premium_lesson_completions WHERE learner_id = ?").bind(learner.id),
        env.DB.prepare("DELETE FROM learning_attempts WHERE learner_id = ?").bind(learner.id),
        env.DB.prepare("UPDATE learning_contributions SET learner_id = NULL WHERE learner_id = ?").bind(learner.id),
        // Premium: the financial record (reference, amount, status, dates) is kept without the learner link; access is removed with the session.
        env.DB.prepare("UPDATE learning_purchases SET learner_id = NULL, activation_status = CASE WHEN activation_status = 'active' THEN 'revoked' ELSE activation_status END WHERE learner_id = ?").bind(learner.id),
        env.DB.prepare("DELETE FROM learning_entitlements WHERE learner_id = ?").bind(learner.id),
        env.DB.prepare("UPDATE learning_entitlement_events SET learner_id = NULL WHERE learner_id = ?").bind(learner.id),
        env.DB.prepare("DELETE FROM learning_premium_exam_attempts WHERE learner_id = ?").bind(learner.id),
        alsoCerts
          ? env.DB.prepare("DELETE FROM learning_certificates WHERE learner_id = ?").bind(learner.id)
          // Kept certificates stay verifiable by ID; make sure they stop exposing the name publicly.
          : env.DB.prepare("UPDATE learning_certificates SET public_details = 0 WHERE learner_id = ?").bind(learner.id),
        env.DB.prepare("DELETE FROM learning_learner_emails WHERE learner_id = ?").bind(learner.id),
      ];
      for (const identity of identities.results ?? []) {
        deletion.push(env.DB.prepare(
          "UPDATE learning_verified_emails SET email_hint = 'deleted' WHERE email_hash = ? AND NOT EXISTS (SELECT 1 FROM learning_learner_emails WHERE email_hash = ?)",
        ).bind(identity.email_hash, identity.email_hash));
      }
      deletion.push(env.DB.prepare("DELETE FROM learning_learners WHERE id = ?").bind(learner.id));
      await env.DB.batch(deletion);
      return json({ ok: true, deleted: true, certificatesDeleted: alsoCerts, retainedPseudonymousAttemptRecord: identities.results?.length > 0 });
    }

    if (a === "courses" && b) {
      const course = getCourse(b);
      if (!c && method === "GET") return json({ ok: true, ...(await courseProgress(env, learner, course.slug)) });
      if (c === "enrol" && !d && method === "POST") {
        await enrol(env, learner.id, course.slug);
        return json({ ok: true, ...(await courseProgress(env, learner, course.slug)) });
      }
      if (c === "lessons" && d && seg[4] === "checks" && seg[5] && seg[6] === "answer" && method === "POST") {
        requireJson(request);
        const body = await readJson(request, 1024);
        if (Object.keys(body).some((key) => key !== "selectedIndexes")) {
          throw new HttpError(400, "invalid_selection", "Submit only the selected answer indexes.");
        }
        return json({ ok: true, ...(await gradeKnowledgeCheck(env, learner, course.slug, d, seg[5], body.selectedIndexes)) });
      }
      if (c === "lessons" && d && method === "POST") {
        const action = seg[4];
        if (!LESSON_ID_RE.test(d) || !course.lessonIds.includes(d)) throw new HttpError(404, "lesson_not_found", "Lesson not found.");
        const now = nowSec();
        const en = await env.DB.prepare("SELECT 1 AS x FROM learning_enrolments WHERE learner_id = ? AND course_slug = ?").bind(learner.id, course.slug).first();
        if (!en) throw new HttpError(409, "not_enrolled", "Enrol in this course first.");
        if (action === "complete") {
          // Existing completions remain idempotent; new completions require a server-recorded lesson visit.
          const alreadyComplete = await env.DB.prepare(
            "SELECT 1 AS x FROM learning_progress WHERE learner_id = ? AND course_slug = ? AND lesson_id = ?",
          ).bind(learner.id, course.slug, d).first();
          if (!alreadyComplete) {
            const visit = await env.DB.prepare(
              "SELECT started_at FROM learning_lesson_visits WHERE learner_id = ? AND course_slug = ? AND lesson_id = ?",
            ).bind(learner.id, course.slug, d).first<{ started_at: number }>();
            const minimumEngagementSec = 60;
            if (!visit || now - visit.started_at < minimumEngagementSec) {
              throw new HttpError(409, "lesson_engagement_required", "Please spend at least one minute in this lesson before marking it complete.");
            }
            // Per-lesson visit timers can otherwise be satisfied in parallel tabs. Pace new
            // completions from the previous completion so a course cannot be fast-forwarded
            // by opening every lesson at once. This does not restrict lesson navigation.
            const previousCompletion = await env.DB.prepare(
              "SELECT MAX(completed_at) AS completed_at FROM learning_progress WHERE learner_id = ? AND course_slug = ?",
            ).bind(learner.id, course.slug).first<{ completed_at: number | null }>();
            if (previousCompletion?.completed_at != null && now - previousCompletion.completed_at < minimumEngagementSec) {
              throw new HttpError(409, "lesson_engagement_required", "Please allow at least one minute between completing lessons.");
            }
          }
          await env.DB.batch([
            // Recheck the pacing rule inside the write batch to close the race where two
            // different lesson completions arrive concurrently after parallel visits.
            env.DB.prepare(
              `INSERT OR IGNORE INTO learning_progress (learner_id, course_slug, lesson_id, completed_at)
               SELECT ?, ?, ?, ?
               WHERE NOT EXISTS (
                 SELECT 1 FROM learning_progress
                  WHERE learner_id = ? AND course_slug = ? AND completed_at > ?
               )`,
            ).bind(learner.id, course.slug, d, now, learner.id, course.slug, now - 60),
            env.DB.prepare(
              "UPDATE learning_enrolments SET last_activity_at = ?3, last_lesson_id = ?4 WHERE learner_id = ?1 AND course_slug = ?2 AND EXISTS (SELECT 1 FROM learning_progress WHERE learner_id = ?1 AND course_slug = ?2 AND lesson_id = ?4)",
            ).bind(learner.id, course.slug, now, d),
            env.DB.prepare(
              "DELETE FROM learning_lesson_visits WHERE learner_id = ? AND course_slug = ? AND lesson_id = ? AND EXISTS (SELECT 1 FROM learning_progress WHERE learner_id = ? AND course_slug = ? AND lesson_id = ?)",
            ).bind(learner.id, course.slug, d, learner.id, course.slug, d),
          ]);
          const saved = await env.DB.prepare(
            "SELECT 1 AS x FROM learning_progress WHERE learner_id = ? AND course_slug = ? AND lesson_id = ?",
          ).bind(learner.id, course.slug, d).first();
          if (!saved) throw new HttpError(409, "lesson_engagement_required", "Please allow at least one minute between completing lessons.");
        } else if (action === "visit") {
          // Repeated page loads/refreshes cannot reset or fast-forward the server timer.
          // A stale visit is renewed after 30 minutes so an abandoned tab cannot count indefinitely.
          await env.DB.prepare(
            `INSERT INTO learning_lesson_visits (learner_id, course_slug, lesson_id, started_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(learner_id, course_slug, lesson_id) DO UPDATE SET
               started_at = CASE WHEN excluded.started_at - learning_lesson_visits.started_at > 1800
                 THEN excluded.started_at ELSE learning_lesson_visits.started_at END`,
          ).bind(learner.id, course.slug, d, now).run();
          await env.DB.prepare("UPDATE learning_enrolments SET last_activity_at = ?3, last_lesson_id = ?4 WHERE learner_id = ?1 AND course_slug = ?2").bind(learner.id, course.slug, now, d).run();
        } else throw new HttpError(404, "not_found", "Not found.");
        return json({ ok: true, ...(await courseProgress(env, learner, course.slug)) });
      }
      if (c === "reapplication" && !d && method === "POST") {
        requireJson(request);
        if (!course.attemptPolicy?.requireVerifiedEmail) throw new HttpError(404, "not_found", "Not found.");
        const body = await readJson(request, 2048);
        const reason = typeof body.reason === "string" ? body.reason.trim() : "";
        if (reason.length < 20 || reason.length > 1000) throw new HttpError(400, "reason_required", "Explain why you need another attempt (20–1,000 characters).");
        const progress = await courseProgress(env, learner, course.slug);
        if (!progress.enrolled || !progress.assessmentUnlocked) throw new HttpError(409, "assessment_locked", "Complete every lesson before requesting another assessment opportunity.");
        if (!learner.email) throw new HttpError(403, "email_verification_required", "Verify an email address before requesting another attempt.");
        const emailHash = await hashLearningEmail(env, "email:v1:" + learner.email.trim().toLowerCase());
        const verified = await env.DB.prepare("SELECT 1 AS x FROM learning_learner_emails WHERE learner_id = ? AND email_hash = ?")
          .bind(learner.id, emailHash).first();
        if (!verified) throw new HttpError(403, "email_verification_required", "Verify an email address before requesting another attempt.");
        const totals = await env.DB.prepare(
          "SELECT (SELECT COUNT(*) FROM learning_exam_ledger WHERE email_hash = ?1 AND course_slug = ?2) AS used, " +
          "(SELECT COALESCE(SUM(extra_attempts), 0) FROM learning_exam_allowances WHERE email_hash = ?1 AND course_slug = ?2) AS extra",
        ).bind(emailHash, course.slug).first<{ used: number; extra: number }>();
        if ((totals?.used ?? 0) < course.attemptPolicy.maxAttempts + (totals?.extra ?? 0)) {
          throw new HttpError(409, "attempts_remaining", "You still have assessment attempts available for this verified email.");
        }
        const active = await env.DB.prepare(
          `SELECT 1 AS x FROM learning_exam_ledger l
             JOIN learning_attempts a ON a.id = l.attempt_id
            WHERE l.email_hash = ? AND l.course_slug = ? AND a.status = 'in_progress'
              AND a.expires_at + 15 * 60 > ? LIMIT 1`,
        ).bind(emailHash, course.slug, nowSec()).first();
        if (active) throw new HttpError(409, "attempt_in_progress", "Finish the active assessment or wait for it to expire before requesting another attempt.");
        const pending = await env.DB.prepare("SELECT id FROM learning_reapplications WHERE email_hash = ? AND course_slug = ? AND status = 'pending'")
          .bind(emailHash, course.slug).first();
        if (pending) throw new HttpError(409, "reapplication_pending", "Your reapplication is already awaiting review.");
        await throttleCount(env, "reapplication:" + emailHash + ":" + course.slug, 3, 86400);
        const id = newRowId();
        const requestedAt = nowSec();
        try {
          await env.DB.batch([
            env.DB.prepare("UPDATE learning_verified_emails SET last_used_at = ? WHERE email_hash = ?").bind(requestedAt, emailHash),
            env.DB.prepare("INSERT INTO learning_reapplications (id, learner_id, email_hash, course_slug, reason, status, requested_at) VALUES (?, ?, ?, ?, ?, 'pending', ?)")
              .bind(id, learner.id, emailHash, course.slug, reason, requestedAt)
          ]);
        } catch (error) {
          if (String(error).includes("UNIQUE")) throw new HttpError(409, "reapplication_pending", "Your reapplication is already awaiting review.");
          throw error;
        }
        return json({ ok: true, reapplication: { id, status: "pending" } }, 201);
      }
      if (c === "attempts" && !d && method === "POST") {
        return json({ ok: true, attempt: await startAttempt(env, learner, course.slug) });
      }
    }

    if (a === "attempts" && b) {
      if (!c && method === "GET") return json({ ok: true, attempt: await getOpenAttempt(env, learner, b) });
      if (c === "submit" && method === "POST") {
        requireJson(request);
        const body = await readJson(request, 64 * 1024);
        return json({ ok: true, result: await submitAttempt(env, learner, b, body) });
      }
      if (c === "result" && method === "GET") return json({ ok: true, result: await getResult(env, learner, b) });
      if (c === "certificate" && method === "POST") {
        requireJson(request);
        const body = await readJson(request, 2048);
        return json({ ok: true, certificate: await claimCertificate(env, learner, b, body) }, 201);
      }
    }

    if (a === "certificates") {
      if (!b && method === "GET") return json({ ok: true, certificates: await listCertificates(env, learner) });
      if (b && c === "pdf" && method === "GET") {
        const { bytes, filename } = await certificatePdf(env, learner, b);
        return new Response(bytes, { status: 200, headers: {
          "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
        } });
      }
      if (b && !c && method === "PATCH") {
        requireJson(request);
        const body = await readJson(request, 512);
        return json({ ok: true, certificate: await setCertificateConsent(env, learner, b, body.publicDetails) });
      }
    }

    if (a === "contributions") {
      if (!b && method === "POST") {
        requireJson(request);
        const body = await readJson(request, 1024);
        return json({ ok: true, ...(await createContribution(env, learner, body)) }, 201);
      }
      if (b && method === "GET") return json({ ok: true, ...(await contributionStatus(env, learner, b)) });
    }

    return error("Not found", 404);
  });
}
