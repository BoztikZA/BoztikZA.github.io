// Boztik Learning Premium: private content publication records and entitlement-gated readers. Supabase is primary for new JSON; R2 copies are retained for recovery.
// Nothing here is reachable without an entitlement check in the caller. Keys are built here, never from user input.
import type { Env } from "../../types";
import { HttpError } from "../../types";
import { nowSec } from "../core";
import { PREMIUM_COURSES } from "./catalogue";
import { MAX_PERSONALIZED_WORKBOOK_BYTES } from "./workbook-pdf";
import { putPrivatePremiumContentObject, readPrivatePremiumContentObject } from "./supabase-content-storage";
import { BoundedStreamError, readBoundedStream } from "./bounded-stream";
import { MAX_COURSE_JSON_BYTES, MAX_EXAM_JSON_BYTES } from "./content-schema";

export type ContentKind = "course" | "exam" | "workbook";
export const PREMIUM_R2_PREFIX = "learning-premium/";
const KEY_RE = /^learning-premium\/(content\/[a-z0-9-]+\/(course|exam)(?:-[a-f0-9]{64})?\.json|workbooks\/[a-z0-9-]+(?:-[a-f0-9]{64})?\.pdf)$/;
const SHA256_RE = /^[a-f0-9]{64}$/;

export function premiumKey(kind: ContentKind, slug: string, sha256?: string): string {
  if (!PREMIUM_COURSES.some((c) => c.slug === slug)) throw new Error("not a premium slug");
  if (sha256 !== undefined && !SHA256_RE.test(sha256)) throw new Error("invalid premium content digest");
  const suffix = sha256 ? `-${sha256}` : "";
  const key = kind === "workbook" ? `learning-premium/workbooks/${slug}${suffix}.pdf` : `learning-premium/content/${slug}/${kind}${suffix}.json`;
  assertPremiumKey(key);
  return key;
}

export function assertPremiumKey(key: string): void {
  if (!KEY_RE.test(key) || key.includes("..")) throw new Error("unsafe premium object key");
}

/** Accept legacy stable keys during rollout, but bind new immutable keys to the published digest. */
export function assertPremiumKeyMatches(kind: ContentKind, slug: string, key: string, sha256?: string): void {
  assertPremiumKey(key);
  let legacy: string;
  let immutable: string | null = null;
  try {
    legacy = premiumKey(kind, slug);
    if (sha256 && SHA256_RE.test(sha256)) immutable = premiumKey(kind, slug, sha256);
  } catch {
    throw new HttpError(503, "premium_content_identity_invalid", "The published Premium content identity is invalid.");
  }
  if (key !== legacy && key !== immutable) {
    throw new HttpError(503, "premium_content_key_invalid", "The published Premium object key does not match its course and content type.");
  }
}

export interface PublishedRow { course_slug: string; kind: ContentKind; r2_key: string; sha256: string; size_bytes: number; version: number; published_at: number; storage_provider?: "r2" | "supabase" }

export async function publishedRow(env: Env, slug: string, kind: ContentKind): Promise<PublishedRow | null> {
  return env.DB.prepare("SELECT * FROM learning_premium_content WHERE course_slug = ? AND kind = ?").bind(slug, kind).first<PublishedRow>();
}

/**
 * A course is saleable only when all three learner deliverables are published:
 * the lesson content, its exam bank, and its PDF workbook. Publishing only the
 * lesson JSON must never expose a checkout that cannot fulfil the purchase.
 */
export async function hasCompletePublishedCourse(env: Env, slug: string): Promise<boolean> {
  const rows = await env.DB.prepare(
    "SELECT kind FROM learning_premium_content WHERE course_slug = ? AND kind IN ('course', 'exam', 'workbook')",
  ).bind(slug).all<{ kind: ContentKind }>();
  const kinds = new Set((rows.results ?? []).map((row) => row.kind));
  return kinds.has("course") && kinds.has("exam") && kinds.has("workbook");
}

