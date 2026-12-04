/** Command Centre: Spotlight programme dashboard (counts, Feature of the Week, featured rotation, attention list). */
import { attentionReasons, lifecycle, programmeCounts, promotionType } from "./spotlight-insights.js?v=1";

const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const date = seconds => seconds ? new Date(seconds * 1000).toLocaleDateString("en-ZA", { dateStyle: "medium", timeZone: "Africa/Johannesburg" }) : "—";

export function createOverview({ api, getProfiles, anchor, onFilter, onOpen }) {
  const card = document.createElement("article");
  card.className = "cc-card sp-programme";
  card.innerHTML = '<header class="cc-card-head"><div><span class="cc-eyebrow">Programme</span><h3>Spotlight at a glance</h3><p class="cc-card-desc">Select a figure to filter the list below.</p></div></header><div data-body aria-live="polite" class="cc-muted">Loading programme…</div>';
  anchor.before(card);
  const body = card.querySelector("[data-body]");
  let slots = null, weekly = null;

  card.addEventListener("click", event => {
    const tile = event.target.closest("[data-filter]");
    if (tile) { onFilter(tile.dataset.filter); return; }
    const open = event.target.closest("[data-open]");
    if (open) onOpen(open.dataset.open, open);
  });

  function render() {
    const profiles = getProfiles();
    const c = programmeCounts(profiles);
    const tiles = [["all", "Total profiles", c.total], ["live", "Active listings", c.live], ["pending", "Pending applications", c.pending],
      ["approved", "Approved, not live", c.approved], ["rejected", "Rejected", c.rejected], ["expired", "Expired", c.expired],
      ["featured", "Featured now", c.featured], ["weekly", "Feature of the Week applications", c.weeklyApplications], ["attention", "Need attention", c.attention]];
    const urgent = profiles.map(p => ({ p, reasons: attentionReasons(p) })).filter(x => x.reasons.length);
    const features = weekly || [];
    const current = features.find(f => f.status === "published");
    const upcoming = features.filter(f => ["draft", "scheduled"].includes(f.status));
    const previous = features.filter(f => f.status === "archived").slice(0, 6);
    const line = f => `<li><strong>${esc(f.display_name)}</strong> <span>week of ${esc(f.week_start)} · ${esc(f.status)}</span></li>`;
    body.classList.remove("cc-muted");
    body.innerHTML = `
      <div class="sp-programme-tiles">${tiles.map(([key, label, value]) => `<button type="button" class="sp-tile${key === "weekly" ? " is-weekly" : ""}" data-filter="${key}"><strong>${value.toLocaleString()}</strong><span>${label}</span></button>`).join("")}</div>
      ${profiles.length >= 300 ? '<p class="cc-muted">Counts cover the 300 records returned to this screen.</p>' : ""}
      <div class="sp-programme-columns">
        <section><h4>Feature of the Week</h4>${weekly === null ? '<p class="cc-muted">Weekly data unavailable.</p>' : `
          <p>${current ? `Current: <strong>${esc(current.display_name)}</strong> (week of ${esc(current.week_start)})` : "No Feature of the Week is published right now."}</p>
          ${upcoming.length ? `<h5>In preparation</h5><ul>${upcoming.map(line).join("")}</ul>` : ""}
          ${previous.length ? `<h5>Previous selections</h5><ul>${previous.map(line).join("")}</ul>` : '<p class="cc-muted">No previous selections yet.</p>'}
          <p class="cc-muted">${c.weeklyUnreviewed} application(s) awaiting editorial review.</p>`}</section>
        <section><h4>Homepage featured rotation</h4>${slots === null ? '<p class="cc-muted">Rotation status unavailable.</p>' : `
          <p>${slots.slots.length} of ${slots.max} placements in use · automatic fill <strong>${slots.auto_fill ? "on" : "off"}</strong></p>
          <ul>${slots.slots.map(s => `<li><strong>${esc(s.display_name)}</strong> <span>${s.source === "auto" ? "automatic" : "manual"} · until ${date(s.featured_until)}</span></li>`).join("") || "<li>Nothing is featured.</li>"}</ul>`}</section>
        <section><h4>Needs attention</h4><ul class="sp-attention">${urgent.slice(0, 8).map(({ p, reasons }) => `<li><button type="button" class="cc-btn" data-open="${esc(p.id)}">${esc(p.display_name)}</button><span>${esc(reasons.join(" · "))}</span><em class="sp-type sp-type-${promotionType(p).key}">${promotionType(p).badge}</em><em class="sp-state sp-state-${lifecycle(p).key}">${esc(lifecycle(p).label)}</em></li>`).join("") || '<li class="cc-muted">Nothing needs action.</li>'}</ul>${urgent.length > 8 ? `<button type="button" class="cc-btn" data-filter="attention">Show all ${urgent.length}</button>` : ""}</section>
      </div>`;
  }

  async function load() {
    const [a, b] = await Promise.allSettled([api("/api/admin/spotlight/featured/slots"), api("/api/admin/spotlight/weekly")]);
    slots = a.status === "fulfilled" && Array.isArray(a.value.slots) ? a.value : null;
    weekly = b.status === "fulfilled" && Array.isArray(b.value.features) ? b.value.features : null;
    render();
  }
  function clear() { slots = weekly = null; body.textContent = ""; }
  return { load, render, clear };
}
