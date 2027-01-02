// Command Centre: Premium administration. Mounted under /api/admin/learning/premium/* behind the existing admin session.
// The platform has ONE admin identity and no roles. Every permission decision goes through premiumActor() so that a
// future role model changes one function. Every change writes an audit row and needs a written justification.
import { PDFDocument } from "pdf-lib";
import type { Env } from "../../types";
import { HttpError } from "../../types";
import { json, readJson, requireJson, error } from "../../routes/util";
import { audit, nowSec, newRowId } from "../core";
import { PREMIUM_COURSES, PREMIUM_CURRENCY, PREMIUM_PRICE_CENTS, getPremiumCourse, premiumConfig } from "./catalogue";
import { getEntitlement, type PurchaseRow } from "./entitlements";
import { getPurchase, reconcilePurchase } from "./purchases";
import { courseModuleIds, validateCourseContent, validateExamBank, validateWorkbookContent, MAX_COURSE_JSON_BYTES, MAX_EXAM_JSON_BYTES } from "./content-schema";
import { inventoryPremiumOrphans, loadCourse, putPremiumObject, publishedRow, restorePublishedContentToR2, type ContentKind } from "./content";
import { MAX_PERSONALIZED_WORKBOOK_BYTES } from "./workbook-pdf";
import { inspectPremiumStorageReadiness, inventorySupabaseWorkbookOrphans, migratePublishedWorkbookToSupabase, PREMIUM_WORKBOOK_BUCKET, putPremiumAddendumToSupabase, putPremiumWorkbookToSupabase, restorePublishedWorkbookToR2 } from "./storage";
import { inspectPremiumContentStorageReadiness } from "./supabase-content-storage";
import { inspectPremiumDatabaseReadiness } from "./database-readiness";
import { inspectPremiumReleaseReadiness } from "./release-readiness";
import { BoundedStreamError, readBoundedStream } from "./bounded-stream";

/** The single place that decides whether an admin may perform a Premium action. Today: any signed-in admin. */
export function premiumActor(admin: string): string {
  if (!admin || typeof admin !== "string") throw new HttpError(401, "unauthorised", "Authentication required");
  return `admin:${admin}`;
}

function reasonOf(body: Record<string, unknown>): string {
  const r = typeof body.reason === "string" ? body.reason.trim() : "";
  if (r.length < 10 || r.length > 300) throw new HttpError(400, "reason_required", "Give a justification of 10–300 characters. It is written to the audit log.");
  return r;
}

async function learnerByRef(env: Env, ref: unknown): Promise<{ id: string; public_ref: string }> {
  if (typeof ref !== "string" || !/^LN-[A-Z0-9-]{4,20}$/i.test(ref)) throw new HttpError(400, "invalid_learner_ref", "Enter a valid learner reference (LN-…).");
  const row = await env.DB.prepare("SELECT id, public_ref FROM learning_learners WHERE public_ref = ?").bind(ref.toUpperCase()).first<{ id: string; public_ref: string }>();
  if (!row) throw new HttpError(404, "learner_not_found", "No learner has that reference.");
  return row;
}

