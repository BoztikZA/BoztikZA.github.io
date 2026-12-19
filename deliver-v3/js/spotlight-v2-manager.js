/**
 * Command Centre: Spotlight 2.0 manager. Self-contained card mounted beside the moderation queue.
 * Sections: Featured slots (up to 4), Editorial candidates, Weekly manager, Archive, Weekly analytics.
 *
 * Safety: every value from the API is escaped (esc) before it reaches innerHTML; all state-changing actions are
 * explicit button clicks, and publishing a weekly feature needs the recorded applicant approval (also enforced by the Worker).
 */
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtDate = seconds => seconds ? new Intl.DateTimeFormat("en-ZA", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Johannesburg" }).format(new Date(seconds * 1000)) : "—";
const fmtDay = iso => iso || "—";
const CATEGORY_LABEL = { business: "Business", creator: "Creator", indie: "Indie Project", startup: "Startup" };
const STORY_LABELS = {
  about: "About them", inspiration: "Inspiration", challenge: "Biggest challenge", proud: "Most proud of",
  different: "What makes it different", ambitions: "Ambitions", advice: "Advice", extra: "Anything else",
};
const TABS = [["featured", "Featured slots"], ["candidates", "Editorial candidates"], ["weekly", "Weekly manager"], ["archive", "Archive"], ["analytics", "Weekly analytics"]];

/** Pure helper (unit tested): which weekly actions are available for a row, mirroring the Worker's rules. */
export function normalizeApprovalNote(value) {
  return typeof value === "string" ? value.trim().slice(0, 500) : "";
}

export function weeklyActions(feature) {
  const actions = [];
  if (!feature) return actions;
  if (["draft", "scheduled"].includes(feature.status)) actions.push("edit");
  if (["draft", "scheduled"].includes(feature.status) && !feature.applicant_approved_at) actions.push("approval");
  if (feature.status === "draft" && feature.applicant_approved_at) actions.push("schedule");
  if (["draft", "scheduled"].includes(feature.status) && feature.applicant_approved_at) actions.push("publish");
  if (["draft", "scheduled", "published"].includes(feature.status)) actions.push("cancel");
  return actions;
}

export function createSpotlightV2Manager({ api, fetchBlob, getProfiles, reload, anchor }) {
  const root = document.createElement("article");
  root.className = "cc-card sp-v2-card";
  root.id = "sp-v2-manager";
  anchor.before(root);

  let tab = "featured";
  let state = { slots: [], max: 4, autoFill: true, candidates: [], features: [], upcoming: [], filterCategory: "all", filterStatus: "all", message: "", messageKind: "", editing: null };

  const say = (message, kind = "ok") => { state.message = message; state.messageKind = kind; paintMessage(); };
  const paintMessage = () => {
    const box = root.querySelector("#sp-v2-message");
    if (!box) return;
    box.textContent = state.message;
    box.dataset.kind = state.messageKind;
    box.hidden = !state.message;
  };
  const guard = async (fn, success) => {
    try { await fn(); if (success) say(success); } catch (error) { say(error.message || "Something went wrong.", "error"); }
  };

  const live = () => getProfiles().filter(p => p.status === "published" && (!p.listing_expires_at || p.listing_expires_at * 1000 > Date.now()));

  let loadSeq = 0;
  async function loadTab() {
    // Several refreshes can overlap (an action, then the host reloading profiles). Only the newest may update state/paint.
    const seq = ++loadSeq;
    const patch = {};
    try {
      if (tab === "featured") {
        const data = await api("/api/admin/spotlight/featured/slots");
        Object.assign(patch, { slots: data.slots || [], max: data.max || 4, autoFill: data.auto_fill !== false });
      } else if (tab === "candidates") {
        const q = new URLSearchParams({ category: state.filterCategory, status: state.filterStatus });
        patch.candidates = (await api("/api/admin/spotlight/weekly/candidates?" + q)).candidates || [];
      } else {
        const data = await api("/api/admin/spotlight/weekly");
        Object.assign(patch, { features: data.features || [], upcoming: data.upcoming || [] });
        if (tab === "weekly" || tab === "archive") patch.candidates = (await api("/api/admin/spotlight/weekly/candidates?status=approved")).candidates || [];
      }
    } catch (error) { if (seq === loadSeq) say(error.message, "error"); return; }
    if (seq !== loadSeq) return;
    Object.assign(state, patch);
    const keep = state.message;
    paint();
    if (keep) paintMessage();
  }

  const profileName = id => (getProfiles().find(p => p.id === id)?.display_name) || id;

  function featuredHtml() {
    const used = new Set(state.slots.map(s => s.id));
    const candidates = live().filter(p => !used.has(p.id));
    const rows = state.slots.map((slot, i) => `<li class="sp-v2-slot" data-id="${esc(slot.id)}">
      <span class="sp-v2-slot-n">${i + 1}</span>
      <span><strong>${esc(profileName(slot.id))}</strong><small>${esc(slot.source === "manual" ? "Manual" : "Auto-filled")} · ends ${esc(fmtDate(slot.until))}</small></span>
      <span class="sp-v2-actions">
        <button class="cc-btn" data-act="up" ${i === 0 ? "disabled" : ""} aria-label="Move up">↑</button>
        <button class="cc-btn" data-act="down" ${i === state.slots.length - 1 ? "disabled" : ""} aria-label="Move down">↓</button>
        <button class="cc-btn" data-act="remove">Remove</button></span></li>`).join("");
    const empty = Array.from({ length: Math.max(0, state.max - state.slots.length) }, (_, i) => `<li class="sp-v2-slot sp-v2-slot-empty"><span class="sp-v2-slot-n">${state.slots.length + i + 1}</span><span><em>Empty slot${state.autoFill ? " — fills automatically from the fair queue" : ""}</em></span></li>`).join("");
    const full = state.slots.length >= state.max;
    return `<p class="cc-card-desc">Up to ${state.max} profiles can be featured at once. Featuring never guarantees a weekly feature, and a placement always ends when the listing expires.</p>
      <ol class="sp-v2-slots">${rows}${empty}</ol>
      <label class="sp-v2-check"><input type="checkbox" id="sp-v2-autofill" ${state.autoFill ? "checked" : ""}> Fill empty slots automatically (fair rotation). Manual placements are never displaced by this.</label>
      <form id="sp-v2-add-form" class="sp-v2-form">
        <label>Profile<select name="profile" required><option value="">Choose an approved, live profile</option>${candidates.map(p => `<option value="${esc(p.id)}">${esc(p.display_name)}</option>`).join("")}</select></label>
        <label>Days (1–30)<input name="days" type="number" min="1" max="30" value="7" required></label>
        ${full ? `<label>Replace<select name="replace" required>${state.slots.map(s => `<option value="${esc(s.id)}">${esc(profileName(s.id))}</option>`).join("")}</select></label>` : ""}
        <button class="cc-btn sp-approve" type="submit">${full ? "Replace placement" : "Add to featured"}</button>
      </form>`;
  }

  function candidatesHtml() {
    const cats = ["all", "business", "creator", "indie", "startup"];
    const stats = ["all", "candidate", "approved", "declined"];
    const cards = state.candidates.map(c => {
      const story = c.story ? Object.entries(STORY_LABELS).map(([k, label]) => c.story[k] ? `<dt>${esc(label)}</dt><dd>${esc(c.story[k])}</dd>` : "").join("") : "<dd>No story stored.</dd>";
      return `<details class="sp-v2-candidate" data-id="${esc(c.id)}">
        <summary><strong>${esc(c.display_name)}</strong> <span class="sp-v2-badge">${esc(CATEGORY_LABEL[c.editorial_category] || "—")}</span> <span class="sp-v2-badge sp-v2-st-${esc(c.editorial_status)}">${esc(c.editorial_status)}</span>${c.interview_completed_at ? ' <span class="sp-v2-badge">interviewed</span>' : ""}</summary>
        <p>${esc(c.tagline)}</p>
        <p><small>Listing ${esc(c.listing_status)} · applied ${esc(fmtDate(c.created_at))} · consent ${esc(fmtDate(c.editorial_consent_at))}</small></p>
        ${c.has_editorial_image ? `<p><button class="cc-btn" data-act="photo">Preview editorial photo</button></p><div class="sp-v2-photo"></div>` : "<p><small>No editorial photo supplied.</small></p>"}
        <dl class="sp-v2-story">${story}</dl>
        <div class="sp-v2-actions">
          <label>Category<select data-act="category">${Object.entries(CATEGORY_LABEL).map(([k, l]) => `<option value="${k}" ${k === c.editorial_category ? "selected" : ""}>${l}</option>`).join("")}</select></label>
          <button class="cc-btn sp-approve" data-act="approve" ${c.editorial_status === "approved" ? "disabled" : ""}>Approve as candidate</button>
          <button class="cc-btn" data-act="decline" ${c.editorial_status === "declined" ? "disabled" : ""}>Decline</button>
          <button class="cc-btn" data-act="interview">${c.interview_completed_at ? "Clear interview done" : "Mark interview completed"}</button>
        </div></details>`;
    }).join("");
    return `<div class="sp-v2-filters">
      <label>Category<select id="sp-v2-fcat">${cats.map(c => `<option value="${c}" ${c === state.filterCategory ? "selected" : ""}>${esc(CATEGORY_LABEL[c] || "All")}</option>`).join("")}</select></label>
      <label>Status<select id="sp-v2-fstat">${stats.map(c => `<option value="${c}" ${c === state.filterStatus ? "selected" : ""}>${esc(c === "all" ? "All" : c)}</option>`).join("")}</select></label></div>
      ${cards || '<p class="cc-muted">No editorial candidates match these filters.</p>'}`;
  }

  function weeklyHtml() {
    const eligible = state.candidates.filter(c => c.listing_status === "published");
    const up = state.upcoming.map(u => `<option value="${esc(u.week_start)}">${esc(u.week_start)} (suggested: ${esc(u.suggested_label)})</option>`).join("");
    const rows = state.features.filter(f => f.status !== "archived").map(f => {
      const acts = weeklyActions(f);
      return `<li class="sp-v2-weekly" data-id="${esc(f.id)}">
        <div><strong>${esc(f.display_name)}</strong> <span class="sp-v2-badge">${esc(f.category_label)}</span> <span class="sp-v2-badge sp-v2-st-${esc(f.status)}">${esc(f.status)}</span></div>
        <small>Week of ${esc(f.week_start)} (Mon 00:00 SAST) · applicant approval: ${f.applicant_approved_at ? esc(fmtDate(f.applicant_approved_at)) : "<b>not yet recorded</b>"}</small>
        ${f.applicant_approval_note ? `<p class="cc-muted"><strong>Approval record:</strong> ${esc(f.applicant_approval_note)}</p>` : ""}
        <div class="sp-v2-actions">
          ${acts.includes("edit") ? '<button class="cc-btn" data-act="edit">Edit article</button>' : ""}
          ${acts.includes("approval") ? '<button class="cc-btn" data-act="approval">Record applicant approval</button>' : ""}
          ${acts.includes("schedule") ? '<button class="cc-btn" data-act="schedule">Schedule</button>' : ""}
          ${acts.includes("publish") ? '<button class="cc-btn sp-approve" data-act="publish">Publish now</button>' : ""}
          ${acts.includes("cancel") ? '<button class="cc-btn" data-act="cancel">Cancel</button>' : ""}
        </div></li>`;
    }).join("");
    const editor = state.editing ? editorHtml(state.features.find(f => f.id === state.editing)) : "";
    return `<p class="cc-card-desc">Weeks run Monday 00:00 to the next Monday 00:00 (Africa/Johannesburg). Nothing is published without the featured person's recorded approval. The category rotation is only a suggestion.</p>
      <form id="sp-v2-select-form" class="sp-v2-form">
        <label>Week<select name="week" required>${up}</select></label>
        <label>Approved candidate<select name="profile" required><option value="">Choose a candidate</option>${eligible.map(c => `<option value="${esc(c.id)}" data-cat="${esc(c.editorial_category)}">${esc(c.display_name)} (${esc(CATEGORY_LABEL[c.editorial_category] || "—")})</option>`).join("")}</select></label>
        <label>Category<select name="category" required>${Object.entries(CATEGORY_LABEL).map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select></label>
        <button class="cc-btn sp-approve" type="submit">Create draft</button></form>
      <ul class="sp-v2-weeklies">${rows || '<li class="cc-muted">No weekly features yet.</li>'}</ul>${editor}`;
  }

  function editorHtml(feature) {
    if (!feature) return "";
    const sections = (feature.article || []).concat([{ heading: "", body: "" }]).slice(0, 8);
    return `<form id="sp-v2-edit-form" class="sp-v2-edit" data-id="${esc(feature.id)}"><h4>Edit article · ${esc(feature.display_name)}</h4>
      <p class="cc-card-desc">Edits to a scheduled feature return it to draft and clear nothing else; re-schedule afterwards. Write in your own words; the applicant approves the final version.</p>
      <label>Headline<input name="headline" maxlength="140" value="${esc(feature.headline)}"></label>
      <label>Tagline<input name="tagline" maxlength="160" value="${esc(feature.tagline)}"></label>
      <label>Intro<textarea name="intro" rows="3" maxlength="800">${esc(feature.intro)}</textarea></label>
      ${sections.map((s, i) => `<fieldset><legend>Section ${i + 1}</legend><label>Heading<input name="heading_${i}" maxlength="120" value="${esc(s.heading)}"></label><label>Body<textarea name="body_${i}" rows="4" maxlength="4000">${esc(s.body)}</textarea></label></fieldset>`).join("")}
      <div class="sp-v2-actions"><button class="cc-btn sp-approve" type="submit">Save draft</button><button class="cc-btn" type="button" data-act="close-edit">Close</button></div></form>`;
  }

  function archiveHtml() {
    const weekly = state.features.filter(f => f.status === "archived" || f.status === "cancelled");
    const tombs = getProfiles().filter(p => p.status === "archived");
    return `<h4>Weekly winners</h4>
      <ul class="sp-v2-weeklies">${weekly.map(f => `<li><strong>${esc(f.display_name)}</strong> <span class="sp-v2-badge">${esc(f.category_label)}</span> <span class="sp-v2-badge">${esc(f.status)}</span><br><small>Week of ${esc(f.week_start)}</small></li>`).join("") || '<li class="cc-muted">No archived weekly features yet.</li>'}</ul>
      <h4>Archived applications</h4>
      <p class="cc-card-desc">Administrative record only. Images are deleted at expiry; contact details and owner links are redacted. These records are never public.</p>
      <ul class="sp-v2-weeklies">${tombs.map(p => `<li><strong>${esc(p.display_name)}</strong> <span class="sp-v2-badge">${esc(p.application_status)}</span> <span class="sp-v2-badge">${p.redacted_at ? "redacted " + esc(fmtDate(p.redacted_at)) : "redaction pending"}</span><br><small>Archived ${esc(fmtDate(p.archived_at))}</small></li>`).join("") || '<li class="cc-muted">No archived applications.</li>'}</ul>`;
  }

  function analyticsHtml() {
    return `<p class="cc-card-desc">Aggregate counters only. No visitor identifiers are stored.</p><div id="sp-v2-analytics-body">${state.features.filter(f => ["published", "archived"].includes(f.status)).map(f => `<div class="sp-v2-weekly" data-id="${esc(f.id)}"><strong>${esc(f.display_name)}</strong> <small>${esc(f.week_start)}</small> <button class="cc-btn" data-act="analytics">Load</button><div class="sp-v2-stats"></div></div>`).join("") || '<p class="cc-muted">No published weekly features yet.</p>'}</div>`;
  }

  // A repaint must never wipe what the administrator is typing or has selected (refreshes can arrive at any time).
  function snapshotControls() {
    const saved = new Map();
    root.querySelectorAll("form[id] [name]").forEach(control => {
      const key = control.form.id + "|" + control.name;
      if (control.type === "checkbox" || control.type === "radio") saved.set(key + "|" + control.value, control.checked);
      else saved.set(key, control.value);
    });
    const active = document.activeElement && root.contains(document.activeElement) && document.activeElement.form
      ? document.activeElement.form.id + "|" + document.activeElement.name : null;
    const open = new Set([...root.querySelectorAll("details[open][data-id]")].map(d => d.dataset.id));
    return { saved, active, open };
  }
  function restoreControls({ saved, active, open }) {
    root.querySelectorAll("details[data-id]").forEach(d => { if (open.has(d.dataset.id)) d.open = true; });
    root.querySelectorAll("form[id] [name]").forEach(control => {
      const key = control.form.id + "|" + control.name;
      if (control.type === "checkbox" || control.type === "radio") { if (saved.has(key + "|" + control.value)) control.checked = saved.get(key + "|" + control.value); return; }
      if (!saved.has(key)) return;
      const value = saved.get(key);
      if (control.tagName === "SELECT") { if ([...control.options].some(o => o.value === value)) control.value = value; }
      else if (value !== "") control.value = value;
    });
    if (active) { const el = [...root.querySelectorAll("form[id] [name]")].find(c => c.form.id + "|" + c.name === active); el?.focus?.(); }
  }

  function paint() {
    const keepControls = snapshotControls();
    const bodies = { featured: featuredHtml, candidates: candidatesHtml, weekly: weeklyHtml, archive: archiveHtml, analytics: analyticsHtml };
    root.innerHTML = `<header class="cc-card-head"><div><span class="cc-eyebrow">Spotlight 2.0</span><h3>Featured, Weekly &amp; Archive</h3></div></header>
      <div class="sp-v2-tabs" role="tablist">${TABS.map(([k, l]) => `<button type="button" role="tab" class="cc-btn ${k === tab ? "is-active" : ""}" aria-selected="${k === tab}" data-tab="${k}">${l}</button>`).join("")}</div>
      <p id="sp-v2-message" class="sp-v2-message" role="status" hidden></p>
      <div class="sp-v2-body">${bodies[tab]()}</div>`;
    restoreControls(keepControls);
    paintMessage();
  }

  root.addEventListener("click", async event => {
    const tabButton = event.target.closest("button[data-tab]");
    if (tabButton) { tab = tabButton.dataset.tab; state.message = ""; state.editing = null; paint(); await loadTab(); return; }
    const button = event.target.closest("button[data-act]");
    if (!button) return;
    const act = button.dataset.act;
    const slotRow = button.closest(".sp-v2-slot");
    const cand = button.closest(".sp-v2-candidate");
    const weekly = button.closest(".sp-v2-weekly");
    if (slotRow) {
      const id = slotRow.dataset.id;
      if (act === "remove") await guard(async () => { await api("/api/admin/spotlight/featured/slots/" + id, { method: "DELETE" }); await reload(); await loadTab(); }, "Placement removed.");
      if (act === "up" || act === "down") {
        const ids = state.slots.map(s => s.id); const i = ids.indexOf(id); const j = act === "up" ? i - 1 : i + 1;
        [ids[i], ids[j]] = [ids[j], ids[i]];
        await guard(async () => { await api("/api/admin/spotlight/featured/order", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids }) }); await loadTab(); });
      }
    } else if (cand) {
      const id = cand.dataset.id;
      const patch = body => guard(async () => { await api("/api/admin/spotlight/weekly/candidates/" + id, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); await loadTab(); }, "Saved.");
      if (act === "approve") await patch({ editorial_status: "approved" });
      if (act === "decline") await patch({ editorial_status: "declined" });
      if (act === "interview") await patch({ interview_completed: !state.candidates.find(c => c.id === id)?.interview_completed_at });
      if (act === "photo") {
        const holder = cand.querySelector(".sp-v2-photo");
        await guard(async () => {
          const url = URL.createObjectURL(await fetchBlob("/api/admin/spotlight/weekly/candidates/" + id + "/image"));
          const img = document.createElement("img"); img.src = url; img.alt = "Editorial photo preview"; img.className = "sp-v2-photo-img";
          holder.replaceChildren(img);
        });
      }
    } else if (weekly) {
      const id = weekly.dataset.id;
      const post = (path, body, ok) => guard(async () => { await api("/api/admin/spotlight/weekly/" + id + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) }); await loadTab(); }, ok);
      if (act === "edit") { state.editing = id; paint(); }
      if (act === "approval") {
        const confirmed = window.confirm("Only continue if the applicant has reviewed and approved this exact final article. This records your confirmation; it does not independently verify consent.");
        if (!confirmed) return;
        const entered = window.prompt("How and when did the applicant approve this final article? Enter a brief factual record (for example: email approval, 19 Dec 2026). Do not include private contact details.");
        if (entered === null) return;
        const note = normalizeApprovalNote(entered);
        if (!note) { say("An approval record is required. No approval was recorded.", "error"); return; }
        await post("/approval", { note }, "Applicant approval recorded with its audit note.");
      }
      if (act === "schedule") await post("/schedule", {}, "Scheduled. It will publish automatically at the start of its week.");
      if (act === "publish") { if (window.confirm("Publish this feature now? It replaces the current weekly feature.")) await post("/publish", {}, "Published."); }
      if (act === "cancel") { if (window.confirm("Cancel this weekly feature?")) await post("/cancel", {}, "Cancelled."); }
      if (act === "analytics") {
        await guard(async () => {
          const data = await api("/api/admin/spotlight/weekly/" + id + "/analytics");
          weekly.querySelector(".sp-v2-stats").textContent = `Views ${data.totals.views} · Website clicks ${data.totals.website_clicks} · Download clicks ${data.totals.download_clicks}`;
        });
      }
    } else if (act === "close-edit") { state.editing = null; paint(); }
  });

  root.addEventListener("change", async event => {
    if (event.target.id === "sp-v2-autofill") {
      await guard(async () => { await api("/api/admin/spotlight/featured/auto-fill", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: event.target.checked }) }); await loadTab(); }, event.target.checked ? "Automatic filling on." : "Automatic filling off.");
    }
    if (event.target.id === "sp-v2-fcat") { state.filterCategory = event.target.value; await loadTab(); }
    if (event.target.id === "sp-v2-fstat") { state.filterStatus = event.target.value; await loadTab(); }
    const cand = event.target.closest?.(".sp-v2-candidate");
    if (cand && event.target.dataset.act === "category") {
      await guard(async () => { await api("/api/admin/spotlight/weekly/candidates/" + cand.dataset.id, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ editorial_category: event.target.value }) }); await loadTab(); }, "Category updated.");
    }
    if (event.target.closest?.("#sp-v2-select-form") && event.target.name === "profile") {
      const cat = event.target.selectedOptions[0]?.dataset.cat; const select = root.querySelector('#sp-v2-select-form [name="category"]');
      if (cat && select) select.value = cat;
    }
  });

  root.addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.target; const data = new FormData(form);
    if (form.id === "sp-v2-add-form") {
      await guard(async () => {
        await api("/api/admin/spotlight/featured/slots", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ profile_id: data.get("profile"), days: Number(data.get("days")), replace_id: data.get("replace") || null }) });
        await reload(); await loadTab();
      }, "Featured placement saved.");
    }
    if (form.id === "sp-v2-select-form") {
      await guard(async () => {
        await api("/api/admin/spotlight/weekly", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ week_start: data.get("week"), profile_id: data.get("profile"), category: data.get("category") }) });
        await loadTab();
      }, "Draft created. Edit the article, record the applicant's approval, then schedule.");
    }
    if (form.id === "sp-v2-edit-form") {
      const article = [];
      for (let i = 0; i < 8; i += 1) {
        const heading = String(data.get("heading_" + i) || "").trim(); const body = String(data.get("body_" + i) || "").trim();
        if (heading || body) article.push({ heading, body });
      }
      await guard(async () => {
        await api("/api/admin/spotlight/weekly/" + form.dataset.id, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ headline: data.get("headline"), tagline: data.get("tagline"), intro: data.get("intro"), article }) });
        state.editing = null; await loadTab();
      }, "Draft saved.");
    }
  });

  return { root, load: loadTab, paint };
}
