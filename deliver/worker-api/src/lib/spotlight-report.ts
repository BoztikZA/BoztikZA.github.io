// Spotlight performance reports (admin only). Reads the same daily aggregates as the analytics screens and exposes
// only public listing facts plus counters: never contact details, notes, review history or other profiles' data.
import type { Env } from "../types";
import { HttpError } from "../types";
import { localDay } from "./db";
import { linkLabel } from "./spotlight-links";

export const REPORT_PERIODS = ["7d", "30d", "90d", "all", "listing", "custom"] as const;
export const MAX_REPORT_DAYS = 731;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const toMs = (day: string) => Date.parse(day + "T00:00:00Z");
export const addDays = (day: string, delta: number) => new Date(toMs(day) + delta * 86400000).toISOString().slice(0, 10);
const isRealDay = (v: string) => DAY.test(v) && Number.isFinite(toMs(v)) && new Date(toMs(v)).toISOString().slice(0, 10) === v;

export interface DayRow {
  day: string; views: number; unique_views: number; featured_impressions: number; outbound_clicks: number;
  website_clicks: number; social_clicks: number; media_clicks: number; download_clicks: number;
  player_interactions: number; completed_plays: number;
}
const COUNTERS = ["views", "unique_views", "featured_impressions", "outbound_clicks", "website_clicks", "social_clicks", "media_clicks", "download_clicks", "player_interactions", "completed_plays"] as const;

export interface SpotlightReport {
  profile: { id: string; display_name: string; slug: string; category: string; listing_status: "live" | "expired" | "not published"; published_at: number | null; listing_expires_at: number | null; public_url: string | null; featured_now: boolean };
  period: { key: string; from: string; to: string; truncated: boolean };
  generated_at: number;
  totals: Omit<DayRow, "day"> & { other_clicks: number };
  click_rate: number | null;
  series: DayRow[];
  links: Array<{ key: string; label: string; clicks: number }>;
  sources: Array<{ source: string; views: number }>;
  weekly: Array<{ week_start: string; status: string; headline: string; views: number; website_clicks: number; download_clicks: number }>;
  link_tracking: { available: boolean; since: string | null };
}