async function overview(env: Env) {
  const rev = await env.DB.prepare(
    `SELECT COALESCE(SUM(CASE WHEN status IN ('completed','refunded','partially_refunded') THEN amount_cents END), 0) AS gross_cents,
            COALESCE(SUM(refunded_cents), 0) AS refunded_cents,
            COALESCE(SUM(reversed_cents), 0) AS reversed_cents,
            COALESCE(SUM(paypal_fee_cents), 0) AS fee_cents,
            COUNT(CASE WHEN status IN ('completed','refunded','partially_refunded') THEN 1 END) AS paid_count
       FROM learning_purchases`,
  ).first<Record<string, number>>();
  const byStatus = await env.DB.prepare("SELECT status, COUNT(*) AS n FROM learning_purchases GROUP BY status").all<{ status: string; n: number }>();
  const attention = await env.DB.prepare(
    `SELECT SUM(CASE WHEN status = 'completed' AND activation_status NOT IN ('active','revoked') THEN 1 ELSE 0 END) AS paid_not_active,
            SUM(CASE WHEN status = 'review' THEN 1 ELSE 0 END) AS in_review,
            SUM(CASE WHEN status IN ('pending','approved') THEN 1 ELSE 0 END) AS open_checkouts
       FROM learning_purchases`,
  ).first<Record<string, number>>();
  const gross = rev?.gross_cents ?? 0, refunded = rev?.refunded_cents ?? 0, reversed = rev?.reversed_cents ?? 0;
  return {
    config: { enabled: premiumConfig(env).enabled, missing: premiumConfig(env).missing, priceCents: PREMIUM_PRICE_CENTS, currency: PREMIUM_CURRENCY },
    revenue: {
      grossCents: gross, refundedCents: refunded, reversedCents: reversed, netCents: gross - refunded - reversed, paypalFeesCents: rev?.fee_cents ?? 0,
      paidOrders: rev?.paid_count ?? 0,
      note: "Gross is every captured payment. Refunded is money returned. Reversed is payment taken back by PayPal or the payment provider. Net is gross minus refunds and reversals. PayPal fees are reported separately and are not deducted here.",
    },
    statusCounts: Object.fromEntries((byStatus.results ?? []).map((r) => [r.status, r.n])),
    attention: { paidNotActive: attention?.paid_not_active ?? 0, inReview: attention?.in_review ?? 0, openCheckouts: attention?.open_checkouts ?? 0 },
  };
}

async function inconsistencies(env: Env) {
  const paidNotActive = await env.DB.prepare(
    "SELECT reference, course_slug, status, activation_status, activation_error FROM learning_purchases WHERE status = 'completed' AND activation_status NOT IN ('active','revoked') LIMIT 50",
  ).all();
  const activeWithoutAccess = await env.DB.prepare(
    `SELECT p.reference, p.course_slug, p.status, p.activation_status FROM learning_purchases p
      WHERE p.activation_status = 'active' AND p.learner_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM learning_entitlements e WHERE e.learner_id = p.learner_id AND e.course_slug = p.course_slug AND e.status = 'active')
      LIMIT 50`,
  ).all();
  return { paidNotActive: paidNotActive.results ?? [], activeWithoutAccess: activeWithoutAccess.results ?? [] };
}

async function purchaseList(env: Env, url: URL) {
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 80).toUpperCase();
  const like = q.replace(/[\\%_]/g, "\\$&");
  const status = url.searchParams.get("status") ?? "";
  const rows = await env.DB.prepare(
    `SELECT p.reference, p.course_slug, p.status, p.activation_status, p.note, p.amount_cents, p.currency, p.refunded_cents, p.reversed_cents,
            p.paypal_order_id, p.created_at, p.completed_at, p.activated_at, p.refunded_at, p.reversed_at, p.activation_error,
            l.public_ref AS learner_ref, l.name AS learner_name
       FROM learning_purchases p LEFT JOIN learning_learners l ON l.id = p.learner_id
      WHERE (?1 = '' OR p.reference = ?1 OR p.paypal_order_id = ?1 OR l.public_ref = ?1 OR l.name LIKE '%' || ?2 || '%' ESCAPE '\\')
        AND (?3 = '' OR p.status = ?3)
      ORDER BY p.created_at DESC LIMIT 100`,
  ).bind(q, like, status).all();
  return rows.results ?? [];
}

