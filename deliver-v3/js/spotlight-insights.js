/**
 * Pure Spotlight programme helpers for the Command Centre (no DOM, unit tested in Node).
 * Every application is a standard 30-day listing; Feature of the Week is an optional extra on the same application,
 * so the two requested types are "standard only" and "standard + Feature of the Week".
 */
export function promotionType(profile) {
  return profile?.editorial_opt_in
    ? { key: "both", badge: "★ FEATURE OF THE WEEK + STANDARD", label: "Both: Standard Spotlight listing and Feature of the Week" }
    : { key: "standard", badge: "STANDARD SPOTLIGHT", label: "Standard Spotlight listing only" };
}

const EDITORIAL_STATUS = { candidate: "awaiting editorial review", approved: "approved as a candidate", declined: "not selected" };
export const editorialStatusLabel = profile => profile?.editorial_opt_in ? EDITORIAL_STATUS[profile.editorial_status] || "awaiting editorial review" : "did not apply";

/** One unambiguous state per record: pending, approved, live, rejected, expired or archived. */
export function lifecycle(profile, nowMs = Date.now()) {
  const expiresAt = Number(profile.listing_expires_at || 0) * 1000;
  if (profile.application_status === "declined") return { key: "rejected", label: "Rejected" };
  if (profile.application_status === "expired" || (profile.status === "published" && expiresAt && expiresAt <= nowMs)) return { key: "expired", label: "Expired" };
  if (profile.status === "archived") return profile.archived_at && (profile.published_at || profile.application_status === "published") ? { key: "expired", label: "Expired" } : { key: "archived", label: "Archived" };
  if (profile.status === "published") return { key: "live", label: "Live" };
  if (profile.application_status === "approved") return { key: "approved", label: "Approved, not live" };
  return { key: "pending", label: profile.awaiting_applicant ? "Pending · waiting on applicant" : "Pending review" };
}

export const SOON_DAYS = 7;

/** Why a profile needs an administrator, most urgent first. An empty list means nothing to do. */
export function attentionReasons(profile, nowMs = Date.now()) {
  const state = lifecycle(profile, nowMs).key;
  const out = [];
  const within = (seconds, ms) => seconds && seconds * 1000 > nowMs && seconds * 1000 - nowMs <= ms;
  if (state === "pending" && !profile.awaiting_applicant) {
    out.push(within(profile.review_expires_at, 86400000) ? "Decision deadline within 24 hours" : "Application awaiting your decision");
  }
  if (state === "approved") out.push(within(profile.review_expires_at, 86400000) ? "Approved: publish within 24 hours" : "Approved but not published");
  if (profile.editorial_opt_in && (profile.editorial_status || "candidate") === "candidate" && ["pending", "approved", "live"].includes(state)) out.push("Feature of the Week application not reviewed");
  if (state === "live" && within(profile.listing_expires_at, SOON_DAYS * 86400000)) out.push(`Listing expires within ${SOON_DAYS} days`);
  if (profile.invalid_social_links?.length && ["pending", "approved", "live"].includes(state)) out.push("Invalid social link");
  return out;
}

export function programmeCounts(profiles, nowMs = Date.now()) {
  const counts = { total: profiles.length, live: 0, pending: 0, approved: 0, rejected: 0, expired: 0, archived: 0, featured: 0, weeklyApplications: 0, weeklyUnreviewed: 0, attention: 0 };
  for (const p of profiles) {
    const state = lifecycle(p, nowMs).key;
    counts[state] += 1;
    if (state === "live" && p.featured) counts.featured += 1;
    if (p.editorial_opt_in) {
      counts.weeklyApplications += 1;
      if ((p.editorial_status || "candidate") === "candidate" && ["pending", "approved", "live"].includes(state)) counts.weeklyUnreviewed += 1;
    }
    if (attentionReasons(p, nowMs).length) counts.attention += 1;
  }
  return counts;
}

/** Re-buckets daily report rows by day, week (Monday start) or calendar month. */
export function groupSeries(series, unit) {
  const keyOf = day => {
    if (unit === "month") return day.slice(0, 7);
    if (unit !== "week") return day;
    const date = new Date(day + "T00:00:00Z");
    date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
    return date.toISOString().slice(0, 10);
  };
  const groups = new Map();
  for (const row of series) {
    const key = keyOf(row.day);
    const g = groups.get(key) || { key, views: 0, outbound_clicks: 0, featured_impressions: 0 };
    g.views += row.views; g.outbound_clicks += row.outbound_clicks; g.featured_impressions += row.featured_impressions;
    groups.set(key, g);
  }
  return [...groups.values()];
}
