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
const sourceErrors = {};
let lastPendingCount = null;
let pendingAlertInFlight = false;
let pendingAlertToken = 0;
let pollInFlight = false;
let apiWasUnavailable = false;
let authGeneration = 0;

const readSeen = () => { try { return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) || "[]")); } catch { return new Set(); } };
const writeSeen = (set) => { try { localStorage.setItem(SEEN_KEY, JSON.stringify([...set].slice(-300))); } catch { /* private mode */ } };
const clearSeen = (...keys) => { const seen = readSeen(); keys.forEach((key) => seen.delete(key)); writeSeen(seen); };
const unreadProfiles = () => (spotlight?.profiles ?? []).filter((p) => p.application_status === "new" && p.review_unread);
const reviewSchedule = () => overview?.reviews?.value?.schedule;
const when = (sec) => new Date(sec * 1000).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short" });

function total() {
  // The Worker count covers every application; the profile payload is capped at 300.
  const reportedUnread = Number(spotlight?.moderation?.unread_count);
  const unread = Number.isFinite(reportedUnread) ? reportedUnread : unreadProfiles().length;
  return unread + (Number(overview?.discover?.value?.counts?.pending) || 0) + (reviewSchedule()?.due ? 1 : 0);
}

function openProfile(id) {
  dialog?.close();
  openSection("spotlight");
  window.dispatchEvent(new CustomEvent("boztik:open-spotlight", { detail: { id } }));
}

async function markRead(id, button) {
  button.disabled = true;
  const requestGeneration = authGeneration;
  try {
    await ccApi(`spotlight/profile/${encodeURIComponent(id)}/review`, { method: "PATCH", body: { action: "mark_read" } });
    // A response from the previous account must never mutate the new account's snapshot.
    if (requestGeneration !== authGeneration) return;
    const profile = spotlight?.profiles?.find((p) => p.id === id);
    if (profile?.application_status === "new" && profile.review_unread) {
      profile.review_unread = false;
      // Keep the bell accurate immediately; the Spotlight manager will follow
      // with a fresh authoritative count after the refresh event below.
      const unreadCount = Number(spotlight?.moderation?.unread_count);
      if (Number.isFinite(unreadCount)) {
        spotlight.moderation.unread_count = Math.max(0, unreadCount - 1);
      }
    }
    render();
    window.dispatchEvent(new CustomEvent("boztik:refresh-spotlight"));
  } catch (e) {
    if (requestGeneration !== authGeneration) return;
    button.disabled = false;
    button.textContent = e.message;
  }
}

function render() {
  const count = total();
  if (badge) { badge.textContent = count > 99 ? "99+" : String(count); badge.hidden = !count; }
  const hasSourceErrors = Object.keys(sourceErrors).length > 0;
  bell?.setAttribute("aria-label", `${count ? `Notifications, ${count} unread` : "Notifications"}${hasSourceErrors ? ", some data may be out of date" : ""}`);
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
  const warning = Object.keys(sourceErrors).length
    ? h("p", { class: "cc-muted", role: "status", "aria-live": "polite", text: `Some notification data could not be refreshed: ${Object.keys(sourceErrors).join(", ")}. Any displayed counts or history may be out of date.` })
    : null;
  body.replaceChildren(warning, rows.length ? h("ul", { class: "cc-note-list" }, rows) : h("p", { class: "cc-muted", text: spotlight ? "No notifications in the last 30 days." : "Loading…" }));
}

/* ------------------------------------------------------- device alerts */
const supported = "Notification" in window && "serviceWorker" in navigator;
let registration = null;
let registrationReady = false;
let registrationError = "";
const register = async () => {
  if (registration) return registration;
  registration = navigator.serviceWorker.register("cc-sw.js", { scope: "./" })
    .then((value) => {
      registrationReady = true;
      registrationError = "";
      registration = value;
      renderAlertControl();
      return value;
    })
    .catch((error) => {
      registration = null;
      registrationReady = false;
      registrationError = error?.message || "The browser could not register the notification service.";
      renderAlertControl();
      throw error;
    });
  return registration;
};

function renderAlertControl() {
  const host = $("cc-notify-alerts");
  if (!host) return;
  if (!supported) host.replaceChildren(h("small", { text: "This browser cannot show device alerts." }));
  else if (Notification.permission === "granted" && registrationError) host.replaceChildren(
    h("small", { text: "Browser permission is granted, but Command Centre could not set up its notification service. Keep this page open and retry." }),
    h("button", { type: "button", class: "cc-btn", text: "Retry device alerts", onclick: async () => {
      try { await register(); void alertNew(); } catch { /* the registration error is shown below */ }
    } })
  );
  else if (Notification.permission === "granted" && !registrationReady) host.replaceChildren(
    h("small", { text: "Setting up device alerts…" })
  );
  else if (Notification.permission === "granted") host.replaceChildren(h("small", { text: "Device alerts are enabled. Keep the Command Centre open in a browser tab; alerts can appear while you use another tab or web app. They are not delivered when the browser is fully closed." }));
  else if (Notification.permission === "denied") host.replaceChildren(h("small", { text: "Device alerts are blocked in this browser's site settings." }));
  else host.replaceChildren(h("button", { type: "button", class: "cc-btn", text: "Turn on device alerts", onclick: async () => {
    try { if ((await Notification.requestPermission()) === "granted") { await register(); void alertNew(); } } catch { /* registration error is shown below */ }
    renderAlertControl();
  } }));
}

