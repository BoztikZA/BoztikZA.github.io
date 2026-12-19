// Spotlight data minimisation for archived (expired / declined) records.
//
// Policy (documented here and in docs/spotlight-2-0.md):
//  * An expired listing is kept as an ARCHIVED tombstone so administration and reporting keep the historical record
//    (name, category, description, links, dates, decisions, analytics). It is never shown publicly and is excluded from
//    every active result because all public queries require status='published'.
//  * R2 images are deleted when a listing expires (storage protection). The only exception is an image that a
//    Spotlight of the Week archive entry references: that entry is a permanent, administrator-approved public record.
//  * Personal data with no ongoing operational need is cleared (redacted):
//      - contact email and the email-outbox recipient,
//      - the private owner-link hash (the link stops working),
//      - information-request / response notes written to or by the applicant,
//      - the private editorial story and editorial photo.
//    Listings that had been published are redacted immediately at expiry. Declined or never-reviewed applications
//    keep their contact details for 30 days (the applicant may still be corresponding about the outcome), then are redacted.
//  * Redaction is idempotent and safe to retry; `redacted_at` records when it was done.
import type { Env } from "../types";
import { deleteObject } from "./r2";
import { markUncertain } from "./storage";

const nowSec = () => Math.floor(Date.now() / 1000);

export type SpotlightCleanupTask = "expiry" | "retention";
export type SpotlightCleanupFailureCode = "expiry_cleanup_failed" | "retention_redaction_failed";
const CLEANUP_RETRY_BASE_SECONDS = 5 * 60;

