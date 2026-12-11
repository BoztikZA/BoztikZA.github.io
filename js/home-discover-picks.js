(function () {
  "use strict";

  var section = document.querySelector("[data-discover-picks]");
  if (!section) return;

  var grid = section.querySelector("#discover-picks-grid");
  var nav = section.querySelector("[data-discover-picks-nav]");
  var prev = section.querySelector("[data-discover-picks-prev]");
  var next = section.querySelector("[data-discover-picks-next]");
  var status = section.querySelector("[data-discover-picks-status]");
  var API = (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? "http://localhost:8787" : "https://deliver-api.boztik.com") + "/api/public/discover";
  var CATS = { "free-games": "Free Games", "software-deals": "Software Deals", "game-deals": "Game Deals", "useful-software": "Useful Software", "free-finds": "Free Finds", "tech-news": "Tech News" };
  var items = [];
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
    var slug = typeof item.slug === "string" ? item.slug : "";
    return /^[a-z0-9-]{3,90}$/.test(slug) ? "/discover/item/?id=" + encodeURIComponent(slug) : "/discover/editors-picks/";
  }

  function fallbackState() {
    grid.setAttribute("aria-busy", "false");
    var wrap = el("div", "home-discover-picks__fallback");
    wrap.appendChild(el("p", "", "Editor’s Picks could not be loaded just now."));
    var link = el("a", "", "Browse Editor’s Picks");
    link.href = "/discover/editors-picks/";
    wrap.appendChild(link);
    grid.replaceChildren(wrap);
  }

  function zeroState() {
    grid.setAttribute("aria-busy", "false");
    var wrap = el("div", "home-discover-picks__fallback");
    wrap.appendChild(el("p", "", "No active Editor’s Picks are listed right now."));
    var link = el("a", "", "Explore Discover");
    link.href = "/discover/";
    wrap.appendChild(link);
    grid.replaceChildren(wrap);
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
      };
    } else {
      img.src = "/images/boztik-mark.png";
      img.alt = "";
      box.classList.add("home-discover-picks__image--fallback");
    }
    box.appendChild(img);
    return box;
  }

  function card(item) {
    var article = el("article", "home-discover-picks__card");
    article.appendChild(imageFor(item));

    var copy = el("div", "home-discover-picks__copy");
    var meta = el("p", "home-discover-picks__meta");
    meta.appendChild(el("span", "", CATS[item.category] || "Discover"));
    meta.appendChild(el("span", "home-discover-picks__badge", "Editor’s Pick"));
    copy.appendChild(meta);

    copy.appendChild(el("h3", "", typeof item.title === "string" ? item.title : "Discover listing"));
    if (typeof item.summary === "string" && item.summary.trim()) copy.appendChild(el("p", "home-discover-picks__summary", item.summary));
    if (typeof item.publisher === "string" && item.publisher.trim()) copy.appendChild(el("p", "home-discover-picks__publisher", item.publisher));

    var link = el("a", "home-discover-picks__cta", "View discovery");
    link.href = detailUrl(item);
    link.appendChild(el("span", "", "↗"));
    copy.appendChild(link);
    article.appendChild(copy);
    return article;
  }

  function pageCount() {
    return Math.ceil(items.length / 3);
  }

  function updateStatus(announce) {
    status.setAttribute("aria-live", announce ? "polite" : "off");
    if (items.length <= 3) {
      status.textContent = "";
      return;
    }
    status.textContent = "Group " + (page + 1) + " of " + pageCount();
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
    if (!items.length) {
      zeroState();
      return;
    }
    var start = page * 3;
    var group = items.slice(start, start + 3);
    var fragment = document.createDocumentFragment();
    group.forEach(function (item) { fragment.appendChild(card(item)); });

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
      }, 700);
    } else {
      grid.replaceChildren(fragment);
    }
    grid.setAttribute("aria-busy", "false");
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
    if (!canAutoplay() || items.length <= 3) return;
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

  fetch(API, { headers: { "Accept": "application/json" }, cache: "default" })
    .then(function (response) {
      if (!response.ok) throw new Error("Discover API unavailable");
      return response.json();
    })
    .then(function (data) {
      var now = Math.floor(Date.now() / 1000);
      if (!data || !Array.isArray(data.items)) throw new Error("Invalid Discover response");
      items = data.items.filter(function (item) {
        if (!item || item.editors_pick !== true) return false;
        if (typeof item.title !== "string" || !item.title.trim()) return false;
        if (item.starts_at && Number(item.starts_at) > now) return false;
        if (item.ends_at && Number(item.ends_at) <= now) return false;
        return true;
      });
      grid.setAttribute("aria-busy", "false");
      if (!items.length) {
        zeroState();
        return;
      }
      nav.hidden = items.length <= 3;
      render(false, false);
      startTimer();
    })
    .catch(fallbackState);
})();
