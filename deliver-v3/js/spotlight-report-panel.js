/** Command Centre: per-profile analytics and the client performance report (PDF / CSV). */
import { groupSeries } from "./spotlight-insights.js?v=1";
import { canDraftRenewal, mailtoLink, renewalEmail } from "./spotlight-renewal.js?v=1";

const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = v => Number(v || 0).toLocaleString();
const SOURCE_NAMES = { direct: "Direct or unknown", directory: "Spotlight directory", featured: "Featured placement", search: "Search engines", social: "Social platforms", other: "Other websites" };
const PERIODS = [["7d", "7 days"], ["30d", "30 days"], ["90d", "90 days"], ["listing", "Listing period"], ["all", "All time"], ["custom", "Custom"]];

export function reportQuery({ period, from, to }) {
  const q = new URLSearchParams({ period });
  if (period === "custom") { q.set("from", from); q.set("to", to); }
  return q.toString();
}

export function createReportPanel({ api, fetchBlob }) {
  const modal = document.createElement("div");
  modal.className = "sp-review-modal sp-report-modal";
  modal.hidden = true;
  modal.innerHTML = `
    <div class="sp-review-backdrop" data-close></div>
    <section class="sp-review-card" role="dialog" aria-modal="true" aria-labelledby="sp-report-title" tabindex="-1">
      <button type="button" class="sp-review-close" data-close aria-label="Close analytics">×</button>
      <span class="cc-eyebrow">Profile performance</span>
      <h2 id="sp-report-title">Analytics</h2>
      <div class="sp-queue-filters" role="group" aria-label="Reporting period">${PERIODS.map(([k, l]) => `<button type="button" class="cc-btn" data-period="${k}">${l}</button>`).join("")}</div>
      <form class="sp-report-custom" hidden><label>From <input type="date" name="from" required></label><label>To <input type="date" name="to" required></label><button class="cc-btn" type="submit">Apply</button></form>
      <div class="sp-report-actions"><button type="button" class="cc-btn sp-publish-report" data-download="pdf" disabled>Generate Performance Report (PDF)</button><button type="button" class="cc-btn" data-download="csv" disabled>Export CSV</button><button type="button" class="cc-btn" data-renewal hidden>Draft renewal email</button></div>
      <section class="sp-renewal" hidden aria-label="Renewal email draft">
        <h4>Renewal email draft</h4>
        <p class="sp-review-note">Nothing is sent automatically from this screen. Edit, then send it yourself and attach the PDF. The automatic expiry reminder goes out 7 days before the end, so sending this a few days later avoids two emails at once.</p>
        <label>To<input name="to" readonly></label><label>Subject<input name="subject"></label><label>Message<textarea name="body" rows="14"></textarea></label>
        <div class="sp-report-actions"><button type="button" class="cc-btn sp-publish-report" data-renewal-copy>Copy message</button><a class="cc-btn" data-renewal-mail href="mailto:">Open in mail app</a><button type="button" class="cc-btn" data-renewal-pdf>Download listing-period PDF</button></div>
        <p class="sp-review-note" data-renewal-status role="status" aria-live="polite"></p>
      </section>
      <p class="sp-review-note" data-status role="status" aria-live="polite"></p>
      <div class="sp-review-content" data-body></div>
    </section>`;
  document.body.append(modal);
  const $ = selector => modal.querySelector(selector);
  const body = $("[data-body]"), status = $("[data-status]"), form = $(".sp-report-custom");
  let profile = null, selection = { period: "30d" }, unit = "day", report = null, opener = null, sequence = 0;

  const base = () => "/api/admin/spotlight/profile/" + encodeURIComponent(profile.id) + "/report?" + reportQuery(selection);
  const LEGACY_DAYS = { "7d": 7, "30d": 30, "90d": 90 };
  // Set while the deployed Worker predates the report endpoint: only the original 7/30/90-day analytics exist.
  let legacy = false;
  const periodButtons = () => modal.querySelectorAll("[data-period]").forEach(b => {
    b.disabled = legacy && !LEGACY_DAYS[b.dataset.period];
    b.setAttribute("aria-pressed", String(b.dataset.period === selection.period));
  });
  const renewal = $(".sp-renewal"), renewalButton = $("[data-renewal]"), renewalStatus = $("[data-renewal-status]");
  const field = name => renewal.querySelector(`[name="${name}"]`);
  const draftValues = () => ({ to: field("to").value, subject: field("subject").value, body: field("body").value });
  const listingReport = () => "/api/admin/spotlight/profile/" + encodeURIComponent(profile.id) + "/report?period=listing";
  let drafting = 0;

  async function draftRenewal() {
    const mine = ++drafting, target = profile;
    renewalButton.disabled = true; status.textContent = "Preparing the draft…";
    let stats = null, hasPdf = true, note = "";
    try {
      const { report: r } = await api(listingReport());
      stats = { from: r.period.from, to: r.period.to, views: r.totals.views, clicks: r.totals.outbound_clicks, featured: r.totals.featured_impressions };
    } catch (error) {
      hasPdf = false;
      try {
        if (error.status !== 404 || error.code) throw error;
        const { analytics: a } = await api("/api/admin/spotlight/profile/" + encodeURIComponent(target.id) + "/analytics?days=30");
        stats = { from: a.from, to: a.to, views: a.totals.views, clicks: a.totals.link_clicks, featured: a.totals.featured_impressions };
        note = "Figures cover the last 30 days. The PDF needs the updated Worker.";
      } catch (failure) { note = "Figures could not be loaded, so none are quoted: " + failure.message; }
    }
    if (mine !== drafting) return;
    const email = renewalEmail(target, stats);
    for (const name of ["to", "subject", "body"]) field(name).value = email[name];
    renewal.querySelector("[data-renewal-pdf]").hidden = !hasPdf;
    renewalStatus.textContent = note; status.textContent = ""; renewalButton.disabled = false;
    renewal.hidden = false; field("subject").focus();
    renewal.scrollIntoView({ block: "nearest" });
  }

  async function copyRenewal() {
    try { await navigator.clipboard.writeText(field("body").value); renewalStatus.textContent = "Message copied."; }
    catch { field("body").select(); renewalStatus.textContent = "Copy was blocked. The message is selected: press Ctrl+C."; }
  }

  async function renewalPdf(button) {
    button.disabled = true;
    try { save(await fetchBlob(listingReport() + "&format=pdf"), "listing-report.pdf"); renewalStatus.textContent = "PDF downloaded. Attach it to your email."; }
    catch (error) { renewalStatus.textContent = "Download failed: " + error.message; }
    finally { button.disabled = false; }
  }

  function save(blob, suffix) {
    const url = URL.createObjectURL(blob), link = document.createElement("a");
    link.href = url;
    link.download = `boztik-spotlight-${String(profile.slug).replace(/[^a-z0-9-]/gi, "")}-${suffix}`;
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
  const downloads = enabled => modal.querySelectorAll("[data-download]").forEach(b => { b.disabled = !enabled; });

  function draw() {
    const t = report.totals;
    const groups = groupSeries(report.series, unit);
    const max = Math.max(1, ...groups.map(g => Math.max(g.views, g.outbound_clicks)));
    const tile = (label, value, note = "") => `<div><dt>${label}</dt><dd>${value}</dd>${note ? `<small>${note}</small>` : ""}</div>`;
    const maxLink = Math.max(1, ...report.links.map(l => l.clicks));
    const dateOf = s => s ? new Date(s * 1000).toLocaleDateString("en-ZA", { dateStyle: "medium", timeZone: "Africa/Johannesburg" }) : "—";
    body.innerHTML = `
      <p class="sp-review-note">${esc(report.period.from)} to ${esc(report.period.to)} · listing ${esc(report.profile.listing_status)} · published ${dateOf(report.profile.published_at)} · expires ${dateOf(report.profile.listing_expires_at)}${report.profile.featured_now ? " · featured now" : ""}</p>
      <dl class="sp-review-facts sp-report-kpis">
        ${tile("Profile views", num(t.views), "page loads")}
        ${tile("Daily unique visitors", num(t.unique_views), "estimated, summed per day")}
        ${tile("Outbound clicks", num(t.outbound_clicks))}
        ${tile("Click rate", report.click_rate === null ? "—" : (report.click_rate * 100).toFixed(1) + "%", "clicks per profile view")}
        ${tile("Featured impressions", num(t.featured_impressions), "not profile views")}
        ${tile("Website clicks", num(t.website_clicks))}
        ${tile("Social clicks", num(t.social_clicks))}
        ${tile("App / download clicks", report.link_tracking.available ? num(t.download_clicks) : "Not tracked yet")}
        ${tile("Media link clicks", num(t.media_clicks))}
        ${tile("Other / unclassified", num(t.other_clicks))}
      </dl>
      <section><h4>Trend</h4><div class="sp-queue-filters" role="group" aria-label="Group trend by">${["day", "week", "month"].map(u => `<button type="button" class="cc-btn" data-unit="${u}" aria-pressed="${u === unit}">${u === "day" ? "Daily" : u === "week" ? "Weekly" : "Monthly"}</button>`).join("")}</div>
        <div class="sp-trend" role="img" aria-label="${num(t.views)} profile views and ${num(t.outbound_clicks)} outbound clicks over the period">${groups.map(g => `<span title="${esc(g.key)}: ${g.views} views, ${g.outbound_clicks} clicks"><i style="height:${Math.round(g.views / max * 100)}%"></i><b style="height:${Math.round(g.outbound_clicks / max * 100)}%"></b></span>`).join("")}</div>
        <p class="sp-trend-key"><span class="is-views">Profile views</span><span class="is-clicks">Outbound clicks</span><span>${esc(groups[0]?.key || "")} to ${esc(groups[groups.length - 1]?.key || "")} · peak ${num(max)}</span></p></section>
      <section><h4>Most popular destinations</h4>${report.links.length ? `<ul class="sp-links-rank">${report.links.map(l => `<li><span>${esc(l.label)}</span><i style="width:${Math.round(l.clicks / maxLink * 100)}%"></i><b>${num(l.clicks)}</b></li>`).join("")}</ul>` : `<p class="cc-muted">${report.link_tracking.available ? "No clicks on individual links recorded in this period." : "Per-link tracking needs database migration 0028."}</p>`}</section>
      <section><h4>Where profile visits came from</h4><div class="sp-review-links">${report.sources.filter(s => s.views).map(s => `<span>${esc(SOURCE_NAMES[s.source] || s.source)}: <b>${num(s.views)}</b></span>`).join("") || "<span>No visits in this period.</span>"}</div></section>
      ${report.weekly.length ? `<section><h4>Spotlight of the Week history</h4><ul>${report.weekly.map(w => `<li>Week of ${esc(w.week_start)} (${esc(w.status)}): ${num(w.views)} feature views, ${num(w.website_clicks)} website clicks, ${num(w.download_clicks)} download clicks in this period</li>`).join("")}</ul></section>` : ""}
      <p class="sp-review-note">Admin previews and recognised bots are excluded.${report.link_tracking.since ? " Per-link detail starts " + esc(report.link_tracking.since) + "." : ""}</p>`;
  }

  function drawLegacy(a) {
    const t = a.totals, max = Math.max(1, ...a.series.map(d => d.views));
    const tile = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;
    body.innerHTML = `
      <p class="sp-review-note">${esc(a.from)} to ${esc(a.to)}</p>
      <dl class="sp-review-facts sp-report-kpis">
        ${tile("Profile views", num(t.views))}
        ${tile("Daily unique visitors", num(t.unique_views))}
        ${tile("Outbound clicks", num(t.link_clicks))}
        ${tile("Click rate", Number(t.views) ? (t.link_clicks / t.views * 100).toFixed(1) + "%" : "—")}
        ${tile("Featured impressions", num(t.featured_impressions))}
        ${tile("Website clicks", num(t.website_clicks))}
        ${tile("Social clicks", num(t.social_clicks))}
        ${tile("Media link clicks", num(t.media_clicks))}
        ${tile("Player interactions", num(t.player_interactions))}
        ${tile("Completed plays (YouTube only)", num(t.completed_plays))}
      </dl>
      <section><h4>Daily profile views</h4><div class="sp-trend" role="img" aria-label="${num(t.views)} profile views">${a.series.map(d => `<span title="${esc(d.day)}: ${num(d.views)} views"><i style="height:${Math.round(d.views / max * 100)}%"></i></span>`).join("")}</div></section>
      <section><h4>Where profile visits came from</h4><div class="sp-review-links">${a.sources.filter(s => s.views).map(s => `<span>${esc(SOURCE_NAMES[s.source] || s.source)}: <b>${num(s.views)}</b></span>`).join("") || "<span>No visits in this period.</span>"}</div></section>`;
  }

  async function loadLegacy(mine) {
    legacy = true;
    if (!LEGACY_DAYS[selection.period]) selection = { period: "30d" };
    form.hidden = true; periodButtons();
    status.textContent = "Showing basic analytics. PDF and CSV reports, longer periods and per-link detail need the updated Worker (see docs/spotlight-2-0.md).";
    try {
      const data = await api("/api/admin/spotlight/profile/" + encodeURIComponent(profile.id) + "/analytics?days=" + LEGACY_DAYS[selection.period]);
      if (mine === sequence) drawLegacy(data.analytics);
    } catch (error) {
      if (mine === sequence) body.textContent = "Analytics unavailable: " + error.message;
    }
  }

  async function load() {
    const mine = ++sequence;
    periodButtons();
    report = null; downloads(false); status.textContent = ""; body.textContent = "Loading…";
    try {
      const data = await api(base());
      if (mine !== sequence) return;
      report = data.report;
      const days = report.series.length;
      unit = days > 180 ? "month" : days > 45 ? "week" : "day";
      draw(); downloads(true);
    } catch (error) {
      if (mine !== sequence) return;
      // An unknown route answers 404 without an error code; a missing profile carries one.
      if (error.status === 404 && !error.code) return loadLegacy(mine);
      body.textContent = "Analytics unavailable: " + error.message;
    }
  }

  async function download(format, button) {
    button.disabled = true; status.textContent = "Preparing " + format.toUpperCase() + "…";
    try {
      const blob = await fetchBlob(base() + "&format=" + format);
      save(blob, `${report.period.from}-to-${report.period.to}.${format}`);
      status.textContent = format.toUpperCase() + " downloaded.";
    } catch (error) { status.textContent = "Download failed: " + error.message; }
    finally { button.disabled = false; }
  }

  function close() { modal.hidden = true; sequence += 1; drafting += 1; if (opener?.isConnected) opener.focus(); }
  modal.addEventListener("click", event => {
    if (event.target.closest("[data-close]")) { close(); return; }
    if (event.target.closest("[data-renewal]")) { draftRenewal(); return; }
    if (event.target.closest("[data-renewal-copy]")) { copyRenewal(); return; }
    const mail = event.target.closest("[data-renewal-mail]");
    if (mail) { mail.href = mailtoLink(draftValues()); return; } // set at click time so edits are included
    const pdf = event.target.closest("[data-renewal-pdf]");
    if (pdf) { renewalPdf(pdf); return; }
    const period = event.target.closest("[data-period]");
    if (period) {
      selection = { period: period.dataset.period, from: form.elements.from.value, to: form.elements.to.value };
      form.hidden = selection.period !== "custom";
      if (selection.period !== "custom") load();
      else { sequence += 1; report = null; downloads(false); body.textContent = "Choose both dates, then Apply."; }
      return;
    }
    const grouping = event.target.closest("[data-unit]");
    if (grouping && report) { unit = grouping.dataset.unit; draw(); return; }
    const file = event.target.closest("[data-download]");
    if (file && report) download(file.dataset.download, file);
  });
  form.addEventListener("submit", event => { event.preventDefault(); selection = { period: "custom", from: form.elements.from.value, to: form.elements.to.value }; load(); });
  // On the document: a button that disables itself while working drops focus to <body>.
  document.addEventListener("keydown", event => {
    if (modal.hidden) return;
    if (event.key === "Escape") { event.preventDefault(); close(); return; }
    if (event.key !== "Tab") return;
    const items = [...modal.querySelectorAll("button:not([disabled]), input:not([disabled]), textarea, a[href]")].filter(e => e.getClientRects().length);
    const first = items[0], last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  });

  return {
    open(target, from, options = {}) {
      profile = target; opener = from || document.activeElement; selection = { period: "30d" }; legacy = false;
      form.reset(); form.hidden = true; modal.hidden = false;
      $("#sp-report-title").textContent = target.display_name + " — performance";
      $(".sp-review-card").focus();
      drafting += 1; renewal.hidden = true; renewalButton.disabled = false;
      renewalButton.hidden = !canDraftRenewal(target);
      load();
      if (options.renewal && canDraftRenewal(target)) draftRenewal();
    },
    close,
  };
}