/** Read the complete, saleable-course catalogue in one bounded query instead of one D1 read per course. */
export async function publishedCourseSlugs(env: Env): Promise<Set<string>> {
  const slugs = PREMIUM_COURSES.map((course) => course.slug);
  if (!slugs.length) return new Set();
  const placeholders = slugs.map(() => "?").join(", ");
  const rows = await env.DB.prepare(
    `SELECT course_slug FROM learning_premium_content
      WHERE kind IN ('course', 'exam', 'workbook') AND course_slug IN (${placeholders})
      GROUP BY course_slug HAVING COUNT(DISTINCT kind) = 3`,
  ).bind(...slugs).all<{ course_slug: string }>();
  return new Set((rows.results ?? []).map((row) => row.course_slug));
}

/**
 * Read-only inventory of aged Premium R2 objects that are not referenced by the publication table.
 * This deliberately does not delete: R2 and D1 cannot provide a cross-service atomic delete/publish transaction.
 */
export async function inventoryPremiumOrphans(env: Env, graceDays: number, resultLimit: number) {
  const published = await env.DB.prepare("SELECT r2_key FROM learning_premium_content").all<{ r2_key: string }>();
  const publishedKeys = new Set((published.results ?? []).map((row) => row.r2_key));
  const cutoff = nowSec() - graceDays * 86400;
  const candidates: Array<{ key: string; sizeBytes: number; uploadedAt: number; ageDays: number }> = [];
  let scannedObjects = 0;
  let cursor: string | undefined;
  let pages = 0;
  let candidateCount = 0;
  const seenCursors = new Set<string>();
  do {
    const page = await env.BUCKET.list({ prefix: PREMIUM_R2_PREFIX, limit: 1000, ...(cursor ? { cursor } : {}) });
    pages += 1;
    for (const object of page.objects) {
      scannedObjects += 1;
      try { assertPremiumKey(object.key); } catch { continue; }
      const uploadedAt = Math.floor(object.uploaded.getTime() / 1000);
      if (!Number.isFinite(uploadedAt) || !Number.isSafeInteger(object.size) || object.size < 0) {
        throw new HttpError(503, "orphan_scan_invalid_metadata", "The Premium storage inventory returned invalid object metadata. No objects were changed.");
      }
      if (publishedKeys.has(object.key) || uploadedAt > cutoff) continue;
      candidateCount += 1;
      if (candidates.length < resultLimit) {
        candidates.push({
          key: object.key,
          sizeBytes: object.size,
          uploadedAt,
          ageDays: Math.floor((nowSec() - uploadedAt) / 86400),
        });
      }
    }
    if (page.truncated && !page.cursor) {
      throw new HttpError(503, "orphan_scan_incomplete", "The Premium storage inventory could not be completed safely. No objects were changed.");
    }
    const nextCursor = page.truncated ? page.cursor : undefined;
    if (nextCursor && seenCursors.has(nextCursor)) {
      throw new HttpError(503, "orphan_scan_cursor_repeated", "The Premium storage inventory could not advance safely. No objects were changed.");
    }
    if (nextCursor) seenCursors.add(nextCursor);
    cursor = nextCursor;
    if (page.truncated && pages >= 100) {
      throw new HttpError(503, "orphan_scan_limit", "The Premium storage inventory exceeded its safe scan limit. No objects were changed.");
    }
  } while (cursor);
  return { graceDays, scannedObjects, candidateCount, candidates, complete: true, deletionPerformed: false, generatedAt: nowSec() };
}

