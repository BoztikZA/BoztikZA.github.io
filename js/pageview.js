/**
 * Boztik — first-party page-view and traffic-source counters.
 *
 * What this does: on a real page load, sends one POST with the page's key
 * (e.g. "homepage") to the Boztik Deliver Worker, which increments one
 * per-day, per-page counter (see /deliver-v3/js/api.js → fetchPageAnalytics,
 * shown in the Command Centre → Analytics → "Which pages people open").
 *
 * What this deliberately does NOT do:
 *  - no names, emails, personal data, or localStorage fingerprint
 *  - this script does not read or send IP addresses; the Worker uses the
 *    proxy-provided address only for in-memory public rate limiting and does
 *    not store it in either analytics dataset
 *  - the existing page-view counter keeps its first-party session cookie to
 *    understand page flow; traffic-source attribution uses a separate,
 *    first-party cookie shared across tabs and rotated after 30 minutes of inactivity
 *  - no third-party request of any kind
 *  - nothing is sent if the browser has Do Not Track or Global Privacy
 *    Control enabled, or if this is a Command Centre / admin page
 *
 * Session policy: boztik_anon_session is a random first-party cookie (180 days). The Worker splits it into
 * visits after 30 minutes without a page view; traffic-source attribution uses its own cookie identifier shared across tabs
 * and also rotates after 30 minutes of inactivity.
 *
 * Failure is always silent: analytics must never be able to break a page.
 */
