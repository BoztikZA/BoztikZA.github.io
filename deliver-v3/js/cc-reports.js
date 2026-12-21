// Command Centre → Reports. Builds the 15-day performance review from the same analytics endpoints the
// Analytics tab uses (never invents a number), lets Clint generate, export and mark it completed, and shows
// the review history. The due date lives entirely on the Worker (performance_reviews.completed_at); this module
// only displays it. On an older, not-yet-updated Worker the generator still works locally, but history/schedule
// and saving are unavailable — that limitation is shown, not hidden.
import { ccApi, h, onDashboardShown, openSection } from "./cc-api.js";
import { onAuthChange } from "./auth.js";
import { authHeaders } from "./auth.js";

const root = document.getElementById("cc-reports-root");
if (root) init();

function init() {
  // Match the Worker analytics calendar (SAST), even if the browser uses another timezone.
  const day = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg" }).format(d);
  const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const today = day(new Date());
  let from = addDays(today, -14), to = today; // last 15 complete-ish days by default
  let signedIn = false, authGeneration = 0, scheduleGeneration = 0;

  const fmtWhen = (sec) => new Date(sec * 1000).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short" });
  const fmtDay = (sec) => new Date(sec * 1000).toLocaleDateString("en-ZA", { dateStyle: "medium" });
  const pctChange = (cur, prev) => (prev == null || Number(prev) === 0 ? null : Math.round(((Number(cur) - Number(prev)) / Number(prev)) * 1000) / 10);
  const arrow = (p) => (p == null ? "" : p > 0 ? `▲ ${p}%` : p < 0 ? `▼ ${Math.abs(p)}%` : "No change");
  const comparison = (cur, prev) => {
    if (prev == null) return "no earlier period";
    const current = Number(cur), previous = Number(prev);
    if (!Number.isFinite(current) || !Number.isFinite(previous)) return "comparison unavailable";
    if (previous === 0) return current === 0 ? "0 in both periods" : "new activity from zero";
    return arrow(pctChange(current, previous));
  };
  const formatMetric = (value) => value == null || value === "" ? "—" : Number.isFinite(Number(value)) ? Number(value).toLocaleString() : "—";

  const status = h("p", { class: "cc-muted", role: "status", "aria-live": "polite" });
  const scheduleBox = h("div", { class: "cco-schedule" });
  const controls = h("div", { class: "dm-actions" });
  const fromInput = h("input", { type: "date", value: from, "aria-label": "Period start" });
  const toInput = h("input", { type: "date", value: to, "aria-label": "Period end" });
  const notesField = h("textarea", { rows: 3, placeholder: "Owner notes for this period (optional)…", maxlength: 4000 });
  const reportBox = h("div", { class: "cc-report-output" });
  const historyBox = h("div", { class: "cc-report-history" });

  function say(msg, bad) { status.textContent = msg; status.classList.toggle("dm-error", !!bad); }

  async function renderSchedule() {
    const request = ++scheduleGeneration;
    const session = authGeneration;
    if (!authHeaders().Authorization) {
      scheduleBox.replaceChildren(h("p", { class: "cc-muted", text: "Sign in to load reviews." }));
      return;
    }
    scheduleBox.replaceChildren(h("p", { class: "cc-muted", text: "Checking schedule…" }));
    try {
      const { schedule, reviews } = await ccApi("reviews");
      if (request !== scheduleGeneration || session !== authGeneration || !authHeaders().Authorization) return;
      const due = schedule.due;
      scheduleBox.replaceChildren(
        h("p", { class: due ? "dm-warn" : "cc-muted" },
          due ? "A review is due now." : `Next review due ${fmtDay(schedule.next_due_at)}.`,
          schedule.last_completed_at ? ` Last completed ${fmtDay(schedule.last_completed_at)}.` : " No review has been completed yet."),
        renderHistory(reviews));
    } catch (e) {
      if (request !== scheduleGeneration || session !== authGeneration || !authHeaders().Authorization) return;
      scheduleBox.replaceChildren(h("p", { class: "dm-warn", text: e.needsWorkerUpdate ? "Review history needs the Worker update (migration 0032). The report below can still be generated and exported." : `Could not load the schedule: ${e.message}` }));
    }
  }

  function renderHistory(reviews) {
    if (!reviews.length) return h("p", { class: "cc-muted", text: "No reviews recorded yet." });
    return h("ul", { class: "cco-list" }, reviews.map((r) => h("li", {},
      h("button", { type: "button", class: "cco-row", onclick: () => { from = r.period_from; to = r.period_to; fromInput.value = from; toInput.value = to; generate(); } },
        h("strong", { text: `${r.period_from} → ${r.period_to}` }),
        h("small", { text: `${r.completed_at ? `Completed ${fmtDay(r.completed_at)}` : "Draft"} · generated ${fmtWhen(r.generated_at)}` })))));
  }

  async function fetchJSON(path) {
    try { return await ccApi(path); } catch (e) { return { __error: e.needsWorkerUpdate ? `${path.split("?")[0]} not available on this Worker yet.` : e.message }; }
  }

  function section(title, body) { return h("section", { class: "cc-report-section" }, h("h3", { text: title }), body); }
  const stat = (label, cur, prev) => h("div", { class: "cc-report-stat" }, h("span", { text: label }), h("strong", { text: formatMetric(cur) }), prev !== undefined ? h("small", { text: comparison(cur, prev) }) : null);
  const missing = (label) => h("p", { class: "cc-muted", text: `${label}: not available.` });
  const table = (head, rows) => h("table", { class: "dm-table" }, h("thead", {}, h("tr", {}, head.map((t) => h("th", { text: t })))), h("tbody", {}, rows));

  function toMarkdown(data) {
    const lines = [`# Boztik performance review`, ``, `**Period:** ${data.from} to ${data.to} (generated ${new Date().toISOString()})`, ``];
    if (data.notes) lines.push(`**Notes:** ${data.notes}`, "");
    const s = data.summary;
    if (s) {
      lines.push("## Website traffic", `- Total page views: ${s.website.total_views.toLocaleString()} (previous period: ${s.website.prev_total_views ?? "n/a"})`, "");
      lines.push("### Top pages", "| Page | Views | Previous |", "|---|---|---|");
      for (const p of s.website.pages.slice(0, 15)) lines.push(`| ${p.page} | ${p.views} | ${p.prev_views ?? "—"} |`);
      lines.push("");
    } else lines.push("## Website traffic", "Not available for this period.", "");
    if (data.sources && !data.sources.__error) {
      lines.push("## Traffic sources", "| Source | Visits |", "|---|---|");
      for (const r of data.sources.sources ?? []) lines.push(`| ${r.source} | ${r.visits} |`);
      lines.push("");
    }
    if (data.discover && !data.discover.__error) {
      const c = data.discover.counts;
      lines.push("## Discover (fixed 30-day window — not this report's period)", `- Active: ${c.active} · Pending: ${c.pending} · New candidates (24h): ${c.new_candidates} · Expiring soon: ${c.expiring_soon}`, "");
    }
    if (data.spotlight && !data.spotlight.__error) {
      const rows = data.spotlight.profiles ?? [];
      lines.push("## Spotlight", `- Profiles with activity: ${rows.length}`, `- Total views: ${rows.reduce((t, p) => t + Number(p.views || 0), 0)}`, "");
    }
    if (data.deliver) {
      lines.push("## Deliver activity (private delivery analytics — separate from public website page views)", "| Type | Views | Previous views | Downloads | Previous downloads | Shares | Previous shares |", "|---|---:|---:|---:|---:|---:|---:|");
      for (const t of data.deliver.types) lines.push(`| ${t.type} | ${t.views} | ${t.prev_views ?? "—"} | ${t.downloads} | ${t.prev_downloads ?? "—"} | ${t.shares} | ${t.prev_shares ?? "—"} |`);
      lines.push("");
    }
    lines.push("## Outstanding / unavailable", ...data.unavailable.map((u) => `- ${u}`), "");
    lines.push("## Search Console", data.searchConsole ? `CSV selected: ${data.searchConsole.fileName || "uploaded file"} (${data.searchConsole.rows} data row(s) detected). The file's metric values are not imported or analysed in this report.` : "Not connected — no Search Console data in this report.", "");
    return lines.join("\n");
  }

  function csvEscape(v) {
    const s = String(v ?? "");
    // Spreadsheet applications may evaluate formulas even when whitespace precedes the operator.
    const safe = /^[\s\u0000-\u001f]*[=+\-@]/.test(s) ? `'${s}` : s;
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  }
  function toCSV(data) {
    const rows = [["section", "metric", "value", "previous"]];
    rows.push(["report", "period_from", data.from, ""]);
    rows.push(["report", "period_to", data.to, ""]);
    rows.push(["website", "total_views", data.summary?.website.total_views ?? "", data.summary?.website.prev_total_views ?? ""]);
    for (const p of data.summary?.website.pages ?? []) rows.push(["website_page", p.page, p.views, p.prev_views ?? ""]);
    for (const r of data.sources?.sources ?? []) rows.push(["traffic_source", r.source, r.visits, ""]);
    for (const t of data.deliver?.types ?? []) {
      rows.push(["deliver", `${t.type}:views`, t.views, t.prev_views ?? ""]);
      rows.push(["deliver", `${t.type}:downloads`, t.downloads, t.prev_downloads ?? ""]);
      rows.push(["deliver", `${t.type}:shares`, t.shares, t.prev_shares ?? ""]);
    }
    const discover = data.discover?.counts;
    if (discover) {
      rows.push(["discover_30_day_snapshot", "active", discover.active, ""]);
      rows.push(["discover_30_day_snapshot", "pending", discover.pending, ""]);
      rows.push(["discover_30_day_snapshot", "new_candidates_24h", discover.new_candidates, ""]);
      rows.push(["discover_30_day_snapshot", "expiring_soon", discover.expiring_soon, ""]);
    }
    const profiles = data.spotlight?.profiles ?? [];
    if (data.spotlight) {
      rows.push(["spotlight_period", "profiles_with_activity", profiles.length, ""]);
      rows.push(["spotlight_period", "profile_views", profiles.reduce((sum, p) => sum + Number(p.views || 0), 0), ""]);
    }
    for (const item of data.unavailable ?? []) rows.push(["limitation", item, "not available", ""]);
    if (data.searchConsole) rows.push(["search_console", "csv_selection_only", `${data.searchConsole.fileName || "uploaded file"}: ${data.searchConsole.rows} data row(s) detected; metrics are not imported or analysed`, ""]);
    else rows.push(["search_console", "connection", "not connected; no Search Console data included", ""]);
    return rows.map((r) => r.map(csvEscape).join(",")).join("\r\n");
  }

  function download(name, text, type) {
    const blob = new Blob([text], { type });
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement("a"), { href: url, download: name });
    a.hidden = true;
    document.body.append(a);
    a.click();
    a.remove();
    // Give the browser time to begin the download before releasing the object URL.
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  let csvFile = null, csvUploadGeneration = 0; // optional Search Console export; reads are browser-only and race-guarded
  function parseSearchConsoleCSV(text) {
    // Count logical CSV records, not physical lines: quoted Search Console values
    // can contain line breaks. Reject malformed quoted fields instead of reporting
    // a misleading row count.
    let records = 0, inQuotes = false, hasContent = false;
    const source = String(text).replace(/^\uFEFF/, "");
    for (let i = 0; i < source.length; i += 1) {
      const char = source[i];
      if (inQuotes) {
        if (char === '"') {
          if (source[i + 1] === '"') i += 1;
          else inQuotes = false;
        }
        continue;
      }
      if (char === '"') inQuotes = true;
      else if (char === "\n") {
        if (hasContent) records += 1;
        hasContent = false;
      } else if (char !== "\r") hasContent = true;
    }
    if (inQuotes) throw new Error("The CSV contains an unfinished quoted field.");
    if (hasContent) records += 1;
    return { rows: Math.max(0, records - 1) };
  }

  let currentData = null, generation = 0;

  async function generate() {
    if (!fromInput.value || !toInput.value) return say("Choose both a start date and an end date.", true);
    if (toInput.value < fromInput.value) return say("The end date must not be before the start date.", true);
    if (toInput.value > today) return say("The end date cannot be in the future (South African time).", true);
    const spanDays = Math.round((Date.parse(`${toInput.value}T00:00:00Z`) - Date.parse(`${fromInput.value}T00:00:00Z`)) / 86400000) + 1;
    if (!Number.isFinite(spanDays) || spanDays > 366) return say("Choose a report period of 366 days or fewer.", true);
    from = fromInput.value; to = toInput.value;
    if (!authHeaders().Authorization) return say("Sign in to generate a report.", true);
    const mine = ++generation;
    const session = authGeneration;
    const selectedSearchConsole = csvFile ? { ...csvFile } : null;
    reportBox.replaceChildren(h("p", { class: "cc-muted", text: "Generating report…" }));
    say("");
    const [summary, sources, discover, spotlight] = await Promise.all([
      fetchJSON(`analytics/summary?from=${from}&to=${to}`),
      fetchJSON(`analytics/traffic-sources?from=${from}&to=${to}`),
      fetchJSON("discover/overview"),
      fetchJSON(`spotlight/analytics?from=${from}&to=${to}`),
    ]);
    if (mine !== generation || session !== authGeneration || !authHeaders().Authorization) return;
    const unavailable = [];
    if (summary.__error) unavailable.push(`Website summary: ${summary.__error}`);
    if (sources.__error) unavailable.push(`Traffic sources: ${sources.__error}`);
    if (discover.__error) unavailable.push(`Discover: ${discover.__error}`);
    if (spotlight.__error) unavailable.push(`Spotlight: ${spotlight.__error}`);
    unavailable.push("Unique visitors, new vs returning visitors and geography: not tracked by this site's analytics.");
    unavailable.push("Search engine / GA4 data: no Search Console or GA4 credentials are connected server-side.");
    currentData = {
      from, to, notes: notesField.value.trim(),
      summary: summary.__error ? null : summary, sources: sources.__error ? null : sources,
      discover: discover.__error ? null : discover, spotlight: spotlight.__error ? null : spotlight,
      deliver: summary.__error ? null : summary.deliver, unavailable,
      searchConsole: selectedSearchConsole,
    };
    const s = currentData.summary;
    reportBox.replaceChildren(
      section("Public website page views", s ? h("div", { class: "cc-report-stats" },
        stat("Total page views", s.website.total_views, s.website.prev_total_views)) : missing("Website traffic")),
      section("Private Deliver activity", s ? table(
        ["Delivery type", "Views", "Previous views", "Downloads", "Previous downloads", "Shares", "Previous shares"],
        (s.deliver?.types ?? []).map((t) => h("tr", {},
          h("td", { text: t.type }), h("td", { text: t.views }), h("td", { text: t.prev_views ?? "—" }),
          h("td", { text: t.downloads }), h("td", { text: t.prev_downloads ?? "—" }),
          h("td", { text: t.shares }), h("td", { text: t.prev_shares ?? "—" })))
      ) : missing("Deliver activity")),
      s ? section("Top pages", table(["Page", "Views", "Previous"], s.website.pages.slice(0, 12).map((p) => h("tr", {}, h("td", { text: p.page }), h("td", { text: p.views }), h("td", { text: p.prev_views ?? "—" }))))) : null,
      currentData.sources ? section("Traffic sources", table(["Source", "Visits"], currentData.sources.sources.map((r) => h("tr", {}, h("td", { text: r.source }), h("td", { text: r.visits }))))) : section("Traffic sources", missing("Traffic sources")),
      currentData.discover ? section("Discover (fixed 30-day window)", h("p", { text: `Active ${currentData.discover.counts.active} · Pending ${currentData.discover.counts.pending} · New (24h) ${currentData.discover.counts.new_candidates} · Expiring soon ${currentData.discover.counts.expiring_soon}` })) : section("Discover", missing("Discover")),
      currentData.spotlight ? section("Spotlight", h("p", { text: `${(currentData.spotlight.profiles ?? []).length} profile(s) with activity · ${(currentData.spotlight.profiles ?? []).reduce((t, p) => t + Number(p.views || 0), 0)} views` })) : section("Spotlight", missing("Spotlight")),
      section("Outstanding / unavailable metrics", h("ul", {}, unavailable.map((u) => h("li", { class: "cc-muted", text: u })))),
      h("div", { class: "dm-actions" },
        h("button", { type: "button", class: "dash-btn dash-btn-primary", text: "Save as review", onclick: save }),
        h("button", { type: "button", class: "dash-btn dash-compact", text: "Download Markdown", onclick: () => download(`boztik-review-${from}-to-${to}.md`, toMarkdown(currentData), "text/markdown") }),
        h("button", { type: "button", class: "dash-btn dash-compact", text: "Download CSV", onclick: () => download(`boztik-review-${from}-to-${to}.csv`, toCSV(currentData), "text/csv") }),
        h("button", { type: "button", class: "dash-btn dash-compact", text: "Print / PDF", onclick: () => printReport(currentData) })));
  }

  function printReport(data) {
    // Do not use the "noopener" feature here: browsers return null for that
    // window handle, which prevents writing and printing the generated report.
    const w = window.open("", "_blank");
    if (!w) return say("Allow pop-ups to print the report.", true);
    const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
    w.document.write(`<!doctype html><html><head><title>Boztik review ${esc(data.from)} to ${esc(data.to)}</title><meta charset="utf-8"><style>body{font:14px/1.5 system-ui;color:#111;max-width:800px;margin:32px auto;padding:0 16px}h1,h2{color:#111}pre{white-space:pre-wrap}</style></head><body><pre>${esc(toMarkdown(data))}</pre></body></html>`);
    w.document.close();
    w.focus();
    w.print();
  }

  let saveInFlight = false, saveGeneration = 0;
  async function save() {
    if (!currentData || saveInFlight) return;
    if (!authHeaders().Authorization) return say("Sign in again before saving this review.", true);
    saveInFlight = true;
    const saveRequest = ++saveGeneration;
    const report = currentData;
    const session = authGeneration;
    const saveButton = [...reportBox.querySelectorAll("button")].find((button) => button.textContent === "Save as review");
    if (saveButton) { saveButton.disabled = true; saveButton.textContent = "Saving…"; }
    say("Saving…");
    try {
      await ccApi("reviews", { method: "POST", body: { period_from: report.from, period_to: report.to, report_md: toMarkdown(report), data: report, notes: report.notes } });
      if (session !== authGeneration || !authHeaders().Authorization) return;
      say("Saved to review history.");
      await renderSchedule();
    } catch (e) {
      if (session === authGeneration && authHeaders().Authorization) {
        say(e.needsWorkerUpdate ? "Saving review history needs the Worker update. The report above can still be downloaded." : `Could not save: ${e.message}`, true);
      }
    } finally {
      // A previous session's save must not release the lock for a newer save.
      if (saveRequest === saveGeneration) {
        saveInFlight = false;
        if (saveButton?.isConnected) { saveButton.disabled = false; saveButton.textContent = "Save as review"; }
      }
    }
  }

  const csvUpload = h("input", { type: "file", accept: ".csv", "aria-label": "Upload a Search Console CSV export (optional)" });
  csvUpload.addEventListener("change", async () => {
    const request = ++csvUploadGeneration;
    const file = csvUpload.files?.[0];
    csvFile = null;
    if (!file) return;
    const maxBytes = 10 * 1024 * 1024;
    if (file.size > maxBytes) {
      if (request === csvUploadGeneration) csvUpload.value = "";
      say("The Search Console CSV is too large. Choose a file no larger than 10 MB.", true);
      return;
    }
    try {
      const parsed = parseSearchConsoleCSV(await file.text());
      if (request !== csvUploadGeneration) return;
      csvFile = { ...parsed, fileName: file.name };
      say(`Selected ${csvFile.rows} Search Console data row(s). This version records the file selection only; it does not yet import or analyse the Search Console metrics.`);
    } catch (error) {
      if (request !== csvUploadGeneration) return;
      csvUpload.value = "";
      say(`Could not read the Search Console CSV: ${error.message}`, true);
    }
  });

  controls.append(
    h("label", {}, "From ", fromInput), h("label", {}, "To ", toInput),
    h("button", { type: "button", class: "dash-btn dash-btn-primary", text: "Generate report", onclick: generate }));

  root.replaceChildren(
    h("article", { class: "cc-card" }, h("header", { class: "cc-card-head" }, h("h3", { text: "Schedule & history" })), scheduleBox),
    h("article", { class: "cc-card" },
      h("header", { class: "cc-card-head" }, h("h3", { text: "Generate a report" })),
      controls, status,
      h("label", { class: "dm-wide" }, "Owner notes", notesField),
      h("label", { class: "dm-wide" }, "Search Console CSV (optional — Queries/Pages/Dates export)", csvUpload),
      reportBox));

  const tab = document.getElementById("tab-reports");
  tab?.addEventListener("click", () => { signedIn = !!authHeaders().Authorization; if (signedIn) renderSchedule(); });
  onAuthChange((session) => {
    // A report is a snapshot produced during one authenticated session. Never
    // leave it visible or saveable after switching accounts, even when the
    // replacement session is also signed in.
    authGeneration += 1;
    generation += 1; // discard any report request started by the previous session
    scheduleGeneration += 1; // discard any schedule/history response from it
    signedIn = !!session;
    currentData = null;
    saveGeneration += 1; // prevent an older save's finally block unlocking a newer session's save
    saveInFlight = false;
    reportBox.replaceChildren();
    scheduleBox.replaceChildren(h("p", {
      class: "cc-muted",
      text: signedIn ? "Refreshing review history for the current session…" : "Sign in to load reviews.",
    }));
    say(signedIn
      ? "Session changed. Generate a fresh report before saving or exporting."
      : "Your session ended. Sign in again to generate or save reports.", !signedIn);
    if (signedIn) void renderSchedule();
  });
}
