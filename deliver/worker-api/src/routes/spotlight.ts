import type { Env } from "../types";
import { HttpError } from "../types";
import { requireSession } from "../lib/auth";
import { localDay } from "../lib/db";
import { enqueueSpotlightEmail, processSpotlightEmailOutbox } from "../lib/spotlight-email";
import { analyticsExclusion, parseRange, profileAnalytics } from "../lib/spotlight-analytics";
import { SPOTLIGHT_TERMS_VERSION, awaitingApplicant, hashOwnerToken, isOwnerToken, newOwnerToken, ownerDto, ownerStage } from "../lib/spotlight-owner";
import { readImageDimensions } from "../lib/spotlight-image";
import {
  fetchSpotifyMetadata, normalizeSong, normalizeVideo, parseFeaturedVideo, parseSpotifyResource,
  type FeaturedVideo, type SpotifyMedia,
} from "../lib/spotlight-media";
import { linkTarget, recordLinkClick, validLinkKey } from "../lib/spotlight-links";
import { reportCsv, spotlightReport } from "../lib/spotlight-report";
import { renderReportPdf } from "../lib/spotlight-report-pdf";
import { checkedDownloadLinks, normalizeDownloadLinks } from "../lib/spotlight-downloads";
import { publicSpotlightSocialLinks as publicSocialLinks, safeSpotlightSocialUrl as safeSocialUrl, safeSpotlightWebsiteUrl as safeWebsiteUrl } from "../lib/spotlight-url-safety";
export { safeSocialUrl };
import { reserveUpload, claimUpload, commitUpload, getPendingUpload, holdStoredUploadReservation, releaseReservation, releaseStoredPending, markUncertain, reconcileStorage } from "../lib/storage";
import { EDITORIAL_SLOT, checkedEditorialStory, isEditorialCategory } from "../lib/spotlight-editorial";
import { weeklyProtectedKeys } from "../lib/spotlight-retention";
import { MAX_FEATURED_SLOTS, activeFeatured, addFeatured } from "../lib/spotlight-featured";
import { handleSpotlightV2Admin, handleSpotlightV2Public } from "./spotlight-v2";
import { assertSameSiteOrigin, checkPublicRate, error, json, readJson, requireJson, segments, wrap } from "./util";
import { handleSpotlightMembershipPublic, handleSpotlightMembershipAdmin } from "../spotlight-membership/routes";
import { effectiveTier } from "../spotlight-membership/eligibility";

const CATEGORIES = new Set(["small-business","youtube","twitch","gaming","photography","design","music","creator","freelance","other"]);
const SPOTLIGHT_TERM_SECONDS = 30 * 24 * 60 * 60;
const SPOTLIGHT_REVIEW_WINDOW_SECONDS = 72 * 60 * 60;
const SPOTLIGHT_DUPLICATE_WINDOW_SECONDS = 72 * 60 * 60;
const ID = () => crypto.randomUUID().replace(/-/g, "").slice(0, 20);
const now = () => Math.floor(Date.now() / 1000);
const day = (env: Env) => localDay(env);
const SOURCE_BUCKETS: ReadonlySet<string> = new Set(["direct","directory","featured","search","social","other"]);
const CLICK_TARGETS: ReadonlySet<string> = new Set(["website","social","media","other"]);
/**
 * Moves every OTHER currently featured profile out of the featured slot without extending its 30-day listing term.
 */
function retireFeaturedStatement(env: Env, timestamp: number, exceptId: string): D1PreparedStatement {
  return env.DB.prepare(
    "UPDATE spotlight_profiles SET featured_until=NULL,updated_at=? WHERE featured_until>? AND id<>?",
  ).bind(timestamp, timestamp, exceptId);
}
const clean = (v: unknown, max: number) => typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "";
const cleanDescription = (v: unknown) => typeof v === "string"
  ? v.replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, 5000)
  : "";

function checkedSocialLinks(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(422, "invalid_social_links", "Social links must be an object.");
  }
  const links: Record<string, string> = {};
  for (const [platform, link] of Object.entries(value)) {
    const url = safeSocialUrl(platform, link);
    if (!url) throw new HttpError(422, "invalid_social_url", `Use a valid HTTPS ${platform} link.`);
    links[platform] = url;
  }
  return links;
}

function parseSocialLinks(value: unknown): Record<string, unknown> {
  try {
    const parsed: unknown = typeof value === "string" ? JSON.parse(value || "{}") : value;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function invalidSocialLinkKeys(value: unknown): string[] {
  return Object.entries(parseSocialLinks(value))
    .filter(([platform, link]) => !safeSocialUrl(platform, link))
    .map(([platform]) => platform);
}

interface SpotlightCursor {
  featured: 0 | 1;
  publishedAt: number;
  id: string;
  asOf: number;
}

function encodeCursor(cursor: SpotlightCursor): string {
  const bytes = new TextEncoder().encode(JSON.stringify(cursor));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeCursor(value: string | null): SpotlightCursor | null {
  if (!value) return null;
  try {
    if (value.length > 256 || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error();
    const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
    const decoded = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, char => char.charCodeAt(0))));
    if ((decoded.featured !== 0 && decoded.featured !== 1)
      || !Number.isInteger(decoded.publishedAt)
      || !Number.isInteger(decoded.asOf)
      || typeof decoded.id !== "string"
      || !/^[a-f0-9]{20}$/i.test(decoded.id)) throw new Error();
    return decoded as SpotlightCursor;
  } catch {
    throw new HttpError(400, "invalid_cursor", "The directory page cursor is invalid. Refresh and try again.");
  }
}

const SUBMISSION_WINDOW_SECONDS = 60 * 60;
const SUBMISSION_LIMIT_PER_WINDOW = 5;

export async function checkSpotlightSubmissionRate(request: Request, env: Env): Promise<void> {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`spotlight-submit:${env.AUTH_TOKEN_SALT || ""}:${ip}`),
  );
  const visitorKey = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  const timestamp = now();
  const row = await env.DB.prepare(
    `INSERT INTO spotlight_submission_limits (visitor_key, window_start, request_count)
     VALUES (?, ?, 1)
     ON CONFLICT(visitor_key) DO UPDATE SET
       request_count = CASE WHEN ? - window_start >= ? THEN 1 ELSE request_count + 1 END,
       window_start = CASE WHEN ? - window_start >= ? THEN ? ELSE window_start END
     RETURNING request_count, window_start`,
  ).bind(visitorKey, timestamp, timestamp, SUBMISSION_WINDOW_SECONDS, timestamp, SUBMISSION_WINDOW_SECONDS, timestamp)
    .first<{ request_count: number; window_start: number }>();
  if (!row) throw new HttpError(503, "submission_rate_unavailable", "Submissions are temporarily unavailable. Please try again later.");
  if (row.request_count > SUBMISSION_LIMIT_PER_WINDOW) {
    throw new HttpError(429, "rate_limited", "Too many submissions from this connection. Please try again later.", {
      retry_after: Math.max(1, row.window_start + SUBMISSION_WINDOW_SECONDS - timestamp),
    });
  }
}
function slugify(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "profile";
}
/**
 * Validates a pasted Spotify link (track, album, artist or playlist) and resolves its title and artwork from
 * Spotify's public oEmbed endpoint. Empty input means "no song". Spotify outages degrade to an unverified link.
 */
async function resolveSongInput(value: unknown): Promise<SpotifyMedia | null> {
  if (!value) return null;
  const resource = parseSpotifyResource(value);
  if (!resource) throw new HttpError(422, "invalid_spotify_link", "Use a public Spotify track, album, artist or playlist link.");
  return fetchSpotifyMetadata(resource);
}

/** Validates a pasted YouTube or Twitch link. Empty input means "no video". */
function resolveVideoInput(value: unknown): FeaturedVideo | null {
  if (!value) return null;
  const video = parseFeaturedVideo(value);
  if (!video) throw new HttpError(422, "invalid_featured_video", "Use a public YouTube video or Twitch channel, VOD or clip URL.");
  return video;
}

function publicImageUrl(profileId: string, position?: number): string {
  return "https://deliver-api.boztik.com/api/public/spotlight/image/" + profileId
    + (position === undefined ? "" : "/" + position);
}

export async function spotlightGalleryByProfile(env: Env, profileIds: string[]): Promise<Map<string, any[]>> {
  const gallery = new Map<string, any[]>();
  if (!profileIds.length) return gallery;
  const placeholders = profileIds.map(() => "?").join(",");
  const rows = await env.DB.prepare(
    `SELECT profile_id,position
       FROM spotlight_gallery_images
      WHERE profile_id IN (${placeholders})
      ORDER BY profile_id,position`,
  ).bind(...profileIds).all<any>();
  for (const row of rows.results || []) {
    const items = gallery.get(row.profile_id) || [];
    items.push(row);
    gallery.set(row.profile_id, items);
  }
  return gallery;
}

type DtoOptions = {
  /** Moderator views (admin endpoints) may see media on profiles that are not published yet. */
  moderator?: boolean;
};

/** Public song descriptor: the internal `verified` flag is for moderators only. */
function publicSong(song: SpotifyMedia | null): Omit<SpotifyMedia, "verified"> | null {
  if (!song) return null;
  const { verified: _verified, ...rest } = song;
  return rest;
}

/** Exported for tests: the second layer of defence behind the `status='published'` SQL filters. */
export function publicDto(row: any, gallery: any[] = [], options: DtoOptions = {}) {
  const imageUrl = row.image_key && row.status === "published" ? publicImageUrl(row.id) : null;
  const at = now();
  const membership = row.membership_tier ? {
    tier: row.membership_tier,
    state: row.membership_state,
    activatedAt: row.membership_activated_at,
    expiresAt: row.membership_expires_at,
  } : null;
  const tier = effectiveTier(membership, {
    published: row.status === "published",
    listingExpiresAt: row.listing_expires_at ?? null,
    suspended: row.status === "archived",
  }, at);
  // Media is only playable/visible once the profile has been approved and published. Admin views opt in.
  const mediaVisible = options.moderator === true || row.status === "published";
  const song = mediaVisible ? normalizeSong(row.song_metadata) : null;
  const video = mediaVisible ? normalizeVideo(row.video_metadata) : null;
  const downloadLinks = mediaVisible ? normalizeDownloadLinks(row.download_links) : [];
  return {
    id: row.id, slug: row.slug, display_name: row.display_name, tagline: row.tagline,
    description: row.description, category: row.category, website_url: safeWebsiteUrl(row.website_url),
    social_links: publicSocialLinks(row.social_links),
    download_links: downloadLinks,
    song: options.moderator === true ? song : publicSong(song),
    video,
    image_url: imageUrl,
    images: row.status === "published" ? [
      ...(imageUrl ? [{ url: imageUrl, position: 0 }] : []),
      ...gallery.map(item => ({ url: publicImageUrl(row.id, Number(item.position)), position: Number(item.position) })),
    ] : [],
    featured: Number(row.featured_until || 0) > now(), featured_until: Number(row.featured_until || 0) > now() ? row.featured_until : null,
    featured_open_ended: false,
    created_at: row.created_at,
    effective_tier: tier,
    membership_expiry: tier === "free" ? null : (row.membership_expires_at ?? null),
    publication_status: row.status,
  };
}