export async function putPremiumObject(env: Env, slug: string, kind: ContentKind, bytes: Uint8Array, contentType: string, actor: string, storageProvider: "r2" | "supabase" = "r2"): Promise<PublishedRow> {
  if (kind === "workbook" && bytes.byteLength > MAX_PERSONALIZED_WORKBOOK_BYTES) {
    throw new HttpError(413, "workbook_too_large", "Premium workbooks must be 10 MiB or smaller so they can be prepared safely for each learner.");
  }
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const sha256 = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  // Content-addressed keys keep the currently published object intact until the new object is verified and D1 is advanced.
  const key = premiumKey(kind, slug, sha256);
  if (storageProvider === "supabase" && (kind === "workbook" || contentType !== "application/json")) {
    throw new HttpError(400, "premium_storage_kind_invalid", "Only Premium course and exam JSON can use the course-content bucket.");
  }
  // Keep a verified R2 rollback copy even when Supabase is the active provider.
  // If either copy cannot be verified, D1 is not advanced to the new publication.
  const stored = await env.BUCKET.put(key, bytes, { httpMetadata: { contentType }, customMetadata: { sha256, sizeBytes: String(bytes.byteLength) }, sha256: digest });
  const storedSha256 = stored?.checksums?.sha256
    ? [...new Uint8Array(stored.checksums.sha256)].map((b) => b.toString(16).padStart(2, "0")).join("")
    : "";
  if (!stored || stored.key !== key || stored.size !== bytes.byteLength ||
      stored.customMetadata?.sha256 !== sha256 || stored.customMetadata?.sizeBytes !== String(bytes.byteLength) ||
      storedSha256 !== sha256) {
    throw new HttpError(503, "content_store_unverified", "The Premium R2 recovery copy could not be verified. The previous published version remains active; retry the publish.");
  }
  if (storageProvider === "supabase") await putPrivatePremiumContentObject(env, key, bytes);
  const prior = await publishedRow(env, slug, kind);
  const expectedVersion = prior?.version ?? 0;
  const version = expectedVersion + 1;
  const now = nowSec();
  const published = await env.DB.prepare(
    `INSERT INTO learning_premium_content (course_slug, kind, r2_key, sha256, size_bytes, version, published_at, published_by, storage_provider)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (course_slug, kind) DO UPDATE SET r2_key = excluded.r2_key, sha256 = excluded.sha256, size_bytes = excluded.size_bytes,
       version = excluded.version, published_at = excluded.published_at, published_by = excluded.published_by,
       storage_provider = excluded.storage_provider
     WHERE learning_premium_content.version = ?`,
  ).bind(slug, kind, key, sha256, bytes.byteLength, version, now, actor, storageProvider, expectedVersion).run();
  // Compare-and-swap prevents two administrators publishing from the same old version and silently
  // overwriting each other's version number or publication pointer. The losing upload remains an
  // unreferenced, digest-addressed R2 object and can be cleaned up by a separate retention process.
  if ((published.meta?.changes ?? 0) !== 1) {
    throw new HttpError(409, "content_publish_conflict", "Another administrator published this content at the same time. Refresh the content list and retry your publication.");
  }
  return { course_slug: slug, kind, r2_key: key, sha256, size_bytes: bytes.byteLength, version, published_at: now, storage_provider: storageProvider };
}

async function readJsonObject<T>(env: Env, slug: string, kind: "course" | "exam"): Promise<T> {
  const row = await publishedRow(env, slug, kind);
  if (!row) throw new HttpError(503, "content_not_published", "This Premium course is not available yet.");
  assertPremiumKeyMatches(kind, slug, row.r2_key, row.sha256);
  let bytes: Uint8Array;
  if ((row.storage_provider ?? "r2") === "supabase") {
    bytes = await readPrivatePremiumContentObject(env, row.r2_key, row.size_bytes, row.sha256);
  } else {
    const obj = await env.BUCKET.get(row.r2_key);
    if (!obj) throw new HttpError(503, "content_missing", "This Premium course is temporarily unavailable.");
    const maxBytes = row.kind === "exam" ? MAX_EXAM_JSON_BYTES : MAX_COURSE_JSON_BYTES;
    if (!Number.isSafeInteger(row.size_bytes) || row.size_bytes < 1 ||
        row.size_bytes > maxBytes || obj.size !== row.size_bytes) {
      throw new HttpError(503, "content_updating", "This Premium course is being updated. Please reload in a moment.");
    }
    try {
      bytes = await readBoundedStream(obj.body, maxBytes, row.size_bytes);
    } catch (cause) {
      const detail = cause instanceof BoundedStreamError ? cause.reason : "read_failed";
      throw new HttpError(503, "content_updating", "This Premium course is being updated. Please reload in a moment.", { detail });
    }
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const actualSha256 = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    if (bytes.byteLength !== row.size_bytes || actualSha256 !== row.sha256) {
      throw new HttpError(503, "content_updating", "This Premium course is being updated. Please reload in a moment.");
    }
  }
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}

