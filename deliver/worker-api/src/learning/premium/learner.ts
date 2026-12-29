// Learner-facing premium endpoints. Every route that exposes paid material checks the entitlement first, on the server.
import type { Env } from "../../types";
import { HttpError } from "../../types";
import { error, json, readJson, requireJson } from "../../routes/util";
import { cleanName, throttleCount, nowSec, type Learner } from "../core";
import { PREMIUM_COURSES, PREMIUM_PURCHASABLE_COURSE_SLUGS, getPremiumCourse } from "./catalogue";
import { createPremiumCheckout, publicPurchase, verifyPurchaseForLearner } from "./purchases";
import { requireEntitlement, type PurchaseRow } from "./entitlements";
import { MAX_PERSONALIZED_WORKBOOK_BYTES, personaliseWorkbookPdf } from "./workbook-pdf";
import { bytesToHex } from "../../lib/ids";
import { lessonView, loadCourseWithVersion, outlineView, publishedCourseSlugs, publishedRow } from "./content";
import { getPremiumAddendumFromSupabase, getPublishedWorkbookBytes } from "./storage";
import { getPremiumAttempt, listPremiumAttempts, saveExamDraft, startPremiumExam, submitPremiumExam } from "./exam";
import { beginPremiumLessonVisit, completePremiumLesson, premiumCourseProgress, premiumLessonProgress, submitPremiumLessonCheck, type PremiumCourse } from "./progress";
import { claimPremiumCertificate, listPremiumCertificates } from "./certificates";

export async function listLearnerPremium(env: Env, learner: Learner) {
  const ents = await env.DB.prepare("SELECT course_slug, granted_at FROM learning_entitlements WHERE learner_id = ? AND status = 'active'")
    .bind(learner.id).all<{ course_slug: string; granted_at: number }>();
  const owned = new Set((ents.results ?? []).map((e) => e.course_slug));
  const purchases = await env.DB.prepare("SELECT * FROM learning_purchases WHERE learner_id = ? ORDER BY created_at DESC LIMIT 20")
    .bind(learner.id).all<PurchaseRow>();
  const available = await publishedCourseSlugs(env);
  return {
    owned: (ents.results ?? []).map((e) => ({ courseSlug: e.course_slug, grantedAt: e.granted_at })),
    purchases: (purchases.results ?? []).map((p) => publicPurchase(p, owned.has(p.course_slug) && p.activation_status === "active", learner)),
    certificates: await listPremiumCertificates(env, learner),
    catalogue: PREMIUM_COURSES.map((c) => ({
      slug: c.slug,
      title: c.title,
      owned: owned.has(c.slug),
      available: PREMIUM_PURCHASABLE_COURSE_SLUGS.has(c.slug) && available.has(c.slug),
    })),
  };
}

/** Public: which Premium courses have their paid content published (so the Hub only offers what can be delivered). */
export async function premiumCatalogueStatus(env: Env) {
  const available = await publishedCourseSlugs(env);
  return {
    courses: PREMIUM_COURSES.map((course) => ({
      slug: course.slug,
      available: PREMIUM_PURCHASABLE_COURSE_SLUGS.has(course.slug) && available.has(course.slug),
    })),
  };
}

