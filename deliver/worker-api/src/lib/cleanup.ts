// Deletion, expiry and housekeeping. One rule runs through everything here:
//
//     R2 FIRST. D1 rows are only removed for objects R2 confirmed deleted.
//
// If R2 refuses to delete something, the corresponding D1 rows are left in
// place (so nothing is orphaned and nothing lies about what still exists), the
// failure is reported, and the operation can simply be retried — every step is
// idempotent (deleting a missing R2 key is a no-op; deleting a missing row too).
import type { DeliveryFileRow, Env, PendingUploadRow } from "../types";
import { HttpError } from "../types";
import { R2_PREFIX } from "./ids";
import { deleteObject, listAllObjects } from "./r2";
import {
  markUncertain,
  reconcileStorage,
  releaseFile,
  releaseReservation,
  releaseStoredPending,
} from "./storage";
import { enqueueSpotlightLifecycleEmails, processSpotlightEmailOutbox } from "./spotlight-email";
import { AUTO_FEATURE_SECONDS, MAX_FEATURED_SLOTS } from "./spotlight-featured";
import { redactArchivedProfile, removeEditorialImage, runSpotlightRetention, weeklyProtectedKeys, type RetentionReport } from "./spotlight-retention";
import { runWeeklyTransition, type WeeklyTransitionReport } from "./spotlight-weekly";

const nowSec = () => Math.floor(Date.now() / 1000);

const PAGE_VIEW_EVENT_RETENTION_SECONDS = 90 * 24 * 60 * 60;
const PAGE_VIEW_EVENT_CLEANUP_BATCH_SIZE = 1000;
const PAGE_VIEW_EVENT_CLEANUP_MAX_BATCHES = 5;
const TRAFFIC_SOURCE_RETENTION_SECONDS = 90 * 24 * 60 * 60;

/**
 * Remove only individual public website page-flow events older than 90 days.
 * The timestamp index bounds each delete; the per-run cap lets later cron
 * executions catch up without making one scheduled invocation unbounded.
 */
export async function cleanupPageViewEvents(env: Env): Promise<number> {
  const cutoff = nowSec() - PAGE_VIEW_EVENT_RETENTION_SECONDS;
  let deleted = 0;

  for (let batch = 0; batch < PAGE_VIEW_EVENT_CLEANUP_MAX_BATCHES; batch += 1) {
    const result = await env.DB.prepare(
      `DELETE FROM page_session_events
        WHERE rowid IN (
          SELECT rowid FROM page_session_events
           WHERE seen_at < ?1
           ORDER BY seen_at
           LIMIT ?2
        )`,
    ).bind(cutoff, PAGE_VIEW_EVENT_CLEANUP_BATCH_SIZE).run();

    const changes = result.meta.changes ?? 0;
    deleted += changes;
    if (changes < PAGE_VIEW_EVENT_CLEANUP_BATCH_SIZE) break;
  }

  return deleted;
}

/** Retain session-level traffic-source visits for at most 90 days. */
export async function cleanupTrafficSourceVisits(env: Env): Promise<number> {
  const cutoff = nowSec() - TRAFFIC_SOURCE_RETENTION_SECONDS;
  let deleted = 0;
  for (let batch = 0; batch < PAGE_VIEW_EVENT_CLEANUP_MAX_BATCHES; batch += 1) {
    const result = await env.DB.prepare(
      `DELETE FROM traffic_source_visits
        WHERE rowid IN (
          SELECT rowid FROM traffic_source_visits
           WHERE seen_at < ?1
           ORDER BY seen_at
           LIMIT ?2
        )`,
    ).bind(cutoff, PAGE_VIEW_EVENT_CLEANUP_BATCH_SIZE).run();
    const changes = result.meta.changes ?? 0;
    deleted += changes;
    if (changes < PAGE_VIEW_EVENT_CLEANUP_BATCH_SIZE) break;
  }
  return deleted;
}

export interface RemovalResult {
  removed_files: number;
  removed_bytes: number;
  failed: string[]; // display names of objects R2 could not delete
}

/** Delete every R2 object that belongs to a delivery and release its bytes.
 *  Identifies objects from D1 file rows, D1 pending uploads AND a live R2
 *  listing of the delivery's prefix (so strays are caught too). */
