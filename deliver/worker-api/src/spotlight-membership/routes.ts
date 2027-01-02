import type { Env } from "../types";
import { HttpError } from "../types";
import { requireSession } from "../lib/auth";
import { hashOwnerToken, isOwnerToken } from "../lib/spotlight-owner";
import { assertSameSiteOrigin, json, readJson, requireJson } from "../routes/util";
import { createSpotlightCheckout } from "./checkout";
import { reconcileSpotlightPurchase } from "./reconcile";
import { approveSpotlightMembership, rejectSpotlightMembership } from "./activation";
import { getReceiptView } from "./receipts";

export async function handleSpotlightMembershipPublic(request: Request, seg: string[], env: Env): Promise<Response | null> {
  if (request.method === "POST" && seg[0] === "paypal" && seg[1] === "checkout" && seg.length === 3) {
    assertSameSiteOrigin(request, env); requireJson(request);
    const body = await readJson(request, 4096);
    if (!isOwnerToken(body.token)) throw new HttpError(404, "profile_not_found", "Profile not found.");
    const tokenHash = await hashOwnerToken(body.token);
    const profileId = seg[2];
    if (!profileId) return null;
    const profile = await env.DB.prepare("SELECT id FROM spotlight_profiles WHERE id=? AND owner_token_hash=?")
      .bind(profileId, tokenHash).first<{ id: string }>();
    if (!profile) throw new HttpError(404, "profile_not_found", "Profile not found.");
    return json({ ok: true, ...(await createSpotlightCheckout(env, profile.id, body.product)) }, 201);
  }
  if (request.method === "GET" && seg[0] === "paypal" && seg[1] === "status" && seg.length === 3) {
    const purchaseId = seg[2];
    if (!purchaseId) return null;
    const purchase = await env.DB.prepare("SELECT id,reference,status,profile_id,profile_name,product,amount_cents,currency,paypal_order_id,completed_at,note FROM spotlight_purchases WHERE id=?")
      .bind(purchaseId).first<any>();
    if (!purchase) throw new HttpError(404, "purchase_not_found", "Purchase not found.");
    await reconcileSpotlightPurchase(env, purchase.id);
    const fresh = await env.DB.prepare("SELECT id,reference,status,profile_id,profile_name,product,amount_cents,currency,paypal_order_id,completed_at,note FROM spotlight_purchases WHERE id=?")
      .bind(purchaseId).first<any>();
    const membership = await env.DB.prepare("SELECT state,activated_at,expires_at FROM spotlight_memberships WHERE purchase_id=?")
      .bind(purchaseId).first<any>();
    return json({ ok: true, purchase: {
      id: fresh.id, reference: fresh.reference, status: fresh.status, product: fresh.product,
      amountCents: fresh.amount_cents, currency: fresh.currency, completedAt: fresh.completed_at,
    }, membership: membership ? {
      state: membership.state, activatedAt: membership.activated_at, expiresAt: membership.expires_at,
    } : null }, 200, { "Cache-Control": "no-store" });
  }
  if (seg[0] === "receipt" && seg.length === 2) {
    if (request.method !== "POST") throw new HttpError(405, "method_not_allowed", "Method not allowed.");
    const receiptId = seg[1];
    if (!receiptId) return null;
    assertSameSiteOrigin(request, env); requireJson(request);
    const body = await readJson(request, 4096);
    if (!isOwnerToken(body.token)) throw new HttpError(404, "receipt_not_found", "Receipt not found.");
    const view = await getReceiptView(env, receiptId, await hashOwnerToken(body.token));
    if (!view) throw new HttpError(404, "receipt_not_found", "Receipt not found.");
    return json({ ok: true, receipt: view }, 200, { "Cache-Control": "no-store" });
  }
  return null;
}

export async function handleSpotlightMembershipAdmin(request: Request, seg: string[], env: Env): Promise<Response | null> {
  const action = seg[2];
  if (seg[0] === "memberships" && seg.length === 3 && (action === "approve" || action === "reject")) {
    await requireSession(request, env);
    requireJson(request);
    const now = Math.floor(Date.now() / 1000);
    const membershipId = seg[1];
    if (!membershipId || !action) return null;
    if (request.method === "POST" && action === "approve") {
      await approveSpotlightMembership(env, membershipId, "admin", now);
      return json({ ok: true });
    }
    if (request.method === "POST" && action === "reject") {
      const body = await readJson(request, 4096);
      await rejectSpotlightMembership(env, membershipId, "admin", typeof body.reason === "string" ? body.reason : "Rejected by administrator", now);
      return json({ ok: true });
    }
  }
  return null;
}
