// Boztik Discover: source definitions and PURE parsers (no network, no database), so every rule is unit-testable.
//
// Source reliability notes (checked December 2026):
//  - Epic "freeGamesPromotions" and Steam JSON endpoints are public but undocumented. Parsers tolerate missing fields
//    and isolate failures per source.
//  - Free games (Epic, Steam) and software discoveries ALWAYS require manual administrator approval (autoPublish: false).
//  - Technology news and Gaming news are separate automated pipelines capped at 10 live articles each with a 24h cycle.

export type Category = "free-games" | "software-deals" | "game-deals" | "useful-software" | "free-finds" | "tech-news";
export type OfferType = "free_to_keep" | "free_to_play" | "free_software" | "freemium" | "free_trial" | "discount" | "free_resource" | "news";
export type NewsStream = "tech" | "gaming";
export type VerificationStatus = "verified_publisher" | "verified_open_source" | "unverified_repo" | "needs_review";

export const CATEGORIES: readonly Category[] = ["free-games", "software-deals", "game-deals", "useful-software", "free-finds", "tech-news"];
export const OFFER_TYPES: readonly OfferType[] = ["free_to_keep", "free_to_play", "free_software", "freemium", "free_trial", "discount", "free_resource", "news"];
export const SOFTWARE_CATEGORIES = [
  "Productivity",
  "Photo & Video",
  "AI Tools",
  "Security & Privacy",
  "Developer Tools",
  "Windows & Android Utilities",
  "Open Source",
  "Indie Software",
  "Free Software",
  "Software Deals",
] as const;

export interface Candidate {
  dedupeKey: string;
  url: string;
  title: string;
  category: Category;
  offerType: OfferType;
  publisher: string;
  excerpt: string;
  /** Original Boztik wording (never raw publisher copy for news). */
  summary: string;
  priceMinor: number | null;
  originalMinor: number | null;
  currency: string | null;
  discountPercent: number | null;
  region: string;
  imageUrl: string;
  startsAt: number | null;
  endsAt: number | null;
  /** Free games and software discoveries stay under manual admin control (false). */
  autoPublish: boolean;
  newsStream?: NewsStream | null;
  whyUseful?: string;
  licence?: string;
  softwareCategory?: string;
  verificationStatus?: VerificationStatus;
  metaTitle?: string;
  metaDescription?: string;
  summarySource?: string;
  rankScore?: number;
  /** Ephemeral feed content used only in-memory for editorial synthesis; never persisted raw in D1. */
  feedContent?: string;
}

export interface SourceDef {
  id: string;
  label: string;
  kind: "epic" | "steam-free" | "steam-free-play" | "steam-deals" | "feed" | "github-trending" | "hf-spaces" | "flathub";
  url: string;
  intervalSec: number;
  publisher: string;
  category: Category;
  newsStream?: NewsStream;
  tier?: 1 | 2;
  softwareCategory?: string;
  licence?: string;
}

