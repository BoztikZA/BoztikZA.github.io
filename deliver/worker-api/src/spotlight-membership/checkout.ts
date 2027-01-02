import type { Env } from "../types";
import { HttpError } from "../types";
import { getSpotlightProduct } from "./catalogue";
import { getSpotlightPaypalConfig } from "./config";
import { paypalFetch, spotlightAccessToken } from "./paypal-transport";

const OPEN_STATUSES = "('pending','approved','review')";
const PAYPAL_IDEMPOTENCY_WINDOW = 6 * 60 * 60;

export function centsToValue(cents: number): string {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

export function newSpotlightReference(id: string): string {
  const clean = id.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12).padEnd(12, "X");
  return `BZS-${clean.slice(0, 4)}-${clean.slice(4, 8)}-${clean.slice(8, 12)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface OpenPurchase {
  id: string;
  reference: string;
  product: string;
  status: string;
  paypal_order_id: string | null;
  checkout_create_token: string | null;
  checkout_create_until: number | null;
  checkout_create_origin: string | null;
  created_at: number;
}

async function releaseCreateLease(env: Env, id: string, token: string, now: number, note: string): Promise<void> {
  await env.DB.prepare(
    "UPDATE spotlight_purchases SET note=?,checkout_create_token=NULL,checkout_create_until=NULL,updated_at=? WHERE id=? AND checkout_create_token=?",
  ).bind(note, now, id, token).run();
}

export async function createSpotlightCheckout(env: Env, profileId: string, productCode: unknown, now = Math.floor(Date.now() / 1000)): Promise<{ purchaseId: string; approveUrl: string; reference: string }> {
  if (!/^[a-f0-9]{20}$/i.test(profileId)) throw new HttpError(404, "profile_not_found", "Profile not found.");
  const requestedProduct = getSpotlightProduct(productCode);
  const cfg = getSpotlightPaypalConfig(env);
  if (!cfg.enabled) throw new HttpError(503, "payments_disabled", "Spotlight payments are not enabled.");
  const profile = await env.DB.prepare("SELECT id,display_name,status,application_status,listing_expires_at FROM spotlight_profiles WHERE id=?")
    .bind(profileId).first<{ id: string; display_name: string; status: string; application_status: string; listing_expires_at: number | null }>();
  if (!profile || profile.status !== "published" || profile.application_status !== "published" || (profile.listing_expires_at != null && profile.listing_expires_at <= now)) {
    throw new HttpError(409, "profile_not_eligible", "This profile is not eligible for paid Spotlight.");
  }
  const priorMembership = await env.DB.prepare(
    "SELECT id,purchase_id,state,expires_at FROM spotlight_memberships WHERE profile_id=? AND state IN ('awaiting_review','active')",
  ).bind(profileId).first<{ id: string; purchase_id: string; state: string; expires_at: number | null }>();
  if (priorMembership?.state === "active" && priorMembership.expires_at != null && priorMembership.expires_at <= now) {
    await env.DB.batch([
      env.DB.prepare("UPDATE spotlight_memberships SET state='expired',updated_at=? WHERE id=? AND state='active' AND expires_at<=?")
        .bind(now, priorMembership.id, now),
      env.DB.prepare(
        `INSERT INTO spotlight_membership_events(at,profile_id,membership_id,purchase_id,actor,action,reason)
         SELECT ?,?,?,?,'system:expiry','expire','30-day term elapsed'
          WHERE EXISTS (SELECT 1 FROM spotlight_memberships WHERE id=? AND state='expired' AND updated_at=?)
            AND NOT EXISTS (SELECT 1 FROM spotlight_membership_events WHERE membership_id=? AND action='expire')`,
      ).bind(now, profileId, priorMembership.id, priorMembership.purchase_id, priorMembership.id, now, priorMembership.id),
    ]);
  }
  const live = await env.DB.prepare("SELECT id FROM spotlight_memberships WHERE profile_id=? AND state IN ('awaiting_review','active')")
    .bind(profileId).first();
  if (live) throw new HttpError(409, "membership_already_live", "This profile already has a live Spotlight membership.");

  let purchase: OpenPurchase | null = await env.DB.prepare(
    `SELECT id,reference,product,status,paypal_order_id,checkout_create_token,checkout_create_until,checkout_create_origin,created_at
       FROM spotlight_purchases WHERE profile_id=? AND status IN ${OPEN_STATUSES}`,
  ).bind(profileId).first<OpenPurchase>();
  let createToken: string;

  if (purchase) {
    if (purchase.product !== requestedProduct.code) throw new HttpError(409, "checkout_already_open", "Finish or resolve the existing Spotlight checkout first.", { purchaseId: purchase.id });
    if (purchase.paypal_order_id || purchase.status !== "pending") {
      throw new HttpError(409, "checkout_already_open", "A Spotlight checkout is already awaiting payment or review.", { purchaseId: purchase.id });
    }
    if (purchase.checkout_create_until != null && purchase.checkout_create_until > now) {
      throw new HttpError(409, "checkout_in_progress", "This Spotlight checkout is still being created.", { purchaseId: purchase.id });
    }
    if (purchase.created_at + PAYPAL_IDEMPOTENCY_WINDOW <= now) {
      await env.DB.prepare(
        "UPDATE spotlight_purchases SET status='review',note='create_idempotency_window_expired',checkout_create_token=NULL,checkout_create_until=NULL,updated_at=? WHERE id=? AND status='pending' AND paypal_order_id IS NULL AND (checkout_create_until IS NULL OR checkout_create_until<=?)",
      ).bind(now, purchase.id, now).run();
      throw new HttpError(409, "checkout_needs_review", "The previous checkout outcome needs manual review before another payment can be started.", { purchaseId: purchase.id });
    }
    createToken = crypto.randomUUID();
    const claimed = await env.DB.prepare(
      "UPDATE spotlight_purchases SET checkout_create_token=?,checkout_create_until=?,checkout_create_origin=COALESCE(checkout_create_origin,?),updated_at=? WHERE id=? AND status='pending' AND paypal_order_id IS NULL AND (checkout_create_token IS NULL OR checkout_create_until<=?)",
    ).bind(createToken, now + 360, `bzs-create-${purchase.id}`, now, purchase.id, now).run();
    if ((claimed.meta.changes || 0) !== 1) throw new HttpError(409, "checkout_in_progress", "This Spotlight checkout is being processed.", { purchaseId: purchase.id });
  } else {
    const id = crypto.randomUUID();
    const reference = newSpotlightReference(id);
    createToken = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO spotlight_purchases
        (id,reference,profile_id,profile_name,product,amount_cents,currency,paypal_env,status,created_at,updated_at,
         checkout_create_token,checkout_create_until,checkout_create_origin)
       VALUES (?,?,?,?,?,?, 'USD', ?, 'pending', ?, ?, ?, ?, ?)`,
    ).bind(id, reference, profileId, profile.display_name, requestedProduct.code, requestedProduct.priceCents, cfg.env, now, now, createToken, now + 360, `bzs-create-${id}`).run();
    purchase = {
      id, reference, product: requestedProduct.code, status: "pending", paypal_order_id: null,
      checkout_create_token: createToken, checkout_create_until: now + 360, checkout_create_origin: `bzs-create-${id}`, created_at: now,
    };
  }

  if (!purchase) throw new Error("spotlight_purchase_missing_after_claim");
  const product = getSpotlightProduct(purchase.product);
  const requestId = purchase.checkout_create_origin ?? `bzs-create-${purchase.id}`;
  const rawOrigin = typeof env.PUBLIC_ORIGIN === "string" ? env.PUBLIC_ORIGIN.trim() : "";
  if (!rawOrigin) {
    throw new HttpError(500, "missing_public_origin", "PUBLIC_ORIGIN must be explicitly configured for checkout redirects.");
  }
  let returnOrigin: URL;
  try { returnOrigin = new URL(rawOrigin); } catch {
    throw new HttpError(500, "invalid_public_origin", "Configured PUBLIC_ORIGIN is invalid.");
  }
  if ((cfg.env === "live" && returnOrigin.protocol !== "https:") ||
      (returnOrigin.protocol !== "https:" && returnOrigin.protocol !== "http:") ||
      returnOrigin.username || returnOrigin.password ||
      returnOrigin.search || returnOrigin.hash ||
      (returnOrigin.pathname !== "/" && returnOrigin.pathname !== "")) {
    throw new HttpError(500, "invalid_public_origin", "Configured PUBLIC_ORIGIN is invalid for checkout redirects.");
  }
  const returnBase = `${returnOrigin.origin}/spotlight/payment.html`;
  const payload = {
    intent: "CAPTURE",
    purchase_units: [{
      reference_id: purchase.id,
      custom_id: purchase.reference,
      invoice_id: purchase.reference,
      description: `${product.name} — 30-day one-time membership`,
      amount: { currency_code: product.currency, value: centsToValue(product.priceCents) },
    }],
    payment_source: { paypal: { experience_context: {
      brand_name: "Boztik Spotlight", user_action: "PAY_NOW", shipping_preference: "NO_SHIPPING", landing_page: "LOGIN",
      return_url: `${returnBase}?p=${encodeURIComponent(purchase.id)}`,
      cancel_url: `${returnBase}?p=${encodeURIComponent(purchase.id)}&cancelled=1`,
    } } },
  };

  let res: Response;
  try {
    const token = await spotlightAccessToken(env, cfg);
    res = await paypalFetch(`${cfg.base}/v2/checkout/orders`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "PayPal-Request-Id": requestId },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    await releaseCreateLease(env, purchase.id, createToken, now, "create_outcome_unknown");
    throw error;
  }
  if (!res.ok) {
    await releaseCreateLease(env, purchase.id, createToken, now, "create_outcome_unknown");
    throw new HttpError(502, "paypal_unavailable", "PayPal could not confirm this checkout. Retry the same checkout; do not start another.");
  }

  let orderValue: unknown;
  try {
    orderValue = await res.json();
  } catch {
    await releaseCreateLease(env, purchase.id, createToken, now, "create_outcome_unknown");
    throw new HttpError(502, "paypal_unavailable", "PayPal returned an unreadable checkout response. Retry the same checkout.");
  }
  if (!isRecord(orderValue)) {
    await env.DB.prepare(
      "UPDATE spotlight_purchases SET status='review',note='create_response_unknown',checkout_create_token=NULL,checkout_create_until=NULL,updated_at=? WHERE id=? AND checkout_create_token=?",
    ).bind(now, purchase.id, createToken).run();
    throw new HttpError(502, "paypal_unavailable", "PayPal returned an unexpected checkout response. The payment outcome needs review.");
  }
  const order = orderValue as {
    id?: string;
    links?: unknown;
    purchase_units?: { reference_id?: string; custom_id?: string; invoice_id?: string; amount?: { currency_code?: string; value?: string } }[];
  };
  const links = Array.isArray(order.links) ? order.links : [];
  const approve = links.find((link): link is { rel?: string; href?: string } =>
    isRecord(link) && (link.rel === "payer-action" || link.rel === "approve") && typeof link.href === "string")?.href ?? "";
  let approveUrl: URL | null = null;
  try { approveUrl = new URL(approve); } catch { /* validated below */ }
  const expectedHost = cfg.env === "live" ? "www.paypal.com" : "www.sandbox.paypal.com";
  const unit = order.purchase_units?.[0];
  if (!order.id || typeof order.id !== "string" || !Array.isArray(order.purchase_units) || order.purchase_units.length !== 1 ||
      unit?.reference_id !== purchase.id || unit.custom_id !== purchase.reference || unit.invoice_id !== purchase.reference ||
      unit.amount?.currency_code !== product.currency || unit.amount.value !== centsToValue(product.priceCents) ||
      !approveUrl || approveUrl.protocol !== "https:" || approveUrl.hostname !== expectedHost || approveUrl.username || approveUrl.password || approveUrl.port) {
    await env.DB.prepare(
      "UPDATE spotlight_purchases SET status='review',note='create_response_unknown',checkout_create_token=NULL,checkout_create_until=NULL,updated_at=? WHERE id=? AND checkout_create_token=?",
    ).bind(now, purchase.id, createToken).run();
    throw new HttpError(502, "paypal_unavailable", "PayPal returned an unexpected checkout response. The payment outcome needs review.");
  }
  const saved = await env.DB.prepare(
    "UPDATE spotlight_purchases SET paypal_order_id=?,status='approved',note=NULL,checkout_create_token=NULL,checkout_create_until=NULL,updated_at=? WHERE id=? AND status='pending' AND paypal_order_id IS NULL AND checkout_create_token=? AND checkout_create_until>?",
  ).bind(order.id, now, purchase.id, createToken, now).run();
  if ((saved.meta.changes || 0) !== 1) {
    throw new HttpError(409, "checkout_lease_lost", "This checkout changed while PayPal was responding. Retry to recover the same checkout.");
  }
  return { purchaseId: purchase.id, approveUrl: approveUrl.href, reference: purchase.reference };
}
