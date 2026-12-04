/**
 * Renewal email draft for a live Spotlight listing (pure helpers, unit tested in Node).
 * Nothing here sends anything: the administrator reviews the text and sends it from their own mail app.
 */
import { lifecycle } from "./spotlight-insights.js?v=1";

export const RENEWAL_DAYS = 7;
const SITE = "https://www.boztik.com";

/** A draft makes sense only for a live listing with an end date and an address to write to. */
export const canDraftRenewal = (profile, nowMs = Date.now()) =>
  lifecycle(profile, nowMs).key === "live" && Boolean(profile.contact_email) && Number(profile.listing_expires_at || 0) * 1000 > nowMs;

export const renewalDue = (profile, nowMs = Date.now()) =>
  canDraftRenewal(profile, nowMs) && profile.listing_expires_at * 1000 - nowMs <= RENEWAL_DAYS * 86400000;

const count = (n, word) => `${Number(n).toLocaleString("en-US")} ${word}${Number(n) === 1 ? "" : "s"}`;
const sastDate = seconds => new Date(seconds * 1000).toLocaleDateString("en-ZA", { dateStyle: "long", timeZone: "Africa/Johannesburg" });

/** `stats` is { from, to, views, clicks, featured } from recorded counters, or null. Zero figures are never quoted. */
export function renewalEmail(profile, stats) {
  const figures = !stats ? [] : [
    stats.views > 0 && `- ${count(stats.views, "profile view")}`,
    stats.clicks > 0 && `- ${count(stats.clicks, "click")} through to your links`,
    stats.featured > 0 && `- Shown in a featured placement ${count(stats.featured, "time")}`,
  ].filter(Boolean);
  return {
    to: profile.contact_email,
    subject: `Your Boztik Spotlight results, listing ends ${sastDate(profile.listing_expires_at)}`,
    body: [
      `Hello ${profile.display_name},`, "",
      `Your Boztik Spotlight listing ends on ${sastDate(profile.listing_expires_at)}.`, "",
      ...(figures.length ? [`Here is what was recorded from ${stats.from} to ${stats.to}:`, ...figures, ""] : []),
      "Once it ends, you're welcome to apply again for another free 30-day listing:",
      `${SITE}/spotlight/submit/`, "",
      "If fresh images would help your next listing, I also do photo editing: portraits and headshots, restoration, object removal and enhancement. There is no upfront payment:",
      `${SITE}/services.html`, "",
      "If you'd rather not hear about my services, just reply and say so.", "",
      "Kind regards,", "Clint", "Boztik", SITE,
    ].join("\n"),
  };
}

export const mailtoLink = ({ to, subject, body }) =>
  `mailto:${encodeURIComponent(to).replace(/%40/g, "@")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body.replace(/\n/g, "\r\n"))}`;
