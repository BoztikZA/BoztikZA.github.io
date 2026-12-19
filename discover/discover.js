/** Boztik Discover: renders live listings from the cached public API. All API text is inserted with textContent. */
(function () {
  "use strict";
  var API = (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? "http://localhost:8787" : "https://deliver-api.boztik.com") + "/api/public/discover";
  var TYPES = { free_to_keep: "Free to keep", free_to_play: "Free to play", free_software: "Free software", freemium: "Freemium", free_trial: "Free trial", discount: "Discount", free_resource: "Free resource", news: "News" };
  var CATS = { "free-games": "Free Games", "software-deals": "Software Deals", "game-deals": "Game Deals", "useful-software": "Useful Software", "free-finds": "Free Finds", "tech-news": "Tech News", "gaming-news": "Gaming News" };
  var VERIFY_LABELS = { verified_publisher: "Verified publisher", verified_open_source: "Verified open-source", unverified_repo: "Unverified GitHub repo", needs_review: "Community project" };
  var now = function () { return Math.floor(Date.now() / 1000); };
  var REQUEST_TIMEOUT_MS = 10000;

  function fetchJsonWithTimeout(url) {
    var controller = typeof AbortController === "function" ? new AbortController() : null;
    var timer;
    var request = fetch(url, controller ? { signal: controller.signal } : undefined).then(function (response) {
      if (!response.ok) throw new Error("Discover request failed");
      return response.json();
    });
    var timeout = new Promise(function (_, reject) {
      timer = setTimeout(function () {
        if (controller) controller.abort();
        reject(new Error("Discover request timed out"));
      }, REQUEST_TIMEOUT_MS);
    });
    return Promise.race([request, timeout]).then(function (data) {
      clearTimeout(timer);
      return data;
    }, function (error) {
      clearTimeout(timer);
      throw error;
    });
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function https(url) { return typeof url === "string" && url.indexOf("https://") === 0 ? url : ""; }
  function when(ts) { return new Date(ts * 1000).toLocaleString("en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }); }
  function cleanPublisher(pub) { return String(pub || "").replace(/^(?:Mobile|OS|AI|Gaming)\s*·\s*/i, "").trim(); }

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
    if (optedOut() || !item || !item.id || String(item.id).indexOf("lib-") === 0) return;
    var key = "dc:" + type + ":" + item.id, stamp = Date.now();
    try {
      var last = Number(sessionStorage.getItem(key) || 0);
      if (type === "view" ? last : stamp - last < 3000) return;
      sessionStorage.setItem(key, String(stamp));
    } catch (e) { /* storage unavailable */ }
    var eid = "";
    try {
      var a = new Uint8Array(12);
      crypto.getRandomValues(a);
      for (var i = 0; i < a.length; i++) eid += ("0" + a[i].toString(16)).slice(-2);
    } catch (e) {
      eid = (stamp.toString(16) + Math.random().toString(16).slice(2)).replace(/[^a-f0-9]/g, "").padEnd(16, "0").slice(0, 24);
    }
    var body = JSON.stringify({ id: item.id, type: type, featured: !!item.featured, eid: eid });
    try { fetch(API + "/event", { method: "POST", headers: { "Content-Type": "text/plain;charset=UTF-8" }, body: body, keepalive: true, credentials: "omit" }).catch(function () {}); } catch (e) { /* ignore */ }
  }

  function outbound(item, label, extraClass) {
    var a = el("a", extraClass ? ("dc-btn " + extraClass) : "dc-btn", label);
    a.href = https(item.url);
    a.target = "_blank";
    a.rel = "noopener noreferrer" + (item.sponsored || item.affiliate ? " sponsored" : "");
    a.appendChild(el("span", "", " ↗")).setAttribute("aria-hidden", "true");
    a.addEventListener("click", function () { track(item, "click"); });
    return a;
  }

  function fallbackCopy(url, done) {
    var field = el("textarea");
    field.value = url;
    field.setAttribute("readonly", "");
    field.style.position = "fixed";
    field.style.opacity = "0";
    document.body.appendChild(field);
    field.select();
    var ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    field.remove();
    if (ok) done();
    return ok;
  }
  function copyShareLink(item, button) {
    var url = location.origin + detailHref(item);
    function done() { track(item, "copy"); if (button) button.textContent = "Link copied"; }
    function failed() { if (button) button.textContent = "Copy unavailable"; }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done).catch(function () { if (!fallbackCopy(url, done)) failed(); });
    else if (!fallbackCopy(url, done)) failed();
  }
  function shareButton(item) {
    var b = el("button", "dc-btn dc-share", "Share");
    b.type = "button";
    b.addEventListener("click", function () {
      var url = location.origin + detailHref(item);
      if (navigator.share) {
        navigator.share({ title: item.title, text: item.summary || ("Discover " + item.title + " on Boztik"), url: url })
          .then(function () { track(item, "share"); })
          .catch(function (err) { if (!err || err.name !== "AbortError") copyShareLink(item, b); });
      } else copyShareLink(item, b);
    });
    return b;
  }

  function isGamingNews(i) {
    return i.news_stream === "gaming" || (i.category === "tech-news" && /^Gaming\s*·/i.test(i.publisher || ""));
  }
  function isTechNews(i) {
    return i.offer_type === "news" && !isGamingNews(i);
  }
  function isSoftwareItem(i) {
    return i.offer_type !== "news" && (i.category === "useful-software" || i.category === "free-finds" || i.category === "software-deals");
  }

  function badges(item) {
    var p = el("p", "dc-badges");
    var gaming = isGamingNews(item);
    if (item.offer_type === "news") {
      p.appendChild(el("span", "dc-badge " + (gaming ? "dc-badge--gaming" : "dc-badge--cat"), gaming ? "Gaming News" : "Tech News"));
      var pubTopic = /^(Mobile|OS|AI)\s*·/i.exec(item.publisher || "");
      if (pubTopic) p.appendChild(el("span", "dc-badge", pubTopic[1].toUpperCase()));
    } else {
      if (item.software_category) p.appendChild(el("span", "dc-badge dc-badge--soft", item.software_category));
      else if (item.category && CATS[item.category]) p.appendChild(el("span", "dc-badge dc-badge--cat", CATS[item.category]));
      p.appendChild(el("span", "dc-badge dc-badge--" + item.offer_type, TYPES[item.offer_type] || "Listing"));
    }
    if (item.verification_status && VERIFY_LABELS[item.verification_status] && item.offer_type !== "news") {
      var vCls = item.verification_status === "unverified_repo" ? "dc-badge dc-badge--caution" : "dc-badge dc-badge--verified";
      p.appendChild(el("span", vCls, VERIFY_LABELS[item.verification_status]));
    }
    if (item.editors_pick) p.appendChild(el("span", "dc-badge dc-badge--pick", "Editor’s pick"));
    if (item.sponsored) p.appendChild(el("span", "dc-badge dc-badge--paid", "Sponsored"));
    if (item.affiliate) p.appendChild(el("span", "dc-badge dc-badge--paid", "Affiliate link"));
    return p;
  }

  function priceLine(item) {
    var p = el("p", "dc-price");
    if (item.offer_type === "free_to_keep") {
      p.appendChild(el("strong", "", "Free to keep"));
      if (item.original_minor && item.currency) {
        usdRate(String(item.currency).toUpperCase()).then(function (rate) {
          if (rate == null) return;
          var was = usdMoney(item.original_minor, rate);
          if (was) {
            p.appendChild(el("s", "", was));
            p.appendChild(el("span", "dc-badge dc-badge--cat", "−100%"));
          }
        });
      }
      return p;
    }
    if (item.offer_type === "free_to_play") {
      p.appendChild(el("strong", "", "Free to play"));
      return p;
    }
    if (item.price_minor == null || !item.currency) return null;
    var currency = String(item.currency).toUpperCase();
    usdRate(currency).then(function (rate) {
      if (rate == null) { p.remove(); return; }
      var current = usdMoney(item.price_minor, rate);
      if (!current) { p.remove(); return; }
      p.appendChild(el("strong", "", current));
      var was = item.original_minor > (item.price_minor || 0) ? usdMoney(item.original_minor, rate) : "";
      if (was) p.appendChild(el("s", "", was));
      if (item.discount_percent && item.discount_percent < 100) p.appendChild(el("span", "", "−" + item.discount_percent + "%"));
      if (currency !== "USD") p.appendChild(el("small", "dc-price-note", "Converted to USD via Frankfurter reference rates."));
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
    if (item.offer_type === "discount" || item.offer_type === "free_to_keep") return "Check store for end date";
    if (item.offer_type === "free_to_play") return "Ongoing free access";
    return item.published_at ? when(item.published_at) : "";
  }

  function fallbackArtwork(item) {
    var gaming = isGamingNews(item) || item.category === "free-games" || item.category === "game-deals";
    var box = el("div", "dc-fallback-art" + (gaming ? " dc-fallback-art--gaming" : ""));
    var top = el("div", "dc-fallback-art__top");
    var mark = el("img");
    mark.src = "/images/boztik-mark.png";
    mark.alt = "";
    mark.width = 24;
    mark.height = 22;
    mark.loading = "lazy";
    mark.decoding = "async";
    top.appendChild(mark);
    top.appendChild(el("span", "dc-fallback-art__tag", gaming ? "Gaming" : CATS[item.category] || "Discover"));
    box.appendChild(top);
    box.appendChild(el("span", "dc-fallback-art__pub", cleanPublisher(item.publisher) || "Boztik Discover"));
    return box;
  }

  function thumb(item, eager, wrapClass) {
    var box = el("div", wrapClass || "dc-thumb");
    var src = https(item.image_url);
    if (!src) {
      box.appendChild(fallbackArtwork(item));
      return box;
    }
    var img = el("img");
    img.alt = item.title ? (item.title + " cover") : "";
    img.width = 640;
    img.height = 360;
    img.loading = eager ? "eager" : "lazy";
    img.decoding = "async";
    img.referrerPolicy = "no-referrer";
    img.onerror = function () {
      img.onerror = null;
      box.replaceChildren(fallbackArtwork(item));
    };
    img.src = src;
    box.appendChild(img);
    return box;
  }

  var detailHref = function (item) { return item.detail_url || ("/discover/item/?id=" + encodeURIComponent(item.slug)); };

  function softwareSpecs(item) {
    var specs = [];
    if (item.publisher) specs.push(["Developer", cleanPublisher(item.publisher)]);
    if (item.licence) specs.push(["Licence", item.licence]);
    var reg = regionLabel(item.region);
    if (reg && reg !== "Availability varies by region") specs.push(["Platform", reg]);
    if (!specs.length) return null;
    var p = el("p", "dc-soft-specs");
    specs.forEach(function (pair) {
      var line = el("span");
      line.appendChild(el("strong", "", pair[0] + ": "));
      line.appendChild(document.createTextNode(pair[1]));
      p.appendChild(line);
    });
    return p;
  }

  function ctaLabel(item) {
    if (item.offer_type === "news") return "Read at " + (cleanPublisher(item.publisher) || "source");
    if (item.offer_type === "free_to_keep") {
      if (/epic/i.test(item.publisher || "")) return "Claim on Epic Games";
      if (/steam/i.test(item.publisher || "")) return "Claim on Steam";
      return "Claim free game";
    }
    if (item.offer_type === "free_to_play") return "Play on " + (cleanPublisher(item.publisher) || "store");
    if (isSoftwareItem(item)) return "Official site";
    return "View offer";
  }

  function card(item, opts) {
    opts = opts || {};
    var gaming = isGamingNews(item);
    var isLead = !!opts.lead;
    var cls = isLead ? ("dc-lead" + (gaming ? " dc-lead--gaming" : "")) : ("dc-card" + (gaming ? " dc-card--gaming" : ""));
    var a = el("article", cls);

    var showVisual = isLead || item.image_url || item.offer_type === "news" || item.category === "free-games" || item.category === "game-deals";
    if (showVisual) {
      a.appendChild(thumb(item, isLead, isLead ? "dc-lead__media" : "dc-thumb"));
    }

    var body = isLead ? el("div", "dc-lead__body") : el("div", "dc-card__body");
    body.appendChild(badges(item));
    var h = el("h3"), link = el("a", "", item.title);
    link.href = detailHref(item);
    h.appendChild(link);
    body.appendChild(h);
    if (item.summary) body.appendChild(el("p", "dc-card__summary", item.summary));
    if (item.why_useful && isSoftwareItem(item) && item.why_useful !== item.summary) {
      body.appendChild(el("p", "dc-card__summary", item.why_useful));
    }
    if (isSoftwareItem(item)) {
      var specs = softwareSpecs(item);
      if (specs) body.appendChild(specs);
    }
    var price = priceLine(item);
    if (price) body.appendChild(price);
    body.appendChild(el("p", "dc-meta", [cleanPublisher(item.publisher), dateLine(item), item.offer_type !== "news" && !isSoftwareItem(item) ? regionLabel(item.region) : ""].filter(Boolean).join(" · ")));

    if ((!(item.starts_at > now()) || item.offer_type === "news") && https(item.url)) {
      var row = el("div", "dc-actions");
      row.appendChild(outbound(item, ctaLabel(item)));
      row.appendChild(shareButton(item));
      body.appendChild(row);
    }
    a.appendChild(body);
    return a;
  }

  function renderArticleGroup(items, opts) {
    opts = opts || {};
    var wrap = el("div", "dc-grid-wrap");
    if (!items.length) return wrap;
    var start = 0;
    if (opts.lead && items.length > 0) {
      wrap.appendChild(card(items[0], { lead: true }));
      start = 1;
    }
    var rest = items.slice(start);
    if (!rest.length) return wrap;
    var gridCls = opts.gridClass ? ("dc-grid " + opts.gridClass) : "dc-grid";
    var g = el("div", gridCls);
    var limit = opts.pageSize || 12;
    var shown = Math.min(rest.length, limit);
    for (var i = 0; i < shown; i += 1) g.appendChild(card(rest[i]));
    wrap.appendChild(g);
    if (rest.length > shown) {
      var moreWrap = el("div", "dc-more");
      var btn = el("button", "dc-load-more", "Show more (" + (rest.length - shown) + " remaining)");
      btn.type = "button";
      btn.addEventListener("click", function () {
        var nextShown = Math.min(rest.length, shown + limit);
        for (var j = shown; j < nextShown; j += 1) g.appendChild(card(rest[j]));
        shown = nextShown;
        if (shown >= rest.length) moreWrap.remove();
        else btn.textContent = "Show more (" + (rest.length - shown) + " remaining)";
      });
      moreWrap.appendChild(btn);
      wrap.appendChild(moreWrap);
    }
    return wrap;
  }

  function state(message) { return el("p", "dc-state", message); }
  function unavailable(target, kind) {
    var gameFeed = kind === "free-now" || target.getAttribute("data-category") === "free-games";
    var p = state(gameFeed
      ? "Live giveaway status could not be loaded just now. Check official stores directly: "
      : "Live listings are temporarily unavailable. You can return to the Discover overview for the curated library and other sections.");
    if (gameFeed) {
      var a1 = el("a", "", "Epic Games Store free games");
      a1.href = "https://store.epicgames.com/en-US/free-games";
      a1.target = "_blank";
      a1.rel = "noopener noreferrer";
      p.appendChild(a1);
      p.appendChild(document.createTextNode(" · "));
      var a2 = el("a", "", "Steam specials");
      a2.href = "https://store.steampowered.com/search/?maxprice=free&specials=1";
      a2.target = "_blank";
      a2.rel = "noopener noreferrer";
      p.appendChild(a2);
    } else {
      p.appendChild(document.createTextNode(" "));
      var home = el("a", "", "Return to Discover");
      home.href = "/discover/";
      p.appendChild(home);
    }
    target.replaceChildren(p);
  }

  function staticSlugsSet() {
    var set = new Set();
    document.querySelectorAll(".dc-card--static[data-slug]").forEach(function (n) {
      if (n.dataset.slug) set.add(n.dataset.slug.toLowerCase());
    });
    return set;
  }

  function updateHeroPulse(live) {
    var pulse = document.querySelector("[data-discover-pulse]");
    if (!pulse) return;
    var techN = live.filter(isTechNews).length;
    var gameN = live.filter(isGamingNews).length;
    var freeN = live.filter(function (i) { return i.offer_type === "free_to_keep"; }).length;
    var softN = live.filter(isSoftwareItem).length + staticSlugsSet().size;
    var parts = [];
    if (techN) parts.push(techN + " tech " + (techN === 1 ? "story" : "stories"));
    if (gameN) parts.push(gameN + " gaming " + (gameN === 1 ? "story" : "stories"));
    if (freeN) parts.push(freeN + " free " + (freeN === 1 ? "giveaway" : "giveaways"));
    if (softN) parts.push(softN + " software picks");
    if (!parts.length) return;
    pulse.textContent = "Live today: " + parts.join(" · ");
    pulse.hidden = false;
  }

  function wireTechTopics(allTech, target) {
    var bar = document.querySelector("[data-tech-topics]");
    if (!bar || !allTech.length) return;
    bar.hidden = false;
    var buttons = bar.querySelectorAll("button[data-topic]");
    buttons.forEach(function (btn) {
      btn.addEventListener("click", function () {
        var topic = btn.getAttribute("data-topic") || "all";
        buttons.forEach(function (b) { b.classList.toggle("is-active", b === btn); });
        var filtered = topic === "all" ? allTech : allTech.filter(function (i) {
          var pub = i.publisher || "";
          if (topic === "mobile") return /^Mobile ·/i.test(pub);
          if (topic === "os") return /^OS ·/i.test(pub);
          if (topic === "ai") return /^AI ·/i.test(pub);
          return true;
        });
        if (filtered.length) target.replaceChildren(renderArticleGroup(filtered, { lead: true, pageSize: 9 }));
        else target.replaceChildren(state("No articles under this topic in today’s 24-hour briefing."));
      });
    });
  }

  function renderFeeds(items) {
    var t = now();
    var live = items.filter(function (i) { return (!i.starts_at || i.starts_at <= t || i.offer_type === "news") && (!i.ends_at || i.ends_at > t); });
    var upcoming = items.filter(function (i) { return i.starts_at > t && i.offer_type !== "news"; });
    var staticSlugs = staticSlugsSet();

    updateHeroPulse(live);

    document.querySelectorAll("[data-feed]").forEach(function (target) {
      var kind = target.getAttribute("data-feed"), cat = target.getAttribute("data-category"), list;
      var opts = { lead: false, pageSize: 12, gridClass: "" };

      if (kind === "free-now") {
        list = live.filter(function (i) { return i.offer_type === "free_to_keep" || (i.offer_type === "free_trial" && i.ends_at); }).slice(0, 9);
        opts.gridClass = "dc-grid--games";
      } else if (kind === "upcoming") {
        list = upcoming.filter(function (i) { return i.offer_type === "free_to_keep"; }).slice(0, 6);
        opts.gridClass = "dc-grid--games";
      } else if (kind === "free-to-play") {
        list = live.filter(function (i) { return i.offer_type === "free_to_play"; }).slice(0, 6);
        opts.gridClass = "dc-grid--games";
      } else if (kind === "software") {
        list = live.filter(function (i) { return isSoftwareItem(i) && !staticSlugs.has(String(i.slug || "").toLowerCase()); }).slice(0, 12);
        opts.gridClass = "dc-grid--software";
      } else if (kind === "featured") {
        list = live.filter(function (i) { return i.offer_type === "discount" || (i.featured && i.offer_type !== "news" && i.offer_type !== "free_to_keep"); }).slice(0, 6);
      } else if (kind === "news") {
        list = live.filter(isTechNews).slice(0, 10);
        opts.lead = true;
        opts.pageSize = 9;
        wireTechTopics(list, target);
      } else if (kind === "gaming") {
        list = live.filter(isGamingNews).slice(0, 10);
        opts.lead = true;
        opts.pageSize = 9;
      } else if (cat === "gaming-news") {
        list = live.filter(isGamingNews).slice(0, 10);
        opts.lead = true;
        opts.pageSize = 9;
      } else if (cat === "tech-news") {
        list = live.filter(isTechNews).slice(0, 10);
        opts.lead = true;
        opts.pageSize = 9;
      } else {
        list = live.concat(upcoming).filter(function (i) { return cat === "editors-picks" ? i.editors_pick : i.category === cat; });
      }

      var section = target.closest("[data-optional]");
      if (section) section.hidden = !list.length;

      if (list.length) {
        target.replaceChildren(renderArticleGroup(list, opts));
      } else if (target.hasAttribute("data-quiet")) {
        target.replaceChildren();
      } else if (kind === "free-now") {
        var emptyGames = state("No limited-time Steam or Epic free-to-keep giveaways are active right now. Check official pages: ");
        var ep = el("a", "", "Epic Games free games ↗");
        ep.href = "https://store.epicgames.com/en-US/free-games"; ep.target = "_blank"; ep.rel = "noopener noreferrer";
        var st = el("a", "", "Steam 100% off specials ↗");
        st.href = "https://store.steampowered.com/search/?maxprice=free&specials=1"; st.target = "_blank"; st.rel = "noopener noreferrer";
        emptyGames.appendChild(ep);
        emptyGames.appendChild(document.createTextNode(" · "));
        emptyGames.appendChild(st);
        target.replaceChildren(emptyGames);
      } else if (kind === "news") {
        target.replaceChildren(state("No technology news summaries are published right now. Check back shortly for the next 24-hour briefing."));
      } else if (kind === "gaming") {
        target.replaceChildren(state("No gaming news summaries are published right now. Check back shortly for the next 24-hour briefing."));
      } else {
        target.replaceChildren(state(target.getAttribute("data-empty") || "No confirmed listings are available right now."));
      }
    });
  }

  function renderItem(box) {
    var slug = new URLSearchParams(location.search).get("id") || "";
    function message(text) {
      var p = state(text + " ");
      var a = el("a", "", "Back to Discover");
      a.href = "/discover/";
      p.appendChild(a);
      box.replaceChildren(el("h1", "", "Discover listing"), p);
    }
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
          image: https(item.image_url) || undefined,
          publisher: { "@type": "Organization", name: "Boztik Discover" },
          mainEntityOfPage: location.href,
        });
        document.head.appendChild(ld);
      }
      if (item.image_url) art.appendChild(thumb(item, true));
      art.appendChild(badges(item));
      art.appendChild(el("h1", "", item.title));
      if (data.state === "ended") art.appendChild(state("This offer has ended. The details below are kept for reference only."));
      else if (data.state === "unconfirmed") art.appendChild(state("This offer has not been re-confirmed recently. Check the official page before relying on it."));
      else if (item.is_fallback) art.appendChild(state("Showing the latest available summary while source feeds refresh."));
      art.appendChild(el("p", "dc-lede", item.summary));
      if (item.why_useful) {
        art.appendChild(el("h2", "", "Why it is useful"));
        art.appendChild(el("p", "", item.why_useful));
      }
      var price = priceLine(item);
      if (price && data.state === "live") art.appendChild(price);
      if (data.state !== "ended" && https(item.url)) {
        var row = el("p", "dc-actions");
        row.appendChild(outbound(item, ctaLabel(item)));
        row.appendChild(shareButton(item));
        art.appendChild(row);
      }
      if (item.details) {
        art.appendChild(el("h2", "", "Good to know"));
        item.details.split(/\n{2,}/).forEach(function (para) { art.appendChild(el("p", "", para)); });
      }
      art.appendChild(el("h2", "", "Dates and source"));
      var facts = el("ul");
      [
        ["Publisher or store", cleanPublisher(item.publisher)],
        ["Category", item.software_category || (isGamingNews(item) ? "Gaming News" : CATS[item.category])],
        ["Licence", item.licence],
        ["Verification", item.verification_status && VERIFY_LABELS[item.verification_status]],
        ["Region / compatibility", regionLabel(item.region)],
        ["Starts", item.starts_at && when(item.starts_at)],
        ["Ends", item.ends_at ? when(item.ends_at) : ""],
        ["Last verified", item.last_verified_at && when(item.last_verified_at)],
      ].forEach(function (f) { if (f[1]) facts.appendChild(el("li", "", f[0] + ": " + f[1])); });
      art.appendChild(facts);
      if (item.affiliate) art.appendChild(el("p", "dc-note", "Affiliate disclosure: Boztik may earn a commission if you buy through this link, at no extra cost to you."));
      if (item.sponsored) art.appendChild(el("p", "dc-note", "This is a sponsored listing."));
      var parts = [art];
      if (data.related && data.related.length) {
        var s = el("section", "dc-section");
        var hd = el("div", "dc-head");
        hd.appendChild(el("h2", "", "Related discoveries"));
        s.appendChild(hd);
        s.appendChild(renderArticleGroup(data.related, { pageSize: 6 }));
        parts.push(s);
      }
      box.replaceChildren.apply(box, parts);
      track(item, "view");
    }).catch(function () { message("This listing could not be loaded just now."); });
  }

  function wireFilter() {
    var form = document.querySelector("[data-filter]");
    if (!form) return;
    var cards = Array.prototype.slice.call(document.querySelectorAll(".dc-card--static"));
    var none = document.querySelector("[data-no-match]");
    function apply() {
      var q = form.elements.q.value.trim().toLowerCase(), cat = form.elements.category.value, shown = 0;
      cards.forEach(function (c) {
        var ok = (!cat || c.dataset.category === cat) && (!q || c.dataset.search.indexOf(q) !== -1);
        c.hidden = !ok;
        if (ok) shown += 1;
      });
      if (none) none.hidden = shown > 0;
    }
    form.hidden = false;
    form.addEventListener("input", apply);
    form.addEventListener("change", apply);
    form.addEventListener("submit", function (e) { e.preventDefault(); });
  }

  function collectStaticLibrary() {
    var nodes = document.querySelectorAll(".dc-card--static");
    var out = [];
    nodes.forEach(function (node) {
      var link = node.querySelector("h3 a");
      if (!link) return;
      var href = link.getAttribute("href") || "";
      var slug = (href.match(/\/discover\/item\/([^/]+)\//) || [])[1] || "";
      var summaryNode = node.querySelector(".dc-card__summary");
      var badgeNode = node.querySelector(".dc-badge--soft");
      var badgeText = badgeNode ? badgeNode.textContent.toLowerCase() : "";
      var offerType = badgeText.indexOf("freemium") !== -1 ? "freemium" : badgeText.indexOf("online") !== -1 ? "free_resource" : "free_software";
      out.push({
        id: "lib-" + slug,
        slug: slug,
        detail_url: href,
        title: link.textContent || "",
        summary: summaryNode ? summaryNode.textContent || "" : "",
        publisher: "Boztik Software Library",
        category: node.dataset.category || "useful-software",
        offer_type: offerType,
        verification_status: "verified_publisher",
        editors_pick: !!node.querySelector(".dc-badge--pick"),
        published_at: 0,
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
        if (cat) {
          if (cat === "gaming-news") { if (!isGamingNews(item)) return false; }
          else if (cat === "tech-news") { if (!isTechNews(item)) return false; }
          else if (item.category !== cat) return false;
        }
        if (type) {
          if (type === "free_software") {
            if (item.offer_type !== "free_software" && item.offer_type !== "freemium") return false;
          } else if (item.offer_type !== type) return false;
        }
        if (q) {
          var hay = [item.title, item.summary, item.publisher, item.software_category || "", item.licence || "", CATS[item.category] || ""].join(" ").toLowerCase();
          if (hay.indexOf(q) === -1) return false;
        }
        if (sort === "ending" && !item.ends_at) return false;
        return true;
      });

      matched.sort(function (a, b) {
        if (sort === "ending") return Number(a.ends_at || 0) - Number(b.ends_at || 0);
        if (sort === "az") return String(a.title || "").localeCompare(String(b.title || ""));
        return Number(b.published_at || 0) - Number(a.published_at || 0);
      });

      if (countEl) countEl.textContent = matched.length + (matched.length === 1 ? " discovery found" : " discoveries found");
      if (matched.length) resultsGrid.replaceChildren(renderArticleGroup(matched, { pageSize: 12 }));
      else resultsGrid.replaceChildren(state("No Discover listings match those filters."));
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

  function wireJumpbar() {
    var bar = document.querySelector("[data-jumpbar]");
    if (!bar) return;
    var links = Array.prototype.slice.call(bar.querySelectorAll("a[data-jump]"));
    if (!links.length) return;
    function setActive(id) {
      links.forEach(function (a) {
        var on = a.getAttribute("data-jump") === id;
        a.classList.toggle("is-active", on);
        if (on) a.setAttribute("aria-current", "true");
        else a.removeAttribute("aria-current");
      });
    }
    links.forEach(function (a) {
      a.addEventListener("click", function () { setActive(a.getAttribute("data-jump")); });
    });
    if ("IntersectionObserver" in window) {
      var obs = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) setActive(entry.target.id);
        });
      }, { rootMargin: "-25% 0px -65% 0px", threshold: 0 });
      links.forEach(function (a) {
        var target = document.getElementById(a.getAttribute("data-jump") || "");
        if (target) obs.observe(target);
      });
    }
  }

  wireFilter();
  wireJumpbar();
  var box = document.querySelector("[data-item]");
  if (box) renderItem(box);

  var feeds = document.querySelectorAll("[data-feed]");
  if (feeds.length) {
    fetchJsonWithTimeout(API).then(function (d) {
      var list = d.items || [];
      renderFeeds(list);
      wireExplorer(list);
    }).catch(function () {
      feeds.forEach(function (t) {
        var kind = t.getAttribute("data-feed");
        if (t.closest("[data-optional]") || t.hasAttribute("data-quiet")) t.replaceChildren();
        else unavailable(t, kind);
      });
      wireExplorer([]);
    });
  }
})();