/** Load the course body and its published digest from the same content row. */
export async function loadCourseWithVersion(env: Env, slug: string): Promise<{ course: Record<string, any>; sha256: string }> {
  const row = await publishedRow(env, slug, "course");
  if (!row) throw new HttpError(503, "content_not_published", "This Premium course is not available yet.");
  assertPremiumKeyMatches("course", slug, row.r2_key, row.sha256);
  let bytes: Uint8Array;
  if ((row.storage_provider ?? "r2") === "supabase") {
    bytes = await readPrivatePremiumContentObject(env, row.r2_key, row.size_bytes, row.sha256);
  } else {
    const obj = await env.BUCKET.get(row.r2_key);
    if (!obj) throw new HttpError(503, "content_missing", "This Premium course is temporarily unavailable.");
    if (!Number.isSafeInteger(row.size_bytes) || row.size_bytes < 1 ||
        row.size_bytes > MAX_COURSE_JSON_BYTES || obj.size !== row.size_bytes) {
      throw new HttpError(503, "content_updating", "This Premium course is being updated. Please reload in a moment.");
    }
    try {
      bytes = await readBoundedStream(obj.body, MAX_COURSE_JSON_BYTES, row.size_bytes);
    } catch (cause) {
      const detail = cause instanceof BoundedStreamError ? cause.reason : "read_failed";
      throw new HttpError(503, "content_updating", "This Premium course is being updated. Please reload in a moment.", { detail });
    }
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const actualSha256 = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    if (bytes.byteLength !== row.size_bytes || actualSha256 !== row.sha256) {
      throw new HttpError(503, "content_updating", "This Premium course is being updated. Please reload in a moment.");
    }
  }
  return { course: JSON.parse(new TextDecoder().decode(bytes)) as Record<string, any>, sha256: row.sha256 };
}

/**
 * Explicit, audited rollback for course/exam JSON. The verified R2 copy is retained
 * when Supabase is active; this only switches the D1 provider pointer.
 */
export async function restorePublishedContentToR2(env: Env, row: PublishedRow): Promise<{ provider: "r2"; alreadyOnR2: boolean; bytes: number; sha256: string }> {
  if (row.kind === "workbook") throw new HttpError(400, "content_kind_invalid", "Use the workbook restore operation for PDF files.");
  if ((row.storage_provider ?? "r2") === "r2") {
    const obj = await env.BUCKET.get(row.r2_key);
    if (!obj) throw new HttpError(503, "content_rollback_missing", "The retained R2 recovery copy is unavailable.");
    const bytes = new Uint8Array(await obj.arrayBuffer());
    const actual = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
    if (bytes.byteLength !== row.size_bytes || actual !== row.sha256) throw new HttpError(503, "content_rollback_integrity_failed", "The retained R2 recovery copy failed its integrity check.");
    return { provider: "r2", alreadyOnR2: true, bytes: row.size_bytes, sha256: row.sha256 };
  }
  if (row.storage_provider !== "supabase") throw new HttpError(409, "content_storage_provider_conflict", "The published content has an unsupported storage provider.");
  const obj = await env.BUCKET.get(row.r2_key);
  if (!obj) throw new HttpError(503, "content_rollback_missing", "The retained R2 recovery copy is unavailable.");
  const bytes = new Uint8Array(await obj.arrayBuffer());
  const actual = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (bytes.byteLength !== row.size_bytes || actual !== row.sha256) throw new HttpError(503, "content_rollback_integrity_failed", "The retained R2 recovery copy failed its integrity check.");
  const changed = await env.DB.prepare(
    `UPDATE learning_premium_content SET storage_provider = 'r2'
      WHERE course_slug = ? AND kind = ? AND storage_provider = 'supabase'
        AND r2_key = ? AND sha256 = ? AND size_bytes = ? AND version = ?`,
  ).bind(row.course_slug, row.kind, row.r2_key, row.sha256, row.size_bytes, row.version).run();
  if ((changed.meta?.changes ?? 0) !== 1) {
    const current = await publishedRow(env, row.course_slug, row.kind);
    if (current?.storage_provider === "r2" && current.r2_key === row.r2_key && current.sha256 === row.sha256 &&
        current.size_bytes === row.size_bytes && current.version === row.version) {
      return { provider: "r2", alreadyOnR2: true, bytes: row.size_bytes, sha256: row.sha256 };
    }
    throw new HttpError(409, "content_rollback_conflict", "The published content changed during rollback. Refresh and retry.");
  }
  return { provider: "r2", alreadyOnR2: false, bytes: row.size_bytes, sha256: row.sha256 };
}

