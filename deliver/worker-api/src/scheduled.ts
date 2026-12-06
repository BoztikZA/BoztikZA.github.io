import type { Env } from "./types";
import { rotateSpotlightFeature, runMaintenance } from "./lib/cleanup";
import { runDiscoverTick } from "./lib/discover-collect";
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

/** The minute cron rotates Spotlight; the 10-minute cron runs heavier maintenance. */
export async function scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
  if (event.cron === "* * * * *" && new Date(event.scheduledTime).getUTCMinutes() % 10 !== 0) {
    // Discover collects on minutes ending in 5 (:05, :15 ...), so it never coincides with the heavier 10-minute maintenance run (:00, :10 ...).
    // It does share this invocation with the Spotlight rotation below: each task has its own catch handler, so one failing cannot stop
    // the other, but they draw on the same per-invocation CPU and subrequest budget.
    if (new Date(event.scheduledTime).getUTCMinutes() % 10 === 5) {
      ctx.waitUntil(runDiscoverTick(env).then(result => {
        if (result) console.log("discover collection", JSON.stringify(result));
      }).catch(error => console.error("discover collection failed", error)));
    }
    ctx.waitUntil(rotateSpotlightFeature(env).then(rotation => {
      if (rotation.rotated) console.log("spotlight featured rotation",JSON.stringify(rotation));
    }).catch(error => console.error("spotlight featured rotation failed",error)));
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
