// Boztik Learning Premium: who may open which paid course.
// An entitlement is per learner and per course, lifetime, and every change leaves a row in learning_entitlement_events.
import type { Env } from "../../types";
import { HttpError } from "../../types";
import { newRowId, nowSec } from "../core";
import { getPremiumCourse } from "./catalogue";

export interface Entitlement {
  id: string; learner_id: string; course_slug: string; source: "purchase" | "manual"; purchase_id: string | null;
  status: "active" | "revoked"; revoke_source: "refund" | "admin" | "reversal" | null; email_hash: string | null;
  granted_at: number; revoked_at: number | null; updated_at: number;
}

export interface PurchaseRow {
  id: string; reference: string; learner_id: string | null; course_slug: string; amount_cents: number; currency: string;
  paypal_order_id: string | null; paypal_capture_id: string | null; paypal_env: string;
  status: "pending" | "approved" | "completed" | "failed" | "review" | "refunded" | "partially_refunded";
  activation_status: "none" | "active" | "failed" | "revoked"; note: string | null; activation_error: string | null;
  paypal_fee_cents: number | null; refunded_cents: number; reversed_cents: number; created_at: number; updated_at: number;
  completed_at: number | null; activated_at: number | null; refunded_at: number | null; reversed_at: number | null; last_checked_at: number | null; reconciliation_token: string | null; reconciliation_until: number | null; checkout_create_token: string | null; checkout_create_until: number | null; checkout_create_origin: string | null;
}

export async function getEntitlement(env: Env, learnerId: string, slug: string): Promise<Entitlement | null> {
  return env.DB.prepare("SELECT * FROM learning_entitlements WHERE learner_id = ? AND course_slug = ?").bind(learnerId, slug).first<Entitlement>();
}

export async function hasActiveEntitlement(env: Env, learnerId: string, slug: string): Promise<boolean> {
  const row = await env.DB.prepare("SELECT 1 AS x FROM learning_entitlements WHERE learner_id = ? AND course_slug = ? AND status = 'active'")
    .bind(learnerId, slug).first();
  return Boolean(row);
}

/** Server-side gate used by every premium endpoint. Never trusts anything the browser says about ownership. */
export async function requireEntitlement(env: Env, learnerId: string, slug: unknown): Promise<string> {
  const course = getPremiumCourse(slug);
  if (!(await hasActiveEntitlement(env, learnerId, course.slug))) {
    throw new HttpError(402, "premium_access_required", "You need access to this Premium course to open this.");
  }
  return course.slug;
}

