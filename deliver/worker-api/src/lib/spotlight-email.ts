import type { Env } from "../types";

const nowSec = () => Math.floor(Date.now() / 1000);
const emailId = () => crypto.randomUUID().replace(/-/g, "");

export type SpotlightEmailKind =
  | "new_submission" | "declined" | "info_requested" | "approved" | "info_received"
  | "submission_received" | "expiry_reminder" | "editorial_invitation" | "editorial_approval_request" | "weekly_published";
const WEEKLY_KINDS: ReadonlySet<string> = new Set(["editorial_approval_request", "weekly_published"]);
/** After this many failed attempts an email is abandoned (recorded as gave_up) so a dead address is never retried forever. */
export const MAX_EMAIL_ATTEMPTS = 10;
/** Expiry reminders go out this long before a listing ends. */
export const EXPIRY_REMINDER_LEAD_SECONDS = 7 * 24 * 60 * 60;
const SITE = "https://www.boztik.com";
/** Kinds sent to the Boztik team (NOTIFY_EMAIL_TO); every other kind goes to the applicant. */
const TEAM_KINDS: ReadonlySet<SpotlightEmailKind> = new Set(["new_submission", "info_received"]);

export async function enqueueSpotlightEmail(
  env: Env,
  profileId: string,
  kind: SpotlightEmailKind,
  recipient: string | null = null,
  /** Distinguishes repeatable emails (e.g. the 2nd information request). One email per (profile, kind, ref). */
  ref = "",
): Promise<void> {
  await env.DB.prepare(
    `INSERT OR IGNORE INTO spotlight_email_outbox
       (id,profile_id,kind,ref,recipient,state,attempts,next_attempt_at,created_at)
     VALUES (?,?,?,?,?,'pending',0,?,?)`,
  ).bind(emailId(), profileId, kind, ref, recipient, nowSec(), nowSec()).run();
}

export interface SpotlightEmailReport {
  sent: number;
  deferred: number;
}

