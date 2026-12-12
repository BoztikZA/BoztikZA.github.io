// Command Centre → Creative Toolkit marketplace referrals. Link clicks are not confirmed installs.
import { fetchToolkitInstalls } from "./analytics/client.js?v=an6";

const $ = id => document.getElementById(id);
const nf = n => Number(n || 0).toLocaleString();
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
const BROWSER = { chrome:"Google Chrome", edge:"Microsoft Edge", brave:"Brave", other:"Other / unknown" };
const STORE = { chrome_web_store:"Chrome Web Store", edge_addons:"Microsoft Edge Add-ons" };
const PLACEMENT = { homepage:"Homepage", creative_toolkit:"Creative Toolkit page", about:"About page", support:"Support page", other:"Other page" };
const SOURCE = { direct:"Direct / unknown", boztik_internal:"Boztik internal", google:"Google", bing:"Bing", reddit:"Reddit", facebook:"Facebook", instagram:"Instagram", linkedin:"LinkedIn", x:"X", youtube:"YouTube", other_referral:"Other referral" };
let wired = false, sequence = 0;

function table(title, rows, labelMap, key) {
  const list = Array.isArray(rows) ? rows : [];
  return `<section class="tk-an-breakdown"><h3>${title}</h3>${list.length
    ? `<div class="tk-an-table-wrap"><table class="tk-an-table"><thead><tr><th scope="col">Category</th><th scope="col">Clicks</th><th scope="col">Share</th></tr></thead><tbody>${list.map(row => {
      const value = Number(row.clicks || 0);
      const pct = stateTotal > 0 ? (value / stateTotal * 100) : 0;
      return `<tr><th scope="row">${esc(labelMap[row[key]] || row[key])}</th><td>${nf(value)}</td><td>${pct.toFixed(1)}%</td></tr>`;
    }).join("")}</tbody></table></div>`
    : '<p class="cc-muted">No clicks recorded in this period.</p>'}</section>`;
}
let stateTotal = 0;

function render(data, allTime, period) {
  const host = $("cc-toolkit-analytics-data");
  const status = $("cc-toolkit-analytics-status");
  if (!host) return;
  stateTotal = Number(data.total || 0);
  const byStore = data.by_store || [];
  const chrome = byStore.find(x => x.store === "chrome_web_store")?.clicks || 0;
  const edge = byStore.find(x => x.store === "edge_addons")?.clicks || 0;
  const series = (data.series || []).slice(-14);
  const max = Math.max(1, ...series.map(x => Number(x.clicks || 0)));
  const bars = series.length ? `<div class="tk-an-trend" role="img" aria-label="Daily Creative Toolkit marketplace-link clicks for the latest recorded days">${series.map(x => `<div class="tk-an-day"><span class="tk-an-bar"><i style="height:${Math.max(2, Number(x.clicks || 0) / max * 100)}%"></i></span><b>${nf(x.clicks)}</b><small>${esc(x.day.slice(5))}</small></div>`).join("")}</div>` : '<p class="cc-muted">Daily activity will appear here after the first tracked click.</p>';
  const since = data.data_since ? `First recorded activity: ${esc(data.data_since)}.` : "No Creative Toolkit marketplace-link clicks have been recorded yet.";
  host.innerHTML = `
    <div class="an-spotlight-kpis tk-an-kpis">
      <article class="an-spotlight-tile"><span>Marketplace-link clicks · selected period</span><strong>${nf(data.total)}</strong><small>Outbound install-page activations</small></article>
      <article class="an-spotlight-tile"><span>Chrome Web Store</span><strong>${nf(chrome)}</strong><small>Chrome and Brave marketplace destination</small></article>
      <article class="an-spotlight-tile"><span>Edge Add-ons</span><strong>${nf(edge)}</strong><small>Microsoft Edge marketplace destination</small></article>
      <article class="an-spotlight-tile"><span>All-time marketplace-link clicks</span><strong>${nf(allTime.total)}</strong><small>Since tracking was introduced</small></article>
    </div>
    <p class="tk-an-note">${since} Last recorded click: ${data.last_event_at ? esc(new Date(data.last_event_at).toLocaleString()) : "—"}. Reporting window: ${esc(data.period?.since || "all available")} to ${esc(data.period?.until || "today")}.</p>
    <div class="tk-an-breakdown-grid">
      ${table("Visitor browser", data.by_browser, BROWSER, "browser")}
      ${table("Marketplace destination", data.by_store, STORE, "store")}
      ${table("Page / placement", data.by_placement, PLACEMENT, "placement")}
      ${table("Traffic source", data.by_source, SOURCE, "source")}
    </div>
    <section class="tk-an-trend-section"><h3>Daily marketplace activity</h3>${bars}</section>
    <p class="tk-an-footnote">These are measured clicks that send a visitor to an extension marketplace—not completed installations or downloads. Marketplace providers do not send Boztik a reliable installation confirmation. Browser family is a coarse client-side category. No names, email addresses, session IDs, raw IP addresses, raw user-agent strings or uploaded files are stored by this tracker.</p>`;
  if (status) status.textContent = `Updated ${new Date().toLocaleTimeString()} · ${period}.`;
}

async function load() {
  const host = $("cc-toolkit-analytics-data");
  const status = $("cc-toolkit-analytics-status");
  const select = $("cc-toolkit-period");
  if (!host || !select) return;
  const mine = ++sequence;
  const period = select.value || "30d";
  host.innerHTML = '<p class="cc-muted">Loading Creative Toolkit analytics…</p>';
  if (status) status.textContent = "";
  try {
    const [data, allTime] = await Promise.all([
      fetchToolkitInstalls(period),
      period === "all" ? Promise.resolve(null) : fetchToolkitInstalls("all")
    ]);
    if (mine !== sequence) return;
    render(data, allTime || data, period);
  } catch (error) {
    if (mine !== sequence) return;
    host.innerHTML = `<p class="cc-inline-error" role="alert">${esc(error?.message || "Could not load Creative Toolkit analytics.")} <button type="button" class="cc-btn" id="cc-toolkit-retry">Try again</button></p>`;
    $("cc-toolkit-retry")?.addEventListener("click", load, { once: true });
  }
}

export function initToolkitAnalytics() {
  if (wired) return;
  wired = true;
  $("cc-toolkit-period")?.addEventListener("change", load);
  $("cc-toolkit-refresh")?.addEventListener("click", load);
}
export function refreshToolkitAnalytics() { return load(); }
