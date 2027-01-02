import type { Env } from "../types";
import { HttpError } from "../types";
import { effectiveTier } from "../spotlight-membership/eligibility";

const DAY = 86_400;
const YEAR = 365 * DAY;
const nowSec = () => Math.floor(Date.now() / 1000);
const id = () => crypto.randomUUID().replace(/-/g, "").slice(0, 20);

export async function premiumProfileFacts(env: Env, profileId: string, at = nowSec()) {
  const profile = await env.DB.prepare(
    `SELECT p.id,p.status,p.listing_expires_at,m.tier,m.state,m.activated_at,m.expires_at
       FROM spotlight_profiles p
       LEFT JOIN spotlight_memberships m ON m.profile_id=p.id AND m.state='active'
      WHERE p.id=?`,
  ).bind(profileId).first<any>();
  if (!profile) throw new HttpError(404, "profile_not_found", "Profile not found.");
  const tier = effectiveTier(profile.tier ? {
    tier: profile.tier,
    state: profile.state,
    activatedAt: profile.activated_at,
    expiresAt: profile.expires_at,
  } : null, {
    published: profile.status === "published",
    listingExpiresAt: profile.listing_expires_at,
    suspended: profile.status === "archived",
  }, at);
  if (tier !== "premium") throw new HttpError(409, "premium_profile_required", "A Premium profile is not currently eligible.");
  return profile;
}

async function recomputeQueue(env: Env, at: number) {
  const rows = await env.DB.prepare(
    "SELECT id FROM spotlight_weekly_applications WHERE state='queued' ORDER BY created_at ASC,id ASC",
  ).all<{ id: string }>();
  for (const [index, row] of (rows.results || []).entries()) {
    await env.DB.prepare("UPDATE spotlight_weekly_applications SET queue_position=?,updated_at=? WHERE id=? AND state='queued'")
      .bind(index + 1, at, row.id).run();
  }
  await env.DB.prepare(
    "UPDATE spotlight_weekly_applications SET queue_position=NULL,updated_at=? WHERE state IN ('cancelled','rejected','completed','paused') AND queue_position IS NOT NULL",
  ).bind(at).run();
}

export async function approveWeeklyApplication(env: Env, profileId: string, actor: string, at = nowSec()) {
  await premiumProfileFacts(env, profileId, at);
  const prior = await env.DB.prepare(
    "SELECT state,cooldown_until FROM spotlight_weekly_applications WHERE profile_id=? ORDER BY created_at DESC LIMIT 1",
  ).bind(profileId).first<{ state: string; cooldown_until: number | null }>();
  if (prior?.state && ["queued","approved","scheduled","paused"].includes(prior.state)) {
    throw new HttpError(409, "weekly_application_active", "This profile already has an active weekly application.");
  }
  if (prior?.cooldown_until && Number(prior.cooldown_until) > at) {
    throw new HttpError(409, "weekly_cooldown", "This profile is within the 12-month post-winner cooldown.");
  }
  const applicationId = id();
  const queue = await env.DB.prepare("SELECT COALESCE(MAX(queue_position),0) AS position FROM spotlight_weekly_applications WHERE state='queued'")
    .first<{ position: number }>();
  const queuePosition = Number(queue?.position || 0) + 1;
  const insert = await env.DB.prepare(
    `INSERT INTO spotlight_weekly_applications
       (id,profile_id,state,queue_position,created_at,updated_at,reviewed_at,reviewed_by)
     VALUES(?,?,?,?,?,?,?,?)`,
  ).bind(applicationId, profileId, "queued", queuePosition, at, at, at, actor).run();
  if ((insert.meta.changes || 0) < 1) {
    const inserted = await env.DB.prepare("SELECT id FROM spotlight_weekly_applications WHERE id=?").bind(applicationId).first<{ id: string }>();
    if (!inserted) throw new HttpError(409, "weekly_application_changed", "The application could not be queued.");
  }
  const application = await env.DB.prepare("SELECT * FROM spotlight_weekly_applications WHERE id=?").bind(applicationId).first<any>();
  return application;
}