export async function processSpotlightEmailOutbox(
  env: Env,
  max = 10,
  profileId?: string,
  kind?: SpotlightEmailKind,
): Promise<SpotlightEmailReport> {
  const timestamp = nowSec();
  const due = await env.DB.prepare(
    `SELECT e.id,e.profile_id,e.kind,e.recipient,e.attempts,e.last_error,
            p.display_name,p.category,p.tagline,p.contact_email,p.website_url,p.slug,p.decline_reason,
            p.info_request_note,p.info_response_note,
            p.status AS profile_status,p.application_status,p.listing_expires_at,p.redacted_at,p.editorial_status,
            w.status AS weekly_status,w.applicant_approved_at AS weekly_approved_at,w.published_at AS weekly_published_at,w.slug AS weekly_slug,
            w.week_start AS weekly_week_start,w.category AS weekly_category
       FROM spotlight_email_outbox e
       JOIN spotlight_profiles p ON p.id=e.profile_id
       LEFT JOIN spotlight_weekly w ON w.id=e.ref AND e.kind IN ('editorial_approval_request','weekly_published')
      WHERE ((e.state='pending' AND e.next_attempt_at<=?)
         OR (e.state='sending' AND e.locked_until<=?))
        AND (? IS NULL OR e.profile_id=?)
        AND (? IS NULL OR e.kind=?)
      ORDER BY e.created_at
      LIMIT ?`,
  ).bind(timestamp, timestamp, profileId ?? null, profileId ?? null, kind ?? null, kind ?? null, max).all<any>();
  const report: SpotlightEmailReport = { sent: 0, deferred: 0 };

  for (const item of due.results || []) {
    const lockUntil = nowSec() + 60;
    const claimed = await env.DB.prepare(
      `UPDATE spotlight_email_outbox
          SET state='sending',locked_until=?
        WHERE id=? AND ((state='pending' AND next_attempt_at<=?)
                     OR (state='sending' AND locked_until<=?))`,
    ).bind(lockUntil, item.id, nowSec(), nowSec()).run();
    if ((claimed.meta.changes || 0) !== 1) continue;

    // Send-time guard: the world may have changed since the email was queued. Never notify about a state that no
    // longer holds (cancelled feature, expired/redacted listing, missing approval) and never loop on a dead address.
    const skip = skipReason(item, TEAM_KINDS.has(item.kind));
    if (skip) {
      await env.DB.prepare(
        "UPDATE spotlight_email_outbox SET state='sent',sent_at=NULL,locked_until=NULL,last_error=? WHERE id=? AND state='sending'",
      ).bind("skipped:" + skip, item.id).run();
      continue;
    }
    if (Number(item.attempts) >= MAX_EMAIL_ATTEMPTS) {
      await env.DB.prepare(
        "UPDATE spotlight_email_outbox SET state='sent',sent_at=NULL,locked_until=NULL,last_error=? WHERE id=? AND state='sending'",
      ).bind("gave_up:" + String(item.last_error || "unknown"), item.id).run();
      continue;
    }
    const to = String(item.recipient || (TEAM_KINDS.has(item.kind) ? env.NOTIFY_EMAIL_TO || "" : item.contact_email) || "").trim();
    // Optional Spotlight-specific sender; falls back to the shared notification sender when unset.
    const from = env.SPOTLIGHT_EMAIL_FROM?.trim() || env.NOTIFY_EMAIL_FROM?.trim();
    const url = env.EMAIL_PROVIDER_URL?.trim();
    if (!to || !from || !url) {
      await deferEmail(env, item.id, Number(item.attempts), "email_not_configured");
      report.deferred += 1;
      continue;
    }

    const { subject, text } = renderEmail(item);

    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "Idempotency-Key": String(item.id),
      };
      if (env.EMAIL_PROVIDER_KEY) headers.Authorization = "Bearer " + env.EMAIL_PROVIDER_KEY;
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ from, to, subject, text }),
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) {
        console.warn("[spotlight] email provider returned", response.status, "for outbox item", item.id);
        await deferEmail(env, item.id, Number(item.attempts), "email_provider_http_" + response.status);
        report.deferred += 1;
        continue;
      }
      await env.DB.prepare(
        "UPDATE spotlight_email_outbox SET state='sent',sent_at=?,locked_until=NULL,last_error=NULL WHERE id=? AND state='sending'",
      ).bind(nowSec(), item.id).run();
      report.sent += 1;
    } catch (error) {
      console.error("[spotlight] email send failed for outbox item", item.id, error);
      await deferEmail(env, item.id, Number(item.attempts), "email_provider_unavailable");
      report.deferred += 1;
    }
  }
  return report;
}

/** Why a queued email must not be sent right now (recorded as `skipped:<reason>`), or null when it may go. */
export function skipReason(item: any, teamKind: boolean): string | null {
  if (teamKind) return null;
  if (!String(item.recipient || item.contact_email || "").trim()) return "no_recipient";
  const redacted = item.redacted_at !== null && item.redacted_at !== undefined;
  switch (item.kind) {
    case "expiry_reminder": {
      if (redacted || item.profile_status !== "published") return "listing_not_active";
      const expires = Number(item.listing_expires_at || 0);
      if (!expires || expires <= nowSec()) return "listing_expired";
      return null;
    }
    case "editorial_invitation":
      return redacted || item.editorial_status !== "approved" ? "not_approved_candidate" : null;
    case "editorial_approval_request":
      if (!item.weekly_status) return "weekly_missing";
      // Only while the feature is still awaiting approval; never after cancellation or once approved/published.
      return ["draft", "scheduled"].includes(item.weekly_status) && !item.weekly_approved_at ? null : "no_longer_awaiting_approval";
    case "weekly_published":
      // Critical rule: nothing is announced unless it is live AND the applicant's approval was recorded.
      return ["published", "archived"].includes(item.weekly_status) && item.weekly_approved_at && item.weekly_published_at ? null : "not_published_or_unapproved";
    default:
      return null;
  }
}