const HOUR = 3600;
export const SOURCES: readonly SourceDef[] = [
  // Free Games & Game Deals (manual approval required)
  { id: "epic-free", label: "Epic Games Store free promotions", kind: "epic", publisher: "Epic Games Store", category: "free-games", intervalSec: 6 * HOUR,
    url: "https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=en-US&country=ZA&allowCountries=ZA" },
  { id: "steam-free", label: "Steam 100% off promotions", kind: "steam-free", publisher: "Steam", category: "free-games", intervalSec: 6 * HOUR,
    url: "https://store.steampowered.com/search/results/?maxprice=free&specials=1&json=1&cc=za&l=english" },
  { id: "steam-free-play", label: "New free-to-play Steam games", kind: "steam-free-play", publisher: "Steam", category: "free-games", intervalSec: 12 * HOUR,
    url: "https://store.steampowered.com/search/results/?maxprice=free&category1=998&sort_by=Released_DESC&json=1&cc=za&l=english" },
  { id: "steam-deals", label: "Steam featured specials (ZAR)", kind: "steam-deals", publisher: "Steam", category: "game-deals", intervalSec: 12 * HOUR,
    url: "https://store.steampowered.com/api/featuredcategories?cc=za&l=english" },

  // Gaming News (automated independent pipeline, max 10 published, 24h refresh)
  { id: "game-pcgamer", label: "PC Gamer news", kind: "feed", publisher: "Gaming · PC Gamer", category: "tech-news", newsStream: "gaming", tier: 1, intervalSec: 4 * HOUR,
    url: "https://www.pcgamer.com/rss/" },
  { id: "game-gamespot", label: "GameSpot news", kind: "feed", publisher: "Gaming · GameSpot", category: "tech-news", newsStream: "gaming", tier: 1, intervalSec: 4 * HOUR,
    url: "https://www.gamespot.com/feeds/news/" },
  { id: "game-gamedeveloper", label: "Game Developer industry news", kind: "feed", publisher: "Gaming · Game Developer", category: "tech-news", newsStream: "gaming", tier: 1, intervalSec: 6 * HOUR,
    url: "https://www.gamedeveloper.com/rss.xml" },
  { id: "game-rockpapershotgun", label: "Rock Paper Shotgun PC gaming news", kind: "feed", publisher: "Gaming · Rock Paper Shotgun", category: "tech-news", newsStream: "gaming", tier: 2, intervalSec: 6 * HOUR,
    url: "https://www.rockpapershotgun.com/feed" },

  // Technology News (automated independent pipeline, max 10 published, 24h refresh)
  { id: "mobile-androidcentral", label: "Android Central news", kind: "feed", publisher: "Mobile · Android Central", category: "tech-news", newsStream: "tech", tier: 1, intervalSec: 4 * HOUR,
    url: "https://www.androidcentral.com/feed" },
  { id: "mobile-androidauthority", label: "Android Authority phones and apps", kind: "feed", publisher: "Mobile · Android Authority", category: "tech-news", newsStream: "tech", tier: 1, intervalSec: 4 * HOUR,
    url: "https://www.androidauthority.com/feed/" },
  { id: "os-android", label: "Android Developers blog", kind: "feed", publisher: "OS · Android Developers", category: "tech-news", newsStream: "tech", tier: 1, intervalSec: 6 * HOUR,
    url: "https://developer.android.com/static/blog/atom.xml" },
  { id: "mobile-samsung", label: "Samsung Newsroom", kind: "feed", publisher: "Mobile · Samsung Newsroom", category: "tech-news", newsStream: "tech", tier: 1, intervalSec: 6 * HOUR,
    url: "https://news.samsung.com/global/feed" },
  { id: "mobile-apple", label: "Apple Newsroom", kind: "feed", publisher: "Mobile · Apple Newsroom", category: "tech-news", newsStream: "tech", tier: 1, intervalSec: 6 * HOUR,
    url: "https://www.apple.com/newsroom/rss-feed.rss" },
  { id: "os-windows", label: "Windows Blog", kind: "feed", publisher: "OS · Windows Blog", category: "tech-news", newsStream: "tech", tier: 1, intervalSec: 6 * HOUR,
    url: "https://blogs.windows.com/feed/" },
  { id: "ai-openai", label: "OpenAI announcements", kind: "feed", publisher: "AI · OpenAI", category: "tech-news", newsStream: "tech", tier: 1, intervalSec: 6 * HOUR,
    url: "https://openai.com/news/rss.xml" },
  { id: "ai-huggingface", label: "Hugging Face Blog", kind: "feed", publisher: "AI · Hugging Face", category: "tech-news", newsStream: "tech", tier: 1, intervalSec: 6 * HOUR,
    url: "https://huggingface.co/blog/feed.xml" },
  { id: "ai-deepmind", label: "Google DeepMind", kind: "feed", publisher: "AI · Google DeepMind", category: "tech-news", newsStream: "tech", tier: 1, intervalSec: 8 * HOUR,
    url: "https://deepmind.google/blog/rss.xml" },
  { id: "os-apple", label: "Apple Developer releases", kind: "feed", publisher: "OS · Apple Developer", category: "tech-news", newsStream: "tech", tier: 2, intervalSec: 12 * HOUR,
    url: "https://developer.apple.com/news/releases/rss/releases.rss" },
  { id: "os-chrome", label: "Chrome and ChromeOS releases", kind: "feed", publisher: "OS · Chrome Releases", category: "tech-news", newsStream: "tech", tier: 2, intervalSec: 12 * HOUR,
    url: "https://chromereleases.googleblog.com/feeds/posts/default?alt=rss" },
  { id: "os-ubuntu", label: "Ubuntu and Linux blog", kind: "feed", publisher: "OS · Ubuntu", category: "tech-news", newsStream: "tech", tier: 2, intervalSec: 12 * HOUR,
    url: "https://ubuntu.com/blog/feed" },

  // Software Discoveries (manual approval required; up to 10 strong candidates surfaced daily)
  { id: "software-flathub-popular", label: "Flathub verified popular apps", kind: "flathub", publisher: "Flathub", category: "useful-software", intervalSec: 24 * HOUR,
    url: "https://flathub.org/api/v2/collection/popular?page=1&per_page=20" },
  { id: "software-flathub-updated", label: "Flathub recently updated apps", kind: "flathub", publisher: "Flathub", category: "useful-software", intervalSec: 24 * HOUR,
    url: "https://flathub.org/api/v2/collection/recently-updated?page=1&per_page=20" },
  { id: "software-fdroid", label: "F-Droid open-source Android apps", kind: "feed", publisher: "F-Droid", category: "useful-software", softwareCategory: "Windows & Android Utilities", intervalSec: 24 * HOUR,
    url: "https://f-droid.org/feed.xml" },
  { id: "release-powertoys", label: "Microsoft PowerToys releases", kind: "feed", publisher: "Microsoft PowerToys", category: "useful-software", softwareCategory: "Windows & Android Utilities", licence: "MIT", intervalSec: 24 * HOUR,
    url: "https://github.com/microsoft/PowerToys/releases.atom" },
  { id: "release-obs", label: "OBS Studio releases", kind: "feed", publisher: "OBS Project", category: "useful-software", softwareCategory: "Photo & Video", licence: "GPL-2.0", intervalSec: 24 * HOUR,
    url: "https://github.com/obsproject/obs-studio/releases.atom" },
  { id: "release-keepassxc", label: "KeePassXC releases", kind: "feed", publisher: "KeePassXC", category: "useful-software", softwareCategory: "Security & Privacy", licence: "GPL-3.0", intervalSec: 24 * HOUR,
    url: "https://github.com/keepassxreboot/keepassxc/releases.atom" },
  { id: "release-inkscape", label: "Inkscape releases", kind: "feed", publisher: "Inkscape", category: "useful-software", softwareCategory: "Photo & Video", licence: "GPL-2.0", intervalSec: 24 * HOUR,
    url: "https://github.com/inkscape/inkscape/releases.atom" },
  { id: "release-audacity", label: "Audacity releases", kind: "feed", publisher: "Audacity", category: "useful-software", softwareCategory: "Photo & Video", licence: "GPL-3.0", intervalSec: 24 * HOUR,
    url: "https://github.com/audacity/audacity/releases.atom" },
  { id: "release-krita", label: "Krita releases", kind: "feed", publisher: "Krita", category: "useful-software", softwareCategory: "Photo & Video", licence: "GPL-3.0", intervalSec: 24 * HOUR,
    url: "https://github.com/KDE/krita/releases.atom" },
  { id: "release-handbrake", label: "HandBrake releases", kind: "feed", publisher: "HandBrake", category: "useful-software", softwareCategory: "Photo & Video", licence: "GPL-2.0", intervalSec: 24 * HOUR,
    url: "https://github.com/HandBrake/HandBrake/releases.atom" },
  { id: "trending-software", label: "Trending open-source software (GitHub)", kind: "github-trending", publisher: "GitHub Trending", category: "useful-software", intervalSec: 12 * HOUR,
    url: "https://api.github.com/search/repositories?q=created%3A%3E{since90}+stars%3A%3E500&sort=stars&order=desc&per_page=20" },
  { id: "trending-hf-spaces", label: "Trending Hugging Face Spaces", kind: "hf-spaces", publisher: "Hugging Face", category: "free-finds", softwareCategory: "AI Tools", intervalSec: 12 * HOUR,
    url: "https://huggingface.co/api/spaces?sort=trendingScore&limit=20&expand=cardData&expand=likes&expand=lastModified&expand=createdAt&expand=sdk" },
];

