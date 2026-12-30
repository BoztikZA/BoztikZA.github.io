// Boztik Learning Premium: checkout, server-side payment verification, activation, refunds and reconciliation.
//
// Safety properties (do not weaken):
//  * The price comes from the server catalogue. The browser never sends an amount.
//  * Nothing in a redirect, a query string or a webhook BODY is treated as proof of payment. Every path that can grant
//    access (webhook, return page, cron, admin "re-check") calls reconcilePurchase(), which asks PayPal's API for the order.
//  * Access is granted only when PayPal reports a COMPLETED capture whose amount and currency equal the stored purchase
//    and whose custom_id equals our payment reference. Anything else goes to status "review" with no access.
//  * reconcilePurchase is idempotent and serializes concurrent webhooks, learner returns and cron per purchase.
//  * "Paid but not activated" is a recorded, visible, retried state (activation_status = 'failed'), never silent.
import type { Env } from "../../types";
import { HttpError } from "../../types";
import { audit, newRowId, nowSec, randomCode, type Learner } from "../core";
import { siteOrigin } from "../certificates";
import { PAYPAL_HOSTS, accessToken, centsToValue, paypalFetch, type PaypalConfig, type PaypalWebhookEvent, type PremiumWebhookHook } from "../paypal";
import { PREMIUM_CURRENCY, PREMIUM_PRICE_CENTS, PREMIUM_PURCHASABLE_COURSE_SLUGS, getPremiumCourse, premiumConfig } from "./catalogue";
import { hasCompletePublishedCourse } from "./content";
import { inspectPremiumDatabaseReadiness } from "./database-readiness";
import { activateFromPurchase, hasActiveEntitlement, revokeForPurchase, type PurchaseRow } from "./entitlements";

export const newPurchaseReference = (): string => `BZP-${randomCode(4)}-${randomCode(4)}-${randomCode(4)}`;

export async function getPurchase(env: Env, id: string): Promise<PurchaseRow | null> {
  return env.DB.prepare("SELECT * FROM learning_purchases WHERE id = ?").bind(id).first<PurchaseRow>();
}
export async function getPurchaseByReference(env: Env, ref: string): Promise<PurchaseRow | null> {
  return env.DB.prepare("SELECT * FROM learning_purchases WHERE reference = ?").bind(ref).first<PurchaseRow>();
}

// ---------------------------------------------------------------------------
// Checkout
// PayPal Orders v2 retains create-order idempotency keys for six hours by default.
// Keep a safety margin: automatic retries stop after 5.5 hours. After that, only a
// signed webhook or audited manual support resolution may attach an order ID.
const PAYPAL_CREATE_RETRY_WINDOW_SEC = 5 * 60 * 60 + 30 * 60;
const CHECKOUT_CREATE_LEASE_SEC = 180;

async function claimCheckoutCreate(env: Env, purchaseId: string): Promise<string | null> {
  const token = newRowId();
  const now = nowSec();
  const result = await env.DB.prepare(
    `UPDATE learning_purchases
        SET status = 'pending', checkout_create_token = ?1, checkout_create_until = ?2, updated_at = ?3
      WHERE id = ?4 AND paypal_order_id IS NULL
        AND (status = 'pending' OR (status = 'review' AND note = 'create_outcome_unknown'))
        AND (checkout_create_until IS NULL OR checkout_create_until <= ?3)`,
  ).bind(token, now + CHECKOUT_CREATE_LEASE_SEC, now, purchaseId).run();
  return (result.meta?.changes ?? 0) === 1 ? token : null;
}

async function releaseCheckoutCreate(env: Env, purchaseId: string, token: string): Promise<void> {
  try {
    await env.DB.prepare(
      "UPDATE learning_purchases SET checkout_create_token = NULL, checkout_create_until = NULL, updated_at = ?1 WHERE id = ?2 AND checkout_create_token = ?3",
    ).bind(nowSec(), purchaseId, token).run();
  } catch (error) {
    // The lease is bounded and will expire. Do not turn a successfully saved order into
    // a false checkout failure merely because lease cleanup was temporarily unavailable.
    console.error("premium checkout lease release failed", String((error as Error)?.message ?? error).slice(0, 120));
  }
}

