// Learner feedback for Boztik Learning. Reviews and course requests are deliberately separate.
import type { Env } from "../types";
import { HttpError } from "../types";
import { error, json, readJson, requireJson, segments, wrap, assertSameSiteOrigin, checkPublicRate } from "../routes/util";
import { getCourse, newRowId, nowSec, throttleCount, type Learner, audit } from "./core";

const cleanText = (value: unknown, min: number, max: number, label: string): string => {
  if (typeof value !== "string") throw new HttpError(400, "invalid_input", label);
  const s = value.normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (s.length < min || s.length > max) throw new HttpError(400, "invalid_input", label);
  return s;
};
const rating = (v: unknown, label: string): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 5) throw new HttpError(400, "invalid_rating", label);
  return n;
};

export async function publicReviews(request: Request, env: Env): Promise<Response> {
  return wrap(async () => {
    const url = new URL(request.url);
    checkPublicRate(request, env, "learn-reviews", 0.5);
    const slug = url.searchParams.get("course") || "";
    if (slug) getCourse(slug);
    const [rows, aggregate] = await Promise.all([
      env.DB.prepare(
        `SELECT r.course_slug, r.overall_rating, r.course_quality_rating, r.learning_experience_rating,
                r.practical_usefulness_rating, r.review_text, r.display_mode, r.display_name, r.created_at
           FROM learning_reviews r
          WHERE r.status = 'approved' AND r.publish_consent = 1 AND TRIM(r.review_text) <> '' AND (?1 = '' OR r.course_slug = ?1)
          ORDER BY r.created_at DESC LIMIT 30`,
      ).bind(slug).all<Record<string, unknown>>(),
      env.DB.prepare("SELECT COUNT(*) AS count, ROUND(AVG(overall_rating), 1) AS average FROM learning_reviews WHERE status = 'approved' AND publish_consent = 1 AND TRIM(review_text) <> '' AND (?1 = '' OR course_slug = ?1)").bind(slug).first<{ count: number; average: number | null }>(),
    ]);
    const reviews = (rows.results ?? []).map((r) => ({
      courseSlug: r.course_slug,
      courseTitle: getCourse(r.course_slug).title,
      rating: r.overall_rating,
      courseQuality: r.course_quality_rating,
      learningExperience: r.learning_experience_rating,
      practicalUsefulness: r.practical_usefulness_rating,
      text: r.review_text,
      displayName: r.display_mode === "anonymous" ? "Boztik learner" : r.display_mode === "first_name" ? (r.display_name || "Boztik learner") : (r.display_name || "Boztik learner"),
      createdAt: r.created_at,
      verifiedLearner: true,
    }));
    return json({ ok: true, count: aggregate?.count ?? 0, average: aggregate?.average ?? null, reviews });
  });
}

export async function submitCourseRequest(request: Request, env: Env, ip: string): Promise<Response> {
  return wrap(async () => {
    assertSameSiteOrigin(request, env);
    requireJson(request);
    checkPublicRate(request, env, "learn-course-ideas", 0.25);
    await throttleCount(env, "learning-course-idea:" + ip, 3, 86400);
    const body = await readJson(request, 2048);
    if (body.website) throw new HttpError(400, "invalid_submission", "The request could not be submitted.");
    const suggestion = cleanText(body.suggestion, 3, 100, "Tell us which course or topic you would like to see (3–100 characters).");
    const reason = body.reason == null || body.reason === "" ? "" : cleanText(body.reason, 0, 500, "The explanation must be 500 characters or fewer.");
    const category = body.category == null || body.category === "" ? "" : cleanText(body.category, 2, 80, "Choose a valid category.");
    const id = newRowId(), now = nowSec();
    await env.DB.prepare("INSERT INTO learning_course_requests (id, suggestion, reason, category, status, submitted_at) VALUES (?, ?, ?, ?, 'new', ?)")
      .bind(id, suggestion, reason, category, now).run();
    return json({ ok: true, message: "Thanks. Your course idea has been sent to the Boztik Learning team." }, 201);
  });
}