export function handleSpotlightPublic(request: Request, path: string, env: Env, ctx: ExecutionContext): Promise<Response> {
  return wrap(async () => {
    const seg = segments(path);
    const membership = await handleSpotlightMembershipPublic(request, seg, env);
    if (membership) return membership;
    const v2 = await handleSpotlightV2Public(request, seg, env);
    if (v2) return v2;
    if (request.method === "GET" && seg.length === 0) {
      checkPublicRate(request, env, "spotlight-list", 2);
      const requestUrl = new URL(request.url);
      const category = requestUrl.searchParams.get("category") || "all";
      if (category !== "all" && !CATEGORIES.has(category)) {
        throw new HttpError(422, "invalid_category", "Choose a valid category.");
      }
      const query = clean(requestUrl.searchParams.get("q"), 80).toLowerCase();
      const requestedLimit = requestUrl.searchParams.get("limit");
      const limit = requestedLimit === null ? 30 : Number(requestedLimit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
        throw new HttpError(422, "invalid_limit", "Directory page size must be between 1 and 50.");
      }
      const cursor = decodeCursor(requestUrl.searchParams.get("cursor"));
      const timestamp = cursor?.asOf ?? now();
      const clauses = ["status='published'", "(listing_expires_at IS NULL OR listing_expires_at>?)"];
      const bindings: (string | number)[] = [now()];
      if (category !== "all") {
        clauses.push("category=?");
        bindings.push(category);
      }
      if (query) {
        clauses.push("(lower(display_name) LIKE ? OR lower(tagline) LIKE ? OR lower(description) LIKE ? OR lower(category) LIKE ?)");
        const searchTerm = `%${query}%`;
        bindings.push(searchTerm, searchTerm, searchTerm, searchTerm);
      }
      if (cursor) {
        clauses.push(`(
          CASE WHEN featured_until > ? THEN 0 ELSE 1 END > ?
          OR (CASE WHEN featured_until > ? THEN 0 ELSE 1 END = ?
            AND (COALESCE(published_at, created_at) < ?
              OR (COALESCE(published_at, created_at) = ? AND id < ?)))
        )`);
        bindings.push(timestamp, cursor.featured, timestamp, cursor.featured, cursor.publishedAt, cursor.publishedAt, cursor.id);
      }
      const rows = await env.DB.prepare(
        `SELECT id,slug,display_name,tagline,description,category,website_url,social_links,download_links,song_metadata,video_metadata,image_key,status,featured_until,created_at,published_at
           FROM spotlight_profiles
          WHERE ${clauses.join(" AND ")}
          ORDER BY CASE WHEN featured_until > ? THEN 0 ELSE 1 END,
                   COALESCE(published_at, created_at) DESC, id DESC
          LIMIT ?`,
      ).bind(...bindings, timestamp, limit + 1).all<any>();
      const page = (rows.results || []).slice(0, limit);
      const gallery = await spotlightGalleryByProfile(env, page.map(row => row.id));
      const hasMore = (rows.results || []).length > limit;
      const last = page[page.length - 1];
      const nextCursor = hasMore && last
        ? encodeCursor({
          featured: Number(last.featured_until || 0) > timestamp ? 0 : 1,
          publishedAt: Number(last.published_at ?? last.created_at),
          id: last.id,
          asOf: timestamp,
        })
        : null;
      return json({
        ok: true,
        profiles: page.map(row => publicDto(row, gallery.get(row.id))),
        next_cursor: nextCursor,
        has_more: hasMore,
      }, 200, { "Cache-Control": "no-store" });
    }
    if (request.method === "GET" && seg[0] === "campaign-image" && seg.length === 2) {
      checkPublicRate(request, env, "spotlight-campaign-image", 3);
      const campaignId = seg[1]!;
      if (!/^[a-f0-9]{20}$/i.test(campaignId)) return error("Image not found", 404);
      const now = Math.floor(Date.now()/1000);
      const row = await env.DB.prepare(
        "SELECT image_key,image_content_type FROM spotlight_campaigns WHERE id=? AND status='active' AND starts_at<=? AND ends_at>?",
      ).bind(campaignId, now, now).first<any>();
      if (!row?.image_key) return error("Image not found",404);
      const object = await env.BUCKET.get(row.image_key);
      if (!object) return error("Image not found",404);
      return new Response(object.body,{headers:{"Content-Type":row.image_content_type || "image/jpeg","Cache-Control":"public, max-age=300","X-Content-Type-Options":"nosniff"}});
    }
    if (request.method === "GET" && seg[0] === "image" && (seg.length === 2 || seg.length === 3)) {
      // Public profile images read from R2; apply the same abuse-damping policy as other public resources.
      checkPublicRate(request, env, "spotlight-image", 3);
      const profileId = seg[1]!;
      // Profile IDs are generated as 20-character hexadecimal values. Reject malformed path
      // segments before D1 so arbitrary identifiers cannot consume database reads.
      if (!/^[a-f0-9]{20}$/i.test(profileId)) return error("Image not found", 404);
      const position = seg.length === 3 ? Number(seg[2]) : 0;
      if (seg.length === 3 && (!Number.isInteger(position) || position < 1 || position > 4)) return error("Image not found",404);
      const row = position === 0
        ? await env.DB.prepare("SELECT image_key,image_content_type FROM spotlight_profiles WHERE id=? AND status='published' AND (listing_expires_at IS NULL OR listing_expires_at>?)").bind(profileId,now()).first<any>()
        : await env.DB.prepare("SELECT g.image_key,g.image_content_type FROM spotlight_gallery_images g JOIN spotlight_profiles p ON p.id=g.profile_id WHERE g.profile_id=? AND g.position=? AND p.status='published' AND (p.listing_expires_at IS NULL OR p.listing_expires_at>?)").bind(profileId, position, now()).first<any>();
      if (!row?.image_key) return error("Image not found",404);
      const object = await env.BUCKET.get(row.image_key);
      if (!object) return error("Image not found",404);
      return new Response(object.body,{headers:{"Content-Type":row.image_content_type || "image/jpeg","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
    }
    if (request.method === "GET" && seg[0] === "share" && seg.length === 2) {
      checkPublicRate(request, env, "spotlight-share", 2);
      const slug = seg[1]!;
      // Do not truncate untrusted path segments: an oversized slug must be rejected before D1.
      if (slug.length > 60 || !/^[a-z0-9-]+$/.test(slug)) return error("Profile not found", 404);
      const row = await env.DB.prepare("SELECT id,slug,display_name,tagline,description,category,website_url,social_links,download_links,song_metadata,video_metadata,image_key,status,featured_until,created_at FROM spotlight_profiles WHERE slug=? AND status='published' AND (listing_expires_at IS NULL OR listing_expires_at>?)").bind(slug,now()).first<any>();
      if (!row) return error("Profile not found", 404);
      const gallery = await spotlightGalleryByProfile(env, [row.id]);
      const profile = publicDto(row, gallery.get(row.id));
      const origin = "https://www.boztik.com";
      const profileUrl = origin + "/spotlight/profile.html?slug=" + encodeURIComponent(profile.slug);
      const shareUrl = "https://deliver-api.boztik.com/api/public/spotlight/share/" + encodeURIComponent(profile.slug);
      const imageUrl = profile.image_url || origin + "/images/boztik-mark.png";
      const title = clean(profile.display_name, 80) + " — Boztik Spotlight";
      const description = clean(profile.tagline, 180) || clean(profile.description, 180) || "Discover independent businesses and creators on Boztik Spotlight.";
      const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>"\']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"' : "&quot;", "\'": "&#39;" }[char] || char));
      const page =
        '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
        "<title>" + escapeHtml(title) + "</title><meta name=\"description\" content=\"" + escapeHtml(description) + "\">" +
        '<link rel="canonical" href="' + escapeHtml(profileUrl) + '">' +
        '<meta property="og:type" content="profile"><meta property="og:site_name" content="Boztik Spotlight">' +
        '<meta property="og:title" content="' + escapeHtml(title) + '"><meta property="og:description" content="' + escapeHtml(description) + '">' +
        '<meta property="og:url" content="' + escapeHtml(shareUrl) + '"><meta property="og:image" content="' + escapeHtml(imageUrl) + '">' +
        '<meta property="og:image:alt" content="' + escapeHtml(profile.display_name) + ' on Boztik Spotlight">' +
        '<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="' + escapeHtml(title) + '">' +
        '<meta name="twitter:description" content="' + escapeHtml(description) + '"><meta name="twitter:image" content="' + escapeHtml(imageUrl) + '">' +
        '<meta http-equiv="refresh" content="2;url=' + escapeHtml(profileUrl) + '"><meta name="theme-color" content="#080b0d">' +
        '<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#080b0d;color:#f2f5f2;font:16px Inter,system-ui,sans-serif}.card{width:min(520px,calc(100% - 48px));padding:32px;border:1px solid #28332c;border-radius:16px;background:#101719;text-align:center}.mark{color:#8eff3d;font-weight:800;letter-spacing:.16em}.card p{color:#aab7ae;line-height:1.6}.card a{display:inline-block;margin-top:12px;padding:12px 18px;border-radius:8px;background:#8eff3d;color:#0b1207;text-decoration:none;font-weight:800}</style>' +
        '</head><body><main class="card"><div class="mark">BOZTIK SPOTLIGHT</div><h1>' + escapeHtml(profile.display_name) + '</h1><p>' + escapeHtml(description) + '</p><p>Opening this profile…</p><a href="' + escapeHtml(profileUrl) + '">View profile</a></main>' +
        "<script>location.replace(" + JSON.stringify(profileUrl) + ");</script></body></html>";
      return new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" } });
    }
    if (request.method === "GET" && seg[0] === "profile" && seg.length === 2) {
      checkPublicRate(request, env, "spotlight-profile", 2);
      // Slugs are generated from a bounded lowercase ASCII alphabet. Reject malformed path segments
      // before querying D1 so arbitrary/oversized URLs cannot spend database reads.
      const slug = seg[1]!;
      if (slug.length > 60 || !/^[a-z0-9-]+$/.test(slug)) return error("Profile not found", 404);
      const row = await env.DB.prepare("SELECT id,slug,display_name,tagline,description,category,website_url,social_links,download_links,song_metadata,video_metadata,image_key,status,featured_until,created_at FROM spotlight_profiles WHERE slug=? AND status='published' AND (listing_expires_at IS NULL OR listing_expires_at>?)").bind(slug,now()).first<any>();
      if (!row) return error("Profile not found", 404);
      const gallery = await spotlightGalleryByProfile(env, [row.id]);
      return json({ ok: true, profile: publicDto(row, gallery.get(row.id)) }, 200, { "Cache-Control": "no-store" });
    }
    if (request.method === "POST" && seg[0] === "submit" && seg.length === 1) {
      checkPublicRate(request, env, "spotlight-submit", 0.25);
      assertSameSiteOrigin(request, env);
      await checkSpotlightSubmissionRate(request, env);
      const contentType = request.headers.get("Content-Type") || "";
      const isMultipart = contentType.toLowerCase().startsWith("multipart/form-data");
      let b: Record<string, any>;
      let mainImage: File | null = null;
      let showcaseImages: File[] = [];
      let editorialImage: File | null = null;
      if (isMultipart) {
        const contentLength = Number(request.headers.get("Content-Length") || 0);
        if (contentLength > 21 * 1024 * 1024) throw new HttpError(413, "submission_too_large", "All Spotlight images together must be no larger than 20 MB.");
        const form = await request.formData();
        const value = (key: string) => form.get(key);
        let socialLinks: unknown = {};
        const socialText = value("social_links");
        if (typeof socialText === "string" && socialText.trim()) {
          try { socialLinks = JSON.parse(socialText); }
          catch { throw new HttpError(422, "invalid_social_links", "Check the social links and try submitting again."); }
        }
        let downloadLinks: unknown = [];
        const downloadText = value("download_links");
        if (typeof downloadText === "string" && downloadText.trim()) {
          try { downloadLinks = JSON.parse(downloadText); }
          catch { throw new HttpError(422, "invalid_download_links", "Check the download links and try submitting again."); }
        }
        b = {
          display_name: value("display_name"), tagline: value("tagline"), description: value("description"),
          category: value("category"), website_url: value("website_url"), contact_email: value("contact_email"),
          song_url: value("song_url"), video_url: value("video_url"), company_website: value("company_website"),
          consent: value("consent") === "on", social_links: socialLinks, download_links: downloadLinks,
          editorial_opt_in: value("editorial_opt_in") === "on", editorial_category: value("editorial_category"),
          editorial_consent: value("editorial_consent") === "on",
          editorial_story: {
            about: value("story_about"), inspiration: value("story_inspiration"), challenge: value("story_challenge"),
            proud: value("story_proud"), different: value("story_different"), ambitions: value("story_ambitions"),
            advice: value("story_advice"), extra: value("story_extra"),
          },
        };
        const editorialFile = value("editorial_image");
        editorialImage = typeof File !== "undefined" && editorialFile instanceof File && editorialFile.size ? editorialFile : null;
        const primary = value("main_image");
        mainImage = typeof File !== "undefined" && primary instanceof File && primary.size ? primary : null;
        showcaseImages = form.getAll("showcase_images")
          .filter((file): file is File => typeof File !== "undefined" && file instanceof File && file.size > 0);
        if (showcaseImages.length > 2) throw new HttpError(422, "too_many_images", "Choose one main image and no more than two additional images.");
        if (!mainImage) throw new HttpError(422, "main_image_required", "Choose your main logo or profile image first.");
        for (const file of [mainImage, ...showcaseImages, ...(editorialImage ? [editorialImage] : [])]) {
          if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) throw new HttpError(415, "invalid_image_type", "Choose JPG, PNG or WebP images.");
          if (file.size > 5 * 1024 * 1024) throw new HttpError(413, "image_too_large", "Each Spotlight image must be no larger than 5 MB.");
        }
      } else {
        requireJson(request);
        b = await readJson(request, 32 * 1024);
      }
      // Honeypot: silently accept automated submissions without storing them.
      if (clean(b.company_website, 200)) return json({ ok: true });
      const displayName = clean(b.display_name, 80), tagline = clean(b.tagline, 120);
      const description = cleanDescription(b.description), category = clean(b.category, 40);
      const email = clean(b.contact_email, 254).toLowerCase();
      const song = await resolveSongInput(b.song_url);
      const video = resolveVideoInput(b.video_url);
      const website = safeWebsiteUrl(b.website_url);
      const downloadLinks = checkedDownloadLinks(b.download_links);
      if (displayName.length < 2 || tagline.length < 8 || description.length < 30) throw new HttpError(422, "invalid_profile", "Please provide a name, a clear tagline and a description of at least 30 characters.");
      if (!CATEGORIES.has(category)) throw new HttpError(422, "invalid_category", "Choose a valid category.");
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(422, "invalid_email", "Enter a valid contact email, or leave the field blank.");
      if (b.website_url && !website) throw new HttpError(422, "invalid_url", "Website links must use HTTPS.");
      if (b.consent !== true) throw new HttpError(422, "consent_required", "Confirm that you own or are authorised to submit this profile.");
      // Spotlight of the Week is optional. Its fields, consent and photograph are only read (and only required) when the
      // applicant opts in; regular applicants are never blocked by, and nothing is stored from, the editorial section.
      const editorialOptIn = b.editorial_opt_in === true;
      let editorialCategory: string | null = null, editorialStory: string | null = null;
      if (editorialOptIn) {
        if (!isEditorialCategory(b.editorial_category)) throw new HttpError(422, "editorial_category_required", "Choose one Spotlight of the Week category.");
        editorialCategory = b.editorial_category;
        editorialStory = JSON.stringify(checkedEditorialStory(b.editorial_story));
        if (b.editorial_consent !== true) throw new HttpError(422, "editorial_consent_required", "To be considered for Spotlight of the Week, please confirm you consent to your story and photographs being published if you are selected.");
      } else {
        editorialImage = null; // an editorial photograph without an opt-in is ignored, never stored
      }
      const social: Record<string,string> = {};
      if (b.social_links && typeof b.social_links === "object" && !Array.isArray(b.social_links)) {
        for (const key of ["youtube","twitch","instagram","tiktok","facebook","linkedin","x","spotify","pinterest"]) {
          const value = (b.social_links as Record<string,unknown>)[key];
          if (value) {
            const url = safeSocialUrl(key, value);
            if (!url) throw new HttpError(422, "invalid_social_url", `Use a valid HTTPS ${key} link.`);
            social[key] = url;
          }
        }
      }
      const id = ID(), timestamp = now();
      const slug = slugify(displayName) + "-" + id.slice(0, 5);
      // Private owner link: the secret is returned once in this response; only its hash is stored.
      const ownerToken = newOwnerToken();
      const ownerTokenHash = await hashOwnerToken(ownerToken);
      const inserted = await env.DB.prepare(
        `INSERT INTO spotlight_profiles
          (id,slug,display_name,tagline,description,category,contact_email,website_url,social_links,download_links,song_metadata,video_metadata,
           status,application_status,review_expires_at,review_unread,created_at,updated_at,
           owner_token_hash,terms_version,terms_accepted_at,
           editorial_opt_in,editorial_category,editorial_status,editorial_story,editorial_consent_at)
         SELECT ?,?,?,?,?,?,?,?,?,?,?,?,'pending','new',?,1,?,?,?,?,?,?,?,?,?,?
          WHERE NOT EXISTS (
            SELECT 1 FROM spotlight_profiles
             WHERE contact_email=? AND lower(display_name)=lower(?) AND status<>'archived' AND created_at>=?
          )`,
      ).bind(id,slug,displayName,tagline,description,category,email,website,JSON.stringify(social),downloadLinks.length ? JSON.stringify(downloadLinks) : null,song ? JSON.stringify(song) : null,video ? JSON.stringify(video) : null,timestamp + SPOTLIGHT_REVIEW_WINDOW_SECONDS,timestamp,timestamp,ownerTokenHash,SPOTLIGHT_TERMS_VERSION,timestamp,editorialOptIn ? 1 : 0,editorialCategory,editorialOptIn ? "candidate" : "none",editorialStory,editorialOptIn ? timestamp : null,email,displayName,timestamp - SPOTLIGHT_DUPLICATE_WINDOW_SECONDS).run();
      if ((inserted.meta.changes || 0) === 0) {
        return json({
          ok: true,
          duplicate: true,
          message: "A submission with those details was received within the last 72 hours. You can submit again after the 72-hour Spotlight application window has passed.",
        });
      }
      await env.DB.prepare("INSERT INTO spotlight_review_events(id,profile_id,actor,action,from_status,to_status,created_at) VALUES(?,?,?,?,?,?,?)")
        .bind(ID(), id, "applicant", "submitted", "new", "new", timestamp).run();
      if (mainImage) {
        try {
          const requireImageUpload = async (response: Response) => {
            if (response.ok) return;
            const result = await response.json().catch(() => ({})) as { error?: unknown };
            throw new HttpError(response.status, "image_upload_failed", typeof result.error === "string" ? result.error : "The image could not be uploaded.");
          };
          const primaryResponse = await uploadSpotlightImage(new Request(request.url, {
            method: "PUT", headers: { "Content-Type": mainImage.type }, body: mainImage,
          }), env, id);
          await requireImageUpload(primaryResponse);
          for (let index = 0; index < showcaseImages.length; index += 1) {
            const file = showcaseImages[index]!;
            const imageResponse = await uploadSpotlightImage(new Request(request.url, {
              method: "PUT", headers: { "Content-Type": file.type }, body: file,
            }), env, id, index + 1);
            await requireImageUpload(imageResponse);
          }
          if (editorialImage) {
            await requireImageUpload(await uploadSpotlightImage(new Request(request.url, {
              method: "PUT", headers: { "Content-Type": editorialImage.type }, body: editorialImage,
            }), env, id, EDITORIAL_SLOT));
          }
        } catch (uploadError) {
          console.error("[spotlight] public submission image upload failed", uploadError);
          try {
            await deletePendingSpotlightSubmission(env, id);
          } catch (cleanupError) {
            console.error("[spotlight] failed submission cleanup requires reconciliation", cleanupError);
            throw new HttpError(503, "submission_image_cleanup_pending", "Image processing could not finish. Please contact Boztik and include submission reference " + id + ".");
          }
          throw uploadError;
        }
      }
      let notificationQueued = false;
      let notificationSent = false;
      try {
        await enqueueSpotlightEmail(env, id, "new_submission");
        notificationQueued = true;
        notificationSent = (await processSpotlightEmailOutbox(env, 1, id, "new_submission")).sent > 0;
      } catch (notificationError) {
        console.error("[spotlight] owner notification could not be processed", notificationError);
      }
      return json({
        ok: true,
        notification_sent: notificationSent,
        notification_queued: notificationQueued,
        owner_token: ownerToken,
        message: notificationSent
          ? "Your profile has been received. The Boztik team has also been notified."
          : notificationQueued
            ? "Your profile has been safely received for review. The email alert is queued for retry; you do not need to submit it again."
            : "Your profile has been safely received for review, but the email alert could not be queued. You do not need to submit it again."
      }, 201);
    }
    if (seg[0] === "owner" && seg[1] === "gallery") {
      checkPublicRate(request, env, "spotlight-owner-gallery", 1);
      assertSameSiteOrigin(request, env);
      let token: unknown = request.headers.get("X-Spotlight-Owner-Token");
      let body: any = null;
      if (request.method === "POST") {
        requireJson(request);
        body = await readJson(request, 4096);
        token = body.token;
      }
      if (!isOwnerToken(token)) return error("Profile not found", 404);
      const tokenHash = await hashOwnerToken(token);
      const profile = await env.DB.prepare(
        `SELECT p.id,p.status,p.listing_expires_at,m.tier,m.state,m.activated_at,m.expires_at
           FROM spotlight_profiles p
           LEFT JOIN spotlight_memberships m ON m.profile_id=p.id AND m.state='active'
          WHERE p.owner_token_hash=?`,
      ).bind(tokenHash).first<any>();
      if (!profile) return error("Profile not found", 404);
      const tier = effectiveTier(profile.tier ? {
        tier: profile.tier, state: profile.state, activatedAt: profile.activated_at, expiresAt: profile.expires_at,
      } : null, {
        published: profile.status === "published",
        listingExpiresAt: profile.listing_expires_at,
        suspended: profile.status === "archived",
      }, now());
      if (tier !== "premium") throw new HttpError(403, "premium_required", "An active Premium membership is required.");
      if (request.method === "PUT" && seg.length === 3) {
        const position = Number(seg[2]);
        if (!Number.isInteger(position) || position < 1 || position > 4) throw new HttpError(422, "invalid_position", "Gallery position is invalid.");
        return uploadSpotlightImage(request, env, profile.id, position);
      }
      if (request.method === "POST" && seg.length === 2) {
        if (body?.action !== "remove") throw new HttpError(422, "invalid_gallery_action", "Choose remove for a gallery deletion.");
        const position = Number(body.position);
        if (!Number.isInteger(position) || position < 1 || position > 4) throw new HttpError(422, "invalid_position", "Gallery position is invalid.");
        await deleteSpotlightGalleryImage(env, profile.id, position);
        return json({ ok: true, removed: true });
      }
      return error("Not found", 404);
    }
    if (request.method === "POST" && seg[0] === "owner" && (seg.length === 1 || (seg.length === 2 && (seg[1] === "respond" || seg[1] === "analytics")))) {
      checkPublicRate(request, env, "spotlight-owner", seg.length === 1 ? 1 : 0.5);
      assertSameSiteOrigin(request, env); requireJson(request);
      const b = await readJson(request, 4096);
      // Same response for a malformed and an unknown token, so tokens cannot be probed for validity.
      if (!isOwnerToken(b.token)) return error("Application not found", 404);
      const tokenHash = await hashOwnerToken(b.token);
      const row = await env.DB.prepare("SELECT * FROM spotlight_profiles WHERE owner_token_hash=?").bind(tokenHash).first<any>();
      if (!row) return error("Application not found", 404);
      const t = now();
      if (seg[1] === "analytics") {
        // Scoped by construction: the profile is the one whose hashed token matched; no profile ID is read from the request.
        if (ownerStage(row, t) !== "live" && !row.published_at) return json({ ok: true, analytics: null }, 200, { "Cache-Control": "no-store" });
        return json({ ok: true, analytics: await profileAnalytics(env, row.id, parseRange(b.days)) }, 200, { "Cache-Control": "no-store" });
      }
      if (seg.length === 2) {
        const reply = cleanDescription(b.message).slice(0, 1000);
        if (reply.length < 5) throw new HttpError(422, "reply_required", "Write a short reply of at least 5 characters.");
        if (row.application_status !== "under_review" || !awaitingApplicant(row)) throw new HttpError(409, "no_info_requested", "There is no open information request on this application.");
        const result = await env.DB.batch([
          env.DB.prepare("UPDATE spotlight_profiles SET info_response_note=?,info_responded_at=? WHERE id=? AND owner_token_hash=? AND application_status='under_review' AND info_requested_at>COALESCE(info_responded_at,0)").bind(reply, t, row.id, tokenHash),
          env.DB.prepare("INSERT INTO spotlight_review_events(id,profile_id,actor,action,from_status,to_status,reason,created_at) SELECT ?,?,?,?,?,?,?,? WHERE changes()>0").bind(ID(), row.id, "applicant", "info_received", "under_review", "under_review", reply, t),
        ]);
        if ((result[0]?.meta.changes || 0) !== 1) throw new HttpError(409, "no_info_requested", "There is no open information request on this application.");
        try {
          await enqueueSpotlightEmail(env, row.id, "info_received", null, String(t));
          await processSpotlightEmailOutbox(env, 1, row.id, "info_received");
        } catch (emailError) { console.error("[spotlight] info reply notification failed", emailError); }
      }
      const fresh = await env.DB.prepare("SELECT * FROM spotlight_profiles WHERE id=?").bind(row.id).first<any>();
      return json({ ok: true, application: ownerDto(fresh, t) }, 200, { "Cache-Control": "no-store" });
    }
    if (request.method === "POST" && seg[0] === "event" && seg.length === 1) {
      checkPublicRate(request, env, "spotlight-event", 2);
      assertSameSiteOrigin(request, env); requireJson(request);
      const b = await readJson(request, 1024);
      const eventId = clean(b.event_id, 64), profileId = clean(b.profile_id, 32), type = String(b.type);
      const visitorId = clean(b.visitor_id, 64);
      let target = clean(b.target, 12);
      const linkKey = clean(b.link, 32), source = clean(b.source, 12), playId = clean(b.play_id, 56);
      const idOk = /^[a-zA-Z0-9_-]{12,64}$/.test(eventId) && /^[a-f0-9]{20}$/i.test(profileId);
      const typeOk = ["view","click","player","complete"].includes(type)
        && (type !== "view" || /^[a-f0-9-]{36}$/i.test(visitorId))
        && (type !== "view" || !source || SOURCE_BUCKETS.has(source))
        && (type !== "click" || !target || CLICK_TARGETS.has(target))
        && ((type !== "player" && type !== "complete") || /^[a-zA-Z0-9_-]{12,56}$/.test(playId));
      if (!idOk || !typeOk) throw new HttpError(422, "invalid_event", "Invalid analytics event.");
      // Admin previews and automated clients are never counted (checked before any lookup or write).
      if (await analyticsExclusion(request, env)) return json({ ok: true, counted: false });
      const t = now();
      // Player events only exist on the Featured stage, so they additionally require an active feature.
      const profile = await env.DB.prepare(
        "SELECT id,website_url,social_links,download_links,song_metadata,video_metadata FROM spotlight_profiles WHERE id=? AND status='published' AND (listing_expires_at IS NULL OR listing_expires_at>?)" + (type === "player" || type === "complete" ? " AND featured_until>?" : ""),
      ).bind(...(type === "player" || type === "complete" ? [profileId,t,t] : [profileId,t])).first<any>();
      if (!profile) return json({ ok: true, counted: false });
      const d = day(env);
      if (type === "player" || type === "complete") {
        const column = type === "player" ? "player_interactions" : "completed_plays";
        if (type === "complete") {
          const started = await env.DB.prepare("SELECT 1 AS ok FROM spotlight_engagement_events WHERE event_id=? AND profile_id=? AND kind='player'").bind(playId,profileId).first();
          if (!started) return json({ ok: true, counted: false });
        }
        const stored = await env.DB.prepare("INSERT OR IGNORE INTO spotlight_engagement_events(event_id,profile_id,kind,day,created_at) VALUES(?,?,?,?,?)")
          .bind(type === "player" ? playId : playId + "-done", profileId, type, d, t).run();
        const counted = (stored.meta.changes || 0) > 0;
        if (counted) await env.DB.prepare(`INSERT INTO spotlight_daily_metrics(profile_id,day,${column}) VALUES(?,?,1) ON CONFLICT(profile_id,day) DO UPDATE SET ${column}=${column}+1`).bind(profileId,d).run();
        return json({ ok: true, counted });
      }
      const insert = await env.DB.prepare("INSERT OR IGNORE INTO spotlight_events(event_id,profile_id,event_type,day,created_at) VALUES(?,?,?,?,?)").bind(eventId,profileId,type,d,t).run();
      if ((insert.meta.changes || 0) > 0) {
        // A destination that really exists on the profile decides the click type; unknown keys are ignored.
        const link = type === "click" && linkKey && validLinkKey(linkKey, profile) ? linkKey : "";
        // Never trust the client-supplied target for analytics attribution. Only a validated destination key
        // that exists on this profile may determine the website/social/media breakdown.
        const attributedTarget = link ? linkTarget(link) : "";
        await env.DB.prepare(`INSERT INTO spotlight_daily_metrics(profile_id,day,${type === "view" ? "views" : "outbound_clicks"}) VALUES(?,?,1) ON CONFLICT(profile_id,day) DO UPDATE SET ${type === "view" ? "views" : "outbound_clicks"}=${type === "view" ? "views" : "outbound_clicks"}+1`).bind(profileId,d).run();
        if (type === "click" && attributedTarget && attributedTarget !== "other") {
          const column = attributedTarget === "website" ? "website_clicks" : attributedTarget === "social" ? "social_clicks" : "media_clicks";
          await env.DB.prepare(`UPDATE spotlight_daily_metrics SET ${column}=${column}+1 WHERE profile_id=? AND day=?`).bind(profileId,d).run();
        }
        if (link) await recordLinkClick(env, profileId, d, link);
        if (type === "view") {
          await env.DB.prepare("INSERT INTO spotlight_source_daily(profile_id,day,source,views) VALUES(?,?,?,1) ON CONFLICT(profile_id,day,source) DO UPDATE SET views=views+1").bind(profileId,d,source || "direct").run();
          const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(visitorId + ":" + d + ":" + env.AUTH_TOKEN_SALT));
          const visitorKey = Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2, "0")).join("");
          const unique = await env.DB.prepare("INSERT OR IGNORE INTO spotlight_visitors(profile_id,day,visitor_key,created_at) VALUES(?,?,?,?)").bind(profileId,d,visitorKey,t).run();
          if ((unique.meta.changes || 0) > 0) await env.DB.prepare("UPDATE spotlight_daily_metrics SET unique_views=unique_views+1 WHERE profile_id=? AND day=?").bind(profileId,d).run();
        }
      }
      return json({ ok: true, counted: (insert.meta.changes || 0) > 0 });
    }
    if (request.method === "POST" && seg[0] === "impression" && seg.length === 1) {
      checkPublicRate(request, env, "spotlight-impression", 2);
      assertSameSiteOrigin(request, env); requireJson(request);
      const b = await readJson(request, 1024);
      const eventId = clean(b.event_id, 64), profileId = clean(b.profile_id, 32);
      if (!/^[a-zA-Z0-9_-]{12,64}$/.test(eventId) || !/^[a-f0-9]{20}$/i.test(profileId)) throw new HttpError(422, "invalid_event", "Invalid impression event.");
      if (await analyticsExclusion(request, env)) return json({ok:true,counted:false});
      const d = day(env), t = now();
      const placement = b.placement === undefined ? "manual" : clean(b.placement, 16);
      if (placement !== "manual" && placement !== "rotation") {
        throw new HttpError(422, "invalid_impression_placement", "The featured placement type is invalid.");
      }
      // Both scheduled rotation and Command Centre overrides occupy the same active 24-hour feature slot.
      const featured = await env.DB.prepare("SELECT id FROM spotlight_profiles WHERE id=? AND status='published' AND featured_until>? AND (listing_expires_at IS NULL OR listing_expires_at>?)").bind(profileId,t,t).first();
      if (!featured) return json({ok:true,counted:false});
      const insert = await env.DB.prepare("INSERT OR IGNORE INTO spotlight_impressions(event_id,profile_id,day,created_at) VALUES(?,?,?,?)").bind(eventId,profileId,d,t).run();
      if ((insert.meta.changes || 0) > 0) await env.DB.prepare("INSERT INTO spotlight_daily_metrics(profile_id,day,featured_impressions) VALUES(?,?,1) ON CONFLICT(profile_id,day) DO UPDATE SET featured_impressions=featured_impressions+1").bind(profileId,d).run();
      return json({ok:true,counted:(insert.meta.changes || 0)>0});
    }
    return error("Not found", 404);
  });
}