async function purchaseDetail(env: Env, ref: string) {
  const p = await env.DB.prepare("SELECT * FROM learning_purchases WHERE reference = ?").bind(ref).first<PurchaseRow>();
  if (!p) throw new HttpError(404, "purchase_not_found", "Purchase not found.");
  const learner = p.learner_id ? await env.DB.prepare("SELECT public_ref, name FROM learning_learners WHERE id = ?").bind(p.learner_id).first<{ public_ref: string; name: string }>() : null;
  const events = p.learner_id
    ? await env.DB.prepare("SELECT at, actor, action, reason FROM learning_entitlement_events WHERE purchase_id = ? OR (learner_id = ? AND course_slug = ?) ORDER BY id DESC LIMIT 50")
        .bind(p.id, p.learner_id, p.course_slug).all()
    : { results: [] };
  // Exposes the linked learner's name and public code to authorised admins; payer/card details and raw PayPal payload are never stored.
  return {
    purchase: { reference: p.reference, courseSlug: p.course_slug, status: p.status, activationStatus: p.activation_status, note: p.note,
      amountCents: p.amount_cents, currency: p.currency, refundedCents: p.refunded_cents, reversedCents: p.reversed_cents, paypalOrderId: p.paypal_order_id,
      paypalCaptureId: p.paypal_capture_id, paypalFeeCents: p.paypal_fee_cents, paypalEnv: p.paypal_env, activationError: p.activation_error,
      createdAt: p.created_at, completedAt: p.completed_at, activatedAt: p.activated_at, refundedAt: p.refunded_at, reversedAt: p.reversed_at, lastCheckedAt: p.last_checked_at },
    learnerName: learner?.name ?? null,
    learnerRef: learner?.public_ref ?? null,
    events: events.results ?? [],
  };
}

