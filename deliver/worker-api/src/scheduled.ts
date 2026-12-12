import type { Env } from "./types";
import { rotateSpotlightFeature, runMaintenance } from "./lib/cleanup";
import { expirePendingDiscoverItems, runDiscoverTick } from "./lib/discover-collect";
import { computeUsage } from "./learning/usage";

/** Remove expired one-time codes and verified assessment identities inactive for 12 months.
 * Deleting the parent identity cascades to its learner links, attempt ledger, reapplications and allowances.
 * Clear any remaining plaintext learner email first; certificates are deliberately independent and preserved.
 */
export const LEARNING_EMAIL_RETENTION_SEC = 365 * 24 * 60 * 60;
export async function cleanupLearningEmailRecords(env: Env, now = Math.floor(Date.now() / 1000)): Promise<void> {
  const cutoff = now - LEARNING_EMAIL_RETENTION_SEC;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM learning_email_verifications WHERE expires_at <= ?").bind(now),
    env.DB.prepare(
      "UPDATE learning_learners SET email = NULL WHERE id IN (" +
      "SELECT learner_id FROM learning_learner_emails WHERE email_hash IN (" +
      "SELECT email_hash FROM learning_verified_emails WHERE last_used_at <= ?))",
    ).bind(cutoff),
    env.DB.prepare("DELETE FROM learning_verified_emails WHERE last_used_at <= ?").bind(cutoff),
  ]);
}

/**
 * One-time removal of images uploaded by the retired Store Promotions feature.
 * The promotions/ prefix was exclusively written by that feature; client delivery
 * files and Learning assets use separate keys and are never touched.
 *
 * Delete at most 1,000 objects per maintenance tick. The marker is written only
 * after the prefix is empty, so an interrupted run safely resumes next tick.
 */
export async function purgeRetiredStorePromotionObjects(env: Env): Promise<number> {
  const markerKey = "_system/maintenance/retired-store-promotions-v1";
  const completed = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(markerKey).first<{ value: string }>();
  if (completed) return 0;

  const page = await env.BUCKET.list({ prefix: "promotions/", limit: 1000 });
  const keys = page.objects.map(object => object.key);
  if (keys.length) await env.BUCKET.delete(keys);

  if (!page.truncated) {
    await env.DB.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)")
      .bind(markerKey, "completed", Math.floor(Date.now() / 1000)).run();
  }
  return keys.length;
}

/** The minute cron assigns :05, :15 ... :55 exclusively to Discover; Spotlight uses the other non-maintenance minutes. */
export async function scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
  if (event.cron === "* * * * *") {
    const minute = new Date(event.scheduledTime).getUTCMinutes();
    if (minute % 10 === 5) {
      ctx.waitUntil(runDiscoverTick(env).then(result => {
        if (result) console.log("discover collection", JSON.stringify(result));
      }).catch(error => console.error("discover collection failed", error)));
      return;
    }
    // Expire pending moderation items every minute; the :05 Discover tick also performs the full housekeeping pass.
    if (minute % 10 !== 5) {
      ctx.waitUntil(expirePendingDiscoverItems(env).then(count => {
        if (count) console.log("discover pending submissions expired", count);
      }).catch(error => console.error("discover pending expiry failed", error)));
    }
    if (minute % 10 !== 0) {
      ctx.waitUntil(rotateSpotlightFeature(env).then(rotation => {
        if (rotation.rotated) console.log("spotlight featured rotation",JSON.stringify(rotation));
      }).catch(error => console.error("spotlight featured rotation failed",error)));
      return;
    }
    // The */10 trigger owns maintenance at these minutes. The overlapping minute trigger must do nothing.
    return;
  }
  try {
    const removed = await purgeRetiredStorePromotionObjects(env);
    if (removed) console.log("retired Store Promotions R2 objects removed", removed);
  } catch (error) {
    // Do not block Deliver, Spotlight or Learning maintenance; retry on the next 10-minute tick.
    console.error("retired Store Promotions R2 cleanup failed", error);
  }
  const report = await runMaintenance(env);
  try { const rotation = await rotateSpotlightFeature(env); if (rotation.rotated) console.log("spotlight featured rotation",JSON.stringify(rotation)); }
  catch (error) { console.error("spotlight featured rotation failed",error); }
  // Learning Hub: refresh the estimate for its separate 1.5 GiB allocation. Failure must never affect other maintenance.
  try { await computeUsage(env); } catch (error) { console.error("learning usage refresh failed", error); }
  // Keep idempotency records bounded; daily aggregate metrics remain for reporting.
  const cutoff = Math.floor(Date.now() / 1000) - 90 * 24 * 60 * 60;
  const submissionLimitCutoff = Math.floor(Date.now() / 1000) - 24 * 60 * 60;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM spotlight_events WHERE created_at < ?").bind(cutoff),
    env.DB.prepare("DELETE FROM spotlight_visitors WHERE created_at < ?").bind(cutoff),
    env.DB.prepare("DELETE FROM spotlight_impressions WHERE created_at < ?").bind(cutoff),
    env.DB.prepare("DELETE FROM spotlight_submission_limits WHERE window_start < ?").bind(submissionLimitCutoff)
  ]);
  try { await cleanupLearningEmailRecords(env); }
  catch (error) { console.error("[learning] expired verification cleanup failed", error); }
  console.log("maintenance", JSON.stringify(report));
}