export const sourceById = (id: string) => SOURCES.find((s) => s.id === id);
export const sourcesForStream = (stream: NewsStream) => SOURCES.filter((s) => s.newsStream === stream);

/** Fills date placeholders in a source address ("{since90}" = 90 days before now). */
export const sourceUrl = (source: SourceDef, now: number): string =>
  source.url.replace("{since90}", new Date((now - 90 * 86400) * 1000).toISOString().slice(0, 10));

/** Obvious piracy, cheat, cracked software, and deceptive mirror bait never enters the review queue. */
export const UNSAFE_SOFTWARE_RE = /(^|[^a-z])(crack(ed)?|keygen|activator|aimbot|cheats?|spoofer|warez|nulled|serial[- _]?key|patcher|free[- _]?download|softonic|cnet[- _]?download)([^a-z]|$)/i;
/** x.y.z with z > 0 is a maintenance release. It is only worth a listing when it fixes a security problem. */
const PATCH_VERSION = /(^|[^\d._])v?\d+[._]\d+[._][1-9]\d*(?!\d)/i;
const SECURITY_HINT = /security|vulnerab|CVE-\d/i;

/** Hosts whose images may be hot-linked (official stores, publishers and CDNs). */
const IMAGE_HOSTS = [
  /(^|\.)epicgames\.com$/, /(^|\.)unrealengine\.com$/, /(^|\.)steamstatic\.com$/,
  /(^|\.)pcgamer\.com$/, /(^|\.)futurecdn\.net$/, /(^|\.)gamespot\.com$/, /(^|\.)gamedeveloper\.com$/,
  /(^|\.)rockpapershotgun\.com$/, /(^|\.)contentstack\.com$/, /(^|\.)assets-prd\.ignimgs\.com$/,
  /(^|\.)openai\.com$/, /(^|\.)huggingface\.co$/, /(^|\.)hf\.space$/, /(^|\.)deepmind\.google$/,
  /(^|\.)storage\.googleapis\.com$/, /(^|\.)apple\.com$/, /(^|\.)android\.com$/, /(^|\.)googleusercontent\.com$/,
  /(^|\.)androidcentral\.com$/, /(^|\.)news\.samsung\.com$/, /(^|\.)samsung\.com$/,
  /(^|\.)androidauthority\.com$/, /(^|\.)windows\.com$/, /(^|\.)thesourcemediaassets\.com$/,
  /(^|\.)microsoft\.com$/, /(^|\.)ubuntu\.com$/, /(^|\.)canonical\.com$/, /(^|\.)googleblog\.com$/,
  /(^|\.)flathub\.org$/, /(^|\.)f-droid\.org$/,
];

