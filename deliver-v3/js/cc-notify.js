// Notification centre: new Spotlight applications (with history and mark-as-read), Discover items waiting for
// review and the 15-day review reminder. Everything is derived from records the Worker already keeps, so nothing
// is duplicated or deleted. Device alerts are optional and work only while the Command Centre is open in a tab
// (no push server is used).
import { ccApi, h, openSection, dashboardVisible } from "./cc-api.js";
import { onAuthChange } from "./auth.js";

const $ = (id) => document.getElementById(id);
const bell = $("cc-bell"), badge = $("cc-bell-badge"), dialog = $("cc-notify"), body = $("cc-notify-body");
const SEEN_KEY = "boztik_cc_alerted";
const HISTORY_DAYS = 30;
let spotlight = null, overview = null;

const readSeen = () => { try { return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) || "[]")); } catch { return new Set(); } };
const writeSeen = (set) => { try { localStorage.setItem(SEEN_KEY, JSON.stringify([...set].slice(-300))); } catch { /* private mode */ } };
const unreadProfiles = () => (spotlight?.profiles ?? []).filter((p) => p.application_status === "new" && p.review_unread);
const reviewSchedule = () => overview?.reviews?.value?.schedule;
const when = (sec) => new Date(sec * 1000).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short" });

function total() {
  return unreadProfiles().length + (reviewSchedule()?.due ? 1 : 0);
}

function openProfile(id) {
  dialog?.close();
  openSection("spotlight");
  window.dispatchEvent(new CustomEvent("boztik:open-spotlight", { detail: { id } }));
}

async function markRead(id, button) {
  button.disabled = true;
  try {
    await ccApi(`spotlight/profile/${encodeURIComponent(id)}/review`, { method: "PATCH", body: { action: "mark_read" } });
    const profile = spotlight.profiles.find((p) => p.id === id);
    if (profile) profile.review_unread = false;
    render();
    window.dispatchEvent(new CustomEvent("boztik:refresh-spotlight"));
  } catch (e) {
    button.disabled = false;
    button.textContent = e.message;
  }
}

function render() {
  const count = total();
  if (badge) { badge.textContent = count > 99 ? "99+" : String(count); badge.hidden = !count; }
  bell?.setAttribute("aria-label", count ? `Notifications, ${count} unread` : "Notifications");
  if (!body || !dialog?.open) return;

  const rows = [];
  const schedule = reviewSchedule();
  if (schedule?.due) rows.push(h("li", { class: "cc-note-row is-unread" }, h("div", {}, h("strong", { text: "15-day performance review is due" }), h("small", { text: schedule.last_completed_at ? `Last completed ${when(schedule.last_completed_at)}` : "No review completed yet" })),
    h("button", { type: "button", class: "cc-btn", text: "Open reports", onclick: () => { dialog.close(); openSection("reports"); } })));
  const pending = overview?.discover?.value?.counts?.pending;
  if (pending) rows.push(h("li", { class: "cc-note-row" }, h("div", {}, h("strong", { text: `${pending} Discover ${pending === 1 ? "item" : "items"} waiting for review` }), h("small", { text: "Unreviewed items expire after 24 hours" })),
    h("button", { type: "button", class: "cc-btn", text: "Review", onclick: () => { dialog.close(); openSection("discover"); window.dispatchEvent(new CustomEvent("boztik:open-discover", { detail: { filter: "pending" } })); } })));

  const since = Date.now() / 1000 - HISTORY_DAYS * 86400;
  const history = (spotlight?.profiles ?? []).filter((p) => p.created_at >= since || (p.application_status === "new" && p.review_unread))
    .sort((a, b) => Number(b.review_unread) - Number(a.review_unread) || b.created_at - a.created_at).slice(0, 30);
  for (const p of history) {
    const unread = p.application_status === "new" && p.review_unread;
    rows.push(h("li", { class: `cc-note-row${unread ? " is-unread" : ""}` },
      h("div", {}, h("strong", { text: `${unread ? "New application: " : ""}${p.display_name}` }), h("small", { text: `Spotlight · ${String(p.application_status || p.status).replace("_", " ")} · ${when(p.created_at)}` })),
      h("div", { class: "cc-note-actions" },
        unread ? h("button", { type: "button", class: "cc-btn", text: "Mark read", onclick: (e) => markRead(p.id, e.currentTarget) }) : null,
        h("button", { type: "button", class: "cc-btn", text: "Open", onclick: () => openProfile(p.id) }))));
  }
  body.replaceChildren(rows.length ? h("ul", { class: "cc-note-list" }, rows) : h("p", { class: "cc-muted", text: spotlight ? "No notifications in the last 30 days." : "Loading…" }));
}

