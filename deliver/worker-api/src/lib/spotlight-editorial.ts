// Spotlight 2.0 editorial helpers: categories, weekly calendar (Africa/Johannesburg), story validation and
// voluntary-support amount validation. Pure functions only (no database access) so they are easy to test.
import { HttpError } from "../types";

/** Internal image slot for the private editorial photograph (gallery uses 1-2, the main image 0). */
export const EDITORIAL_SLOT = 9;

export const EDITORIAL_CATEGORIES = ["business", "creator", "indie", "startup"] as const;
export type EditorialCategory = (typeof EDITORIAL_CATEGORIES)[number];

export const EDITORIAL_CATEGORY_LABELS: Record<EditorialCategory, string> = {
  business: "Business of the Week",
  creator: "Creator of the Week",
  indie: "Indie Project of the Week",
  startup: "Startup of the Week",
};

export const isEditorialCategory = (value: unknown): value is EditorialCategory =>
  typeof value === "string" && (EDITORIAL_CATEGORIES as readonly string[]).includes(value);

// ---------------------------------------------------------------------------
// Calendar. The single configured timezone for every weekly boundary is Africa/Johannesburg.
// South Africa observes no daylight saving, so the offset is a constant UTC+2 and needs no tz database.
// A week runs Monday 00:00:00 SAST to the following Monday 00:00:00 SAST (exactly seven days).
// ---------------------------------------------------------------------------
export const SPOTLIGHT_TIMEZONE = "Africa/Johannesburg";
export const SAST_OFFSET_SECONDS = 2 * 60 * 60;
export const WEEK_SECONDS = 7 * 24 * 60 * 60;
const DAY_SECONDS = 24 * 60 * 60;

/** Monday (YYYY-MM-DD, SAST) of the week containing the instant. */
export function weekStartDate(epochSeconds: number): string {
  const local = epochSeconds + SAST_OFFSET_SECONDS;
  const dayNumber = Math.floor(local / DAY_SECONDS); // days since 1970-01-01 (a Thursday)
  const sinceMonday = (dayNumber + 3) % 7; // 1970-01-01 is Thursday => (0+3)%7=3 days after Monday
  const monday = new Date((dayNumber - sinceMonday) * DAY_SECONDS * 1000);
  return monday.toISOString().slice(0, 10);
}

export function isWeekStartDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + "T00:00:00Z");
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value && parsed.getUTCDay() === 1;
}

/** Epoch seconds of Monday 00:00 SAST for a week-start date. */
export function weekStartEpoch(weekStart: string): number {
  if (!isWeekStartDate(weekStart)) throw new HttpError(422, "invalid_week", "Choose a Monday (YYYY-MM-DD) as the week start.");
  return Date.parse(weekStart + "T00:00:00Z") / 1000 - SAST_OFFSET_SECONDS;
}

export function addWeeks(weekStart: string, weeks: number): string {
  return new Date(Date.parse(weekStart + "T00:00:00Z") + weeks * WEEK_SECONDS * 1000).toISOString().slice(0, 10);
}

/**
 * Suggested four-week rotation. This is only a SUGGESTION: administrators may pick any category for any week
 * (for example when no suitable candidate exists in the suggested one).
 */
export function suggestedCategory(weekStart: string): EditorialCategory {
  const weeksSinceFirstMonday = Math.round((Date.parse(weekStart + "T00:00:00Z") - Date.parse("1970-01-05T00:00:00Z")) / (WEEK_SECONDS * 1000));
  return EDITORIAL_CATEGORIES[((weeksSinceFirstMonday % 4) + 4) % 4]!;
}

// ---------------------------------------------------------------------------
// Editorial story (stored separately from the public listing description).
// ---------------------------------------------------------------------------
export const STORY_FIELDS = [
  { key: "about", label: "Tell us about yourself and what you do." },
  { key: "inspiration", label: "What inspired you to start your business, creative journey or project?" },
  { key: "challenge", label: "What has been your biggest challenge so far?" },
  { key: "proud", label: "What are you most proud of?" },
  { key: "different", label: "What makes your work or project different?" },
  { key: "ambitions", label: "What are your ambitions for the future?" },
  { key: "advice", label: "What advice would you give someone wanting to follow a similar path?" },
] as const;
export type StoryKey = (typeof STORY_FIELDS)[number]["key"];
export type EditorialStory = Record<StoryKey, string> & { extra: string };

