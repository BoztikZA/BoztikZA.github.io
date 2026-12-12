// Command Centre → Discover. Uses the existing admin session (Bearer token from the Worker login); the Worker
// authorises every call and re-validates every field. All remote data is rendered as text, never as HTML.
import { config } from "./config.js";
import { authHeaders, onAuthChange } from "./auth.js";

const root = document.getElementById("discover-root");
if (root) init();

function init() {
  const CATEGORIES = [["free-games", "Free Games"], ["software-deals", "Software Deals"], ["game-deals", "Game Deals"], ["useful-software", "Useful Software"], ["free-finds", "Free Finds"], ["tech-news", "Tech News"]];
  const TYPES = [["free_to_keep", "Free to keep"], ["free_to_play", "Free to play"], ["free_software", "Free software"], ["freemium", "Freemium"], ["free_trial", "Free trial"], ["discount", "Discount"], ["free_resource", "Free resource"], ["news", "News"]];
  const label = (list, v) => (list.find((x) => x[0] === v) || [v, v])[1];

  const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v; else if (k === "text") el.textContent = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v === true ? "" : String(v));
    }
    for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  };
  const when = (u) => (u ? new Date(u * 1000).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short" }) : "—");
  const money = (minor, cur) => (minor == null ? "—" : `${cur || ""} ${(minor / 100).toFixed(2)}`.trim());
  const httpsOnly = (u) => (typeof u === "string" && u.startsWith("https://") ? u : null);

  async function api(path, options = {}) {
    const r = await fetch(`${config.apiBaseUrl}/api/admin/discover/${path}`, { ...options, headers: { ...authHeaders(), ...(options.body ? { "Content-Type": "application/json" } : {}) } });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(r.status === 404 && path === "overview" ? "The Discover API is not deployed yet." : d.message || d.error || `Request failed (${r.status})`);
    return d;
  }
  const send = (path, method, body) => api(path, { method, body: JSON.stringify(body) });

  const kpi = (name, value, note) => h("article", { class: "cc-kpi" }, h("header", { text: name }), h("strong", { class: "cc-kpi-val", text: value ?? "—" }), note ? h("p", { class: "dm-note", text: note }) : null);
  const card = (title, ...kids) => h("article", { class: "cc-card dm-card" }, h("div", { class: "cc-card-head" }, h("h3", { text: title })), ...kids);
  const table = (heads, rows) => h("div", { class: "dm-tablewrap" }, h("table", { class: "dm-table" }, h("thead", {}, h("tr", {}, heads.map((x) => h("th", { scope: "col", text: x })))), h("tbody", {}, rows.length ? rows : h("tr", {}, h("td", { colspan: heads.length, class: "cc-muted", text: "Nothing to show yet." })))));
  const row = (cells) => h("tr", {}, cells.map((c) => h("td", {}, c)));
  // Bind button actions directly rather than routing callbacks through generic attribute handling.
  // This keeps every manager action reliably clickable and gives the caller the real click event.
  const button = (text, onclick, extra = "") => {
    const el = h("button", { type: "button", class: `dash-btn dash-compact ${extra}`, text });
    el.addEventListener("click", (event) => {
      event.preventDefault();
      if (!el.disabled && typeof onclick === "function") onclick(event);
    });
    return el;
  };

  const views = { overview, candidates, add, sources, analytics };
  const nav = h("div", { class: "dm-nav", role: "group", "aria-label": "Discover sections" });
  const status = h("p", { class: "dm-status", role: "status", "aria-live": "polite" });
  const body = h("div", { class: "dm-body" });
  let active = "overview", signedIn = false, filter = "pending", run = 0, deleteSupported = false, searchTerm = "", picksFilter = false;
  [["overview", "Overview"], ["candidates", "Candidates & offers"], ["add", "Add manually"], ["sources", "Automation"], ["analytics", "Analytics"]].forEach(([id, text]) =>
    nav.append(h("button", { type: "button", class: "dash-btn dm-tab", "data-v": id, text, onclick: () => { status.textContent = ""; go(id); } })));
  root.replaceChildren(nav, status, body);

  const say = (message, bad) => { status.textContent = message; status.classList.toggle("dm-error", !!bad); };

  const globalBadge = document.getElementById("discover-tab-unread");
  async function updateNewListingBadge() {
    if (!signedIn || !globalBadge) return;
    try {
      const data = await api("overview");
      const count = Math.max(0, Number(data.counts?.new_candidates || 0));
      globalBadge.textContent = count > 99 ? "99+ new" : count + " new";
      globalBadge.hidden = count === 0;
      globalBadge.setAttribute("aria-label", count + " new Discover candidates found in the last 24 hours");
    } catch { /* A badge failure must never block the manager. */ }
  }

  function go(id) {
    active = id;
    const mine = ++run;
    nav.querySelectorAll(".dm-tab").forEach((b) => { const on = b.dataset.v === id; b.classList.toggle("is-active", on); b.setAttribute("aria-pressed", String(on)); });
    if (!signedIn) { body.replaceChildren(h("p", { class: "cc-muted", text: "Sign in to the Command Centre to manage Discover." })); return; }
    body.replaceChildren(h("p", { class: "cc-muted", text: "Loading…" }));
    views[id]().then((nodes) => { if (mine === run) body.replaceChildren(...[nodes].flat()); })
      .catch((e) => { if (mine === run) body.replaceChildren(h("p", { class: "dm-error", role: "alert", text: e.message }), button("Try again", () => go(id))); });
  }

  async function overview() {
    const d = await api("overview"), c = d.counts;
    const troubled = d.sources.filter((s) => s.health === "failing" || s.health === "outdated");
    return [
      h("div", { class: "cc-kpis" },
        kpi("Active", c.active, "Published and current."), kpi("New candidates", c.new_candidates, "Found in the last 24 hours."), kpi("Pending review", c.pending),
        kpi("Expiring soon", c.expiring_soon, "Within 72 hours."), kpi("Expired", c.expired), kpi("Outbound clicks", d.totals_30d.clicks, "Last 30 days."),
        kpi("Source problems", troubled.length, troubled.map((s) => s.label).join(", ") || "None reported."), kpi("Last successful collection", d.last_success_at ? when(d.last_success_at) : "Never")),
      h("div", { class: "dm-actions" }, button("Review pending", () => { filter = "pending"; go("candidates"); }, "dash-btn-primary"), button("Show expiring", () => { filter = "expiring"; go("candidates"); }),
        h("a", { class: "dash-btn dash-compact", href: "/discover/", target: "_blank", rel: "noopener", text: "View public page ↗" })),
    ];
  }

  async function candidates() {
    const select = h("select", { "aria-label": "Show items", onchange: (e) => { filter = e.target.value; go("candidates"); } },
      [["pending", "Pending review"], ["published", "Published"], ["expiring", "Expiring soon"], ["unpublished", "Unpublished"], ["rejected", "Rejected"], ["expired", "Expired"]].map(([v, t]) => h("option", { value: v, text: t, selected: v === filter })));
    const search = h("input", { type: "search", placeholder: "Search title or publisher…", "aria-label": "Search items", value: searchTerm });
    let searchTimer;
    search.addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { searchTerm = search.value; go("candidates"); }, 350); });
    const picksOnly = h("label", { class: "dm-check" }, h("input", { type: "checkbox", checked: picksFilter, onchange: (e) => { picksFilter = e.target.checked; go("candidates"); } }), " Editorial Selection only");
    // Older deployed Workers do not yet advertise the delete route or search/picks query params; both degrade quietly.
    const capability = await api("overview");
    deleteSupported = capability.capabilities?.delete_candidate === true;
    const params = new URLSearchParams({ status: filter });
    if (searchTerm.trim()) params.set("q", searchTerm.trim());
    if (picksFilter) params.set("picks", "1");
    const { items } = await api(`items?${params.toString()}`);
    return [h("div", { class: "dm-actions" }, select, search, picksOnly, h("span", { class: "cc-muted", text: `${items.length} item${items.length === 1 ? "" : "s"}${items.length === 100 ? " (first 100)" : ""}` })),
      ...(items.length ? items.map(itemCard) : [h("p", { class: "cc-muted", text: "Nothing in this list." })])];
  }

  function itemCard(item) {
    const act = async (patch, done, ask, control) => {
      // Re-rendering the list would silently throw away anything typed into the edit form.
      if (form.hasChanges() && !confirm("You have unsaved edits on this item. This action will discard them. Continue?")) return;
      if (ask && !confirm(ask)) return;
      const originalLabel = control?.textContent;
      if (control) { control.disabled = true; control.textContent = "Working…"; }
      say(patch.action === "approve" ? "Publishing item…" : "Saving change…");
      try {
        await send(`items/${item.id}`, "PATCH", patch);
        say(done);
        go("candidates");
      } catch (e) {
        say(`${item.title}: ${e.message}`, true);
        if (control?.isConnected) { control.disabled = false; control.textContent = originalLabel; }
      }
    };
    const form = editForm(item, async (changes, action) => {
      await send(`items/${item.id}`, "PATCH", action ? { ...changes, action } : changes);
      say(action === "approve" ? "Published." : "Saved."); go("candidates");
    });
    const editBox = h("details", {}, h("summary", { text: "Edit details" }), form);
    const flags = [item.featured && "Featured", item.editors_pick && "Editor's pick", item.sponsored && "Sponsored", item.affiliate && "Affiliate", item.auto_published && "Auto-published", item.availability !== "verified" && item.availability].filter(Boolean);
    const price = item.price_minor == null ? "" : ` · ${money(item.price_minor, item.currency)}${item.original_minor != null ? ` (was ${money(item.original_minor, item.currency)})` : ""}`;
    const url = httpsOnly(item.source_url);
    const live = item.status === "published";
    return h("article", { class: "cc-card dm-card" },
      h("h3", { text: item.title }),
      h("p", { class: "cc-muted", text: `${label(CATEGORIES, item.category)} · ${label(TYPES, item.offer_type)} · ${item.status}${price}` }),
      h("p", { class: "cc-muted", text: `Source: ${item.source_id} · found ${when(item.first_seen_at)} · verified ${when(item.last_verified_at)}${item.ends_at ? ` · ends ${when(item.ends_at)}` : ""}` }),
      flags.length ? h("p", {}, flags.map((f) => h("span", { class: "dm-pill", text: f }))) : null,
      item.duplicates ? h("p", { class: "dm-warn", text: `Possible duplicate: ${item.duplicates} other item(s) share this link or title.` }) : null,
      item.summary
        ? h("div", { class: "dm-summary" },
          h("span", { class: "dm-summary-label", text: item.edited ? "Editor-written summary" : item.status === "published" ? "Auto-generated description" : "Suggested draft · review before publishing" }),
          h("p", { text: item.summary }))
        : h("p", { class: "dm-warn", text: item.offer_type === "news" ? "Original news summary required: write a short description of this specific story before publishing." : "No summary yet. Add a short description before publishing." }),
      item.source_excerpt ? h("details", {}, h("summary", { text: "Publisher's text (reference only, do not copy)" }), h("p", { class: "cc-muted", text: item.source_excerpt })) : null,
      url ? h("p", { class: "dm-url" }, h("a", { href: url, target: "_blank", rel: "noopener noreferrer", text: url })) : null,
      h("div", { class: "dm-actions" },
        // Unsaved edits travel WITH the approval in one request, so the item is published exactly as it is shown on screen.
        live ? null : button("Approve & publish", (event) => {
          const control = event.currentTarget;
          editBox.open = true;
          control.disabled = true;
          control.textContent = "Publishing…";
          say("Publishing item…");
          Promise.resolve(form.submitWith("approve")).finally(() => {
            if (control.isConnected) { control.disabled = false; control.textContent = "Approve & publish"; }
          });
        }, "dash-btn-primary"),
        live ? button(item.featured ? "Remove feature" : "Feature", (event) => act({ featured: !item.featured }, "Updated.", undefined, event.currentTarget)) : null,
        live ? button("Mark verified now", (event) => act({ action: "verify" }, "Verification time updated.", undefined, event.currentTarget)) : null,
        live ? button("Mark unavailable", (event) => act({ action: "unavailable" }, "Marked unavailable.", undefined, event.currentTarget), "dm-danger") : null,
        live ? button("Unpublish", (event) => act({ action: "unpublish" }, "Unpublished.", `Unpublish “${item.title}”?`, event.currentTarget), "dm-danger") : null,
        item.status === "pending" ? button("Reject", (event) => act({ action: "reject" }, "Rejected.", `Reject “${item.title}”?`, event.currentTarget), "dm-danger") : null,
        deleteSupported && !item.published_at && ["pending", "rejected", "unpublished", "expired"].includes(item.status)
          ? button("Delete", async (event) => {
            const control = event.currentTarget;
            if (!confirm(`Permanently delete “${item.title}”? This cannot be undone.`)) return;
            control.disabled = true; control.textContent = "Deleting…"; say("Deleting candidate…");
            try {
              await api(`items/${item.id}`, { method: "DELETE" });
              say("Candidate deleted."); go("candidates");
            } catch (e) {
              say(`${item.title}: ${e.message}`, true);
              if (control.isConnected) { control.disabled = false; control.textContent = "Delete"; }
            }
          }, "dm-danger") : null),
      editBox);
  }

  /** One form for both editing and manual creation. Only changed fields are submitted when editing. */
  function editForm(item, submit) {
    const creating = !item.id;
    const fields = [];
    const toLocal = (u) => (u ? new Date(u * 1000 - new Date(u * 1000).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : "");
    const add = (key, text, control, read, wide, initialValue) => { fields.push({ key, control, read, initial: initialValue !== undefined ? initialValue : control.type === "checkbox" ? control.checked : control.value }); return h("label", { class: wide ? "dm-wide" : null }, h("span", { text }), control); };
    const input = (key, text, value, attrs = {}, read = (c) => c.value.trim(), wide) => add(key, text, h("input", { type: "text", ...attrs, value: value ?? "" }), read, wide);
    const area = (key, text, value, max, initialValue) => { const el = h("textarea", { rows: 4, maxlength: max }); el.value = value || ""; return add(key, text, el, (c) => c.value.trim(), true, initialValue); };
    const pick = (key, text, list, value) => add(key, text, h("select", {}, list.map(([v, t]) => h("option", { value: v, text: t, selected: v === value }))), (c) => c.value);
    const check = (key, text) => { const el = h("input", { type: "checkbox" }); el.checked = !!item[key]; return add(key, text, el, (c) => c.checked); };
    const cents = (c) => (c.value === "" ? null : Math.round(Number(c.value) * 100));
    const date = (c) => (c.value === "" ? null : Math.floor(new Date(c.value).getTime() / 1000));
    const amount = (v) => (v == null ? "" : (v / 100).toFixed(2));
    const parts = [
      input("title", "Title", item.title, { maxlength: 140, required: true }, undefined, true),
      input("url", "Official link (https)", item.source_url, { type: "url", maxlength: 600, required: true }, undefined, true),
      pick("category", "Category", CATEGORIES, item.category || "useful-software"), pick("offer_type", "Offer type", TYPES, item.offer_type || "free_software"),
      area("summary", item.offer_type === "news" ? "Your original news summary (80+ characters; describe this story, not the publisher's wording)" : "Your summary (40+ characters)", item.summary, 600, item.summary || ""), area("details", "Details (optional)", item.details, 3000),
      input("publisher", "Publisher", item.publisher, { maxlength: 80 }), input("region", "Region / availability note", item.region, { maxlength: 120 }),
      input("price_minor", "Price now", amount(item.price_minor), { type: "number", min: 0, step: "0.01" }, cents), input("original_minor", "Original price", amount(item.original_minor), { type: "number", min: 0, step: "0.01" }, cents),
      input("currency", "Currency (as shown by source)", item.currency, { maxlength: 3, placeholder: "ZAR" }, (c) => c.value.trim() || null),
      input("discount_percent", "Discount %", item.discount_percent, { type: "number", min: 0, max: 100, step: 1 }, (c) => (c.value === "" ? null : Number(c.value))),
      input("starts_at", "Starts", toLocal(item.starts_at), { type: "datetime-local" }, date), input("ends_at", "Ends", toLocal(item.ends_at), { type: "datetime-local" }, date),
      input("image_url", "Image URL (official Epic/Steam only)", item.image_url, { maxlength: 600 }, undefined, true),
      check("editors_pick", "Editor's pick"), check("sponsored", "Sponsored (shown as such)"), check("affiliate", "Affiliate link (disclosed)"),
    ];
    const error = h("p", { class: "dm-error", role: "alert" });
    const collect = () => {
      const changes = {};
      for (const f of fields) {
        const current = f.control.type === "checkbox" ? f.control.checked : f.control.value;
        if (creating ? current !== "" : current !== f.initial) changes[f.key] = f.read(f.control);
      }
      return changes;
    };
    const go_ = async (action) => {
      const changes = collect();
      error.textContent = "";
      form.querySelectorAll("button").forEach((b) => (b.disabled = true));
      try {
        if (action === "approve") say("Publishing item…");
        await submit(changes, action);
      } catch (e) {
        error.textContent = e.message;
        say(e.message, true);
        form.querySelectorAll("button").forEach((b) => (b.disabled = false));
      }
      form.querySelectorAll("button").forEach((b) => (b.disabled = false));
    };
    const form = h("form", { class: "dm-form", onsubmit: (e) => { e.preventDefault(); go_(); } }, parts, error,
      h("div", { class: "dm-actions dm-wide" }, h("button", { type: "submit", class: "dash-btn dash-btn-primary", text: creating ? "Save as pending" : "Save changes" }),
        !creating && item.status !== "published" ? button("Save & publish", () => { if (form.reportValidity()) go_("approve"); }) : null));
    form.hasChanges = () => Object.keys(collect()).length > 0;
    form.submitWith = (action) => { if (form.reportValidity()) return go_(action); };
    return form;
  }

  async function add() {
    return card("Add a discovery", h("p", { class: "cc-muted", text: "Saved as pending. Check the offer on the official page, write your own summary, then approve it under Candidates." }),
      editForm({}, async (changes) => { await send("items", "POST", changes); say("Saved as pending."); filter = "pending"; go("candidates"); }));
  }

  async function sources() {
    const d = await api("overview");
    const call = async (path, method, payload, done) => {
      say("Working…");
      try { const r = await send(path, method, payload); say(typeof done === "function" ? done(r) : done); go("sources"); } catch (e) { say(e.message, true); }
    };
    return card("Collection sources", h("p", { class: "cc-muted", text: "Collection runs automatically, one source at a time. Manual refresh has a 10 minute cooldown per source." }),
      table(["Source", "Health", "Last success", "Next due", "Last run", ""], d.sources.map((s) => row([
        s.label,
        [h("span", { class: `dm-pill dm-${s.health}`, text: s.health.replace("_", " ") }), s.last_error ? h("p", { class: "dm-error", text: `${s.last_error} (${s.failures}×)` }) : null],
        when(s.last_success_at), s.enabled ? when(s.next_due_at) : "Paused", `${s.seen} seen, ${s.added} new`,
        h("div", { class: "dm-actions" },
          button("Refresh now", () => call("refresh", "POST", { source: s.id }, (r) => (r.result && r.result.ok === false ? `Collection failed: ${r.result.error || "see source health"}` : `Checked ${r.result?.seen ?? 0} records · ${r.result?.added ?? 0} new candidates.`))),
          button(s.enabled ? "Pause" : "Resume", () => call(`sources/${s.id}`, "PATCH", { enabled: !s.enabled }, s.enabled ? "Source paused." : "Source resumed."))),
      ]))));
  }

  async function analytics() {
    const d = await api("overview");
    return [
      h("div", { class: "cc-kpis" }, kpi("Item views", d.totals_30d.views, "Item pages, last 30 days."), kpi("Outbound clicks", d.totals_30d.clicks, "Clicks to official links, last 30 days."), kpi("Share actions", d.totals_30d.shares, "Share-sheet actions initiated."), kpi("Link copies", d.totals_30d.copies, "Share links copied.")),
      h("p", { class: "cc-muted", text: "Anonymous daily counts. Visitors who opt out are not counted. Page views for Discover pages are in the Analytics tab. Affiliate earnings are only visible in the affiliate network's own reports." }),
      card("Categories", table(["Category", "Views", "Clicks", "Shares", "Copies"], d.categories_30d.map((c) => row([label(CATEGORIES, c.category), c.views, c.clicks, c.shares, c.copies])))),
      card("Editorial sections", table(["Section", "Views", "Clicks", "Shares", "Copies"], (d.sections_30d || []).map((c) => row([({ mobile: "Mobile & Apps", "operating-systems": "Operating Systems", ai: "AI & Emerging Tools", gaming: "Gaming" })[c.section] || label(CATEGORIES, c.section), c.views, c.clicks, c.shares, c.copies])))),
      card("Top discoveries", table(["Item", "Views", "Clicks", "Shares", "Copies", "Clicks while featured", "Affiliate"], d.top_30d.map((t) => row([t.title, t.views, t.clicks, t.shares, t.copies, t.featured_clicks, t.affiliate ? "Yes" : "No"])))),
    ];
  }

  window.addEventListener("boztik:open-discover", (event) => {
    const requested = event.detail?.filter;
    if (requested === "sources") { go("sources"); return; }
    if (["pending", "published", "expiring", "unpublished", "rejected", "expired"].includes(requested)) filter = requested;
    go("candidates");
  });
  document.getElementById("tab-discover")?.addEventListener("click", () => go(active));
  signedIn = !!authHeaders().Authorization;
  if (signedIn) void updateNewListingBadge();
  window.setInterval(updateNewListingBadge, 5 * 60 * 1000);
  onAuthChange((s) => { signedIn = !!s; if (!signedIn) { run++; body.replaceChildren(); say(""); if (globalBadge) globalBadge.hidden = true; } else void updateNewListingBadge(); if (!root.closest("[hidden]")) go(active); });
}
