import type { Env } from "../types";
import { HttpError } from "../types";
import { getSpotlightProduct } from "./catalogue";
import { getSpotlightPaypalConfig } from "./config";
import { paypalFetch, spotlightAccessToken } from "./paypal-transport";
import { issueReceipt } from "./receipts";

interface Money {
  value?: string;
  currency_code?: string;
}

interface PaypalCapture {
  id?: string;
  status?: string;
  amount?: Money;
}

interface PaypalPurchaseUnit {
  reference_id?: string;
  custom_id?: string;
  invoice_id?: string;
  amount?: Money;
  payments?: { captures?: PaypalCapture[] };
}

interface PaypalOrder {
  id?: string;
  status?: string;
  purchase_units?: PaypalPurchaseUnit[];
}

interface PurchaseRow {
  id: string;
  reference: string;
  profile_id: string;
  product: string;
  amount_cents: number;
  currency: string;
  paypal_order_id: string | null;
  paypal_capture_id: string | null;
  paypal_env: string;
  status: string;
  completed_at: number | null;
  note: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPaypalUnit(value: unknown): value is PaypalPurchaseUnit {
  return isRecord(value);
}

function isPaypalOrder(value: unknown): value is PaypalOrder & {
  id: string;
  status: string;
  purchase_units: PaypalPurchaseUnit[];
} {
  return isRecord(value) && typeof value.id === "string" && typeof value.status === "string" &&
    Array.isArray(value.purchase_units) && value.purchase_units.every(isPaypalUnit);
}

function capturesFor(unit: PaypalPurchaseUnit): PaypalCapture[] | null {
  if (unit.payments == null) return [];
  if (!isRecord(unit.payments)) return null;
  const captures: unknown = unit.payments.captures;
  if (captures == null) return [];
  return Array.isArray(captures) && captures.every(isRecord) ? captures as PaypalCapture[] : null;
}

export function parsePayPalAmount(value: unknown): number | null {
  if (typeof value !== "string" || !/^\d+\.\d{2}$/.test(value)) return null;
  const [whole, cents] = value.split(".");
  const amount = Number(whole) * 100 + Number(cents);
  return Number.isSafeInteger(amount) ? amount : null;
}

function amountMatches(money: Money | undefined, expectedCents: number, expectedCurrency: string): boolean {
  return money?.currency_code === expectedCurrency && parsePayPalAmount(money.value) === expectedCents;
}

async function releaseLease(env: Env, purchaseId: string, token: string, now: number): Promise<void> {
  await env.DB.prepare(
    "UPDATE spotlight_purchases SET reconciliation_token=NULL,reconciliation_until=NULL,updated_at=? WHERE id=? AND reconciliation_token=?",
  ).bind(now, purchaseId, token).run();
}

async function holdForReview(env: Env, purchaseId: string, token: string, note: string, now: number): Promise<{ status: string }> {
  const result = await env.DB.prepare(
    "UPDATE spotlight_purchases SET status='review',note=?,reconciliation_token=NULL,reconciliation_until=NULL,updated_at=? WHERE id=? AND status IN ('pending','approved') AND reconciliation_token=? AND reconciliation_until>?",
  ).bind(note, now, purchaseId, token, now).run();
  if ((result.meta.changes || 0) === 1) return { status: "review" };
  const fresh = await env.DB.prepare("SELECT status FROM spotlight_purchases WHERE id=?").bind(purchaseId).first<{ status: string }>();
  return { status: fresh?.status ?? "not_found" };
}

async function recordVerifiedCapture(
  env: Env,
  purchase: PurchaseRow,
  captureId: string,
  token: string,
  now: number,
): Promise<string> {
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE spotlight_purchases SET status='completed',paypal_capture_id=?,completed_at=?,note=NULL,updated_at=? WHERE id=? AND status IN ('pending','approved') AND reconciliation_token=? AND reconciliation_until>?",
    ).bind(captureId, now, now, purchase.id, token, now),
    env.DB.prepare(
      `INSERT INTO spotlight_memberships(id,profile_id,purchase_id,tier,state,term_days,activated_at,expires_at,created_at,updated_at)
       SELECT ?,p.profile_id,p.id,?, 'awaiting_review', ?, NULL, NULL, ?, ?
         FROM spotlight_purchases p
        WHERE p.id=? AND p.status='completed' AND p.paypal_capture_id=? AND p.reconciliation_token=? AND p.reconciliation_until>?
          AND NOT EXISTS (SELECT 1 FROM spotlight_memberships m WHERE m.profile_id=p.profile_id AND m.state IN ('awaiting_review','active'))`,
    ).bind(crypto.randomUUID(), getSpotlightProduct(purchase.product).tier, getSpotlightProduct(purchase.product).termDays, now, now, purchase.id, captureId, token, now),
    env.DB.prepare(
      `INSERT INTO spotlight_membership_events(at,profile_id,membership_id,purchase_id,actor,action,reason)
       SELECT ?,p.profile_id,m.id,p.id,'system:paypal','created','verified capture awaiting admin review'
         FROM spotlight_purchases p JOIN spotlight_memberships m ON m.purchase_id=p.id
        WHERE p.id=? AND p.paypal_capture_id=? AND p.reconciliation_token=? AND NOT EXISTS
          (SELECT 1 FROM spotlight_membership_events e WHERE e.purchase_id=p.id AND e.action='created')`,
    ).bind(now, purchase.id, captureId, token),
    env.DB.prepare(
      `UPDATE spotlight_purchases SET status='review',note='duplicate_payment'
        WHERE id=? AND status='completed' AND paypal_capture_id=? AND reconciliation_token=? AND reconciliation_until>?
          AND NOT EXISTS (SELECT 1 FROM spotlight_memberships WHERE purchase_id=?)`,
    ).bind(purchase.id, captureId, token, now, purchase.id),
    env.DB.prepare(
      `INSERT INTO spotlight_membership_events(at,profile_id,membership_id,purchase_id,actor,action,reason)
       SELECT ?,profile_id,NULL,id,'system:paypal','duplicate_payment','verified payment held for manual refund review'
         FROM spotlight_purchases WHERE id=? AND status='review' AND note='duplicate_payment' AND paypal_capture_id=? AND reconciliation_token=?
           AND NOT EXISTS (SELECT 1 FROM spotlight_membership_events e WHERE e.purchase_id=spotlight_purchases.id AND e.action='duplicate_payment')`,
    ).bind(now, purchase.id, captureId, token),
    env.DB.prepare(
      "UPDATE spotlight_purchases SET reconciliation_token=NULL,reconciliation_until=NULL,updated_at=? WHERE id=? AND reconciliation_token=? AND reconciliation_until>?",
    ).bind(now, purchase.id, token, now),
  ]);
  const fresh = await env.DB.prepare("SELECT status,completed_at,paypal_capture_id FROM spotlight_purchases WHERE id=?")
    .bind(purchase.id).first<{ status: string; completed_at: number | null; paypal_capture_id: string | null }>();
  if (fresh?.paypal_capture_id === captureId && fresh.completed_at != null && (fresh.status === "completed" || fresh.status === "review")) {
    await issueReceipt(env, purchase.id, now);
  }
  return fresh?.status ?? "not_found";
}