export async function removeDeliveryObjects(env: Env, deliveryId: string): Promise<RemovalResult> {
  const files = (await env.DB.prepare("SELECT * FROM delivery_files WHERE delivery_id = ?").bind(deliveryId).all<DeliveryFileRow>()).results;
  const pending = (await env.DB.prepare("SELECT * FROM pending_uploads WHERE delivery_id = ?").bind(deliveryId).all<PendingUploadRow>()).results;

  const result: RemovalResult = { removed_files: 0, removed_bytes: 0, failed: [] };
  const known = new Set<string>();

  for (const f of files) {
    known.add(f.r2_key);
    try {
      await deleteObject(env, f.r2_key);
    } catch (e) {
      console.error("R2 delete failed", f.r2_key, e);
      result.failed.push(f.file_name);
      continue;
    }
    await releaseFile(env, f.id, f.file_size);
    result.removed_files += 1;
    result.removed_bytes += f.file_size;
  }

  for (const p of pending) {
    known.add(p.r2_key);
    try {
      await deleteObject(env, p.r2_key);
    } catch (e) {
      console.error("R2 delete failed (pending)", p.r2_key, e);
      result.failed.push(p.file_name);
      continue;
    }
    if (p.state === "stored") await releaseStoredPending(env, p.upload_id, p.file_size);
    else await releaseReservation(env, p.upload_id, p.file_size);
  }

  // Strays under this delivery's prefix that no row knows about.
  const stray = (await listAllObjects(env, `${R2_PREFIX}${deliveryId}/`)).filter((o) => !known.has(o.key));
  for (const o of stray) {
    try {
      await deleteObject(env, o.key);
    } catch (e) {
      console.error("R2 delete failed (stray)", o.key, e);
      result.failed.push(o.key.split("/").pop() ?? "object");
    }
  }
  return result;
}

export interface DeleteOutcome {
  status: "deleted" | "already_deleted";
  removed_files: number;
  removed_bytes: number;
}

/** Manual delete: R2 objects first, then every D1 record of the delivery.
 *  Aggregate analytics tables (keyed by id, no FK) are intentionally kept so
 *  historical totals and charts survive. */
export async function deleteDeliveryCompletely(env: Env, deliveryId: string): Promise<DeleteOutcome> {
  const exists = await env.DB.prepare("SELECT 1 AS x FROM deliveries WHERE id = ?").bind(deliveryId).first();
  const removal = await removeDeliveryObjects(env, deliveryId);

  if (removal.failed.length > 0) {
    throw new HttpError(
      502,
      "r2_delete_failed",
      `Deletion was NOT completed: ${removal.failed.length} stored file(s) could not be removed. Nothing was marked as deleted; try again.`,
      { failed_files: removal.failed.slice(0, 20), removed_files: removal.removed_files },
    );
  }

  if (!exists && removal.removed_files === 0) {
    return { status: "already_deleted", removed_files: 0, removed_bytes: 0 };
  }

  await env.DB.batch([
    env.DB.prepare("DELETE FROM delivery_files WHERE delivery_id = ?").bind(deliveryId),
    env.DB.prepare("DELETE FROM pending_uploads WHERE delivery_id = ?").bind(deliveryId),
    env.DB.prepare("DELETE FROM deliveries WHERE id = ?").bind(deliveryId),
  ]);
  return { status: "deleted", removed_files: removal.removed_files, removed_bytes: removal.removed_bytes };
}

export interface ExpiryReport {
  cleaned: number;
  failed: number;
  removed_files: number;
  removed_bytes: number;
  remaining: number;
}

/** Expiry: R2 objects + file rows are removed and storage released. The small
 *  delivery row stays as a tombstone (files_removed_at set) so the public link
 *  keeps showing the branded "expired" page and history/analytics remain. */