export function safeHttpsUrl(value: unknown, max = 600): string {
  if (typeof value !== "string" || !value || value.length > max) return "";
  try {
    const u = new URL(value.trim());
    if (u.protocol !== "https:" || u.username || u.password || !u.hostname.includes(".") || !isSafeExternalHostname(u.hostname)) return "";
    return u.href;
  } catch { return ""; }
}

export function isSafeExternalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
  if (!h || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return false;
  if (/^(?:0x[0-9a-f]+|[0-9]+(?:\.[0-9]+){0,3})$/i.test(h)) return false;
  if (/^[0-9.]+$/.test(h)) {
    const parts = h.split(".").map(Number);
    if (parts.length === 4 && parts.every((p) => Number.isInteger(p) && p >= 0 && p <= 255)) {
      const a = parts[0]!;
      const b = parts[1]!;
      if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) ||
          (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
          (a === 100 && b >= 64 && b <= 127) || a >= 224) return false;
    }
  }
  if (h.includes(":")) {
    const z = h.toLowerCase();
    if (z === "::1" || z === "::" || z.startsWith("fc") || z.startsWith("fd") || z.startsWith("fe8") ||
        z.startsWith("fe9") || z.startsWith("fea") || z.startsWith("feb") || z.startsWith("::ffff:127.") ||
        z.startsWith("::ffff:10.") || z.startsWith("::ffff:192.168.") || z.startsWith("::ffff:172.")) return false;
  }
  return true;
}

export function safeImageUrl(value: unknown): string {
  const url = safeHttpsUrl(value);
  return url && IMAGE_HOSTS.some((re) => re.test(new URL(url).hostname)) ? url : "";
}