(function () {
  "use strict";

  try {
    if (document.cookie.split(";").some(function (part) { return part.trim() === "boztik_analytics_optout=1"; })) return;
    if (navigator.doNotTrack === "1" || window.doNotTrack === "1" || navigator.globalPrivacyControl === true) return;

    var PAGE_KEYS = {
      "/": "homepage",
      "/index.html": "homepage",
      "/services.html": "services",
      "/portfolio.html": "portfolio",
      "/creative-toolkit.html": "toolkit",
      "/deliver.html": "deliver",
      "/spotlight/": "spotlight",
      "/spotlight/weekly/": "spotlight",
      "/spotlight/profile.html": "spotlight",
      "/spotlight/submit/": "spotlight_submit",
      "/guides.html": "guides",
      "/guide-photo-restoration.html": "guides",
      "/guide-object-removal.html": "guides",
      "/guide-overedited-look.html": "guides",
      "/guide-ai-vs-professional-editing.html": "guides",
      "/guide-layers-and-masks.html": "guides",
      "/guide-image-resolution-dpi.html": "guides",
      "/guide-jpeg-png-tiff.html": "guides",
      "/guide-scanning-old-photos.html": "guides",
      "/guide-faded-photo-colour-correction.html": "guides",
      "/guide-natural-portrait-retouching.html": "guides",
      "/about.html": "about",
      "/support.html": "support",
      "/contact.html": "contact",
      "/discover/": "discover",
      "/learning/": "learning",
      "/learning/resources/": "learning_resource"
    };
    var COOKIE_NAME = "boztik_anon_session";
    var SESSION_TTL_DAYS = 180;
    function readCookie(name) {
      var match = document.cookie.match(new RegExp("(?:^|; )" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "=([^;]*)"));
      if (!match) return "";
      try { return decodeURIComponent(match[1]); }
      catch (e) { return ""; } // Ignore malformed cookie data and let the tracker issue a fresh identifier.
    }
    function writeCookie(name, value, days) {
      var expires = new Date(Date.now() + days * 86400000).toUTCString();
      var secure = location.protocol === "https:" ? "; Secure" : "";
      document.cookie = name + "=" + encodeURIComponent(value) + "; expires=" + expires + "; path=/; SameSite=Lax" + secure;
    }
    function makeSessionId() {
      if (window.crypto && typeof window.crypto.getRandomValues === "function") {
        var bytes = new Uint8Array(16);
        window.crypto.getRandomValues(bytes);
        return Array.prototype.map.call(bytes, function (b) {
          return b.toString(16).padStart(2, "0");
        }).join("");
      }
      // Without a cryptographically secure random source, do not invent visitor identity.
      // Aggregate page views can still be counted without a session cookie.
      return "";
    }
    /**
     * Transport. The body is strict JSON but is sent as text/plain, which is a CORS-safelisted content type:
     * the browser sends it directly with NO preflight. (A JSON Blob via sendBeacon forces a credentialed
     * preflight that the Worker's wildcard CORS answer fails, so the browser dropped every event silently.)
     * sendBeacon's boolean only means "queued", so the fetch fallback is used only when it refuses outright.
     */
    function post(url, body) {
      var type = "text/plain;charset=UTF-8";
      try {
        if (navigator.sendBeacon && navigator.sendBeacon(url, new Blob([body], { type: type }))) return;
      } catch (e) { /* fall through to fetch */ }
      fetch(url, { method: "POST", headers: { "Content-Type": type }, body: body, keepalive: true, mode: "cors", credentials: "omit" }).catch(function () {});
    }
    function makeEventId() {
      return makeSessionId().slice(0, 24);
    }
    function trafficSessionId() {
      // Cookies are shared by tabs on this host; sessionStorage would count each tab as a separate visit.
      var idKey = "boztik_traffic_session";
      var activityKey = "boztik_traffic_last_activity";
      var now = Date.now();
      var id = readCookie(idKey);
      var lastActivity = Number(readCookie(activityKey)) || 0;
      if (!/^[a-f0-9]{32}$/.test(id) || now - lastActivity >= 30 * 60 * 1000 || now < lastActivity) {
        if (!window.crypto || typeof window.crypto.getRandomValues !== "function") return "";
        var bytes = new Uint8Array(16);
        window.crypto.getRandomValues(bytes);
        id = Array.prototype.map.call(bytes, function (b) { return b.toString(16).padStart(2, "0"); }).join("");
      }
      writeCookie(idKey, id, SESSION_TTL_DAYS);
      writeCookie(activityKey, String(now), SESSION_TTL_DAYS);
      // If browser policy blocks cookies, do not create a fresh source visit on every page load.
      if (readCookie(idKey) !== id || readCookie(activityKey) !== String(now)) return "";
      return id;
    }
    function watchTrafficActivity() {
      var activityKey = "boztik_traffic_last_activity";
      var lastWrite = Date.now();
      var mark = function () {
        var now = Date.now();
        if (now - lastWrite < 10000) return;
        writeCookie(activityKey, String(now), SESSION_TTL_DAYS);
        lastWrite = now;
      };
      ["pointerdown", "keydown", "scroll", "touchstart"].forEach(function (eventName) {
        window.addEventListener(eventName, mark, { passive: true });
      });
    }
    function sendTrafficSource(apiBaseUrl) {
      try {
        var id = trafficSessionId();
        if (!id) return;
        watchTrafficActivity();
        var referrerHost = "";
        var searchReferrer = false;
        if (document.referrer) {
          var referrer = new URL(document.referrer);
          referrerHost = referrer.hostname.toLowerCase();
          searchReferrer = ["q", "query", "p", "text"].some(function (key) {
            return referrer.searchParams.has(key);
          });
        }
        var currentParams = new URLSearchParams(location.search);
        var body = JSON.stringify({
          session_id: id,
          referrer_host: referrerHost,
          search_referrer: searchReferrer,
          utm_source: currentParams.get("utm_source"),
          utm_medium: currentParams.get("utm_medium"),
          utm_campaign: currentParams.get("utm_campaign")
        });
        post(apiBaseUrl + "/api/public/traffic-source", body);
      } catch (e) {
        /* attribution must never be able to break a page */
      }
    }

    var path = location.pathname.replace(/\/index\.html$/, "/");
    // Learning Hub: count the public catalogue, course landing pages and public resource articles only.
    // Lessons, exams, dashboards and private links (/learning/learn/, /exam/, /dashboard/, /resume/ ...) are never counted.
    var page = PAGE_KEYS[path] || (/^\/guide-[a-z0-9-]+\.html$/.test(path) ? "guides" : undefined) || (/^\/discover\/[a-z0-9-]+(\/[a-z0-9-]+)?\/$/.test(path) ? "discover" : undefined) || (/^\/learning\/courses\/[a-z0-9-]+\/$/.test(path) ? "learning_course" : undefined) || (/^\/learning\/resources\/[a-z0-9-]+\/$/.test(path) ? "learning_resource" : undefined);
    if (!page) return; // unlisted / private pages are never counted

    var sessionId = readCookie(COOKIE_NAME);
    if (!sessionId) {
      var candidateSessionId = makeSessionId();
      if (candidateSessionId) {
        writeCookie(COOKIE_NAME, candidateSessionId, SESSION_TTL_DAYS);
        // Keep aggregate page-view counting when cookies are blocked, but do not
        // invent a new visitor identity on every page load or pollute journey data.
        sessionId = readCookie(COOKIE_NAME) === candidateSessionId ? candidateSessionId : "";
      }
    }

    var host = location.hostname;
    var apiBaseUrl = (host === "localhost" || host === "127.0.0.1") ? "http://localhost:8787" : "https://deliver-api.boztik.com";
    // event_id makes a re-sent event harmless: the Worker ignores an event it has already stored.
    var body = JSON.stringify({ page: page, session_id: sessionId || undefined, event_id: makeEventId() || undefined });
    var url = apiBaseUrl + "/api/public/pageview";

    var send = function () { post(url, body); };

    sendTrafficSource(apiBaseUrl);
    if (document.readyState === "complete") send();
    else window.addEventListener("load", send, { once: true });
  } catch (e) {
    /* analytics must never break the page */
  }
})();