const SAST_DATE = new Intl.DateTimeFormat("en-ZA", { day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Johannesburg" });
const sastDate = (seconds: number) => SAST_DATE.format(new Date(seconds * 1000));

/**
 * Queues the time-based and state-based Spotlight emails. Idempotent: the outbox is unique on (profile, kind, ref),
 * so running this every cron tick can never queue a duplicate. Email addresses are read only at send time.
 */
export async function enqueueSpotlightLifecycleEmails(env: Env, at = nowSec()): Promise<{ queued: number }> {
  let queued = 0;
  const run = async (sql: string, ...binds: unknown[]) => { queued += (await env.DB.prepare(sql).bind(...binds).run()).meta.changes || 0; };
  // 1. Expiry reminders: one per (profile, expiry instant), 7 days ahead, only for live listings with a contact address.
  await run(
    `INSERT OR IGNORE INTO spotlight_email_outbox (id,profile_id,kind,ref,state,attempts,next_attempt_at,created_at)
     SELECT lower(hex(randomblob(16))),id,'expiry_reminder',CAST(listing_expires_at AS TEXT),'pending',0,?,?
       FROM spotlight_profiles
      WHERE status='published' AND redacted_at IS NULL AND contact_email IS NOT NULL AND contact_email<>''
        AND listing_expires_at IS NOT NULL AND listing_expires_at>? AND listing_expires_at<=?`,
    at, at, at, at + EXPIRY_REMINDER_LEAD_SECONDS,
  );
  // 2. Editorial invitation: once, when an administrator approves the applicant as an editorial candidate.
  await run(
    `INSERT OR IGNORE INTO spotlight_email_outbox (id,profile_id,kind,ref,state,attempts,next_attempt_at,created_at)
     SELECT lower(hex(randomblob(16))),id,'editorial_invitation','','pending',0,?,?
       FROM spotlight_profiles
      WHERE editorial_status='approved' AND redacted_at IS NULL AND contact_email IS NOT NULL AND contact_email<>''`,
    at, at,
  );
  // 3. Approval request: a draft/scheduled feature that still lacks the applicant's recorded approval (10 minute settle time).
  await run(
    `INSERT OR IGNORE INTO spotlight_email_outbox (id,profile_id,kind,ref,state,attempts,next_attempt_at,created_at)
     SELECT lower(hex(randomblob(16))),w.profile_id,'editorial_approval_request',w.id,'pending',0,?,?
       FROM spotlight_weekly w JOIN spotlight_profiles p ON p.id=w.profile_id
      WHERE w.status IN ('draft','scheduled') AND w.applicant_approved_at IS NULL AND w.created_at<=?
        AND p.redacted_at IS NULL AND p.contact_email IS NOT NULL AND p.contact_email<>''`,
    at, at, at - 600,
  );
  // 4. Publication notice: ONLY for a published feature whose applicant approval is on record.
  await run(
    `INSERT OR IGNORE INTO spotlight_email_outbox (id,profile_id,kind,ref,state,attempts,next_attempt_at,created_at)
     SELECT lower(hex(randomblob(16))),w.profile_id,'weekly_published',w.id,'pending',0,?,?
       FROM spotlight_weekly w JOIN spotlight_profiles p ON p.id=w.profile_id
      WHERE w.status IN ('published','archived') AND w.published_at IS NOT NULL AND w.applicant_approved_at IS NOT NULL
        AND p.redacted_at IS NULL AND p.contact_email IS NOT NULL AND p.contact_email<>''`,
    at, at,
  );
  return { queued };
}

async function deferEmail(env: Env, id: string, attempts: number, reason: string): Promise<void> {
  const nextAttempt = nowSec() + Math.min(24 * 60 * 60, 60 * 2 ** Math.min(attempts, 10));
  await env.DB.prepare(
    `UPDATE spotlight_email_outbox
        SET state='pending',attempts=attempts+1,next_attempt_at=?,locked_until=NULL,last_error=?
      WHERE id=? AND state='sending'`,
  ).bind(nextAttempt, reason, id).run();
}

/** Applicant emails never contain the private owner link (only its hash is stored); they point to the saved link. */
function renderEmail(item: any): { subject: string; text: string } {
  const name = String(item.display_name);
  const signoff = ["", "The Boztik Spotlight team"];
  const statusHint = "Open the private status link you were shown when you applied to see details and reply.";
  const dash = (value: unknown) => (value ? String(value) : "");
  switch (item.kind as SpotlightEmailKind) {
    case "submission_received":
      return {
        subject: "We received your Boztik Spotlight application",
        text: [`Hello ${name},`, "", "Thank you for applying to Boztik Spotlight. We have your application and will review it shortly.", "", statusHint, ...signoff].join("\n"),
      };
    case "expiry_reminder":
      return {
        subject: "Your Boztik Spotlight listing ends on " + sastDate(Number(item.listing_expires_at)),
        text: [
          `Hello ${name},`, "",
          `Your Spotlight listing remains active for 30 days and ends on ${sastDate(Number(item.listing_expires_at))} (South Africa time).`, "",
          "Once your listing expires, you're welcome to reapply and showcase your business or project again.",
          "Reapply at " + SITE + "/spotlight/submit/", ...signoff,
        ].join("\n"),
      };
    case "editorial_invitation":
      return {
        subject: "You're a Spotlight of the Week candidate",
        text: [
          `Hello ${name},`, "",
          "Thank you for asking to be considered for Spotlight of the Week. We have shortlisted you as a candidate.",
          "Being shortlisted does not guarantee a feature, and nothing is published without your approval. We may contact you for a short interview.", ...signoff,
        ].join("\n"),
      };
    case "editorial_approval_request":
      return {
        subject: "Spotlight of the Week: your approval is needed",
        text: [
          `Hello ${name},`, "",
          `We would like to feature you as ${dash(item.weekly_category)} Spotlight of the Week for the week starting ${dash(item.weekly_week_start)}.`,
          "We will share the article with you first. Nothing is published unless you have approved it. Reply to this email to approve, request changes, or decline.", ...signoff,
        ].join("\n"),
      };
    case "weekly_published":
      return {
        subject: "You're Spotlight of the Week on Boztik",
        text: [
          `Hello ${name},`, "",
          "Your Spotlight of the Week feature is now live, with your approval:",
          SITE + "/spotlight/weekly/?w=" + encodeURIComponent(dash(item.weekly_slug)), "",
          "Your feature appears on the homepage until the end of its scheduled week, then remains available in the permanent archive.", ...signoff,
        ].join("\n"),
      };
    case "declined":
      return {
        subject: "An update on your Boztik Spotlight application",
        text: [
          `Hello ${name},`, "",
          "Thank you for applying to Boztik Spotlight. We are unable to publish this application at this time.", "",
          "Review note: " + String(item.decline_reason || "Please contact the Spotlight team for more information."), "",
          "If you have questions, reply to this email or contact boztiktech@gmail.com.", ...signoff,
        ].join("\n"),
      };
    case "info_requested":
      return {
        subject: "We need a little more information for your Spotlight application",
        text: [
          `Hello ${name},`, "",
          "Thanks for applying to Boztik Spotlight. Before we can finish reviewing your application, we need a bit more from you:", "",
          String(item.info_request_note || "Please check your application status for details."), "",
          statusHint, ...signoff,
        ].join("\n"),
      };
    case "approved":
      return {
        subject: "Your Boztik Spotlight application was approved",
        text: [
          `Hello ${name},`, "",
          "Good news: your Boztik Spotlight application has been approved. We will publish your profile shortly.", "",
          statusHint, ...signoff,
        ].join("\n"),
      };
    case "info_received":
      return {
        subject: "Spotlight applicant replied: " + name,
        text: [
          `${name} replied to your information request.`, "",
          "Reply: " + String(item.info_response_note || ""), "",
          "Review it in the Boztik Command Centre > Spotlight.",
          "https://www.boztik.com/deliver-v3/dashboard.html",
          "Submission reference: " + String(item.profile_id),
        ].join("\n"),
      };
    default:
      return {
        subject: "New Boztik Spotlight submission: " + name,
        text: [
          "A new Spotlight profile is waiting for review.", "",
          "Name: " + name,
          "Category: " + String(item.category),
          "Tagline: " + String(item.tagline),
          "Contact: " + String(item.contact_email || "Not supplied"),
          "Website: " + String(item.website_url || "Not supplied"), "",
          "Review it in the Boztik Command Centre > Spotlight.",
          "https://www.boztik.com/deliver-v3/dashboard.html",
          "Submission reference: " + String(item.profile_id),
        ].join("\n"),
      };
  }
}
