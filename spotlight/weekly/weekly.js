// Spotlight of the Week public page. All API text is inserted with textContent (never innerHTML); links go through
// the same allow-list validators as the rest of Spotlight, so a malicious article or URL cannot inject markup/script.
import { downloadButtonsMarkup } from "../downloads.js";
import { safeSocialUrl } from "../social-links.js";
import { spotlightV2Available } from "../v2-capability.js";
import { adminHeaders, analyticsAllowed } from "../analytics.js";

const API = "https://deliver-api.boztik.com/api/public/spotlight/weekly";
const SLUG = /^[a-z0-9-]{3,120}$/;
const host = document.querySelector("#spw-feature");
const list = document.querySelector("#spw-archive-list");
const more = document.querySelector("#spw-more");
const statusEl = document.querySelector("#spw-status");

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
};

function safeHttps(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
  } catch { return ""; }
}

// Only same-API image URLs are used for <img>.
const IMAGE_PREFIX = API + "/image/";
const safeImage = value => (typeof value === "string" && value.startsWith(IMAGE_PREFIX) ? value : "");

function dateRange(entry) {
  const fmt = new Intl.DateTimeFormat("en-ZA", { day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Johannesburg" });
  if (!entry.starts_at) return "";
  const start = new Date(entry.starts_at * 1000);
  const end = new Date((entry.ends_at - 1) * 1000);
  return fmt.format(start) + " to " + fmt.format(end);
}

function track(entry, type) {
  if (!entry.current || !analyticsAllowed()) return;
  try {
    fetch(`${API}/${encodeURIComponent(entry.slug)}/event`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...adminHeaders() },
      body: JSON.stringify({ type, event_id: crypto.randomUUID() }),
      keepalive: true
    }).catch(() => {});
  } catch { /* analytics are best-effort */ }
}

function renderEntry(entry) {
  host.replaceChildren();
  document.title = `${entry.display_name} — ${entry.category_label} | Boztik Spotlight`;
  const section = el("article", "spw-feature");
  section.append(el("p", "sp-kicker", entry.current ? "SPOTLIGHT OF THE WEEK · " + entry.category_label.toUpperCase() : "FORMER SPOTLIGHT OF THE WEEK · " + entry.category_label.toUpperCase()));
  section.append(el("h1", "spw-title", entry.headline || entry.display_name));
  section.append(el("p", "spw-name", entry.display_name + (entry.tagline ? " — " + entry.tagline : "")));
  const when = dateRange(entry);
  if (when) section.append(el("p", "spw-dates", when));
  const imageUrl = safeImage(entry.editorial_image_url) || safeImage(entry.main_image_url);
  if (imageUrl) {
    const fig = el("figure", "spw-figure");
    const img = document.createElement("img");
    img.src = imageUrl; img.alt = entry.display_name; img.loading = "eager"; img.decoding = "async";
    fig.append(img);
    section.append(fig);
  }
  if (entry.intro) section.append(el("p", "spw-intro", entry.intro));
  for (const part of entry.article || []) {
    const block = el("section", "spw-section");
    if (part.heading) block.append(el("h2", "", part.heading));
    for (const paragraph of String(part.body || "").split(/\n{2,}/)) if (paragraph.trim()) block.append(el("p", "", paragraph.trim()));
    section.append(block);
  }
  const links = el("div", "spw-links");
  const site = safeHttps(entry.website_url);
  if (site) {
    const a = el("a", "sp-button sp-button-primary", "Visit website ↗");
    a.href = site; a.target = "_blank"; a.rel = "noopener noreferrer nofollow";
    a.addEventListener("click", () => track(entry, "website"));
    links.append(a);
  }
  for (const [platform, value] of Object.entries(entry.social_links || {})) {
    const url = safeSocialUrl(platform, value);
    if (!url) continue;
    const a = el("a", "sp-button sp-button-quiet", platform.charAt(0).toUpperCase() + platform.slice(1));
    a.href = url; a.target = "_blank"; a.rel = "noopener noreferrer nofollow";
    links.append(a);
  }
  if (links.children.length) section.append(links);
  const dl = downloadButtonsMarkup(entry.download_links, { variant: "profile", profileName: entry.display_name });
  if (dl) {
    const wrap = el("div", "spw-downloads");
    wrap.innerHTML = dl; // downloadButtonsMarkup escapes every value and validates URLs (https + store hosts)
    wrap.addEventListener("click", event => { if (event.target.closest("a")) track(entry, "download"); });
    section.append(wrap);
  }
  host.append(section);
  track(entry, "view");
}

function renderEmpty() {
  host.replaceChildren();
  const box = el("section", "spw-empty");
  box.append(el("p", "sp-kicker", "SPOTLIGHT OF THE WEEK"));
  box.append(el("h1", "spw-title", "This week's feature is coming soon."));
  box.append(el("p", "spw-intro", "Every week one independent business, creator, indie project or startup is celebrated here. Browse the archive below, or apply to be considered."));
  host.append(box);
}

function archiveCard(entry) {
  const a = el("a", "spw-archive-card");
  a.href = "?w=" + encodeURIComponent(entry.slug);
  a.append(el("span", "spw-archive-cat", entry.category_label));
  a.append(el("strong", "", entry.display_name));
  if (entry.tagline) a.append(el("span", "spw-archive-tag", entry.tagline));
  a.append(el("small", "", dateRange(entry)));
  return a;
}

let cursor = null;
async function loadArchive(first) {
  statusEl.textContent = "Loading…";
  try {
    const url = first ? `${API}/archive?limit=12` : `${API}/archive?limit=12&before=${encodeURIComponent(cursor)}`;
    const res = await fetch(url, { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error("archive");
    const data = await res.json();
    (data.entries || []).forEach(entry => { if (SLUG.test(entry.slug)) list.append(archiveCard(entry)); });
    cursor = data.next_before || null;
    more.hidden = !cursor;
    statusEl.textContent = list.children.length ? "" : "No previous winners yet.";
  } catch {
    statusEl.textContent = "The archive couldn't be loaded right now.";
  }
}
more.addEventListener("click", () => loadArchive(false));

async function init() {
  if (!(await spotlightV2Available())) {
    // The Worker side of Spotlight 2.0 is not live (or unreachable): show an honest placeholder, no dead controls.
    renderEmpty();
    document.querySelector(".spw-archive")?.setAttribute("hidden", "");
    document.querySelector(".spw-cta")?.setAttribute("hidden", "");
    return;
  }
  const wanted = new URLSearchParams(location.search).get("w");
  try {
    if (wanted && SLUG.test(wanted)) {
      const res = await fetch(`${API}/${encodeURIComponent(wanted)}`, { headers: { Accept: "application/json" } });
      if (res.ok) { renderEntry((await res.json()).entry); }
      else renderEmpty();
    } else {
      const res = await fetch(API, { headers: { Accept: "application/json" } });
      const data = res.ok ? await res.json() : {};
      if (data.current) renderEntry(data.current); else renderEmpty();
    }
  } catch { renderEmpty(); }
  loadArchive(true);
}
init();