/** At most one alert per application and review due date across tabs on this device. */
async function alertNew(extra = []) {
  if (!supported || Notification.permission !== "granted") return false;
  const requestGeneration = authGeneration;

  const deliver = async () => {
    // Read shared state only after acquiring the cross-tab lock.
    if (requestGeneration !== authGeneration) return false;
    const seen = readSeen();
    const schedule = reviewSchedule();
    const candidates = [
      ...unreadProfiles().map((p) => ({ key: `sp:${p.id}`, title: "New Spotlight application", body: p.display_name, view: "spotlight" })),
      ...(schedule?.due ? [{ key: `review:${schedule.next_due_at ?? "first"}`, title: "15-day review due", body: "Open reports to generate it.", view: "reports" }] : []),
      ...extra,
    ];
    const fresh = candidates.filter((n) => n?.key && !seen.has(n.key)).slice(0, 3);
    if (!fresh.length) return extra.some((n) => n?.key && seen.has(n.key));
    const displayed = new Set();
    try {
      const sw = await register();
      await navigator.serviceWorker.ready;
      for (const n of fresh) {
        if (requestGeneration !== authGeneration) break;
        try {
          await sw.showNotification(n.title, {
            body: n.body, tag: n.key, icon: "../images/boztik-favicon.png",
            data: { view: n.view || "overview" }, renotify: false,
          });
          seen.add(n.key);
          displayed.add(n.key);
          writeSeen(seen);
        } catch (error) {
          console.warn("[Command Centre] notification could not be displayed", error);
        }
      }
    } catch (e) { console.warn("[Command Centre] device alert failed", e); }
    return extra.some((n) => n?.key && (displayed.has(n.key) || seen.has(n.key)));
  };

  // Web Locks serializes notification delivery between multiple open dashboard tabs.
  // Stable notification tags still prevent duplicate visible cards where Web Locks is unavailable.
  if (navigator.locks?.request) {
    try {
      return await navigator.locks.request("boztik-cc-notification-delivery", deliver);
    } catch (error) {
      console.warn("[Command Centre] cross-tab notification lock unavailable", error);
    }
  }
  return deliver();
}

// Existing browser permission may survive a reload. Ensure the worker is registered
// before reporting device alerts as ready, even when there are no new alerts to display.
if (supported && Notification.permission === "granted") {
  renderAlertControl();
  void register().catch(() => { /* the settings panel displays the registration error */ });
}

bell?.addEventListener("click", () => { renderAlertControl(); dialog?.showModal(); render(); });
$("cc-notify-close")?.addEventListener("click", () => dialog.close());
dialog?.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
window.addEventListener("boztik:spotlight-data", (e) => { spotlight = e.detail; delete sourceErrors.Spotlight; render(); void alertNew(); });
window.addEventListener("boztik:spotlight-error", () => { sourceErrors.Spotlight = true; render(); });
window.addEventListener("boztik:overview-data", (e) => {
  overview = e.detail;
  if (overview?.discover?.error) sourceErrors.Discover = true; else delete sourceErrors.Discover;
  if (overview?.reviews?.error) sourceErrors.Reviews = true; else delete sourceErrors.Reviews;
  render();
  observePendingCount(overview?.discover?.value?.counts?.pending);
  observeStorageState(overview?.analytics?.value?.storage);
  void alertNew();
});
navigator.serviceWorker?.addEventListener("message", (e) => { if (e.data?.type === "cc-open" && /^[a-z]{3,20}$/.test(e.data.view)) openSection(e.data.view); });
onAuthChange(() => {
  // Counts and notification history are session-scoped. Never show a previous
  // session's snapshot while the new session's first refresh is in progress.
  authGeneration += 1;
  spotlight = overview = null;
  for (const key of Object.keys(sourceErrors)) delete sourceErrors[key];
  lastPendingCount = null;
  pendingAlertToken += 1;
  pendingAlertInFlight = false;
  apiWasUnavailable = false;
  dialog?.close();
  render();
});

// Best-effort background-tab polling. Browsers throttle background timers, so this is not a
// guaranteed push service; it does keep checks running when another tab or web app has focus.
/** Alert once for each newly observed increase, even if the queue later returns to a previous count. */
function observePendingCount(value) {
  const pending = Number(value);
  if (!Number.isFinite(pending)) return;
  if (lastPendingCount === null) {
    lastPendingCount = pending;
    return;
  }
  if (pending < lastPendingCount) {
    // Allow a later increase back to the same queue size to alert again.
    clearSeen(`discover:pending:${lastPendingCount}`);
    lastPendingCount = pending;
    return;
  }
  if (pending === lastPendingCount) return;
  // Without permission there is no device alert to retry; still advance the
  // baseline so enabling notifications later does not announce an old queue.
  if (!supported || Notification.permission !== "granted") {
    lastPendingCount = pending;
    return;
  }
  if (pendingAlertInFlight) return;

  pendingAlertInFlight = true;
  const requestGeneration = authGeneration;
  const requestToken = ++pendingAlertToken;
  const candidate = {
    key: `discover:pending:${pending}`,
    title: "Discover items need review",
    body: `${pending} item(s) are waiting in the Discover queue.`,
    view: "discover",
  };
  void alertNew([candidate]).then((shown) => {
    // Ignore a notification attempt that belongs to an account that has since changed.
    if (requestGeneration === authGeneration && requestToken === pendingAlertToken && shown) lastPendingCount = pending;
  }).finally(() => {
    if (requestToken === pendingAlertToken) pendingAlertInFlight = false;
  });
}