export async function cleanupExpired(env: Env, maxDeliveries = 25): Promise<ExpiryReport> {
  const now = nowSec();
  const due = (
    await env.DB.prepare(
      "SELECT id FROM deliveries WHERE expires_at <= ? AND files_removed_at IS NULL ORDER BY expires_at ASC LIMIT ?",
    ).bind(now, maxDeliveries).all<{ id: string }>()
  ).results;

  const report: ExpiryReport = { cleaned: 0, failed: 0, removed_files: 0, removed_bytes: 0, remaining: 0 };
  for (const { id } of due) {
    // Re-check: an admin may have extended the expiry since the worklist was built.
    const still = await env.DB.prepare("SELECT 1 AS x FROM deliveries WHERE id = ? AND expires_at <= ? AND files_removed_at IS NULL")
      .bind(id, nowSec()).first();
    if (!still) continue;

    const removal = await removeDeliveryObjects(env, id);
    report.removed_files += removal.removed_files;
    report.removed_bytes += removal.removed_bytes;
    if (removal.failed.length > 0) {
      report.failed += 1; // rows stay; the next run retries
      continue;
    }
    await env.DB.prepare("UPDATE deliveries SET files_removed_at = ? WHERE id = ? AND files_removed_at IS NULL").bind(nowSec(), id).run();
    report.cleaned += 1;
  }
  const rest = await env.DB.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE expires_at <= ? AND files_removed_at IS NULL")
    .bind(nowSec()).first<{ n: number }>();
  report.remaining = rest?.n ?? 0;
  return report;
}

/** Uploads that reserved space or landed bytes but were never finalised into a delivery. */
export async function sweepAbandonedUploads(env: Env, max = 50): Promise<{ released: number; failed: number }> {
  const now = nowSec();
  const graceHours = Math.max(1, Number(env.ABANDONED_UPLOAD_GRACE_HOURS || 6));
  const unstoredCutoff = now - 2 * 3600;
  const storedCutoff = now - graceHours * 3600;
  const rows = (
    await env.DB.prepare(
      `SELECT * FROM pending_uploads
        WHERE (state IN ('reserved','uploading') AND created_at <= ?1)
           OR (state = 'stored' AND COALESCE(stored_at, created_at) <= ?2)
        LIMIT ?3`,
    ).bind(unstoredCutoff, storedCutoff, max).all<PendingUploadRow>()
  ).results;

  let released = 0;
  let failed = 0;
  for (const p of rows) {
    try {
      await deleteObject(env, p.r2_key);
    } catch (e) {
      console.error("abandoned upload: R2 delete failed", p.r2_key, e);
      failed += 1;
      continue;
    }
    if (p.state === "stored") await releaseStoredPending(env, p.upload_id, p.file_size);
    else await releaseReservation(env, p.upload_id, p.file_size);
    released += 1;
  }
  return { released, failed };
}

/** Every D1 column that can point at an R2 object. A new R2-backed column MUST be added here (and to
 *  scripts/orphan-sweep-test.mts), otherwise the orphan sweep will treat its objects as unreferenced.
 *  Each entry is a separate statement: D1 rejects a compound SELECT with more than five terms. */
export const R2_REFERENCE_SOURCES: ReadonlyArray<{ source: string; sql: string }> = [
  { source: "delivery_files.r2_key", sql: "SELECT r2_key FROM delivery_files" },
  { source: "pending_uploads.r2_key", sql: "SELECT r2_key FROM pending_uploads" },
  { source: "spotlight_profiles.image_key", sql: "SELECT image_key AS r2_key FROM spotlight_profiles WHERE image_key IS NOT NULL" },
  { source: "spotlight_gallery_images.image_key", sql: "SELECT image_key AS r2_key FROM spotlight_gallery_images" },
  { source: "spotlight_profiles.editorial_image_key", sql: "SELECT editorial_image_key AS r2_key FROM spotlight_profiles WHERE editorial_image_key IS NOT NULL" },
  { source: "spotlight_weekly.editorial_image_key", sql: "SELECT editorial_image_key AS r2_key FROM spotlight_weekly WHERE editorial_image_key IS NOT NULL" },
  { source: "spotlight_weekly.main_image_key", sql: "SELECT main_image_key AS r2_key FROM spotlight_weekly WHERE main_image_key IS NOT NULL" },
  { source: "discover_items.r2_image_key", sql: "SELECT r2_image_key AS r2_key FROM discover_items WHERE r2_image_key IS NOT NULL" },
];