const STORY_MIN = 10;
const STORY_MAX = 1500;

const cleanText = (value: unknown, max: number): string =>
  typeof value === "string" ? value.replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, max) : "";

/** Validates the editorial answers. Throws a 422 naming the first missing/short answer. */
export function checkedEditorialStory(value: unknown): EditorialStory {
  let raw: unknown = value;
  if (typeof value === "string") {
    try { raw = JSON.parse(value); } catch { throw new HttpError(422, "invalid_editorial_story", "Check your Spotlight of the Week answers and try again."); }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new HttpError(422, "invalid_editorial_story", "Answer the Spotlight of the Week questions to be considered.");
  }
  const record = raw as Record<string, unknown>;
  const story = { extra: cleanText(record.extra, STORY_MAX) } as EditorialStory;
  for (const field of STORY_FIELDS) {
    const answer = cleanText(record[field.key], STORY_MAX);
    if (answer.length < STORY_MIN) {
      throw new HttpError(422, "editorial_answer_required", `Please answer: "${field.label}" (at least ${STORY_MIN} characters).`);
    }
    story[field.key] = answer;
  }
  return story;
}

/** Tolerant parse of a stored story for admin display; returns null when absent or malformed. */
export function parseStoredStory(value: unknown): EditorialStory | null {
  if (typeof value !== "string" || !value) return null;
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    const story = { extra: cleanText(parsed.extra, STORY_MAX) } as EditorialStory;
    for (const field of STORY_FIELDS) story[field.key] = cleanText(parsed[field.key], STORY_MAX);
    return story;
  } catch { return null; }
}

// ---------------------------------------------------------------------------
// Voluntary support. Contributions are optional, one-off, USD, and made on PayPal's own site (paypal.me).
// Nothing here records, verifies or claims a payment: Boztik cannot verify a paypal.me payment, so the
// application never depends on it and no "received" message is ever produced.
// ---------------------------------------------------------------------------
export const SUPPORT_PAYPAL_ME = "https://paypal.me/angry5p1c3";
export const SUPPORT_PRESETS_USD = [2, 5, 10] as const;
export const SUPPORT_MIN_USD = 1;
export const SUPPORT_MAX_USD = 500;

/** Parses a dollar amount (number or numeric string, max two decimals). Rejects anything else. */
export function parseSupportAmountUsd(input: unknown): number {
  const text = typeof input === "number" ? String(input) : typeof input === "string" ? input.trim() : "";
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(text)) {
    throw new HttpError(422, "invalid_amount", "Enter an amount in US dollars, for example 5 or 7.50.");
  }
  const cents = Math.round(Number(text) * 100);
  if (cents < SUPPORT_MIN_USD * 100) throw new HttpError(422, "amount_too_small", `The minimum contribution is $${SUPPORT_MIN_USD}.`);
  if (cents > SUPPORT_MAX_USD * 100) throw new HttpError(422, "amount_too_large", `The maximum contribution is $${SUPPORT_MAX_USD}.`);
  return cents;
}

/** The only URL the browser is ever sent to for support: fixed host and path, amount + USD currency only. */
export function supportLink(cents: number): { amount_cents: number; amount_display: string; currency: "USD"; url: string } {
  const dollars = Math.floor(cents / 100);
  const remainder = cents % 100;
  const amount = remainder === 0 ? String(dollars) : `${dollars}.${String(remainder).padStart(2, "0")}`;
  return { amount_cents: cents, amount_display: `$${remainder === 0 ? dollars : amount} USD`, currency: "USD", url: `${SUPPORT_PAYPAL_ME}/${amount}USD` };
}
