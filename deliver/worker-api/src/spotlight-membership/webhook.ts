import type { Env } from "../types";
import { HttpError } from "../types";
import { getSpotlightPaypalConfig } from "./config";
import { spotlightVerifySignature } from "./paypal-transport";
import { reconcileSpotlightPurchase, parsePayPalAmount } from "./reconcile";

interface SpotlightWebhookEvent {
  id?: string;
  event_type?: string;
  resource?: {
    id?: string;
    custom_id?: string;
    invoice_id?: string;
    status?: string;
    amount?: { value?: string; currency_code?: string };
    seller_payable_breakdown?: { total_refunded_amount?: { value?: string; currency_code?: string } };
    supplementary_data?: { related_ids?: { order_id?: string } };
  };
}

export async function handleSpotlightPaypalWebhook(env: Env, request: Request): Promise<{ handled: boolean; reason?: string }> {
  const cfg = getSpotlightPaypalConfig(env);
  if (!env.PAYPAL_CLIENT_ID || !env.PAYPAL_CLIENT_SECRET || !env.PAYPAL_WEBHOOK_ID) {
    throw new HttpError(503, "paypal_webhook_unavailable", "PayPal webhook verification is not configured.");
  }
  const raw = await request.text();
  if (raw.length > 256 * 1024) throw new HttpError(413, "body_too_large", "Request body is too large.");
  let event: SpotlightWebhookEvent;
  try { event = JSON.parse(raw) as SpotlightWebhookEvent; } catch { throw new HttpError(400, "invalid_json", "Invalid JSON."); }
  if (!event.id || !event.event_type) throw new HttpError(400, "invalid_event", "Invalid event.");
  if (!(await spotlightVerifySignature(env, cfg, request, raw))) throw new HttpError(401, "invalid_signature", "Signature verification failed.");

  const now = Math.floor(Date.now() / 1000);
  const claim = await env.DB.prepare(
    "INSERT OR IGNORE INTO spotlight_paypal_events(event_id,event_type,order_id,received_at,attempts,processing_token,processing_until) VALUES(?,?,?,?,1,?,?)",
  ).bind(event.id, event.event_type, event.resource?.supplementary_data?.related_ids?.order_id ?? event.resource?.id ?? null, now, crypto.randomUUID(), now + 300).run();
  if ((claim.meta.changes || 0) === 0) return { handled: false, reason: "duplicate_event" };

  const reference = event.resource?.custom_id ?? event.resource?.invoice_id;
  let purchase = null as any;
  if (typeof reference === "string" && reference.startsWith("BZS-")) {
    purchase = await env.DB.prepare("SELECT id,paypal_order_id,status,amount_cents,currency,product FROM spotlight_purchases WHERE reference=?")
      .bind(reference).first<any>();
  }
  if (!purchase && event.resource?.supplementary_data?.related_ids?.order_id) {
    purchase = await env.DB.prepare("SELECT id,paypal_order_id,status,amount_cents,currency,product FROM spotlight_purchases WHERE paypal_order_id=?")
      .bind(event.resource.supplementary_data.related_ids.order_id).first<any>();
  }
  if (!purchase) {
    await env.DB.prepare("UPDATE spotlight_paypal_events SET processed_at=?,last_error='unknown_purchase' WHERE event_id=?").bind(now, event.id).run();
    return { handled: false, reason: "unknown_purchase" };
  }

  const type = event.event_type;
  if (type === "PAYMENT.CAPTURE.COMPLETED" || type === "CHECKOUT.ORDER.APPROVED") {
    await reconcileSpotlightPurchase(env, purchase.id, now);
  } else if (type.includes("REFUND")) {
    const amount = parsePayPalAmount(event.resource?.amount?.value) ?? parsePayPalAmount(event.resource?.seller_payable_breakdown?.total_refunded_amount?.value);
    if (amount != null) {
      const refunded = Math.min(purchase.amount_cents, amount);
      await env.DB.prepare("UPDATE spotlight_purchases SET refunded_cents=?,status=?,refunded_at=?,updated_at=? WHERE id=?")
        .bind(refunded, refunded >= purchase.amount_cents ? "refunded" : "partially_refunded", now, now, purchase.id).run();
    }
  } else if (type.includes("REVERSAL") || type.includes("CHARGEBACK")) {
    const amount = parsePayPalAmount(event.resource?.amount?.value) ?? purchase.amount_cents;
    await env.DB.prepare("UPDATE spotlight_purchases SET reversed_cents=?,status='reversed',reversed_at=?,updated_at=? WHERE id=?")
      .bind(Math.min(purchase.amount_cents, amount), now, now, purchase.id).run();
  }
  await env.DB.prepare("UPDATE spotlight_paypal_events SET processed_at=?,processing_token=NULL,processing_until=NULL,last_error=NULL WHERE event_id=?")
    .bind(now, event.id).run();
  return { handled: true };
}