export const loadCourse = (env: Env, slug: string) => readJsonObject<Record<string, any>>(env, slug, "course");
export const loadExam = (env: Env, slug: string) => readJsonObject<Record<string, any>>(env, slug, "exam");

/** Lesson view for an entitled learner. Only one lesson's blocks are returned per call. */
export function lessonView(course: Record<string, any>, lessonId: string, passedCheckIds: ReadonlySet<string> = new Set()) {
  const modules = course.modules ?? [];
  const flatLessons = modules.flatMap((module: Record<string, any>) =>
    (module.lessons ?? []).map((lesson: Record<string, any>) => ({ id: lesson.id, title: lesson.title })));
  const lessonIndex = flatLessons.findIndex((lesson: Record<string, any>) => lesson.id === lessonId);
  if (lessonIndex < 0) throw new HttpError(404, "lesson_not_found", "That lesson does not exist in this course.");

  for (const m of modules) {
    const l = (m.lessons ?? []).find((x: Record<string, any>) => x.id === lessonId);
    if (l) {
      // Formative answer keys stay private. The Worker evaluates submitted choices against the private published content store.
      const blocks = (l.blocks ?? []).map((b: Record<string, any>) => {
        if (b?.type !== "check") return b;
        const { correct: _correct, explain: _explain, ...publicBlock } = b;
        return { ...publicBlock, passed: passedCheckIds.has(b.id) };
      });
      return {
        module: { id: m.id, title: m.title },
        lesson: { id: l.id, title: l.title, minutes: l.minutes, blocks },
        navigation: {
          previous: lessonIndex > 0 ? flatLessons[lessonIndex - 1] : null,
          next: lessonIndex < flatLessons.length - 1 ? flatLessons[lessonIndex + 1] : null,
        },
      };
    }
  }
  throw new HttpError(404, "lesson_not_found", "That lesson does not exist in this course.");
}

/** Course outline without lesson bodies. Still paid material (objectives, project, references): only call after the entitlement check. */
export function outlineView(course: Record<string, any>) {
  return {
    title: course.title, subtitle: course.subtitle, level: course.level, estimatedHours: course.estimatedHours,
    outcomes: course.outcomes, prerequisites: course.prerequisites,
    modules: (course.modules ?? []).map((m: Record<string, any>) => ({
      id: m.id, title: m.title, summary: m.summary, objectives: m.objectives,
      lessons: (m.lessons ?? []).map((l: Record<string, any>) => ({ id: l.id, title: l.title, minutes: l.minutes })),
    })),
    finalProject: course.finalProject, references: course.references, furtherLearning: course.furtherLearning,
  };
}