export function logEntitlementEventStmt(env: Env, e: { learnerId: string | null; slug: string; purchaseId: string | null; actor: string; action: string; reason?: string | null }) {
  return env.DB.prepare("INSERT INTO learning_entitlement_events (at, learner_id, course_slug, purchase_id, actor, action, reason) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(nowSec(), e.learnerId, e.slug, e.purchaseId, e.actor, e.action, e.reason ? e.reason.slice(0, 300) : null);
}

async function learnerEmailHash(env: Env, learnerId: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT email_hash FROM learning_learner_emails WHERE learner_id = ? LIMIT 1").bind(learnerId).first<{ email_hash: string }>();
  return row?.email_hash ?? null;
}

export type ActivationResult = "activated" | "already" | "duplicate" | "blocked";

/** Turns a verified, completed purchase into access. Idempotent. Throws if the learner is gone or the database fails,
 *  so the caller can record "paid but not activated" and retry. */
export async function activateFromPurchase(env: Env, p: PurchaseRow, actor: string): Promise<ActivationResult> {
  if (!p.learner_id) throw new Error("learner_missing");
  const learner = await env.DB.prepare("SELECT 1 AS x FROM learning_learners WHERE id = ?").bind(p.learner_id).first();
  if (!learner) throw new Error("learner_missing");
  const now = nowSec();
  for (let attempt = 0; attempt < 2; attempt++) {
    const fresh = await env.DB.prepare(
      "SELECT status, refunded_cents, reversed_cents, reversed_at, refunded_at, note, activation_status FROM learning_purchases WHERE id = ?",
    ).bind(p.id).first<{ status: string; refunded_cents: number; reversed_cents: number; reversed_at: number | null; refunded_at: number | null; note: string | null; activation_status: string }>();
    if (!fresh || fresh.status !== "completed" || fresh.refunded_cents > 0 || fresh.reversed_cents > 0 ||
        fresh.reversed_at !== null || fresh.refunded_at !== null ||
        fresh.note === "payment_reversed" || fresh.note === "payment_reversed_amount_mismatch" ||
        fresh.activation_status === "revoked") {
      return "blocked";
    }
    const ent = await getEntitlement(env, p.learner_id, p.course_slug);
    if (ent?.status === "active") return ent.purchase_id === p.id ? "already" : "duplicate";
    if (ent && ent.purchase_id === p.id) return "blocked"; // revoked for THIS purchase (refund or admin): never silently restored
    const emailHash = await learnerEmailHash(env, p.learner_id);
    const eligibleWhere = `EXISTS (
      SELECT 1 FROM learning_purchases lp
       WHERE lp.id = ? AND lp.status = 'completed' AND lp.refunded_cents = 0 AND lp.reversed_cents = 0
         AND lp.reversed_at IS NULL AND lp.refunded_at IS NULL AND lp.activation_status <> 'revoked'
         AND COALESCE(lp.note, '') NOT IN ('payment_reversed', 'payment_reversed_amount_mismatch')
    )`;
    const stmts = [
      ent
        ? env.DB.prepare(`UPDATE learning_entitlements SET source = 'purchase', purchase_id = ?, status = 'active', revoke_source = NULL, revoked_at = NULL, email_hash = ?, updated_at = ? WHERE id = ? AND ${eligibleWhere}`)
            .bind(p.id, emailHash, now, ent.id, p.id)
        : env.DB.prepare(`INSERT INTO learning_entitlements (id, learner_id, course_slug, source, purchase_id, status, email_hash, granted_at, updated_at) SELECT ?, ?, ?, 'purchase', ?, 'active', ?, ?, ? WHERE ${eligibleWhere}`)
            .bind(newRowId(), p.learner_id, p.course_slug, p.id, emailHash, now, now, p.id),
      env.DB.prepare(`INSERT INTO learning_entitlement_events (learner_id, course_slug, purchase_id, actor, action, reason, at) SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${eligibleWhere}`)
        .bind(p.learner_id, p.course_slug, p.id, actor, ent ? "restore" : "activate", `purchase ${p.reference}`, now, p.id),
      env.DB.prepare(
        `UPDATE learning_purchases
            SET activation_status = 'active', activation_error = NULL, activated_at = COALESCE(activated_at, ?1), updated_at = ?1
          WHERE id = ?2 AND status = 'completed' AND refunded_cents = 0 AND reversed_cents = 0
            AND reversed_at IS NULL AND refunded_at IS NULL AND activation_status <> 'revoked'
            AND COALESCE(note, '') NOT IN ('payment_reversed', 'payment_reversed_amount_mismatch')`,
      ).bind(now, p.id),
    ];
    try {
      const res = await env.DB.batch(stmts);
      if ((res[2]?.meta?.changes ?? 0) !== 1) return "blocked";
      return "activated";
    }
    catch (e) { if (attempt === 1) throw e; /* a concurrent activation won the unique index: re-read and decide */ }
  }
  return "already";
}

/** Removes access granted by this purchase. The purchase transition, its audit row, the
 * entitlement transition and its history row are committed together so a failed ledger write
 * cannot leave money state and learner access disagreeing. Other entitlements are untouched. */
export async function revokeForPurchase(
  env: Env,
  p: PurchaseRow,
  actor: string,
  reason: string,
  source: "refund" | "reversal" = "refund",
  transition?: { sql: string; binds: unknown[]; auditAction: string; auditDetail: Record<string, unknown> },
): Promise<boolean> {
  if (!p.learner_id && !transition) return false;
  const now = nowSec();
  const statements = [];
  if (transition) {
    statements.push(env.DB.prepare(transition.sql).bind(...transition.binds));
    statements.push(
      env.DB.prepare("INSERT INTO learning_audit (at, actor, action, target, detail) SELECT ?, ?, ?, ?, ? WHERE changes() = 1")
        .bind(now, actor, transition.auditAction, p.reference, JSON.stringify(transition.auditDetail).slice(0, 1000)),
    );
  }
  let entitlementIndex = -1;
  if (p.learner_id) {
    entitlementIndex = statements.length;
    statements.push(
      env.DB.prepare(
        "UPDATE learning_entitlements SET status = 'revoked', revoke_source = ?3, revoked_at = ?1, updated_at = ?1 WHERE purchase_id = ?2 AND status = 'active'",
      ).bind(now, p.id, source),
    );
    statements.push(
      env.DB.prepare(
        "INSERT INTO learning_entitlement_events (at, learner_id, course_slug, purchase_id, actor, action, reason) SELECT ?, ?, ?, ?, ?, 'revoke', ? WHERE changes() = 1",
      ).bind(now, p.learner_id, p.course_slug, p.id, actor, reason.slice(0, 300)),
    );
  }
  const results = await env.DB.batch(statements);
  return entitlementIndex >= 0 && (results[entitlementIndex]?.meta?.changes ?? 0) === 1;
}
