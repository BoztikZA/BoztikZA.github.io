// Overview "what do I do next": today's queue, recent publications, upcoming dates and admin activity.
// Every number is read from the Worker. A source that fails shows "—" with the reason; nothing is estimated.
import { ccApi, h, onDashboardShown, openSection } from "./cc-api.js";
import { onAuthChange } from "./auth.js";

const $ = (id) => document.getElementById(id);
const tiles = $("cco-tiles");
let spotlight = null; // published by spotlight-manager.js, which already polls it
let spotlightError = "";
let data = {};
let loading = false;
let refreshQueued = false;
let authGeneration = 0;

const nf = (n) => n == null || n === "" || !Number.isFinite(Number(n)) ? "—" : Number(n).toLocaleString("en-ZA");
const validTimestamp = (value) => value != null && value !== "" && Number.isFinite(Number(value)) && Number(value) > 0;
const day = (sec) => validTimestamp(sec)
  ? new Date(Number(sec) * 1000).toLocaleDateString("en-ZA", { day: "numeric", month: "short" })
  : "date unavailable";
const inDays = (sec) => {
  const delta = Number(sec) * 1000 - Date.now();
  if (!Number.isFinite(delta)) return "date unavailable";
  if (delta < 0) return "overdue";
  const days = Math.ceil(delta / 86400000);
  return days <= 1 ? (days === 0 ? "today" : "tomorrow") : `in ${days} days`;
};
const goDiscover = (filter) => { openSection("discover"); window.dispatchEvent(new CustomEvent("boztik:open-discover", { detail: { filter } })); };

function tile({ label, value, note, onClick, alert }) {
  return h("button", { type: "button", class: `cco-tile${alert ? " is-alert" : ""}`, onclick: onClick },
    h("span", { class: "cco-tile-label", text: label }), h("strong", { class: "cco-tile-value", text: value }), h("small", { text: note }));
}

function renderTiles() {
  if (!tiles) return;
  const d = data, list = [];
  const counts = d.discover?.value?.counts;
  list.push(tile({ label: "Discover to review", value: counts ? nf(counts.pending) : "—", note: counts ? `${nf(counts.new_candidates)} found in 24 h` : d.discover?.error ?? "Loading…", alert: counts?.pending > 0, onClick: () => goDiscover("pending") }));

  const unread = spotlight?.moderation?.unread_count, pending = spotlight?.moderation?.pending_decision_count;
  list.push(tile({ label: "Spotlight new", value: spotlight ? nf(unread) : "—", note: spotlight ? (spotlightError ? "Refresh failed; showing last loaded data" : `${nf(pending)} awaiting a decision`) : (spotlightError || "Loading…"), alert: unread > 0, onClick: () => openSection("spotlight") }));

  const active = d.analytics?.value?.deliveries;
  list.push(tile({ label: "Active deliveries", value: active ? nf(active.active) : "—", note: active ? `${nf(active.expiring_soon)} expiring soon` : d.analytics?.error ?? "Loading…", alert: active?.expiring_soon > 0, onClick: () => openSection("deliveries") }));

  const site = d.summary?.value?.website;
  let change = "previous 7-day comparison unavailable";
  const currentViews = Number(site?.total_views);
  const previousViews = site?.prev_total_views == null ? null : Number(site.prev_total_views);
  if (Number.isFinite(currentViews) && previousViews !== null && Number.isFinite(previousViews)) {
    if (previousViews === 0) {
      change = currentViews > 0
        ? "New activity · previous 7 days had 0 views"
        : "0 views in both 7-day periods";
    } else {
      const pct = Math.round(((currentViews - previousViews) / previousViews) * 100);
      change = `${pct > 0 ? "▲" : pct < 0 ? "▼" : "▬"} ${Math.abs(pct)}% vs previous 7 days`;
    }
  }
  list.push(tile({ label: "Website views · 7 days", value: site ? nf(site.total_views) : "—", note: site ? change : d.summary?.error ?? "Loading…", onClick: () => openSection("analytics") }));

  const schedule = d.reviews?.value?.schedule;
  const nextDueValid = validTimestamp(schedule?.next_due_at);
  list.push(tile({
    label: "15-day review",
    value: !schedule ? "—" : schedule.due ? "Due" : nextDueValid ? `${Math.max(1, Math.ceil((Number(schedule.next_due_at) - Date.now() / 1000) / 86400))} d` : "—",
    note: !schedule ? d.reviews?.error ?? "Loading…" : schedule.due ? "Open reports to generate it" : nextDueValid ? `next ${day(schedule.next_due_at)}` : "Next review date unavailable · check Reports",
    alert: schedule?.due, onClick: () => openSection("reports"),
  }));

  const learners = d.learning?.value?.learners;
  list.push(tile({ label: "Learners active · 7 days", value: learners ? nf(learners.active7d) : "—", note: learners ? `${nf(learners.new7d)} new · ${nf(learners.total)} total` : d.learning?.error ?? "Loading…", onClick: () => openSection("learning") }));

  const failing = (d.discover?.value?.sources ?? []).filter((s) => s.health === "failing" || s.health === "outdated");
  if (failing.length) list.push(tile({ label: "Sources failing", value: nf(failing.length), note: failing[0].label, alert: true, onClick: () => goDiscover("sources") }));
  tiles.replaceChildren(...list);
}

