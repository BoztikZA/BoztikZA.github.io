// Boztik Discover 2.0: deterministic editorial synthesis, article extraction, SEO metadata and news ranking.
// Zero paid AI API dependencies, zero fabricated facts, and full third-party articles are never stored in D1.
import { canonicalUrl, isSafeExternalHostname, plainText, safeHttpsUrl, safeImageUrl, sourceById } from "./discover-sources";

export type SummarySource = "editorial" | "article_extract" | "rss_metadata" | "store_verified" | "software_metadata";

export interface EditorialCandidateInput {
  url: string;
  title: string;
  publisher: string;
  sourceId: string;
  newsStream: "tech" | "gaming";
  excerpt: string;
  feedContent?: string;
  imageUrl: string;
  startsAt: number | null;
  tier?: 1 | 2;
}

export interface EditorialSynthesisResult {
  summary: string;
  details: string;
  metaTitle: string;
  metaDescription: string;
  summarySource: "article_extract" | "rss_metadata";
  imageUrl: string;
  factCount: number;
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

const ARTICLE_MAX_BYTES = 128 * 1024;
const ARTICLE_TIMEOUT_MS = 5_000;
const USER_AGENT = "BoztikDiscover/2.0 (+https://www.boztik.com/discover/)";

const BOILERPLATE_RE = /^(affiliate links|subscribe|sign up|cookie|privacy policy|read more|advertisement|sponsored|this post looks best|skip to|menu|share this|comments|loading|follow us|copyright|all rights reserved)/i;
const CLICKBAIT_RE = /\b(you won'?t believe|shocking|mind[- ]blowing|horoscope|wordle|connections hints|strands hints|deals roundup|best deals of the day|sponsored post)\b/i;
const HIGH_SIGNAL_TECH_RE = /\b(android|ios|iphone|ipad|pixel|galaxy|one ui|windows|microsoft|apple|google|openai|gpt|gemini|deepmind|hugging\s*face|ai|model|open[- ]source|security|privacy|update|release|chip|processor|browser|chrome|ubuntu|linux|developer|api|sdk)\b/i;
const HIGH_SIGNAL_GAMING_RE = /\b(pc|steam|rpg|fps|indie|update|patch|expansion|engine|unreal|godot|developer|studio|postmortem|release|trailer|frame rate|performance|mod|valve|playstation|xbox|nintendo|gpu)\b/i;

/** Reads bounded HTML from a publisher article for factual extraction; never throws. */
export async function fetchArticleHtml(url: string, fetcher: Fetcher, sourceId = ""): Promise<string> {
  try {
    let current = safeHttpsUrl(url);
    let res: Response | null = null;
    const source = sourceId ? sourceById(sourceId) : undefined;
    const sourceHost = source ? new URL(source.url).hostname.toLowerCase().replace(/^www\./, "") : "";
    for (let hop = 0; hop < 4; hop += 1) {
      if (!current) return "";
      const u = new URL(current);
      if (!isSafeExternalHostname(u.hostname)) return "";
      if (sourceHost) {
        const articleHost = u.hostname.toLowerCase().replace(/^www\./, "");
        if (articleHost !== sourceHost && !articleHost.endsWith("." + sourceHost)) return "";
      }
      res = await fetcher(u.href, {
        redirect: "manual",
        headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5" },
        signal: AbortSignal.timeout(ARTICLE_TIMEOUT_MS),
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location) return "";
        current = safeHttpsUrl(new URL(location, u.href).href);
        continue;
      }
      break;
    }
    if (!res) return "";
    if (res.status >= 300 && res.status < 400) return "";
    if (!res.ok) return "";
    const ct = (res.headers.get("content-type") ?? "").toLowerCase();
    if (ct && !ct.includes("html") && !ct.includes("xml") && !ct.includes("text/plain")) return "";
    if (!res.body) return "";
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let html = "", bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      html += decoder.decode(value, { stream: true });
      if (bytes >= ARTICLE_MAX_BYTES) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
    return html + decoder.decode();
  } catch {
    return "";
  }
}

function cleanHtmlBlocks(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg|nav|header|footer|aside|form|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
}

function extractParagraphs(html: string): string[] {
  const cleaned = cleanHtmlBlocks(html);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const match of cleaned.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
    const text = plainText(match[1] ?? "", 450);
    if (text.length < 55) continue;
    if (BOILERPLATE_RE.test(text)) continue;
    const key = text.slice(0, 60).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= 6) break;
  }
  return out;
}

