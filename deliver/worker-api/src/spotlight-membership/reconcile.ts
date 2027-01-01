import type { Env } from "../types";
import { HttpError } from "../types";
import { getSpotlightProduct } from "./catalogue";
import { getSpotlightPaypalConfig } from "./config";
import { paypalFetch, spotlightAccessToken } from "./paypal-transport";
import { issueReceipt } from "./receipts";

export function parsePayPalAmount(value: unknown): number | null {
  if (typeof value !== "string" || !/^\d+\.\d{2}$/.test(value)) return null;
  const [whole, cents] = value.split(".");
  return Number(whole) * 100 + Number(cents);
}

export async function reconcileSpotlightPurchase(env: Env, purchaseId: string, now = Math.floor(Date.now() / 1000)): Promise<{ status: string }> {
  const purchase = await env.DB.prepare("SELECT * FROM spotlight_purchases WHERE id=?").bind(purchaseId).first<any>();
  if (!purchase) throw new HttpError(404, "purchase_not_found", "Purchase not found.");
  if (purchase.status === "completed" || purchase.status === "refunded" || purchase.status === "partially_refunded" || purchase.status === "reversed") {
    return { status: purchase.status };
  }
  const leaseUntil = now + 300;
  const token = crypto.randomUUID();
  const claimed = await env.DB.prepare(
    "UPDATE spotlight_purchases SET reconciliation_token=?,reconciliation_until=?,last_checked_at=?,updated_at=? WHERE id=? AND (reconciliation_until IS NULL OR reconciliation_until<=?)",
  ).bind(token, leaseUntil, now, now, purchaseId, now).run();
  if (!claimed.meta.changes) return { status: "reconciliation_in_progress" };

  if (!purchase.paypal_order_id) {
    await env.DB.prepare("UPDATE spotlight_purchases SET status='review',note='missing_order_id',reconciliation_token=NULL,reconciliation_until=NULL,updated_at=? WHERE id=?").bind(now, purchaseId).run();
    return { status: "review" };
  }
  const cfg = getSpotlightPaypalConfig(env);
  if (!env.PAYPAL_CLIENT_ID || !env.PAYPAL_CLIENT_SECRET) {
    await env.DB.prepare("UPDATE spotlight_purchases SET reconciliation_token=NULL,reconciliation_until=NULL,updated_at=? WHERE id=?").bind(now, purchaseId).run();
    throw new HttpError(503, "paypal_unavailable", "Payment verification is temporarily unavailable.");
  }
  const access = await spotlightAccessToken(env, cfg);
  const orderRes = await paypalFetch(`${cfg.base}/v2/checkout/orders/${encodeURIComponent(purchase.paypal_order_id)}`, {
    method: "GET", headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" },
  });
  if (!orderRes.ok) {
    await env.DB.prepare("UPDATE spotlight_purchases SET reconciliation_token=NULL,reconciliation_until=NULL,updated_at=? WHERE id=?").bind(now, purchaseId).run();
    throw new HttpError(502, "paypal_unavailable", "PayPal could not be contacted.");
  }
  const order = await orderRes.json() as any;
  if (order.status === "APPROVED") {
    const captureRes = await paypalFetch(`${cfg.base}/v2/checkout/orders/${encodeURIComponent(purchase.paypal_order_id)}/capture`, {
      method: "POST",
      headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json", "PayPal-Request-Id": `bzs-capture-${purchaseId}` },
      body: "{}",
    });
    if (!captureRes.ok) {
      await env.DB.prepare("UPDATE spotlight_purchases SET reconciliation_token=NULL,reconciliation_until=NULL,updated_at=? WHERE id=?").bind(now, purchaseId).run();
      throw new HttpError(502, "paypal_unavailable", "PayPal capture could not be completed.");
    }
    const captured = await captureRes.json() as any;
    const capture = captured.purchase_units?.[0]?.payments?.captures?.find((c: any) => c.status === "COMPLETED");
    const customId = captured.purchase_units?.[0]?.custom_id ?? order.purchase_units?.[0]?.custom_id;
    const amount = capture ? parsePayPalAmount(capture.amount?.value) : null;
    const currency = capture?.amount?.currency_code;
    const product = getSpotlightProduct(purchase.product);
    if (!capture || customId !== purchase.reference || currency !== "USD" || amount !== product.priceCents || amount !== purchase.amount_cents) {
      await env.DB.prepare("UPDATE spotlight_purchases SET status='review',note='capture_verification_failed',reconciliation_token=NULL,reconciliation_until=NULL,updated_at=? WHERE id=?").bind(now, purchaseId).run();
      return { status: "review" };
    }
    const live = await env.DB.prepare("SELECT id FROM spotlight_memberships WHERE profile_id=? AND state IN ('awaiting_review','active')")
      .bind(purchase.profile_id).first();
    if (live) {
      await env.DB.prepare("UPDATE spotlight_purchases SET status='review',note='duplicate_payment',paypal_capture_id=?,completed_at=?,reconciliation_token=NULL,reconciliation_until=NULL,updated_at=? WHERE id=?")
        .bind(capture.id, now, now, purchaseId).run();
      return { status: "review" };
    }
    await env.DB.batch([
      env.DB.prepare("UPDATE spotlight_purchases SET status='completed',paypal_capture_id=?,completed_at=?,reconciliation_token=NULL,reconciliation_until=NULL,updated_at=? WHERE id=? AND reconciliation_token=?")
        .bind(capture.id, now, now, purchaseId, token),
      env.DB.prepare("INSERT INTO spotlight_memberships(id,profile_id,purchase_id,tier,state,term_days,activated_at,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
        .bind(crypto.randomUUID(), purchase.profile_id, purchaseId, product.tier, "awaiting_review", 30, null, null, now, now),
      env.DB.prepare("INSERT INTO spotlight_membership_events(at,profile_id,membership_id,purchase_id,actor,action,reason) SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM spotlight_membership_events WHERE purchase_id=? AND action='created')")
        .bind(now, purchase.profile_id, null, purchaseId, "system:paypal", "created", "verified capture awaiting admin review", purchaseId),
    ]);
    await issueReceipt(env, purchaseId, now);
    return { status: "completed" };
  }
  await env.DB.prepare("UPDATE spotlight_purchases SET status='approved',reconciliation_token=NULL,reconciliation_until=NULL,updated_at=? WHERE id=?").bind(now, purchaseId).run();
  return { status: "approved" };
}
