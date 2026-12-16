/** Boztik Discover: renders live listings from the cached public API. All API text is inserted with textContent. */
(function () {
  "use strict";
  var API = (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? "http://localhost:8787" : "https://deliver-api.boztik.com") + "/api/public/discover";
  var TYPES = { free_to_keep: "Free to keep", free_to_play: "Free to play", free_software: "Free software", freemium: "Freemium", free_trial: "Free trial", discount: "Discount", free_resource: "Free resource", news: "News" };
  var CATS = { "free-games": "Free Games", "software-deals": "Software Deals", "game-deals": "Game Deals", "useful-software": "Useful Software", "free-finds": "Free Finds", "tech-news": "Tech News", "gaming-news": "Gaming News" };
  var VERIFY_LABELS = { verified_publisher: "Verified publisher", verified_open_source: "Verified open-source", unverified_repo: "Unverified GitHub repo", needs_review: "Community project" };
  var now = function () { return Math.floor(Date.now() / 1000); };

  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function https(url) { return typeof url === "string" && url.indexOf("https://") === 0 ? url : ""; }
  function when(ts) { return new Date(ts * 1000).toLocaleString("en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }); }
  // Public Discover prices are normalised to USD for an international audience.
  // Original source amounts remain untouched in the API and Command Centre.
  var usdRates = Object.create(null);
  function usdRate(currency) {
    currency = String(currency || "").toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) return Promise.resolve(null);
    if (currency === "USD") return Promise.resolve(1);
    if (usdRates[currency]) return usdRates[currency];
    usdRates[currency] = fetch("https://api.frankfurter.dev/v2/rate/" + encodeURIComponent(currency.toLowerCase()) + "/usd", { credentials: "omit" })
      .then(function (response) { if (!response.ok) throw new Error("Exchange rate unavailable"); return response.json(); })
      .then(function (data) {
        var rate = data && Number(data.rate);
        if (!Number.isFinite(rate) || rate <= 0) throw new Error("Invalid exchange rate");
        return rate;
      })
      .catch(function () { delete usdRates[currency]; return null; });
    return usdRates[currency];
  }
  function usdMoney(minor, rate) {
    if (minor == null || !Number.isFinite(Number(minor)) || !Number.isFinite(rate)) return "";
    return "USD " + ((Math.round(Number(minor) * rate)) / 100).toFixed(2);
  }
  function optedOut() {
    return navigator.doNotTrack === "1" || navigator.globalPrivacyControl === true || document.cookie.indexOf("boztik_analytics_optout=1") !== -1;
  }
  function track(item, type) {
    if (optedOut()) return;
    // A view counts once per listing per browser tab session; a click is ignored if repeated within 3 seconds.
    var key = "dc:" + type + ":" + item.id, stamp = Date.now();
    try {
      var last = Number(sessionStorage.getItem(key) || 0);
      if (type === "view" ? last : stamp - last < 3000) return;
      sessionStorage.setItem(key, String(stamp));
    } catch (e) { /* storage unavailable: the server still counts each event id once */ }
    var eid = ""; try { var a = new Uint8Array(12); crypto.getRandomValues(a); for (var i = 0; i < a.length; i++) eid += ("0" + a[i].toString(16)).slice(-2); } catch (e) { eid = (stamp.toString(16) + Math.random().toString(16).slice(2)).replace(/[^a-f0-9]/g, "").padEnd(16, "0").slice(0, 24); }
    var body = JSON.stringify({ id: item.id, type: type, featured: !!item.featured, eid: eid });
    try { fetch(API + "/event", { method: "POST", headers: { "Content-Type": "text/plain;charset=UTF-8" }, body: body, keepalive: true, credentials: "omit" }).catch(function () {}); } catch (e) { /* never block the click */ }
  }
  function outbound(item, label) {
    var a = el("a", "dc-btn", label);
    a.href = https(item.url); a.target = "_blank";
    a.rel = "noopener noreferrer" + (item.sponsored || item.affiliate ? " sponsored" : "");
    a.addEventListener("click", function () { track(item, "click"); });
    return a;
  }

  function fallbackCopy(url, done) {
    var field = el("textarea"); field.value = url; field.setAttribute("readonly", "");
    field.style.position = "fixed"; field.style.opacity = "0"; document.body.appendChild(field);
    field.select(); var ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    field.remove(); if (ok) done(); return ok;
  }
  function copyShareLink(item, button) {
    var url = location.origin + detailHref(item);
    function done() { track(item, "copy"); if (button) button.textContent = "Link copied"; }
    function failed() { if (button) button.textContent = "Copy unavailable"; }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done).catch(function () { if (!fallbackCopy(url, done)) failed(); });
    else if (!fallbackCopy(url, done)) failed();
  }
  function shareButton(item) {
    var b = el("button", "dc-btn dc-share", "Share"); b.type = "button";
    b.addEventListener("click", function () {
      var url = location.origin + detailHref(item);
      if (navigator.share) {
        // Count only when the native share sheet resolves; this still does not reveal recipients or reach.
        navigator.share({ title: item.title, text: item.summary || ("Discover " + item.title + " on Boztik"), url: url })
          .then(function () { track(item, "share"); })
          .catch(function (err) { if (!err || err.name !== "AbortError") copyShareLink(item, b); });
      } else copyShareLink(item, b);
    });
    return b;
  }
  function badges(item) {
    var p = el("p", "dc-badges");
    if (item.category && CATS[item.category]) p.appendChild(el("span", "dc-badge dc-badge--cat", CATS[item.category]));
    p.appendChild(el("span", "dc-badge dc-badge--" + item.offer_type, TYPES[item.offer_type] || "Listing"));
    if (item.editors_pick) p.appendChild(el("span", "dc-badge dc-badge--pick", "Editor’s pick"));
    if (item.sponsored) p.appendChild(el("span", "dc-badge dc-badge--paid", "Sponsored"));
    if (item.affiliate) p.appendChild(el("span", "dc-badge dc-badge--paid", "Affiliate link"));
    return p;
  }
  function priceLine(item) {
    var p = el("p", "dc-price");
    if (item.offer_type === "free_to_keep") {
      p.appendChild(el("strong", "", "Free"));
      return p;
    }
    // Never invent a price: omit it when the source amount/currency or a usable FX rate is missing.
    if (item.price_minor == null || !item.currency) return null;
    var currency = String(item.currency).toUpperCase();
    usdRate(currency).then(function (rate) {
      if (rate == null) { p.remove(); return; }
      var current = usdMoney(item.price_minor, rate);
      if (!current) { p.remove(); return; }
      p.appendChild(el("strong", "", current));
      var was = item.original_minor > (item.price_minor || 0) ? usdMoney(item.original_minor, rate) : "";
      if (was) p.appendChild(el("s", "", was));
      if (item.discount_percent && item.discount_percent < 100) p.appendChild(el("span", "", "  −" + item.discount_percent + "%"));
      if (currency !== "USD") p.appendChild(el("small", "dc-price-note", "Converted to USD using reference exchange rates from Frankfurter."));
    });
    return p;
  }
  function regionLabel(value) {
    var label = String(value || "").trim();
    if (!label) return "";
    if (/^(Listed for South Africa|Check availability in your region)$/i.test(label)) return "Availability varies by region";
    return label;
  }
  function dateLine(item) {
    if (item.starts_at && item.starts_at > now() && item.offer_type !== "news") return "Starts " + when(item.starts_at);
    if (item.ends_at) return "Ends " + when(item.ends_at);
    if (item.offer_type === "discount" || item.offer_type === "free_to_keep") return "End date not supplied: check the store";
    return item.published_at ? "Added " + when(item.published_at) : "";
  }
  function thumb(item) {
    var box = el("div", "dc-thumb"), img = el("img");
    function fallback() { box.className = "dc-thumb dc-thumb--empty"; img.onerror = null; img.src = "/images/boztik-mark.png"; }
    img.alt = ""; img.loading = "lazy"; img.decoding = "async"; img.referrerPolicy = "no-referrer";
    if (https(item.image_url)) { img.onerror = fallback; img.src = item.image_url; } else fallback();
    box.appendChild(img); return box;
  }
  var detailHref = function (item) { return item.detail_url || ("/discover/item/?id=" + encodeURIComponent(item.slug)); };
  function card(item) {
    var a = el("article", "dc-card"), news = item.offer_type === "news";
    if (item.image_url || (!news && item.category && item.category.indexOf("game") !== -1)) a.appendChild(thumb(item));
    a.appendChild(badges(item));
    var h = el("h3"), link = el("a", "", item.title); link.href = detailHref(item); h.appendChild(link); a.appendChild(h);
    if (item.summary) a.appendChild(el("p", "", item.summary));
    var price = priceLine(item); if (price) a.appendChild(price);
    a.appendChild(el("p", "dc-meta", [item.publisher, dateLine(item), regionLabel(item.region)].filter(Boolean).join(" · ")));
    if ((!(item.starts_at > now()) || news) && https(item.url)) {
      var row = el("div", "dc-actions");
      row.appendChild(outbound(item, news ? "Read more" : item.offer_type === "free_to_keep" ? "Claim at the store" : "View offer"));
      row.appendChild(shareButton(item));
      a.appendChild(row);
    }
    return a;
  }
  function grid(items, pageSize) {
    var wrap = el("div", "dc-grid-wrap");
    var g = el("div", "dc-grid");
    var limit = pageSize || 12;
    var shown = Math.min(items.length, limit);
    for (var i = 0; i < shown; i += 1) g.appendChild(card(items[i]));
    wrap.appendChild(g);
    if (items.length > shown) {
      var moreWrap = el("div", "dc-more");
      var btn = el("button", "dc-load-more", "Show more (" + (items.length - shown) + " remaining)");
      btn.type = "button";
      btn.addEventListener("click", function () {
        var nextShown = Math.min(items.length, shown + limit);
        for (var j = shown; j < nextShown; j += 1) g.appendChild(card(items[j]));
        shown = nextShown;
        observeCards(g);
        if (shown >= items.length) moreWrap.remove();
        else btn.textContent = "Show more (" + (items.length - shown) + " remaining)";
      });
      moreWrap.appendChild(btn);
      wrap.appendChild(moreWrap);
    }
    return wrap;
  }
  function state(message) { return el("p", "dc-state", message); }
  function unavailable(target) {
    var p = state("Live listings could not be loaded just now. ");
    var a = el("a", "", "Check Epic’s official free games page"); a.href = "https://store.epicgames.com/en-US/free-games"; a.target = "_blank"; a.rel = "noopener noreferrer";
    p.appendChild(a); target.replaceChildren(p);
  }

  function dailyHash(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i += 1) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return ((h >>> 0) % 1000000) / 1000000;
  }
  function pickDailyHighlights(live) {
    if (!live.length) return [];
    var dayKey = new Date().toISOString().slice(0, 10);
    var scored = live.slice().sort(function (a, b) {
      var sa = dailyHash(dayKey + ":" + (a.slug || a.id)) + (a.offer_type === "free_to_keep" ? 0.14 : 0) + (a.featured ? 0.08 : 0);
      var sb = dailyHash(dayKey + ":" + (b.slug || b.id)) + (b.offer_type === "free_to_keep" ? 0.14 : 0) + (b.featured ? 0.08 : 0);
      return sb - sa;
    });
    var picked = [], used = new Set();
    function take(pred) {
      for (var i = 0; i < scored.length; i += 1) {
        var it = scored[i], k = it.slug || it.id;
        if (!used.has(k) && (!pred || pred(it))) { used.add(k); picked.push(it); return; }
      }
    }
    take(function (i) { return i.category === "free-games" || i.category === "game-deals" || /^Gaming ·/.test(i.publisher || ""); });
    take(function (i) { return i.category === "tech-news" && !/^Gaming ·/.test(i.publisher || ""); });
    take(function (i) { return i.category === "useful-software" || i.category === "free-finds" || i.category === "software-deals"; });
    while (picked.length < 3 && picked.length < scored.length) take(null);
    return picked;
  }

  function isGamingNews(i) {
    return i.news_stream === "gaming" || (i.category === "tech-news" && /^Gaming\s*·/i.test(i.publisher || ""));
  }
  function isTechNews(i) {
    return i.offer_type === "news" && !isGamingNews(i);
  }
  function renderFeeds(items) {
    var t = now();
    var live = items.filter(function (i) { return (!i.starts_at || i.starts_at <= t || i.offer_type === "news") && (!i.ends_at || i.ends_at > t); });
    var upcoming = items.filter(function (i) { return i.starts_at > t && i.offer_type !== "news"; });
    document.querySelectorAll("[data-feed]").forEach(function (target) {
      var kind = target.getAttribute("data-feed"), cat = target.getAttribute("data-category"), list;
      if (kind === "daily-featured") list = pickDailyHighlights(live);
      else if (kind === "free-now") list = live.filter(function (i) { return i.offer_type === "free_to_keep" || (i.offer_type === "free_trial" && i.ends_at); }).slice(0, 6);
      else if (kind === "upcoming") list = upcoming.filter(function (i) { return i.offer_type === "free_to_keep"; }).slice(0, 3);
      else if (kind === "featured") list = live.filter(function (i) { return i.offer_type !== "news" && i.offer_type !== "free_to_keep" && (i.featured || i.offer_type === "discount"); }).slice(0, 6);
      else if (kind === "news") list = live.filter(isTechNews).slice(0, 10);
      else if (kind === "mobile") list = live.filter(function (i) { return isTechNews(i) && /^Mobile ·/.test(i.publisher || ""); }).slice(0, 6);
      else if (kind === "os") list = live.filter(function (i) { return isTechNews(i) && /^OS ·/.test(i.publisher || ""); }).slice(0, 6);
      else if (kind === "ai") list = live.filter(function (i) { return isTechNews(i) && /^AI ·/.test(i.publisher || ""); }).slice(0, 6);
      else if (kind === "gaming") list = live.filter(isGamingNews).slice(0, 10);
      else if (cat === "gaming-news") list = live.filter(isGamingNews).slice(0, 10);
      else if (cat === "tech-news") list = live.filter(isTechNews).slice(0, 10);
      else list = live.concat(upcoming).filter(function (i) { return cat === "editors-picks" ? i.editors_pick : i.category === cat; });
      var section = target.closest("[data-optional]");
      if (section) section.hidden = !list.length;
      if (list.length) { target.replaceChildren(grid(list)); observeCards(target); }
      else if (target.hasAttribute("data-quiet")) target.replaceChildren();
      else target.replaceChildren(state(target.getAttribute("data-empty") || "No confirmed free offer is listed right now. New ones appear here once verified."));
    });
  }

  function renderItem(box) {
    var slug = new URLSearchParams(location.search).get("id") || "";
    function message(text) { var p = state(text + " "); var a = el("a", "", "Back to Discover"); a.href = "/discover/"; p.appendChild(a); box.replaceChildren(el("h1", "", "Discover listing"), p); }
    if (!/^[a-z0-9-]{3,90}$/.test(slug)) return message("That listing does not exist.");
    fetch(API + "/item/" + slug).then(function (r) { if (r.status === 404) return null; if (!r.ok) throw new Error(); return r.json(); }).then(function (data) {
      if (!data) return message("That listing is no longer available.");
      var item = data.item, art = el("article", "dc-article");
      document.title = item.meta_title || (item.title + " | Boztik Discover");
      var descMeta = document.querySelector('meta[name="description"]');
      if (descMeta && (item.meta_description || item.summary)) descMeta.setAttribute("content", item.meta_description || item.summary);
      if (item.offer_type === "news") {
        var ld = document.createElement("script");
        ld.type = "application/ld+json";
        ld.textContent = JSON.stringify({
          "@context": "https://schema.org",
          "@type": "NewsArticle",
          headline: item.title,
          description: item.meta_description || item.summary,
          datePublished: item.published_at ? new Date(item.published_at * 1000).toISOString() : undefined,
          publisher: { "@type": "Organization", name: "Boztik Discover" },
          mainEntityOfPage: location.href,
        });
        document.head.appendChild(ld);
      }
      if (item.image_url) art.appendChild(thumb(item));
      art.appendChild(badges(item)); art.appendChild(el("h1", "", item.title));
      if (data.state === "ended") art.appendChild(state("This offer has ended. The details below are kept for reference only."));
      else if (data.state === "unconfirmed") art.appendChild(state("This offer has not been re-confirmed recently. Check the official page before relying on it."));
      else if (item.is_fallback) art.appendChild(state("Showing the latest available summary while source feeds refresh."));
      art.appendChild(el("p", "dc-lede", item.summary));
      if (item.why_useful) { art.appendChild(el("h2", "", "Why it is useful")); art.appendChild(el("p", "", item.why_useful)); }
      var price = priceLine(item); if (price && data.state === "live") art.appendChild(price);
      if (data.state !== "ended") { var row = el("p", "dc-actions"); row.appendChild(outbound(item, item.offer_type === "news" ? ("Read original at " + (item.publisher || "publisher") + " ↗") : "Open the official page ↗")); row.appendChild(shareButton(item)); art.appendChild(row); }
      if (item.details) { art.appendChild(el("h2", "", "Good to know")); item.details.split(/\n{2,}/).forEach(function (para) { art.appendChild(el("p", "", para)); }); }
      art.appendChild(el("h2", "", "Dates and source"));
      var facts = el("ul");
      [
        ["Publisher or store", item.publisher],
        ["Category", item.software_category || CATS[item.category]],
        ["Licence", item.licence],
        ["Verification", item.verification_status && VERIFY_LABELS[item.verification_status]],
        ["Region", regionLabel(item.region)],
        ["Starts", item.starts_at && when(item.starts_at)],
        ["Ends", item.ends_at ? when(item.ends_at) : ""],
        ["Last verified", item.last_verified_at && when(item.last_verified_at)],
      ].forEach(function (f) { if (f[1]) facts.appendChild(el("li", "", f[0] + ": " + f[1])); });
      art.appendChild(facts);
      if (item.affiliate) art.appendChild(el("p", "dc-note", "Affiliate disclosure: Boztik may earn a commission if you buy through this link, at no extra cost to you."));
      if (item.sponsored) art.appendChild(el("p", "dc-note", "This is a sponsored listing."));
      var parts = [art];
      if (data.related && data.related.length) { var s = el("section", "dc-section"); var h = el("div", "dc-head"); h.appendChild(el("h2", "", "Related discoveries")); s.appendChild(h); s.appendChild(grid(data.related)); parts.push(s); }
      box.replaceChildren.apply(box, parts);
      track(item, "view");
    }).catch(function () { message("This listing could not be loaded just now."); });
  }

  var reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var cardObserver = null;
  if (!reducedMotion && "IntersectionObserver" in window) {
    var mainEl = document.querySelector(".dc-main");
    if (mainEl) mainEl.classList.add("dc-anim-ready");
    cardObserver = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add("is-visible");
        cardObserver.unobserve(entry.target);
      });
    }, { rootMargin: "0px 0px -24px 0px", threshold: 0.05 });
  }
  function observeCards(root) {
    var cards = (root || document).querySelectorAll(".dc-card");
    cards.forEach(function (c, idx) {
      if (!cardObserver) { c.classList.add("is-visible"); return; }
      c.style.setProperty("--dc-delay", ((idx % 6) * 45) + "ms");
      cardObserver.observe(c);
    });
  }

  function wireFilter() {
    var form = document.querySelector("[data-filter]"); if (!form) return;
    var cards = Array.prototype.slice.call(document.querySelectorAll(".dc-card--static")), none = document.querySelector("[data-no-match]");
    function apply() {
      var q = form.elements.q.value.trim().toLowerCase(), cat = form.elements.category.value, shown = 0;
      cards.forEach(function (c) { var ok = (!cat || c.dataset.category === cat) && (!q || c.dataset.search.indexOf(q) !== -1); c.hidden = !ok; if (ok) { shown += 1; c.classList.add("is-visible"); } });
      if (none) none.hidden = shown > 0;
    }
    form.hidden = false; form.addEventListener("input", apply); form.addEventListener("submit", function (e) { e.preventDefault(); });
  }

  function collectStaticLibrary() {
    var nodes = document.querySelectorAll(".dc-card--static");
    var out = [];
    nodes.forEach(function (node) {
      var link = node.querySelector("h3 a");
      if (!link) return;
      var href = link.getAttribute("href") || "";
      var slug = (href.match(/\/discover\/item\/([^/]+)\//) || [])[1] || "";
      var summaryNode = node.querySelector("p:not(.dc-badges):not(.dc-meta)");
      var metaNode = node.querySelector(".dc-meta");
      var badgeNode = node.querySelector(".dc-badge");
      var badgeText = badgeNode ? badgeNode.textContent.toLowerCase() : "";
      var offerType = badgeText.indexOf("freemium") !== -1 ? "freemium" : badgeText.indexOf("online") !== -1 ? "free_resource" : "free_software";
      out.push({
        id: "lib-" + slug,
        slug: slug,
        detail_url: href,
        title: link.textContent || "",
        summary: summaryNode ? summaryNode.textContent || "" : "",
        publisher: metaNode ? metaNode.textContent || "" : "",
        category: node.dataset.category || "useful-software",
        offer_type: offerType,
        editors_pick: !!node.querySelector(".dc-badge--pick"),
        published_at: 0,
        engagement_score: 0
      });
    });
    return out;
  }

  function wireExplorer(liveItems) {
    var host = document.querySelector("[data-discover-explorer]");
    if (!host) return;
    var form = host.querySelector("[data-explorer-form]");
    var resultsWrap = host.querySelector("[data-explorer-results]");
    var resultsGrid = host.querySelector("[data-explorer-grid]");
    var countEl = host.querySelector("[data-explorer-count]");
    var clearBtn = host.querySelector("[data-explorer-clear]");
    var sectionsWrap = document.querySelector("[data-discover-sections]");
    if (!form || !resultsWrap || !resultsGrid) return;

    var t = now();
    var live = liveItems.filter(function (i) { return (!i.starts_at || i.starts_at <= t || i.offer_type === "news") && (!i.ends_at || i.ends_at > t); });
    var seen = new Set(live.map(function (i) { return String(i.slug || i.id).toLowerCase(); }));
    var pool = live.slice();
    collectStaticLibrary().forEach(function (libItem) {
      if (!seen.has(String(libItem.slug).toLowerCase())) {
        seen.add(String(libItem.slug).toLowerCase());
        pool.push(libItem);
      }
    });

    var hasEngagement = pool.some(function (i) { return Number(i.engagement_score || 0) > 0; });
    var trendingOpt = form.elements.sort && form.elements.sort.querySelector('option[value="trending"]');
    if (trendingOpt && !hasEngagement) trendingOpt.hidden = true;

    function apply() {
      var q = (form.elements.q.value || "").trim().toLowerCase();
      var cat = form.elements.category.value;
      var type = form.elements.type.value;
      var sort = form.elements.sort.value;
      var active = Boolean(q || cat || type || sort !== "latest");

      resultsWrap.hidden = !active;
      if (sectionsWrap) sectionsWrap.hidden = active;
      if (!active) return;

      var matched = pool.filter(function (item) {
        if (cat && item.category !== cat) return false;
        if (type) {
          if (type === "free_software") {
            if (item.offer_type !== "free_software" && item.offer_type !== "freemium") return false;
          } else if (item.offer_type !== type) return false;
        }
        if (q) {
          var hay = [item.title, item.summary, item.publisher, CATS[item.category] || ""].join(" ").toLowerCase();
          if (hay.indexOf(q) === -1) return false;
        }
        if (sort === "ending" && !item.ends_at) return false;
        return true;
      });

      matched.sort(function (a, b) {
        if (sort === "trending") {
          var ea = Number(a.engagement_score || 0), eb = Number(b.engagement_score || 0);
          if (eb !== ea) return eb - ea;
        }
        if (sort === "ending") {
          return Number(a.ends_at || 0) - Number(b.ends_at || 0);
        }
        if (sort === "az") {
          return String(a.title || "").localeCompare(String(b.title || ""));
        }
        return Number(b.published_at || 0) - Number(a.published_at || 0);
      });

      if (countEl) countEl.textContent = matched.length + (matched.length === 1 ? " discovery found" : " discoveries found");
      if (matched.length) {
        resultsGrid.replaceChildren(grid(matched, 12));
        observeCards(resultsGrid);
      } else {
        resultsGrid.replaceChildren(state("No Discover listings match those filters."));
      }
    }

    host.hidden = false;
    form.addEventListener("input", apply);
    form.addEventListener("change", apply);
    form.addEventListener("submit", function (e) { e.preventDefault(); apply(); });
    if (clearBtn) {
      clearBtn.addEventListener("click", function () {
        form.reset();
        apply();
      });
    }
  }

  wireFilter();
  observeCards(document);
  var box = document.querySelector("[data-item]");
  if (box) renderItem(box);
  var feeds = document.querySelectorAll("[data-feed]");
  if (feeds.length) {
    fetch(API).then(function (r) { if (!r.ok) throw new Error(); return r.json(); }).then(function (d) {
      var list = d.items || [];
      renderFeeds(list);
      wireExplorer(list);
    }).catch(function () {
      feeds.forEach(function (t) { if (t.closest("[data-optional]") || t.hasAttribute("data-quiet")) t.replaceChildren(); else unavailable(t); });
      wireExplorer([]);
    });
  }
})();