const emptyRow = (text) => h("li", { class: "cco-empty", text });
const rowButton = (title, meta, onClick) => h("li", {}, h("button", { type: "button", class: "cco-row", onclick: onClick }, h("strong", { text: title }), h("small", { text: meta })));

function renderPublications() {
  const host = $("cco-publications");
  if (!host) return;
  const items = [
    ...(data.discoverItems?.value?.published ?? []).map((i) => ({ at: i.published_at, title: i.title, kind: "Discover", go: () => goDiscover("published") })),
    ...(spotlight?.profiles ?? []).filter((p) => p.status === "published" && p.published_at).map((p) => ({ at: p.published_at, title: p.display_name, kind: "Spotlight", go: () => openSection("spotlight") })),
  ].filter((i) => i.at).sort((a, b) => b.at - a.at).slice(0, 5);
  host.replaceChildren(...(items.length ? items.map((i) => rowButton(i.title, `${i.kind} · ${day(i.at)}`, i.go)) : [emptyRow(spotlightError || (spotlight === null ? "Loading Spotlight publication data…" : data.discoverItems?.error || "Nothing published yet."))]));
}

function renderUpcoming() {
  const host = $("cco-upcoming");
  if (!host) return;
  const now = Date.now() / 1000, rows = [];
  const schedule = data.reviews?.value?.schedule;
  if (schedule) {
    const dueAt = Number(schedule.next_due_at);
    if (schedule.due || validTimestamp(dueAt)) {
      const meta = schedule.next_due_at == null
        ? "Due · no review completed yet"
        : schedule.due
          ? `Overdue · due ${day(dueAt)}`
          : `Due ${day(dueAt)} · ${inDays(dueAt)}`;
      rows.push({ at: validTimestamp(dueAt) ? dueAt : now, title: "15-day performance review", meta, go: () => openSection("reports") });
    }
  }
  for (const p of spotlight?.profiles ?? []) {
    const expiresAt = Number(p.review_expires_at);
    if (["new", "under_review"].includes(p.application_status) && validTimestamp(expiresAt) && expiresAt > now) rows.push({ at: expiresAt, title: `Spotlight decision: ${p.display_name || "Unnamed application"}`, go: () => window.dispatchEvent(new CustomEvent("boztik:open-spotlight", { detail: { id: p.id } })) });
  }
  for (const i of data.discoverItems?.value?.expiring ?? []) {
    const endsAt = Number(i.ends_at);
    if (Number.isFinite(endsAt) && endsAt > now) rows.push({ at: endsAt, title: `Offer ends: ${i.title}`, go: () => goDiscover("expiring") });
  }
  rows.sort((a, b) => a.at - b.at);
  const unavailable = [data.reviews?.error, data.discoverItems?.error, spotlightError].filter(Boolean);
  const emptyMessage = spotlight === null && !spotlightError
    ? "Loading Spotlight schedule information…"
    : unavailable.length
      ? "Some schedule information could not be loaded. Check the Reports and Discover sections for details."
      : "Nothing scheduled.";
  host.replaceChildren(...(rows.length ? rows.slice(0, 6).map((r) => rowButton(r.title, r.meta ?? `${day(r.at)} · ${inDays(r.at)}`, r.go)) : [emptyRow(emptyMessage)]));
}