export async function reconcileSpotlightPurchase(
  env: Env,
  purchaseId: string,
  now = Math.floor(Date.now() / 1000),
  clock: () => number = () => Math.floor(Date.now() / 1000),
): Promise<{ status: string }> {
  const purchase = await env.DB.prepare("SELECT * FROM spotlight_purchases WHERE id=?").bind(purchaseId).first<PurchaseRow>();
  if (!purchase) throw new HttpError(404, "purchase_not_found", "Purchase not found.");
  if (purchase.status === "completed" || (purchase.status === "review" && purchase.note === "duplicate_payment")) {
    if (purchase.completed_at != null && purchase.paypal_capture_id) await issueReceipt(env, purchaseId, now);
    return { status: purchase.status };
  }
  if (["refunded", "partially_refunded", "reversed", "failed", "abandoned", "review"].includes(purchase.status)) {
    return { status: purchase.status };
  }

  const token = crypto.randomUUID();
  const claimed = await env.DB.prepare(
    "UPDATE spotlight_purchases SET reconciliation_token=?,reconciliation_until=?,last_checked_at=?,updated_at=? WHERE id=? AND status IN ('pending','approved') AND (reconciliation_until IS NULL OR reconciliation_until<=?)",
  ).bind(token, now + 300, now, now, purchaseId, now).run();
  if ((claimed.meta.changes || 0) !== 1) return { status: "reconciliation_in_progress" };

  if (!purchase.paypal_order_id) return holdForReview(env, purchaseId, token, "missing_order_id", clock());
  const cfg = getSpotlightPaypalConfig(env);
  if (purchase.paypal_env && purchase.paypal_env !== cfg.env) {
    return holdForReview(env, purchaseId, token, "paypal_env_mismatch", clock());
  }
  if (!env.PAYPAL_CLIENT_ID || !env.PAYPAL_CLIENT_SECRET) {
    await releaseLease(env, purchaseId, token, now);
    throw new HttpError(503, "paypal_unavailable", "Payment verification is temporarily unavailable.");
  }

  let orderResponse: Response;
  try {
    const access = await spotlightAccessToken(env, cfg);
    orderResponse = await paypalFetch(`${cfg.base}/v2/checkout/orders/${encodeURIComponent(purchase.paypal_order_id)}`, {
      method: "GET", headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" },
    });
  } catch (error) {
    await releaseLease(env, purchaseId, token, now);
    throw error;
  }
  if (!orderResponse.ok) {
    await releaseLease(env, purchaseId, token, now);
    throw new HttpError(502, "paypal_unavailable", "PayPal could not be contacted.");
  }
  let orderValue: unknown;
  try { orderValue = await orderResponse.json(); }
  catch {
    await releaseLease(env, purchaseId, token, clock());
    throw new HttpError(502, "paypal_unavailable", "PayPal returned an unreadable order response; reconciliation will retry.");
  }
  if (!isPaypalOrder(orderValue)) {
    await releaseLease(env, purchaseId, token, clock());
    throw new HttpError(502, "paypal_unavailable", "PayPal returned an unexpected order response; reconciliation will retry.");
  }
  const order = orderValue;

  const product = getSpotlightProduct(purchase.product);
  const units = order.purchase_units;
  if (
    order.id !== purchase.paypal_order_id || units.length !== 1 || !isPaypalUnit(units[0]) ||
    units[0].reference_id !== purchase.id || units[0].custom_id !== purchase.reference || units[0].invoice_id !== purchase.reference ||
    !amountMatches(units[0]?.amount, product.priceCents, product.currency) ||
    purchase.amount_cents !== product.priceCents || purchase.currency !== product.currency
  ) {
    return holdForReview(env, purchaseId, token, "order_verification_failed", clock());
  }

  let captures = capturesFor(units[0]);
  if (captures === null) {
    await releaseLease(env, purchaseId, token, clock());
    throw new HttpError(502, "paypal_unavailable", "PayPal returned malformed capture details; reconciliation will retry.");
  }
  if (order.status === "APPROVED") {
    let captureResponse: Response;
    try {
      const access = await spotlightAccessToken(env, cfg);
      captureResponse = await paypalFetch(`${cfg.base}/v2/checkout/orders/${encodeURIComponent(purchase.paypal_order_id)}/capture`, {
        method: "POST",
        headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json", "PayPal-Request-Id": `bzs-capture-${purchase.id}` },
        body: "{}",
      });
    } catch (error) {
      await releaseLease(env, purchaseId, token, now);
      throw error;
    }
    if (!captureResponse.ok) {
      await releaseLease(env, purchaseId, token, now);
      throw new HttpError(502, "paypal_unavailable", "PayPal capture could not be confirmed. The same payment will be safely retried.");
    }
    let capturedValue: unknown;
    try { capturedValue = await captureResponse.json(); }
    catch { await releaseLease(env, purchaseId, token, now); throw new HttpError(502, "paypal_unavailable", "PayPal capture response could not be read; reconciliation will retry."); }
    if (!isPaypalOrder(capturedValue)) {
      await releaseLease(env, purchaseId, token, clock());
      throw new HttpError(502, "paypal_unavailable", "PayPal returned malformed capture details; reconciliation will retry.");
    }
    const captured = capturedValue;
    if (captured.purchase_units.length !== 1) {
      return holdForReview(env, purchaseId, token, "capture_order_mismatch", clock());
    }
    if (captured.id !== purchase.paypal_order_id) {
      return holdForReview(env, purchaseId, token, "capture_order_mismatch", clock());
    }
    const capturedUnit = captured.purchase_units[0]!;
    if (
      capturedUnit.reference_id !== purchase.id || capturedUnit.custom_id !== purchase.reference || capturedUnit.invoice_id !== purchase.reference ||
      !amountMatches(capturedUnit.amount, product.priceCents, product.currency)
    ) return holdForReview(env, purchaseId, token, "capture_reference_or_amount_mismatch", clock());
    const capturedList = capturesFor(capturedUnit);
    if (capturedList === null) {
      await releaseLease(env, purchaseId, token, clock());
      throw new HttpError(502, "paypal_unavailable", "PayPal returned malformed capture details; reconciliation will retry.");
    }
    captures = capturedList;
  } else if (order.status === "VOIDED") {
    const voidTime = clock();
    if (voidTime >= now + 300) return holdForReview(env, purchaseId, token, "reconciliation_lease_expired", voidTime);
    const failed = await env.DB.prepare(
      "UPDATE spotlight_purchases SET status='failed',note='paypal_order_voided',reconciliation_token=NULL,reconciliation_until=NULL,updated_at=? WHERE id=? AND status IN ('pending','approved') AND reconciliation_token=? AND reconciliation_until>?",
    ).bind(voidTime, purchaseId, token, voidTime).run();
    return { status: (failed.meta.changes || 0) === 1 ? "failed" : "reconciliation_lease_lost" };
  } else if (order.status === "CREATED" || order.status === "SAVED" || order.status === "PAYER_ACTION_REQUIRED") {
    if (clock() >= now + 300) return holdForReview(env, purchaseId, token, "reconciliation_lease_expired", clock());
    const result = await env.DB.prepare(
      "UPDATE spotlight_purchases SET status='approved',reconciliation_token=NULL,reconciliation_until=NULL,updated_at=? WHERE id=? AND status IN ('pending','approved') AND reconciliation_token=? AND reconciliation_until>?",
    ).bind(now, purchaseId, token, clock()).run();
    if ((result.meta.changes || 0) !== 1) return { status: "reconciliation_lease_lost" };
    return { status: "approved" };
  } else if (order.status !== "COMPLETED") {
    return holdForReview(env, purchaseId, token, "unknown_order_status", clock());
  }

  const completed = captures.filter(capture => capture.status === "COMPLETED");
  const completedCapture = completed[0];
  if (completed.length !== 1 || !completedCapture || typeof completedCapture.id !== "string" || !completedCapture.id ||
      (purchase.paypal_capture_id && purchase.paypal_capture_id !== completedCapture.id)) {
    return holdForReview(env, purchaseId, token, "capture_verification_failed", clock());
  }
  const capture = completedCapture;
  if (!amountMatches(capture.amount, product.priceCents, product.currency)) {
    return holdForReview(env, purchaseId, token, "capture_verification_failed", clock());
  }
  const captureId = capture.id;
  if (typeof captureId !== "string") return holdForReview(env, purchaseId, token, "capture_verification_failed", clock());
  const commitTime = clock();
  if (commitTime >= now + 300) return holdForReview(env, purchaseId, token, "reconciliation_lease_expired", commitTime);
  return { status: await recordVerifiedCapture(env, purchase, captureId, token, commitTime) };
}