export async function createPremiumCheckout(env: Env, learner: Learner, slugInput: unknown): Promise<{ reference: string; approveUrl: string }> {
  const cfg = premiumConfig(env);
  if (!cfg.enabled) throw new HttpError(503, "premium_unavailable", "Premium courses are not available to buy yet.");
  const course = getPremiumCourse(slugInput);
  if (!PREMIUM_PURCHASABLE_COURSE_SLUGS.has(course.slug)) {
    throw new HttpError(503, "course_not_available", "This Premium course is coming soon and is not available to purchase yet.");
  }
  const databaseReadiness = await inspectPremiumDatabaseReadiness(env);
  if (!databaseReadiness.ready) throw new HttpError(503, "premium_database_not_ready", "Premium checkout is temporarily unavailable while the course database is being prepared.");
  if (await hasActiveEntitlement(env, learner.id, course.slug)) throw new HttpError(409, "already_owned", "You already have access to this course.");
  // A retry must still lead to a published deliverable; do not reopen an old order for a withdrawn course.
  if (!(await hasCompletePublishedCourse(env, course.slug))) throw new HttpError(503, "course_not_published", "This Premium course is not ready to buy yet. Its lessons, exam and PDF workbook must all be published first.");
  const createOrigin = siteOrigin(env);

  let purchase: PurchaseRow;
  let isRetry = false;
  const unresolved = await env.DB.prepare(
    "SELECT * FROM learning_purchases WHERE learner_id = ? AND course_slug = ? AND status NOT IN ('failed','refunded') ORDER BY created_at DESC LIMIT 1",
  ).bind(learner.id, course.slug).first<PurchaseRow>();

  if (unresolved) {
    if (unresolved.note === "create_outcome_expired_manual_review" || !unresolved.checkout_create_origin) {
      await env.DB.prepare(
        "UPDATE learning_purchases SET status = 'review', note = 'create_outcome_expired_manual_review', updated_at = ?1 WHERE id = ?2 AND paypal_order_id IS NULL",
      ).bind(nowSec(), unresolved.id).run();
      throw new HttpError(409, "checkout_manual_review", "This checkout cannot be retried safely. Do not try to pay again; contact support with your purchase reference.");
    }
    if (unresolved.paypal_order_id || unresolved.note !== "create_outcome_unknown") {
      throw new HttpError(409, "checkout_in_progress", "A previous payment for this course is still being confirmed or reviewed. Check your Premium purchases before starting another checkout.");
    }
    if (nowSec() - unresolved.created_at >= PAYPAL_CREATE_RETRY_WINDOW_SEC) {
      await env.DB.prepare(
        "UPDATE learning_purchases SET status = 'review', note = 'create_outcome_expired_manual_review', updated_at = ?1 WHERE id = ?2 AND paypal_order_id IS NULL AND note = 'create_outcome_unknown'",
      ).bind(nowSec(), unresolved.id).run();
      throw new HttpError(409, "checkout_manual_review", "The safe PayPal retry window has expired. Do not try to pay again; contact support with your purchase reference.");
    }
    purchase = unresolved;
    isRetry = true;
  } else {
    const id = newRowId();
    const reference = newPurchaseReference();
    const now = nowSec();
    try {
      await env.DB.prepare(
        `INSERT INTO learning_purchases (id, reference, learner_id, course_slug, amount_cents, currency, paypal_env, status, created_at, updated_at, checkout_create_origin)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'pending', ?8, ?8, ?9)`,
      ).bind(id, reference, learner.id, course.slug, PREMIUM_PRICE_CENTS, PREMIUM_CURRENCY, cfg.env, now, createOrigin).run();
    } catch (e) {
      const message = String((e as Error)?.message ?? e);
      if (/UNIQUE constraint failed: learning_purchases\.learner_id, learning_purchases\.course_slug/i.test(message)) {
        throw new HttpError(409, "checkout_in_progress", "A previous checkout for this course is already being created. Please check your Premium purchases before trying again.");
      }
      throw e;
    }
    purchase = (await getPurchase(env, id))!;
  }

  let lease: string | null;
  try {
    lease = await claimCheckoutCreate(env, purchase.id);
  } catch (error) {
    if (!isRetry) {
      await env.DB.prepare(
        "UPDATE learning_purchases SET status = 'failed', note = 'create_claim_unavailable', updated_at = ?1 WHERE id = ?2 AND status = 'pending' AND paypal_order_id IS NULL",
      ).bind(nowSec(), purchase.id).run();
    }
    throw error;
  }
  if (!lease) {
    if (!isRetry) {
      await env.DB.prepare(
        "UPDATE learning_purchases SET status = 'failed', note = 'create_claim_unavailable', updated_at = ?1 WHERE id = ?2 AND status = 'pending' AND paypal_order_id IS NULL",
      ).bind(nowSec(), purchase.id).run();
    }
    throw new HttpError(409, "checkout_in_progress", "This checkout is already being created or recovered. Wait briefly and check your Premium purchases before trying again.");
  }

  try {
    let token: string;
    try {
      token = await accessToken(env, cfg);
    } catch (e) {
      if (!isRetry) {
        await env.DB.prepare(
          "UPDATE learning_purchases SET status = 'failed', note = 'create_auth_unavailable', updated_at = ?1 WHERE id = ?2 AND status = 'pending' AND paypal_order_id IS NULL",
        ).bind(nowSec(), purchase.id).run();
      }
      throw e;
    }

    let res: Response;
    try {
      const origin = purchase.checkout_create_origin!;
      res = await paypalFetch(`${cfg.base}/v2/checkout/orders`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "PayPal-Request-Id": `bzp-create-${purchase.id}` },
        // Keep this payload deterministic across retries: same purchase ID, reference, amount,
        // currency, description and return URLs. Do not add mutable course-title data here.
        body: JSON.stringify({
          intent: "CAPTURE",
          purchase_units: [{
            custom_id: purchase.reference, invoice_id: purchase.reference, description: "Boztik Learning Premium course",
            amount: { currency_code: purchase.currency, value: centsToValue(purchase.amount_cents) },
          }],
          payment_source: {
            paypal: {
              experience_context: {
                brand_name: "Boztik Learning", user_action: "PAY_NOW", shipping_preference: "NO_SHIPPING", landing_page: "LOGIN",
                return_url: `${origin}/learning/premium/return/?ref=${purchase.reference}`,
                cancel_url: `${origin}/learning/premium/return/?ref=${purchase.reference}&cancelled=1`,
              },
            },
          },
        }),
      });
    } catch {
      await env.DB.prepare(
        "UPDATE learning_purchases SET note = 'create_outcome_unknown', updated_at = ?1 WHERE id = ?2 AND status = 'pending' AND paypal_order_id IS NULL",
      ).bind(nowSec(), purchase.id).run();
      throw new HttpError(502, "paypal_create_outcome_unknown", "We could not confirm whether PayPal created this checkout. Retry this same checkout shortly; do not start a separate payment.");
    }

    if (!res.ok) {
      console.error("paypal premium create order failed", res.status);
      // Even a non-retryable response on a replay cannot prove the original request did not
      // create an order. Preserve the original purchase and require webhook/manual recovery.
      await env.DB.prepare(
        "UPDATE learning_purchases SET note = 'create_outcome_unknown', updated_at = ?1 WHERE id = ?2 AND status = 'pending' AND paypal_order_id IS NULL",
      ).bind(nowSec(), purchase.id).run();
      throw new HttpError(502, "paypal_create_outcome_unknown", "PayPal has not confirmed this checkout. Retry this same checkout within the safe recovery window; do not start another payment.");
    }

    let order: { id?: unknown; links?: unknown } | null;
    try { order = (await res.json()) as { id?: unknown; links?: unknown } | null; }
    catch {
      await env.DB.prepare(
        "UPDATE learning_purchases SET note = 'create_outcome_unknown', updated_at = ?1 WHERE id = ?2 AND status = 'pending' AND paypal_order_id IS NULL",
      ).bind(nowSec(), purchase.id).run();
      throw new HttpError(502, "paypal_create_outcome_unknown", "PayPal's checkout response could not be confirmed. Retry this same checkout within the safe recovery window.");
    }

    if (!order || typeof order.id !== "string" || !order.id) {
      await env.DB.prepare(
        "UPDATE learning_purchases SET note = 'create_outcome_unknown', updated_at = ?1 WHERE id = ?2 AND status = 'pending' AND paypal_order_id IS NULL",
      ).bind(nowSec(), purchase.id).run();
      throw new HttpError(502, "paypal_create_outcome_unknown", "PayPal's checkout response did not include a valid order ID. Retry this same checkout within the safe recovery window.");
    }

    // A signed webhook may have linked and reconciled the order while this response was in flight.
    // Accept only the exact same ID and never downgrade completed/review states.
    await env.DB.prepare(
      `UPDATE learning_purchases
          SET paypal_order_id = ?1,
              status = CASE WHEN status = 'review' AND note IN ('create_outcome_unknown','create_outcome_expired_manual_review') THEN 'pending' ELSE status END,
              note = CASE WHEN note IN ('create_outcome_unknown','create_outcome_expired_manual_review') THEN NULL ELSE note END,
              updated_at = ?2
        WHERE id = ?3 AND (paypal_order_id IS NULL OR paypal_order_id = ?1)`,
    ).bind(order.id, nowSec(), purchase.id).run();
    const saved = await getPurchase(env, purchase.id);
    if (!saved || saved.paypal_order_id !== order.id) {
      await env.DB.prepare(
        "UPDATE learning_purchases SET status = 'review', note = 'paypal_order_id_mismatch', updated_at = ?1 WHERE id = ?2 AND status IN ('pending','approved') AND paypal_order_id IS NULL",
      ).bind(nowSec(), purchase.id).run();
      throw new HttpError(409, "paypal_order_id_mismatch", "PayPal returned an order that did not match the stored purchase. The payment is held for review.");
    }

    const links = Array.isArray(order.links) ? order.links as { rel?: unknown; href?: unknown }[] : [];
    const candidate = links.find((l) => l && (l.rel === "payer-action" || l.rel === "approve"))?.href;
    const approveUrl = typeof candidate === "string" ? candidate : undefined;
    let host = "";
    try { host = new URL(approveUrl ?? "").hostname; } catch { /* handled below */ }
    if (!approveUrl || !PAYPAL_HOSTS.has(host)) {
      await env.DB.prepare(
        "UPDATE learning_purchases SET status = 'review', note = 'create_response_invalid', updated_at = ?1 WHERE id = ?2 AND status IN ('pending','approved') AND paypal_order_id = ?3",
      ).bind(nowSec(), purchase.id, order.id).run();
      throw new HttpError(502, "paypal_create_response_invalid", "PayPal created an order but returned no usable approval link. The payment is held for review; do not start another checkout.");
    }
    return { reference: purchase.reference, approveUrl };
  } finally {
    await releaseCheckoutCreate(env, purchase.id, lease);
  }
}

