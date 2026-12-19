// Per-destination click attribution. The browser only suggests a key; it is counted only when the destination really
// exists on the stored profile, so a forged request cannot invent report rows.
import type { Env } from "../types";
import { normalizeDownloadLinks } from "./spotlight-downloads";
import { normalizeSong, normalizeVideo } from "./spotlight-media";
import { safeSpotlightSocialUrl, safeSpotlightWebsiteUrl } from "./spotlight-url-safety";

const SOCIAL = new Set(["youtube", "twitch", "instagram", "tiktok", "facebook", "linkedin", "x", "spotify", "pinterest"]);
const DOWNLOAD_NAMES: Record<string, string> = { apple_app_store: "Apple App Store", google_play: "Google Play", generic: "Other download" };
const SOCIAL_NAMES: Record<string, string> = { youtube: "YouTube", twitch: "Twitch", instagram: "Instagram", tiktok: "TikTok", facebook: "Facebook", linkedin: "LinkedIn", x: "X", spotify: "Spotify", pinterest: "Pinterest" };

export function linkLabel(key: string): string {
  if (key === "website") return "Website";
  const [kind = "", name = ""] = key.split(":");
  if (kind === "social") return (SOCIAL_NAMES[name] || name) + " (social profile)";
  if (kind === "download") return DOWNLOAD_NAMES[name] || name;
  if (kind === "media") return (SOCIAL_NAMES[name] || name) + " (featured media)";
  return key;
}

/** The click-type column a validated key belongs to. Downloads have no column of their own; they are read from the link table. */
export const linkTarget = (key: string): "website" | "social" | "media" | "other" =>
  key === "website" ? "website" : key.startsWith("social:") ? "social" : key.startsWith("media:") ? "media" : "other";

export function validLinkKey(key: string, profile: any): boolean {
  if (key === "website") return Boolean(safeSpotlightWebsiteUrl(profile.website_url));
  const [kind, name = "", extra] = key.split(":");
  if (extra !== undefined) return false;
  if (kind === "social") {
    if (!SOCIAL.has(name)) return false;
    try { return Boolean(safeSpotlightSocialUrl(name, JSON.parse(profile.social_links || "{}")?.[name])); } catch { return false; }
  }
  if (kind === "download") return normalizeDownloadLinks(profile.download_links).some(item => item.type === name);
  if (kind === "media") {
    if (name === "spotify") return Boolean(normalizeSong(profile.song_metadata));
    return normalizeVideo(profile.video_metadata)?.platform === name;
  }
  return false;
}

/** Never throws: if migration 0028 is not applied yet the click is still counted in the existing totals. */
export async function recordLinkClick(env: Env, profileId: string, day: string, key: string): Promise<void> {
  try {
    await env.DB.prepare(
      "INSERT INTO spotlight_link_daily(profile_id,day,link_key,clicks) VALUES(?,?,?,1) ON CONFLICT(profile_id,day,link_key) DO UPDATE SET clicks=clicks+1",
    ).bind(profileId, day, key).run();
  } catch (error) {
    console.error("[spotlight] per-link click could not be recorded (is migration 0028 applied?)", error);
  }
}