/** The complete set of referenced R2 keys, or an exception. Never a partial set.
 *
 *  The statements run as one D1 batch, which is a single transaction. That matters: with independent queries an
 *  upload finalised mid-read (pending_uploads -> delivery_files) could be missed by both and then deleted. */
export async function referencedObjectKeys(env: Env): Promise<Set<string>> {
  let results: D1Result<{ r2_key: string }>[];
  try {
    results = await env.DB.batch<{ r2_key: string }>(R2_REFERENCE_SOURCES.map(({ sql }) => env.DB.prepare(sql)));
  } catch (error) {
    // A batch error does not say which statement failed, so replay them one at a time purely to name it.
    for (const { source, sql } of R2_REFERENCE_SOURCES) {
      try {
        await env.DB.prepare(sql).all();
      } catch (cause) {
        console.error(`orphan sweep: reference query failed: ${source}; nothing was deleted`, cause);
        throw new Error(`orphan sweep aborted: reference query failed: ${source}`, { cause });
      }
    }
    console.error("orphan sweep: reference batch failed; nothing was deleted", error);
    throw error;
  }

  const known = new Set<string>();
  R2_REFERENCE_SOURCES.forEach(({ source }, index) => {
    const result = results[index];
    if (!result?.success || !Array.isArray(result.results)) {
      console.error(`orphan sweep: incomplete result for ${source}; nothing was deleted`);
      throw new Error(`orphan sweep aborted: incomplete result for ${source}`);
    }
    for (const row of result.results) known.add(row.r2_key);
  });
  return known;
}

/** R2 objects no D1 row references and that are older than 1 h.
 *  Set the ORPHAN_SWEEP_DRY_RUN variable to "1" to log the candidates without deleting anything. */
export async function sweepOrphans(env: Env, max = 50): Promise<{ deleted: number; failed: number }> {
  const objects = await listAllObjects(env); // throws if R2 unreachable -> caller logs, sweep skipped
  const known = await referencedObjectKeys(env); // throws if incomplete -> caller logs, sweep skipped
  const cutoffMs = Date.now() - 3600_000;
  const dryRun = env.ORPHAN_SWEEP_DRY_RUN === "1";

  let deleted = 0;
  let failed = 0;
  for (const o of objects) {
    if (deleted + failed >= max) break;
    if ((!o.key.startsWith(R2_PREFIX) && !o.key.startsWith("spotlight/") && !o.key.startsWith("discover/")) || known.has(o.key) || o.uploaded > cutoffMs) continue;
    if (dryRun) {
      console.log("orphan sweep dry run: would delete", o.key, `${o.size} bytes`);
      continue;
    }
    try {
      await deleteObject(env, o.key);
      console.log("orphan sweep: deleted", o.key, `${o.size} bytes`);
      deleted += 1;
    } catch (e) {
      console.error("orphan delete failed", o.key, e);
      failed += 1;
    }
  }
  return { deleted, failed };
}

export interface SpotlightExpiryReport {
  expired: number;
  failed: number;
  removed_images: number;
}

/** Expire review applications after their review window and published listings
 * after their listing term. Keep profile and decision records as tombstones. */