export async function spotlightReport(env: Env, profileId: string, query: URLSearchParams, nowSeconds = Math.floor(Date.now() / 1000)): Promise<SpotlightReport> {
  const profile = await env.DB.prepare(
    "SELECT id,slug,display_name,category,status,created_at,published_at,listing_expires_at,featured_until FROM spotlight_profiles WHERE id=?",
  ).bind(profileId).first<any>();
  if (!profile) throw new HttpError(404, "profile_not_found", "Profile not found.");

  const today = localDay(env, nowSeconds);
  const firstMetric = await env.DB.prepare("SELECT MIN(day) AS d FROM spotlight_daily_metrics WHERE profile_id=?").bind(profileId).first<{ d: string | null }>();
  const listingStart = profile.published_at ? localDay(env, Number(profile.published_at)) : null;
  const created = localDay(env, Number(profile.created_at));
  const key = query.get("period") || "30d";
  let from: string, to = today;
  if (key === "7d" || key === "30d" || key === "90d") from = addDays(today, 1 - Number(key.slice(0, -1)));
  else if (key === "all") from = [firstMetric?.d, listingStart, created].filter((v): v is string => Boolean(v)).sort()[0]!;
  else if (key === "listing") {
    if (!listingStart) throw new HttpError(422, "not_published", "This profile has never been published, so it has no listing period yet.");
    from = listingStart;
    if (profile.listing_expires_at) {
      const end = localDay(env, Number(profile.listing_expires_at));
      if (end < today) to = end;
    }
  } else if (key === "custom") {
    from = query.get("from") || ""; to = query.get("to") || "";
    if (!isRealDay(from) || !isRealDay(to) || from > to || to > today || (toMs(to) - toMs(from)) / 86400000 >= MAX_REPORT_DAYS) {
      throw new HttpError(422, "invalid_report_range", `Choose a valid date range, ending no later than today, of up to ${MAX_REPORT_DAYS} days.`);
    }
  } else throw new HttpError(422, "invalid_report_period", "Choose a valid reporting period.");
  if (from > to) from = to;
  let truncated = false;
  if ((toMs(to) - toMs(from)) / 86400000 >= MAX_REPORT_DAYS) { from = addDays(to, 1 - MAX_REPORT_DAYS); truncated = true; }

  const metrics = await env.DB.prepare(
    `SELECT day,views,unique_views,featured_impressions,outbound_clicks,website_clicks,social_clicks,media_clicks,player_interactions,completed_plays
       FROM spotlight_daily_metrics WHERE profile_id=? AND day>=? AND day<=?`,
  ).bind(profileId, from, to).all<any>();

  let linkRows: any[] = [], since: string | null = null, available = true;
  try {
    linkRows = (await env.DB.prepare("SELECT day,link_key,clicks FROM spotlight_link_daily WHERE profile_id=? AND day>=? AND day<=?").bind(profileId, from, to).all<any>()).results || [];
    since = (await env.DB.prepare("SELECT MIN(day) AS d FROM spotlight_link_daily").first<{ d: string | null }>())?.d ?? null;
  } catch (error) {
    // Only a missing table (migration 0028 pending) is tolerated; anything else is a real fault.
    if (!/no such table/i.test(String(error))) throw error;
    available = false;
  }

  const byDay = new Map<string, any>((metrics.results || []).map((r: any) => [r.day, r]));
  const downloadsByDay = new Map<string, number>();
  const linkTotals = new Map<string, number>();
  for (const row of linkRows) {
    linkTotals.set(row.link_key, (linkTotals.get(row.link_key) || 0) + Number(row.clicks));
    if (String(row.link_key).startsWith("download:")) downloadsByDay.set(row.day, (downloadsByDay.get(row.day) || 0) + Number(row.clicks));
  }
  const series: DayRow[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const r = byDay.get(d);
    const row = { day: d } as DayRow;
    for (const c of COUNTERS) row[c] = c === "download_clicks" ? downloadsByDay.get(d) || 0 : Number(r?.[c] || 0);
    series.push(row);
  }
  const totals = {} as SpotlightReport["totals"];
  for (const c of COUNTERS) totals[c] = series.reduce((n, r) => n + r[c], 0);
  totals.other_clicks = Math.max(0, totals.outbound_clicks - totals.website_clicks - totals.social_clicks - totals.media_clicks - totals.download_clicks);

  const sources = await env.DB.prepare(
    "SELECT source,SUM(views) AS views FROM spotlight_source_daily WHERE profile_id=? AND day>=? AND day<=? GROUP BY source ORDER BY views DESC",
  ).bind(profileId, from, to).all<any>();
  const weekly = await env.DB.prepare(
    `SELECT w.week_start,w.status,w.headline,COALESCE(SUM(d.views),0) AS views,COALESCE(SUM(d.website_clicks),0) AS website_clicks,COALESCE(SUM(d.download_clicks),0) AS download_clicks
       FROM spotlight_weekly w LEFT JOIN spotlight_weekly_daily d ON d.weekly_id=w.id AND d.day>=? AND d.day<=?
      WHERE w.profile_id=? AND w.status IN ('published','archived') GROUP BY w.id ORDER BY w.week_start DESC`,
  ).bind(from, to, profileId).all<any>();

  const live = profile.status === "published" && (!profile.listing_expires_at || Number(profile.listing_expires_at) > nowSeconds);
  return {
    profile: {
      id: profile.id, display_name: profile.display_name, slug: profile.slug, category: profile.category,
      listing_status: live ? "live" : listingStart ? "expired" : "not published",
      published_at: profile.published_at ?? null, listing_expires_at: profile.listing_expires_at ?? null,
      public_url: live ? "https://www.boztik.com/spotlight/profile.html?slug=" + encodeURIComponent(profile.slug) : null,
      featured_now: live && Number(profile.featured_until || 0) > nowSeconds,
    },
    period: { key, from, to, truncated },
    generated_at: nowSeconds,
    totals,
    click_rate: totals.views > 0 ? totals.outbound_clicks / totals.views : null,
    series,
    links: [...linkTotals].map(([k, clicks]) => ({ key: k, label: linkLabel(k), clicks })).sort((a, b) => b.clicks - a.clicks || a.key.localeCompare(b.key)),
    sources: (sources.results || []).map((r: any) => ({ source: r.source, views: Number(r.views || 0) })),
    weekly: (weekly.results || []).map((r: any) => ({ week_start: r.week_start, status: r.status, headline: r.headline || "", views: Number(r.views), website_clicks: Number(r.website_clicks), download_clicks: Number(r.download_clicks) })),
    link_tracking: { available, since },
  };
}

