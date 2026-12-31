// Command Centre → Learning. Uses the existing admin session (Bearer token from the Worker login) — no separate auth.
// Everything is rendered with textContent; learner tokens/recovery codes are never requested from the API.
import { config } from "./config.js";
import { authHeaders, onAuthChange } from "./auth.js";

const root = document.getElementById("learning-root");
if (root) init();

function init() {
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
  const money = (c) => `$${(c / 100).toFixed(2)}`;
  const bytes = (n) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(2)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`);

  async function api(path, init = {}) {
    const r = await fetch(`${config.apiBaseUrl}/api/admin/learning/${path}`, { ...init, headers: { ...authHeaders(), ...(init.body ? { "Content-Type": "application/json" } : {}) } });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `Request failed (${r.status})`);
    return d;
  }

  const views = { overview, courses, certificates, learners, reapplications, reviews, courseRequests, money: contributionsAndStorage, premium: premiumView };
  const nav = h("div", { class: "lm-nav", role: "tablist", "aria-label": "Learning sections" });
  const body = h("div", { class: "lm-body", "aria-live": "polite" });
  let active = "overview", signedIn = false;
  [["overview", "Overview"], ["courses", "Courses"], ["certificates", "Certificates"], ["learners", "Learner sessions"], ["reapplications", "Reapplications"], ["reviews", "Reviews & testimonials"], ["courseRequests", "Course ideas"], ["premium", "Premium"], ["money", "Contributions & storage"]].forEach(([id, label]) =>
    nav.append(h("button", { type: "button", class: "dash-btn lm-tab", role: "tab", "data-v": id, "aria-selected": id === active ? "true" : "false", onclick: () => go(id), text: label })));
  for (const id of ["reviews", "courseRequests"]) { const tab = nav.querySelector(`[data-v="${id}"]`); if (tab) tab.hidden = true; }
  root.replaceChildren(nav, body);

  function go(id) {
    active = id;
    nav.querySelectorAll(".lm-tab").forEach((b) => { const on = b.dataset.v === id; b.classList.toggle("is-active", on); b.setAttribute("aria-selected", on); });
    if (!signedIn) { body.replaceChildren(h("p", { class: "cc-muted", text: "Sign in to the Command Centre to see Learning data." })); return; }
    body.replaceChildren(h("p", { class: "cc-muted", text: "Loading…" }));
    views[id]().catch((e) => body.replaceChildren(h("p", { class: "lm-error", role: "alert", text: e.message })));
  }
  document.getElementById("tab-learning")?.addEventListener("click", () => go(active));
  onAuthChange((s) => { signedIn = !!s; if (!root.closest("[hidden]")) go(active); if (signedIn) refreshFeedbackBadges(); });
  signedIn = !!authHeaders().Authorization;
  if (signedIn) refreshFeedbackBadges();

  const kpi = (label, value, def, tone) => h("article", { class: `cc-kpi${tone ? " lm-" + tone : ""}` }, h("header", { text: label }), h("strong", { class: "cc-kpi-val", text: value ?? "—" }), h("p", { class: "lm-def", text: def }));
  const card = (title, ...kids) => h("article", { class: "cc-card lm-card" }, h("div", { class: "cc-card-head" }, h("h3", { text: title })), ...kids);
  const table = (heads, rows) => h("div", { class: "lm-tablewrap" }, h("table", { class: "lm-table" }, h("thead", {}, h("tr", {}, heads.map((x) => h("th", { scope: "col", text: x })))), h("tbody", {}, rows.length ? rows : h("tr", {}, h("td", { colspan: heads.length, class: "cc-muted", text: "Nothing to show yet." })))));
  const bar = (pct, tone) => h("span", { class: `lm-bar${tone ? " " + tone : ""}`, role: "img", "aria-label": `${pct}%` }, h("i", { style: `width:${Math.max(0, Math.min(100, pct))}%` }));

  function usageMeter(u) {
    const tone = u.level === "ok" ? "" : u.level === "notice" ? "warn" : "bad";
    return h("div", {}, h("div", { class: "lm-usage" }, bar(u.used_percent, tone), h("strong", { text: `${u.used_percent}%` })),
      h("p", { class: "cc-muted", text: `${bytes(u.used_bytes)} of ${bytes(u.allocation_bytes)} Learning allocation (separate from the 3 GB delivery allocation). Level: ${u.level}.${u.full ? " New learners are paused until space is freed." : ""}` }),
      h("p", { class: "cc-muted", text: "Warnings at 70%, 85% and 95%; new learners pause at 100%. Estimate based on stored text plus row and index overhead." }));
  }

  async function overview() {
    const [d, feedback, ideas] = await Promise.all([
      api("overview"),
      api("reviews?status=pending").catch(() => null),
      api("course-requests?status=new").catch(() => null)
    ]);
    const D = d.definitions, pp = d.contributions.paypal;
    const blocks = [
      h("div", { class: "cc-kpis" },
        kpi("Learners", d.learners.total, D.learners), kpi("Active now", d.learners.activeNow, D.activeSessions, d.learners.activeNow ? "ok" : ""), kpi("Active, 7 days", d.learners.active7d, D.activeLearners7d),
        kpi("New, 30 days", d.learners.new30d, "Sessions created in the last 30 days."),
        kpi("Enrolments", d.enrolments.total, D.enrolments), kpi("Started learning", d.enrolments.started, D.started), kpi("Courses passed", d.enrolments.passed, D.coursesPassed),
        kpi("Attempts submitted", d.attempts.submitted, D.attemptsSubmitted), kpi("Pass rate", d.attempts.passRatePercent == null ? "—" : `${d.attempts.passRatePercent}%`, D.passRate),
        kpi("Certificates issued", d.certificates.valid, D.certificatesIssued), kpi("Certificates revoked", d.certificates.revoked, "Withdrawn by an admin; they fail public verification."),
        kpi("Contributions (live)", `${d.contributions.live.completed} · ${money(d.contributions.live.completedCents)}`, D.contributions)),
      h("div", { class: "lm-grid" },
        card("Learning storage", usageMeter(d.usage)),
        card("PayPal contributions", h("p", { class: "cc-muted", text: pp.enabled ? `Enabled in ${pp.env} mode.${pp.env === "sandbox" ? " Test mode: no real money moves." : ""}` : `Off. Missing: ${pp.missing.join(", ") || "nothing"}. Certificates and results never depend on this.` }),
          h("p", { class: "cc-muted", text: `Sandbox (test) confirmations: ${d.contributions.sandbox.completed} — never counted as income.` }))),
      card("Recent activity", table(["When", "Event", "Course", "Detail"], d.recentActivity.map((r) => h("tr", {}, h("td", { text: when(r.at) }), h("td", { text: r.kind.replace(/_/g, " ") }), h("td", { text: r.course || "" }), h("td", { text: r.detail || "" }))))),
      card("What these numbers mean", h("dl", { class: "lm-defs" }, Object.entries(D).map(([k, v]) => [h("dt", { text: k.replace(/([A-Z])/g, " $1").toLowerCase() }), h("dd", { text: v })])))
    ];
    if (feedback && ideas) blocks.splice(2, 0, card("Learner feedback & course ideas",
      h("div", { class: "cc-kpis" },
        kpi("Pending reviews", feedback.reviews.length, "Require moderation and explicit publication consent.", feedback.reviews.length ? "warn" : "ok"),
        kpi("New course ideas", ideas.requests.length, "Private suggestions for future course planning.")),
      h("div", { class: "lm-actions" },
        h("button", { class: "dash-btn dash-compact dash-btn-primary", type: "button", text: "Moderate reviews", onclick: () => go("reviews") }),
        h("button", { class: "dash-btn dash-compact", type: "button", text: "View course ideas", onclick: () => go("courseRequests") }))
    ));
    body.replaceChildren(...blocks);
  }

  async function courses() {
    const d = await api("courses");
    body.replaceChildren(...d.courses.map((c) => card(c.title,
      h("div", { class: "cc-kpis" }, kpi("Enrolments", c.enrolments, "Learners enrolled."), kpi("Started", c.learnersStarted, "Learners with at least one lesson done."), kpi("Finished lessons", c.lessonsFinished, "Assessment unlocked."),
        kpi("Passed", c.passed, "Passed the assessment."), kpi("Pass rate", c.passRatePercent == null ? "—" : `${c.passRatePercent}%`, `${c.attemptsPassed} of ${c.attemptsSubmitted} attempts.`), kpi("Avg written score", c.averageWrittenPercent == null ? "—" : `${c.averageWrittenPercent}%`, `Pass mark ${c.passMark}%.`),
        kpi("Completion rate", c.completionRatePercent == null ? "—" : `${c.completionRatePercent}%`, "Passed ÷ enrolled."), kpi("Certificates", c.certificates, "Valid, not revoked.")),
      c.biggestDropOff ? h("p", { class: "lm-note", text: `Biggest drop-off: ${c.biggestDropOff.module.toUpperCase()} — ${c.biggestDropOff.lostVsPreviousPercent}% fewer learners reached it than the module before.` }) : h("p", { class: "cc-muted", text: "No drop-off to report yet." }),
      h("h4", { text: "Drop-off by module (learners who completed at least one lesson in it)" }),
      table(["Module", "Learners reached", "", "Lost vs previous"], c.modules.map((m) => h("tr", {}, h("td", { text: m.module.toUpperCase() }), h("td", { text: m.learnersReached }), h("td", {}, bar(c.learnersStarted ? Math.round((m.learnersReached / c.learnersStarted) * 100) : 0)), h("td", { text: m.lostVsPreviousPercent == null ? "—" : `${m.lostVsPreviousPercent}%` })))),
      h("details", {}, h("summary", { text: "Lesson completions" }), table(["Lesson", "Completed by"], c.lessons.map((l) => h("tr", {}, h("td", { text: l.id }), h("td", { text: l.completed }))))))));
  }

  async function certificates() {
    const q = h("input", { type: "search", placeholder: "Search ID, name or course", "aria-label": "Search certificates" });
    const st = h("select", { "aria-label": "Status" }, h("option", { value: "", text: "All" }), h("option", { value: "valid", text: "Valid" }), h("option", { value: "revoked", text: "Revoked" }));
    const out = h("div"), detail = h("div");
    const load = async () => {
      const d = await api(`certificates?q=${encodeURIComponent(q.value)}&status=${st.value}`);
      out.replaceChildren(h("p", { class: "cc-muted", text: d.total + " certificate" + (d.total === 1 ? "" : "s") }), table(["ID", "Name", "Course", "Type", "Score", "Issued", "Status", "PDF / checks", ""], d.certificates.map((c) => h("tr", {},
        h("td", { text: c.certificate_id }), h("td", { text: c.learner_name }), h("td", { text: c.course_title }), h("td", { text: c.certificate_source === "premium" ? "Premium" : "Free" }), h("td", { text: c.score_percent + "%" + (c.practical_percent != null ? " / " + c.practical_percent + "%" : "") }), h("td", { text: when(c.issued_at) }),
        h("td", {}, h("span", { class: "lm-pill " + (c.revoked_at ? "bad" : "ok"), text: c.revoked_at ? "Revoked" : "Valid" })), h("td", { text: c.download_count + " / " + c.verify_count }),
        h("td", {}, h("button", { class: "dash-btn dash-compact", type: "button", text: "Verify", onclick: () => verify(c.certificate_id) }), " ", c.revoked_at
          ? h("button", { class: "dash-btn dash-compact", type: "button", text: "Restore", onclick: () => restore(c.certificate_id) })
          : h("button", { class: "dash-btn dash-compact lm-danger", type: "button", text: "Revoke", onclick: () => revoke(c.certificate_id) }))))));
    };
    const verify = async (id) => { let c; try { ({ certificate: c } = await api(`certificates/${encodeURIComponent(id)}`)); } catch (e) { detail.replaceChildren(h("p", { class: "lm-error", role: "alert", text: e.message })); return; } detail.replaceChildren(card(`Certificate ${c.certificate_id}`, h("dl", { class: "lm-defs" }, [["Status", c.status], ["Certificate type", c.certificate_source === "premium" ? "Premium" : "Free"], ["Awarded to", c.learner_name], ["Course", c.course_title], ["Written score", `${c.score_percent}% (pass ${c.pass_mark}%)`], ["Practical", c.practical_percent == null ? "n/a" : `${c.practical_percent}%`], ["Issued", when(c.issued_at)], ["Learner shows name publicly", c.public_details ? "Yes" : "No"], ["Revoked", c.revoked_at ? `${when(c.revoked_at)} — ${c.revoked_reason}` : "No"]].map(([k, v]) => [h("dt", { text: k }), h("dd", { text: v })])))); };
    const revoke = async (id) => { const reason = prompt("Revoke " + id + "? Give a reason (kept in the audit log):"); if (!reason) return; try { await api("certificates/" + encodeURIComponent(id) + "/revoke", { method: "POST", body: JSON.stringify({ reason }) }); await load(); } catch (e) { alert(e.message); } };
    const restore = async (id) => { const reason = prompt("Restore " + id + "? Give a reason (kept in the audit log):"); if (!reason) return; try { await api("certificates/" + encodeURIComponent(id) + "/restore", { method: "POST", body: JSON.stringify({ reason }) }); await load(); } catch (e) { alert(e.message); } };
    const f = h("form", { class: "lm-toolbar", onsubmit: (e) => { e.preventDefault(); load().catch((x) => out.replaceChildren(h("p", { class: "lm-error", text: x.message }))); } }, q, st, h("button", { class: "dash-btn dash-btn-primary", type: "submit", text: "Search" }));
    body.replaceChildren(card("Certificates", f, out), detail); await load();
  }

  async function learners() {
    const q = h("input", { type: "search", placeholder: "Search name, email or reference", "aria-label": "Search learners" });
    const out = h("div");
    const load = async () => {
      const d = await api(`learners?q=${encodeURIComponent(q.value)}`);
      out.replaceChildren(h("p", { class: "cc-muted", text: `Active now = private link used in the last ${d.activeWindowMinutes} minutes. Private-link tokens and recovery codes are never shown.` }),
        table(["Ref", "Name", "Email", "Country", "Joined", "Last active", "Enrol / attempts / certs", "State", ""], d.learners.map((l) => h("tr", {},
          h("td", { text: l.ref }), h("td", { text: l.name }), h("td", { text: l.email || "—" }), h("td", { text: l.country || "—" }), h("td", { text: when(l.created_at) }), h("td", { text: when(l.last_seen_at) }), h("td", { text: `${l.enrolments} / ${l.attempts} / ${l.certificates}` }),
          h("td", {}, h("span", { class: `lm-pill ${l.revoked_at ? "bad" : l.activeNow ? "ok" : ""}`, text: l.revoked_at ? "Revoked" : l.activeNow ? "Active now" : "Idle" })),
          h("td", {}, h("button", { class: `dash-btn dash-compact${l.revoked_at ? "" : " lm-danger"}`, type: "button", text: l.revoked_at ? "Restore" : "Revoke link", onclick: () => act(l) }))))));
    };
    const act = async (l) => {
      const body = {}; if (!l.revoked_at) { const r = prompt(`Revoke the private link for ${l.ref}? The learner will lose access until restored. Reason:`); if (!r) return; body.reason = r; }
      try { await api(`learners/${encodeURIComponent(l.ref)}/${l.revoked_at ? "restore" : "revoke"}`, { method: "POST", body: JSON.stringify(body) }); await load(); } catch (e) { alert(e.message); }
    };
    body.replaceChildren(card("Learner sessions", h("form", { class: "lm-toolbar", onsubmit: (e) => { e.preventDefault(); load(); } }, q, h("button", { class: "dash-btn dash-btn-primary", type: "submit", text: "Search" })), out)); await load();
  }

  async function reapplications() {
    const filter = h("select", { "aria-label": "Filter reapplication requests", onchange: () => load().catch((e) => out.replaceChildren(h("p", { class: "lm-error", text: e.message }))) },
      h("option", { value: "pending", text: "Pending review" }),
      h("option", { value: "approved", text: "Approved" }),
      h("option", { value: "declined", text: "Declined" }),
      h("option", { value: "all", text: "All requests" }));
    const out = h("div");
    const load = async () => {
      const d = await api(`reapplications?status=${encodeURIComponent(filter.value)}`);
      out.replaceChildren(
        h("p", { class: "cc-muted", text: "Requests are tied to the verified email and course, not to one private learner link. Approvals grant additional starts and are recorded in the audit log." }),
        table(["Requested", "Learner", "Verified email", "Course", "Reason", "Status", "Granted", "Decision"], d.requests.map((r) => h("tr", {},
          h("td", { text: when(r.requested_at) }),
          h("td", { text: r.learner_name ? `${r.learner_name} (${r.learner_ref})` : "Deleted session" }),
          h("td", { text: r.email_hint || "—" }),
          h("td", { text: r.course_slug }),
          h("td", { text: r.reason }),
          h("td", { text: r.status }),
          h("td", { text: r.granted_attempts || "—" }),
          h("td", {}, r.status === "pending"
            ? h("div", { class: "lm-actions" },
                h("button", { class: "dash-btn dash-compact", type: "button", text: "Approve", onclick: () => decide(r, "approve") }),
                h("button", { class: "dash-btn dash-compact lm-danger", type: "button", text: "Decline", onclick: () => decide(r, "decline") }))
            : r.review_note || "—")
        )))
      );
    };
    const decide = async (r, action) => {
      const reason = prompt(action === "approve" ? "Review reason (required and recorded in the audit log):" : "Reason for declining (required and recorded in the audit log):");
      if (!reason || reason.trim().length < 5) return;
      const body = { reason: reason.trim() };
      if (action === "approve") {
        const raw = prompt("How many extra assessment starts should be granted? Enter 1, 2 or 3.", "1");
        if (raw == null) return;
        body.extraAttempts = Number(raw);
      }
      try { await api(`reapplications/${encodeURIComponent(r.id)}/${action}`, { method: "POST", body: JSON.stringify(body) }); await load(); }
      catch (e) { alert(e.message); }
    };
    body.replaceChildren(card("Assessment reapplication requests", h("div", { class: "lm-toolbar" }, filter), out));
    await load();
  }


  async function refreshFeedbackBadges() {
    try {
      const [r, q] = await Promise.all([api("reviews?status=pending"), api("course-requests?status=new")]);
      const items = [["reviews", "Reviews & testimonials", r.reviews?.length || 0], ["courseRequests", "Course ideas", q.requests?.length || 0]];
      for (const [id, label, count] of items) {
        const tab = nav.querySelector(`[data-v="${id}"]`);
        if (!tab) continue;
        tab.hidden = false;
        tab.replaceChildren(document.createTextNode(label));
        if (count) tab.append(h("span", { class: "lm-pill warn", text: String(count) }));
      }
    } catch { for (const id of ["reviews", "courseRequests"]) { const tab = nav.querySelector(`[data-v="${id}"]`); if (tab) tab.hidden = true; } }
  }

  async function reviews() {
    const filter = h("select", { "aria-label": "Filter learner reviews", onchange: () => load().catch((e) => out.replaceChildren(h("p", { class: "lm-error", text: e.message }))) },
      h("option", { value: "pending", text: "Pending moderation" }),
      h("option", { value: "private", text: "Private feedback" }),
      h("option", { value: "approved", text: "Published" }),
      h("option", { value: "rejected", text: "Rejected" }),
      h("option", { value: "withdrawn", text: "Withdrawn" }),
      h("option", { value: "all", text: "All reviews" }));
    const out = h("div", { class: "lm-feedback-list" });
    const load = async () => {
      const d = await api(`reviews?status=${encodeURIComponent(filter.value)}`);
      out.replaceChildren(h("p", { class: "cc-muted", text: `${d.reviews.length} review record(s). Only approved reviews with explicit publication consent appear publicly. Course ideas are managed separately.` }),
        ...d.reviews.map((r) => h("article", { class: "cc-card lm-card lm-feedback-card" },
          h("div", { class: "cc-card-head" }, h("h3", { text: `${r.course_title} · ${"★".repeat(r.overall_rating)}${"☆".repeat(5-r.overall_rating)}` }), h("span", { class: `lm-pill ${r.status === "approved" ? "ok" : r.status === "pending" ? "warn" : ""}`, text: r.status })),
          h("p", { class: "cc-muted", text: `Learner reference: ${r.learner_ref} · Submitted ${when(r.created_at)}` }),
          h("blockquote", { class: "lm-review-quote" }, r.review_text),
          h("dl", { class: "lm-defs" },
            ...[["Course quality", r.course_quality_rating + "/5"], ["Learning experience", r.learning_experience_rating + "/5"], ["Practical usefulness", r.practical_usefulness_rating + "/5"], ["Display name", r.display_mode === "anonymous" ? "Boztik learner" : r.display_name || r.display_mode], ["Publication consent", r.publish_consent ? "Yes" : "No — private feedback only"], ["Achievement-sharing preference", r.achievement_consent ? "Yes" : "No"]].flatMap(([k,v]) => [h("dt", { text: k }), h("dd", { text: v })])),
          r.review_note ? h("p", { class: "cc-muted", text: `Moderation note: ${r.review_note}` }) : null,
          r.status === "pending" ? h("div", { class: "lm-actions" },
            r.publish_consent ? h("button", { class: "dash-btn dash-btn-primary", type: "button", text: "Approve & publish", onclick: () => decide(r, "approve") }) : h("span", { class: "cc-muted", text: "Not publishable without learner consent." }),
            h("button", { class: "dash-btn lm-danger", type: "button", text: "Reject", onclick: () => decide(r, "reject") })) : null
        )));
    };
    const decide = async (r, action) => {
      const note = prompt(action === "approve" ? "Optional moderation note:" : "Optional reason for rejection:");
      if (note === null) return;
      try { await api(`reviews/${encodeURIComponent(r.id)}/${action}`, { method: "POST", body: JSON.stringify({ note }) }); await load(); refreshFeedbackBadges(); }
      catch (e) { alert(e.message); }
    };
    body.replaceChildren(card("Reviews & testimonials", h("div", { class: "lm-toolbar" }, filter), out));
    await load();
  }

  async function courseRequests() {
    const filter = h("select", { "aria-label": "Filter course ideas", onchange: () => load().catch((e) => out.replaceChildren(h("p", { class: "lm-error", text: e.message }))) },
      h("option", { value: "new", text: "New ideas" }),
      h("option", { value: "considering", text: "Considering" }),
      h("option", { value: "planned", text: "Planned" }),
      h("option", { value: "declined", text: "Declined" }),
      h("option", { value: "all", text: "All ideas" }));
    const out = h("div", { class: "lm-feedback-list" });
    const load = async () => {
      const d = await api(`course-requests?status=${encodeURIComponent(filter.value)}`);
      out.replaceChildren(h("p", { class: "cc-muted", text: `${d.requests.length} course idea(s). These suggestions are private and are never shown in public reviews or testimonials.` }),
        ...d.requests.map((r) => h("article", { class: "cc-card lm-card lm-feedback-card" },
          h("div", { class: "cc-card-head" }, h("h3", { text: r.suggestion }), h("span", { class: `lm-pill ${r.status === "planned" ? "ok" : r.status === "new" ? "warn" : ""}`, text: r.status })),
          h("p", { class: "cc-muted", text: `${r.category || "No category"} · Submitted ${when(r.submitted_at)}` }),
          r.reason ? h("p", { text: r.reason }) : h("p", { class: "cc-muted", text: "No additional explanation supplied." }),
          r.admin_note ? h("p", { class: "cc-muted", text: `Admin note: ${r.admin_note}` }) : null,
          h("div", { class: "lm-actions" },
            h("button", { class: "dash-btn dash-compact", type: "button", text: "Considering", onclick: () => updateIdea(r, "considering") }),
            h("button", { class: "dash-btn dash-compact dash-btn-primary", type: "button", text: "Plan course", onclick: () => updateIdea(r, "planned") }),
            h("button", { class: "dash-btn dash-compact lm-danger", type: "button", text: "Decline", onclick: () => updateIdea(r, "declined") }))
        )));
    };
    const updateIdea = async (r, status) => {
      const note = prompt("Optional internal note for this course idea:", r.admin_note || "");
      if (note === null) return;
      try { await api(`course-requests/${encodeURIComponent(r.id)}/update`, { method: "POST", body: JSON.stringify({ status, note }) }); await load(); refreshFeedbackBadges(); }
      catch (e) { alert(e.message); }
    };
    body.replaceChildren(card("Course ideas (private)", h("div", { class: "lm-toolbar" }, filter), out));
    await load();
  }

  async function contributionsAndStorage() {
    const [u, c, a] = await Promise.all([api("usage?refresh=1"), api("contributions"), api("audit")]);
    body.replaceChildren(
      card("Learning storage", usageMeter(u.usage), table(["Table", "Rows", "Estimated size"], Object.entries(u.usage.tables).map(([t, v]) => h("tr", {}, h("td", { text: t }), h("td", { text: v.rows }), h("td", { text: bytes(v.bytes) }))))),
      card("Contributions", h("p", { class: "cc-muted", text: c.paypal.enabled ? `PayPal ${c.paypal.env} mode is on.` : `PayPal is off (missing: ${c.paypal.missing.join(", ")}).` }),
        table(["Created", "Course", "Amount", "Mode", "Status"], c.contributions.map((x) => h("tr", {}, h("td", { text: when(x.created_at) }), h("td", { text: x.course_slug || "" }), h("td", { text: money(x.amount_cents) }), h("td", { text: x.paypal_env === "live" ? "Live" : "Sandbox (test)" }), h("td", { text: x.status }))))),
      card("Audit log (latest 100)", table(["When", "Admin", "Action", "Target", "Detail"], a.entries.map((e) => h("tr", {}, h("td", { text: when(e.at) }), h("td", { text: e.actor }), h("td", { text: e.action }), h("td", { text: e.target || "" }), h("td", { text: e.detail || "" }))))));
  }

  // ---------------------------------------------------------------- Premium
  const PREMIUM_COURSES = [
    ["advanced-cybersecurity-ethical-hacking", "Advanced Cybersecurity and Ethical Hacking"],
    ["professional-digital-marketing-seo-social-media", "Professional Digital Marketing, SEO and Social Media"],
    ["practical-ai-business-automation", "Practical AI and Business Automation"],
  ];
  const STATUS_OPTIONS = ["", "pending", "approved", "completed", "failed", "review", "refunded", "partially_refunded"];
  const labelFor = (text) => h("label", { class: "lm-label", text });

  // Upload helper: content and PDFs are sent as raw bodies, so this does not go through api() (which sends JSON).
  async function upload(path, file, type) {
    const r = await fetch(`${config.apiBaseUrl}/api/admin/learning/${path}`, { method: "POST", headers: { ...authHeaders(), "Content-Type": type }, body: file });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(d.error || `Upload failed (${r.status})`); e.details = d.errors || []; throw e; }
    return d;
  }

  async function premiumView() {
    const [ov, inc, purchases, databaseReadiness, releaseReadiness, contentRows] = await Promise.all([
      api("premium/overview"),
      api("premium/inconsistencies"),
      api("premium/purchases"),
      api("premium/database-readiness").catch(() => null),
      api("premium/release-readiness").catch(() => null),
      Promise.all(PREMIUM_COURSES.map(([slug]) => api(`premium/content/${slug}`).then((d) => ({ slug, published: d.published })).catch(() => ({ slug, published: [], error: true })))),
    ]);
    const r = ov.revenue;
    const attention = ov.attention;
    const cfgNote = ov.config.enabled
      ? h("p", { class: "cc-muted", text: "Premium is on. PayPal is configured." })
      : h("p", { class: "lm-error", role: "status", text: `Premium is off. Missing: ${ov.config.missing.join(", ")}.` });

    const releaseState = releaseReadiness?.readiness || null;
    const blockerLabels = {
      premium_database_not_ready: "Premium database migrations or schema are incomplete.",
      premium_workbook_storage_not_ready: "Private workbook storage policy is not ready.",
      premium_content_storage_not_ready: "Private course-content storage policy is not ready.",
      premium_payments_not_enabled: "Premium payment configuration is not enabled in this Worker.",
      premium_publication_inventory_unavailable: "Published asset inventory could not be read.",
    };
    const releaseOutput = h("div", { "aria-live": "polite" });
    const renderReleaseReadiness = (state) => {
      if (!state) {
        releaseOutput.replaceChildren(h("p", { class: "lm-error", role: "alert", text: "Aggregated release readiness could not be retrieved. Treat Premium as blocked until the check succeeds." }));
        return;
      }
      const blockers = state.blockers || [];
      const courseRows = (state.publication?.courses || []).map((course) => {
        const assets = course.assets || {};
        const assetSummary = ["course", "exam", "workbook"].map((kind) => {
          const asset = assets[kind];
          return `${kind}: ${asset?.published && asset?.metadataValid ? "ready" : "missing / invalid"}`;
        }).join(" · ");
        return h("tr", {},
          h("th", { scope: "row", text: course.title || course.slug }),
          h("td", { text: course.purchasable ? "Yes" : "No" }),
          h("td", { text: assetSummary }),
          h("td", {}, h("span", { class: `lm-pill ${course.checkoutReady ? "ok" : "bad"}`, text: course.checkoutReady ? "Technical checks passed" : "Blocked" }))
        );
      });
      const payment = state.payments || {};
      const launch = state.launchApproval || { status: "unavailable", authorized: false, gates: [], note: "Launch approval evidence register is unavailable. Treat launch as blocked." };
      const gateLabels = {
        legal_privacy_review: "Legal and privacy review",
        human_accessibility_review: "Human accessibility review",
        learner_pilot: "Learner pilot and assessment-quality review",
        content_owner_approval: "Exact-version content-owner approval",
        isolated_restore_rehearsal: "Isolated D1 restore and recovery rehearsal",
        paypal_sandbox_acceptance: "PayPal Sandbox acceptance",
        live_payment_and_release_approval: "Live payment and release authorization",
        independent_cybersecurity_sme_review: "Independent cybersecurity SME review"
      };
      const gateRows = (launch.gates || []).map((gate) => {
        const status = gate.status || "unknown";
        const statusLabel = status === "waived_by_owner" ? "Waived by owner" :
          status === "not_authorized" ? "Not authorized" :
          status === "partial" ? "Partial evidence" :
          status === "pending" ? "Pending evidence" : status.replace(/_/g, " ");
        return h("tr", {},
          h("td", { text: gateLabels[gate.id] || gate.id }),
          h("td", {}, h("span", { class: `lm-pill ${status === "waived_by_owner" ? "warn" : "bad"}`, text: statusLabel })),
          h("td", { text: gate.requiredEvidence || "Evidence requirement not supplied." })
        );
      });
      releaseOutput.replaceChildren(
        h("p", { class: "lm-error", role: "status", text: launch.authorized === true
          ? "Launch approval explicitly authorized."
          : "LAUNCH BLOCKED — technical readiness is not launch authorization. Outstanding external evidence and approvals remain." }),
        gateRows.length ? table(["Launch gate", "Status", "Required evidence"], gateRows) : h("p", { class: "lm-error", text: "Launch gate register unavailable. Treat launch as blocked." }),
        h("p", { class: "cc-muted", text: launch.note || "This evidence register is read-only and cannot authorize release." }),

        h("p", { class: state.ready ? "lm-note" : "lm-error", role: "status", text: state.ready
          ? "Technical preflight passed at this point in time. This is not launch approval."
          : `Blocked: ${blockers.length} technical blocker(s) identified. Resolve these before any release decision.` }),
        blockers.length ? h("ul", {}, blockers.map((code) => h("li", { text: blockerLabels[code] || (code.startsWith("premium_course_assets_incomplete:") ? `Required learner assets are incomplete for ${code.split(":")[1]}.` : code.replace(/_/g, " ")) }))) : h("p", { class: "cc-muted", text: "No technical blockers were reported." }),
        courseRows.length ? table(["Course", "Purchasable", "Required assets", "Technical status"], courseRows) : h("p", { class: "cc-muted", text: "Publication inventory was not checked." }),
        h("p", { class: "cc-muted", text: `PayPal environment: ${payment.environment || "unknown"} · Premium switch: ${payment.enabled ? "enabled" : "disabled"} · Live payments authorised: no.` }),
        h("p", { class: "cc-muted", text: `Checked: ${state.checkedAt ? new Date(state.checkedAt).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short" }) : "unknown"}. This read-only check does not publish assets, apply migrations, grant access, change feature flags or contact PayPal.` })
      );
    };
    renderReleaseReadiness(releaseState);
    const releaseReadinessCard = card("Aggregated Premium launch preflight",
      h("p", { class: "cc-muted", text: "One point-in-time check of D1 schema, both private storage policies, Premium payment configuration and all configured course, exam and workbook publication metadata." }),
      h("div", { class: "lm-toolbar" }, h("button", { type: "button", class: "dash-btn dash-btn-primary", text: "Re-check all launch prerequisites", onclick: async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        releaseOutput.replaceChildren(h("p", { class: "cc-muted", text: "Checking database, storage, configuration and publication metadata. No settings or learner records will be changed." }));
        try {
          const result = await api("premium/release-readiness");
          renderReleaseReadiness(result.readiness);
        } catch (e) {
          releaseOutput.replaceChildren(h("p", { class: "lm-error", role: "alert", text: e.message }));
        } finally { button.disabled = false; }
      } })),
      releaseOutput,
      h("p", { class: "cc-muted", text: "A green technical result is not permission to launch. Legal/privacy review, learner pilot, exact-version owner approval, Sandbox acceptance evidence, recovery rehearsal and explicit live-payment/release approval remain separate gates. The owner waived the formal human accessibility review for this candidate; the PDF remains untagged and automated HTML checks are not human accessibility approval." })
    );

    const kpis = h("div", { class: "cc-kpis" },
      kpi("Gross captured", money(r.grossCents), "Every captured payment, including ones whose activation needs attention."),
      kpi("Refunded", money(r.refundedCents), "Money returned to buyers."),
      kpi("Reversed", money(r.reversedCents || 0), "Captured payments taken back by PayPal or the payment provider."),
      kpi("Net (gross − refunds − reversals)", money(r.netCents), "Before PayPal fees. Fees are shown separately."),
      kpi("PayPal fees (reported)", money(r.paypalFeesCents), "Only fees PayPal reported for captures."),
      kpi("Paid orders", String(r.paidOrders), "Captured orders, including those later refunded or reversed."),
      kpi("Needs attention", String(attention.paidNotActive + attention.inReview), `${attention.paidNotActive} paid but not active · ${attention.inReview} in review`, attention.paidNotActive + attention.inReview ? "bad" : ""));

    // Inconsistencies: money and access that disagree. Read these before anything else.
    const incCard = card("Inconsistencies",
      h("p", { class: "cc-muted", text: "Paid but access not active, and active access with no matching entitlement. Use Re-check with PayPal first; grant or restore only with a justification." }),
      inc.paidNotActive.length
        ? table(["Reference", "Course", "Status", "Access", "Error"], inc.paidNotActive.map((x) => h("tr", {}, h("td", { text: x.reference }), h("td", { text: x.course_slug }), h("td", { text: x.status }), h("td", { text: x.activation_status }), h("td", { text: x.activation_error || "" }))))
        : h("p", { text: "No paid-but-inactive purchases." }),
      inc.activeWithoutAccess.length ? table(["Reference", "Course", "Status", "Access"], inc.activeWithoutAccess.map((x) => h("tr", {}, h("td", { text: x.reference }), h("td", { text: x.course_slug }), h("td", { text: x.status }), h("td", { text: x.activation_status })))) : null);

    // Purchases: search by reference, PayPal order id or learner reference; click a row to see its history.
    const detail = h("div", { "aria-live": "polite" });
    const out = h("div");
    const q = h("input", { type: "search", name: "q", placeholder: "Reference, PayPal order, learner name or LN- code", maxlength: "80", "aria-label": "Search purchases" });
    const st = h("select", { name: "status", "aria-label": "Filter by status" }, STATUS_OPTIONS.map((s) => h("option", { value: s, text: s || "All statuses" })));
    async function loadPurchases() {
      const qs = new URLSearchParams({ q: q.value.trim(), status: st.value });
      const d = await api(`premium/purchases?${qs}`);
      out.replaceChildren(table(["Reference", "Course", "Status", "Access", "Amount", "Refunded", "Reversed", "Learner", "Created"], d.purchases.map((p) => h("tr", { class: "lm-row-link" },
        h("td", {}, h("button", { type: "button", class: "dash-btn", text: p.reference, onclick: () => showPurchase(p.reference) })),
        h("td", { text: p.course_slug }), h("td", { text: p.status }), h("td", { text: p.activation_status }), h("td", { text: money(p.amount_cents) }),
        h("td", { text: money(p.refunded_cents || 0) }), h("td", { text: money(p.reversed_cents || 0) }), h("td", { text: p.learner_name ? `${p.learner_name} · ${p.learner_ref || "—"}` : p.learner_ref || "Unlinked" }), h("td", { text: when(p.created_at) })))) );
    }
    function flash(message, isError) { detail.prepend(h("p", { role: "status", class: isError ? "lm-error" : "cc-muted", text: message })); }
    async function showPurchase(ref, notice) {
      detail.replaceChildren(h("p", { class: "cc-muted", text: "Loading…" }));
      try {
        const d = await api(`premium/purchases/${encodeURIComponent(ref)}`);
        const p = d.purchase;
        const recheck = h("button", { type: "button", class: "dash-btn", text: "Re-check with PayPal", onclick: async () => {
          recheck.disabled = true;
          try { const x = await api(`premium/purchases/${encodeURIComponent(ref)}/reconcile`, { method: "POST" }); await showPurchase(ref, `Re-checked with PayPal: ${x.status}, access ${x.activationStatus}.`); }
          catch (e) { recheck.disabled = false; flash(e.message, true); }
        } });
        detail.replaceChildren(card(`Purchase ${ref}`,
          table(["Field", "Value"], [
            ["Course", p.courseSlug], ["Status", p.status], ["Access", p.activationStatus], ["Note", p.note || "—"],
            ["Amount", `${money(p.amountCents)} ${p.currency}`], ["Refunded", money(p.refundedCents || 0)], ["Reversed", money(p.reversedCents || 0)], ["PayPal fee", p.paypalFeeCents == null ? "—" : money(p.paypalFeeCents)],
            ["PayPal environment", p.paypalEnv], ["PayPal order", p.paypalOrderId || "—"], ["PayPal capture", p.paypalCaptureId || "—"],
            ["Learner name", d.learnerName || "Unavailable (learner deleted)"], ["Learner code", d.learnerRef || "Unlinked (learner deleted)"], ["Created", when(p.createdAt)], ["Completed", when(p.completedAt)], ["Access granted", when(p.activatedAt)],
            ["Last checked", when(p.lastCheckedAt)], ["Reversed at", when(p.reversedAt)], ["Activation error", p.activationError || "—"],
          ].map(([k, v]) => h("tr", {}, h("th", { scope: "row", text: k }), h("td", { text: String(v) })))),
          h("p", {}, recheck),
          h("h4", { text: "History" }),
          table(["When", "Actor", "Action", "Reason"], d.events.map((e) => h("tr", {}, h("td", { text: when(e.at) }), h("td", { text: e.actor }), h("td", { text: e.action }), h("td", { text: e.reason || "" }))))));
        if (notice) flash(notice);
      } catch (e) { detail.replaceChildren(h("p", { class: "lm-error", role: "alert", text: e.message })); }
    }
    const search = h("form", { class: "lm-toolbar", onsubmit: (e) => { e.preventDefault(); loadPurchases().catch((x) => out.replaceChildren(h("p", { class: "lm-error", text: x.message }))); } },
      q, st, h("button", { class: "dash-btn dash-btn-primary", type: "submit", text: "Search" }));
    loadPurchases().catch((e) => out.replaceChildren(h("p", { class: "lm-error", text: e.message })));

    // Access: grant, revoke or restore. Every action needs a justification and is written to the audit log.
    const learnerRef = h("input", { type: "text", name: "learnerRef", required: "", pattern: "LN-[A-Za-z0-9-]{4,20}", placeholder: "LN-XXXXXXXX", "aria-label": "Learner reference" });
    const course = h("select", { name: "courseSlug", "aria-label": "Course" }, PREMIUM_COURSES.map(([slug, title]) => h("option", { value: slug, text: title })));
    const action = h("select", { name: "action", "aria-label": "Action" }, [["grant", "Grant access"], ["revoke", "Revoke access"], ["restore", "Restore access (after an admin revoke)"]].map(([v, t]) => h("option", { value: v, text: t })));
    const reason = h("textarea", { name: "reason", required: "", minlength: "10", maxlength: "300", rows: "3", placeholder: "Why? For example: support case 123, or chargeback closed in our favour.", "aria-label": "Justification" });
    const accessMsg = h("p", { role: "status", "aria-live": "polite" });
    const accessForm = h("form", { class: "lm-toolbar", style: "flex-direction:column;align-items:stretch", onsubmit: async (e) => {
      e.preventDefault();
      if (reason.value.trim().length < 10) { accessMsg.className = "lm-error"; accessMsg.textContent = "Write a justification of at least 10 characters."; return; }
      if (!confirm(`${action.options[action.selectedIndex].text} for ${learnerRef.value} on ${course.value}? This is written to the audit log.`)) return;
      accessMsg.className = ""; accessMsg.textContent = "Saving…";
      try {
        await api(`premium/entitlements/${action.value}`, { method: "POST", body: JSON.stringify({ learnerRef: learnerRef.value.trim(), courseSlug: course.value, reason: reason.value.trim() }) });
        accessMsg.textContent = "Done. The change is in the audit log."; reason.value = "";
      } catch (x) { accessMsg.className = "lm-error"; accessMsg.textContent = x.message; }
    } },
      h("div", { class: "lm-toolbar" }, h("label", { class: "lm-label" }, "Learner ", learnerRef), h("label", { class: "lm-label" }, "Course ", course), h("label", { class: "lm-label" }, "Action ", action)),
      h("div", {}, labelFor("Justification"), reason),
      h("div", { class: "lm-toolbar" }, h("button", { class: "dash-btn dash-btn-primary", type: "submit", text: "Apply" })),
      accessMsg);

    // Supabase storage operations are explicit, reasoned and audited. Inventory is read-only.
    const readinessOutput = h("div", { "aria-live": "polite" });
    const readinessButton = h("button", { type: "button", class: "dash-btn", text: "Check Supabase setup", onclick: async () => {
      readinessButton.disabled = true;
      readinessOutput.replaceChildren(h("p", { class: "cc-muted", text: "Checking Worker configuration and the dedicated bucket… no files or settings will be changed." }));
      try {
        const [d, content] = await Promise.all([api("premium/storage-readiness"), api("premium/content-storage-readiness")]);
        const state = d.readiness || {};
        const contentState = content.readiness || {};
        const labels = {
          ready: "Ready — the dedicated bucket passed the private PDF-only configuration checks.",
          not_configured: "Not configured — the required Worker Supabase secrets are missing.",
          invalid_configuration: "Invalid configuration — check the Supabase project URL and Worker secret configuration.",
          bucket_unavailable: "Bucket unavailable — the private premium-workbooks bucket could not be verified.",
          bucket_invalid: "Bucket policy invalid — expected a private PDF-only bucket that allows at least 10 MiB; the Worker enforces a 10 MiB upload cap."
        };
        const contentLabels = {
          ready: "Ready — the course/exam bucket is private, JSON-only and limited to 3 MiB.",
          not_configured: "Not configured — the Worker Supabase secrets are missing.",
          invalid_configuration: "Invalid configuration — check the Supabase project URL and Worker secret configuration.",
          bucket_unavailable: "Bucket unavailable — the private premium-course-content bucket could not be verified.",
          bucket_invalid: "Bucket policy invalid — expected a private 3 MiB JSON-only bucket."
        };
        const good = state.status === "ready";
        const contentGood = contentState.status === "ready";
        readinessOutput.replaceChildren(
          h("p", { class: good ? "lm-note" : "lm-error", role: "status", text: `Workbook bucket: ${labels[state.status] || "Readiness could not be determined."}` }),
          h("p", { class: contentGood ? "lm-note" : "lm-error", role: "status", text: `Course/exam bucket: ${contentLabels[contentState.status] || "Readiness could not be determined."}` }),
          h("p", { class: "cc-muted", text: `Buckets: ${state.bucket || "premium-workbooks"} · ${contentState.bucket || "premium-course-content"} · Worker configuration present: ${state.configured && contentState.configured ? "yes" : "no"}` }),
          h("p", { class: "cc-muted", text: good && contentGood ? "Both private buckets passed point-in-time configuration checks. Each upload still requires a verified read-back before its D1 publication pointer changes." : "No bucket, workbook, secret, or publication pointer was changed by these read-only checks." })
        );
      } catch (e) {
        readinessOutput.replaceChildren(h("p", { class: "lm-error", role: "alert", text: e.message }));
      } finally { readinessButton.disabled = false; }
    } });
    const inventoryReason = h("textarea", { rows: "2", minlength: "10", maxlength: "300", placeholder: "Reason for this inventory review (10–300 characters)", "aria-label": "Supabase inventory audit reason" });
    const inventoryOutput = h("div", { "aria-live": "polite" });
    const inventoryButton = h("button", { type: "button", class: "dash-btn", text: "Run read-only inventory", onclick: async () => {
      const reasonText = inventoryReason.value.trim();
      if (reasonText.length < 10 || reasonText.length > 300) { inventoryOutput.replaceChildren(h("p", { class: "lm-error", text: "Enter an audit reason between 10 and 300 characters." })); return; }
      if (!confirm("List aged, unreferenced Premium workbook objects in the private Supabase bucket? This does not delete or change any files.")) return;
      inventoryButton.disabled = true;
      inventoryOutput.replaceChildren(h("p", { class: "cc-muted", text: "Scanning Supabase… no objects will be changed." }));
      try {
        const d = await api("premium/content/supabase-orphans", { method: "POST", body: JSON.stringify({ graceDays: 7, limit: 50, reason: reasonText }) });
        const inv = d.inventory;
        const rows = (inv.candidates || []).map((x) => h("tr", {}, h("td", { text: x.key }), h("td", { text: x.sizeBytes == null ? "Unknown" : bytes(x.sizeBytes) }), h("td", { text: x.ageDays == null ? "Unknown" : `${x.ageDays} days` })));
        inventoryOutput.replaceChildren(
          h("p", { class: "cc-muted", text: `Completed read-only scan: ${inv.scannedObjects} objects across ${inv.pages} pages. ${inv.candidateCount} aged unreferenced candidate(s); ${inv.unknownAgeCount} unknown-age object(s); ${inv.unknownSizeCount} unknown-size object(s). No files were deleted.` }),
          table(["Object key", "Size", "Age"], rows),
          h("p", { class: "lm-note", text: "Candidates are review-only. This screen provides no delete action; verify every object and current publication pointer independently before any future cleanup." })
        );
      } catch (e) { inventoryOutput.replaceChildren(h("p", { class: "lm-error", role: "alert", text: e.message })); }
      finally { inventoryButton.disabled = false; }
    } });

    // Content: publish validated course JSON, exam bank and workbook PDF. The server validates and rejects with reasons.
    const contentCards = contentRows.map(({ slug, published, error }) => {
      const title = PREMIUM_COURSES.find(([s]) => s === slug)?.[1] || slug;
      const have = Object.fromEntries((published || []).map((x) => [x.kind, x]));
      const kinds = ["course", "exam", "workbook"].map((k) => have[k] ? `${k} v${have[k].version} (${bytes(have[k].bytes)}) · ${(have[k].provider || "r2").toUpperCase()}` : `${k}: not published`).join(" · ");
      const file = h("input", { type: "file", accept: ".json,.pdf,application/json,application/pdf", "aria-label": `File for ${title}` });
      const kindSel = h("select", { "aria-label": "Content type" }, [["course", "Course JSON"], ["exam", "Exam bank JSON"], ["workbook", "Workbook PDF"]].map(([v, t]) => h("option", { value: v, text: t })));
      const msg = h("p", { role: "status" });
      const send = h("button", { type: "button", class: "dash-btn", text: "Publish file", onclick: async () => {
        const f = file.files?.[0];
        if (!f) { msg.className = "lm-error"; msg.textContent = "Choose a file first."; return; }
        if (!confirm(`Publish ${f.name} as ${kindSel.value} for ${title}? Learners will see it immediately.`)) return;
        msg.className = ""; msg.textContent = "Checking and uploading…";
        try {
          const isPdf = kindSel.value === "workbook";
          await upload(`premium/content/${slug}/${kindSel.value}`, f, isPdf ? "application/pdf" : "application/json");
          msg.textContent = "Published. The previous version stays in the audit history.";
        } catch (x) {
          msg.className = "lm-error";
          msg.textContent = x.message;
          if (x.details?.length) msg.append(h("ul", {}, x.details.slice(0, 20).map((d) => h("li", { text: d }))));
        }
      } });
      const workbook = have.workbook;
      const storageReason = h("textarea", { rows: "2", minlength: "10", maxlength: "300", placeholder: "Reason for storage change (10–300 characters)", "aria-label": `Storage change reason for ${title}` });
      const storageMsg = h("p", { role: "status", "aria-live": "polite" });
      const storageActions = [];
      for (const kind of ["course", "exam"]) {
        const asset = have[kind];
        if (asset?.provider === "supabase") {
          const restoreContentButton = h("button", { type: "button", class: "dash-btn", text: `Restore ${kind} JSON to R2`, onclick: async () => {
            const reasonText = storageReason.value.trim();
            if (reasonText.length < 10 || reasonText.length > 300) { storageMsg.className = "lm-error"; storageMsg.textContent = "Enter an audit reason between 10 and 300 characters."; return; }
            if (!confirm(`Verify the retained R2 ${kind} copy and switch ${title} ${kind} content back to R2? The Supabase copy will be retained.`)) return;
            restoreContentButton.disabled = true;
            storageMsg.className = ""; storageMsg.textContent = `Verifying the retained R2 ${kind} copy…`;
            try {
              const d = await api(`premium/content/${slug}/restore-r2`, { method: "POST", body: JSON.stringify({ kind, reason: reasonText }) });
              storageMsg.textContent = `Rollback verified. Active ${kind} provider: ${d.rollback.provider}. Supabase copy retained. Refreshing status…`;
              await premiumView();
            } catch (e) { storageMsg.className = "lm-error"; storageMsg.textContent = e.message; restoreContentButton.disabled = false; }
          } });
          storageActions.push(restoreContentButton);
        }
      }
      if (workbook) {
        const provider = workbook.provider || "r2";
        storageActions.push(h("p", { class: "cc-muted", text: `Workbook storage: ${provider.toUpperCase()}. ${provider === "supabase" ? "The retained R2 copy is available for audited rollback." : "The published workbook is still served from R2."}` }));
        if (provider === "r2") {
          const migrateButton = h("button", { type: "button", class: "dash-btn", text: "Verify and migrate workbook to Supabase", onclick: async () => {
            const reasonText = storageReason.value.trim();
            if (reasonText.length < 10 || reasonText.length > 300) { storageMsg.className = "lm-error"; storageMsg.textContent = "Enter an audit reason between 10 and 300 characters."; return; }
            if (!confirm(`Copy and verify the published workbook for ${title} in the private Supabase bucket, then switch its active pointer? The R2 copy will be retained.`)) return;
            migrateButton.disabled = true;
            storageMsg.className = ""; storageMsg.textContent = "Uploading and verifying a separate read-back…";
            try {
              const d = await api(`premium/content/${slug}/migrate-workbook`, { method: "POST", body: JSON.stringify({ reason: reasonText }) });
              storageMsg.textContent = `Migration verified. Active provider: ${d.migration.provider}. R2 rollback copy retained. Refreshing status…`;
              await premiumView();
            } catch (e) { storageMsg.className = "lm-error"; storageMsg.textContent = e.message; migrateButton.disabled = false; }
          } });
          storageActions.push(migrateButton);
        } else if (provider === "supabase") {
          const restoreButton = h("button", { type: "button", class: "dash-btn", text: "Restore active workbook to R2", onclick: async () => {
            const reasonText = storageReason.value.trim();
            if (reasonText.length < 10 || reasonText.length > 300) { storageMsg.className = "lm-error"; storageMsg.textContent = "Enter an audit reason between 10 and 300 characters."; return; }
            if (!confirm(`Verify the retained R2 workbook and switch ${title} back to R2? The Supabase copy will be retained.`)) return;
            restoreButton.disabled = true;
            storageMsg.className = ""; storageMsg.textContent = "Verifying the retained R2 copy…";
            try {
              const d = await api(`premium/content/${slug}/restore-r2`, { method: "POST", body: JSON.stringify({ reason: reasonText }) });
              storageMsg.textContent = `Rollback verified. Active provider: ${d.rollback.provider}. Supabase copy retained. Refreshing status…`;
              await premiumView();
            } catch (e) { storageMsg.className = "lm-error"; storageMsg.textContent = e.message; restoreButton.disabled = false; }
          } });
          storageActions.push(restoreButton);
        }
      }
      if (storageActions.length) storageActions.push(storageReason, storageMsg);
      return card(title, h("p", { class: error ? "lm-error" : "cc-muted", text: error ? "Could not read publication status." : kinds }),
        h("div", { class: "lm-toolbar" }, kindSel, file, send), msg, ...storageActions);
    });

    const dbReadiness = databaseReadiness?.readiness || null;
    const dbStatusText = !dbReadiness
      ? "Database readiness could not be retrieved. Treat the Premium database as not ready until the check succeeds."
      : dbReadiness.status === "ready"
        ? "Ready — all required Premium migration records and critical database tables/columns are present."
        : dbReadiness.status === "blocked"
          ? "Blocked — one or more required Premium migrations or database schema elements are missing."
          : "Unavailable — migration tracking or schema inspection failed. This check fails closed; do not enable checkout.";
    const dbDetails = dbReadiness ? [
      h("p", { class: "cc-muted", text: `Migration records: ${dbReadiness.appliedMigrationCount} of ${dbReadiness.expectedMigrationCount} required.` }),
      dbReadiness.missingMigrations?.length
        ? h("p", { class: "lm-error", text: "Missing migration records: " + dbReadiness.missingMigrations.join(", ") })
        : null,
      dbReadiness.missingTables?.length
        ? h("p", { class: "lm-error", text: "Missing tables: " + dbReadiness.missingTables.join(", ") })
        : null,
      ...(dbReadiness.missingColumns || []).map((row) =>
        h("p", { class: "lm-error", text: `Missing columns in ${row.table}: ${row.columns.join(", ")}` })
      ),
    ] : [];
    const databaseReadinessCard = card("Production Premium database readiness",
      h("p", { class: dbReadiness?.ready ? "lm-note" : "lm-error", role: "status", text: dbStatusText }),
      ...dbDetails,
      h("p", { class: "cc-muted", text: "Read-only check of the production D1 migration ledger and actual schema. It never applies migrations, changes learner data, or modifies production settings. A green result is a schema preflight only, not permission to publish or open checkout." }),
      h("div", { class: "lm-toolbar" }, h("button", { type: "button", class: "dash-btn", text: "Re-check database readiness", onclick: async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
          const d = await api("premium/database-readiness");
          const state = d.readiness;
          const status = state.status === "ready" ? "Ready" : state.status === "blocked" ? "Blocked" : "Unavailable";
          alert(`${status}: ${state.appliedMigrationCount}/${state.expectedMigrationCount} migration records present. Refresh the Premium tab to view full details.`);
          await premiumView();
        } catch (e) { alert(e.message); }
        finally { button.disabled = false; }
      } }))
    );

    const storageInventoryCard = card("Supabase workbook storage",
      h("p", { class: "cc-muted", text: "Check the dedicated private bucket configuration before any migration. Workbook migration and rollback remain separate, audited actions; inventory is read-only." }),
      h("div", { class: "lm-toolbar" }, readinessButton),
      readinessOutput,
      inventoryReason,
      h("div", { class: "lm-toolbar" }, inventoryButton),
      inventoryOutput);

    body.replaceChildren(
      card("Premium overview", cfgNote, kpis, h("p", { class: "cc-muted", text: r.note })),
      releaseReadinessCard,
      incCard,
      databaseReadinessCard,
      storageInventoryCard,
      card("Purchases", search, out, detail),
      card("Access (grant, revoke, restore)", h("p", { class: "cc-muted", text: "Grant gives access to a learner who has none. Revoke removes access an admin granted or a purchase gave. Restore undoes only an admin revoke. Refund-based removals are decided by PayPal, not by hand." }), accessForm),
      ...contentCards,
    );
  }
}