// ---------------------------------------------------------------------------
// Server-side order verification
// ---------------------------------------------------------------------------
export interface OrderState {
  orderStatus: string; customId: string | null; captureId: string | null; captureStatus: string | null; captureReason: string | null;
  captureCents: number | null; currency: string | null; feeCents: number | null; refundedCents: number; refundAmountUnknown: boolean;
}

export function moneyToCents(v: unknown): number | null {
  if (typeof v !== "string" || !/^\d{1,7}(\.\d{1,2})?$/.test(v)) return null;
  const [w, f = ""] = v.split(".");
  return Number(w) * 100 + Number(f.padEnd(2, "0"));
}

interface PpMoney { value?: string; currency_code?: string }
interface PpOrder {
  status?: string;
  purchase_units?: {
    custom_id?: string; amount?: PpMoney;
    payments?: {
      captures?: { id?: string; status?: string; status_details?: { reason?: string }; amount?: PpMoney; seller_receivable_breakdown?: { paypal_fee?: PpMoney } }[];
      refunds?: { status?: string; amount?: PpMoney }[];
    };
  }[];
}

export function normaliseOrder(o: PpOrder): OrderState {
  const unit = o.purchase_units?.[0];
  const cap = unit?.payments?.captures?.[0];
  let refunded = 0;
  let refundAmountUnknown = false;
  const capCurrency = cap?.amount?.currency_code ?? null;
  for (const r of unit?.payments?.refunds ?? []) {
    if (r.status !== "COMPLETED") continue;
    const cents = moneyToCents(r.amount?.value);
    if (cents === null || !capCurrency || !r.amount?.currency_code || r.amount.currency_code !== capCurrency) {
      refundAmountUnknown = true;
    } else {
      refunded += cents;
    }
  }
  const captureCents = cap ? moneyToCents(cap.amount?.value) : null;
  if (cap?.status === "REFUNDED" && refunded === 0 && captureCents) refunded = captureCents;
  if (cap?.status === "PARTIALLY_REFUNDED" && refunded === 0) { refunded = 1; refundAmountUnknown = true; }
  if (captureCents !== null && refunded > captureCents) refundAmountUnknown = true;
  return {
    orderStatus: String(o.status ?? ""), customId: unit?.custom_id ?? null, captureId: cap?.id ?? null, captureStatus: cap?.status ?? null,
    captureReason: cap?.status_details?.reason ? String(cap.status_details.reason) : null,
    captureCents, currency: cap?.amount?.currency_code ?? null, feeCents: moneyToCents(cap?.seller_receivable_breakdown?.paypal_fee?.value),
    refundedCents: refunded, refundAmountUnknown,
  };
}