/** Routes under /api/learning/premium/* that need a signed-in learner. `rest` is the path after "premium". */
export async function handlePremiumLearner(request: Request, rest: string[], env: Env, learner: Learner, ip: string): Promise<Response> {
  const [a, b, c, d, e] = rest;
  const method = request.method;

  if (a === "me" && !b && method === "GET") {
    await throttleCount(env, `premium-me:${learner.id}`, 300, 60 * 60);
    return json({ ok: true, ...(await listLearnerPremium(env, learner)) });
  }

  if (a === "checkout" && !b && method === "POST") {
    requireJson(request);
    await throttleCount(env, `premium-checkout:${learner.id}`, 6, 60 * 60);
    await throttleCount(env, `premium-checkout-ip:${ip}`, 20, 60 * 60);
    const body = await readJson(request, 1024);
    return json({ ok: true, ...(await createPremiumCheckout(env, learner, body.courseSlug)) }, 201);
  }

  if (a === "purchases" && b && c === "verify" && method === "POST") {
    await throttleCount(env, `premium-verify:${learner.id}`, 40, 60 * 60);
    return json({ ok: true, purchase: await verifyPurchaseForLearner(env, learner, b) });
  }

  if (a === "courses" && b && c === "certificates" && d && !e && method === "POST") {
    requireJson(request);
    await throttleCount(env, `premium-certificate-claim:${learner.id}`, 10, 60 * 60);
    const body = await readJson(request, 2048);
    // The claim function returns an already-issued certificate for this learner before
    // checking new-issuance requirements. Its INSERT still atomically requires active access.
    const slug = getPremiumCourse(b).slug;
    return json({ ok: true, certificate: await claimPremiumCertificate(env, learner, slug, d, body) }, 201);
  }

  if (a === "courses" && b && c === "outline" && method === "GET") {
    const slug = await requireEntitlement(env, learner.id, b);
    await throttleCount(env, `premium-outline:${learner.id}`, 600, 60 * 60);
    const published = await loadCourseWithVersion(env, slug);
    return json({
      ok: true, courseSlug: slug, ...outlineView(published.course),
      progress: await premiumCourseProgress(env, learner.id, slug, published.course as PremiumCourse, published.sha256),
    });
  }

  if (a === "courses" && b && c === "lessons" && d && method === "GET") {
    const slug = await requireEntitlement(env, learner.id, b);
    await throttleCount(env, `premium-lesson:${learner.id}`, 600, 60 * 60);
    const published = await loadCourseWithVersion(env, slug);
    await beginPremiumLessonVisit(env, learner.id, slug, d, published.sha256, published.course as PremiumCourse);
    const lessonProgress = await premiumLessonProgress(env, learner.id, slug, published.course as PremiumCourse, published.sha256, d);
    return json({
      ok: true, courseSlug: slug, ...lessonView(published.course, d, new Set(lessonProgress.passedCheckIds)),
      progress: lessonProgress.progress,
    });
  }

  if (a === "courses" && b && c === "lessons" && d && e === "checks" && rest[5] && method === "POST") {
    requireJson(request);
    await throttleCount(env, `premium-lesson-check:${learner.id}`, 120, 60 * 60);
    const body = await readJson(request, 2048);
    const slug = await requireEntitlement(env, learner.id, b);
    return json({ ok: true, ...(await submitPremiumLessonCheck(env, learner.id, slug, d, rest[5], body.answers)) });
  }

  if (a === "courses" && b && c === "lessons" && d && e === "complete" && !rest[5] && method === "POST") {
    requireJson(request);
    await throttleCount(env, `premium-lesson-complete:${learner.id}`, 120, 60 * 60);
    const body = await readJson(request, 1024);
    const slug = await requireEntitlement(env, learner.id, b);
    return json({ ok: true, ...(await completePremiumLesson(env, learner.id, slug, d, body.exerciseAcknowledged)) });
  }

  if (a === "courses" && b && c === "exam" && d === "attempts" && !e && method === "GET") {
    await throttleCount(env, `premium-exam-read:${learner.id}`, 600, 60 * 60);
    return json({ ok: true, ...(await listPremiumAttempts(env, learner.id, b)) });
  }

  if (a === "courses" && b && c === "exam" && d === "attempts" && !e && method === "POST") {
    await throttleCount(env, `premium-exam-start:${learner.id}`, 20, 60 * 60);
    await throttleCount(env, `premium-exam-start-ip:${ip}`, 60, 60 * 60);
    const started = await startPremiumExam(env, learner.id, b);
    const { resumed, ...body } = started;
    return json({ ok: true, ...body }, resumed ? 200 : 201);
  }

  if (a === "courses" && b && c === "exam" && d === "attempts" && e && !rest[5] && method === "GET") {
    await throttleCount(env, `premium-exam-read:${learner.id}`, 600, 60 * 60);
    return json({ ok: true, ...(await getPremiumAttempt(env, learner.id, b, e)) });
  }

  if (a === "courses" && b && c === "exam" && d === "attempts" && e && rest[5] === "answers" && method === "PUT") {
    requireJson(request);
    await throttleCount(env, `premium-exam-save:${learner.id}`, 2400, 60 * 60);
    const body = await readJson(request, 8192);
    return json({ ok: true, ...(await saveExamDraft(env, learner.id, b, e, body)) });
  }

  if (a === "courses" && b && c === "exam" && d === "attempts" && e && rest[5] === "submit" && method === "POST") {
    requireJson(request);
    await throttleCount(env, `premium-exam-submit:${learner.id}`, 60, 60 * 60);
    const body = await readJson(request, 8192);
    return json({ ok: true, ...(await submitPremiumExam(env, learner.id, b, e, body)) });
  }

  if (a === "courses" && b && c === "addendum" && method === "GET") {
    const slug = await requireEntitlement(env, learner.id, b);
    await throttleCount(env, `premium-addendum:${learner.id}`, 30, 60 * 60);
    await throttleCount(env, `premium-addendum-ip:${ip}`, 60, 60 * 60);
    const { bytes, sha256 } = await getPremiumAddendumFromSupabase(env, slug);
    const filename = `boztik-${slug}-alignment-addendum.pdf`;
    return new Response(bytes, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Content-Length": String(bytes.byteLength),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Content-SHA256": sha256,
      },
    });
  }
  if (a === "courses" && b && c === "workbook" && method === "GET") {
    const slug = await requireEntitlement(env, learner.id, b);
    await throttleCount(env, `premium-workbook:${learner.id}`, 30, 60 * 60);
    await throttleCount(env, `premium-workbook-ip:${ip}`, 60, 60 * 60);
    const row = await publishedRow(env, slug, "workbook");
    if (!row) throw new HttpError(503, "workbook_not_published", "The workbook for this course is not available yet.");
    if (row.size_bytes > MAX_PERSONALIZED_WORKBOOK_BYTES) {
      throw new HttpError(503, "workbook_too_large", "This workbook is too large to prepare as a personalised learner copy. Please contact Boztik support.");
    }
    // Storage selection is explicit in D1. The helper verifies the master digest before
    // personalisation and never returns a Supabase URL or credential to the learner.
    const masterBytes = await getPublishedWorkbookBytes(env, row);
    let personalisedBytes: Uint8Array;
    try {
      personalisedBytes = await personaliseWorkbookPdf(masterBytes, {
        courseTitle: getPremiumCourse(slug).title,
        learnerName: cleanName(learner.name),
        learnerCode: learner.public_ref,
      });
    } catch {
      throw new HttpError(503, "workbook_personalisation_failed", "The workbook could not be prepared safely. No download was recorded. Please try again later or contact support.");
    }
    const personalisedSha256 = bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", personalisedBytes)));
    await env.DB.prepare("INSERT INTO learning_workbook_downloads (at, learner_id, course_slug, bytes, sha256) VALUES (?, ?, ?, ?, ?)")
      .bind(nowSec(), learner.id, slug, personalisedBytes.byteLength, personalisedSha256).run();
    const filename = `boztik-${slug}-workbook-${learner.public_ref}.pdf`;
    return new Response(personalisedBytes, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Content-Length": String(personalisedBytes.byteLength),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Content-SHA256": personalisedSha256,
      },
    });
  }
  return error("Not found", 404);
}
