// Boztik Discover: source definitions and PURE parsers (no network, no database), so every rule is unit-testable.
//
// Source reliability notes (checked December 2026):
//  - Epic "freeGamesPromotions" and the Steam store JSON endpoints are public but UNDOCUMENTED. They can change or
//    disappear without notice, so every parser tolerates missing fields and a failing source never affects others.
//  - RSS/Atom feeds are used for headline discovery only. Publisher text is kept as a short admin-only excerpt and
//    is never published; news cannot go live without an original Boztik summary.

export type Category = "free-games" | "software-deals" | "game-deals" | "useful-software" | "free-finds" | "tech-news";
export type OfferType = "free_to_keep" | "free_to_play" | "free_software" | "freemium" | "free_trial" | "discount" | "free_resource" | "news";

export const CATEGORIES: readonly Category[] = ["free-games", "software-deals", "game-deals", "useful-software", "free-finds", "tech-news"];
export const OFFER_TYPES: readonly OfferType[] = ["free_to_keep", "free_to_play", "free_software", "freemium", "free_trial", "discount", "free_resource", "news"];

export interface Candidate {
  dedupeKey: string;
  url: string;
  title: string;
  category: Category;
  offerType: OfferType;
  publisher: string;
  excerpt: string;
  /** Original Boztik wording generated from verified facts only (used for auto-publishable offers). */
  summary: string;
  priceMinor: number | null;
  originalMinor: number | null;
  currency: string | null;
  discountPercent: number | null;
  region: string;
  imageUrl: string;
  startsAt: number | null;
  endsAt: number | null;
  /** True only when an official store response confirms a time-limited free-to-keep promotion. */
  autoPublish: boolean;
}

export interface SourceDef {
  id: string;
  label: string;
  kind: "epic" | "steam-free" | "steam-free-play" | "steam-deals" | "feed" | "github-trending" | "hf-spaces";
  url: string;
  intervalSec: number;
  publisher: string;
  category: Category;
}