export async function cleanupSpotlightExpiry(env: Env, max = 25): Promise<SpotlightExpiryReport> {
  const timestamp = nowSec();
  const due = await env.DB.prepare(
    `SELECT id,application_status,status
       FROM spotlight_profiles
      WHERE (application_status IN ('new','under_review','approved','declined','expired')
             AND review_expires_at IS NOT NULL AND review_expires_at<=?)
         OR (status='published' AND listing_expires_at IS NOT NULL AND listing_expires_at<=?)
      ORDER BY COALESCE(review_expires_at,listing_expires_at)
      LIMIT ?`,
  ).bind(timestamp, timestamp, max).all<{ id: string; application_status: string; status: string }>();
  const report: SpotlightExpiryReport = { expired: 0, failed: 0, removed_images: 0 };
  let storageReconcileNeeded = false;

  for (const profile of due.results || []) {
    const current = await env.DB.prepare(
      "SELECT id,application_status,status,review_expires_at,listing_expires_at,image_key,published_at FROM spotlight_profiles WHERE id=?",
    ).bind(profile.id).first<any>();
    if (!current) continue;
    const reviewDue = ["new","under_review","approved","declined","expired"].includes(current.application_status)
      && current.review_expires_at !== null && Number(current.review_expires_at) <= nowSec();
    const listingDue = current.status === "published"
      && current.listing_expires_at !== null && Number(current.listing_expires_at) <= nowSec();
    if (!reviewDue && !listingDue) continue;

    // Spotlight 2.0: an expired listing is NOT deleted. It becomes an archived tombstone (below) that keeps the
    // administrative/reporting record, loses its R2 images, and has personal data redacted (see spotlight-retention.ts).
    const nextApplicationStatus = current.application_status === "declined" ? "declined" : "expired";
    if (current.status !== "archived" || current.application_status !== nextApplicationStatus) {
      const expiryAt = current.review_expires_at ?? current.listing_expires_at ?? timestamp;
      const staged = await env.DB.batch([
        env.DB.prepare(
          `UPDATE spotlight_profiles
              SET status='archived',application_status=?,featured_until=NULL,featured_source=NULL,featured_order=NULL,
                  archived_at=COALESCE(archived_at,?),review_expires_at=COALESCE(review_expires_at,?),updated_at=?
            WHERE id=? AND application_status=? AND status=?`,
        ).bind(nextApplicationStatus,nowSec(),expiryAt,nowSec(),profile.id,current.application_status,current.status),
        env.DB.prepare(
          `INSERT INTO spotlight_review_events(id,profile_id,actor,action,from_status,to_status,created_at)
           SELECT ?,?,'system','expire',?,?,? WHERE changes()>0`,
        ).bind(crypto.randomUUID().replace(/-/g,"").slice(0,20),profile.id,current.application_status,nextApplicationStatus,nowSec()),
      ]);
      if ((staged[0]?.meta.changes || 0) !== 1) {
        report.failed += 1;
        continue;
      }
    }

    const stagedProfile = await env.DB.prepare(
      "SELECT image_key FROM spotlight_profiles WHERE id=? AND status='archived' AND application_status=?",
    ).bind(profile.id,nextApplicationStatus).first<{ image_key: string | null }>();
    if (!stagedProfile) continue;
    const gallery = await env.DB.prepare(
      "SELECT image_key FROM spotlight_gallery_images WHERE profile_id=?",
    ).bind(profile.id).all<{ image_key: string }>();
    const keys = [stagedProfile.image_key, ...(gallery.results || []).map(image => image.image_key)]
      .filter((key): key is string => Boolean(key));
    // Images referenced by a Spotlight of the Week archive entry are a permanent public record: never delete them here.
    const protectedKeys = await weeklyProtectedKeys(env, keys);
    let deletionFailed = false;
    for (const key of keys) {
      if (protectedKeys.has(key)) continue;
      try {
        await deleteObject(env, key);
        report.removed_images += 1;
        storageReconcileNeeded = true;
      } catch (error) {
        console.error("[spotlight] expired image delete failed", profile.id, error);
        deletionFailed = true;
      }
    }
    if (deletionFailed) {
      report.failed += 1;
      await markUncertain(env, "spotlight_expiry_image_delete_failed");
      continue;
    }

    try {
      const result = await env.DB.batch([
        env.DB.prepare(
          `UPDATE spotlight_profiles
              SET image_key=NULL,image_size=0,image_content_type=NULL,
                  listing_expires_at=NULL,review_expires_at=NULL,updated_at=?
            WHERE id=? AND application_status=? AND status='archived' AND image_key IS ?`,
        ).bind(nowSec(),profile.id,nextApplicationStatus,stagedProfile.image_key ?? null),
        env.DB.prepare("DELETE FROM spotlight_gallery_images WHERE profile_id=?").bind(profile.id),
      ]);
      if ((result[0]?.meta.changes || 0) !== 1) {
        report.failed += 1;
        await markUncertain(env, "spotlight_expiry_profile_changed");
        continue;
      }
      report.expired += 1;
      if (keys.length) await markUncertain(env, "spotlight_expiry_images_removed");
      // Data minimisation for listings that had been published: drop the editorial photo and clear personal data now.
      // (Never-published applications are redacted by the retention sweep after a grace period.)
      if (current.published_at) {
        try {
          report.removed_images += await removeEditorialImage(env, profile.id);
          await redactArchivedProfile(env, profile.id);
        } catch (redactError) {
          console.error("[spotlight] expiry redaction deferred to retention sweep", profile.id, redactError);
        }
      }
    } catch (error) {
      console.error("[spotlight] expiry metadata cleanup failed", profile.id, error);
      report.failed += 1;
      await markUncertain(env, "spotlight_expiry_metadata_cleanup_failed");
    }
  }
  if (storageReconcileNeeded) {
    try {
      const reconciled = await reconcileStorage(env);
      if (reconciled.deferred || reconciled.state.needs_reconcile === 1) {
        report.failed += 1;
        await markUncertain(env, "spotlight_expiry_storage_reconcile_deferred");
      }
    } catch (error) {
      console.error("[spotlight] expiry storage reconciliation failed", error);
      report.failed += 1;
      await markUncertain(env, "spotlight_expiry_storage_reconcile_failed");
    }
  }
  return report;
}


