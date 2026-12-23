(function () {
  "use strict";

  var section = document.querySelector("[data-discover-picks]");
  if (!section) return;

  var grid = section.querySelector("#discover-picks-grid");
  var nav = section.querySelector("[data-discover-picks-nav]");
  var prev = section.querySelector("[data-discover-picks-prev]");
  var next = section.querySelector("[data-discover-picks-next]");
  var status = section.querySelector("[data-discover-picks-status]");
  var tabsWrap = section.querySelector("[data-discover-picks-tabs]");
  var API = (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? "http://localhost:8787" : "https://deliver-api.boztik.com") + "/api/public/discover";
  var LIBRARY_URL = "/discover/data/picks.json";
  var CATS = {
    "free-games": "Free Games",
    "software-deals": "Software Deals",
    "game-deals": "Game Deals",
    "useful-software": "Useful Software",
    "free-finds": "Free Finds",
    "tech-news": "Tech News"
  };
  var TYPES = {
    free_to_keep: "Free to keep",
    free_to_play: "Free to play",
    free_software: "Free software",
    freemium: "Freemium",
    free_trial: "Free trial",
    discount: "Deal",
    free_resource: "Free tool",
    news: "News"
  };

  var groups = [];
  var page = 0;
  var timer = null;
  var transitionTimeout = null;
  var transitionFrames = [];
  var transitionVersion = 0;
  var pointerInside = section.matches ? section.matches(":hover") : false;
  var focusInside = section.contains(document.activeElement);
  var touching = null;
  var reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function safeUrl(url) {
    if (typeof url !== "string") return "";
    try {
      var parsed = new URL(url, location.href);
      return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : "";
    } catch (e) {
      return "";
    }
  }

  function detailUrl(item) {
    if (typeof item.detail_url === "string" && item.detail_url.indexOf("/discover/item/") === 0) {
      return item.detail_url;
    }
    var slug = typeof item.slug === "string" ? item.slug : "";
    return /^[a-z0-9-]{3,90}$/.test(slug) ? "/discover/item/?id=" + encodeURIComponent(slug) : "/discover/";
  }

  function formatShortDate(ts) {
    if (!ts) return "";
    try {
      return new Date(Number(ts) * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
    } catch (e) {
      return "";
    }
  }

  function hashStr(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return ((h >>> 0) % 1000000) / 1000000;
  }

  function dayKeyFromMs(ms) {
    return new Date(ms).toISOString().slice(0, 10);
  }

  function itemKey(item) {
    return String(item.slug || item.id || item.title || "").toLowerCase();
  }

  function isGaming(item) {
    return item.category === "free-games" ||
      item.category === "game-deals" ||
      (item.category === "tech-news" && /^Gaming\s*·/i.test(item.publisher || ""));
  }

  function isNews(item) {
    return item.category === "tech-news" && !/^Gaming\s*·/i.test(item.publisher || "");
  }

  function isTools(item) {
    return item.category === "useful-software" ||
      item.category === "free-finds" ||
      item.category === "software-deals";
  }

  function scoreItem(item, dayKey, nowSec, yesterdayKeys, poolSize) {
    var key = itemKey(item);
    var roll = hashStr(dayKey + ":" + key);
    var recency = 0.08;
    if (item.published_at) {
      var ageDays = Math.max(0, (nowSec - Number(item.published_at)) / 86400);
      if (ageDays <= 3) recency = 0.32;
      else if (ageDays <= 14) recency = 0.18;
      else recency = 0.06;
    }
    var relevance = 0;
    if (item.is_library === true) relevance += 0.22;
    if (item.offer_type === "free_to_keep") relevance += 0.14;
    if (item.editors_pick === true) relevance += 0.08;
    if (item.featured === true) relevance += 0.06;
    var repeatPenalty = yesterdayKeys && yesterdayKeys.has(key) && poolSize > 12 ? -0.65 : 0;
    return roll + recency + relevance + repeatPenalty;
  }

  function sortScored(pool, dayKey, nowSec, yesterdayKeys) {
    return pool.slice().sort(function (a, b) {
      var diff = scoreItem(b, dayKey, nowSec, yesterdayKeys, pool.length) -
        scoreItem(a, dayKey, nowSec, yesterdayKeys, pool.length);
      if (diff !== 0) return diff;
      return itemKey(a).localeCompare(itemKey(b));
    });
  }

  function takeUnused(ranked, used, predicate, limit) {
    var picked = [];
    for (var i = 0; i < ranked.length && picked.length < limit; i += 1) {
      var item = ranked[i];
      var key = itemKey(item);
      if (used.has(key)) continue;
      if (predicate && !predicate(item)) continue;
      used.add(key);
      picked.push(item);
    }
    return picked;
  }

  function allocateGroups(pool, dayKey, nowSec, yesterdayKeys) {
    var ranked = sortScored(pool, dayKey, nowSec, yesterdayKeys);
    var used = new Set();

    var mix = [];
    mix = mix.concat(takeUnused(ranked, used, function (it) { return it.is_library === true; }, 1));
    mix = mix.concat(takeUnused(ranked, used, isGaming, 1));
    mix = mix.concat(takeUnused(ranked, used, isNews, 1));
    if (mix.length < 3) {
      mix = mix.concat(takeUnused(ranked, used, isTools, 3 - mix.length));
    }
    if (mix.length < 3) {
      mix = mix.concat(takeUnused(ranked, used, null, 3 - mix.length));
    }

    var news = takeUnused(ranked, used, isNews, 3);
    if (news.length < 3) {
      news = news.concat(takeUnused(ranked, used, function (it) { return it.category === "tech-news"; }, 3 - news.length));
    }

    var gaming = takeUnused(ranked, used, isGaming, 3);
    var tools = takeUnused(ranked, used, isTools, 3);

    var defs = [
      { key: "mix", label: "Daily Mix", items: mix },
      { key: "news", label: "Tech & AI", items: news },
      { key: "gaming", label: "Gaming & Freebies", items: gaming },
      { key: "tools", label: "Tools & Software", items: tools }
    ];

    return defs.filter(function (g) { return g.items.length > 0; });
  }

  function buildDailyGroups(pool, nowMs) {
    if (!pool.length) return [];
    var nowSec = Math.floor(nowMs / 1000);
    var todayKey = dayKeyFromMs(nowMs);
    var yesterdayKeys = null;
    if (pool.length > 12) {
      var yKey = dayKeyFromMs(nowMs - 86400000);
      var yGroups = allocateGroups(pool, yKey, nowSec - 86400, null);
      yesterdayKeys = new Set();
      yGroups.forEach(function (g) {
        g.items.forEach(function (it) { yesterdayKeys.add(itemKey(it)); });
      });
    }
    return allocateGroups(pool, todayKey, nowSec, yesterdayKeys);
  }

  function isEligible(item, nowSec) {
    if (!item || typeof item !== "object") return false;
    if (typeof item.title !== "string" || !item.title.trim()) return false;
    if (typeof item.summary !== "string" || !item.summary.trim()) return false;
    var hasDest = (typeof item.detail_url === "string" && item.detail_url.indexOf("/discover/item/") === 0) ||
      (typeof item.slug === "string" && /^[a-z0-9-]{3,90}$/.test(item.slug));
    if (!hasDest) return false;
    if (item.starts_at && Number(item.starts_at) > nowSec && item.offer_type !== "news") return false;
    if (item.ends_at && Number(item.ends_at) <= nowSec) return false;
    return true;
  }

  function normalizeLibrary(data) {
    if (!data || !Array.isArray(data.picks)) return [];
    var approved = new Set(Array.isArray(data.approvedPicks) ? data.approvedPicks : []);
    return data.picks.filter(function (p) {
      return p && p.held !== true && typeof p.slug === "string" && p.slug.trim();
    }).map(function (p) {
      return {
        id: "lib-" + p.slug,
        slug: p.slug,
        title: p.name || p.title,
        summary: p.summary || p.description || "",
        category: p.category || "useful-software",
        offer_type: p.type || "free_software",
        publisher: p.publisher || "Boztik Discover",
        image_url: p.image_url || "",
        who: typeof p.who === "string" ? p.who : "",
        why: typeof p.why === "string" ? p.why : "",
        perspective: typeof p.perspective === "string" ? p.perspective : "",
        next_step: typeof p.next_step === "string" ? p.next_step : "",
        source_url: safeUrl(p.url),
        editors_pick: p.pick === true && approved.has(p.slug),
        featured: false,
        starts_at: null,
        ends_at: null,
        published_at: null,
        detail_url: "/discover/item/" + encodeURIComponent(p.slug) + "/",
        is_library: true
      };
    });
  }

  function mergePools(apiItems, libraryItems, nowSec) {
    var seen = new Set();
    var merged = [];
    var editorialByKey = new Map();
    libraryItems.forEach(function (item) { editorialByKey.set(itemKey(item), item); });
    apiItems.concat(libraryItems).forEach(function (item) {
      if (!isEligible(item, nowSec)) return;
      var key = itemKey(item);
      if (seen.has(key)) return;
      seen.add(key);
      var editorial = editorialByKey.get(key);
      merged.push(editorial ? Object.assign({}, item, {
        who: editorial.who,
        why: editorial.why,
        perspective: editorial.perspective,
        next_step: editorial.next_step,
        source_url: editorial.source_url
      }) : item);
    });
    return merged;
  }

  function fallbackState() {
    grid.setAttribute("aria-busy", "false");
    if (status) {
      status.setAttribute("aria-live", "polite");
      status.textContent = "Live highlights are temporarily unavailable; browse the Discover directories below.";
    }
  }

  function zeroState() {
    grid.setAttribute("aria-busy", "false");
    if (status) {
      status.setAttribute("aria-live", "polite");
      status.textContent = "No active live highlights right now; browse the evergreen Discover directories below.";
    }
  }

  function imageFor(item) {
    var box = el("div", "home-discover-picks__image");
    var img = el("img");
    img.loading = "lazy";
    img.decoding = "async";
    img.referrerPolicy = "no-referrer";
    var title = typeof item.title === "string" ? item.title : "Discover listing";
    var source = safeUrl(item.image_url);
    if (source) {
      img.src = source;
      img.alt = title;
      img.onerror = function () {
        img.onerror = null;
        img.src = "/images/boztik-mark.png";
        img.alt = "";
        box.classList.add("home-discover-picks__image--fallback");
      };
    } else {
      img.src = "/images/boztik-mark.png";
      img.alt = "";
      box.classList.add("home-discover-picks__image--fallback");
    }
    box.appendChild(img);
    return box;
  }

  function badgeTextFor(item) {
    if (item.offer_type === "free_to_keep") return "Free to keep";
    if (item.editors_pick) return "Editor’s Pick";
    if (item.featured) return "Featured";
    return TYPES[item.offer_type] || "Discover";
  }

  function metaDateFor(item) {
    if (item.ends_at) {
      var ends = formatShortDate(item.ends_at);
      return ends ? "Ends " + ends : "";
    }
    if (item.published_at) return formatShortDate(item.published_at);
    if (item.is_library) return "Evergreen guide";
    return "";
  }

  function ctaLabelFor(item) {
    if (item.offer_type === "free_to_keep") return "Claim free game";
    if (item.offer_type === "news") return "Read summary";
    return "View discovery";
  }

  function cleanSourceSummary(item) {
    var text = typeof item.summary === "string" ? item.summary.trim() : "";
    if (!text) return "";
    if (item.is_library) return text;
    text = text
      .replace(/^[^.]{1,80}\s+has shared an update on\s+[^.]+\.\s*/i, "")
      .replace(/^Key detail from [^:]+:\s*/i, "")
      .replace(/^[\d,\s]+\)\s*,?\s*/, "")
      .replace(/\s*Read the full original report via [^.]+\.\s*$/i, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) return typeof item.summary === "string" ? item.summary.trim() : "";
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  function sourceLabelFor(item) {
    if (item.is_library) return "Boztik overview";
    var pub = typeof item.publisher === "string" && item.publisher.trim() ? item.publisher.trim() : "External source";
    if (item.offer_type === "news") return "Source summary · " + pub;
    return "Listing summary · " + pub;
  }

  function hasEditorialCommentary(item) {
    return (typeof item.perspective === "string" && Boolean(item.perspective.trim())) ||
      (typeof item.why === "string" && Boolean(item.why.trim()));
  }

  function editorialNoteFor(item) {
    if (typeof item.perspective === "string" && item.perspective.trim()) {
      return item.perspective.replace(/^Boztik's view:\s*/i, "").trim();
    }
    if (typeof item.why === "string" && item.why.trim()) {
      return item.why.trim();
    }
    return "";
  }

  function verificationNoteFor(item) {
    if (item.offer_type === "free_to_keep") {
      return "Check the store listing for offer end time, platform, region and account terms before claiming.";
    }
    if (item.offer_type === "free_to_play") {
      return "Listed as free-to-play. Check the store page for platform requirements, account terms and any optional purchases.";
    }
    if (item.offer_type === "discount") {
      return "Check the store page for the current price, included edition, regional availability and offer end date.";
    }
    if (item.offer_type === "free_software") {
      return "Check the official listing for supported operating systems, licence terms and distribution format before installing.";
    }
    if (item.offer_type === "freemium" || item.offer_type === "free_resource") {
      return "Check the provider's site for free-tier scope, account requirements and privacy terms.";
    }
    if (item.offer_type === "news") {
      return "Third-party report. Open the Discover item page to read the source link and verify primary details.";
    }
    return "Open the Discover item page and original source link to confirm current terms and requirements.";
  }

  function card(item) {
    var article = el("article", "home-discover-picks__card");
    article.appendChild(imageFor(item));

    var copy = el("div", "home-discover-picks__copy");
    var meta = el("p", "home-discover-picks__meta");
    meta.appendChild(el("span", "", CATS[item.category] || "Discover"));
    var badgeCls = "home-discover-picks__badge" + (item.offer_type === "free_to_keep" ? " home-discover-picks__badge--free" : "");
    meta.appendChild(el("span", badgeCls, badgeTextFor(item)));
    copy.appendChild(meta);

    copy.appendChild(el("h3", "", typeof item.title === "string" ? item.title : "Discover listing"));
    var summaryText = cleanSourceSummary(item);
    if (summaryText) {
      copy.appendChild(el("p", "home-discover-picks__source-label", sourceLabelFor(item)));
      copy.appendChild(el("p", "home-discover-picks__summary", summaryText));
    }

    if (hasEditorialCommentary(item)) {
      var editorialBox = el("div", "home-discover-picks__editorial");
      editorialBox.appendChild(el("strong", "", "Boztik editorial note"));
      editorialBox.appendChild(el("p", "", editorialNoteFor(item)));
      copy.appendChild(editorialBox);
    } else {
      var reminderBox = el("div", "home-discover-picks__reminder");
      reminderBox.appendChild(el("strong", "", "Source & terms check"));
      reminderBox.appendChild(el("p", "", verificationNoteFor(item)));
      copy.appendChild(reminderBox);
    }

    if (item.why || item.who || item.perspective || item.next_step) {
      var insight = el("details", "home-discover-picks__insight");
      insight.appendChild(el("summary", "", "Boztik's practical take"));
      var insightBody = el("div", "home-discover-picks__insight-body");
      if (item.why) {
        insightBody.appendChild(el("strong", "", "Why it matters"));
        insightBody.appendChild(el("p", "", item.why));
      }
      if (item.who) {
        insightBody.appendChild(el("strong", "", "Who benefits"));
        insightBody.appendChild(el("p", "", item.who));
      }
      if (item.perspective) {
        insightBody.appendChild(el("strong", "", "Boztik's perspective"));
        insightBody.appendChild(el("p", "", item.perspective));
      }
      if (item.next_step) {
        insightBody.appendChild(el("strong", "", "What to do next"));
        insightBody.appendChild(el("p", "", item.next_step));
      }
      if (item.source_url) {
        var sourceLink = el("a", "", "Check the original provider");
        sourceLink.href = item.source_url;
        sourceLink.target = "_blank";
        sourceLink.rel = "noopener noreferrer";
        insightBody.appendChild(sourceLink);
      }
      insight.appendChild(insightBody);
      copy.appendChild(insight);
    }

    var pubParts = [];
    if (typeof item.publisher === "string" && item.publisher.trim()) pubParts.push(item.publisher.trim());
    var dateStr = metaDateFor(item);
    if (dateStr) pubParts.push(dateStr);
    if (pubParts.length) {
      copy.appendChild(el("p", "home-discover-picks__publisher", pubParts.join(" · ")));
    }

    var link = el("a", "home-discover-picks__cta", ctaLabelFor(item));
    link.href = detailUrl(item);
    link.appendChild(el("span", "", "↗"));
    copy.appendChild(link);
    article.appendChild(copy);
    return article;
  }

  function pageCount() {
    return groups.length;
  }

  function updateTabs() {
    if (!tabsWrap) return;
    var buttons = tabsWrap.children || [];
    for (var i = 0; i < buttons.length; i += 1) {
      var btn = buttons[i];
      var active = i === page;
      btn.setAttribute("aria-selected", active ? "true" : "false");
      if (btn.classList) {
        if (active) btn.classList.add("is-active");
        else btn.classList.remove("is-active");
      }
    }
  }

  function renderTabs() {
    if (!tabsWrap) return;
    if (groups.length <= 1) {
      tabsWrap.hidden = true;
      tabsWrap.replaceChildren();
      return;
    }
    var frag = document.createDocumentFragment();
    groups.forEach(function (group, idx) {
      var btn = el("button", "home-discover-picks__tab" + (idx === page ? " is-active" : ""), group.label);
      btn.type = "button";
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", idx === page ? "true" : "false");
      btn.addEventListener("click", function () {
        if (page === idx) return;
        page = idx;
        render(true, true);
        startTimer();
      });
      frag.appendChild(btn);
    });
    tabsWrap.replaceChildren(frag);
    tabsWrap.hidden = false;
  }

  function updateStatus(announce) {
    status.setAttribute("aria-live", announce ? "polite" : "off");
    if (groups.length <= 1) {
      status.textContent = "";
      return;
    }
    var current = groups[page];
    status.textContent = current.label + " · " + (page + 1) + " of " + pageCount();
  }

  function cancelTransition() {
    if (transitionTimeout !== null) window.clearTimeout(transitionTimeout);
    transitionTimeout = null;
    transitionFrames.forEach(function (frame) { window.cancelAnimationFrame(frame); });
    transitionFrames = [];
    transitionVersion += 1;
    grid.classList.remove("is-transitioning", "is-entering");
  }

  function render(animate, announce) {
    cancelTransition();
    if (!groups.length) {
      zeroState();
      return;
    }
    var current = groups[page] || groups[0];
    var fragment = document.createDocumentFragment();
    current.items.forEach(function (item) { fragment.appendChild(card(item)); });

    if (animate && !reducedMotion.matches) {
      var version = transitionVersion;
      grid.classList.add("is-transitioning");
      transitionTimeout = window.setTimeout(function () {
        if (version !== transitionVersion) return;
        transitionTimeout = null;
        grid.replaceChildren(fragment);
        grid.classList.remove("is-transitioning");
        grid.classList.add("is-entering");
        var firstFrame = window.requestAnimationFrame(function () {
          transitionFrames = transitionFrames.filter(function (frame) { return frame !== firstFrame; });
          if (version !== transitionVersion) return;
          var secondFrame = window.requestAnimationFrame(function () {
            transitionFrames = transitionFrames.filter(function (frame) { return frame !== secondFrame; });
            if (version === transitionVersion) grid.classList.remove("is-entering");
          });
          transitionFrames.push(secondFrame);
        });
        transitionFrames.push(firstFrame);
      }, 240);
    } else {
      grid.replaceChildren(fragment);
    }
    grid.setAttribute("aria-busy", "false");
    updateTabs();
    updateStatus(announce);
  }

  function stopTimer() {
    if (timer) window.clearInterval(timer);
    timer = null;
  }

  function canAutoplay() {
    return !pointerInside && !focusInside && document.visibilityState !== "hidden" && !reducedMotion.matches;
  }

  function startTimer() {
    stopTimer();
    if (!canAutoplay() || groups.length <= 1) return;
    timer = window.setInterval(function () {
      if (!canAutoplay()) {
        stopTimer();
        return;
      }
      page = (page + 1) % pageCount();
      render(true, false);
    }, 9000);
  }

  function resetAndRender(direction) {
    if (!groups.length) return;
    page = (page + direction + pageCount()) % pageCount();
    render(true, true);
    startTimer();
  }

  prev.addEventListener("click", function () { resetAndRender(-1); });
  next.addEventListener("click", function () { resetAndRender(1); });

  section.addEventListener("mouseenter", function () { pointerInside = true; stopTimer(); });
  section.addEventListener("mouseleave", function () { pointerInside = false; startTimer(); });
  section.addEventListener("focusin", function () { focusInside = true; stopTimer(); });
  section.addEventListener("focusout", function () {
    window.setTimeout(function () {
      focusInside = section.contains(document.activeElement);
      startTimer();
    }, 0);
  });
  section.addEventListener("keydown", function (event) {
    if (event.key === "ArrowLeft") { event.preventDefault(); resetAndRender(-1); }
    if (event.key === "ArrowRight") { event.preventDefault(); resetAndRender(1); }
  });

  section.addEventListener("touchstart", function (event) {
    if (event.touches.length === 1) touching = { x: event.touches[0].clientX, y: event.touches[0].clientY };
  }, { passive: true });
  section.addEventListener("touchend", function (event) {
    if (!touching || !event.changedTouches.length) return;
    var dx = event.changedTouches[0].clientX - touching.x;
    var dy = event.changedTouches[0].clientY - touching.y;
    touching = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) resetAndRender(dx < 0 ? 1 : -1);
  }, { passive: true });

  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden") stopTimer();
    else startTimer();
  });
  reducedMotion.addEventListener("change", startTimer);

  var FETCH_TIMEOUT_MS = 8000;

  function fetchJson(url) {
    var controller = typeof AbortController === "function" ? new AbortController() : null;
    var options = { headers: { "Accept": "application/json" }, cache: "default" };
    if (controller) options.signal = controller.signal;

    var request = fetch(url, options).then(function (response) {
      if (!response.ok) throw new Error("Unavailable");
      return response.json();
    });
    var timeoutId;
    var timeout = new Promise(function (resolve, reject) {
      timeoutId = window.setTimeout(function () {
        if (controller) controller.abort();
        reject(new Error("Discover request timed out"));
      }, FETCH_TIMEOUT_MS);
    });

    return Promise.race([request, timeout]).then(function (data) {
      window.clearTimeout(timeoutId);
      return data;
    }, function (error) {
      window.clearTimeout(timeoutId);
      throw error;
    });
  }

  Promise.all([
    fetchJson(API).catch(function () { return null; }),
    fetchJson(LIBRARY_URL).catch(function () { return null; })
  ]).then(function (results) {
    var apiData = results[0];
    var libData = results[1];
    var apiItems = apiData && Array.isArray(apiData.items) ? apiData.items : [];
    var libItems = normalizeLibrary(libData);
    var nowMs = Date.now();
    var nowSec = Math.floor(nowMs / 1000);
    var pool = mergePools(apiItems, libItems, nowSec);

    if (!apiData && !libItems.length) {
      fallbackState();
      return;
    }

    groups = buildDailyGroups(pool, nowMs);
    grid.setAttribute("aria-busy", "false");
    if (!groups.length) {
      zeroState();
      return;
    }
    nav.hidden = groups.length <= 1;
    renderTabs();
    render(false, false);
    startTimer();
  }).catch(fallbackState);
})();