const isReversedState = (s: OrderState): boolean =>
  s.captureStatus === "REVERSED" || (s.captureStatus === "PENDING" && s.captureReason === "CHARGEBACK");

async function fetchOrder(env: Env, cfg: PaypalConfig, orderId: string): Promise<OrderState> {
  const token = await accessToken(env, cfg);
  const res = await paypalFetch(`${cfg.base}/v2/checkout/orders/${encodeURIComponent(orderId)}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) { console.error("paypal order lookup failed", res.status); throw new HttpError(502, "paypal_unavailable", "Could not confirm the payment with PayPal yet. Try again in a minute."); }
  return normaliseOrder((await res.json()) as PpOrder);
}

async function captureOrder(env: Env, cfg: PaypalConfig, p: PurchaseRow): Promise<"ok" | "declined"> {
  const token = await accessToken(env, cfg);
  const res = await paypalFetch(`${cfg.base}/v2/checkout/orders/${encodeURIComponent(p.paypal_order_id!)}/capture`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "PayPal-Request-Id": `bzp-capture-${p.id}` }, body: "{}",
  });
  if (res.ok) return "ok";
  let issues: string[] = [];
  if (res.status === 422) {
    try { issues = (((await res.json()) as { details?: { issue?: unknown }[] }).details ?? []).map((d) => String(d?.issue ?? "")); } catch { /* ignore */ }
  }
  if (issues.includes("ORDER_ALREADY_CAPTURED")) return "ok";
  if (issues.includes("INSTRUMENT_DECLINED")) return "declined";
  console.error("paypal premium capture failed", res.status, issues.join(",").slice(0, 200));
  throw new HttpError(502, "paypal_unavailable", "Could not complete the capture yet; it will be retried.");
}

// ---------------------------------------------------------------------------
// reconcilePurchase: the single path that can change money state or grant access.
// ---------------------------------------------------------------------------
const OPEN = new Set(["pending", "approved"]);
const ABANDON_AFTER_SEC = 7 * 24 * 3600;

async function reconcilePurchaseOwned(env: Env, cfg: PaypalConfig, purchaseId: string, actor = "system:reconcile"): Promise<PurchaseRow> {
  let p = await getPurchase(env, purchaseId);
  if (!p) throw new HttpError(404, "purchase_not_found", "Purchase not found.");
  if (!p.paypal_order_id) return p; // checkout never reached PayPal; nothing to verify
  if (p.paypal_env && p.paypal_env !== cfg.env) {
    await audit(env, actor, "purchase_env_mismatch", p.reference, { storedEnv: p.paypal_env, activeEnv: cfg.env });
    throw new HttpError(409, "paypal_env_mismatch", "This purchase belongs to a different PayPal environment.");
  }
  const now = nowSec();
  const set = async (sql: string, ...args: unknown[]) => { await env.DB.prepare(sql).bind(...args).run(); };

  let state = await fetchOrder(env, cfg, p.paypal_order_id);
  if (state.customId !== p.reference) {
    // The server-stored PayPal order ID still identifies this purchase. A verified full
    // refund must remove the access created by that order even when custom_id is inconsistent.
    // Keep the purchase in review and only credit the refund ledger when the capture amount
    // and currency still match the stored purchase.
    const exactRefundedCapture = state.currency === p.currency && state.captureCents === p.amount_cents;
    const confirmedFullRefund = state.captureStatus === "REFUNDED" ||
      (!state.refundAmountUnknown && state.refundedCents >= p.amount_cents);
    if (confirmedFullRefund && p.status !== "refunded") {
      const creditedRefundCents = exactRefundedCapture && !state.refundAmountUnknown
        ? (state.refundedCents > 0 ? state.refundedCents : p.amount_cents)
        : 0;
      await revokeForPurchase(env, p, actor, "PayPal full refund with reference mismatch", "refund", {
        sql: `UPDATE learning_purchases
                 SET status = 'review', note = 'payment_refunded_reference_mismatch', refunded_cents = ?1,
                     refunded_at = COALESCE(refunded_at, ?2), activation_status = 'revoked',
                     last_checked_at = ?2, updated_at = ?2
               WHERE id = ?3 AND status <> 'refunded'`,
        binds: [creditedRefundCents, now, p.id],
        auditAction: "purchase_refunded_reference_mismatch",
        auditDetail: { refundedCents: creditedRefundCents, captureCents: state.captureCents, currency: state.currency },
      });
    } else if (isReversedState(state) && p.status !== "refunded") {
      await revokeForPurchase(env, p, actor, "PayPal payment reversal with reference mismatch", "reversal", {
        sql: `UPDATE learning_purchases
                 SET status = 'review', note = 'payment_reversed_amount_mismatch', reversed_cents = 0,
                     reversed_at = COALESCE(reversed_at, ?1), activation_status = 'revoked',
                     last_checked_at = ?1, updated_at = ?1
               WHERE id = ?2 AND status <> 'refunded'`,
        binds: [now, p.id],
        auditAction: "purchase_reversed_reference_mismatch",
        auditDetail: { captureCents: state.captureCents, currency: state.currency },
      });
    } else {
      if (p.status !== "review") await audit(env, actor, "purchase_reference_mismatch", p.reference, {});
      await set("UPDATE learning_purchases SET status = 'review', note = 'reference_mismatch', last_checked_at = ?1, updated_at = ?1 WHERE id = ?2 AND status <> 'refunded'", now, p.id);
    }
    return (await getPurchase(env, p.id))!;
  }

  if (state.orderStatus === "APPROVED" && (OPEN.has(p.status))) {
    await set("UPDATE learning_purchases SET status = 'approved', updated_at = ? WHERE id = ? AND status = 'pending'", now, p.id);
    if ((await captureOrder(env, cfg, p)) === "declined") {
      await set("UPDATE learning_purchases SET status = 'failed', note = 'instrument_declined', last_checked_at = ?1, updated_at = ?1 WHERE id = ?2 AND status IN ('pending','approved')", now, p.id);
      return (await getPurchase(env, p.id))!;
    }
    state = await fetchOrder(env, cfg, p.paypal_order_id);
  }

  const cap = state.captureStatus;
  if (cap === null) {
    // Never abandon an order-backed purchase solely because it is old: first ask PayPal.
    // An expired, never-approved CREATED order can be failed only after this server-side check.
    const expiredCreatedOrder = state.orderStatus === "CREATED" && p.created_at < now - ABANDON_AFTER_SEC;
    if (state.orderStatus === "VOIDED" || expiredCreatedOrder) {
      await set(
        "UPDATE learning_purchases SET status = 'failed', note = ?1, last_checked_at = ?2, updated_at = ?2 WHERE id = ?3 AND status IN ('pending','approved')",
        state.orderStatus === "VOIDED" ? "order_voided" : "order_expired", now, p.id,
      );
    } else {
      await set("UPDATE learning_purchases SET last_checked_at = ? WHERE id = ?", now, p.id);
    }
    return (await getPurchase(env, p.id))!;
  }
  if (cap === "DECLINED" || cap === "FAILED") {
    await set("UPDATE learning_purchases SET status = 'failed', note = 'capture_' || lower(?1), last_checked_at = ?2, updated_at = ?2 WHERE id = ?3 AND status IN ('pending','approved')", cap, now, p.id);
    return (await getPurchase(env, p.id))!;
  }
  if (cap === "PENDING" && !isReversedState(state)) {
    await set("UPDATE learning_purchases SET status = 'approved', note = 'payment_pending', last_checked_at = ?1, updated_at = ?1 WHERE id = ?2 AND status IN ('pending','approved')", now, p.id);
    return (await getPurchase(env, p.id))!;
  }

  // COMPLETED, PARTIALLY_REFUNDED or REFUNDED: money was captured.
  const exact = state.currency === p.currency && state.captureCents === p.amount_cents;
  if (!exact && ["pending", "approved", "failed"].includes(p.status)) {
    console.error("paypal premium amount mismatch", p.reference);
    await audit(env, actor, "purchase_amount_mismatch", p.reference, { paidCents: state.captureCents, currency: state.currency });
    await set("UPDATE learning_purchases SET status = 'review', note = 'amount_mismatch', paypal_capture_id = ?1, last_checked_at = ?2, updated_at = ?2 WHERE id = ?3", state.captureId, now, p.id);
    return (await getPurchase(env, p.id))!;
  }
  await set(
    "UPDATE learning_purchases SET paypal_capture_id = COALESCE(paypal_capture_id, ?1), paypal_fee_cents = COALESCE(?2, paypal_fee_cents), completed_at = COALESCE(completed_at, ?3), last_checked_at = ?3, updated_at = ?3 WHERE id = ?4",
    state.captureId, state.feeCents, now, p.id,
  );
  p = (await getPurchase(env, p.id))!;

  // A PayPal capture reversal (for example, a chargeback) is not a refund. Revoke only
  // the entitlement created by this purchase, record the reversed amount separately,
  // and never silently reactivate it if a later webhook repeats the original capture.
  if (isReversedState(state) && p.status !== "refunded") {
    const exactReversal = state.currency === p.currency && state.captureCents === p.amount_cents;
    const reversedCents = exactReversal ? p.amount_cents : 0;
    const reversalNote = exactReversal ? "payment_reversed" : "payment_reversed_amount_mismatch";
    await revokeForPurchase(env, p, actor, "PayPal payment reversal", "reversal", {
      sql: `UPDATE learning_purchases
               SET status = CASE
                     WHEN ?1 = 0 THEN 'review'
                     WHEN status IN ('pending','approved','failed') THEN 'completed'
                     ELSE status
                   END,
                   note = ?2, reversed_cents = ?3, reversed_at = COALESCE(reversed_at, ?4),
                   activation_status = 'revoked', updated_at = ?4
             WHERE id = ?5 AND status <> 'refunded'`,
      binds: [exactReversal ? 1 : 0, reversalNote, reversedCents, now, p.id],
      auditAction: exactReversal ? "purchase_reversed" : "purchase_reversed_amount_mismatch",
      auditDetail: { reversedCents, captureCents: state.captureCents, currency: state.currency },
    });
    return (await getPurchase(env, p.id))!;
  }

  if (state.refundAmountUnknown) {
    // Do not infer a refund total from malformed, mixed-currency or over-capture refund data.
    // A REFUNDED capture status is independently conclusive for access revocation, but the
    // amount remains uncredited until it can be reconciled exactly.
    if (state.captureStatus === "REFUNDED" && p.status !== "refunded") {
      await revokeForPurchase(env, p, actor, "full refund amount requires review", "refund", {
        sql: `UPDATE learning_purchases
                 SET status = 'review', note = 'payment_refunded_amount_unknown', refunded_cents = 0,
                     refunded_at = COALESCE(refunded_at, ?1), activation_status = 'revoked',
                     last_checked_at = ?1, updated_at = ?1
               WHERE id = ?2 AND status <> 'refunded'`,
        binds: [now, p.id],
        auditAction: "purchase_refunded_amount_unknown",
        auditDetail: { captureCents: state.captureCents, currency: state.currency },
      });
    } else {
      await set("UPDATE learning_purchases SET status = 'review', note = 'refund_amount_unknown', refunded_cents = 0, last_checked_at = ?1, updated_at = ?1 WHERE id = ?2 AND status <> 'refunded'", now, p.id);
      await audit(env, actor, "purchase_refund_amount_unknown", p.reference, { captureCents: state.captureCents, currency: state.currency });
    }
    return (await getPurchase(env, p.id))!;
  }

  if (state.refundedCents > 0) {
    const full = state.refundedCents >= p.amount_cents;
    if (full && p.status !== "refunded") {
      await revokeForPurchase(env, p, actor, "full refund", "refund", {
        sql: "UPDATE learning_purchases SET status = 'refunded', refunded_cents = ?1, refunded_at = COALESCE(refunded_at, ?2), activation_status = CASE WHEN activation_status = 'active' THEN 'revoked' ELSE activation_status END, updated_at = ?2 WHERE id = ?3 AND status <> 'refunded'",
        binds: [state.refundedCents, now, p.id],
        auditAction: "purchase_refunded",
        auditDetail: { refundedCents: state.refundedCents },
      });
    } else if (!full && (
      p.status !== "partially_refunded" ||
      p.refunded_cents !== state.refundedCents ||
      p.note !== (state.refundAmountUnknown ? "partial_refund_amount_unknown" : "partial_refund")
    )) {
      await set("UPDATE learning_purchases SET status = 'partially_refunded', refunded_cents = ?1, note = ?2, updated_at = ?3 WHERE id = ?4 AND status NOT IN ('refunded')", state.refundedCents, state.refundAmountUnknown ? "partial_refund_amount_unknown" : "partial_refund", now, p.id);
      await audit(env, actor, "purchase_partial_refund", p.reference, { refundedCents: state.refundedCents });
    }
    return (await getPurchase(env, p.id))!;
  }

  if (["pending", "approved", "failed"].includes(p.status)) {
    await set("UPDATE learning_purchases SET status = 'completed', note = NULL, updated_at = ?1 WHERE id = ?2 AND status IN ('pending','approved','failed')", now, p.id);
    p = (await getPurchase(env, p.id))!;
  }
  if (p.status === "completed" && (p.activation_status === "none" || p.activation_status === "failed")) {
    try {
      const result = await activateFromPurchase(env, p, actor);
      if (result === "duplicate") {
        await set("UPDATE learning_purchases SET status = 'review', note = 'duplicate_payment', updated_at = ?1 WHERE id = ?2", now, p.id);
        await audit(env, actor, "purchase_duplicate_payment", p.reference, {});
      } else if (result === "blocked") {
        await set("UPDATE learning_purchases SET activation_status = 'revoked', updated_at = ?1 WHERE id = ?2", now, p.id);
      }
    } catch (e) {
      const msg = String((e as Error)?.message ?? e).slice(0, 200);
      console.error("premium activation failed", p.reference, msg);
      await set("UPDATE learning_purchases SET activation_status = 'failed', activation_error = ?1, updated_at = ?2 WHERE id = ?3", msg, now, p.id);
    }
    p = (await getPurchase(env, p.id))!;
  }
  return p;
}

const PURCHASE_RECONCILIATION_LEASE_SEC = 120;

/** One purchase-level lease serializes different PayPal events, cron and learner-return verification. */
export async function reconcilePurchase(env: Env, cfg: PaypalConfig, purchaseId: string, actor = "system:reconcile"): Promise<PurchaseRow> {
  const token = newRowId();
  const now = nowSec();
  const claim = await env.DB.prepare(
    `UPDATE learning_purchases
        SET reconciliation_token = ?1, reconciliation_until = ?2
      WHERE id = ?3
        AND (reconciliation_until IS NULL OR reconciliation_until <= ?4)`,
  ).bind(token, now + PURCHASE_RECONCILIATION_LEASE_SEC, purchaseId, now).run();

  if (claim.meta?.changes !== 1) {
    if (!(await getPurchase(env, purchaseId))) throw new HttpError(404, "purchase_not_found", "Purchase not found.");
    throw new HttpError(503, "purchase_reconciling", "This payment is already being checked. Please retry shortly.");
  }

  try {
    return await reconcilePurchaseOwned(env, cfg, purchaseId, actor);
  } finally {
    // Token fencing prevents an expired owner from clearing a newer worker's lease.
    // If D1 is temporarily unavailable, the bounded lease expires and a later retry recovers it.
    try {
      await env.DB.prepare(
        "UPDATE learning_purchases SET reconciliation_token = NULL, reconciliation_until = NULL WHERE id = ? AND reconciliation_token = ?",
      ).bind(purchaseId, token).run();
    } catch (e) {
      console.error("premium reconciliation lease release failed", String((e as Error)?.message ?? e).slice(0, 120));
    }
  }
}

// ---------------------------------------------------------------------------
// Webhook integration
// ---------------------------------------------------------------------------
const HANDLED_TYPES = new Set([
  "CHECKOUT.ORDER.APPROVED", "PAYMENT.CAPTURE.COMPLETED", "PAYMENT.CAPTURE.PENDING", "PAYMENT.CAPTURE.DENIED", "PAYMENT.CAPTURE.DECLINED",
  "PAYMENT.CAPTURE.REFUNDED", "PAYMENT.CAPTURE.REVERSED",
]);

function eventOrderId(e: PaypalWebhookEvent): string | undefined {
  return e.event_type?.startsWith("CHECKOUT.ORDER.") ? e.resource?.id : e.resource?.supplementary_data?.related_ids?.order_id;
}
function eventCustomId(e: PaypalWebhookEvent): string | undefined {
  return e.resource?.custom_id ?? e.resource?.purchase_units?.[0]?.custom_id;
}

async function findPurchaseForEvent(env: Env, e: PaypalWebhookEvent): Promise<PurchaseRow | null> {
  const orderId = eventOrderId(e);
  if (orderId) {
    const byOrder = await env.DB.prepare("SELECT * FROM learning_purchases WHERE paypal_order_id = ?").bind(orderId).first<PurchaseRow>();
    if (byOrder) return byOrder;
  }
  const custom = eventCustomId(e);
  if (!custom || !custom.startsWith("BZP-")) return null;

  const byReference = await getPurchaseByReference(env, custom);
  if (!byReference || !orderId) return byReference;

  if (byReference.paypal_order_id && byReference.paypal_order_id !== orderId) {
    await audit(env, "system:paypal", "purchase_order_id_mismatch", byReference.reference, {
      eventId: e.id, eventOrderId: orderId, storedOrderId: byReference.paypal_order_id,
    });
    await env.DB.prepare(
      "UPDATE learning_purchases SET status = 'review', note = 'paypal_order_id_mismatch', updated_at = ? WHERE id = ? AND paypal_order_id = ? AND status IN ('pending','approved','completed') AND (reconciliation_token IS NULL OR reconciliation_until IS NULL OR reconciliation_until <= ?)",
    ).bind(nowSec(), byReference.id, byReference.paypal_order_id, nowSec()).run();
    return null;
  }

  if (!byReference.paypal_order_id &&
      (byReference.status === "pending" || (byReference.status === "review" && ["create_outcome_unknown", "create_outcome_expired_manual_review"].includes(byReference.note ?? "")))) {
    await env.DB.prepare(
      `UPDATE learning_purchases
          SET paypal_order_id = ?1,
              status = CASE WHEN status = 'review' AND note IN ('create_outcome_unknown','create_outcome_expired_manual_review') THEN 'pending' ELSE status END,
              note = CASE WHEN note IN ('create_outcome_unknown','create_outcome_expired_manual_review') THEN NULL ELSE note END,
              updated_at = ?2
        WHERE id = ?3 AND paypal_order_id IS NULL
          AND (status = 'pending' OR (status = 'review' AND note IN ('create_outcome_unknown','create_outcome_expired_manual_review')))`,
    ).bind(orderId, nowSec(), byReference.id).run();
    const linked = await getPurchase(env, byReference.id);
    return linked?.paypal_order_id === orderId ? linked : null;
  }

  return byReference;
}

export const premiumWebhookHook: PremiumWebhookHook = {
  async owns(env, event) {
    if (eventCustomId(event)?.startsWith("BZP-")) return true;
    const orderId = eventOrderId(event);
    if (!orderId) return false;
    return Boolean(await env.DB.prepare("SELECT 1 AS x FROM learning_purchases WHERE paypal_order_id = ?").bind(orderId).first());
  },
  async handle(env, cfg, event) {
    const now = nowSec();
    const claimToken = newRowId();
    const claimUntil = now + 120;
    const ins = await env.DB.prepare(
      "INSERT OR IGNORE INTO learning_premium_events (event_id, event_type, order_id, received_at, processing_token, processing_until) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(event.id, event.event_type, eventOrderId(event) ?? null, now, claimToken, claimUntil).run();

    if (ins.meta?.changes === 0) {
      // One conditional UPDATE elects a single worker. An unexpired claim is never
      // stolen; a crashed worker's claim becomes retryable after its short lease expires.
      const claimed = await env.DB.prepare(
        `UPDATE learning_premium_events
            SET processing_token = ?1, processing_until = ?2, attempts = attempts + 1
          WHERE event_id = ?3 AND processed_at IS NULL
            AND (processing_until IS NULL OR processing_until <= ?4)`,
      ).bind(claimToken, claimUntil, event.id, now).run();
      if (claimed.meta?.changes !== 1) {
        const prior = await env.DB.prepare(
          "SELECT processed_at FROM learning_premium_events WHERE event_id = ?",
        ).bind(event.id).first<{ processed_at: number | null }>();
        if (prior?.processed_at) return { handled: false, reason: "duplicate" };
        throw new HttpError(503, "webhook_processing", "This event is already being processed; PayPal should retry if needed.");
      }
    }

    try {
      let outcome: { handled: boolean; reason?: string };
      if (!HANDLED_TYPES.has(String(event.event_type))) outcome = { handled: false, reason: "ignored_event_type" };
      else {
        const p = await findPurchaseForEvent(env, event);
        if (!p) outcome = { handled: false, reason: "unknown_order" };
        else {
          const after = await reconcilePurchase(env, cfg, p.id, "system:paypal");
          // Paid but not activated: release the claim and let PayPal redeliver; cron also retries.
          if (after.activation_status === "failed") throw new HttpError(500, "activation_failed", "Payment verified but activation failed; will retry.");
          outcome = { handled: true };
        }
      }
      const completed = await env.DB.prepare(
        `UPDATE learning_premium_events
            SET processed_at = ?1, last_error = NULL, processing_token = NULL, processing_until = NULL
          WHERE event_id = ?2 AND processing_token = ?3 AND processed_at IS NULL`,
      ).bind(nowSec(), event.id, claimToken).run();
      if (completed.meta?.changes !== 1) {
        throw new HttpError(503, "webhook_claim_lost", "Webhook processing ownership changed; PayPal should retry.");
      }
      return outcome;
    } catch (e) {
      await env.DB.prepare(
        `UPDATE learning_premium_events
            SET last_error = ?1, processing_token = NULL, processing_until = NULL
          WHERE event_id = ?2 AND processing_token = ?3 AND processed_at IS NULL`,
      ).bind(String((e as Error)?.message ?? e).slice(0, 200), event.id, claimToken).run();
      throw e;
    }
  }
};

// ---------------------------------------------------------------------------
// Learner-facing verification (return page) and cron reconciliation
// ---------------------------------------------------------------------------
export interface PublicPurchase {
  reference: string; courseSlug: string; status: PurchaseRow["status"]; access: "active" | "pending" | "failed" | "none";
  amountCents: number; refundedCents: number; refundAmountKnown: boolean; currency: string; createdAt: number; message: string;
  learnerName: string; learnerRef: string; courseTitle: string;
  paypalOrderId: string | null; paypalCaptureId: string | null; paidAt: number | null;
}

export function publicPurchase(p: PurchaseRow, hasAccess: boolean, learner: Pick<Learner, "name" | "public_ref">): PublicPurchase {
  let message = "We are waiting for PayPal to confirm this payment.";
  let access: PublicPurchase["access"] = "pending";
  if (p.note === "refund_amount_unknown" || p.note === "payment_refunded_amount_unknown") {
    access = hasAccess ? "active" : "none";
    message = hasAccess
      ? "PayPal's refund details need a manual check. Your course access remains active while the payment is reviewed."
      : "PayPal confirmed a refund, but its amount could not be reconciled. Course access has been removed while Boztik reviews the payment.";
  } else if (p.status === "partially_refunded") {
    access = hasAccess ? "active" : "none";
    message = hasAccess
      ? "PayPal recorded a partial refund. Your course access remains active while the payment is reviewed. The receipt shows the refund information available to Boztik."
      : "PayPal recorded a partial refund before course access was activated. Access is not available while this payment is reviewed. Keep your reference and contact Boztik support.";
  } else if ((p.note === "create_outcome_unknown" || p.note === "create_outcome_expired_manual_review")) {
    access = hasAccess ? "active" : "none";
    message = hasAccess
      ? "Your course access is active, but we could not confirm whether this additional checkout was created. Do not try to pay again; contact support with this payment reference while we check it."
      : "We could not confirm whether PayPal created this checkout. Do not try to pay again; contact support with your payment reference while we check it."; 
  } else if (hasAccess) { access = "active"; message = "Payment confirmed. Your access is active."; }
  else if (p.status === "failed") { access = "failed"; message = "This payment did not go through. Nothing was charged. You can try again."; }
  else if (p.note === "payment_reversed") { access = "none"; message = "PayPal reversed this payment and course access was removed. Your earned certificate remains available; contact support if you believe this is incorrect."; }
  else if (p.note === "payment_reversed_amount_mismatch" || p.status === "review") { access = "none"; message = "This payment needs a manual check. Keep your payment reference and contact us."; }
  else if (p.status === "refunded") { access = "none"; message = "This payment was refunded and access was removed."; }
  else if (p.status === "completed" && p.activation_status === "failed") { access = "pending"; message = "Payment confirmed. Access is being set up and will appear shortly. Keep your payment reference."; }
  return {
    reference: p.reference, courseSlug: p.course_slug, courseTitle: getPremiumCourse(p.course_slug).title,
    status: p.status, access, amountCents: p.amount_cents, refundedCents: p.refunded_cents,
    refundAmountKnown: !["partial_refund_amount_unknown", "refund_amount_unknown", "payment_refunded_amount_unknown"].includes(p.note ?? ""), currency: p.currency, createdAt: p.created_at, message,
    learnerName: learner.name, learnerRef: learner.public_ref,
    paypalOrderId: p.paypal_order_id, paypalCaptureId: p.paypal_capture_id, paidAt: p.completed_at,
  };
}

export async function verifyPurchaseForLearner(env: Env, learner: Learner, ref: string): Promise<PublicPurchase> {
  const row = await getPurchaseByReference(env, ref);
  if (!row || row.learner_id !== learner.id) throw new HttpError(404, "purchase_not_found", "Purchase not found.");
  const cfg = premiumConfig(env);
  let p = row;
  if (cfg.enabled && p.paypal_order_id) {
    try { p = await reconcilePurchase(env, cfg, p.id, "system:return"); }
    catch (e) { if (!(e instanceof HttpError) || (e.status !== 502 && !(e.status === 503 && e.code === "purchase_reconciling"))) throw e; /* PayPal slow or another worker owns the lease: report the stored state */ }
  }
  return publicPurchase(p, await hasActiveEntitlement(env, learner.id, p.course_slug), learner);
}

const RECHECK_AFTER_SEC = 5 * 60;

/** Cron: re-verify order-backed purchases, retry activation, and quarantine orphaned create attempts. */
export async function reconcileOutstandingPurchases(env: Env, limit = 10): Promise<{ checked: number; heldForReview: number }> {
  const cfg = premiumConfig(env);
  if (!cfg.enabled) return { checked: 0, heldForReview: 0 };
  const now = nowSec();
  const held = await env.DB.prepare(
    "UPDATE learning_purchases SET status = 'review', note = CASE WHEN created_at < ?2 THEN 'create_outcome_expired_manual_review' ELSE 'create_outcome_unknown' END, updated_at = ?1 WHERE status = 'pending' AND paypal_order_id IS NULL AND created_at < ?3",
  ).bind(now, now - PAYPAL_CREATE_RETRY_WINDOW_SEC, now - 3600).run();
  const rows = await env.DB.prepare(
    `SELECT id FROM learning_purchases
      WHERE paypal_order_id IS NOT NULL AND COALESCE(last_checked_at, 0) < ?1
        AND ((status IN ('pending','approved') AND created_at < ?2)
          OR (status = 'completed' AND activation_status IN ('none','failed')))
      ORDER BY COALESCE(last_checked_at, 0) LIMIT ?3`,
  ).bind(now - RECHECK_AFTER_SEC, now - RECHECK_AFTER_SEC, limit).all<{ id: string }>();
  let checked = 0;
  for (const r of rows.results ?? []) {
    try { await reconcilePurchase(env, cfg, r.id, "system:reconcile"); checked++; }
    catch (e) { console.error("premium reconcile failed", String((e as Error)?.message ?? e).slice(0, 120)); }
  }
  return { checked, heldForReview: held.meta?.changes ?? 0 };
}
