import type { Env } from "../types";
import { HttpError } from "../types";
import { requireSession } from "../lib/auth";
import { hashOwnerToken, isOwnerToken } from "../lib/spotlight-owner";
import { assertSameSiteOrigin, json, readJson, requireJson } from "../routes/util";
import { createSpotlightCheckout } from "./checkout";
import { reconcileSpotlightPurchase } from "./reconcile";
import { approveSpotlightMembership, rejectSpotlightMembership } from "./activation";
import { getReceiptView } from "./receipts";
import { effectiveTier } from "./eligibility";
import {
  approveWeeklyApplication,
  processSpotlightWeeklyQueue,
  resolveWeeklyApplication,
  scheduleWeeklyApplication,
} from "../lib/spotlight-weekly-queue";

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
      const eligible = effectiveTier(row.tier ? {
        tier: row.tier,
        state: row.state,
        activatedAt: row.activated_at,
        expiresAt: row.expires_at,
      } : null, {
        published: row.status === "published",
        listingExpiresAt: row.listing_expires_at,
        suspended: row.status === "archived",
      }, now) === "premium";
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
      `SELECT c.id,c.profile_id,c.starts_at,c.ends_at,p.status,p.listing_expires_at,
              m.tier,m.state,m.activated_at,m.expires_at
         FROM spotlight_campaigns c
         JOIN spotlight_profiles p ON p.id=c.profile_id
         LEFT JOIN spotlight_memberships m ON m.profile_id=p.id AND m.state='active'
        WHERE c.id=? AND c.status='active' AND c.starts_at<=? AND c.ends_at>?`,
    ).bind(campaignId, now, now).first<any>();
    const eligible = campaign ? effectiveTier(campaign.tier ? {
      tier: campaign.tier,
      state: campaign.state,
      activatedAt: campaign.activated_at,
      expiresAt: campaign.expires_at,
    } : null, {
      published: campaign.status === "published",
      listingExpiresAt: campaign.listing_expires_at,
      suspended: campaign.status === "archived",
    }, now) === "premium" : false;
    if (!campaign || !eligible) return json({ ok: true, counted: false }, 200, { "Cache-Control": "no-store" });
    const recent = await env.DB.prepare(
      "SELECT viewed_at FROM spotlight_campaign_impressions WHERE campaign_id=? AND visitor_key=? ORDER BY viewed_at DESC LIMIT 1",
    ).bind(campaignId, visitorKey).first<{ viewed_at: number }>();
    if (recent && now - Number(recent.viewed_at) < 86400) return json({ ok: true, counted: false }, 200, { "Cache-Control": "no-store" });
    const rolling = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM spotlight_campaign_impressions WHERE visitor_key=? AND viewed_at>?",
    ).bind(visitorKey, now - 7 * 86400).first<{ count: number }>();
    if (Number(rolling?.count || 0) >= 3) return json({ ok: true, counted: false }, 200, { "Cache-Control": "no-store" });
    const windowKey = String(Math.floor(now / 86400));
    const impression = await env.DB.prepare(
      "INSERT OR IGNORE INTO spotlight_campaign_impressions(campaign_id,visitor_key,viewed_at,window_key) VALUES(?,?,?,?)",
    ).bind(campaignId, visitorKey, now, windowKey).run();
    return json({ ok: true, counted: (impression.meta.changes || 0) === 1 }, 200, { "Cache-Control": "no-store" });
  }
  if (request.method === "POST" && seg[0] === "owner" && seg[1] === "weekly-status" && seg.length === 2) {
    assertSameSiteOrigin(request, env); requireJson(request);
    const body = await readJson(request, 4096);
    if (!isOwnerToken(body.token)) throw new HttpError(404, "profile_not_found", "Profile not found.");
    const tokenHash = await hashOwnerToken(body.token);
    const profile = await env.DB.prepare("SELECT id FROM spotlight_profiles WHERE owner_token_hash=?").bind(tokenHash).first<{ id: string }>();
    if (!profile) throw new HttpError(404, "profile_not_found", "Profile not found.");
    await processSpotlightWeeklyQueue(env);
    const application = await env.DB.prepare(
      "SELECT id,state,queue_position,scheduled_week,cooldown_until,created_at,updated_at FROM spotlight_weekly_applications WHERE profile_id=?",
    ).bind(profile.id).first<any>();
    let expectedFeatureDate: string | null = null;
    if (application?.scheduled_week) expectedFeatureDate = application.scheduled_week;
    else if (application?.state === "queued" && application.queue_position) {
      const monday = new Date(Math.floor(Date.now()/1000)*1000);
      const day = monday.getUTCDay();
      const daysToMonday = (8 - day) % 7 || 7;
      monday.setUTCDate(monday.getUTCDate() + daysToMonday);
      monday.setUTCDate(monday.getUTCDate() + (Number(application.queue_position) - 1) * 7);
      expectedFeatureDate = monday.toISOString().slice(0,10);
    }
    return json({ ok: true, application: application ? {
      state: application.state,
      queue_position: application.queue_position,
      scheduled_week: application.scheduled_week,
      cooldown_until: application.cooldown_until,
      expected_feature_date: expectedFeatureDate,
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
    const draft = body.draft as Record<string, unknown> | null;
    if (!draft || typeof draft !== "object" || Array.isArray(draft)) throw new HttpError(422, "invalid_draft", "A profile draft is required.");
    const allowed = new Set(["display_name","tagline","description","category","website_url","social_links","download_links","song","video"]);
    const unknown = Object.keys(draft).filter(key => !allowed.has(key));
    if (unknown.length) throw new HttpError(422, "invalid_draft_fields", "The profile draft contains unsupported fields.");
    if (draft.display_name !== undefined && (typeof draft.display_name !== "string" || draft.display_name.trim().length < 2)) throw new HttpError(422, "invalid_draft", "Display name is invalid.");
    if (draft.description !== undefined && (typeof draft.description !== "string" || draft.description.trim().length < 30)) throw new HttpError(422, "invalid_draft", "Description is invalid.");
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
  if (seg[0] === "paypal" && seg[1] === "status" && seg.length === 3) {
    if (request.method !== "POST") throw new HttpError(405, "method_not_allowed", "Method not allowed.");
    assertSameSiteOrigin(request, env);
    requireJson(request);
    const body = await readJson(request, 4096);
    const purchaseId = seg[2];
    if (!purchaseId || !/^[A-Za-z0-9_-]{6,80}$/.test(purchaseId)) {
      throw new HttpError(404, "purchase_not_found", "Purchase not found.");
    }
    const token = body.token;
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

export async function handleSpotlightMembershipAdmin(request: Request, seg: string[], env: Env, actor = "admin"): Promise<Response | null> {
  await requireSession(request, env);
  const now = Math.floor(Date.now() / 1000);

  if (seg[0] === "campaigns") {
    const now = Math.floor(Date.now() / 1000);
    if (request.method === "GET" && seg.length === 1) {
      const rows = await env.DB.prepare(
        "SELECT * FROM spotlight_campaigns ORDER BY created_at DESC LIMIT 200",
      ).all<any>();
      return json({ ok: true, campaigns: rows.results || [] }, 200, { "Cache-Control": "no-store" });
    }
    if (request.method === "POST" && seg.length === 1) {
      requireJson(request);
      const body = await readJson(request, 8192);
      const profileId = typeof body.profile_id === "string" ? body.profile_id.trim() : "";
      const title = typeof body.title === "string" ? body.title.trim().slice(0, 120) : "";
      const copy = typeof body.body === "string" ? body.body.trim().slice(0, 2000) : "";
      const startsAt = typeof body.starts_at === "number" ? body.starts_at : null;
      const endsAt = typeof body.ends_at === "number" ? body.ends_at : null;
      if (!/^[a-f0-9]{20}$/i.test(profileId) || title.length < 2 || copy.length < 10) {
        throw new HttpError(422, "invalid_campaign", "A valid profile, title and campaign body are required.");
      }
      if (!Number.isInteger(startsAt) || !Number.isInteger(endsAt) || (endsAt as number) <= (startsAt as number)) {
        throw new HttpError(422, "invalid_campaign_dates", "Campaign start and end dates are required.");
      }
      if ((startsAt as number) < now - 300) throw new HttpError(422, "campaign_start_in_past", "Campaigns cannot start in the past.");
      const profile = await env.DB.prepare(
        `SELECT p.id,p.status,p.listing_expires_at,m.tier,m.state,m.activated_at,m.expires_at
           FROM spotlight_profiles p
           LEFT JOIN spotlight_memberships m ON m.profile_id=p.id AND m.state='active'
          WHERE p.id=?`,
      ).bind(profileId).first<any>();
      if (!profile) throw new HttpError(404, "profile_not_found", "Profile not found.");
      const tier = effectiveTier(profile.tier ? {
        tier: profile.tier, state: profile.state, activatedAt: profile.activated_at, expiresAt: profile.expires_at,
      } : null, {
        published: profile.status === "published",
        listingExpiresAt: profile.listing_expires_at,
        suspended: profile.status === "archived",
      }, now);
      if (tier !== "premium") throw new HttpError(409, "premium_profile_required", "Only an eligible active Premium profile can be promoted.");
      const id = crypto.randomUUID().replace(/-/g, "").slice(0, 20);
      await env.DB.prepare(
        `INSERT INTO spotlight_campaigns
          (id,profile_id,title,body,status,starts_at,ends_at,created_at,updated_at)
         VALUES(?,?,?,?, 'draft',?,?,?,?)`,
      ).bind(id, profileId, title, copy, startsAt, endsAt, now, now).run();
      return json({ ok: true, campaign: { id, status: "draft", starts_at: startsAt, ends_at: endsAt } }, 201);
    }
    if (seg.length === 3 && seg[0] === "campaigns" && /^[a-f0-9]{20}$/i.test(seg[1]!)) {
      const id = seg[1]!;
      const action = seg[2];
      const campaign = await env.DB.prepare("SELECT * FROM spotlight_campaigns WHERE id=?").bind(id).first<any>();
      if (!campaign) throw new HttpError(404, "campaign_not_found", "Campaign not found.");
      if (request.method === "POST" && action === "approve") {
        if (campaign.status !== "draft") throw new HttpError(409, "campaign_state", "Only a draft campaign can be approved.");
        if (!campaign.starts_at || !campaign.ends_at || campaign.ends_at <= campaign.starts_at || campaign.ends_at <= now) {
          throw new HttpError(409, "campaign_dates_invalid", "The campaign dates are invalid or expired.");
        }
        await env.DB.prepare(
          "UPDATE spotlight_campaigns SET status='approved',approved_at=?,approved_by=?,updated_at=? WHERE id=? AND status='draft'",
        ).bind(now, actor, now, id).run();
        return json({ ok: true, campaign: { id, status: "approved" } });
      }
      if (request.method === "POST" && action === "reject") {
        requireJson(request);
        const body = await readJson(request, 2048);
        const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : "";
        if (!reason) throw new HttpError(422, "rejection_reason_required", "A rejection reason is required.");
        if (!["draft","approved"].includes(campaign.status)) throw new HttpError(409, "campaign_state", "This campaign cannot be rejected.");
        await env.DB.prepare("UPDATE spotlight_campaigns SET status='rejected',approved_by=?,updated_at=? WHERE id=?").bind(actor, now, id).run();
        return json({ ok: true, campaign: { id, status: "rejected", reason } });
      }
      if (request.method === "POST" && action === "publish") {
        if (campaign.status !== "approved") throw new HttpError(409, "campaign_not_approved", "Approve the campaign before publication.");
        if (!campaign.starts_at || !campaign.ends_at || campaign.starts_at > now || campaign.ends_at <= now) {
          throw new HttpError(409, "campaign_dates_invalid", "The campaign is not active in the current date window.");
        }
        const profile = await env.DB.prepare(
          `SELECT p.status,p.listing_expires_at,m.tier,m.state,m.activated_at,m.expires_at
             FROM spotlight_profiles p LEFT JOIN spotlight_memberships m ON m.profile_id=p.id AND m.state='active'
            WHERE p.id=?`,
        ).bind(campaign.profile_id).first<any>();
        const tier = profile ? effectiveTier(profile.tier ? {
          tier: profile.tier, state: profile.state, activatedAt: profile.activated_at, expiresAt: profile.expires_at,
        } : null, {
          published: profile.status === "published",
          listingExpiresAt: profile.listing_expires_at,
          suspended: profile.status === "archived",
        }, now) : "free";
        if (tier !== "premium") throw new HttpError(409, "campaign_profile_ineligible", "The campaign profile is no longer eligible.");
        await env.DB.batch([
          env.DB.prepare("UPDATE spotlight_campaigns SET status='paused',updated_at=? WHERE status='active'").bind(now),
          env.DB.prepare("UPDATE spotlight_campaigns SET status='active',updated_at=? WHERE id=? AND status='approved'").bind(now, id),
        ]);
        return json({ ok: true, campaign: { id, status: "active" } });
      }
      if (request.method === "POST" && action === "pause") {
        if (campaign.status !== "active") throw new HttpError(409, "campaign_not_active", "Only an active campaign can be paused.");
        await env.DB.prepare("UPDATE spotlight_campaigns SET status='paused',updated_at=? WHERE id=? AND status='active'").bind(now, id).run();
        return json({ ok: true, campaign: { id, status: "paused" } });
      }
      if (request.method === "POST" && action === "end") {
        if (!["active","paused","approved"].includes(campaign.status)) throw new HttpError(409, "campaign_state", "This campaign cannot be ended.");
        await env.DB.prepare("UPDATE spotlight_campaigns SET status='ended',ends_at=?,updated_at=? WHERE id=?").bind(now, now, id).run();
        return json({ ok: true, campaign: { id, status: "ended" } });
      }
    }
  }

  if (seg[0] === "weekly" && seg[1] === "applications") {
    if (request.method === "POST" && seg.length === 2) {
      requireJson(request);
      const body = await readJson(request, 2048);
      const profileId = typeof body.profile_id === "string" ? body.profile_id.trim() : "";
      if (!/^[a-f0-9]{20}$/i.test(profileId)) throw new HttpError(422, "invalid_profile_id", "Choose a valid Premium profile.");
      await processSpotlightWeeklyQueue(env, now);
      const application = await approveWeeklyApplication(env, profileId, actor, now);
      return json({ ok: true, application }, 201);
    }
    if (request.method === "GET" && seg.length === 2) {
      await processSpotlightWeeklyQueue(env, now);
      const rows = await env.DB.prepare(
        `SELECT a.*,p.slug,p.display_name,p.status,p.listing_expires_at
           FROM spotlight_weekly_applications a
           JOIN spotlight_profiles p ON p.id=a.profile_id
          ORDER BY CASE a.state WHEN 'queued' THEN 0 WHEN 'approved' THEN 1 WHEN 'scheduled' THEN 2 WHEN 'paused' THEN 3 ELSE 4 END,a.queue_position,a.created_at DESC`,
      ).all<any>();
      return json({ ok: true, applications: rows.results || [] }, 200, { "Cache-Control": "no-store" });
    }
    if (seg.length === 4 && /^[a-f0-9]{20}$/i.test(seg[2]!)) {
      const applicationId = seg[2]!;
      const action = seg[3];
      if (request.method === "POST" && action === "schedule") {
        requireJson(request);
        const body = await readJson(request, 1024);
        const scheduledWeek = typeof body.week_start === "string" ? body.week_start : "";
        const application = await scheduleWeeklyApplication(env, applicationId, scheduledWeek, now);
        return json({ ok: true, application });
      }
      if (request.method === "POST" && (action === "cancel" || action === "reject")) {
        requireJson(request);
        const body = await readJson(request, 2048);
        const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : "";
        if (action === "reject" && !reason) throw new HttpError(422, "rejection_reason_required", "A rejection reason is required.");
        await resolveWeeklyApplication(env, applicationId, action, reason, now);
        return json({ ok: true, application: await env.DB.prepare("SELECT * FROM spotlight_weekly_applications WHERE id=?").bind(applicationId).first<any>() });
      }
    }
  }

  if (seg[0] === "edit-drafts") {
    if (request.method === "GET" && seg.length === 1) {
      const rows = await env.DB.prepare(
        "SELECT id,profile_id,draft_json,status,review_note,created_at,reviewed_at,reviewed_by FROM spotlight_profile_edit_drafts ORDER BY created_at DESC LIMIT 200",
      ).all<any>();
      return json({ ok: true, drafts: (rows.results || []).map(row => ({
        ...row, draft: (() => { try { return JSON.parse(row.draft_json); } catch { return {}; } })(),
        draft_json: undefined,
      })) }, 200, { "Cache-Control": "no-store" });
    }
    if (seg.length === 3 && /^[a-f0-9]{20}$/i.test(seg[1]!)) {
      const id = seg[1]!;
      const action = seg[2];
      const draft = await env.DB.prepare("SELECT * FROM spotlight_profile_edit_drafts WHERE id=?").bind(id).first<any>();
      if (!draft) throw new HttpError(404, "draft_not_found", "Edit draft not found.");
      if (draft.status !== "pending") throw new HttpError(409, "draft_already_reviewed", "This edit draft has already been reviewed.");
      if (request.method === "POST" && action === "reject") {
        requireJson(request);
        const body = await readJson(request, 2048);
        const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : "";
        if (!reason) throw new HttpError(422, "rejection_reason_required", "A rejection reason is required.");
        const now = Math.floor(Date.now() / 1000);
        await env.DB.prepare(
          "UPDATE spotlight_profile_edit_drafts SET status='rejected',review_note=?,reviewed_at=?,reviewed_by=? WHERE id=? AND status='pending'",
        ).bind(reason, now, actor, id).run();
        return json({ ok: true, draft: { id, status: "rejected" } });
      }
      if (request.method === "POST" && action === "approve") {
        let value: any;
        try { value = JSON.parse(draft.draft_json); } catch { throw new HttpError(422, "invalid_draft", "The stored draft is invalid."); }
        const allowed: Record<string, unknown> = {};
        for (const key of ["display_name","tagline","description","category","website_url","social_links","download_links","song","video"]) {
          if (value[key] !== undefined) allowed[key] = value[key];
        }
        if (typeof allowed.display_name !== "string" && allowed.display_name !== undefined) throw new HttpError(422, "invalid_draft", "Invalid display name.");
        if (typeof allowed.description !== "string" && allowed.description !== undefined) throw new HttpError(422, "invalid_draft", "Invalid description.");
        const sets: string[] = []; const args: unknown[] = [];
        if (allowed.display_name !== undefined) { sets.push("display_name=?"); args.push(String(allowed.display_name).trim().slice(0, 80)); }
        if (allowed.tagline !== undefined) { sets.push("tagline=?"); args.push(String(allowed.tagline).trim().slice(0, 160)); }
        if (allowed.description !== undefined) { sets.push("description=?"); args.push(String(allowed.description).trim().slice(0, 5000)); }
        if (allowed.category !== undefined) { sets.push("category=?"); args.push(String(allowed.category).trim().slice(0, 32)); }
        if (allowed.website_url !== undefined) { sets.push("website_url=?"); args.push(allowed.website_url === null ? null : String(allowed.website_url).trim().slice(0, 2048)); }
        if (allowed.social_links !== undefined) { sets.push("social_links=?"); args.push(JSON.stringify(allowed.social_links)); }
        if (allowed.download_links !== undefined) { sets.push("download_links=?"); args.push(JSON.stringify(allowed.download_links)); }
        if (allowed.song !== undefined) { sets.push("song_metadata=?"); args.push(JSON.stringify(allowed.song)); }
        if (allowed.video !== undefined) { sets.push("video_metadata=?"); args.push(JSON.stringify(allowed.video)); }
        if (!sets.length) throw new HttpError(422, "empty_draft", "The edit draft contains no approved fields.");
        const now = Math.floor(Date.now() / 1000);
        const results = await env.DB.batch([
          env.DB.prepare(`UPDATE spotlight_profiles SET ${sets.join(",")},updated_at=? WHERE id=?`)
            .bind(...args, now, draft.profile_id),
          env.DB.prepare("UPDATE spotlight_profile_edit_drafts SET status='approved',reviewed_at=?,reviewed_by=? WHERE id=? AND status='pending'")
            .bind(now, actor, id),
        ]);
        if ((results[1]?.meta.changes || 0) !== 1) throw new HttpError(409, "draft_changed", "This draft changed while it was being reviewed.");
        return json({ ok: true, draft: { id, status: "approved" } });
      }
    }
  }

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
