import type { Env } from "../types";
import { HttpError } from "../types";
import { getSpotlightProduct, type SpotlightProductCode } from "./catalogue";
import { getSpotlightPaypalConfig } from "./config";
import { paypalFetch, spotlightAccessToken } from "./paypal-transport";

const OPEN_STATUSES = "('pending','approved')";

export function centsToValue(cents: number): string {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

export function newSpotlightReference(id: string): string {
  const clean = id.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12).padEnd(12, "X");
  return `BZS-${clean.slice(0, 4)}-${clean.slice(4, 8)}-${clean.slice(8, 12)}`;
}

export async function createSpotlightCheckout(env: Env, profileId: string, productCode: unknown, now = Math.floor(Date.now() / 1000)): Promise<{ purchaseId: string; approveUrl: string; reference: string }> {
  if (!/^[a-f0-9]{20}$/i.test(profileId)) throw new HttpError(404, "profile_not_found", "Profile not found.");
  const product = getSpotlightProduct(productCode);
  const cfg = getSpotlightPaypalConfig(env);
  if (!cfg.enabled) throw new HttpError(503, "payments_disabled", "Spotlight payments are not enabled.");
  const profile = await env.DB.prepare("SELECT id,display_name,status,application_status,suspended,listing_expires_at FROM spotlight_profiles WHERE id=?")
    .bind(profileId).first<{ id: string; display_name: string; status: string; application_status: string; suspended?: number; listing_expires_at: number | null }>();
  if (!profile || profile.status !== "published" || profile.application_status !== "published" || profile.suspended === 1 || (profile.listing_expires_at != null && profile.listing_expires_at <= now)) {
    throw new HttpError(409, "profile_not_eligible", "This profile is not eligible for paid Spotlight.");
  }
  const live = await env.DB.prepare("SELECT id FROM spotlight_memberships WHERE profile_id=? AND state IN ('awaiting_review','active')")
    .bind(profileId).first();
  if (live) throw new HttpError(409, "membership_already_live", "This profile already has a live Spotlight membership.");
  const open = await env.DB.prepare(`SELECT id,reference FROM spotlight_purchases WHERE profile_id=? AND status IN ${OPEN_STATUSES}`)
    .bind(profileId).first<{ id: string; reference: string }>();
  if (open) throw new HttpError(409, "checkout_already_open", "A Spotlight checkout is already awaiting payment.", { purchaseId: open.id });

  const id = crypto.randomUUID();
  const reference = newSpotlightReference(id);
  await env.DB.prepare(
    `INSERT INTO spotlight_purchases
      (id,reference,profile_id,profile_name,product,amount_cents,currency,paypal_env,status,created_at,updated_at,checkout_create_origin)
     VALUES (?,?,?,?,?,?, 'USD', ?, 'pending', ?, ?, ?)`,
  ).bind(id, reference, profileId, profile.display_name, product.code, product.priceCents, cfg.env, now, now, `bzs-create-${id}`).run();

  const createToken = crypto.randomUUID();
  await env.DB.prepare(
    "UPDATE spotlight_purchases SET checkout_create_token=?,checkout_create_until=?,updated_at=? WHERE id=?",
  ).bind(createToken, now + 360, now, id).run();
  const token = await spotlightAccessToken(env, cfg);
  const res = await paypalFetch(`${cfg.base}/v2/checkout/orders`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "PayPal-Request-Id": `bzs-create-${id}` },
    body: JSON.stringify({
      intent: "CAPTURE",
      purchase_units: [{
        reference_id: id,
        custom_id: reference,
        invoice_id: reference,
        description: `${product.name} — 30-day one-time membership`,
        amount: { currency_code: "USD", value: centsToValue(product.priceCents) },
      }],
      payment_source: { paypal: { experience_context: {
        brand_name: "Boztik Spotlight", user_action: "PAY_NOW", shipping_preference: "NO_SHIPPING", landing_page: "LOGIN",
        return_url: `https://www.boztik.com/spotlight/payment.html?p=${encodeURIComponent(id)}`,
        cancel_url: `https://www.boztik.com/spotlight/payment.html?p=${encodeURIComponent(id)}&cancelled=1`,
      } } },
    }),
  });
  if (!res.ok) {
    await env.DB.prepare("UPDATE spotlight_purchases SET status='pending',note='create_outcome_unknown',checkout_create_token=NULL,checkout_create_until=NULL,updated_at=? WHERE id=?").bind(now, id).run();
    throw new HttpError(502, "paypal_unavailable", "PayPal could not start this checkout. No membership was activated.");
  }
  const order = await res.json() as { id?: string; links?: { rel?: string; href?: string }[] };
  const approve = order.links?.find(l => l.rel === "payer-action" || l.rel === "approve")?.href ?? "";
  let approveHost = "";
  try { approveHost = new URL(approve).hostname; } catch {}
  if (!order.id || !approve || !["www.paypal.com", "www.sandbox.paypal.com"].includes(approveHost)) {
    await env.DB.prepare("UPDATE spotlight_purchases SET status='review',note='create_response_unknown',checkout_create_token=NULL,checkout_create_until=NULL,updated_at=? WHERE id=?").bind(now, id).run();
    throw new HttpError(502, "paypal_unavailable", "PayPal returned an unexpected checkout response.");
  }
  await env.DB.prepare("UPDATE spotlight_purchases SET paypal_order_id=?,status='approved',checkout_create_token=NULL,checkout_create_until=NULL,updated_at=? WHERE id=?").bind(order.id, now, id).run();
  return { purchaseId: id, approveUrl: approve, reference };
}