const TRACKING = /^(utm_.*|fbclid|gclid|ref|ref_|snr|mc_cid|mc_eid)$/i;
/** Stable identity for a URL: lower-case host without "www.", no fragment, no tracking parameters, no trailing slash. */
export function canonicalUrl(value: string): string {
  const safe = safeHttpsUrl(value);
  if (!safe) return "";
  const u = new URL(safe);
  u.hash = "";
  u.hostname = u.hostname.replace(/^www\./, "");
  for (const key of [...u.searchParams.keys()]) if (TRACKING.test(key)) u.searchParams.delete(key);
  u.searchParams.sort();
  u.pathname = u.pathname.replace(/\/+$/, "") || "/";
  return u.href;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
export function plainText(value: string, max: number): string {
  const decode = (s: string) => s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : " ";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
  const text = decode(decode(value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")).replace(/<[^<>]*>/g, " "))
    .replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

const epoch = (v: unknown): number | null => {
  const ms = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
};
const int = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);
const rec = (v: unknown): Record<string, any> => (v && typeof v === "object" ? (v as Record<string, any>) : {});
const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);

const EPIC_EXCLUDED_TYPES = new Set(["ADD_ON", "DLC", "BUNDLE", "DEMO", "VIRTUAL_CURRENCY", "IN_GAME_PURCHASE"]);

/** Epic: 100%-off promotional windows (including vaulted/edition giveaways where Epic reports originalPrice: 0).
 *  Always queued for manual admin approval (autoPublish: false). */
export function parseEpic(body: unknown, now: number): Candidate[] {
  const elements = list(rec(rec(rec(rec(body).data).Catalog).searchStore).elements);
  const out: Candidate[] = [];
  for (const raw of elements) {
    const e = rec(raw);
    const cats = list(e.categories).map((c) => String(rec(c).path ?? ""));
    if (cats.some((p) => p === "bundles" || p === "addons" || p === "dlc")) continue;
    if (e.offerType && EPIC_EXCLUDED_TYPES.has(String(e.offerType))) continue;

    const price = rec(rec(e.price).totalPrice);
    const original = int(price.originalPrice);
    const isFreeGamesPromo = cats.some((p) => p === "freegames" || p.startsWith("freegames/"));

    const windows = [...list(rec(e.promotions).promotionalOffers), ...list(rec(e.promotions).upcomingPromotionalOffers)]
      .flatMap((g) => list(rec(g).promotionalOffers))
      .filter((o) => rec(rec(o).discountSetting).discountPercentage === 0);
    const window = windows.map((o) => ({ start: epoch(o.startDate), end: epoch(o.endDate) }))
      .filter((w) => w.start !== null && w.end !== null && w.end! > now)
      .sort((a, b) => a.start! - b.start!)[0];
    if (!window) continue;

    // Paid titles discounted to 0 are always eligible; vaulted/edition giveaways with originalPrice=0 are only accepted
    // when Epic classifies them inside the `freegames` promotion catalog with a live/upcoming 0%-pay promo window.
    if (!original && !isFreeGamesPromo) continue;
    const active = window.start! <= now;
    if (active && int(price.discountPrice) !== 0) continue;

    const mapping = [...list(e.offerMappings), ...list(rec(e.catalogNs).mappings)].find((m) => typeof m?.pageSlug === "string" && m.pageSlug && m.pageSlug !== "[]");
    const rawProductSlug = typeof e.productSlug === "string" && e.productSlug !== "[]" ? e.productSlug : "";
    const rawUrlSlug = typeof e.urlSlug === "string" && e.urlSlug !== "[]" ? e.urlSlug : "";
    const slug = String(mapping?.pageSlug ?? (rawProductSlug || rawUrlSlug)).replace(/\/home$/, "");
    if (!/^[a-z0-9][a-z0-9-]{1,120}$/i.test(slug)) continue;

    const title = plainText(String(e.title ?? ""), 140);
    if (!title) continue;
    // Skip unrevealed mystery-box teaser placeholders that do not yet have a real product slug.
    if (/^Mystery Game\b/i.test(title) && !mapping && !rawProductSlug) continue;

    const url = `https://store.epicgames.com/en-US/p/${slug}`;
    const images = list(e.keyImages);
    const image = ["OfferImageWide", "DieselStoreFrontWide", "OfferImageTall", "Thumbnail"]
      .map((t) => images.find((i) => rec(i).type === t))
      .find(Boolean);
    const currency = typeof price.currencyCode === "string" && price.currencyCode ? price.currencyCode.slice(0, 3) : null;
    const originalKnown = original && original > 0 ? original : null;

    out.push({
      dedupeKey: `epic:${String(e.id ?? slug).slice(0, 80)}:${window.start}`,
      url, title, category: "free-games", offerType: "free_to_keep", publisher: "Epic Games Store",
      excerpt: plainText(String(e.description ?? ""), 280),
      summary: `${title} is a time-limited free-to-keep giveaway on the Epic Games Store. Claim it with an Epic account during the promotional window to keep it in your library.`,
      priceMinor: 0, originalMinor: originalKnown, currency: originalKnown ? currency : null,
      discountPercent: 100, region: "Availability varies by region",
      imageUrl: safeImageUrl(rec(image).url), startsAt: window.start, endsAt: window.end,
      autoPublish: false,
      summarySource: "store_verified",
      verificationStatus: "verified_publisher",
    });
  }
  return out.slice(0, 20);
}

/** Steam search JSON gives names and capsule URLs; the app id is only in the capsule path. */
export function parseSteamSearch(body: unknown): { appId: string; name: string }[] {
  const seen = new Set<string>();
  const out: { appId: string; name: string }[] = [];
  for (const item of list(rec(body).items)) {
    const appId = /\/apps\/(\d{2,10})\//.exec(String(rec(item).logo ?? ""))?.[1];
    if (!appId || seen.has(appId)) continue;
    seen.add(appId);
    out.push({ appId, name: plainText(String(rec(item).name ?? ""), 140) });
  }
  return out.slice(0, 25);
}

/** Official confirmation of a Steam giveaway: a real base price discounted by 100%. Requires manual approval. */
export function parseSteamApp(body: unknown, appId: string): Candidate | null {
  const wrapper = rec(rec(body)[appId]);
  if (wrapper.success !== true) return null;
  const d = rec(wrapper.data);
  const price = rec(d.price_overview);
  const original = int(price.initial);
  if (price.discount_percent !== 100 || !original) return null;
  const title = plainText(String(d.name ?? ""), 140);
  if (!title) return null;
  const isGame = d.type === "game";
  const isDlc = d.type === "dlc";
  const what = isGame ? "game" : isDlc ? "DLC add-on (the base game may be required)" : "item";
  return {
    dedupeKey: `steam-free:${appId}`,
    url: `https://store.steampowered.com/app/${appId}/`, title,
    category: isDlc ? "free-finds" : "free-games",
    offerType: isDlc ? "free_resource" : "free_to_keep",
    publisher: "Steam",
    excerpt: plainText(String(d.short_description ?? ""), 280),
    summary: `${title} is a Steam ${what} currently discounted by 100%. Check the Steam page for the end date before you claim it.`,
    priceMinor: 0, originalMinor: original, currency: typeof price.currency === "string" ? price.currency.slice(0, 3) : null,
    discountPercent: 100, region: "Availability varies by region",
    imageUrl: safeImageUrl(d.header_image), startsAt: null, endsAt: null,
    autoPublish: false,
    summarySource: "store_verified",
    verificationStatus: "verified_publisher",
  };
}

export function parseSteamDeals(body: unknown, now: number): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<number>();
  for (const raw of list(rec(rec(body).specials).items)) {
    const i = rec(raw);
    const id = int(i.id), final = int(i.final_price), original = int(i.original_price), pct = int(i.discount_percent);
    if (!id || seen.has(id) || final === null || !original || !pct || pct < 40 || pct >= 100) continue;
    seen.add(id);
    const ends = int(i.discount_expiration);
    if (ends !== null && ends <= now) continue;
    const title = plainText(String(i.name ?? ""), 140);
    if (!title) continue;
    out.push({
      dedupeKey: `steam-deal:${id}:${ends ?? "open"}`,
      url: `https://store.steampowered.com/app/${id}/`, title, category: "game-deals", offerType: "discount", publisher: "Steam",
      excerpt: "", priceMinor: final, originalMinor: original,
      currency: typeof i.currency === "string" ? i.currency.slice(0, 3) : null, discountPercent: pct,
      region: "Availability varies by region",
      imageUrl: safeImageUrl(i.header_image), startsAt: null, endsAt: ends, autoPublish: false,
      summary: `${title} is discounted by ${pct}% on Steam, from ${(original / 100).toFixed(2)} ${String(i.currency ?? "").slice(0, 3)} to ${(final / 100).toFixed(2)} ${String(i.currency ?? "").slice(0, 3)}. Check the store page for current pricing and availability.`,
      summarySource: "store_verified",
      verificationStatus: "verified_publisher",
    });
  }
  return out.slice(0, 12);
}

/** Steam free-to-play search candidates; these are not giveaways and always require review. */
export function parseSteamFreeToPlay(body: unknown, appId: string): Candidate | null {
  const wrapper = rec(rec(body)[appId]);
  if (wrapper.success !== true) return null;
  const d = rec(wrapper.data);
  if (d.type !== "game" || d.is_free !== true) return null;
  const title = plainText(String(d.name ?? ""), 140);
  if (!title) return null;
  return {
    dedupeKey: `steam-free-play:${appId}`, url: `https://store.steampowered.com/app/${appId}/`, title,
    category: "free-games", offerType: "free_to_play", publisher: "Steam",
    excerpt: plainText(String(d.short_description ?? ""), 280),
    summary: `${title} is listed as free-to-play on Steam. Optional purchases or in-game monetisation may apply; check the store page for details.`,
    priceMinor: 0, originalMinor: null, currency: null, discountPercent: null,
    region: "Availability varies by region", imageUrl: safeImageUrl(d.header_image),
    startsAt: epoch(rec(d.release_date).date), endsAt: null, autoPublish: false,
    summarySource: "store_verified",
    verificationStatus: "verified_publisher",
  };
}

function mapFlathubCategory(mainCat: string, subCats: string[]): string {
  const joined = `${mainCat} ${subCats.join(" ")}`.toLowerCase();
  if (/graphics|photography|audio|video|2dgraphics|3dgraphics/.test(joined)) return "Photo & Video";
  if (/office|productivity|education|finance/.test(joined)) return "Productivity";
  if (/security|password|privacy|encryption/.test(joined)) return "Security & Privacy";
  if (/development|ide|debugger|editor/.test(joined)) return "Developer Tools";
  if (/utility|system|settings/.test(joined)) return "Windows & Android Utilities";
  return "Open Source";
}

function inferGithubSoftwareCategory(text: string): string {
  const t = text.toLowerCase();
  if (/\b(ai|llm|agent|model|inference|embedding|diffusion|ocr|whisper)\b/.test(t)) return "AI Tools";
  if (/\b(photo|image|video|audio|ffmpeg|editor|design|canvas|svg|raw)\b/.test(t)) return "Photo & Video";
  if (/\b(password|encrypt|vault|firewall|privacy|security|vpn|2fa)\b/.test(t)) return "Security & Privacy";
  if (/\b(note|todo|calendar|markdown|productivity|workspace|spreadsheet)\b/.test(t)) return "Productivity";
  if (/\b(windows|android|launcher|clipboard|utility|desktop|system)\b/.test(t)) return "Windows & Android Utilities";
  return "Developer Tools";
}

/** Flathub desktop apps: verified or free-licensed applications only; piracy/wrapper/mirror noise filtered out. */
export function parseFlathub(body: unknown, now: number): Candidate[] {
  const out: Candidate[] = [];
  for (const raw of list(rec(body).hits)) {
    const item = rec(raw);
    const appId = String(item.app_id ?? "").trim();
    const name = plainText(String(item.name ?? ""), 140);
    const license = plainText(String(item.project_license ?? ""), 80);
    const dev = plainText(String(item.developer_name ?? ""), 80) || "Flathub Contributor";
    if (!appId || !name || !/^[a-z0-9_.-]+$/i.test(appId)) continue;
    if (!item.is_free_license && !item.verification_verified) continue;
    if (!license || /proprietary|unknown/i.test(license) && !item.verification_verified) continue;
    const summaryText = plainText(String(item.summary ?? ""), 240);
    const descText = plainText(String(item.description ?? item.summary ?? ""), 280);
    if (UNSAFE_SOFTWARE_RE.test(`${name} ${summaryText} ${descText}`)) continue;

    const website = safeHttpsUrl(item.verification_website);
    const url = website || `https://flathub.org/apps/${encodeURIComponent(appId)}`;
    const softCat = mapFlathubCategory(String(item.main_categories ?? ""), list(item.sub_categories).map(String));
    const verified = item.verification_verified === true;
    const verificationStatus: VerificationStatus = verified ? "verified_publisher" : "verified_open_source";
    const summary = summaryText
      ? `${name} by ${dev}: ${summaryText}${summaryText.endsWith(".") ? "" : "."} Distributed via Flathub under ${license || "an open licence"}.`
      : `${name} is a ${verified ? "publisher-verified" : "free-licensed"} application by ${dev} on Flathub.`;

    out.push({
      dedupeKey: `flathub:${appId}`,
      url,
      title: name,
      category: "useful-software",
      offerType: item.is_free_license ? "free_software" : "freemium",
      publisher: dev,
      excerpt: descText,
      summary: summary.slice(0, 580),
      priceMinor: 0,
      originalMinor: null,
      currency: null,
      discountPercent: null,
      region: "Desktop application · check supported platforms",
      imageUrl: safeImageUrl(item.icon),
      startsAt: int(item.updated_at) ?? now,
      endsAt: null,
      autoPublish: false,
      whyUseful: summaryText || `Practical ${softCat.toLowerCase()} application with ${verified ? "verified publisher status" : "an open-source licence"}.`,
      licence: license || "Open Source",
      softwareCategory: softCat,
      verificationStatus,
      summarySource: "software_metadata",
      rankScore: (verified ? 40 : 20) + Math.min(50, Math.log10(Math.max(10, int(item.installs_last_month) ?? 10)) * 10),
    });
  }
  return out.slice(0, 12);
}

/** GitHub search results are only surfaced when the repository declares an SPDX licence, and NEVER labelled as verified consumer software. */
export function parseGitHubTrending(body: unknown): Candidate[] {
  const out: Candidate[] = [];
  for (const raw of list(rec(body).items)) {
    const item = rec(raw), license = rec(item.license), spdx = String(license.spdx_id ?? "");
    const url = safeHttpsUrl(item.html_url);
    const name = plainText(String(item.full_name ?? ""), 140);
    if (!url || !name || !spdx || spdx === "NOASSERTION" || spdx === "OTHER") continue;
    const desc = plainText(String(item.description ?? ""), 280);
    if (UNSAFE_SOFTWARE_RE.test(`${name} ${desc}`)) continue;
    const stars = int(item.stargazers_count) ?? 0;
    const owner = name.split("/")[0] || "GitHub Developer";
    const softCat = inferGithubSoftwareCategory(`${name} ${desc}`);
    out.push({
      dedupeKey: `github-repo:${String(item.id ?? name)}`,
      url,
      title: name,
      category: "useful-software",
      offerType: "free_software",
      publisher: owner,
      excerpt: desc,
      summary: `${name} is an open-source GitHub repository with ${stars.toLocaleString()} stars and a declared ${spdx} licence. Review its source code, releases and documentation before recommending it.`,
      priceMinor: null, originalMinor: null,
      currency: null, discountPercent: null,
      region: `Unverified GitHub repository · ${spdx}`,
      imageUrl: "", startsAt: epoch(item.pushed_at), endsAt: null, autoPublish: false,
      whyUseful: desc || "Open-source project gaining developer traction on GitHub.",
      licence: spdx,
      softwareCategory: softCat,
      verificationStatus: "unverified_repo",
      summarySource: "software_metadata",
      rankScore: Math.min(60, Math.log10(Math.max(10, stars)) * 15),
    });
  }
  return out.slice(0, 12);
}

/** Public Hugging Face Spaces are review candidates, not assumed to be free or production-ready. */
export function parseHuggingFaceSpaces(body: unknown): Candidate[] {
  const out: Candidate[] = [];
  for (const raw of list(body)) {
    const item = rec(raw), id = String(item.id ?? "");
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{1,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{1,99}$/.test(id)) continue;
    const url = `https://huggingface.co/spaces/${id}`;
    const title = plainText(String(item.cardData?.title ?? id), 140) || plainText(id, 140);
    const likes = int(item.likes) ?? 0;
    const desc = plainText(String(item.cardData?.short_description ?? item.description ?? ""), 280);
    const license = plainText(String(item.cardData?.license ?? ""), 40) || "Check Space card";
    const author = id.split("/")[0] || "Hugging Face";
    out.push({
      dedupeKey: `hf-space:${id}`, url, title, category: "free-finds", offerType: "free_resource",
      publisher: author,
      excerpt: desc,
      summary: `${title} is an interactive AI tool on Hugging Face Spaces (${likes.toLocaleString()} likes). Review its model licence, data handling and hardware limits before recommending it.`,
      priceMinor: null, originalMinor: null, currency: null, discountPercent: null,
      region: "Access, sign-in and hardware requirements vary",
      imageUrl: safeImageUrl(item.cardData?.thumbnail),
      startsAt: epoch(item.lastModified ?? item.createdAt),
      endsAt: null, autoPublish: false,
      whyUseful: desc || "Interactive browser-based AI demo hosted on Hugging Face Spaces.",
      licence: license,
      softwareCategory: "AI Tools",
      verificationStatus: "needs_review",
      summarySource: "software_metadata",
      rankScore: Math.min(65, Math.log10(Math.max(5, likes)) * 20),
    });
  }
  return out.slice(0, 12);
}

const tag = (block: string, name: string) => new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i").exec(block)?.[1] ?? "";

/** Minimal RSS 2.0 / Atom reader. Bounded input, headline + feed content extracted for synthesis. */
export function parseFeed(xml: string, source: SourceDef, now: number, limit = 15): Candidate[] {
  const blocks = xml.match(/<(item|entry)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi) ?? [];
  const out: Candidate[] = [];
  for (const block of blocks.slice(0, limit)) {
    const title = plainText(tag(block, "title"), 140);
    const atomLink = /<link\b(?=[^>]*\brel=["']alternate["'])[^>]*\bhref=["']([^"']+)["']/i.exec(block)?.[1]
      ?? /<link\b[^>]*\bhref=["']([^"']+)["']/i.exec(block)?.[1];
    const url = safeHttpsUrl(plainText(atomLink ?? tag(block, "link"), 600));
    const canonical = canonicalUrl(url);
    if (!title || !canonical) continue;

    if (source.id === "mobile-apple" && !/\b(iphone|ipad|ios|ipados|apple watch|airpods|vision pro|mac|macos|apple intelligence|silicon|m[3-9])\b/i.test(title)) continue;
    if (source.id === "mobile-samsung" && !/\b(galaxy|one ui|smartphone|mobile|tablet|fold|flip|buds|wearable|exynos|ai|chip|processor|display)\b/i.test(title)) continue;

    const when = epoch(plainText(tag(block, "pubDate") || tag(block, "published") || tag(block, "updated"), 60));
    if (when !== null && when < now - 14 * 86400) continue;

    const isRelease = source.id.startsWith("release-");
    const isFdroid = source.id === "software-fdroid";
    const rawContent = tag(block, "content:encoded") || tag(block, "description") || tag(block, "summary") || tag(block, "content");
    const excerpt = plainText(rawContent, 280);
    if ((isRelease || isFdroid) && UNSAFE_SOFTWARE_RE.test(`${title} ${excerpt}`)) continue;

    const mediaImage = /<(?:media:thumbnail|media:content|enclosure)\b[^>]*\burl=["']([^"']+)["'][^>]*>/i.exec(block)?.[1]
      ?? /<img\b[^>]*\bsrc=["']([^"']+)["']/i.exec(block)?.[1]
      ?? "";
    const imageUrl = safeImageUrl(plainText(mediaImage, 600));

    if (isRelease && /(?:^|[\s._-])(?:alpha|beta|preview|snapshot)(?:[\s._-]*\d+)?(?:$|[\s._-])|(?:^|[\s._-])rc[\s._-]*\d*(?:$|[\s._-])/i.test(title)) continue;
    if (isRelease && PATCH_VERSION.test(title) && !SECURITY_HINT.test(`${title} ${rawContent}`)) continue;

    const isSoftware = isRelease || isFdroid;
    out.push({
      dedupeKey: `url:${canonical}`,
      url,
      title: isRelease ? plainText(`${source.publisher} release: ${title}`, 140) : title,
      category: source.category,
      offerType: isSoftware ? "free_software" : "news",
      publisher: source.publisher,
      excerpt,
      // News copy is synthesised downstream from verified article/feed facts; never copy publisher excerpt verbatim.
      summary: isSoftware
        ? `${source.publisher} published ${isFdroid ? "an open-source Android app update" : `a software release (${title})`}. Review the official project page for features, licence and installation details.`
        : "",
      priceMinor: isSoftware ? 0 : null,
      originalMinor: null,
      currency: null,
      discountPercent: null,
      region: isFdroid ? "Open-source Android (F-Droid)" : isRelease ? "Check official release assets" : "",
      imageUrl,
      startsAt: when,
      endsAt: null,
      autoPublish: false,
      newsStream: source.newsStream ?? null,
      whyUseful: isSoftware ? (excerpt || `Maintained ${source.softwareCategory ?? "utility"} release from ${source.publisher}.`) : undefined,
      licence: isFdroid ? "Open Source" : source.licence,
      softwareCategory: source.softwareCategory,
      verificationStatus: isFdroid ? "verified_open_source" : isRelease ? "verified_publisher" : undefined,
      summarySource: isSoftware ? "software_metadata" : undefined,
      feedContent: rawContent ? rawContent.slice(0, 4096) : "",
    });
  }
  return out;
}