function renderActivity() {
  const host = $("cco-activity");
  if (!host) return;
  const items = data.activity?.value?.items;
  if (!items) { host.replaceChildren(emptyRow(data.activity?.needsUpdate ? "Starts recording after the Worker update." : data.activity?.error ?? "Loading…")); return; }
  host.replaceChildren(...(items.length ? items.map((i) => h("li", { class: "cco-log" },
    h("strong", { text: `${i.area || "Activity"} · ${i.action || "Update"}` }), h("small", { text: validTimestamp(i.at) ? new Date(Number(i.at) * 1000).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short" }) : "Date unavailable" }))) : [emptyRow("No changes recorded yet.")]));
}

const render = () => { renderTiles(); renderPublications(); renderUpcoming(); renderActivity(); };

export async function refreshOverview() {
  if (loading) { refreshQueued = true; return; }
  loading = true;
  const requestGeneration = authGeneration;
  const sources = {
    discover: "discover/overview", analytics: "analytics/overview", summary: "analytics/summary?period=7d",
    reviews: "reviews",
    learning: "learning/summary", discoverItems: "discover/dashboard-items",
    activity: "activity?limit=8",
  };
  try {
    await Promise.all(Object.entries(sources).map(async ([key, path]) => {
      try {
        const value = await ccApi(path);
        if (requestGeneration !== authGeneration) return;
        data[key] = { value };
      } catch (e) {
        if (requestGeneration !== authGeneration) return;
        data[key] = { error: e.needsWorkerUpdate ? "Needs the Worker update" : e.message, needsUpdate: e.needsWorkerUpdate };
      }
      if (requestGeneration === authGeneration) render(); // show each current-session result as it arrives
    }));
    if (requestGeneration === authGeneration) {
      window.dispatchEvent(new CustomEvent("boztik:overview-data", { detail: data }));
    }
  } finally {
    loading = false;
    // A refresh may have been queued by the new session while this older
    // session's requests were still settling. Do not discard that request just
    // because the generation that started this run is now stale.
    const shouldRefreshAgain = refreshQueued;
    refreshQueued = false;
    if (shouldRefreshAgain) void refreshOverview();
  }
}

window.addEventListener("boztik:spotlight-data", (e) => { spotlight = e.detail; spotlightError = ""; render(); });
window.addEventListener("boztik:spotlight-error", (e) => { spotlightError = e.detail?.message || "Spotlight could not be refreshed."; render(); });
$("dash-refresh")?.addEventListener("click", () => { void refreshOverview(); });
$("tab-overview")?.addEventListener("click", () => { void refreshOverview(); });
window.addEventListener("boztik:reviews-changed", () => { void refreshOverview(); });
onAuthChange((session) => {
  // Every session change invalidates the previous session's overview snapshot.
  // If the dashboard is already visible (for example, a sign-in in another tab),
  // refresh now; an in-flight old-session refresh will queue this new one.
  authGeneration += 1;
  refreshQueued = false;
  data = {};
  spotlight = null;
  spotlightError = "";
  render();
  if (session && dashboardVisible()) {
    if (loading) refreshQueued = true;
    else void refreshOverview();
  }
});
onDashboardShown(() => { void refreshOverview(); });