async function grantOrRevoke(env: Env, actor: string, action: "grant" | "revoke" | "restore", body: Record<string, unknown>) {
  const learner = await learnerByRef(env, body.learnerRef);
  const course = getPremiumCourse(body.courseSlug);
  const reason = reasonOf(body);
  const ent = await getEntitlement(env, learner.id, course.slug);
  const now = nowSec();
  const target = `${learner.public_ref}:${course.slug}`;
  const auditStmt = () => env.DB.prepare(
    "INSERT INTO learning_audit (at, actor, action, target, detail) SELECT ?, ?, ?, ?, ? WHERE changes() = 1",
  ).bind(now, actor, `premium_${action}`, target, JSON.stringify({ reason }).slice(0, 1000));
  const eventStmt = (purchaseId: string | null, eventAction: string) => env.DB.prepare(
    "INSERT INTO learning_entitlement_events (at, learner_id, course_slug, purchase_id, actor, action, reason) SELECT ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1",
  ).bind(now, learner.id, course.slug, purchaseId, actor, eventAction, reason.slice(0, 300));

  let writes;
  if (action === "grant") {
    if (ent?.status === "active") throw new HttpError(409, "already_active", "This learner already has access.");
    if (ent) throw new HttpError(409, "use_restore", "This learner had access removed. Use restore instead, or a PayPal-verified purchase.");
    writes = await env.DB.batch([
      env.DB.prepare("INSERT INTO learning_entitlements (id, learner_id, course_slug, source, purchase_id, status, granted_at, updated_at) VALUES (?, ?, ?, 'manual', NULL, 'active', ?, ?)")
        .bind(newRowId(), learner.id, course.slug, now, now),
      eventStmt(null, "grant"),
      auditStmt(),
    ]);
  } else if (action === "revoke") {
    if (!ent || ent.status !== "active") throw new HttpError(409, "not_active", "This learner has no active access to remove.");
    writes = await env.DB.batch([
      env.DB.prepare("UPDATE learning_entitlements SET status = 'revoked', revoke_source = 'admin', revoked_at = ?1, updated_at = ?1 WHERE id = ?2 AND status = 'active'").bind(now, ent.id),
      eventStmt(ent.purchase_id, "revoke"),
      auditStmt(),
    ]);
  } else {
    // Restore only undoes an ADMIN removal. Refund-based removals are decided by PayPal state, never by hand.
    if (!ent || ent.status !== "revoked") throw new HttpError(409, "not_revoked", "This learner has no removed access to restore.");
    if (ent.revoke_source !== "admin") throw new HttpError(409, "refund_revocation", "Access was removed after a refund. It is restored only if PayPal later shows the payment as valid, through purchase reconciliation.");
    writes = await env.DB.batch([
      env.DB.prepare("UPDATE learning_entitlements SET status = 'active', revoke_source = NULL, revoked_at = NULL, updated_at = ?1 WHERE id = ?2 AND status = 'revoked' AND revoke_source = 'admin'").bind(now, ent.id),
      eventStmt(ent.purchase_id, "restore"),
      auditStmt(),
    ]);
  }
  if ((writes[0]?.meta?.changes ?? 0) !== 1 || (writes[1]?.meta?.changes ?? 0) !== 1 || (writes[2]?.meta?.changes ?? 0) !== 1) {
    throw new HttpError(409, "entitlement_changed", "Access changed while this request was being processed. Refresh and try again.");
  }
  return { learnerRef: learner.public_ref, courseSlug: course.slug, action };
}
async function publishContent(env: Env, actor: string, slugInput: string, kind: string, request: Request) {
  const course = getPremiumCourse(slugInput);
  if (kind !== "course" && kind !== "exam" && kind !== "workbook") throw new HttpError(404, "unknown_content_kind", "Unknown content type.");
  const maxBytes = kind === "course" ? MAX_COURSE_JSON_BYTES : kind === "exam" ? MAX_EXAM_JSON_BYTES : MAX_PERSONALIZED_WORKBOOK_BYTES;
  requireJson_(request, kind);
  const rawLength = request.headers.get("Content-Length");
  let expectedLength: number | undefined;
  if (rawLength !== null) {
    if (!/^\d+$/.test(rawLength)) throw new HttpError(400, "invalid_content_length", "The upload size header is invalid.");
    expectedLength = Number(rawLength);
    if (!Number.isSafeInteger(expectedLength) || expectedLength > maxBytes) {
      throw new HttpError(413, "too_large", "File too large.");
    }
  }
  let bytes: Uint8Array;
  try {
    bytes = await readBoundedStream(request.body, maxBytes, expectedLength);
  } catch (cause) {
    if (cause instanceof BoundedStreamError && cause.reason === "too_large") {
      throw new HttpError(413, "too_large", "File too large.");
    }
    throw new HttpError(400, "upload_body_invalid", "The upload body could not be read completely.");
  }
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) throw new HttpError(413, "too_large", "File too large or empty.");

  if (kind === "workbook") {
    const magic = String.fromCharCode(...bytes.slice(0, 5));
    if (magic !== "%PDF-") throw new HttpError(400, "not_a_pdf", "The file is not a PDF.");
    // A header alone is not proof of a usable workbook. Validate the document before
    // publishing it, otherwise checkout could accept payment for an unreadable PDF.
    let pageCount = 0;
    try {
      const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
      pageCount = pdf.getPageCount();
    } catch {
      throw new HttpError(422, "invalid_pdf", "The workbook must be a readable PDF with at least one page.");
    }
    if (pageCount < 1) throw new HttpError(422, "invalid_pdf", "The workbook must be a readable PDF with at least one page.");
    const row = await putPremiumWorkbookToSupabase(env, course.slug, bytes, actor);
    await audit(env, actor, "premium_workbook_published", course.slug, { version: row.version, sha256: row.sha256, bytes: row.size_bytes });
    return row;
  }

  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new HttpError(400, "invalid_json", "The file is not valid JSON."); }
  if (kind === "course") {
    const errors = validateCourseContent(parsed, course.slug);
    if (errors.length) throw new HttpError(422, "content_invalid", "The course content failed validation.", { errors: errors.slice(0, 40) });
  } else {
    const courseDoc = await loadCourse(env, course.slug).catch(() => null);
    if (!courseDoc) throw new HttpError(409, "course_first", "Publish the course content before its exam bank.");
    const errors = validateExamBank(parsed, courseModuleIds(courseDoc), course.slug);
    if (errors.length) throw new HttpError(422, "content_invalid", "The exam bank failed validation.", { errors: errors.slice(0, 40) });
  }
  const row = await putPremiumObject(env, course.slug, kind as ContentKind, bytes, "application/json", actor, "supabase");
  await audit(env, actor, `premium_${kind}_published`, course.slug, { version: row.version, sha256: row.sha256, bytes: row.size_bytes });
  return row;
}