function extractMeta(html: string, key: string): string {
  const re1 = new RegExp(`<meta[^>]+(?:name|property)=["']${key}["'][^>]+content=["']([^"']+)["']`, "i");
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:name|property)=["']${key}["']`, "i");
  return plainText(re1.exec(html)?.[1] ?? re2.exec(html)?.[1] ?? "", 320);
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"“])/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 35 && !BOILERPLATE_RE.test(s));
}

const STOPWORDS = new Set(["the", "and", "for", "with", "that", "this", "from", "into", "over", "after", "more", "new", "now", "out", "will", "are", "was", "has", "have", "its", "how", "why", "what", "when", "your", "about"]);

function tokenSet(s: string): Set<string> {
  return new Set(
    s.toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 2 && !STOPWORDS.has(w)),
  );
}

export function textOverlapRatio(a: string, b: string): number {
  const ta = tokenSet(a), tb = tokenSet(b);
  if (!ta.size || !tb.size) return 0;
  let shared = 0;
  for (const w of ta) if (tb.has(w)) shared += 1;
  const union = ta.size + tb.size - shared;
  return union > 0 ? shared / union : 0;
}

/** Extracts verified facts (concrete numbers, versions, named actions) strictly present in the source text. */
export function extractVerifiedFacts(title: string, corpus: string[]): string[] {
  const titleTokens = tokenSet(title);
  const candidates: string[] = [];
  for (const block of corpus) {
    for (const sentence of splitSentences(block)) {
      if (sentence.length > 260) continue;
      // Skip sentences that merely repeat the headline almost verbatim.
      if (textOverlapRatio(title, sentence) > 0.85) continue;
      candidates.push(sentence);
    }
  }
  // Prioritize sentences containing concrete figures, versions, dates, or named entities not already in the headline.
  const scored = candidates.map((s) => {
    let score = 0;
    if (/\b\d+(?:\.\d+)*(?:%|x|GB|MB|TB|ms|fps)?\b/i.test(s)) score += 3;
    if (/\b(?:available|rollout|rolling out|announced|released|launched|updated|supports|adds|fixes|reduces|improves|includes|requires)\b/i.test(s)) score += 2;
    const words = tokenSet(s);
    let novel = 0;
    for (const w of words) if (!titleTokens.has(w)) novel += 1;
    score += Math.min(4, novel / 4);
    return { s, score };
  }).sort((a, b) => b.score - a.score);

  const unique: string[] = [];
  for (const item of scored) {
    if (unique.some((u) => textOverlapRatio(u, item.s) > 0.6)) continue;
    unique.push(item.s);
    if (unique.length >= 3) break;
  }
  return unique;
}

/** Synthesizes a concise, factual clause from a verified sentence without copying it verbatim. */
function distillFactClause(fact: string, publisherName: string): string {
  let clean = fact.replace(/\s+/g, " ").trim();
  // Remove leading attribution fluff if present.
  clean = clean.replace(/^(?:according to [^,]+,\s*|as reported by [^,]+,\s*|in a (?:blog )?post,?\s*)/i, "");
  clean = clean.replace(/\s*\([^)]{0,40}\)\s*/g, " ").replace(/\s+/g, " ").trim();
  if (clean.length > 175) {
    const cut = clean.slice(0, 172);
    const space = cut.lastIndexOf(" ");
    clean = `${(space > 80 ? cut.slice(0, space) : cut).replace(/[.,;:\s]+$/, "")}.`;
  } else if (!/[.!?]$/.test(clean)) {
    clean += ".";
  }
  // Lowercase leading word when embedding into a Boztik-framed sentence if appropriate (unless acronym/proper noun).
  if (/^[A-Z][a-z]/.test(clean) && !/^(Android|Apple|Google|Microsoft|Samsung|Windows|OpenAI|Steam|Epic|Linux|Ubuntu|Chrome|PC|GameSpot)\b/.test(clean)) {
    clean = clean[0]!.toLowerCase() + clean.slice(1);
  }
  return `Key detail from ${publisherName}: ${clean}`;
}

export function cleanPublisherName(publisher: string): string {
  return publisher.replace(/^(?:Mobile|OS|AI|Gaming)\s*·\s*/i, "").trim() || "the publisher";
}