/** Keep storage alerts tied to the current state, so recovery allows a later alert. */
function observeStorageState(storage) {
  if (!storage || typeof storage !== "object") return;
  const locked = Boolean(storage.upload_locked);
  const percent = Number(storage.used_percent);
  const nearCapacity = Number.isFinite(percent) && percent >= 90;

  if (locked) {
    clearSeen("storage:90-percent");
    void alertNew([{
      key: "storage:uploads-locked",
      title: "Boztik storage is locked",
      body: "Uploads are paused. Open the Command Centre to review storage.",
      view: "deliveries",
    }]);
  } else if (nearCapacity) {
    clearSeen("storage:uploads-locked");
    void alertNew([{
      key: "storage:90-percent",
      title: "Boztik storage is nearly full",
      body: `Storage is ${percent}% full.`,
      view: "deliveries",
    }]);
  } else {
    clearSeen("storage:uploads-locked", "storage:90-percent");
  }
}

async function pollWhileUnfocused() {
  if (pollInFlight || document.hasFocus() || !dashboardVisible() || !supported || Notification.permission !== "granted") return;
  pollInFlight = true;
  const pollAuthGeneration = authGeneration;
  try {
    // Storage has its own lightweight endpoint. Avoid analytics/overview here:
    // that endpoint also runs delivery activity aggregates that notifications never use.
    const paths = ["spotlight", "discover/overview", "storage", "reviews"];
    const results = await Promise.allSettled(paths.map((path) => ccApi(path)));
    // A 401 can clear the session while these requests are in flight. Discard every
    // result from that old session before it can update the UI or raise device alerts.
    if (pollAuthGeneration !== authGeneration) return;
    const labels = ["Spotlight", "Discover", "Storage", "Reviews"];
    results.forEach((result, index) => {
      if (result.status === "rejected") sourceErrors[labels[index]] = true;
      else delete sourceErrors[labels[index]];
    });
    const failed = results.filter((result) => result.status === "rejected");
    const hardFailure = failed.find((result) => !result.reason?.status || result.reason.status >= 500);
    if (hardFailure && !apiWasUnavailable) {
      apiWasUnavailable = true;
      await alertNew([{ key: "api:unavailable", title: "Boztik Command Centre API unavailable", body: "The admin API could not be reached. Check the connection and Worker health.", view: "overview" }]);
    } else if (!hardFailure && apiWasUnavailable) {
      apiWasUnavailable = false;
      await alertNew([{ key: `api:restored:${Math.floor(Date.now() / 300000)}`, title: "Boztik Command Centre API restored", body: "The admin API is responding again.", view: "overview" }]);
      clearSeen("api:unavailable");
    }
    const values = results.map((result) => result.status === "fulfilled" ? result.value : null);
    if (values[0]) { spotlight = { profiles: values[0].profiles ?? [], moderation: values[0] }; render(); }
    if (values[1]) overview = { ...overview, discover: { value: values[1] } };
    if (values[2]) overview = { ...overview, analytics: { value: { storage: values[2].storage } } };
    if (values[3]) overview = { ...overview, reviews: { value: values[3] } };
    if (values[1]) observePendingCount(values[1].counts?.pending);
    if (values[2]) observeStorageState(values[2].storage);
    render();
    await alertNew();
  } catch (error) {
    console.warn("[Command Centre] background notification check failed", error);
  } finally {
    const sessionChanged = pollAuthGeneration !== authGeneration;
    pollInFlight = false;
    // If a new session became active while this poll was in flight, the old
    // poll was correctly discarded. Give the new session an immediate check
    // rather than making it wait for the next five-minute timer.
    if (sessionChanged) {
      window.setTimeout(() => { void pollWhileUnfocused(); }, 0);
    }
  }
}

setInterval(() => { void pollWhileUnfocused(); }, 5 * 60 * 1000);
window.addEventListener("blur", () => { window.setTimeout(() => { void pollWhileUnfocused(); }, 1500); });
document.addEventListener("visibilitychange", () => { if (document.hidden) void pollWhileUnfocused(); });
function refreshDeviceAlertStatus() {
  renderAlertControl();
  if (supported && Notification.permission === "granted" && !registrationReady && !registrationError) {
    void register().catch(() => { /* the settings panel displays the registration error */ });
  }
}
window.addEventListener("focus", refreshDeviceAlertStatus);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refreshDeviceAlertStatus();
});