function requireJson_(request: Request, kind: string) {
  const type = (request.headers.get("Content-Type") || "").toLowerCase();
  const want = kind === "workbook" ? "application/pdf" : "application/json";
  if (!type.includes(want)) throw new HttpError(415, "unsupported_media_type", `Content-Type must be ${want}.`);
}

export async function handlePremiumAdmin(request: Request, seg: string[], env: Env, adminEmail: string): Promise<Response | null> {
  if (seg[0] !== "premium") return null;
  const [, a, b, c] = seg;
  const method = request.method;
  const url = new URL(request.url);
  const actor = premiumActor(adminEmail);

  // Every mutating/admin POST action is held until the complete Premium schema is
  // present. The GET readiness endpoint remains available so operators can diagnose
  // the blocker; no partial migration can accidentally accept writes.
  if (method !== "GET" && method !== "HEAD") {
    const databaseReadiness = await inspectPremiumDatabaseReadiness(env);
    if (!databaseReadiness.ready) {
      throw new HttpError(503, "premium_database_not_ready", "Premium administration is read-only until all required database migrations and schema elements are ready.");
    }
  }

  if (a === "storage-readiness" && !b && method === "GET") return json({ ok: true, readiness: await inspectPremiumStorageReadiness(env) });
  if (a === "content-storage-readiness" && !b && method === "GET") return json({ ok: true, readiness: await inspectPremiumContentStorageReadiness(env) });
  if (a === "release-readiness" && !b && method === "GET") {
    return json({ ok: true, readiness: await inspectPremiumReleaseReadiness(env) });
  }
  if (a === "database-readiness" && !b && method === "GET") {
    const readiness = await inspectPremiumDatabaseReadiness(env);
    return json({ ok: true, readiness });
  }
  if (a === "overview" && method === "GET") return json({ ok: true, ...(await overview(env)), courses: PREMIUM_COURSES.map((x) => x.slug) });
  if (a === "inconsistencies" && method === "GET") return json({ ok: true, ...(await inconsistencies(env)) });
  if (a === "purchases" && !b && method === "GET") return json({ ok: true, purchases: await purchaseList(env, url) });
  if (a === "purchases" && b && !c && method === "GET") return json({ ok: true, ...(await purchaseDetail(env, b)) });
  if (a === "purchases" && b && c === "reconcile" && method === "POST") {
    const cfg = premiumConfig(env);
    if (!cfg.enabled) throw new HttpError(503, "premium_disabled", "Premium is not enabled, so PayPal cannot be checked.");
    const p = await getPurchase(env, (await env.DB.prepare("SELECT id FROM learning_purchases WHERE reference = ?").bind(b).first<{ id: string }>())?.id ?? "");
    if (!p) throw new HttpError(404, "purchase_not_found", "Purchase not found.");
    const after = await reconcilePurchase(env, cfg, p.id, actor);
    await audit(env, actor, "premium_reconciled", b, { status: after.status, activation: after.activation_status });
    return json({ ok: true, reference: after.reference, status: after.status, activationStatus: after.activation_status });
  }
  if (a === "entitlements" && (b === "grant" || b === "revoke" || b === "restore") && !c && method === "POST") {
    requireJson(request);
    const body = await readJson(request, 4096);
    return json({ ok: true, ...(await grantOrRevoke(env, actor, b, body)) });
  }
  if (a === "content" && b === "orphans" && !c && method === "GET") {
    const graceRaw = Number(url.searchParams.get("graceDays") ?? "7");
    const limitRaw = Number(url.searchParams.get("limit") ?? "50");
    if (!Number.isInteger(graceRaw) || graceRaw < 7 || graceRaw > 90) {
      throw new HttpError(400, "invalid_grace_period", "Choose a grace period from 7 to 90 days.");
    }
    if (!Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > 100) {
      throw new HttpError(400, "invalid_result_limit", "Choose a result limit from 1 to 100.");
    }
    return json({ ok: true, inventory: await inventoryPremiumOrphans(env, graceRaw, limitRaw) });
  }
  if (a === "content" && b === "supabase-orphans" && !c && method === "POST") {
    requireJson(request);
    const body = await readJson(request, 2048);
    const reason = reasonOf(body);
    const graceDays = body.graceDays === undefined ? 7 : Number(body.graceDays);
    const limit = body.limit === undefined ? 50 : Number(body.limit);
    try {
      const inventory = await inventorySupabaseWorkbookOrphans(env, graceDays, limit);
      await audit(env, actor, "premium_supabase_orphan_inventory", PREMIUM_WORKBOOK_BUCKET, {
        graceDays, scannedObjects: inventory.scannedObjects, candidateCount: inventory.candidateCount,
        unknownAgeCount: inventory.unknownAgeCount, reason,
      });
      return json({ ok: true, inventory });
    } catch (cause) {
      try {
        await audit(env, actor, "premium_supabase_orphan_inventory_failed", PREMIUM_WORKBOOK_BUCKET, {
          graceDays, limit, errorCode: cause instanceof HttpError ? cause.code : "unexpected_error", reason,
        });
      } catch { /* Preserve the original inventory failure if the audit store is also unavailable. */ }
      throw cause;
    }
  }
  if (a === "content" && b && c === "migrate-workbook" && method === "POST") {
    requireJson(request);
    const body = await readJson(request, 2048);
    const reason = reasonOf(body);
    const course = getPremiumCourse(b);
    const row = await publishedRow(env, course.slug, "workbook");
    if (!row) throw new HttpError(404, "workbook_not_published", "There is no published workbook to migrate.");
    let result: Awaited<ReturnType<typeof migratePublishedWorkbookToSupabase>>;
    try {
      result = await migratePublishedWorkbookToSupabase(env, row);
    } catch (cause) {
      // Record a bounded failure outcome without logging credentials, URLs, or raw upstream errors.
      try {
        await audit(env, actor, "premium_workbook_migration_failed", course.slug, {
          version: row.version, provider: row.storage_provider ?? "r2",
          errorCode: cause instanceof HttpError ? cause.code : "unexpected_error", reason,
        });
      } catch { /* Preserve the original storage failure if the audit store is also unavailable. */ }
      throw cause;
    }
    await audit(env, actor, "premium_workbook_migrated", course.slug, {
      provider: result.provider, bytes: result.bytes, sha256: result.sha256,
      alreadyMigrated: result.alreadyMigrated, reason,
    });
    return json({ ok: true, migration: {
      courseSlug: course.slug, provider: result.provider, alreadyMigrated: result.alreadyMigrated,
      bytes: result.bytes, sha256: result.sha256, r2RollbackCopyRetained: true,
    } });
  }
  if (a === "content" && b && c === "restore-r2" && method === "POST") {
    requireJson(request);
    const body = await readJson(request, 2048);
    const reason = reasonOf(body);
    const course = getPremiumCourse(b);
    const kind = body.kind === undefined ? "workbook" : body.kind;
    if (kind !== "workbook" && kind !== "course" && kind !== "exam") {
      throw new HttpError(400, "content_kind_invalid", "Choose workbook, course or exam content to restore.");
    }
    const row = await publishedRow(env, course.slug, kind);
    if (!row) throw new HttpError(404, "content_not_published", "There is no published content of that type to restore.");
    let result: { provider: "r2"; alreadyOnR2: boolean; bytes: number; sha256: string };
    try {
      result = kind === "workbook"
        ? await restorePublishedWorkbookToR2(env, row)
        : await restorePublishedContentToR2(env, row);
    } catch (cause) {
      try {
        await audit(env, actor, `premium_${kind}_rollback_failed`, course.slug, {
          version: row.version, provider: row.storage_provider ?? "r2",
          errorCode: cause instanceof HttpError ? cause.code : "unexpected_error", reason,
        });
      } catch { /* Preserve the original storage failure if the audit store is also unavailable. */ }
      throw cause;
    }
    await audit(env, actor, `premium_${kind}_restored_r2`, course.slug, {
      provider: result.provider, bytes: result.bytes, sha256: result.sha256,
      alreadyOnR2: result.alreadyOnR2, reason,
    });
    return json({ ok: true, rollback: {
      courseSlug: course.slug, kind, provider: result.provider, alreadyOnR2: result.alreadyOnR2,
      bytes: result.bytes, sha256: result.sha256, supabaseCopyRetained: true,
    } });
  }
  if (a === "content" && b && c === "addendum" && method === "POST") {
    const course = getPremiumCourse(b);
    requireJson_(request, "workbook");
    const rawLength = request.headers.get("Content-Length");
    const expectedLength = rawLength !== null && /^\d+$/.test(rawLength) ? Number(rawLength) : undefined;
    const bytes = await readBoundedStream(request.body, MAX_PERSONALIZED_WORKBOOK_BYTES, expectedLength);
    if (bytes.byteLength === 0 || String.fromCharCode(...bytes.slice(0, 5)) !== "%PDF-") {
      throw new HttpError(400, "not_a_pdf", "The file is not a PDF.");
    }
    try {
      const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
      if (pdf.getPageCount() < 1) throw new Error("empty");
    } catch {
      throw new HttpError(422, "invalid_pdf", "The supplementary addendum must be a readable PDF with at least one page.");
    }
    const result = await putPremiumAddendumToSupabase(env, course.slug, bytes);
    const existingAudit = result.alreadyStored
      ? await env.DB.prepare(
          "SELECT 1 AS found FROM learning_audit WHERE action = 'premium_addendum_published' AND target = ? AND detail LIKE ? LIMIT 1",
        ).bind(course.slug, `%${result.sha256}%`).first()
      : null;
    if (!existingAudit) {
      await audit(env, actor, "premium_addendum_published", course.slug, {
        sha256: result.sha256, bytes: result.bytes, reconciled: result.alreadyStored,
      });
    }
    return json({ ok: true, published: {
      courseSlug: course.slug, kind: "addendum", sha256: result.sha256, bytes: result.bytes,
      alreadyStored: result.alreadyStored,
    } }, result.alreadyStored ? 200 : 201);
  }
  if (a === "content" && b && c && method === "POST") {
    const row = await publishContent(env, actor, b, c, request);
    return json({ ok: true, published: { courseSlug: row.course_slug, kind: row.kind, version: row.version, sha256: row.sha256, bytes: row.size_bytes } }, 201);
  }
  if (a === "content" && b && method === "GET") {
    getPremiumCourse(b);
    const rows = await Promise.all((["course", "exam", "workbook"] as ContentKind[]).map((k) => publishedRow(env, b, k)));
    return json({ ok: true, courseSlug: b, published: rows.filter(Boolean).map((r) => ({ kind: r!.kind, provider: r!.storage_provider ?? "r2", version: r!.version, sha256: r!.sha256, bytes: r!.size_bytes, publishedAt: r!.published_at })) });
  }
  return error("Not found", 404);
}