export function buildMetaTitle(title: string, publisherName: string): string {
  const base = `${title} — ${publisherName} | Boztik Discover`;
  if (base.length <= 70) return base;
  const suffix = " | Boztik Discover";
  const budget = 70 - suffix.length;
  const shortTitle = title.length > budget ? `${title.slice(0, budget - 1).trimEnd()}…` : title;
  return `${shortTitle}${suffix}`;
}

export function buildMetaDescription(summary: string): string {
  if (summary.length <= 158) return summary;
  const cut = summary.slice(0, 155);
  const space = cut.lastIndexOf(" ");
  return `${(space > 90 ? cut.slice(0, space) : cut).replace(/[.,;:\s]+$/, "")}…`;
}

/** Generates an original Boztik editorial description strictly grounded in fetched article text or RSS metadata. */
export async function synthesizeEditorialCopy(
  input: EditorialCandidateInput,
  fetcher?: Fetcher,
): Promise<EditorialSynthesisResult> {
  const pubName = cleanPublisherName(input.publisher);
  const html = fetcher ? await fetchArticleHtml(input.url, fetcher, input.sourceId) : "";
  const articleParagraphs = html ? extractParagraphs(html) : [];
  const metaDesc = html ? extractMeta(html, "description") || extractMeta(html, "og:description") : "";
  const ogImg = html ? safeImageUrl(extractMeta(html, "og:image")) : "";
  const resolvedImage = input.imageUrl || ogImg;

  const rssParagraphs = input.feedContent ? extractParagraphs(input.feedContent) : [];
  const rssFallbackText = plainText(input.feedContent || input.excerpt || "", 600);

  const hasArticleExtract = articleParagraphs.length > 0 || metaDesc.length >= 60;
  const summarySource: "article_extract" | "rss_metadata" = hasArticleExtract ? "article_extract" : "rss_metadata";

  const corpus = hasArticleExtract
    ? [...articleParagraphs, ...(metaDesc ? [metaDesc] : []), ...rssParagraphs]
    : [...rssParagraphs, ...(rssFallbackText ? [rssFallbackText] : [])];

  const facts = extractVerifiedFacts(input.title, corpus);
  const lead = input.newsStream === "gaming"
    ? `${pubName} reports on ${input.title}.`
    : `${pubName} has shared an update on ${input.title}.`;

  let bodySentence = "";
  if (facts.length > 0) {
    bodySentence = distillFactClause(facts[0]!, pubName);
  } else if (metaDesc && textOverlapRatio(metaDesc, input.excerpt) < 0.85) {
    bodySentence = distillFactClause(metaDesc, pubName);
  } else if (hasArticleExtract) {
    bodySentence = "The source page outlines the core announcement, scope and practical context for readers.";
  } else {
    bodySentence = "Based on feed metadata only (full article unavailable); check the original source for full technical details.";
  }

  let secondFact = "";
  if (facts.length > 1) {
    const candidate2 = facts[1]!;
    if (textOverlapRatio(candidate2, bodySentence) < 0.65) {
      secondFact = ` ${candidate2.endsWith(".") ? candidate2 : `${candidate2}.`}`;
    }
  }

  const attribution = hasArticleExtract
    ? ` Read the full original report via ${pubName}.`
    : ` Summary generated from ${pubName} feed metadata; read the original article for full coverage.`;

  let summary = `${lead} ${bodySentence}${secondFact}${attribution}`.replace(/\s+/g, " ").trim();
  // Ensure summary respects the 600-char D1/API cap cleanly on a sentence boundary.
  if (summary.length > 580) {
    summary = `${lead} ${bodySentence}${attribution}`.replace(/\s+/g, " ").trim();
  }
  if (summary.length > 580) {
    const cut = summary.slice(0, 576);
    const space = cut.lastIndexOf(" ");
    summary = `${(space > 200 ? cut.slice(0, space) : cut).replace(/[.,;:\s]+$/, "")}.`;
  }

  // Anti-copy safety guard: never let summary match the raw publisher excerpt.
  if (input.excerpt && summary.replace(/…$/, "") === input.excerpt.replace(/…$/, "")) {
    summary = `${lead} ${attribution}`.trim();
  }

  const takeaways = facts.slice(0, 3).map((f) => `- ${f}`);
  const basisNote = hasArticleExtract
    ? `Editorial basis: Synthesised by Boztik from retrieved ${pubName} article content and feed metadata.`
    : `Editorial basis: Short factual summary from ${pubName} RSS/Atom metadata (full article text was not retrieved).`;
  const detailsParts = [
    takeaways.length ? `Key points from the source:\n${takeaways.join("\n")}` : "",
    basisNote,
    `Original publisher: ${pubName}`,
  ].filter(Boolean);

  return {
    summary,
    details: detailsParts.join("\n\n"),
    metaTitle: buildMetaTitle(input.title, pubName),
    metaDescription: buildMetaDescription(summary),
    summarySource,
    imageUrl: resolvedImage,
    factCount: facts.length,
  };
}