const HOUR = 3600;
export const SOURCES: readonly SourceDef[] = [
  { id: "epic-free", label: "Epic Games Store free promotions", kind: "epic", publisher: "Epic Games Store", category: "free-games", intervalSec: 6 * HOUR,
    url: "https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=en-US&country=ZA&allowCountries=ZA" },
  { id: "steam-free", label: "Steam 100% off promotions", kind: "steam-free", publisher: "Steam", category: "free-games", intervalSec: 6 * HOUR,
    url: "https://store.steampowered.com/search/results/?maxprice=free&specials=1&json=1&cc=za&l=english" },
  { id: "steam-free-play", label: "New free-to-play Steam games", kind: "steam-free-play", publisher: "Steam", category: "free-games", intervalSec: 12 * HOUR,
    url: "https://store.steampowered.com/search/results/?maxprice=free&category1=998&sort_by=Released_DESC&json=1&cc=za&l=english" },
  { id: "steam-deals", label: "Steam featured specials (ZAR)", kind: "steam-deals", publisher: "Steam", category: "game-deals", intervalSec: 12 * HOUR,
    url: "https://store.steampowered.com/api/featuredcategories?cc=za&l=english" },
  { id: "news-bleeping", label: "CISA Cybersecurity Advisories", kind: "feed", publisher: "CISA", category: "tech-news", intervalSec: 4 * HOUR,
    url: "https://www.cisa.gov/cybersecurity-advisories/all.xml" },
  { id: "game-pcgamer", label: "PC Gamer news", kind: "feed", publisher: "Gaming · PC Gamer", category: "tech-news", intervalSec: 4 * HOUR,
    url: "https://www.pcgamer.com/rss/" },
  { id: "game-gamespot", label: "GameSpot news", kind: "feed", publisher: "Gaming · GameSpot", category: "tech-news", intervalSec: 4 * HOUR,
    url: "https://www.gamespot.com/feeds/news/" },
  { id: "game-gamedeveloper", label: "Game Developer industry news", kind: "feed", publisher: "Gaming · Game Developer", category: "tech-news", intervalSec: 12 * HOUR,
    url: "https://www.gamedeveloper.com/rss.xml" },
  { id: "ai-openai", label: "OpenAI announcements", kind: "feed", publisher: "AI · OpenAI", category: "tech-news", intervalSec: 6 * HOUR,
    url: "https://openai.com/news/rss.xml" },
  { id: "ai-huggingface", label: "Hugging Face AI and open models", kind: "feed", publisher: "AI · Hugging Face", category: "tech-news", intervalSec: 6 * HOUR,
    url: "https://huggingface.co/blog/feed.xml" },
  { id: "ai-deepmind", label: "Google DeepMind research and releases", kind: "feed", publisher: "AI · Google DeepMind", category: "tech-news", intervalSec: 12 * HOUR,
    url: "https://deepmind.google/blog/rss.xml" },
  { id: "mobile-apple", label: "Apple iPhone, iPad and iOS announcements", kind: "feed", publisher: "Mobile · Apple Newsroom", category: "tech-news", intervalSec: 12 * HOUR,
    url: "https://www.apple.com/newsroom/rss-feed.rss" },
  { id: "mobile-samsung", label: "Samsung Galaxy and mobile announcements", kind: "feed", publisher: "Mobile · Samsung Newsroom", category: "tech-news", intervalSec: 12 * HOUR,
    url: "https://news.samsung.com/global/feed" },
  { id: "mobile-androidauthority", label: "Android phones and apps", kind: "feed", publisher: "Mobile · Android Authority", category: "tech-news", intervalSec: 6 * HOUR,
    url: "https://www.androidauthority.com/feed/" },
  { id: "os-android", label: "Android platform and app releases", kind: "feed", publisher: "OS · Android Developers", category: "tech-news", intervalSec: 12 * HOUR,
    url: "https://developer.android.com/static/blog/atom.xml" },
  { id: "os-apple", label: "Apple platform and developer releases", kind: "feed", publisher: "OS · Apple Developer", category: "tech-news", intervalSec: 12 * HOUR,
    url: "https://developer.apple.com/news/releases/rss/releases.rss" },
  { id: "os-windows", label: "Windows platform updates", kind: "feed", publisher: "OS · Windows Blog", category: "tech-news", intervalSec: 12 * HOUR,
    url: "https://blogs.windows.com/feed/" },
  { id: "os-chrome", label: "Chrome and ChromeOS releases", kind: "feed", publisher: "OS · Chrome Releases", category: "tech-news", intervalSec: 12 * HOUR,
    url: "https://chromereleases.googleblog.com/feeds/posts/default?alt=rss" },
  { id: "os-ubuntu", label: "Ubuntu and Linux releases", kind: "feed", publisher: "OS · Ubuntu", category: "tech-news", intervalSec: 24 * HOUR,
    url: "https://ubuntu.com/blog/feed" },
  { id: "release-obs", label: "OBS Studio releases", kind: "feed", publisher: "OBS Project", category: "useful-software", intervalSec: 24 * HOUR,
    url: "https://github.com/obsproject/obs-studio/releases.atom" },
  { id: "release-keepassxc", label: "KeePassXC releases", kind: "feed", publisher: "KeePassXC", category: "useful-software", intervalSec: 24 * HOUR,
    url: "https://github.com/keepassxreboot/keepassxc/releases.atom" },
  { id: "release-inkscape", label: "Inkscape releases", kind: "feed", publisher: "Inkscape", category: "useful-software", intervalSec: 24 * HOUR,
    url: "https://github.com/inkscape/inkscape/releases.atom" },
  { id: "release-audacity", label: "Audacity releases", kind: "feed", publisher: "Audacity", category: "useful-software", intervalSec: 24 * HOUR,
    url: "https://github.com/audacity/audacity/releases.atom" },
  { id: "release-krita", label: "Krita releases", kind: "feed", publisher: "Krita", category: "useful-software", intervalSec: 24 * HOUR,
    url: "https://github.com/KDE/krita/releases.atom" },
  { id: "trending-software", label: "Trending open-source software", kind: "github-trending", publisher: "GitHub Trending", category: "useful-software", intervalSec: 12 * HOUR,
    // New projects gaining traction, not old ones that happen to have been pushed today.
    url: "https://api.github.com/search/repositories?q=created%3A%3E{since90}+stars%3A%3E500&sort=stars&order=desc&per_page=20" },
  { id: "trending-hf-spaces", label: "Trending Hugging Face Spaces", kind: "hf-spaces", publisher: "Hugging Face", category: "free-finds", intervalSec: 6 * HOUR,
    url: "https://huggingface.co/api/spaces?sort=trending_score&limit=20&expand=cardData,likes,lastModified,createdAt,sdk,trendingScore" },
];

export const sourceById = (id: string) => SOURCES.find((s) => s.id === id);