const n = (v: number) => v.toLocaleString("en-US");
export const percent = (rate: number | null) => rate === null ? "Not measurable" : (rate * 100).toFixed(1) + "%";
const plural = (v: number, word: string) => `${n(v)} ${word}${v === 1 ? "" : "s"}`;

/** Plain factual sentences built only from recorded counters. */
export function reportSummary(r: SpotlightReport): string[] {
  const t = r.totals;
  if (!t.views && !t.outbound_clicks && !t.featured_impressions) {
    return ["No public activity was recorded for this listing in the reporting period. A short period or a newly published listing can have little or no data yet."];
  }
  const out = [`The profile page was viewed ${n(t.views)} time${t.views === 1 ? "" : "s"} and visitors made ${plural(t.outbound_clicks, "outbound click")}.`];
  if (r.click_rate !== null) out.push(`That is ${percent(r.click_rate)} outbound clicks per profile view.`);
  const best = r.series.reduce((a, b) => (b.views > a.views ? b : a), r.series[0]!);
  if (best.views > 0) out.push(`The busiest day for profile views was ${best.day} (${plural(best.views, "view")}).`);
  if (r.links[0]) out.push(`The most used tracked destination was ${r.links[0].label} (${plural(r.links[0].clicks, "click")}).`);
  if (t.featured_impressions) out.push(`The listing was shown in a featured placement ${plural(t.featured_impressions, "time")}.`);
  return out;
}

export function reportNotes(r: SpotlightReport): string[] {
  const notes = [
    "Profile views count loads of this listing's own page. They are not a count of different people.",
    "Daily unique visitors are estimated per day and added together, so someone returning on another day counts again.",
    "Outbound clicks count visitors following a link away from the profile page. They are not sales, installs or sign-ups.",
    "Featured impressions count the listing appearing in a featured placement (homepage or Spotlight page). They are separate from profile views, and no click-through rate is calculated against them.",
    "Click rate is outbound clicks divided by profile views, so it can exceed 100% if visitors follow several links.",
    "Signed-in administrator previews and recognised automated clients are excluded.",
  ];
  if (!r.link_tracking.available || !r.link_tracking.since) notes.push("Per-link and app-store click detail has not been recorded yet; such clicks appear in the total and under Other.");
  else if (r.link_tracking.since > r.period.from) notes.push(`Per-link and app-store click detail starts on ${r.link_tracking.since}. Earlier clicks are in the totals but not broken down by link.`);
  if (r.period.truncated) notes.push(`The period was limited to the most recent ${MAX_REPORT_DAYS} days.`);
  return notes;
}

/** Quotes every cell and neutralises spreadsheet formulas. */
const cell = (v: unknown) => {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
};

export function reportCsv(r: SpotlightReport): string {
  const rows: unknown[][] = [
    ["Boztik Spotlight performance report"], ["Profile", r.profile.display_name], ["Period start", r.period.from], ["Period end", r.period.to],
    ["Generated", new Date(r.generated_at * 1000).toISOString()], ["Outbound click rate", percent(r.click_rate)], [],
    ["Date", "Profile views", "Daily unique visitors", "Featured impressions", "Outbound clicks (all)", "Website clicks", "Social clicks", "Media clicks", "App/download clicks", "Other or unclassified clicks", "Player starts", "Completed plays"],
    ...r.series.map(d => [d.day, d.views, d.unique_views, d.featured_impressions, d.outbound_clicks, d.website_clicks, d.social_clicks, d.media_clicks, d.download_clicks,
      Math.max(0, d.outbound_clicks - d.website_clicks - d.social_clicks - d.media_clicks - d.download_clicks), d.player_interactions, d.completed_plays]),
    ["Total", r.totals.views, r.totals.unique_views, r.totals.featured_impressions, r.totals.outbound_clicks, r.totals.website_clicks, r.totals.social_clicks, r.totals.media_clicks, r.totals.download_clicks, r.totals.other_clicks, r.totals.player_interactions, r.totals.completed_plays],
    [], ["Tracked destination", "Clicks"], ...r.links.map(l => [l.label, l.clicks]),
    [], ["Visit source", "Profile views"], ...r.sources.map(s => [s.source, s.views]),
    [], ["Notes"], ...reportNotes(r).map(note => [note]),
  ];
  return "﻿" + rows.map(row => row.map(v => typeof v === "number" ? String(v) : cell(v)).join(",")).join("\r\n") + "\r\n";
}
