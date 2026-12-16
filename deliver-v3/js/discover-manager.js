// Command Centre → Discover 2.0. Uses the existing admin session (Bearer token from Worker login).
// All remote data is rendered safely via textContent, never innerHTML.
import { config } from "./config.js";
import { authHeaders, onAuthChange } from "./auth.js";

const root = document.getElementById("discover-root");
if (root) init();

function init() {
  const CATEGORIES = [
    ["free-games", "Free Games"],
    ["software-deals", "Software Deals"],
    ["game-deals", "Game Deals"],
    ["useful-software", "Useful Software"],
    ["free-finds", "Free Finds"],
    ["tech-news", "Tech News"],
  ];
  const TYPES = [
    ["free_to_keep", "Free to keep"],
    ["free_to_play", "Free to play"],
    ["free_software", "Free software"],
    ["freemium", "Freemium"],
    ["free_trial", "Free trial"],
    ["discount", "Discount"],
    ["free_resource", "Free resource"],
    ["news", "News"],
  ];
  const VERIFICATION_LABELS = {
    verified_publisher: "Verified publisher",
    verified_open_source: "Verified open-source",
    unverified_repo: "Unverified GitHub repo",
    needs_review: "Needs review",
    unverified: "Unverified",
  };
  const SUMMARY_BASIS = {
    article_extract: "Article extract",
    rss_metadata: "RSS metadata",
    editorial: "Editor-written",
    store_verified: "Official store facts",
    software_metadata: "Software metadata",
  };
  const label = (list, v) => (list.find((x) => x[0] === v) || [v, v])[1];

  const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : String(v));
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  };

  const when = (u) => (u ? new Date(u * 1000).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short" }) : "—");
  const money = (minor, cur) => (minor == null ? "—" : `${cur || ""} ${(minor / 100).toFixed(2)}`.trim());
  const bytes = (n) => (n == null ? "—" : n >= 1073741824 ? `${(n / 1073741824).toFixed(2)} GB` : `${(n / 1048576).toFixed(1)} MB`);
  const httpsOnly = (u) => (typeof u === "string" && u.startsWith("https://") ? u : null);

  async function api(path, options = {}) {
    const r = await fetch(`${config.apiBaseUrl}/api/admin/discover/${path}`, {
      ...options,
      headers: { ...authHeaders(), ...(options.body ? { "Content-Type": "application/json" } : {}) },
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(r.status === 404 && path === "overview" ? "The Discover API is not deployed yet." : d.message || d.error || `Request failed (${r.status})`);
    return d;
  }
  const send = (path, method, body) => api(path, { method, body: JSON.stringify(body) });

  const kpi = (name, value, note) =>
    h("article", { class: "cc-kpi" }, h("header", { text: name }), h("strong", { class: "cc-kpi-val", text: value ?? "—" }), note ? h("p", { class: "dm-note", text: note }) : null);
  const card = (title, ...kids) =>
    h("article", { class: "cc-card dm-card" }, h("div", { class: "cc-card-head" }, h("h3", { text: title })), ...kids);
  const table = (heads, rows) =>
    h("div", { class: "dm-tablewrap" },
      h("table", { class: "dm-table" },
        h("thead", {}, h("tr", {}, heads.map((x) => h("th", { scope: "col", text: x })))),
        h("tbody", {}, rows.length ? rows : h("tr", {}, h("td", { colspan: heads.length, class: "cc-muted", text: "Nothing to show yet." })))));
  const row = (cells) => h("tr", {}, cells.map((c) => h("td", {}, c)));
  const button = (text, onclick, extra = "") => {
    const el = h("button", { type: "button", class: `dash-btn dash-compact ${extra}`, text });
    el.addEventListener("click", (event) => {
      event.preventDefault();
      if (!el.disabled && typeof onclick === "function") onclick(event);
    });
    return el;
  };
  const subtab = (text, active, onclick) => button(text, onclick, `dm-subtab${active ? " is-active" : ""}`);

  const views = { overview, news, games, software, add, analytics };
  const nav = h("div", { class: "dm-nav", role: "group", "aria-label": "Discover sections" });
  const status = h("p", { class: "dm-status", role: "status", "aria-live": "polite" });
  const body = h("div", { class: "dm-body" });

  let active = "overview";
  let signedIn = false;
  let run = 0;
  let newsStreamFilter = "all";
  let gameFilter = "pending";
  let gameSearch = "";
  let softFilter = "pending";
  let softSearch = "";
  let showAllSources = false;

  [
    ["overview", "Publishing Overview"],
    ["news", "Automated News"],
    ["games", "Free Games"],
    ["software", "Software Discoveries"],
    ["add", "+ Add Manually"],
    ["analytics", "Analytics"],
  ].forEach(([id, text]) =>
    nav.append(h("button", { type: "button", class: "dash-btn dm-tab", "data-v": id, text, onclick: () => { status.textContent = ""; go(id); } })),
  );
  root.replaceChildren(nav, status, body);

  const say = (message, bad) => {
    status.textContent = message;
    status.classList.toggle("dm-error", !!bad);
  };

  const globalBadge = document.getElementById("discover-tab-unread");
  async function updateNewListingBadge() {
    if (!signedIn || !globalBadge) return;
    try {
      const data = await api("overview");
      const count = Math.max(0, Number(data.counts?.pending || 0));
      globalBadge.textContent = count > 99 ? "99+ pending" : `${count} pending`;
      globalBadge.hidden = count === 0;
      globalBadge.setAttribute("aria-label", `${count} Discover games or software listings awaiting manual approval`);
    } catch { /* non-blocking */ }
  }

  function go(id) {
    active = id;
    const mine = ++run;
    nav.querySelectorAll(".dm-tab").forEach((b) => {
      const on = b.dataset.v === id;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-pressed", String(on));
    });
    if (!signedIn) {
      body.replaceChildren(h("p", { class: "cc-muted", text: "Sign in to the Command Centre to manage Discover." }));
      return;
    }
    body.replaceChildren(h("p", { class: "cc-muted", text: "Loading…" }));
    views[id]()
      .then((nodes) => {
        if (mine === run) body.replaceChildren(...[nodes].flat());
      })
      .catch((e) => {
        if (mine === run) body.replaceChildren(h("p", { class: "dm-error", role: "alert", text: e.message }), button("Try again", () => go(id)));
      });
  }

  function healthPill(health) {
    const cls = health === "ok" ? "dm-ok" : health === "paused" ? "dm-paused" : health === "never_run" ? "dm-warn-pill" : "dm-failing";
    return h("span", { class: `dm-pill ${cls}`, text: health.replace("_", " ") });
  }

  // =========================================================================
  // D. PUBLISHING OVERVIEW
  // =========================================================================
  async function overview() {
    const d = await api("overview");
    const c = d.counts || {};
    const troubled = (d.sources || []).filter((s) => s.enabled && (s.health === "failing" || s.health === "outdated"));
    const storageNote = d.storage
      ? `${bytes(d.storage.used_bytes)} / ${bytes(d.storage.limit_bytes)} (${d.storage.used_percent}%)`
      : "Unavailable";

    return [
      h("div", { class: "cc-kpis" },
        kpi("Published tech news", `${c.tech_news_published ?? 0} / 10`, "Auto-refreshed every 24h."),
        kpi("Published gaming news", `${c.gaming_news_published ?? 0} / 10`, "Independent 24h pipeline."),
        kpi("Active free games", c.active_free_games ?? 0, `${c.pending_games ?? 0} pending approval.`),
        kpi("Published software", c.published_software ?? 0, `${c.pending_software ?? 0} pending approval.`),
        kpi("Pending approvals", c.pending ?? 0, "Manual games & software only."),
        kpi("Failed sources", c.failed_sources ?? troubled.length, troubled.slice(0, 2).map((s) => s.label).join(", ") || "All enabled sources healthy."),
        kpi("Last successful refresh", d.last_success_at ? when(d.last_success_at) : "Never"),
        kpi("R2 storage usage", storageNote, "Shared Boztik bucket."),
      ),
      h("div", { class: "dm-actions" },
        button("Manage automated news", () => go("news"), "dash-btn-primary"),
        button(`Review free games (${c.pending_games ?? 0})`, () => { gameFilter = "pending"; go("games"); }),
        button(`Review software (${c.pending_software ?? 0})`, () => { softFilter = "pending"; go("software"); }),
        h("a", { class: "dash-btn dash-compact", href: "/discover/", target: "_blank", rel: "noopener", text: "View public Discover ↗" }),
      ),
      card("Pipeline status",
        h("div", { class: "dm-split" },
          ...(d.pipelines || []).map((p) =>
            h("div", { class: "dm-summary" },
              h("div", { class: "dm-actions" },
                h("strong", { text: p.stream === "tech" ? "Technology News" : "Gaming News" }),
                h("span", { class: `dm-pill ${p.paused ? "dm-paused" : p.fallback_active ? "dm-warn-pill" : "dm-ok"}`, text: p.paused ? "Paused" : p.fallback_active ? "Fallback active" : "Automated" }),
              ),
              h("p", { class: "cc-muted", text: `Published: ${p.published_count} / ${p.max_articles} · Last success: ${when(p.last_success_at)} · Next refresh: ${when(p.next_refresh_at)}` }),
              p.last_error ? h("p", { class: "dm-error", text: p.last_error }) : null,
            ),
          ),
        ),
      ),
    ];
  }

  // =========================================================================
  // A. AUTOMATED NEWS
  // =========================================================================
  async function news() {
    const params = new URLSearchParams({ section: "news", status: "published" });
    if (newsStreamFilter !== "all") params.set("stream", newsStreamFilter);
    const [d, { items }] = await Promise.all([api("overview"), api(`items?${params.toString()}`)]);

    const runPipeAction = async (stream, endpoint, method, bodyPayload, doneMsg, control) => {
      const orig = control.textContent;
      control.disabled = true;
      control.textContent = "Working…";
      say(doneMsg.pending);
      try {
        const res = await send(endpoint, method, bodyPayload);
        if (res.result && res.result.ok === false) {
          say(`${stream === "tech" ? "Technology" : "Gaming"} refresh fallback: ${res.result.error}`, true);
        } else {
          say(typeof doneMsg.ok === "function" ? doneMsg.ok(res) : doneMsg.ok);
        }
        go("news");
      } catch (e) {
        say(e.message, true);
        if (control.isConnected) { control.disabled = false; control.textContent = orig; }
      }
    };

    const pipeCards = h("div", { class: "dm-split" },
      ...(d.pipelines || []).map((p) => {
        const title = p.stream === "tech" ? "Technology News" : "Gaming News";
        const streamSources = (d.sources || []).filter((s) => s.news_stream === p.stream);
        const failing = streamSources.filter((s) => s.enabled && (s.health === "failing" || s.health === "outdated"));
        return card(`${title} (${p.published_count} / ${p.max_articles})`,
          h("div", { class: "dm-actions" },
            h("span", { class: `dm-pill ${p.paused ? "dm-paused" : p.fallback_active ? "dm-warn-pill" : "dm-ok"}`, text: p.paused ? "Paused" : p.fallback_active ? "Fallback active" : "Auto-publishing" }),
            failing.length ? h("span", { class: "dm-pill dm-failing", text: `${failing.length} failing source${failing.length === 1 ? "" : "s"}` }) : h("span", { class: "dm-pill dm-ok", text: `${streamSources.length} sources healthy` }),
          ),
          h("div", { class: "dm-meta-grid" },
            h("div", {}, h("span", { text: "Last successful refresh" }), h("strong", { text: when(p.last_success_at) })),
            h("div", {}, h("span", { text: "Last attempted refresh" }), h("strong", { text: when(p.last_attempt_at) })),
            h("div", {}, h("span", { text: "Next refresh" }), h("strong", { text: p.paused ? "Paused" : when(p.next_refresh_at) })),
            h("div", {}, h("span", { text: "Published count" }), h("strong", { text: `${p.published_count} / ${p.max_articles}` })),
          ),
          failing.length ? h("p", { class: "dm-warn", text: `Failing sources: ${failing.map((f) => `${f.label} (${f.last_error || f.health})`).join("; ")}` }) : null,
          p.last_error ? h("p", { class: "dm-error", text: p.last_error }) : null,
          h("div", { class: "dm-actions" },
            button("Refresh now", (ev) => runPipeAction(
              p.stream, `pipelines/${p.stream}/refresh`, "POST", {},
              { pending: `Refreshing ${title}…`, ok: (r) => `${title}: published ${r.result?.published ?? 0} articles.` },
              ev.currentTarget,
            ), "dash-btn-primary"),
            button(p.paused ? "Resume auto-publishing" : "Pause auto-publishing", (ev) => runPipeAction(
              p.stream, `pipelines/${p.stream}`, "PATCH", { paused: !p.paused },
              { pending: "Updating pipeline…", ok: `${title} ${p.paused ? "resumed" : "paused"}.` },
              ev.currentTarget,
            )),
          ),
        );
      }),
    );

    const articleControls = h("div", { class: "dm-pills-bar" },
      subtab("All live news", newsStreamFilter === "all", () => { newsStreamFilter = "all"; go("news"); }),
      subtab("Technology News", newsStreamFilter === "tech", () => { newsStreamFilter = "tech"; go("news"); }),
      subtab("Gaming News", newsStreamFilter === "gaming", () => { newsStreamFilter = "gaming"; go("news"); }),
      h("span", { class: "cc-muted", text: `${items.length} published article${items.length === 1 ? "" : "s"}` }),
    );

    const articleCards = items.length
      ? items.map((item) => {
          const streamLabel = (item.news_stream || (/^Gaming/.test(item.publisher || "") ? "gaming" : "tech")) === "gaming" ? "Gaming News" : "Tech News";
          const basisLabel = SUMMARY_BASIS[item.summary_source] || "Synthesised";
          const url = httpsOnly(item.source_url);
          return h("article", { class: "cc-card dm-card" },
            h("div", { class: "dm-actions" },
              h("span", { class: "dm-pill dm-ok", text: streamLabel }),
              h("span", { class: "dm-pill", text: basisLabel }),
              item.is_fallback ? h("span", { class: "dm-pill dm-warn-pill", text: "Outage fallback" }) : null,
            ),
            h("h3", { text: item.title }),
            h("p", { class: "cc-muted", text: `${item.publisher} · Published ${when(item.published_at)} · Score ${Number(item.rank_score || 0).toFixed(1)}` }),
            h("div", { class: "dm-summary" },
              h("span", { class: "dm-summary-label", text: "Original Boztik description" }),
              h("p", { text: item.summary }),
            ),
            h("div", { class: "dm-actions" },
              url ? h("a", { class: "dash-btn dash-compact", href: url, target: "_blank", rel: "noopener noreferrer", text: "View original source ↗" }) : null,
              button("Replace article", async (ev) => {
                const btn = ev.currentTarget;
                btn.disabled = true; btn.textContent = "Replacing…";
                try {
                  const res = await send(`items/${item.id}`, "PATCH", { action: "replace" });
                  say(res.replaced_with ? `Replaced with “${res.replaced_with.title}”.` : "Article removed; no staged replacement was available.");
                  go("news");
                } catch (e) { say(e.message, true); btn.disabled = false; btn.textContent = "Replace article"; }
              }),
              button("Remove article", async (ev) => {
                if (!confirm(`Remove “${item.title}” from public news?`)) return;
                const btn = ev.currentTarget;
                btn.disabled = true; btn.textContent = "Removing…";
                try {
                  await send(`items/${item.id}`, "PATCH", { action: "unpublish" });
                  say("Article removed.");
                  go("news");
                } catch (e) { say(e.message, true); btn.disabled = false; btn.textContent = "Remove article"; }
              }, "dm-danger"),
            ),
          );
        })
      : [h("p", { class: "cc-muted", text: "No automated news articles are published in this view." })];

    const visibleSources = showAllSources
      ? d.sources || []
      : (d.sources || []).filter((s) => s.news_stream !== null);

    const sourceTable = card("Source health",
      h("div", { class: "dm-actions" },
        h("p", { class: "cc-muted", text: "Isolated per-source collection. Failing feeds never clear live articles." }),
        button(showAllSources ? "News sources only" : "Show all sources (games & software too)", () => { showAllSources = !showAllSources; go("news"); }),
      ),
      table(
        ["Source", "Stream", "Status", "Last attempt", "Last success", "Found / Accepted / Rejected", "Next scheduled", ""],
        visibleSources.map((s) => row([
          s.label,
          s.news_stream ? (s.news_stream === "tech" ? "Tech News" : "Gaming News") : label(CATEGORIES, s.category),
          [healthPill(s.health), s.last_error ? h("p", { class: "dm-error", text: `${s.last_error} (${s.failures}×)` }) : null],
          when(s.last_attempt_at),
          when(s.last_success_at),
          `${s.seen} seen · ${s.accepted ?? 0} accepted · ${s.rejected ?? 0} rejected`,
          s.enabled ? when(s.next_due_at) : "Paused",
          h("div", { class: "dm-actions" },
            button("Refresh", async () => {
              say(`Checking ${s.label}…`);
              try {
                const r = await send("refresh", "POST", { source: s.id });
                say(r.result?.ok === false ? `Failed: ${r.result.error}` : `Checked ${r.result?.seen ?? 0} · ${r.result?.added ?? 0} new.`);
                go("news");
              } catch (e) { say(e.message, true); }
            }),
            button(s.enabled ? "Pause" : "Resume", async () => {
              try {
                await send(`sources/${s.id}`, "PATCH", { enabled: !s.enabled });
                say(s.enabled ? "Source paused." : "Source resumed.");
                go("news");
              } catch (e) { say(e.message, true); }
            }),
          ),
        ])),
      ),
    );

    return [pipeCards, card("Current published articles", articleControls, ...articleCards), sourceTable];
  }

  // =========================================================================
  // B. FREE GAMES (Manual approval + permanent delete)
  // =========================================================================
  async function games() {
    const params = new URLSearchParams({ section: "games", status: gameFilter });
    if (gameSearch.trim()) params.set("q", gameSearch.trim());
    const [{ items }, d] = await Promise.all([api(`items?${params.toString()}`), api("overview")]);

    const searchInput = h("input", { type: "search", placeholder: "Search games or store…", "aria-label": "Search games", value: gameSearch });
    let timer;
    searchInput.addEventListener("input", () => {
      clearTimeout(timer);
      timer = setTimeout(() => { gameSearch = searchInput.value; go("games"); }, 350);
    });

    const gameSources = (d.sources || []).filter((s) => s.category === "free-games" || s.category === "game-deals");
    const controls = h("div", { class: "dm-actions" },
      ...[["pending", "Pending review"], ["published", "Active / Published"], ["expiring", "Expiring soon"], ["expired", "Expired"], ["rejected", "Rejected"]]
        .map(([v, t]) => subtab(t, gameFilter === v, () => { gameFilter = v; go("games"); })),
      searchInput,
      ...gameSources.slice(0, 2).map((s) => button(`Refresh ${s.id === "epic-free" ? "Epic" : "Steam"}`, async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true; btn.textContent = "Checking…";
        try {
          const r = await send("refresh", "POST", { source: s.id });
          say(r.result?.ok === false ? `${s.label}: ${r.result.error}` : `${s.label}: ${r.result?.seen ?? 0} checked, ${r.result?.added ?? 0} new.`);
          go("games");
        } catch (e) { say(e.message, true); btn.disabled = false; }
      })),
    );

    const cards = items.length ? h("div", { class: "dm-game-grid" }, items.map(gameCard)) : h("p", { class: "cc-muted", text: "No free games or game deals in this view." });
    return [card("Free Games & Deals (Manual Control)", controls, cards)];
  }

  function gameCard(item) {
    const now = Math.floor(Date.now() / 1000);
    const isExpired = item.status === "expired" || (item.ends_at != null && item.ends_at <= now);
    const live = item.status === "published" && !isExpired;
    const url = httpsOnly(item.source_url);
    const artUrl = httpsOnly(item.image_url);
    const artImg = h("img", { src: artUrl || "../images/boztik-mark.png", alt: "", loading: "lazy", referrerpolicy: "no-referrer" });
    const artBox = h("div", { class: `dm-art${artUrl ? "" : " dm-art--empty"}` }, artImg);
    if (artUrl) artImg.addEventListener("error", () => { artBox.classList.add("dm-art--empty"); artImg.src = "../images/boztik-mark.png"; });

    const form = editForm(item, async (changes, action) => {
      await send(`items/${item.id}`, "PATCH", action ? { ...changes, action } : changes);
      say(action === "approve" ? "Game published." : "Changes saved.");
      go("games");
    });
    const editBox = h("details", {}, h("summary", { text: "Edit listing" }), form);

    const runAction = async (patch, msg, ask, control) => {
      if (form.hasChanges() && !confirm("You have unsaved edits on this game. Continue?")) return;
      if (ask && !confirm(ask)) return;
      const orig = control.textContent;
      control.disabled = true; control.textContent = "Working…";
      try {
        await send(`items/${item.id}`, "PATCH", patch);
        say(msg);
        go("games");
      } catch (e) {
        say(`${item.title}: ${e.message}`, true);
        if (control.isConnected) { control.disabled = false; control.textContent = orig; }
      }
    };

    const originalPrice = item.original_minor != null ? money(item.original_minor, item.currency) : "N/A";
    const statusPillCls = isExpired ? "dm-expired" : live ? "dm-ok" : item.status === "pending" ? "dm-warn-pill" : "dm-paused";

    return h("article", { class: `cc-card dm-card${isExpired ? " dm-card--expired" : ""}` },
      h("div", { class: "dm-game-head" },
        artBox,
        h("div", {},
          h("div", { class: "dm-actions" },
            h("span", { class: `dm-pill ${statusPillCls}`, text: isExpired ? "Expired" : item.status }),
            h("span", { class: "dm-pill", text: label(TYPES, item.offer_type) }),
            h("span", { class: "dm-pill", text: item.publisher || "Store" }),
          ),
          h("h3", { text: item.title }),
          h("p", { class: "cc-muted", text: `Original price: ${originalPrice} · Region: ${item.region || "Availability varies"}` }),
          h("p", { class: "cc-muted", text: `Promotion expiry: ${item.ends_at ? when(item.ends_at) : "Not supplied"} · Last verified: ${when(item.last_verified_at)}` }),
        ),
      ),
      item.summary ? h("p", { text: item.summary }) : null,
      url ? h("p", { class: "dm-url" }, h("a", { href: url, target: "_blank", rel: "noopener noreferrer", text: `Official store link: ${url}` })) : null,
      h("div", { class: "dm-actions" },
        !live ? button("Publish", (ev) => {
          const btn = ev.currentTarget;
          btn.disabled = true; btn.textContent = "Publishing…";
          Promise.resolve(form.submitWith("approve")).finally(() => { if (btn.isConnected) { btn.disabled = false; btn.textContent = "Publish"; } });
        }, "dash-btn-primary") : null,
        item.status === "pending" ? button("Reject", (ev) => runAction({ action: "reject" }, "Rejected.", `Reject “${item.title}”?`, ev.currentTarget), "dm-danger") : null,
        live ? button("Unpublish", (ev) => runAction({ action: "unpublish" }, "Unpublished.", `Unpublish “${item.title}”?`, ev.currentTarget)) : null,
        button("Delete permanently", async (ev) => {
          const btn = ev.currentTarget;
          if (!confirm(`Permanently delete “${item.title}”? This removes the public listing, D1 database record, related analytics, and any unshared internal R2 image. This cannot be undone.`)) return;
          btn.disabled = true; btn.textContent = "Deleting…";
          try {
            await api(`items/${item.id}`, { method: "DELETE" });
            say(`Permanently deleted “${item.title}”.`);
            go("games");
          } catch (e) {
            say(`${item.title}: ${e.message}`, true);
            if (btn.isConnected) { btn.disabled = false; btn.textContent = "Delete permanently"; }
          }
        }, "dm-danger"),
      ),
      editBox,
    );
  }

  // =========================================================================
  // C. SOFTWARE DISCOVERIES (Manual approval, up to 10 candidates)
  // =========================================================================
  async function software() {
    const params = new URLSearchParams({ section: "software", status: softFilter });
    if (softSearch.trim()) params.set("q", softSearch.trim());
    const { items } = await api(`items?${params.toString()}`);

    const searchInput = h("input", { type: "search", placeholder: "Search software, licence or category…", "aria-label": "Search software", value: softSearch });
    let timer;
    searchInput.addEventListener("input", () => {
      clearTimeout(timer);
      timer = setTimeout(() => { softSearch = searchInput.value; go("software"); }, 350);
    });

    const controls = h("div", { class: "dm-actions" },
      ...[["pending", "Pending review (max 10/day)"], ["published", "Published"], ["expired", "Expired / Ended deals"], ["rejected", "Rejected"]]
        .map(([v, t]) => subtab(t, softFilter === v, () => { softFilter = v; go("software"); })),
      searchInput,
      h("span", { class: "cc-muted", text: `${items.length} item${items.length === 1 ? "" : "s"}` }),
    );

    const list = items.length ? items.map(softwareCard) : [h("p", { class: "cc-muted", text: "No software discoveries in this view." })];
    return [card("Software Discoveries (Manual Approval Required)", controls), ...list];
  }

  function softwareCard(item) {
    const now = Math.floor(Date.now() / 1000);
    const isExpired = item.status === "expired" || (item.ends_at != null && item.ends_at <= now);
    const live = item.status === "published" && !isExpired;
    const url = httpsOnly(item.source_url);
    const vStatus = item.verification_status || "unverified";
    const vCls = vStatus.startsWith("verified") ? "dm-ok" : vStatus === "unverified_repo" ? "dm-warn-pill" : "dm-paused";

    const form = editForm(item, async (changes, action) => {
      await send(`items/${item.id}`, "PATCH", action ? { ...changes, action } : changes);
      say(action === "approve" ? "Software published." : "Changes saved.");
      go("software");
    });
    const editBox = h("details", {}, h("summary", { text: "Edit software listing" }), form);

    const runAction = async (patch, msg, ask, control) => {
      if (ask && !confirm(ask)) return;
      const orig = control.textContent;
      control.disabled = true; control.textContent = "Working…";
      try {
        await send(`items/${item.id}`, "PATCH", patch);
        say(msg);
        go("software");
      } catch (e) {
        say(`${item.title}: ${e.message}`, true);
        if (control.isConnected) { control.disabled = false; control.textContent = orig; }
      }
    };

    const priceStatus = item.offer_type === "discount"
      ? `${money(item.price_minor, item.currency)} (was ${money(item.original_minor, item.currency)})`
      : label(TYPES, item.offer_type);

    return h("article", { class: `cc-card dm-card${isExpired ? " dm-card--expired" : ""}` },
      h("div", { class: "dm-actions" },
        h("span", { class: `dm-pill ${isExpired ? "dm-expired" : live ? "dm-ok" : "dm-warn-pill"}`, text: isExpired ? "Expired" : item.status }),
        h("span", { class: `dm-pill ${vCls}`, text: VERIFICATION_LABELS[vStatus] || vStatus }),
        item.software_category ? h("span", { class: "dm-pill", text: item.software_category }) : null,
      ),
      h("h3", { text: item.title }),
      h("div", { class: "dm-soft-meta" },
        h("span", {}, "Developer: ", h("strong", { text: item.publisher || "—" })),
        h("span", {}, "Licence: ", h("strong", { text: item.licence || "Check project site" })),
        h("span", {}, "Pricing: ", h("strong", { text: priceStatus })),
        h("span", {}, "Last checked: ", h("strong", { text: when(item.last_verified_at || item.first_seen_at) })),
      ),
      item.summary ? h("p", { text: item.summary }) : null,
      item.why_useful ? h("p", { class: "cc-muted", text: `Why useful: ${item.why_useful}` }) : null,
      url ? h("p", { class: "dm-url" }, h("a", { href: url, target: "_blank", rel: "noopener noreferrer", text: `Official link: ${url}` })) : null,
      h("div", { class: "dm-actions" },
        !live ? button("Publish", (ev) => {
          const btn = ev.currentTarget;
          btn.disabled = true; btn.textContent = "Publishing…";
          Promise.resolve(form.submitWith("approve")).finally(() => { if (btn.isConnected) { btn.disabled = false; btn.textContent = "Publish"; } });
        }, "dash-btn-primary") : null,
        item.status === "pending" ? button("Reject", (ev) => runAction({ action: "reject" }, "Rejected.", `Reject “${item.title}”?`, ev.currentTarget), "dm-danger") : null,
        live ? button("Unpublish", (ev) => runAction({ action: "unpublish" }, "Unpublished.", `Unpublish “${item.title}”?`, ev.currentTarget)) : null,
        button("Delete", async (ev) => {
          const btn = ev.currentTarget;
          if (!confirm(`Permanently delete “${item.title}”? This removes the listing and its analytics permanently.`)) return;
          btn.disabled = true; btn.textContent = "Deleting…";
          try {
            await api(`items/${item.id}`, { method: "DELETE" });
            say(`Deleted “${item.title}”.`);
            go("software");
          } catch (e) {
            say(`${item.title}: ${e.message}`, true);
            if (btn.isConnected) { btn.disabled = false; btn.textContent = "Delete"; }
          }
        }, "dm-danger"),
      ),
      editBox,
    );
  }

  // =========================================================================
  // Shared inline Edit / Add form
  // =========================================================================
  function editForm(item, submit) {
    const creating = !item.id;
    const fields = [];
    const toLocal = (u) => (u ? new Date(u * 1000 - new Date(u * 1000).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : "");
    const addField = (key, text, control, read, wide, initialValue) => {
      fields.push({ key, control, read, initial: initialValue !== undefined ? initialValue : control.type === "checkbox" ? control.checked : control.value });
      return h("label", { class: wide ? "dm-wide" : null }, h("span", { text }), control);
    };
    const input = (key, text, value, attrs = {}, read = (c) => c.value.trim(), wide) => addField(key, text, h("input", { type: "text", ...attrs, value: value ?? "" }), read, wide);
    const area = (key, text, value, max, initialValue) => {
      const el = h("textarea", { rows: 3, maxlength: max });
      el.value = value || "";
      return addField(key, text, el, (c) => c.value.trim(), true, initialValue);
    };
    const pick = (key, text, list, value) => addField(key, text, h("select", {}, list.map(([v, t]) => h("option", { value: v, text: t, selected: v === value }))), (c) => c.value);
    const check = (key, text) => { const el = h("input", { type: "checkbox" }); el.checked = !!item[key]; return addField(key, text, el, (c) => c.checked); };
    const cents = (c) => (c.value === "" ? null : Math.round(Number(c.value) * 100));
    const date = (c) => (c.value === "" ? null : Math.floor(new Date(c.value).getTime() / 1000));
    const amount = (v) => (v == null ? "" : (v / 100).toFixed(2));

    const parts = [
      input("title", "Title", item.title, { maxlength: 140, required: true }, undefined, true),
      input("url", "Official link (https)", item.source_url, { type: "url", maxlength: 600, required: true }, undefined, true),
      pick("category", "Category", CATEGORIES, item.category || "useful-software"),
      pick("offer_type", "Offer type", TYPES, item.offer_type || "free_software"),
      area("summary", item.offer_type === "news" ? "Original Boztik summary (80+ chars)" : "Description / Summary (40+ chars)", item.summary, 600, item.summary || ""),
      area("why_useful", "Why it is useful (optional)", item.why_useful, 400, item.why_useful || ""),
      area("details", "Additional details (optional)", item.details, 3000),
      input("publisher", "Publisher / Developer", item.publisher, { maxlength: 80 }),
      input("software_category", "Software category", item.software_category, { maxlength: 60, placeholder: "e.g. Photo & Video" }),
      input("licence", "Licence (SPDX or terms)", item.licence, { maxlength: 80, placeholder: "e.g. GPL-3.0, MIT, Freeware" }),
      pick("verification_status", "Verification status", Object.entries(VERIFICATION_LABELS), item.verification_status || "unverified"),
      input("region", "Region / availability note", item.region, { maxlength: 120 }),
      input("price_minor", "Price now", amount(item.price_minor), { type: "number", min: 0, step: "0.01" }, cents),
      input("original_minor", "Original price", amount(item.original_minor), { type: "number", min: 0, step: "0.01" }, cents),
      input("currency", "Currency", item.currency, { maxlength: 3, placeholder: "ZAR" }, (c) => c.value.trim() || null),
      input("discount_percent", "Discount %", item.discount_percent, { type: "number", min: 0, max: 100, step: 1 }, (c) => (c.value === "" ? null : Number(c.value))),
      input("starts_at", "Starts", toLocal(item.starts_at), { type: "datetime-local" }, date),
      input("ends_at", "Ends", toLocal(item.ends_at), { type: "datetime-local" }, date),
      input("image_url", "Image URL (approved store/publisher CDN)", item.image_url, { maxlength: 600 }, undefined, true),
      check("editors_pick", "Editor's pick"),
      check("sponsored", "Sponsored"),
      check("affiliate", "Affiliate link"),
    ];

    const errorEl = h("p", { class: "dm-error", role: "alert" });
    const collect = () => {
      const changes = {};
      for (const f of fields) {
        const current = f.control.type === "checkbox" ? f.control.checked : f.control.value;
        if (creating ? current !== "" : current !== f.initial) changes[f.key] = f.read(f.control);
      }
      return changes;
    };
    const runSubmit = async (action) => {
      const changes = collect();
      errorEl.textContent = "";
      form.querySelectorAll("button").forEach((b) => (b.disabled = true));
      try {
        await submit(changes, action);
      } catch (e) {
        errorEl.textContent = e.message;
        say(e.message, true);
      } finally {
        form.querySelectorAll("button").forEach((b) => (b.disabled = false));
      }
    };
    const form = h("form", { class: "dm-form", onsubmit: (e) => { e.preventDefault(); runSubmit(); } },
      parts,
      errorEl,
      h("div", { class: "dm-actions dm-wide" },
        h("button", { type: "submit", class: "dash-btn dash-btn-primary", text: creating ? "Save as pending" : "Save changes" }),
        !creating && item.status !== "published" ? button("Save & publish", () => { if (form.reportValidity()) runSubmit("approve"); }) : null,
      ),
    );
    form.hasChanges = () => Object.keys(collect()).length > 0;
    form.submitWith = (action) => { if (form.reportValidity()) return runSubmit(action); };
    return form;
  }

  async function add() {
    return card("Add a discovery manually",
      h("p", { class: "cc-muted", text: "Saved to the manual review queue as pending. Verify the official URL and write your own description before publishing." }),
      editForm({}, async (changes) => {
        await send("items", "POST", changes);
        say("Saved as pending.");
        if (changes.category === "free-games" || changes.category === "game-deals") { gameFilter = "pending"; go("games"); }
        else { softFilter = "pending"; go("software"); }
      }),
    );
  }

  async function analytics() {
    const d = await api("overview");
    return [
      h("div", { class: "cc-kpis" },
        kpi("Item views", d.totals_30d.views, "Last 30 days."),
        kpi("Outbound clicks", d.totals_30d.clicks, "Last 30 days."),
        kpi("Share actions", d.totals_30d.shares, "Share-sheet actions."),
        kpi("Link copies", d.totals_30d.copies, "Share links copied."),
      ),
      card("Categories (30d)", table(["Category", "Views", "Clicks", "Shares", "Copies"], d.categories_30d.map((c) => row([label(CATEGORIES, c.category), c.views, c.clicks, c.shares, c.copies])))),
      card("Editorial sections (30d)", table(["Section", "Views", "Clicks", "Shares", "Copies"], (d.sections_30d || []).map((c) => row([({ mobile: "Mobile & Apps", "operating-systems": "Operating Systems", ai: "AI & Emerging Tools", gaming: "Gaming" })[c.section] || label(CATEGORIES, c.section), c.views, c.clicks, c.shares, c.copies])))),
      card("Top discoveries (30d)", table(["Item", "Views", "Clicks", "Shares", "Copies", "Clicks while featured", "Affiliate"], d.top_30d.map((t) => row([t.title, t.views, t.clicks, t.shares, t.copies, t.featured_clicks, t.affiliate ? "Yes" : "No"])))),
    ];
  }

  window.addEventListener("boztik:open-discover", (event) => {
    const requested = event.detail?.filter;
    if (requested === "sources") { go("news"); return; }
    if (requested === "expiring") { gameFilter = "expiring"; go("games"); return; }
    if (requested === "pending") { gameFilter = "pending"; go("games"); return; }
    if (requested === "published") { go("overview"); return; }
    go("overview");
  });

  document.getElementById("tab-discover")?.addEventListener("click", () => go(active));
  signedIn = !!authHeaders().Authorization;
  if (signedIn) void updateNewListingBadge();
  window.setInterval(updateNewListingBadge, 5 * 60 * 1000);
  onAuthChange((s) => {
    signedIn = !!s;
    if (!signedIn) {
      run++;
      body.replaceChildren();
      say("");
      if (globalBadge) globalBadge.hidden = true;
    } else {
      void updateNewListingBadge();
    }
    if (!root.closest("[hidden]")) go(active);
  });
}