/** Fills date placeholders in a source address ("{since90}" = 90 days before now). */
export const sourceUrl = (source: SourceDef, now: number): string =>
  source.url.replace("{since90}", new Date((now - 90 * 86400) * 1000).toISOString().slice(0, 10));

/** New repositories can gather stars artificially; obvious piracy and cheat bait never reaches the review queue. */
const UNSAFE_REPO = /(^|[^a-z])(crack(ed)?|keygen|activator|aimbot|cheats?|spoofer|free[- _]?download)([^a-z]|$)/i;
/** x.y.z with z > 0 is a maintenance release. It is only worth a listing when it fixes a security problem. */
const PATCH_VERSION = /(^|[^\d._])v?\d+[._]\d+[._][1-9]\d*(?!\d)/i;
const SECURITY_HINT = /security|vulnerab|CVE-\d/i;

/** Hosts whose images may be hot-linked (the stores' own CDNs). Anything else is dropped; the UI has a fallback. */
const IMAGE_HOSTS = [
  /(^|\.)epicgames\.com$/, /(^|\.)unrealengine\.com$/, /(^|\.)steamstatic\.com$/,
  /(^|\.)pcgamer\.com$/, /(^|\.)futurecdn\.net$/, /(^|\.)gamespot\.com$/, /(^|\.)gamedeveloper\.com$/,
  /(^|\.)openai\.com$/, /(^|\.)huggingface\.co$/, /(^|\.)deepmind\.google$/,
  /(^|\.)apple\.com$/, /(^|\.)android\.com$/, /(^|\.)googleusercontent\.com$/,
  /(^|\.)news\.samsung\.com$/, /(^|\.)samsung\.com$/, /(^|\.)androidauthority\.com$/, /(^|\.)windows\.com$/,
  /(^|\.)microsoft\.com$/, /(^|\.)ubuntu\.com$/, /(^|\.)canonical\.com$/, /(^|\.)googleblog\.com$/,
];