export async function handleLearnerFeedback(request: Request, path: string, env: Env, learner: Learner): Promise<Response> {
  return wrap(async () => {
    const [a, b, c] = segments(path);
    const method = request.method;
    if (a !== "reviews") return error("Not found", 404);
    if (b === "mine" && method === "GET") {
      const rows = await env.DB.prepare("SELECT id, course_slug, overall_rating, status, publish_consent, achievement_consent, created_at FROM learning_reviews WHERE learner_id = ? ORDER BY created_at DESC")
        .bind(learner.id).all();
      return json({ ok: true, feedbackEnabled: true, reviews: (rows.results ?? []).map((r: any) => ({ ...r, course_title: getCourse(r.course_slug).title })) });
    }
    if (!b && method === "POST") {
      requireJson(request);
      await throttleCount(env, "learning-review:" + learner.id, 8, 86400);
      const body = await readJson(request, 8192);
      const course = getCourse(body.courseSlug);
      const passed = await env.DB.prepare("SELECT completed_at FROM learning_enrolments WHERE learner_id = ? AND course_slug = ?")
        .bind(learner.id, course.slug).first<{ completed_at: number | null }>();
      if (!passed?.completed_at) throw new HttpError(403, "course_not_completed", "You can review a course after passing its assessment.");
      const overall = rating(body.rating, "Choose a rating from 1 to 5 stars.");
      const quality = body.courseQuality == null ? overall : rating(body.courseQuality, "Rate the course quality from 1 to 5.");
      const experience = body.learningExperience == null ? overall : rating(body.learningExperience, "Rate the learning experience from 1 to 5.");
      const usefulness = body.practicalUsefulness == null ? overall : rating(body.practicalUsefulness, "Rate practical usefulness from 1 to 5.");
      const reviewText = body.text == null || body.text === ""
        ? ""
        : cleanText(body.text, 0, 1800, "Written feedback must be 1,800 characters or fewer.");
      const requestedDisplayMode = typeof body.displayMode === "string" ? body.displayMode : "";
      const displayMode: "anonymous" | "first_name" | "display_name" = ["anonymous", "first_name", "display_name"].includes(requestedDisplayMode) ? requestedDisplayMode as "anonymous" | "first_name" | "display_name" : "anonymous";
      const firstName = (learner.name || "Boztik learner").trim().split(/\s+/)[0] || "Boztik learner";
      const displayName = displayMode === "first_name" ? firstName.slice(0, 40)
        : displayMode === "display_name" ? cleanText(body.displayName, 2, 40, "Enter a display name between 2 and 40 characters.") : null;
      // Only written testimonials can be queued for public display; rating-only submissions stay private.
      const publishConsent = body.publishConsent === true && reviewText.length > 0 ? 1 : 0;
      const achievementConsent = body.achievementConsent === true ? 1 : 0;
      const id = newRowId(), now = nowSec();
      const existing = await env.DB.prepare("SELECT id, status, publish_consent, achievement_consent FROM learning_reviews WHERE learner_id = ? AND course_slug = ?").bind(learner.id, course.slug).first<{ id: string; status: string; publish_consent: number; achievement_consent: number }>();
      if (existing && !["rejected", "withdrawn"].includes(existing.status)) throw new HttpError(409, "review_exists", "You have already submitted feedback for this course.");
      if (existing) {
        await env.DB.prepare(
          `UPDATE learning_reviews SET overall_rating = ?, course_quality_rating = ?, learning_experience_rating = ?,
             practical_usefulness_rating = ?, review_text = ?, display_mode = ?, display_name = ?, publish_consent = ?,
             achievement_consent = ?, status = ?, created_at = ?, updated_at = ?, reviewed_at = NULL, reviewed_by = NULL, review_note = NULL
           WHERE id = ? AND learner_id = ?`,
        ).bind(overall, quality, experience, usefulness, reviewText, displayMode, displayName, publishConsent, achievementConsent, publishConsent ? 'pending' : 'private', now, now, existing.id, learner.id).run();
      } else {
        await env.DB.prepare(
          `INSERT INTO learning_reviews
            (id, learner_id, course_slug, overall_rating, course_quality_rating, learning_experience_rating,
             practical_usefulness_rating, review_text, display_mode, display_name, publish_consent,
             achievement_consent, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(id, learner.id, course.slug, overall, quality, experience, usefulness, reviewText, displayMode, displayName, publishConsent, achievementConsent, publishConsent ? 'pending' : 'private', now, now).run();
      }
      return json({ ok: true, status: publishConsent ? "pending" : "private", publishConsent: Boolean(publishConsent), achievementConsent: Boolean(achievementConsent) }, 201);
    }
    if (b && c === "withdraw-publication" && method === "POST") {
      const result = await env.DB.prepare("UPDATE learning_reviews SET publish_consent = 0, status = CASE WHEN status IN ('pending','approved') THEN 'private' ELSE status END, updated_at = ? WHERE id = ? AND learner_id = ? AND status IN ('pending','private','approved') AND publish_consent = 1")
        .bind(nowSec(), b, learner.id).run();
      if (result.meta?.changes !== 1) throw new HttpError(404, "review_not_found", "Publication permission was not active for this review.");
      await audit(env, learner.public_ref, "learning_review.withdraw_publication", b, { publishConsent: false });
      return json({ ok: true, publicationWithdrawn: true });
    }
    if (b && c === "withdraw-achievement" && method === "POST") {
      const result = await env.DB.prepare("UPDATE learning_reviews SET achievement_consent = 0, updated_at = ? WHERE id = ? AND learner_id = ? AND achievement_consent = 1")
        .bind(nowSec(), b, learner.id).run();
      if (result.meta?.changes !== 1) throw new HttpError(404, "review_not_found", "Achievement-sharing permission was not active.");
      await audit(env, learner.public_ref, "learning_review.withdraw_achievement", b, { achievementConsent: false });
      return json({ ok: true, achievementSharingWithdrawn: true });
    }
    if (b && c === "withdraw" && method === "POST") {
      const result = await env.DB.prepare("UPDATE learning_reviews SET publish_consent = 0, achievement_consent = 0, status = 'withdrawn', updated_at = ? WHERE id = ? AND learner_id = ? AND status IN ('pending','private','approved') AND (publish_consent = 1 OR achievement_consent = 1)")
        .bind(nowSec(), b, learner.id).run();
      if (result.meta?.changes !== 1) throw new HttpError(404, "review_not_found", "No active sharing permissions were found for this review.");
      await audit(env, learner.public_ref, "learning_review.withdraw_all", b, { publishConsent: false, achievementConsent: false });
      return json({ ok: true, withdrawn: true });
    }
    return error("Not found", 404);
  });
}

export async function handleLearningFeedbackAdmin(request: Request, path: string, env: Env, admin: string): Promise<Response | null> {
  const [a, b, c] = segments(path);
  const method = request.method;
  if (a === "reviews") {
    if (!b && method === "GET") {
      const status = new URL(request.url).searchParams.get("status") || "pending";
      if (!["pending", "private", "approved", "rejected", "withdrawn", "all"].includes(status)) throw new HttpError(400, "invalid_status", "Choose a valid review status.");
      const rows = await env.DB.prepare(
        `SELECT r.id, r.course_slug, r.overall_rating, r.course_quality_rating, r.learning_experience_rating,
                r.practical_usefulness_rating, r.review_text, r.display_mode, r.display_name, r.publish_consent,
                r.achievement_consent, r.status, r.created_at, r.reviewed_at, r.reviewed_by, r.review_note,
                l.public_ref AS learner_ref
           FROM learning_reviews r JOIN learning_learners l ON l.id = r.learner_id
          WHERE (?1 = 'all' OR r.status = ?1)
          ORDER BY CASE WHEN r.status = 'pending' THEN 0 ELSE 1 END, r.created_at DESC LIMIT 100`,
      ).bind(status).all();
      return json({ ok: true, reviews: (rows.results ?? []).map((r: any) => ({ ...r, course_title: getCourse(r.course_slug).title })) });
    }
    if (b && (c === "approve" || c === "reject") && method === "POST") {
      requireJson(request);
      const body = await readJson(request, 1024);
      const note = typeof body.note === "string" ? body.note.trim().slice(0, 300) : "";
      const review = await env.DB.prepare("SELECT id, publish_consent, status FROM learning_reviews WHERE id = ?").bind(b).first<{ id: string; publish_consent: number; status: string }>();
      if (!review || review.status !== "pending") throw new HttpError(409, "review_not_pending", "This review is no longer awaiting moderation.");
      if (c === "approve" && !review.publish_consent) throw new HttpError(403, "consent_required", "This learner did not consent to public publication. Keep this as private feedback or reject it.");
      const now = nowSec();
      const decision = await env.DB.prepare("UPDATE learning_reviews SET status = ?, reviewed_at = ?, reviewed_by = ?, review_note = ?, updated_at = ? WHERE id = ? AND status = 'pending'")
        .bind(c === "approve" ? "approved" : "rejected", now, admin, note || null, now, b).run();
      if (decision.meta?.changes !== 1) throw new HttpError(409, "review_changed", "This review changed while you were moderating it. Refresh the queue and try again.");
      await audit(env, admin, c === "approve" ? "learning_review.approve" : "learning_review.reject", b, { publicConsent: Boolean(review.publish_consent) });
      return json({ ok: true, status: c === "approve" ? "approved" : "rejected" });
    }
    if (b === "withdrawn" && method === "GET") return json({ ok: true });
    return error("Not found", 404);
  }
  if (a === "course-requests") {
    if (!b && method === "GET") {
      const status = new URL(request.url).searchParams.get("status") || "new";
      if (!["new", "considering", "planned", "declined", "all"].includes(status)) throw new HttpError(400, "invalid_status", "Choose a valid request status.");
      const rows = await env.DB.prepare("SELECT id, suggestion, reason, category, status, submitted_at, reviewed_at, reviewed_by, admin_note FROM learning_course_requests WHERE (?1 = 'all' OR status = ?1) ORDER BY submitted_at DESC LIMIT 150")
        .bind(status).all();
      return json({ ok: true, requests: rows.results ?? [] });
    }
    if (b && c === "update" && method === "POST") {
      requireJson(request);
      const body = await readJson(request, 1024);
      const requestedStatus = typeof body.status === "string" ? body.status : "";
      const status: "considering" | "planned" | "declined" | null = ["considering", "planned", "declined"].includes(requestedStatus) ? requestedStatus as "considering" | "planned" | "declined" : null;
      if (!status) throw new HttpError(400, "invalid_status", "Choose considering, planned or declined.");
      const note = typeof body.note === "string" ? body.note.trim().slice(0, 300) : "";
      const now = nowSec();
      const result = await env.DB.prepare("UPDATE learning_course_requests SET status = ?, reviewed_at = ?, reviewed_by = ?, admin_note = ? WHERE id = ?")
        .bind(status, now, admin, note || null, b).run();
      if (result.meta?.changes !== 1) throw new HttpError(404, "request_not_found", "Course request not found.");
      await audit(env, admin, "learning_course_request.update", b, { status });
      return json({ ok: true, status });
    }
    return error("Not found", 404);
  }
  return null;
}