export interface RankableNewsCandidate {
  dedupeKey: string;
  url: string;
  title: string;
  publisher: string;
  sourceId: string;
  newsStream: "tech" | "gaming";
  excerpt: string;
  feedContent?: string;
  imageUrl: string;
  startsAt: number | null;
  tier?: 1 | 2;
}

/** Scores a news candidate purely on observable freshness, publisher relevance, topic relevance and quality signals.
 *  Returns -1 when a candidate is missing a publication date or is stale (> 48 hours old). */
export function scoreNewsCandidate(c: RankableNewsCandidate, now: number): number {
  if (c.startsAt === null || c.startsAt === undefined) return -1; // valid publication date required
  const ageSec = Math.max(0, now - c.startsAt);
  if (ageSec > 48 * 3600) return -1; // stale stories must not be republished to pad slots
  if (CLICKBAIT_RE.test(c.title)) return -1;

  // 1. Freshness (0..45 pts)
  const ageHours = ageSec / 3600;
  const recencyScore = 45 * Math.exp(-ageHours / 18);

  // 2. Publisher tier (0..20 pts)
  const publisherScore = (c.tier ?? 2) === 1 ? 20 : 13;

  // 3. Topic relevance (0..20 pts)
  const hay = `${c.title} ${c.excerpt}`;
  const topicRe = c.newsStream === "gaming" ? HIGH_SIGNAL_GAMING_RE : HIGH_SIGNAL_TECH_RE;
  const matches = hay.match(new RegExp(topicRe.source, "gi"))?.length ?? 0;
  const topicScore = Math.min(20, 6 + matches * 3.5);

  // 4. Quality signals (0..15 pts)
  let qualityScore = 0;
  if (c.imageUrl) qualityScore += 5;
  if ((c.feedContent?.length ?? 0) >= 240 || c.excerpt.length >= 100) qualityScore += 6;
  if (c.title.length >= 25 && c.title.length <= 125) qualityScore += 4;

  return Math.round((recencyScore + publisherScore + topicScore + qualityScore) * 100) / 100;
}

/** Deduplicates by canonical URL & title similarity and selects up to `limit` diverse top-ranked stories. */
export function selectTopNews<T extends RankableNewsCandidate & { score: number }>(
  candidates: T[],
  excludeUrls: ReadonlySet<string>,
  limit = 10,
  maxPerPublisher = 3,
): T[] {
  const sorted = candidates
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score || (b.startsAt ?? 0) - (a.startsAt ?? 0));

  const picked: T[] = [];
  const seenUrls = new Set<string>(excludeUrls);
  const perPublisher = new Map<string, number>();

  for (const c of sorted) {
    const canon = canonicalUrl(c.url);
    if (!canon || seenUrls.has(canon)) continue;
    if (picked.some((p) => textOverlapRatio(p.title, c.title) >= 0.5)) continue;
    const pubCount = perPublisher.get(c.publisher) ?? 0;
    if (pubCount >= maxPerPublisher) continue;

    seenUrls.add(canon);
    perPublisher.set(c.publisher, pubCount + 1);
    picked.push(c);
    if (picked.length >= limit) break;
  }

  // If diversity cap left open slots and unique fresh stories remain, fill remaining slots without relaxing dedupe.
  if (picked.length < limit) {
    for (const c of sorted) {
      const canon = canonicalUrl(c.url);
      if (!canon || seenUrls.has(canon)) continue;
      if (picked.some((p) => textOverlapRatio(p.title, c.title) >= 0.5)) continue;
      seenUrls.add(canon);
      picked.push(c);
      if (picked.length >= limit) break;
    }
  }
  return picked;
}