export async function scheduleWeeklyApplication(env: Env, applicationId: string, scheduledWeek: string, at = nowSec()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(scheduledWeek)) throw new HttpError(422, "invalid_week", "Choose a Monday in YYYY-MM-DD format.");
  const application = await env.DB.prepare("SELECT * FROM spotlight_weekly_applications WHERE id=?").bind(applicationId).first<any>();
  if (!application) throw new HttpError(404, "application_not_found", "Weekly application not found.");
  if (!["queued","approved","paused"].includes(application.state)) throw new HttpError(409, "weekly_application_locked", "This application cannot be scheduled.");
  await premiumProfileFacts(env, application.profile_id, at);
  const result = await env.DB.prepare(
    "UPDATE spotlight_weekly_applications SET state='scheduled',scheduled_week=?,queue_position=NULL,updated_at=? WHERE id=? AND state IN ('queued','approved','paused')",
  ).bind(scheduledWeek, at, applicationId).run();
  if ((result.meta.changes || 0) !== 1) throw new HttpError(409, "weekly_application_changed", "The weekly application changed before scheduling.");
  await recomputeQueue(env, at);
  return await env.DB.prepare("SELECT * FROM spotlight_weekly_applications WHERE id=?").bind(applicationId).first<any>();
}

export async function resolveWeeklyApplication(env: Env, applicationId: string, action: "cancel"|"reject", reason: string, at = nowSec()) {
  const application = await env.DB.prepare("SELECT * FROM spotlight_weekly_applications WHERE id=?").bind(applicationId).first<any>();
  if (!application) throw new HttpError(404, "application_not_found", "Weekly application not found.");
  if (!["queued","approved","scheduled","paused"].includes(application.state)) throw new HttpError(409, "weekly_application_locked", "This application is already terminal.");
  await env.DB.prepare(
    "UPDATE spotlight_weekly_applications SET state=?,queue_position=NULL,rejection_reason=?,updated_at=? WHERE id=?",
  ).bind(action === "cancel" ? "cancelled" : "rejected", action === "reject" ? reason : null, at, applicationId).run();
  await recomputeQueue(env, at);
}

export interface WeeklyQueueReport { paused: number; completed: number }

export async function processSpotlightWeeklyQueue(env: Env, at = nowSec()) {
  const report: WeeklyQueueReport = { paused: 0, completed: 0 };
  // 1. Complete applications whose scheduled feature has already been published or archived
  //    BEFORE pausing ineligible applications, so a post-publication expiry cannot pause a winner.
  const published = await env.DB.prepare(
    `SELECT w.week_start,w.ends_at,a.id,a.profile_id
       FROM spotlight_weekly w
       JOIN spotlight_weekly_applications a ON a.profile_id=w.profile_id AND a.scheduled_week=w.week_start
      WHERE w.status IN ('published','archived') AND a.state='scheduled'`,
  ).all<any>();
  for (const feature of published.results || []) {
    const cooldownUntil = at + YEAR;
    const result = await env.DB.prepare(
      "UPDATE spotlight_weekly_applications SET state='completed',scheduled_week=NULL,cooldown_until=?,queue_position=NULL,updated_at=? WHERE id=? AND state='scheduled'",
    ).bind(cooldownUntil, at, feature.id).run();
    if ((result.meta.changes || 0) === 1) report.completed++;
  }
  // 2. Pause queued, approved, and not-yet-published scheduled applications when no longer eligible.
  const active = await env.DB.prepare(
    "SELECT * FROM spotlight_weekly_applications WHERE state IN ('queued','approved','scheduled')",
  ).all<any>();
  for (const application of active.results || []) {
    try {
      await premiumProfileFacts(env, application.profile_id, at);
    } catch {
      const result = await env.DB.prepare(
        "UPDATE spotlight_weekly_applications SET state='paused',queue_position=NULL,updated_at=? WHERE id=? AND state IN ('queued','approved','scheduled')",
      ).bind(at, application.id).run();
      if ((result.meta.changes || 0) === 1) {
        report.paused++;
        await env.DB.prepare(
          "INSERT INTO spotlight_membership_events(id,at,profile_id,membership_id,purchase_id,actor,action,reason) VALUES(NULL,?,?,?,?,?,?,?)",
        ).bind(at, application.profile_id, null, null, "system:weekly", "weekly_eligibility_paused", "Premium membership expired or profile became ineligible").run();
      }
    }
  }
  await recomputeQueue(env, at);
  return report;
}
