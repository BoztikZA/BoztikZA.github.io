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
  if (request.method === "GET" && seg[0] === "campaigns" && seg[1] === "active" && seg.length === 2) {
    const now = Math.floor(Date.now() / 1000);
    const rows = await env.DB.prepare(
      `SELECT c.id,c.profile_id,c.title,c.body,c.image_key,c.image_content_type,c.starts_at,c.ends_at,
              p.slug,p.display_name,p.status,p.listing_expires_at,
              m.tier,m.state,m.activated_at,m.expires_at
         FROM spotlight_campaigns c
         JOIN spotlight_profiles p ON p.id=c.profile_id
         LEFT JOIN spotlight_memberships m ON m.profile_id=p.id AND m.state='active'
        WHERE c.status='active' AND c.starts_at<=? AND c.ends_at>? AND p.status='published'
          AND (p.listing_expires_at IS NULL OR p.listing_expires_at>?)
        ORDER BY c.starts_at DESC LIMIT 1`,
    ).bind(now, now, now).all<any>();
    for (const row of rows.results || []) {
      const eligible = row.tier === "premium" && row.state === "active"
        && Number(row.expires_at) > now && Number(row.activated_at) <= now;
      if (eligible) {
        return json({ ok: true, campaign: {
          id: row.id, title: row.title, body: row.body,
          image_url: row.image_key ? `https://deliver-api.boztik.com/api/public/spotlight/campaign-image/${row.id}` : null,
          starts_at: row.starts_at, ends_at: row.ends_at,
          profile: { id: row.profile_id, slug: row.slug, display_name: row.display_name },
        } }, 200, { "Cache-Control": "no-store" });
      }
    }
    return json({ ok: true, campaign: null }, 200, { "Cache-Control": "no-store" });
  }
  if (request.method === "POST" && seg[0] === "campaigns" && seg.length === 3 && seg[2] === "impression") {
    assertSameSiteOrigin(request, env);
    requireJson(request);
    const campaignId = seg[1];
    const now = Math.floor(Date.now() / 1000);
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    if (ip.length > 128) throw new HttpError(422, "invalid_visitor", "Visitor identifier is invalid.");
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${env.AUTH_TOKEN_SALT || ""}:${ip}:spotlight-campaign`));
    const visitorKey = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
    const campaign = await env.DB.prepare(
      "SELECT id,starts_at,ends_at FROM spotlight_campaigns WHERE id=? AND status='active' AND starts_at<=? AND ends_at>?",
    ).bind(campaignId, now, now).first<any>();
    if (!campaign) return json({ ok: true, counted: false }, 200, { "Cache-Control": "no-store" });
    const recent = await env.DB.prepare(
      "SELECT viewed_at FROM spotlight_campaign_impressions WHERE campaign_id=? AND visitor_key=? ORDER BY viewed_at DESC LIMIT 1",
    ).bind(campaignId, visitorKey).first<{ viewed_at: number }>();
    if (recent && now - Number(recent.viewed_at) < 86400) return json({ ok: true, counted: false }, 200, { "Cache-Control": "no-store" });
    const rolling = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM spotlight_campaign_impressions WHERE visitor_key=? AND viewed_at>?",
    ).bind(visitorKey, now - 7 * 86400).first<{ count: number }>();
    if (Number(rolling?.count || 0) >= 3) return json({ ok: true, counted: false }, 200, { "Cache-Control": "no-store" });
    await env.DB.prepare(
      "INSERT OR IGNORE INTO spotlight_campaign_impressions(campaign_id,visitor_key,viewed_at) VALUES(?,?,?)",
    ).bind(campaignId, visitorKey, now).run();
    return json({ ok: true, counted: true }, 200, { "Cache-Control": "no-store" });
  }
  if (request.method === "POST" && seg[0] === "owner" && seg[1] === "weekly-status" && seg.length === 2) {
    assertSameSiteOrigin(request, env); requireJson(request);
    const body = await readJson(request, 4096);
    if (!isOwnerToken(body.token)) throw new HttpError(404, "profile_not_found", "Profile not found.");
    const tokenHash = await hashOwnerToken(body.token);
    const profile = await env.DB.prepare("SELECT id FROM spotlight_profiles WHERE owner_token_hash=?").bind(tokenHash).first<{ id: string }>();
    if (!profile) throw new HttpError(404, "profile_not_found", "Profile not found.");
    const application = await env.DB.prepare(
      "SELECT id,state,queue_position,scheduled_week,cooldown_until,created_at,updated_at FROM spotlight_weekly_applications WHERE profile_id=?",
    ).bind(profile.id).first<any>();
    return json({ ok: true, application: application ? {
      state: application.state,
      queue_position: application.queue_position,
      scheduled_week: application.scheduled_week,
      cooldown_until: application.cooldown_until,
      created_at: application.created_at,
      updated_at: application.updated_at,
    } : null }, 200, { "Cache-Control": "no-store" });
  }
  if (request.method === "POST" && seg[0] === "owner" && seg[1] === "edit-draft" && seg.length === 2) {
    assertSameSiteOrigin(request, env); requireJson(request);
    const body = await readJson(request, 8192);
    if (!isOwnerToken(body.token)) throw new HttpError(404, "profile_not_found", "Profile not found.");
    const tokenHash = await hashOwnerToken(body.token);
    const profile = await env.DB.prepare("SELECT id FROM spotlight_profiles WHERE owner_token_hash=?").bind(tokenHash).first<{ id: string }>();
    if (!profile) throw new HttpError(404, "profile_not_found", "Profile not found.");
    const draft = body.draft;
    if (!draft || typeof draft !== "object" || Array.isArray(draft)) throw new HttpError(422, "invalid_draft", "A profile draft is required.");
    const id = crypto.randomUUID().replace(/-/g, "").slice(0, 20);
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(
      "INSERT INTO spotlight_profile_edit_drafts(id,profile_id,owner_token_hash,draft_json,status,created_at) VALUES(?,?,?,?, 'pending',?)",
    ).bind(id, profile.id, tokenHash, JSON.stringify(draft), now).run();
    return json({ ok: true, draft: { id, status: "pending", created_at: now } }, 202);
  }
  if (request.method === "POST" && seg[0] === "owner" && seg[1] === "purchases" && seg.length === 2) {
    assertSameSiteOrigin(request, env); requireJson(request);
    const body = await readJson(request, 4096);
    if (!isOwnerToken(body.token)) throw new HttpError(404, "profile_not_found", "Profile not found.");
    const tokenHash = await hashOwnerToken(body.token);
    const profile = await env.DB.prepare("SELECT id FROM spotlight_profiles WHERE owner_token_hash=?").bind(tokenHash).first<{ id: string }>();
    if (!profile) throw new HttpError(404, "profile_not_found", "Profile not found.");
    const rows = await env.DB.prepare(
      `SELECT p.id,p.reference,p.product,p.amount_cents,p.currency,p.status,p.created_at,p.completed_at,p.refunded_at,p.reversed_at,
              r.receipt_number
         FROM spotlight_purchases p
         LEFT JOIN spotlight_receipts r ON r.purchase_id=p.id
        WHERE p.profile_id=? AND p.status IN ('completed','refunded','partially_refunded','reversed')
        ORDER BY p.created_at DESC LIMIT 100`,
    ).bind(profile.id).all<any>();
    return json({ ok: true, purchases: (rows.results || []).map(row => ({
      id: row.id, reference: row.reference, product: row.product,
      amount_cents: row.amount_cents, currency: row.currency, payment_status: row.status,
      receipt_reference: row.receipt_number ?? null, created_at: row.created_at,
      completed_at: row.completed_at, refunded_at: row.refunded_at, reversed_at: row.reversed_at,
    })) }, 200, { "Cache-Control": "no-store" });
  }
  if (request.method === "POST" && seg[0] === "owner" && seg[1] === "gallery" && seg.length === 2) {
    assertSameSiteOrigin(request, env); requireJson(request);
    const body = await readJson(request, 4096);
    if (!isOwnerToken(body.token)) throw new HttpError(404, "profile_not_found", "Profile not found.");
    const tokenHash = await hashOwnerToken(body.token);
    const profile = await env.DB.prepare("SELECT id FROM spotlight_profiles WHERE owner_token_hash=?").bind(tokenHash).first<{ id: string }>();
    if (!profile) throw new HttpError(404, "profile_not_found", "Profile not found.");
    const membership = await env.DB.prepare(
      "SELECT tier,state,activated_at,expires_at FROM spotlight_memberships WHERE profile_id=? AND state='active'",
    ).bind(profile.id).first<any>();
    const now = Math.floor(Date.now() / 1000);
    if (!membership || membership.tier !== "premium" || Number(membership.expires_at) <= now) {
      throw new HttpError(403, "premium_required", "An active Premium membership is required.");
    }
    if (body.action === "remove") {
      const position = Number(body.position);
      if (!Number.isInteger(position) || position < 1 || position > 4) throw new HttpError(422, "invalid_position", "Gallery position is invalid.");
      const row = await env.DB.prepare("SELECT image_key FROM spotlight_gallery_images WHERE profile_id=? AND position=?")
        .bind(profile.id, position).first<{ image_key: string }>();
      if (row?.image_key) await env.BUCKET.delete(row.image_key);
      await env.DB.prepare("DELETE FROM spotlight_gallery_images WHERE profile_id=? AND position=?").bind(profile.id, position).run();
      return json({ ok: true, removed: Boolean(row) }, 200);
    }
    throw new HttpError(501, "gallery_upload_unavailable", "Gallery upload is not available through this endpoint. Use the approved upload workflow.");
  }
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
    const token = new URL(request.url).searchParams.get("token");
    if (!isOwnerToken(token)) throw new HttpError(404, "purchase_not_found", "Purchase not found.");
    const tokenHash = await hashOwnerToken(token);
    const purchase = await env.DB.prepare("SELECT id,reference,status,profile_id,profile_name,product,amount_cents,currency,paypal_order_id,completed_at,note FROM spotlight_purchases WHERE id=?")
      .bind(purchaseId).first<any>();
    if (!purchase) throw new HttpError(404, "purchase_not_found", "Purchase not found.");
    const owned = await env.DB.prepare("SELECT id FROM spotlight_profiles WHERE id=? AND owner_token_hash=?")
      .bind(purchase.profile_id, tokenHash).first<{ id: string }>();
    if (!owned) throw new HttpError(404, "purchase_not_found", "Purchase not found.");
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
  if (request.method === "GET" && seg[0] === "receipt" && seg.length === 2) {
    const receiptId = seg[1];
    if (!receiptId) return null;
    const view = await getReceiptView(env, receiptId);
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