/** Persisted round-robin homepage rotation, advanced by the Worker cron. */
export async function rotateSpotlightFeature(env: Env): Promise<{rotated:boolean;featured_id:string|null;previous_id:string|null;next_rotation_at:number|null;filled:string[]}> {
  // Spotlight 2.0: up to four concurrent featured slots. This step (1) releases lapsed/expired placements and
  // (2) tops free slots up from the fair round-robin queue for 24 hours each (unless an administrator switched
  // auto-fill off). Manual placements are never touched here.
  const t=nowSec();
  const before=await env.DB.prepare("SELECT id FROM spotlight_profiles WHERE featured_until>? AND status='published' AND (listing_expires_at IS NULL OR listing_expires_at>?) ORDER BY featured_until DESC LIMIT 1").bind(t,t).first<any>();
  await env.DB.prepare("UPDATE spotlight_profiles SET featured_until=NULL,featured_source=NULL,featured_order=NULL,featured_started_at=NULL WHERE featured_until IS NOT NULL AND (featured_until<=? OR status<>'published' OR (listing_expires_at IS NOT NULL AND listing_expires_at<=?))").bind(t,t).run();
  const state=await env.DB.prepare("SELECT last_profile_id,next_rotation_at,auto_fill FROM spotlight_rotation_state WHERE id=1").first<any>();
  const countActive=async()=>Number((await env.DB.prepare("SELECT COUNT(*) AS c FROM spotlight_profiles WHERE featured_until>? AND status='published'").bind(t).first<any>())?.c||0);
  let active=await countActive();
  const filled:string[]=[];
  let lastId:string|null=state?.last_profile_id??null;
  if(Number(state?.auto_fill??1)===1 && active<MAX_FEATURED_SLOTS){
    const base="SELECT id,COALESCE(published_at,created_at) AS sort_at FROM spotlight_profiles WHERE status='published' AND application_status IN ('approved','published') AND listing_expires_at>? AND (featured_until IS NULL OR featured_until<=?)";
    const ordered=(await env.DB.prepare(base+" ORDER BY COALESCE(published_at,created_at),id").bind(t,t).all<any>()).results||[];
    const last=lastId?await env.DB.prepare("SELECT COALESCE(published_at,created_at) AS sort_at,id FROM spotlight_profiles WHERE id=?").bind(lastId).first<any>():null;
    let startIndex=0;
    if(last){ const idx=ordered.findIndex((r:any)=>r.sort_at>last.sort_at||(r.sort_at===last.sort_at&&r.id>last.id)); startIndex=idx===-1?0:idx; }
    for(let i=0;i<ordered.length&&active<MAX_FEATURED_SLOTS;i++){
      const candidate=ordered[(startIndex+i)%ordered.length];
      const end=t+AUTO_FEATURE_SECONDS;
      const res=await env.DB.prepare(`UPDATE spotlight_profiles SET featured_until=?,featured_source='auto',featured_started_at=?,featured_order=NULL,updated_at=? WHERE id=? AND status='published' AND listing_expires_at>? AND (featured_until IS NULL OR featured_until<=?) AND (SELECT COUNT(*) FROM spotlight_profiles WHERE featured_until>? AND status='published')<${MAX_FEATURED_SLOTS}`).bind(end,t,t,candidate.id,t,t,t).run();
      if((res.meta.changes||0)===1){ filled.push(candidate.id); lastId=candidate.id; active+=1; }
    }
  }
  const nextAuto=await env.DB.prepare("SELECT MIN(featured_until) AS n FROM spotlight_profiles WHERE featured_source='auto' AND featured_until>?").bind(t).first<any>();
  await env.DB.prepare("UPDATE spotlight_rotation_state SET last_profile_id=?,next_rotation_at=?,updated_at=? WHERE id=1").bind(lastId,nextAuto?.n??null,t).run();
  return {rotated:filled.length>0,featured_id:filled.length?filled[filled.length-1]!:before?.id??null,previous_id:before?.id??null,next_rotation_at:nextAuto?.n??null,filled};
}
export async function housekeeping(env: Env): Promise<void> {
  const now = nowSec();
  const cutoffHour = new Date(Date.now() - 8 * 86400_000).toISOString().slice(0, 13);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ? OR revoked = 1").bind(now),
    env.DB.prepare("DELETE FROM auth_throttle WHERE window_start < ?").bind(now - 86400),
    env.DB.prepare("DELETE FROM site_hourly_metrics WHERE hour < ?").bind(cutoffHour),
  ]);
}