export function safeHttpsUrl(value: unknown, max = 600): string {
  if (typeof value !== "string" || !value || value.length > max) return "";
  try {
    const u = new URL(value.trim());
    if (u.protocol !== "https:" || u.username || u.password || !u.hostname.includes(".")) return "";
    return u.href;
  } catch { return ""; }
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

/** Epic: only 100%-off windows on paid titles count. Epic's discountPercentage is the share you PAY, so 0 = free. */
export function parseEpic(body: unknown, now: number): Candidate[] {
  const elements = list(rec(rec(rec(rec(body).data).Catalog).searchStore).elements);
  const out: Candidate[] = [];
  for (const raw of elements) {
    const e = rec(raw);
    const price = rec(rec(e.price).totalPrice);
    const original = int(price.originalPrice);
    if (!original) continue; // already free (free to play) or unknown: never a "free to keep" offer
    // The Free Games page is for full games, not DLC, add-ons or bundles. Those must never auto-publish as a game.
    if (e.offerType && e.offerType !== "BASE_GAME") continue;
    if (list(e.categories).some((c) => rec(c).path === "bundles")) continue;
    const windows = [...list(rec(e.promotions).promotionalOffers), ...list(rec(e.promotions).upcomingPromotionalOffers)]
      .flatMap((g) => list(rec(g).promotionalOffers))
      .filter((o) => rec(rec(o).discountSetting).discountPercentage === 0);
    const window = windows.map((o) => ({ start: epoch(o.startDate), end: epoch(o.endDate) }))
      .filter((w) => w.start !== null && w.end !== null && w.end! > now)
      .sort((a, b) => a.start! - b.start!)[0];
    if (!window) continue;
    const active = window.start! <= now;
    // While the window is live Epic must also report a zero price; otherwise the data is inconsistent.
    if (active && int(price.discountPrice) !== 0) continue;
    const mapping = [...list(e.offerMappings), ...list(rec(e.catalogNs).mappings)].find((m) => typeof m?.pageSlug === "string");
    const slug = String(mapping?.pageSlug ?? e.productSlug ?? "").replace(/\/home$/, "");
    if (!/^[a-z0-9][a-z0-9-]{1,120}$/i.test(slug)) continue;
    const isBundle = list(e.categories).some((c) => rec(c).path === "bundles") || e.offerType === "BUNDLE";
    const url = `https://store.epicgames.com/en-US/${isBundle ? "bundles" : "p"}/${slug}`;
    const title = plainText(String(e.title ?? ""), 140);
    if (!title) continue;
    const images = list(e.keyImages);
    const image = ["OfferImageWide", "DieselStoreFrontWide", "Thumbnail"].map((t) => images.find((i) => rec(i).type === t)).find(Boolean);
    out.push({
      dedupeKey: `epic:${String(e.id ?? slug).slice(0, 80)}:${window.start}`,
      url, title, category: "free-games", offerType: "free_to_keep", publisher: "Epic Games Store",
      excerpt: plainText(String(e.description ?? ""), 280),
      summary: `${title} is a time-limited giveaway on the Epic Games Store. Claim it with an Epic account during the offer window and it stays in your library.`,
      priceMinor: 0, originalMinor: original, currency: typeof price.currencyCode === "string" ? price.currencyCode.slice(0, 3) : null,
      discountPercent: 100, region: "Availability varies by region",
      imageUrl: safeImageUrl(rec(image).url), startsAt: window.start, endsAt: window.end, autoPublish: true,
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

/** Official confirmation of a Steam giveaway: a real base price discounted by 100% in the ZA store. */
export function parseSteamApp(body: unknown, appId: string): Candidate | null {
  const wrapper = rec(rec(body)[appId]);
  if (wrapper.success !== true) return null;
  const d = rec(wrapper.data);
  const price = rec(d.price_overview);
  const original = int(price.initial);
  if (price.discount_percent !== 100 || !original) return null; // permanently free-to-play titles have no discount
  const title = plainText(String(d.name ?? ""), 140);
  if (!title) return null;
  const isGame = d.type === "game";
  const isDlc = d.type === "dlc";
  const what = isGame ? "game" : isDlc ? "DLC add-on (the base game may be required)" : "item";
  return {
    dedupeKey: `steam-free:${appId}`,
    url: `https://store.steampowered.com/app/${appId}/`, title, category: isDlc ? "free-finds" : "free-games", offerType: isDlc ? "free_resource" : "free_to_keep", publisher: "Steam",
    excerpt: plainText(String(d.short_description ?? ""), 280),
    summary: `${title} is a Steam ${what} currently discounted by 100%. Check the Steam page for the end date before you claim it.`,
    priceMinor: 0, originalMinor: original, currency: typeof price.currency === "string" ? price.currency.slice(0, 3) : null,
    discountPercent: 100, region: "Availability varies by region",
    imageUrl: safeImageUrl(d.header_image), startsAt: null, endsAt: null,
    autoPublish: isGame, // add-ons need a human decision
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
      // Draft copy uses only structured store facts; an editor still reviews it before publication.
      summary: title + " is discounted by " + pct + "% on Steam, from " + (original / 100).toFixed(2) + " " + String(i.currency ?? "").slice(0, 3) + " to " + (final / 100).toFixed(2) + " " + String(i.currency ?? "").slice(0, 3) + ". Check the store page for current pricing and availability.",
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
  };
}

/** GitHub search results are only surfaced when the repository declares an SPDX licence. */
export function parseGitHubTrending(body: unknown): Candidate[] {
  const out: Candidate[] = [];
  for (const raw of list(rec(body).items)) {
    const item = rec(raw), license = rec(item.license), spdx = String(license.spdx_id ?? "");
    const url = safeHttpsUrl(item.html_url);
    const name = plainText(String(item.full_name ?? ""), 140);
    if (!url || !name || !spdx || spdx === "NOASSERTION" || spdx === "OTHER") continue;
    if (UNSAFE_REPO.test(`${name} ${String(item.description ?? "")}`)) continue;
    const stars = int(item.stargazers_count) ?? 0;
    out.push({ dedupeKey: `github-repo:${String(item.id ?? name)}`, url, title: name, category: "useful-software",
      offerType: "free_software", publisher: `GitHub Trending · ${stars.toLocaleString()} stars · ${spdx}`,
      excerpt: plainText(String(item.description ?? ""), 280),
      summary: name + " is an open-source project listed on GitHub with " + stars.toLocaleString() + " stars and a declared " + spdx + " licence. Review its repository for features, requirements and licence terms.",
      priceMinor: null, originalMinor: null,
      currency: null, discountPercent: null, region: "Open-source licence declared; check project terms",
      imageUrl: "", startsAt: epoch(item.pushed_at), endsAt: null, autoPublish: false });
  }
  return out.slice(0, 20);
}

/** Public Hugging Face Spaces are review candidates, not assumed to be free or production-ready. */
export function parseHuggingFaceSpaces(body: unknown): Candidate[] {
  const out: Candidate[] = [];
  for (const raw of list(body)) {
    const item = rec(raw), id = String(item.id ?? "");
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{1,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{1,99}$/.test(id)) continue;
    const url = `https://huggingface.co/spaces/${id}`;
    const title = plainText(id, 140);
    const likes = int(item.likes) ?? 0;
    out.push({ dedupeKey: `hf-space:${id}`, url, title, category: "free-finds", offerType: "free_resource",
      publisher: `Hugging Face Spaces · ${likes.toLocaleString()} likes`,
      excerpt: plainText(String(item.cardData?.short_description ?? item.description ?? ""), 280),
      summary: title + " is a public interactive project hosted on Hugging Face Spaces. Review its model, data handling, access requirements and current availability before recommending it.",
      priceMinor: null, originalMinor: null, currency: null, discountPercent: null,
      region: "Access, sign-in and hardware requirements vary", imageUrl: "", startsAt: epoch(item.lastModified ?? item.createdAt),
      endsAt: null, autoPublish: false });
  }
  return out.slice(0, 20);
}

const tag = (block: string, name: string) => new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i").exec(block)?.[1] ?? "";

/** Minimal RSS 2.0 / Atom reader. Regex-based on purpose: no dependency, bounded input, headline fields only. */
export function parseFeed(xml: string, source: SourceDef, now: number, limit = 10): Candidate[] {
  const blocks = xml.match(/<(item|entry)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi) ?? [];
  const out: Candidate[] = [];
  for (const block of blocks.slice(0, limit)) {
    const title = plainText(tag(block, "title"), 140);
    const atomLink = /<link\b(?=[^>]*\brel=["']alternate["'])[^>]*\bhref=["']([^"']+)["']/i.exec(block)?.[1]
      ?? /<link\b[^>]*\bhref=["']([^"']+)["']/i.exec(block)?.[1];
    const url = safeHttpsUrl(plainText(atomLink ?? tag(block, "link"), 600));
    const canonical = canonicalUrl(url);
    if (!title || !canonical) continue;
    // Keep broad corporate newsroom feeds focused on the mobile products this section promises.
    if (source.id === "mobile-apple" && !/\b(iphone|ipad|ios|ipados|apple watch|airpods|vision pro)\b/i.test(title)) continue;
    if (source.id === "mobile-samsung" && !/\b(galaxy|one ui|smartphone|mobile|tablet|fold|flip|buds|wearable)\b/i.test(title)) continue;
    const when = epoch(plainText(tag(block, "pubDate") || tag(block, "published") || tag(block, "updated"), 60));
    if (when !== null && when < now - 14 * 86400) continue; // stale entries never enter the queue
    const isRelease = source.id.startsWith("release-");
    const mediaImage = /<(?:media:thumbnail|media:content|enclosure)\b[^>]*\burl=["']([^"']+)["'][^>]*>/i.exec(block)?.[1]
      ?? /<img\b[^>]*\bsrc=["']([^"']+)["']/i.exec(block)?.[1]
      ?? "";
    const imageUrl = safeImageUrl(plainText(mediaImage, 600));
    if (isRelease && /(?:^|[\s._-])(?:alpha|beta|preview|snapshot)(?:[\s._-]*\d+)?(?:$|[\s._-])|(?:^|[\s._-])rc[\s._-]*\d*(?:$|[\s._-])/i.test(title)) continue;
    if (isRelease && PATCH_VERSION.test(title) && !SECURITY_HINT.test(`${title} ${tag(block, "content")} ${tag(block, "description")} ${tag(block, "summary")}`)) continue;
    out.push({
      dedupeKey: `url:${canonical}`, url,
      title: isRelease ? plainText(`${source.publisher} release: ${title}`, 140) : title,
      category: source.category, offerType: isRelease ? "free_software" : "news", publisher: source.publisher,
      excerpt: plainText(tag(block, "description") || tag(block, "summary") || tag(block, "content:encoded") || tag(block, "content"), 280),
      // Release-note drafts use the verified publisher and headline. News articles still require original editorial copy.
      summary: isRelease ? source.publisher + " has published a software release: " + title + ". Review the official release notes for changes, compatibility and installation guidance." : "",
      priceMinor: null, originalMinor: null, currency: null, discountPercent: null, region: "",
      imageUrl, startsAt: when, endsAt: null, autoPublish: false,
    });
  }
  return out;
}
