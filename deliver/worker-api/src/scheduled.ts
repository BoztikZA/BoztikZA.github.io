import type { Env } from "./types";
import { cleanupSpotlightEngagementEvents, rotateSpotlightFeature, runMaintenance } from "./lib/cleanup";
import { runDiscoverTick } from "./lib/discover-collect";
import { computeUsage } from "./learning/usage";
import { reconcileOutstandingPurchases } from "./learning/premium/purchases";
import { reconcileSpotlightPurchase } from "./spotlight-membership/reconcile";
import { expireSpotlightMemberships } from "./spotlight-membership/activation";
import { processSpotlightWeeklyQueue } from "./lib/spotlight-weekly-queue";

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

/** The minute cron assigns :05, :15 ... :55 exclusively to Discover. All other maintenance runs on the 10-minute trigger. */
export async function scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
  if (event.cron === "* * * * *") {
    const minute = new Date(event.scheduledTime).getUTCMinutes();
    if (minute % 10 === 5) {
      ctx.waitUntil(runDiscoverTick(env).then(result => {
        if (result) console.log("discover collection", JSON.stringify(result));
      }).catch(error => console.error("discover collection failed", error)));
      return;
    }
    // Discover's :05 tick already performs pending expiry and retention housekeeping.
    // Do not repeat those D1 writes/scans on the other nine minute invocations.
    // Spotlight rotation is handled by the */10 maintenance trigger below.
    return;
  }
  try {
    const removed = await purgeRetiredStorePromotionObjects(env);
    if (removed) console.log("retired Store Promotions R2 objects removed", removed);
  } catch (error) {
    // Do not block Deliver, Spotlight or Learning maintenance; retry on the next 10-minute tick.
    console.error("retired Store Promotions R2 cleanup failed", error);
  }
  try {
    const premium = await reconcileOutstandingPurchases(env);
    if (premium.checked || premium.heldForReview) console.log("premium purchase reconcile", JSON.stringify(premium));
  } catch (error) { console.error("premium purchase reconcile failed", error); }
  try {
    const now = Math.floor(Date.now() / 1000);
    const open = await env.DB.prepare(
      "SELECT id FROM spotlight_purchases WHERE status IN ('pending','approved') AND (reconciliation_until IS NULL OR reconciliation_until<=?) LIMIT 50",
    ).bind(now).all<{ id: string }>();
    for (const purchase of open.results ?? []) {
      try { await reconcileSpotlightPurchase(env, purchase.id, now); }
      catch (error) { console.error("Spotlight purchase reconcile failed", { purchaseId: purchase.id, error: String(error) }); }
    }
    const missingReceipts = await env.DB.prepare(
      `SELECT p.id FROM spotlight_purchases p
        WHERE p.status IN ('completed','review') AND p.completed_at IS NOT NULL AND p.paypal_capture_id IS NOT NULL
          AND (p.status='completed' OR p.note='duplicate_payment')
          AND NOT EXISTS (SELECT 1 FROM spotlight_receipts r WHERE r.purchase_id=p.id)
        LIMIT 50`,
    ).all<{ id: string }>();
    for (const purchase of missingReceipts.results ?? []) {
      try { await reconcileSpotlightPurchase(env, purchase.id, now); }
      catch (error) { console.error("Spotlight receipt recovery failed", { purchaseId: purchase.id, error: String(error) }); }
    }
    const expired = await expireSpotlightMemberships(env, now);
    if (expired) console.log("spotlight memberships expired", JSON.stringify({ expired }));
    const weeklyQueue = await processSpotlightWeeklyQueue(env, now);
    if (weeklyQueue.paused || weeklyQueue.completed) console.log("spotlight weekly queue", JSON.stringify(weeklyQueue));
  } catch (error) { console.error("Spotlight reconciliation maintenance failed", error); }
  const report = await runMaintenance(env);
  try { const rotation = await rotateSpotlightFeature(env); if (rotation.rotated) console.log("spotlight featured rotation",JSON.stringify(rotation)); }
  catch (error) { console.error("spotlight featured rotation failed",error); }
  // Low-urgency retention and estimate jobs run hourly, not on every 10-minute
  // maintenance tick. Expired codes are rejected by the verification route itself;
  // this job only removes their stored rows and long-inactive identity records.
  if (new Date(event.scheduledTime).getUTCMinutes() === 0) {
    try { await computeUsage(env); } catch (error) { console.error("learning usage refresh failed", error); }

    // Keep idempotency records bounded; daily aggregate metrics remain for reporting.
    const cutoff = Math.floor(Date.now() / 1000) - 90 * 24 * 60 * 60;
    const submissionLimitCutoff = Math.floor(Date.now() / 1000) - 24 * 60 * 60;
    try {
      const deleted = await cleanupSpotlightEngagementEvents(env);
      if (deleted) console.log("Spotlight engagement idempotency records expired", deleted);
    } catch (error) { console.error("Spotlight engagement retention failed", error); }

    try {
      await env.DB.batch([
        env.DB.prepare("DELETE FROM spotlight_events WHERE created_at < ?").bind(cutoff),
        env.DB.prepare("DELETE FROM spotlight_visitors WHERE created_at < ?").bind(cutoff),
        env.DB.prepare("DELETE FROM spotlight_impressions WHERE created_at < ?").bind(cutoff),
        env.DB.prepare("DELETE FROM spotlight_weekly_events WHERE created_at < ?").bind(cutoff),
        env.DB.prepare("DELETE FROM spotlight_submission_limits WHERE window_start < ?").bind(submissionLimitCutoff)
      ]);
    } catch (error) { console.error("hourly idempotency retention failed", error); }

    try { await cleanupLearningEmailRecords(env); }
    catch (error) { console.error("[learning] expired verification cleanup failed", error); }
  }
  console.log("maintenance", JSON.stringify(report));
}