/* ------------------------------------------------------- device alerts */
const supported = "Notification" in window && "serviceWorker" in navigator;
let registration = null;
const register = async () => (registration ??= await navigator.serviceWorker.register("cc-sw.js", { scope: "./dashboard.html" }));

function renderAlertControl() {
  const host = $("cc-notify-alerts");
  if (!host) return;
  if (!supported) host.replaceChildren(h("small", { text: "This browser cannot show device alerts." }));
  else if (Notification.permission === "granted") host.replaceChildren(h("small", { text: "Device alerts are on. They arrive while the Command Centre is open in a tab." }));
  else if (Notification.permission === "denied") host.replaceChildren(h("small", { text: "Device alerts are blocked in this browser's site settings." }));
  else host.replaceChildren(h("button", { type: "button", class: "cc-btn", text: "Turn on device alerts", onclick: async () => {
    try { if ((await Notification.requestPermission()) === "granted") { await register(); void alertNew(); } } catch { /* shown below */ }
    renderAlertControl();
  } }));
}

/** At most one alert per application and per review due date, on this device. */
async function alertNew() {
  if (!supported || Notification.permission !== "granted") return;
  const seen = readSeen();
  const due = reviewSchedule()?.due;
  const fresh = [
    ...unreadProfiles().map((p) => ({ key: `sp:${p.id}`, title: "New Spotlight application", body: p.display_name, view: "spotlight" })),
    ...(due ? [{ key: `review:${reviewSchedule().next_due_at ?? "first"}`, title: "15-day review due", body: "Open reports to generate it.", view: "reports" }] : []),
  ].filter((n) => !seen.has(n.key));
  if (!fresh.length) return;
  // Claimed before showing, so two open tabs or two quick refreshes cannot alert twice.
  fresh.forEach((n) => seen.add(n.key));
  writeSeen(seen);
  try {
    const sw = await register();
    await navigator.serviceWorker.ready.catch(() => {});
    for (const n of fresh.slice(0, 3)) await sw.showNotification(n.title, { body: n.body, tag: n.key, icon: "../images/boztik-favicon.png", data: { view: n.view } });
  } catch (e) { console.warn("[Command Centre] device alert failed", e); }
}

bell?.addEventListener("click", () => { renderAlertControl(); dialog?.showModal(); render(); });
$("cc-notify-close")?.addEventListener("click", () => dialog.close());
dialog?.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
window.addEventListener("boztik:spotlight-data", (e) => { spotlight = e.detail; render(); void alertNew(); });
window.addEventListener("boztik:overview-data", (e) => { overview = e.detail; render(); void alertNew(); });
navigator.serviceWorker?.addEventListener("message", (e) => { if (e.data?.type === "cc-open" && /^[a-z]{3,20}$/.test(e.data.view)) openSection(e.data.view); });
onAuthChange((session) => { if (!session) { spotlight = overview = null; dialog?.close(); render(); } });

// spotlight-manager.js stops polling in background tabs; keep alerts alive there, only for people who opted in.
setInterval(async () => {
  if (!document.hidden || !dashboardVisible() || !supported || Notification.permission !== "granted") return;
  try { const r = await ccApi("spotlight"); spotlight = { profiles: r.profiles ?? [], moderation: r }; render(); await alertNew(); }
  catch { /* the visible-tab refresh will report problems */ }
}, 5 * 60 * 1000);