/** Persist task-specific exponential backoff so one failed profile cannot monopolise a bounded cron queue. */
export async function deferSpotlightCleanup(env: Env, profileId: string, task: SpotlightCleanupTask, errorCode: SpotlightCleanupFailureCode, timestamp = nowSec()): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO spotlight_cleanup_retries (profile_id,task,attempts,next_attempt_at,last_error,updated_at)
     VALUES (?, ?, 1, ?, ?, ?)
     ON CONFLICT(profile_id,task) DO UPDATE SET
       attempts=MIN(spotlight_cleanup_retries.attempts+1,16),
       next_attempt_at=excluded.updated_at+MIN(86400,300*(1 << MIN(spotlight_cleanup_retries.attempts,9))),
       last_error=excluded.last_error,updated_at=excluded.updated_at`,
  ).bind(profileId,task,timestamp+CLEANUP_RETRY_BASE_SECONDS,errorCode,timestamp).run();
}

/** Clear a retry marker after success or when the profile is no longer eligible. */
export async function clearSpotlightCleanupRetry(env: Env, profileId: string, task: SpotlightCleanupTask): Promise<void> {
  await env.DB.prepare("DELETE FROM spotlight_cleanup_retries WHERE profile_id=? AND task=?").bind(profileId,task).run();
}

/** Grace period before a never-published archived application is redacted. */
export const UNPUBLISHED_REDACTION_GRACE_SECONDS = 30 * 24 * 60 * 60;

/** Only images in a published or archived public weekly snapshot are exempt from profile-image cleanup. */
export async function weeklyProtectedKeys(env: Env, keys: Array<string | null | undefined>): Promise<Set<string>> {
  const wanted = keys.filter((key): key is string => Boolean(key));
  if (!wanted.length) return new Set();
  const placeholders = wanted.map(() => "?").join(",");
  const rows = await env.DB.prepare(
    `SELECT editorial_image_key AS key FROM spotlight_weekly
       WHERE status IN ('published','archived') AND editorial_image_key IN (${placeholders})
     UNION SELECT main_image_key AS key FROM spotlight_weekly
       WHERE status IN ('published','archived') AND main_image_key IN (${placeholders})`,
  ).bind(...wanted, ...wanted).all<{ key: string }>();
  return new Set((rows.results || []).map(row => row.key));
}

/**
 * Clears personal data from ONE archived profile. Returns false when the profile is not archived (never redacts a
 * live profile) or was already redacted.
 */
export async function redactArchivedProfile(env: Env, profileId: string): Promise<boolean> {
  const t = nowSec();
  const result = await env.DB.batch([
    env.DB.prepare(
      `UPDATE spotlight_profiles
          SET contact_email='',owner_token_hash=NULL,info_request_note=NULL,info_response_note=NULL,
              editorial_story=NULL,website_url=NULL,social_links='{}',download_links=NULL,redacted_at=?,updated_at=?
        WHERE id=? AND status='archived' AND redacted_at IS NULL`,
    ).bind(t, t, profileId),
    env.DB.prepare(
      "UPDATE spotlight_email_outbox SET recipient=NULL WHERE profile_id=? AND changes()>0",
    ).bind(profileId),
  ]);
  return (result[0]?.meta.changes || 0) === 1;
}

/**
 * Deletes an archived profile's editorial photo from R2 (unless a weekly entry references it) and clears the columns.
 * Returns the number of R2 objects removed. A failed R2 delete leaves the row untouched so the next run retries.
 */
export async function removeEditorialImage(env: Env, profileId: string): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT editorial_image_key FROM spotlight_profiles WHERE id=? AND status='archived'",
  ).bind(profileId).first<{ editorial_image_key: string | null }>();
  const key = row?.editorial_image_key;
  if (!key) return 0;
  const protectedKeys = await weeklyProtectedKeys(env, [key]);
  let removed = 0;
  if (!protectedKeys.has(key)) {
    await deleteObject(env, key); // throws on failure => caller retries next run, D1 untouched
    removed = 1;
  }
  await env.DB.prepare(
    "UPDATE spotlight_profiles SET editorial_image_key=NULL,editorial_image_size=0,editorial_image_content_type=NULL,editorial_consent_at=NULL WHERE id=? AND status='archived' AND editorial_image_key IS ?",
  ).bind(profileId, key).run();
  return removed;
}

export interface RetentionReport { redacted: number; images_removed: number; failed: number }

/**
 * Catch-up sweep: redact every archived profile that is past its grace period. Published-origin tombstones have no
 * grace; never-published ones wait UNPUBLISHED_REDACTION_GRACE_SECONDS from archiving.
 */
export async function runSpotlightRetention(env: Env, max = 25): Promise<RetentionReport> {
  const t = nowSec();
  await env.DB.prepare(
    `DELETE FROM spotlight_cleanup_retries
      WHERE task='retention' AND NOT EXISTS (
        SELECT 1 FROM spotlight_profiles p
         WHERE p.id=spotlight_cleanup_retries.profile_id AND p.status='archived' AND p.redacted_at IS NULL
           AND (p.published_at IS NOT NULL OR COALESCE(p.archived_at,p.updated_at)<=?)
      )`,
  ).bind(t - UNPUBLISHED_REDACTION_GRACE_SECONDS).run();
  const due = await env.DB.prepare(
    `SELECT id FROM spotlight_profiles
      WHERE status='archived' AND redacted_at IS NULL
        AND ( published_at IS NOT NULL
              OR COALESCE(archived_at,updated_at) <= ? )
        AND NOT EXISTS (SELECT 1 FROM spotlight_cleanup_retries r WHERE r.profile_id=spotlight_profiles.id AND r.task='retention' AND r.next_attempt_at>?)
      ORDER BY COALESCE(archived_at,updated_at) LIMIT ?`,
  ).bind(t - UNPUBLISHED_REDACTION_GRACE_SECONDS, t, max).all<{ id: string }>();
  const report: RetentionReport = { redacted: 0, images_removed: 0, failed: 0 };
  for (const { id } of due.results || []) {
    try {
      report.images_removed += await removeEditorialImage(env, id);
      if (await redactArchivedProfile(env, id)) report.redacted += 1;
      await clearSpotlightCleanupRetry(env, id, "retention");
    } catch (error) {
      console.error("[spotlight] retention redaction failed", id, error);
      await deferSpotlightCleanup(env, id, "retention", "retention_redaction_failed", t);
      report.failed += 1;
    }
  }
  if (report.images_removed) await markUncertain(env, "spotlight_retention_images_removed");
  return report;
}
