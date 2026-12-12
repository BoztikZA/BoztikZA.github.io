// App-like shell for the Command Centre: bottom navigation, one-tap section switching with browser Back support,
// collapsible secondary cards on phones and an analytics section switcher. It only drives the existing sidebar
// tabs, so dashboard.js stays the single owner of which panel is visible.
import { h, onDashboardShown, dashboardVisible, openSection } from "./cc-api.js";

const $ = (id) => document.getElementById(id);
const tabs = [...document.querySelectorAll("#cc-sidebar .dash-tab[data-tab]")];
const activeTab = () => tabs.find((t) => t.getAttribute("aria-selected") === "true");
const phone = window.matchMedia("(max-width: 720px)");

/* ---------------------------------------------------------- navigation */
const HASH = /^#view=([a-z-]{3,20})$/;
const viewFromHash = () => HASH.exec(location.hash)?.[1] ?? "";
// Other fragments (for example password recovery) are never overwritten.
const hashIsOurs = () => location.hash === "" || HASH.test(location.hash);
let restoring = false;

function syncActive() {
  const tab = activeTab();
  if (!tab) return;
  const name = tab.dataset.tab;
  const title = $("cc-active-section-title"), label = tab.querySelector(".cc-tab-text strong");
  if (title && label?.firstChild) title.textContent = label.firstChild.textContent.trim();
  document.querySelectorAll("#cc-bottom-nav [data-go]").forEach((b) => {
    if (b.dataset.go === name) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
  });
  const more = $("cc-bottom-more");
  if (more) more.classList.toggle("is-current", !document.querySelector(`#cc-bottom-nav [data-go="${name}"]`));
  if (!dashboardVisible() || !hashIsOurs() || viewFromHash() === name) return;
  history[restoring || !viewFromHash() ? "replaceState" : "pushState"](null, "", `#view=${name}`);
}

function restoreView() {
  const name = viewFromHash() || "overview";
  if (!tabs.some((t) => t.dataset.tab === name) || activeTab()?.dataset.tab === name) return;
  restoring = true;
  openSection(name);
  syncActive();
  restoring = false;
}

const observer = new MutationObserver(() => { syncActive(); window.scrollTo({ top: 0 }); });
tabs.forEach((t) => observer.observe(t, { attributes: true, attributeFilter: ["aria-selected"] }));
window.addEventListener("popstate", () => { if (dashboardVisible()) restoreView(); });
// Deferred one tick so every section module has attached its own tab listener before a deep link is opened.
onDashboardShown(() => setTimeout(() => { restoreView(); syncActive(); }, 0));

document.querySelectorAll("#cc-bottom-nav [data-go]").forEach((b) => b.addEventListener("click", () => {
  if (activeTab()?.dataset.tab === b.dataset.go) window.scrollTo({ top: 0, behavior: "smooth" });
  else openSection(b.dataset.go);
}));
$("cc-bottom-more")?.addEventListener("click", () => $("cc-mobile-nav-toggle")?.click());
$("cc-drawer-logout")?.addEventListener("click", () => $("dash-logout-link")?.click());

/* The sidebar already carries the unread counts; mirror them on the bottom bar. */
for (const [sourceId, targetId] of [["discover-tab-unread", "cc-badge-discover"], ["sp-admin-tab-unread", "cc-badge-spotlight"]]) {
  const source = $(sourceId), target = $(targetId);
  if (!source || !target) continue;
  const copy = () => {
    const count = /^\d+\+?/.exec(source.textContent)?.[0] ?? "";
    target.textContent = count;
    target.hidden = source.hidden || !count || count === "0";
  };
  new MutationObserver(copy).observe(source, { attributes: true, childList: true, characterData: true, subtree: true });
  copy();
}

/* --------------------------------------------- collapsible cards (phones) */
document.querySelectorAll("[data-cc-collapse]").forEach((card, i) => {
  const head = card.querySelector(".cc-card-head");
  const title = head?.querySelector("h2, h3")?.textContent?.trim();
  if (!head || !title) return;
  if (!card.id) card.id = `cc-fold-${i}`;
  const toggle = h("button", { type: "button", class: "cc-fold", "aria-expanded": "false", "aria-controls": card.id, "aria-label": `Show ${title}` }, "▾");
  toggle.addEventListener("click", () => {
    const open = !card.classList.toggle("is-folded");
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-label", `${open ? "Hide" : "Show"} ${title}`);
  });
  card.classList.add("cc-foldable", "is-folded");
  head.append(toggle);
});

/* -------------------------------------------------- analytics switcher */
const analyticsNav = $("cc-analytics-nav");
if (analyticsNav) {
  const SHORT = { overview: "Summary", spotlight: "Spotlight", website: "Traffic", discover: "Discover", toolkit: "Toolkit", deliver: "Deliver" };
  for (const section of document.querySelectorAll("#panel-analytics details[data-analytics-section]")) {
    const key = section.dataset.analyticsSection;
    analyticsNav.append(h("button", { type: "button", class: "cc-btn", text: SHORT[key] ?? key, onclick: () => {
      section.open = true;
      section.scrollIntoView({ behavior: phone.matches ? "auto" : "smooth", block: "start" });
      section.querySelector("summary")?.focus({ preventScroll: true });
    } }));
  }
  analyticsNav.append(h("button", { type: "button", class: "cc-btn cc-btn--primary", text: "Reports", onclick: () => openSection("reports") }));
}
