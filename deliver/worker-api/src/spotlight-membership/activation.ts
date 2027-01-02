import type { Env } from "../types";
import { HttpError } from "../types";
import { membershipExpiry } from "./eligibility";

export async function approveSpotlightMembership(env: Env, membershipId: string, actor: string, now = Math.floor(Date.now() / 1000)): Promise<void> {
  const membership = await env.DB.prepare("SELECT * FROM spotlight_memberships WHERE id=?").bind(membershipId).first<any>();
  if (!membership) throw new HttpError(404, "membership_not_found", "Membership not found.");
  if (membership.state !== "awaiting_review") throw new HttpError(409, "membership_not_pending", "Membership is not awaiting review.");
  const expires = membershipExpiry(now, membership.term_days);
  const results = await env.DB.batch([
    env.DB.prepare("UPDATE spotlight_memberships SET state='active',activated_at=?,expires_at=?,updated_at=? WHERE id=? AND state='awaiting_review'")
      .bind(now, expires, now, membershipId),
    env.DB.prepare(
      `UPDATE spotlight_profiles SET status='published',application_status='published',published_at=COALESCE(published_at,?),listing_expires_at=?,updated_at=?
        WHERE id=? AND EXISTS (SELECT 1 FROM spotlight_memberships WHERE id=? AND state='active' AND activated_at=? AND expires_at=?)`,
    ).bind(now, expires, now, membership.profile_id, membershipId, now, expires),
    env.DB.prepare(
      `INSERT INTO spotlight_membership_events(at,profile_id,membership_id,purchase_id,actor,action,reason)
       SELECT ?,?,?,?,?,'activate','admin publication approved'
        WHERE EXISTS (SELECT 1 FROM spotlight_memberships WHERE id=? AND state='active' AND activated_at=? AND expires_at=?)
          AND NOT EXISTS (SELECT 1 FROM spotlight_membership_events WHERE membership_id=? AND action='activate')`,
    ).bind(now, membership.profile_id, membershipId, membership.purchase_id, actor, membershipId, now, expires, membershipId),
  ]);
  if ((results[0]?.meta?.changes || 0) !== 1) throw new HttpError(409, "membership_not_pending", "Membership is no longer awaiting review.");
}

export async function rejectSpotlightMembership(env: Env, membershipId: string, actor: string, reason: string, now = Math.floor(Date.now() / 1000)): Promise<void> {
  const membership = await env.DB.prepare("SELECT * FROM spotlight_memberships WHERE id=?").bind(membershipId).first<any>();
  if (!membership) throw new HttpError(404, "membership_not_found", "Membership not found.");
  if (membership.state !== "awaiting_review") throw new HttpError(409, "membership_not_pending", "Membership is not awaiting review.");
  const safeReason = reason.slice(0, 500);
  const results = await env.DB.batch([
    env.DB.prepare("UPDATE spotlight_memberships SET state='rejected',resolution='refund_due',reason=?,updated_at=? WHERE id=? AND state='awaiting_review'")
      .bind(safeReason, now, membershipId),
    env.DB.prepare(
      "UPDATE spotlight_purchases SET note='admin_rejected',updated_at=? WHERE id=? AND EXISTS (SELECT 1 FROM spotlight_memberships WHERE id=? AND state='rejected' AND resolution='refund_due')",
    ).bind(now, membership.purchase_id, membershipId),
    env.DB.prepare(
      `INSERT INTO spotlight_membership_events(at,profile_id,membership_id,purchase_id,actor,action,reason)
       SELECT ?,?,?,?,?,'reject',? WHERE EXISTS
         (SELECT 1 FROM spotlight_memberships WHERE id=? AND state='rejected' AND resolution='refund_due')
         AND NOT EXISTS (SELECT 1 FROM spotlight_membership_events WHERE membership_id=? AND action='reject')`,
    ).bind(now, membership.profile_id, membershipId, membership.purchase_id, actor, safeReason, membershipId, membershipId),
  ]);
  if ((results[0]?.meta?.changes || 0) !== 1) throw new HttpError(409, "membership_not_pending", "Membership is no longer awaiting review.");
}

export async function expireSpotlightMemberships(env: Env, now = Math.floor(Date.now() / 1000)): Promise<number> {
  const due = await env.DB.prepare("SELECT id,profile_id,purchase_id FROM spotlight_memberships WHERE state='active' AND expires_at<=?")
    .bind(now).all<{ id: string; profile_id: string; purchase_id: string }>();
  let count = 0;
  for (const m of due.results ?? []) {
    const results = await env.DB.batch([
      env.DB.prepare("UPDATE spotlight_memberships SET state='expired',updated_at=? WHERE id=? AND state='active' AND expires_at<=?")
        .bind(now, m.id, now),
      env.DB.prepare(
        `INSERT INTO spotlight_membership_events(at,profile_id,membership_id,purchase_id,actor,action,reason)
         SELECT ?,?,?,?,'system:expiry','expire','30-day term elapsed'
          WHERE EXISTS (SELECT 1 FROM spotlight_memberships WHERE id=? AND state='expired' AND updated_at=?)
            AND NOT EXISTS (SELECT 1 FROM spotlight_membership_events WHERE membership_id=? AND action='expire')`,
      ).bind(now, m.profile_id, m.id, m.purchase_id, m.id, now, m.id),
    ]);
    if ((results[0]?.meta?.changes || 0) === 1) count++;
  }
  return count;
}
