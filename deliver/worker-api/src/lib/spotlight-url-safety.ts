/**
 * Shared validation for creator-owned public destinations.
 * Keep the Worker DTO boundary and browser renderers aligned: only HTTPS URLs without credentials or custom ports
 * are returned, and social links must belong to the platform they claim to represent.
 */
const SOCIAL_HOSTS: Record<string, string[]> = {
  youtube: ["youtube.com", "youtu.be"],
  twitch: ["twitch.tv"],
  instagram: ["instagram.com"],
  tiktok: ["tiktok.com"],
  facebook: ["facebook.com", "fb.watch"],
  linkedin: ["linkedin.com", "lnkd.in"],
  x: ["x.com", "twitter.com"],
  spotify: ["spotify.com", "spotify.link"],
  pinterest: ["pinterest.com", "pin.it"],
};

function safeHttpsUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 500) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** Accepts a bare domain from the application form, but always returns an absolute HTTPS URL. */
export function safeSpotlightWebsiteUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const text = value.trim();
  return safeHttpsUrl(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : "https://" + text.replace(/^\/+/, ""));
}

export function safeSpotlightSocialUrl(platform: string, value: unknown): string | null {
  const url = safeHttpsUrl(value);
  if (!url || !Object.prototype.hasOwnProperty.call(SOCIAL_HOSTS, platform)) return null;
  const roots = SOCIAL_HOSTS[platform];
  if (!roots) return null;
  const host = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
  return roots.some(root => host === root || host.endsWith("." + root)) ? url : null;
}

/** Parses legacy stored data defensively and returns only recognised, correctly-hosted social destinations. */
export function publicSpotlightSocialLinks(value: unknown): Record<string, string> {
  let parsed: unknown = value;
  if (typeof value === "string") {
    try { parsed = JSON.parse(value || "{}"); } catch { return {}; }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const links: Record<string, string> = {};
  for (const [platform, destination] of Object.entries(parsed)) {
    const url = safeSpotlightSocialUrl(platform, destination);
    if (url) links[platform] = url;
  }
  return links;
}
