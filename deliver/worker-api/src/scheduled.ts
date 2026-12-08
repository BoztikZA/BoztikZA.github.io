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