export interface CronReport {
  expiry: ExpiryReport | null;
  spotlight_expiry: SpotlightExpiryReport | null;
  spotlight_retention: RetentionReport | null;
  spotlight_weekly: WeeklyTransitionReport | null;
  spotlight_emails: { sent: number; deferred: number } | null;
  abandoned: { released: number; failed: number } | null;
  page_view_events_deleted: number | null;
  traffic_source_visits_deleted: number | null;
  orphans: { deleted: number; failed: number } | null;
  reconcile: { drift_bytes: number; deferred: boolean } | null;
  errors: string[];
}

/** The whole scheduled job. Each step is isolated so one failure cannot starve the others. */
export async function runMaintenance(env: Env): Promise<CronReport> {
  const report: CronReport = {
    expiry: null,
    spotlight_expiry: null,
    spotlight_retention: null,
    spotlight_weekly: null,
    spotlight_emails: null,
    abandoned: null,
    page_view_events_deleted: null,
    traffic_source_visits_deleted: null,
    orphans: null,
    reconcile: null,
    errors: [],
  };
  const step = async <T>(name: string, fn: () => Promise<T>): Promise<T | null> => {
    try { return await fn(); } catch (e) {
      console.error(`maintenance step failed: ${name}`, e);
      report.errors.push(name);
      return null;
    }
  };
  report.expiry = await step("expiry", () => cleanupExpired(env, 25));
  report.spotlight_expiry = await step("spotlight-expiry", () => cleanupSpotlightExpiry(env, 25));
  report.spotlight_retention = await step("spotlight-retention", () => runSpotlightRetention(env, 25));
  report.spotlight_weekly = await step("spotlight-weekly", () => runWeeklyTransition(env));
  await step("spotlight-email-lifecycle", () => enqueueSpotlightLifecycleEmails(env));
  report.spotlight_emails = await step("spotlight-email-outbox", () => processSpotlightEmailOutbox(env, 10));
  report.abandoned = await step("abandoned", () => sweepAbandonedUploads(env));
  report.page_view_events_deleted = await step("page-view-event-retention", () => cleanupPageViewEvents(env));
  report.traffic_source_visits_deleted = await step("traffic-source-retention", () => cleanupTrafficSourceVisits(env));
  report.orphans = await step("orphans", () => sweepOrphans(env));
  const rec = await step("reconcile", () => reconcileStorage(env));
  if (rec) {
    report.reconcile = { drift_bytes: rec.driftBytes, deferred: rec.deferred };
    if (rec.driftBytes !== 0 && !rec.deferred) console.warn(`storage drift corrected: ledger differed from R2 by ${rec.driftBytes} bytes`);
  }
  await step("housekeeping", () => housekeeping(env));
  return report;
}