export function handleSpotlightAdmin(request: Request, path: string, env: Env): Promise<Response> {
  return wrap(async () => {
    const actor = await requireSession(request, env);
    const seg = segments(path);
    const membership = await handleSpotlightMembershipAdmin(request, seg, env, actor);
    if (membership) return membership;
    const v2 = await handleSpotlightV2Admin(request, seg, env, actor);
    if (v2) return v2;
    // Explicit editorial action: publish ONE approved, published creator as the main featured creator.
    // Independent of review and approval, which never touch featured state.
    if (seg.length === 1 && seg[0] === "featured" && request.method === "PUT") {
      requireJson(request);
      const b = await readJson(request, 2048);
      const profileId = clean(b.profile_id, 64);
      if (!/^[a-f0-9]{20}$/i.test(profileId)) throw new HttpError(422, "invalid_profile_id", "Choose a profile to feature.");
      if (!Object.prototype.hasOwnProperty.call(b, "expected_current_id")) {
        throw new HttpError(422, "expected_current_required", "State which creator is being replaced (or null for none) so a stale screen cannot overwrite a newer choice.");
      }
      const expectedCurrent = b.expected_current_id === null ? null : clean(b.expected_current_id, 64);
      // Spotlight 2.0: up to four concurrent placements (see lib/spotlight-featured.ts). This legacy endpoint now adds a
      // manual placement; expected_current_id (when not null) must still be featured, and is the one replaced if all
      // four slots are in use, so a stale screen cannot silently overwrite a newer choice.
      const active = await activeFeatured(env);
      if (expectedCurrent !== null && !active.some(slot => slot.id === expectedCurrent)) {
        throw new HttpError(409, "featured_changed", "The featured placements changed since you opened this screen. Refresh and review before replacing.");
      }
      const result = await addFeatured(env, { profileId, days: b.days, replaceId: active.length >= MAX_FEATURED_SLOTS ? expectedCurrent : null });
      return json({ ok: true, featured_id: profileId, replaced_id: result.displaced_id, featured_until: result.featured_until }, 200, { "Cache-Control": "no-store" });
    }
    if (seg.length === 1 && seg[0] === "profile" && request.method === "POST") {
      requireJson(request);
      const b = await readJson(request, 32 * 1024);
      const displayName = clean(b.display_name, 80), tagline = clean(b.tagline, 120);
      const description = cleanDescription(b.description), category = clean(b.category, 40);
      const email = clean(b.contact_email, 254).toLowerCase();
      const website = b.website_url ? safeWebsiteUrl(b.website_url) : null;
      const downloadLinks = checkedDownloadLinks(b.download_links);
      const song = await resolveSongInput(b.song_url);
      const video = resolveVideoInput(b.video_url);
      if (displayName.length < 2 || tagline.length < 8 || description.length < 30) throw new HttpError(422, "invalid_profile", "Please provide a name, a clear tagline and a description of at least 30 characters.");
      if (!CATEGORIES.has(category)) throw new HttpError(422, "invalid_category", "Choose a valid category.");
      // Contact email is optional for admin-created profiles (the column is NOT NULL, so blank is stored as "").
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(422, "invalid_email", "Enter a valid contact email, or leave the field blank.");
      if (b.website_url && !website) throw new HttpError(422, "invalid_url", "Website links must use HTTPS.");
      const social: Record<string,string> = {};
      if (b.social_links && typeof b.social_links === "object" && !Array.isArray(b.social_links)) {
        for (const key of ["youtube","twitch","instagram","tiktok","facebook","linkedin","x","spotify","pinterest"]) {
          const value = (b.social_links as Record<string,unknown>)[key];
          if (value) {
            const url = safeSocialUrl(key, value);
            if (!url) throw new HttpError(422, "invalid_social_url", `Use a valid HTTPS ${key} link.`);
            social[key] = url;
          }
        }
      }
      const id = ID(), timestamp = now(), slug = slugify(displayName) + "-" + id.slice(0, 5);
      await env.DB.prepare(
        "INSERT INTO spotlight_profiles (id,slug,display_name,tagline,description,category,contact_email,website_url,social_links,download_links,song_metadata,video_metadata,status,application_status,review_unread,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'pending','approved',0,?,?)"
      ).bind(id,slug,displayName,tagline,description,category,email,website,JSON.stringify(social),downloadLinks.length ? JSON.stringify(downloadLinks) : null,song ? JSON.stringify(song) : null,video ? JSON.stringify(video) : null,timestamp,timestamp).run();
      const row = await env.DB.prepare("SELECT * FROM spotlight_profiles WHERE id=?").bind(id).first<any>();
      return json({ ok:true, profile:{...publicDto(row, [], { moderator: true }),contact_email:row.contact_email,status:row.status,application_status:row.application_status} }, 201);
    }
    if (!seg.length && request.method === "GET") {
      const rows = await env.DB.prepare(
        "SELECT * FROM spotlight_profiles ORDER BY CASE application_status WHEN 'new' THEN 0 WHEN 'under_review' THEN 1 WHEN 'approved' THEN 2 WHEN 'declined' THEN 3 WHEN 'expired' THEN 4 ELSE 5 END, created_at DESC LIMIT 300",
      ).all<any>();
      const counts = await env.DB.prepare(
        `SELECT SUM(CASE WHEN application_status IN ('new','under_review') THEN 1 ELSE 0 END) AS pending_decision_count,
                SUM(CASE WHEN application_status='new' AND review_unread=1 THEN 1 ELSE 0 END) AS unread_count,
                SUM(CASE WHEN application_status='approved' THEN 1 ELSE 0 END) AS approved_count
           FROM spotlight_profiles`,
      ).first<any>();
      const gallery = await spotlightGalleryByProfile(env, (rows.results || []).map((row: any) => row.id));
      // Spotlight history shown during review: past/planned weekly features and recorded featured exposure.
      const weeklyRows = await env.DB.prepare("SELECT profile_id,week_start,status FROM spotlight_weekly WHERE profile_id IS NOT NULL AND status<>'cancelled' ORDER BY week_start DESC LIMIT 500").all<any>();
      // The review screen only displays the latest 300 applications. Restrict historical exposure aggregation
      // to those same profiles instead of scanning every profile's lifetime metrics on each admin refresh.
      const exposure = await env.DB.prepare(
        `SELECT profile_id,SUM(featured_impressions) AS impressions,MAX(day) AS last_day
           FROM spotlight_daily_metrics
          WHERE featured_impressions>0
            AND profile_id IN (
              SELECT id FROM spotlight_profiles
               ORDER BY CASE application_status WHEN 'new' THEN 0 WHEN 'under_review' THEN 1 WHEN 'approved' THEN 2 WHEN 'declined' THEN 3 WHEN 'expired' THEN 4 ELSE 5 END,
                        created_at DESC
               LIMIT 300
            )
          GROUP BY profile_id`,
      ).all<any>();
      const weeklyBy = new Map<string, Array<{ week_start: string; status: string }>>();
      for (const w of weeklyRows.results || []) weeklyBy.set(w.profile_id, [...(weeklyBy.get(w.profile_id) || []), { week_start: w.week_start, status: w.status }]);
      const exposureBy = new Map<string, any>((exposure.results || []).map((e: any) => [e.profile_id, e]));
      const profiles = (rows.results || []).map((r:any) => ({
        ...publicDto(r, gallery.get(r.id), { moderator: true }),
        published_at:r.published_at ?? null,
        weekly_history: weeklyBy.get(r.id) || [],
        featured_impressions_total: Number(exposureBy.get(r.id)?.impressions || 0),
        featured_last_day: exposureBy.get(r.id)?.last_day || null,
        contact_email:r.contact_email,
        status:r.status,
        application_status:r.application_status,
        updated_at:r.updated_at,
        review_unread:Boolean(r.review_unread),
        review_expires_at:r.review_expires_at,
        listing_expires_at:r.listing_expires_at,
        decline_reason:r.decline_reason,
        terms_version:r.terms_version,
        terms_accepted_at:r.terms_accepted_at,
        placement_plan:r.placement_plan,
        info_request_note:r.info_request_note,
        info_requested_at:r.info_requested_at,
        info_response_note:r.info_response_note,
        info_responded_at:r.info_responded_at,
        awaiting_applicant:awaitingApplicant(r) && r.application_status === "under_review",
        gallery_positions:(gallery.get(r.id) || []).map((image: any) => Number(image.position)),
        invalid_social_links: invalidSocialLinkKeys(r.social_links),
        // Spotlight 2.0 (additive): editorial application state, featured placement source and archive/redaction markers.
        editorial_opt_in: Boolean(r.editorial_opt_in),
        editorial_status: r.editorial_status || "none",
        editorial_category: r.editorial_category || null,
        featured_source: r.featured_source || null,
        archived_at: r.archived_at ?? null,
        redacted_at: r.redacted_at ?? null,
      }));
      return json({
        ok: true,
        profiles,
        unread_count: Number(counts?.unread_count || 0),
        pending_decision_count: Number(counts?.pending_decision_count || 0),
        approved_count: Number(counts?.approved_count || 0),
      });
    }
    if (seg.length === 3 && seg[0] === "profile" && seg[2] === "review" && request.method === "PATCH") {
      requireJson(request);
      const body = await readJson(request, 4096);
      const action = clean(body.action, 24);
      const old = await env.DB.prepare("SELECT * FROM spotlight_profiles WHERE id=?").bind(seg[1]).first<any>();
      if (!old) return error("Profile not found", 404);
      const timestamp = now();
      const fromStatus = String(old.application_status || (old.status === "published" ? "published" : "new"));
      if (action === "mark_read") {
        if (fromStatus !== "new" || !old.review_unread) return json({ ok: true, unread: false });
        const result = await env.DB.batch([
          env.DB.prepare("UPDATE spotlight_profiles SET review_unread=0 WHERE id=? AND application_status='new' AND review_unread=1").bind(seg[1]),
          env.DB.prepare(
            "INSERT INTO spotlight_review_events(id,profile_id,actor,action,from_status,to_status,created_at) SELECT ?,?,?,?,?,?,? WHERE changes()>0",
          ).bind(ID(),seg[1],actor,"mark_read",fromStatus,fromStatus,timestamp),
        ]);
        if ((result[0]?.meta.changes || 0) !== 1) return error("Profile changed during review. Refresh and try again.", 409);
        return json({ ok: true, unread: false });
      }

      let toStatus: string;
      let updateSql: string;
      let updateArgs: unknown[];
      let reason: string | null = null;
      if (action === "start_review" && fromStatus === "new") {
        toStatus = "under_review";
        updateSql = "UPDATE spotlight_profiles SET application_status='under_review',review_unread=0,reviewed_at=COALESCE(reviewed_at,?) WHERE id=? AND application_status='new'";
        updateArgs = [timestamp,seg[1]];
      } else if (action === "request_info" && ["new","under_review"].includes(fromStatus)) {
        reason = cleanDescription(body.note).slice(0, 1000);
        if (reason.length < 10) throw new HttpError(422, "info_note_required", "Say what you need from the applicant (at least 10 characters).");
        toStatus = "under_review";
        updateSql = "UPDATE spotlight_profiles SET application_status='under_review',review_unread=0,reviewed_at=COALESCE(reviewed_at,?),info_request_note=?,info_requested_at=MAX(?,COALESCE(info_responded_at,0)+1) WHERE id=? AND application_status IN ('new','under_review')";
        updateArgs = [timestamp,reason,timestamp,seg[1]];
      } else if (action === "approve" && ["new","under_review"].includes(fromStatus)) {
        toStatus = "approved";
        updateSql = "UPDATE spotlight_profiles SET application_status='approved',review_unread=0,review_expires_at=?,reviewed_at=COALESCE(reviewed_at,?),decided_at=? WHERE id=? AND application_status IN ('new','under_review')";
        updateArgs = [timestamp + SPOTLIGHT_REVIEW_WINDOW_SECONDS,timestamp,timestamp,seg[1]];
      } else if (action === "decline" && ["new","under_review"].includes(fromStatus)) {
        reason = cleanDescription(body.reason).slice(0, 1000);
        if (reason.length < 10) throw new HttpError(422, "decline_reason_required", "Provide a clear decline reason of at least 10 characters.");
        toStatus = "declined";
        updateSql = "UPDATE spotlight_profiles SET application_status='declined',review_unread=0,decline_reason=?,review_expires_at=?,reviewed_at=COALESCE(reviewed_at,?),decided_at=? WHERE id=? AND application_status IN ('new','under_review')";
        updateArgs = [reason,timestamp + 7 * 86400,timestamp,timestamp,seg[1]];
      } else {
        throw new HttpError(409, "invalid_review_transition", "This application can no longer make that review transition. Refresh the queue and try again.");
      }

      const statements = [
        env.DB.prepare(updateSql).bind(...updateArgs),
        env.DB.prepare(
          "INSERT INTO spotlight_review_events(id,profile_id,actor,action,from_status,to_status,reason,created_at) SELECT ?,?,?,?,?,?,?,? WHERE changes()>0",
        ).bind(ID(),seg[1],actor,action,fromStatus,toStatus,reason,timestamp),
      ];
      const result = await env.DB.batch(statements);
      if ((result[0]?.meta.changes || 0) !== 1) return error("Profile changed during review. Refresh and try again.", 409);
      const emailKind = action === "request_info" ? "info_requested" : action === "approve" ? "approved" : null; // declines stay an administrator-written email draft (existing, tested behaviour)
      let emailQueued = false;
      if (emailKind && old.contact_email) {
        try {
          await enqueueSpotlightEmail(env, seg[1]!, emailKind, null, emailKind === "info_requested" ? String(timestamp) : "");
          emailQueued = true;
          await processSpotlightEmailOutbox(env, 1, seg[1]!, emailKind);
        } catch (emailError) { console.error("[spotlight] applicant email could not be processed", emailError); }
      }
      return json({ ok: true, application_status: toStatus, email_available: Boolean(old.contact_email), email_queued: emailQueued });
    }
    if (seg.length === 3 && seg[0] === "profile" && seg[2] === "events" && request.method === "GET") {
      const events = await env.DB.prepare("SELECT id,actor,action,from_status,to_status,reason,created_at FROM spotlight_review_events WHERE profile_id=? ORDER BY created_at DESC, rowid DESC LIMIT 100").bind(seg[1]).all<any>();
      return json({ ok: true, events: events.results || [] }, 200, { "Cache-Control": "no-store" });
    }
    if (seg.length === 3 && seg[0] === "profile" && seg[2] === "image" && request.method === "PUT") return uploadSpotlightImage(request,env,seg[1]!);
    if (seg.length === 4 && seg[0] === "profile" && seg[2] === "gallery" && /^[1-4]$/.test(seg[3]!) && request.method === "PUT") return uploadSpotlightImage(request,env,seg[1]!,Number(seg[3]));
    if (seg.length === 4 && seg[0] === "profile" && seg[2] === "gallery" && /^[1-4]$/.test(seg[3]!) && request.method === "DELETE") {
      await deleteSpotlightGalleryImage(env,seg[1]!,Number(seg[3]));
      return json({ok:true});
    }
    if (seg.length === 3 && seg[0] === "profile" && seg[2] === "image" && request.method === "GET") {
      const row=await env.DB.prepare("SELECT image_key,image_content_type FROM spotlight_profiles WHERE id=?").bind(seg[1]).first<any>();
      if(!row?.image_key)return error("Image not found",404);
      const object=await env.BUCKET.get(row.image_key);
      if(!object)return error("Image not found",404);
      return new Response(object.body,{headers:{"Content-Type":row.image_content_type || "image/jpeg","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
    }
    if (seg.length === 4 && seg[0] === "profile" && seg[2] === "gallery" && /^[1-4]$/.test(seg[3]!) && request.method === "GET") {
      const row=await env.DB.prepare("SELECT image_key,image_content_type FROM spotlight_gallery_images WHERE profile_id=? AND position=?").bind(seg[1],Number(seg[3])).first<any>();
      if(!row?.image_key)return error("Image not found",404);
      const object=await env.BUCKET.get(row.image_key);
      if(!object)return error("Image not found",404);
      return new Response(object.body,{headers:{"Content-Type":row.image_content_type || "image/jpeg","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
    }
    if (seg.length === 2 && seg[0] === "profile" && request.method === "PATCH") {
      requireJson(request); const b = await readJson(request, 32 * 1024);
      const old = await env.DB.prepare("SELECT * FROM spotlight_profiles WHERE id=?").bind(seg[1]).first<any>();
      if (!old) return error("Profile not found",404);
      if (b.status !== undefined && !["pending","published","archived"].includes(String(b.status))) {
        throw new HttpError(422, "invalid_status", "Choose pending, published or archived.");
      }
      const status = b.status === undefined ? old.status : String(b.status);
      const applicationStatus = String(old.application_status || (old.status === "published" ? "published" : "new"));
      const displayName = b.display_name === undefined ? old.display_name : clean(b.display_name, 80);
      const tagline = b.tagline === undefined ? old.tagline : clean(b.tagline, 120);
      const description = b.description === undefined ? old.description : cleanDescription(b.description);
      const category = b.category === undefined ? old.category : clean(b.category, 40);
      const contactEmail = b.contact_email === undefined ? old.contact_email : clean(b.contact_email, 254).toLowerCase();
      const website = b.website_url === undefined ? old.website_url : (b.website_url ? safeWebsiteUrl(b.website_url) : null);
      const downloadLinks = b.download_links === undefined ? normalizeDownloadLinks(old.download_links) : checkedDownloadLinks(b.download_links);
      const song = b.song_url === undefined ? normalizeSong(old.song_metadata) : await resolveSongInput(b.song_url);
      const video = b.video_url === undefined ? normalizeVideo(old.video_metadata) : resolveVideoInput(b.video_url);
      const social = b.social_links === undefined ? publicSocialLinks(old.social_links) : checkedSocialLinks(b.social_links);
      if (displayName.length < 2 || tagline.length < 8 || description.length < 30 || !CATEGORIES.has(category)) throw new HttpError(422, "invalid_profile", "Check the name, tagline, description and category.");
      if (b.contact_email !== undefined && contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) throw new HttpError(422, "invalid_email", "Enter a valid contact email, or leave the field blank.");
      if (b.website_url && !website) throw new HttpError(422, "invalid_url", "Website links must use HTTPS.");
      if (b.featured === true && status !== "published") throw new HttpError(422, "feature_requires_published", "Publish the profile before featuring it.");
      if (status === "published" && !["approved","published"].includes(applicationStatus)) {
        throw new HttpError(409, "application_not_approved", "Approve this application in the review queue before publishing it.");
      }
      const updated = now();
      // Featured state only changes when this request says so explicitly (featured: true | false) or the profile is
      // unpublished. Saving, editing, approving or publishing a profile leaves the current featured creator alone.
      // Spotlight 2.0: `featured: true` adds a manual placement AFTER the save (up to four slots, see addFeatured);
      // it no longer retires the other featured profiles.
      const featured = status !== "published" ? null : b.featured === true ? old.featured_until : b.featured === false ? null : old.featured_until;
      if (status === "published" && old.status === "published" && old.listing_expires_at
        && Number(old.listing_expires_at) <= updated && (b.status === "published" || b.featured === true)) {
        throw new HttpError(409, "listing_expired", "This listing has expired and cannot be republished or featured.");
      }
      if (status === "published" && b.featured === true) {
        const active = await activeFeatured(env);
        if (active.length >= MAX_FEATURED_SLOTS && !active.some(slot => slot.id === seg[1] || slot.source === "auto")) {
          throw new HttpError(409, "featured_full", `All ${MAX_FEATURED_SLOTS} featured placements are in use. Remove or replace one first.`);
        }
      }
      const nextApplicationStatus = status === "published" ? "published" : applicationStatus;
      // Feature rotation never changes the original 30-day listing expiry.
      const listingExpiresAt = status !== "published" ? null
        : old.status === "published" ? old.listing_expires_at
        : updated + SPOTLIGHT_TERM_SECONDS;
      const statements: D1PreparedStatement[] = [];
            statements.push(
        env.DB.prepare(
          "UPDATE spotlight_profiles SET display_name=?,tagline=?,description=?,category=?,contact_email=?,website_url=?,social_links=?,download_links=?,song_metadata=?,video_metadata=?,status=?,application_status=?,review_expires_at=CASE WHEN ?='published' THEN NULL ELSE review_expires_at END,listing_expires_at=?,featured_until=?,updated_at=?,published_at=CASE WHEN ?='published' THEN COALESCE(published_at,?) ELSE published_at END WHERE id=?",
        ).bind(displayName,tagline,description,category,contactEmail,website,JSON.stringify(social),downloadLinks.length ? JSON.stringify(downloadLinks) : null,song ? JSON.stringify(song) : null,video ? JSON.stringify(video) : null,status,nextApplicationStatus,status,listingExpiresAt,featured,updated,status,updated,seg[1])
      );
      if (status === "published" && old.status !== "published") {
        statements.push(env.DB.prepare(
          "INSERT INTO spotlight_review_events(id,profile_id,actor,action,from_status,to_status,created_at) SELECT ?,?,?,'publish',?,'published',? WHERE changes()>0",
        ).bind(ID(),seg[1],actor,applicationStatus,updated));
      }
      await env.DB.batch(statements);
      if (status === "published" && b.featured === true) await addFeatured(env, { profileId: seg[1]!, days: b.featured_days });
      const row = await env.DB.prepare("SELECT * FROM spotlight_profiles WHERE id=?").bind(seg[1]).first<any>();
      return json({
        ok:true,
        profile:{
          ...publicDto(row, [], { moderator: true }),
          contact_email:row.contact_email,
          status:row.status,
          application_status:row.application_status,
          listing_expires_at:row.listing_expires_at,
        },
      });
    }
    if (seg.length === 2 && seg[0] === "profile" && request.method === "DELETE") {
      const old=await env.DB.prepare("SELECT image_key,image_size,editorial_image_key FROM spotlight_profiles WHERE id=?").bind(seg[1]).first<any>();
      if (!old) return error("Profile not found", 404);
      const galleryRows = await env.DB.prepare("SELECT image_key FROM spotlight_gallery_images WHERE profile_id=?").bind(seg[1]).all<any>();
      const allKeys = [old.image_key, old.editorial_image_key, ...(galleryRows.results || []).map((image: any) => image.image_key)].filter(Boolean);
      // Images an approved Spotlight of the Week archive entry references are a permanent public record: never delete them.
      const keptKeys = await weeklyProtectedKeys(env, allKeys);
      const imageKeys = allKeys.filter((key: string) => !keptKeys.has(key));
      for (const imageKey of imageKeys) {
        try {
          await env.BUCKET.delete(imageKey);
        } catch (e) {
          console.error("[spotlight] profile gallery image delete failed", e);
          await markUncertain(env, "spotlight_profile_image_delete_failed");
          throw new HttpError(503, "image_delete_unverified", "A profile image could not be safely deleted. Storage verification has been scheduled.");
        }
      }
      let deleted;
      try {
        deleted = await env.DB.prepare(
          "DELETE FROM spotlight_profiles WHERE id=? AND image_key IS ?",
        ).bind(seg[1], old.image_key ?? null).run();
      } catch (e) {
        console.error("[spotlight] profile deletion could not be committed after image removal", e);
        await markUncertain(env, "spotlight_profile_delete_commit_failed");
        throw new HttpError(503, "profile_delete_unverified", "The images were removed but the profile deletion could not be confirmed. Storage verification has been scheduled.");
      }
      if ((deleted.meta.changes || 0) !== 1) {
        if (imageKeys.length) await reconcileSpotlightImageStorage(env, "spotlight_profile_delete_conflict");
        return error("Profile changed during deletion. Refresh and try again.", 409);
      }
      if (imageKeys.length) await reconcileSpotlightImageStorage(env, "spotlight_profile_deleted");
      return json({ ok:true });
    }
    if (seg.length === 3 && seg[0] === "profile" && seg[2] === "analytics" && request.method === "GET") {
      const exists = await env.DB.prepare("SELECT id FROM spotlight_profiles WHERE id=?").bind(seg[1]).first();
      if (!exists) return error("Profile not found", 404);
      return json({ ok: true, analytics: await profileAnalytics(env, seg[1]!, parseRange(new URL(request.url).searchParams.get("days"))) }, 200, { "Cache-Control": "no-store" });
    }
    // Client performance report: JSON for the Command Centre, or a downloadable PDF / CSV.
    if (seg.length === 3 && seg[0] === "profile" && seg[2] === "report" && request.method === "GET") {
      const query = new URL(request.url).searchParams;
      const format = query.get("format") || "json";
      if (!["json", "pdf", "csv"].includes(format)) throw new HttpError(422, "invalid_format", "Choose json, pdf or csv.");
      const report = await spotlightReport(env, seg[1]!, query);
      if (format === "json") return json({ ok: true, report }, 200, { "Cache-Control": "no-store" });
      const filename = `boztik-spotlight-${report.profile.slug.replace(/[^a-z0-9-]/gi, "")}-${report.period.from}-to-${report.period.to}.${format}`;
      const body = format === "csv" ? reportCsv(report) : await renderReportPdf(report, await reportLogo(env));
      return new Response(body, { headers: {
        "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
      } });
    }
    if (seg.length === 1 && seg[0] === "analytics" && request.method === "GET") {
      const q = new URL(request.url).searchParams;
      const today = localDay(env);
      const addDay = (value: string, delta: number) => new Date(Date.parse(value + "T00:00:00Z") + delta * 86400000).toISOString().slice(0, 10);
      const period = q.get("period") || "30d";
      let from = q.get("from") || "";
      let to = q.get("to") || today;
      let key = period;
      if (from || q.has("to")) {
        key = "custom";
        const realDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v + "T00:00:00Z")) && new Date(Date.parse(v + "T00:00:00Z")).toISOString().slice(0,10) === v;
        if (!realDay(from) || !realDay(to) || from > to || to > today || (Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86400000 > 365) {
          throw new HttpError(422, "invalid_analytics_range", "Choose a valid Spotlight analytics date range of up to 366 days.");
        }
      } else if (period === "today") from = today;
      else if (period === "7d") from = addDay(today, -6);
      else if (period === "90d") from = addDay(today, -89);
      else if (period === "all") from = "2020-01-01";
      else { key = "30d"; from = addDay(today, -29); }
      const [rows, sourceRows] = await Promise.all([
        env.DB.prepare(
          "SELECT p.id,p.slug,p.display_name,p.category,p.editorial_opt_in,p.status,p.application_status,p.created_at,p.published_at,p.listing_expires_at,CASE WHEN p.featured_until>? THEN 1 ELSE 0 END featured,COALESCE(SUM(m.views),0) views,COALESCE(SUM(m.unique_views),0) unique_views,COALESCE(SUM(m.outbound_clicks),0) outbound_clicks,COALESCE(SUM(m.featured_impressions),0) featured_impressions,COALESCE(SUM(m.website_clicks),0) website_clicks,COALESCE(SUM(m.social_clicks),0) social_clicks,COALESCE(SUM(m.media_clicks),0) media_clicks,COALESCE(SUM(m.player_interactions),0) player_interactions,COALESCE(SUM(m.completed_plays),0) completed_plays FROM spotlight_profiles p LEFT JOIN spotlight_daily_metrics m ON m.profile_id=p.id AND m.day>=? AND m.day<=? GROUP BY p.id ORDER BY CASE WHEN p.application_status IN ('new','under_review','approved') AND p.status<>'published' THEN 0 ELSE 1 END, p.created_at DESC LIMIT 200"
        ).bind(now(), from, to).all<any>(),
        env.DB.prepare(
          `SELECT s.profile_id,s.source,SUM(s.views) views
           FROM spotlight_source_daily s
          WHERE s.day>=? AND s.day<=?
            AND s.profile_id IN (
              SELECT id FROM spotlight_profiles
              ORDER BY CASE WHEN application_status IN ('new','under_review','approved') AND status<>'published' THEN 0 ELSE 1 END,
                       created_at DESC
              LIMIT 200
            )
          GROUP BY s.profile_id,s.source`
        ).bind(from, to).all<any>(),
      ]);
      const sourcesByProfile = new Map<string, Array<{source:string;views:number}>>();
      for (const row of sourceRows.results || []) {
        const list = sourcesByProfile.get(row.profile_id) || [];
        list.push({ source: row.source, views: Number(row.views || 0) });
        sourcesByProfile.set(row.profile_id, list);
      }
      const profiles = (rows.results || []).map((p: any) => ({
        ...p,
        featured: Number(p.featured) === 1,
        views: Number(p.views || 0), unique_views: Number(p.unique_views || 0),
        outbound_clicks: Number(p.outbound_clicks || 0), featured_impressions: Number(p.featured_impressions || 0),
        website_clicks: Number(p.website_clicks || 0), social_clicks: Number(p.social_clicks || 0),
        media_clicks: Number(p.media_clicks || 0), player_interactions: Number(p.player_interactions || 0),
        completed_plays: Number(p.completed_plays || 0), sources: sourcesByProfile.get(p.id) || [],
      }));
      const sum = (field: string) => profiles.reduce((total: number, p: any) => total + Number(p[field] || 0), 0);
      const pending = profiles.filter((p: any) => ["new","under_review"].includes(p.application_status) && p.status !== "published").length;
      const unpublished = profiles.filter((p: any) => p.status !== "published" && p.status !== "archived" && !["declined","expired"].includes(p.application_status)).length;
      const pageRows = await env.DB.prepare("SELECT page,SUM(views) AS views FROM page_analytics WHERE page IN ('spotlight','spotlight_submit') AND day>=? AND day<=? GROUP BY page").bind(from, to).all<any>();
      const pageViews = new Map<string, number>((pageRows.results || []).map((r: any) => [r.page, Number(r.views || 0)]));
      return json({
        ok:true, period:{ key, since:from, until:to },
        pages:{ directory_views: pageViews.get("spotlight") || 0, submit_views: pageViews.get("spotlight_submit") || 0 },
        summary:{ profiles:profiles.length, pending, unpublished, published:profiles.filter((p: any) => p.status === "published").length,
          featured:profiles.filter((p: any) => p.featured).length, views:sum("views"), unique_views:sum("unique_views"),
          featured_impressions:sum("featured_impressions"), outbound_clicks:sum("outbound_clicks"),
          website_clicks:sum("website_clicks"), social_clicks:sum("social_clicks"), media_clicks:sum("media_clicks"),
          player_interactions:sum("player_interactions"), completed_plays:sum("completed_plays") },
        profiles,
      }, 200, { "Cache-Control":"no-store" });
    }
    return error("Not found",404);
  });
}

/** The public site logo for report headers. The report is still produced (text wordmark only) if it cannot be read. */
async function reportLogo(env: Env): Promise<Uint8Array | null> {
  try {
    const response = await fetch(env.PUBLIC_ORIGIN + "/images/logo.png", { signal: AbortSignal.timeout(3000) });
    if (!response.ok) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    return bytes.length <= 512 * 1024 ? bytes : null;
  } catch { return null; }
}

// Spotlight images share the existing atomic storage ledger and the same 3 GiB ceiling as Deliver.
async function releaseSpotlightImagePending(env: Env, uploadId: string, size: number): Promise<void> {
  try {
    await releaseStoredPending(env, uploadId, size);
  } catch (e) {
    console.error("[spotlight] image deletion accounting failed", e);
    await markUncertain(env, "spotlight_image_storage_release_failed");
    throw new HttpError(503, "storage_accounting_unverified", "The image was deleted, but storage accounting needs verification. Uploads are paused until it is reconciled.");
  }
}

async function reconcileSpotlightImageStorage(env: Env, reason: string): Promise<void> {
  await markUncertain(env, reason);
  try {
    const result = await reconcileStorage(env);
    if (result.deferred || result.state.needs_reconcile === 1) {
      throw new Error("Storage reconciliation was deferred while another upload is in progress.");
    }
  } catch (e) {
    console.error("[spotlight] image deletion storage reconciliation failed", e);
    await markUncertain(env, "spotlight_image_storage_reconcile_failed");
    throw new HttpError(503, "storage_accounting_unverified", "The profile image was deleted, but shared storage accounting still needs verification. Uploads are paused until it is reconciled.");
  }
}

async function deleteSpotlightGalleryImage(env: Env, profileId: string, position: number): Promise<void> {
  const image = await env.DB.prepare(
    "SELECT image_key FROM spotlight_gallery_images WHERE profile_id=? AND position=?",
  ).bind(profileId, position).first<{ image_key: string }>();
  if (!image) throw new HttpError(404, "image_not_found", "Image not found.");
  try {
    await env.BUCKET.delete(image.image_key);
  } catch (e) {
    console.error("[spotlight] gallery image delete failed", e);
    await markUncertain(env, "spotlight_gallery_image_delete_failed");
    throw new HttpError(503, "image_delete_unverified", "The image could not be safely deleted. Storage verification has been scheduled.");
  }
  let deleted;
  try {
    deleted = await env.DB.prepare(
      "DELETE FROM spotlight_gallery_images WHERE profile_id=? AND position=? AND image_key=?",
    ).bind(profileId, position, image.image_key).run();
  } catch (e) {
    console.error("[spotlight] gallery image metadata deletion failed after R2 removal", e);
    await reconcileSpotlightImageStorage(env, "spotlight_gallery_image_metadata_delete_failed");
    throw new HttpError(503, "image_delete_unverified", "The image was removed but its profile data could not be updated. Refresh and check again.");
  }
  if ((deleted.meta.changes || 0) !== 1) {
    await reconcileSpotlightImageStorage(env, "spotlight_gallery_image_changed_during_delete");
    throw new HttpError(409, "image_changed", "The image changed during deletion. Refresh and try again.");
  }
  await reconcileSpotlightImageStorage(env, "spotlight_gallery_image_deleted");
}

async function deletePendingSpotlightSubmission(env: Env, profileId: string): Promise<void> {
  const profile = await env.DB.prepare(
    "SELECT image_key,editorial_image_key FROM spotlight_profiles WHERE id=? AND status='pending'",
  ).bind(profileId).first<{ image_key: string | null; editorial_image_key: string | null }>();
  if (!profile) throw new HttpError(409, "submission_no_longer_pending", "The submitted profile is no longer pending review.");
  const gallery = await env.DB.prepare(
    "SELECT image_key FROM spotlight_gallery_images WHERE profile_id=?",
  ).bind(profileId).all<{ image_key: string }>();
  const keys = [profile.image_key, profile.editorial_image_key, ...(gallery.results || []).map(image => image.image_key)].filter((key): key is string => Boolean(key));
  for (const key of keys) {
    try {
      await env.BUCKET.delete(key);
    } catch (e) {
      console.error("[spotlight] failed submission image cleanup failed", e);
      await markUncertain(env, "spotlight_submission_image_cleanup_failed");
      throw new HttpError(503, "submission_image_cleanup_pending", "The uploaded images could not be safely removed. Storage verification has been scheduled.");
    }
  }
  let deleted;
  try {
    deleted = await env.DB.prepare(
      "DELETE FROM spotlight_profiles WHERE id=? AND status='pending' AND image_key IS ? AND NOT EXISTS (SELECT 1 FROM spotlight_gallery_images WHERE profile_id=?)",
    ).bind(profileId, profile.image_key, profileId).run();
  } catch (e) {
    console.error("[spotlight] pending submission deletion failed after image cleanup", e);
    if (keys.length) await reconcileSpotlightImageStorage(env, "spotlight_submission_delete_failed");
    throw new HttpError(503, "submission_cleanup_pending", "The images were removed but the queued submission could not be deleted.");
  }
  if ((deleted.meta.changes || 0) !== 1) {
    await reconcileSpotlightImageStorage(env, "spotlight_submission_cleanup_conflict");
    throw new HttpError(409, "submission_cleanup_conflict", "The submission changed during image cleanup.");
  }
  if (keys.length) await reconcileSpotlightImageStorage(env, "spotlight_submission_images_removed");
}

async function rollbackSpotlightUpload(env: Env, uploadId: string, key: string, size: number): Promise<void> {
  try {
    await env.BUCKET.delete(key);
  } catch (e) {
    console.error("[spotlight] upload cleanup failed; retaining shared storage accounting", e);
    try {
      const pending = await getPendingUpload(env, uploadId);
      if (pending?.state === "stored") await holdStoredUploadReservation(env, uploadId, size);
    } catch (holdError) {
      console.error("[spotlight] unable to retain the upload reservation after cleanup failure", holdError);
    }
    await markUncertain(env, "spotlight_image_upload_cleanup_failed");
    return;
  }

  try {
    const pending = await getPendingUpload(env, uploadId);
    if (pending?.state === "stored") {
      await releaseStoredPending(env, uploadId, size);
    } else if (pending && (pending.state === "reserved" || pending.state === "uploading")) {
      await releaseReservation(env, uploadId, size);
    } else {
      await markUncertain(env, "spotlight_image_upload_ledger_missing");
    }
  } catch (e) {
    console.error("[spotlight] upload rollback accounting failed", e);
    await markUncertain(env, "spotlight_image_upload_rollback_failed");
  }
}

export async function uploadSpotlightImage(request:Request,env:Env,profileId:string,position=0):Promise<Response>{
  if(!/^[a-f0-9]{20}$/i.test(profileId))return error("Profile not found",404);
  if(!Number.isInteger(position)||!(position===EDITORIAL_SLOT||(position>=0&&position<=4)))return error("Image slot not found",404);
  const profile=await env.DB.prepare("SELECT id,image_key,image_size,editorial_image_key,editorial_image_size,application_status FROM spotlight_profiles WHERE id=?").bind(profileId).first<any>();
  if(!profile)return error("Profile not found",404);
  if(["declined","expired"].includes(String(profile.application_status)))return error("This application is no longer accepting image changes.",409);
  const previous = position === 0
    ? profile
    : position === EDITORIAL_SLOT
      ? { image_key: profile.editorial_image_key, image_size: profile.editorial_image_size }
      : await env.DB.prepare("SELECT image_key,image_size FROM spotlight_gallery_images WHERE profile_id=? AND position=?").bind(profileId,position).first<any>();
  const previousKey=previous?.image_key??null,previousSize=Number(previous?.image_size||0);
  const contentType=request.headers.get("Content-Type")||"";
  const type=contentType.split(";")[0]?.trim().toLowerCase()||"";
  const declaredHeader=request.headers.get("Content-Length");
  const declared=declaredHeader===null?null:Number(declaredHeader);
  const maxBytes=5*1024*1024;
  if(!["image/jpeg","image/png","image/webp"].includes(type))throw new HttpError(415,"invalid_image_type","Choose a JPG, PNG or WebP image.");
  if(declared!==null&&(!Number.isInteger(declared)||declared<1||declared>maxBytes))throw new HttpError(413,"image_too_large","Spotlight images must be no larger than 5 MB.");
  const reader=request.body?.getReader();
  if(!reader)throw new HttpError(422,"empty_image","Choose an image to upload.");
  const chunks:Uint8Array[]=[];let total=0;
  for(;;){
    const part=await reader.read();
    if(part.done)break;
    total+=part.value.byteLength;
    if(total>maxBytes){await reader.cancel();throw new HttpError(413,"image_too_large","Spotlight images must be no larger than 5 MB.");}
    chunks.push(part.value);
  }
  if(total<1)throw new HttpError(422,"empty_image","Choose an image to upload.");
  if(declared!==null&&total!==declared)throw new HttpError(422,"image_size_mismatch","The uploaded image size could not be verified.");
  const bytes=new Uint8Array(total);let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  const valid=type==="image/jpeg"
    ? bytes.length>=4&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255&&bytes[bytes.length-2]===255&&bytes[bytes.length-1]===217
    : type==="image/png"
      ? bytes.length>=20&&bytes[0]===137&&bytes[1]===80&&bytes[2]===78&&bytes[3]===71&&new TextDecoder().decode(bytes.slice(-8,-4))==="IEND"
      : bytes.length>=12&&new TextDecoder().decode(bytes.slice(0,4))==="RIFF"&&new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint32(4,true)+8===bytes.length&&new TextDecoder().decode(bytes.slice(8,12))==="WEBP";
  if(!valid)throw new HttpError(422,"invalid_image","The file contents do not match the selected image type.");
  const dimensions = readImageDimensions(bytes,type);
  if (!dimensions || dimensions.width < 1 || dimensions.height < 1) {
    throw new HttpError(422,"invalid_image_dimensions","The image dimensions could not be verified.");
  }
  if (Math.max(dimensions.width,dimensions.height) > 2000) {
    throw new HttpError(422,"image_dimensions_too_large","Resize images so their longest side is no more than 2,000 pixels.");
  }
  const uploadId=crypto.randomUUID().replace(/-/g,"").slice(0,16),fileId=crypto.randomUUID().replace(/-/g,"").slice(0,16),key="spotlight/"+profileId+"/"+uploadId;
  await reserveUpload(env,{uploadId,deliveryId:profileId,fileId,r2Key:key,fileName:"spotlight-profile-image",fileSize:bytes.length,contentType:type});
  let writeAttempted=false,attached=false;
  const deletionId=crypto.randomUUID().replace(/-/g,"").slice(0,16);
  try{
    if(!(await claimUpload(env,uploadId)))throw new HttpError(409,"upload_conflict","The image upload could not be started.");
    writeAttempted=true;
    await env.BUCKET.put(key,bytes,{httpMetadata:{contentType:type}});
    if(!(await commitUpload(env,uploadId,bytes.length)))throw new HttpError(409,"upload_conflict","The image upload could not be completed.");
    const previousFileId=crypto.randomUUID().replace(/-/g,"").slice(0,16);
    const attachedAt=now();
    const attachStatement = position === 0
      ? env.DB.prepare("UPDATE spotlight_profiles SET image_key=?,image_size=?,image_content_type=?,updated_at=? WHERE id=? AND image_key IS ? AND application_status NOT IN ('declined','expired')").bind(key,bytes.length,type,attachedAt,profileId,previousKey)
      : position === EDITORIAL_SLOT
      ? env.DB.prepare("UPDATE spotlight_profiles SET editorial_image_key=?,editorial_image_size=?,editorial_image_content_type=?,updated_at=? WHERE id=? AND editorial_image_key IS ? AND application_status NOT IN ('declined','expired')").bind(key,bytes.length,type,attachedAt,profileId,previousKey)
      : env.DB.prepare("INSERT INTO spotlight_gallery_images(profile_id,position,image_key,image_size,image_content_type,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(profile_id,position) DO UPDATE SET image_key=excluded.image_key,image_size=excluded.image_size,image_content_type=excluded.image_content_type,created_at=excluded.created_at WHERE spotlight_gallery_images.image_key IS ? AND EXISTS (SELECT 1 FROM spotlight_profiles WHERE id=? AND application_status NOT IN ('declined','expired'))").bind(profileId,position,key,bytes.length,type,attachedAt,previousKey,profileId);
    const attachedResult=await env.DB.batch([
      attachStatement,
      env.DB.prepare("DELETE FROM pending_uploads WHERE upload_id=? AND state='stored' AND changes()>0").bind(uploadId),
      env.DB.prepare(
        `INSERT INTO pending_uploads
           (upload_id,delivery_id,file_id,r2_key,file_name,file_size,content_type,created_at,confirmed_at,state,stored_at)
         SELECT ?,?,?,?,?,?,?,?,NULL,'stored',?
          WHERE changes()>0 AND ? IS NOT NULL`,
      ).bind(deletionId,profileId,previousFileId,previousKey,"spotlight-previous-image",previousSize,null,attachedAt,attachedAt,previousKey),
      env.DB.prepare(
        "UPDATE storage_state SET mutation_seq=mutation_seq+1,last_mutation_at=? WHERE id=1 AND changes()>0",
      ).bind(attachedAt)
    ]);
    if((attachedResult[0]?.meta.changes??0)!==1) {
      throw new HttpError(409,"image_replaced_concurrently","Another image update or profile deletion completed first. Refresh the profile and try again.");
    }
    attached=true;
    if(previousKey){
      try {
        await env.BUCKET.delete(previousKey);
      } catch (e) {
        console.error("[spotlight] previous image delete failed; retaining both images in shared accounting", e);
        await markUncertain(env,"spotlight_previous_image_delete_failed");
        throw new HttpError(503,"previous_image_cleanup_pending","The new image is active, but the previous image could not be deleted. Storage verification has been scheduled.");
      }
      await releaseSpotlightImagePending(env,deletionId,previousSize);
    }
    return json({ok:true,image_size:bytes.length});
  }catch(e){
    if(!attached){
      let current;
      try {
        current=position === 0
          ? await env.DB.prepare("SELECT image_key FROM spotlight_profiles WHERE id=?").bind(profileId).first<any>()
          : position === EDITORIAL_SLOT
          ? await env.DB.prepare("SELECT editorial_image_key AS image_key FROM spotlight_profiles WHERE id=?").bind(profileId).first<any>()
          : await env.DB.prepare("SELECT image_key FROM spotlight_gallery_images WHERE profile_id=? AND position=?").bind(profileId,position).first<any>();
      } catch (lookupError) {
        console.error("[spotlight] unable to verify image attachment after upload error",lookupError);
        await markUncertain(env,"spotlight_image_attachment_unknown");
        throw e;
      }
      if(current?.image_key===key) {
        await markUncertain(env,"spotlight_image_attachment_unknown");
      } else if(writeAttempted) {
        await rollbackSpotlightUpload(env,uploadId,key,bytes.length);
      } else {
        await releaseReservation(env,uploadId,bytes.length);
      }
    }
    throw e;
  }
}
