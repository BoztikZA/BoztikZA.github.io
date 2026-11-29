/* Boztik Creative Toolkit store-referral counter.
 * Counts clicks that leave Boztik for the official extension stores; it cannot
 * confirm a completed installation. Aggregate-only: no IDs, IPs, raw UA or URLs.
 */
(function () {
  "use strict";
  try {
    if (document.cookie.split(";").some(part => part.trim() === "boztik_analytics_optout=1")) return;
    if (navigator.doNotTrack === "1" || window.doNotTrack === "1" || navigator.globalPrivacyControl === true) return;
    const API = (location.hostname === "localhost" || location.hostname === "127.0.0.1") ? "http://localhost:8787" : "https://deliver-api.boztik.com";
    const STORES = new Set(["chrome_web_store", "edge_addons"]);
    const PLACEMENTS = new Set(["homepage", "creative_toolkit", "about", "support", "other"]);
    function browserFamily() {
      const ua = navigator.userAgent || "";
      if (navigator.brave) return "brave";
      if (/Edg\//.test(ua)) return "edge";
      if (/Chrome\//.test(ua) || /Chromium\//.test(ua)) return "chrome";
      return "other";
    }
    function placementOf(link) {
      const explicit = link.getAttribute("data-toolkit-placement");
      if (PLACEMENTS.has(explicit)) return explicit;
      const path = location.pathname.replace(/\/index\.html$/, "/");
      return path === "/" ? "homepage" : path === "/creative-toolkit.html" ? "creative_toolkit" : path === "/about.html" ? "about" : path === "/support.html" ? "support" : "other";
    }
    function sourceOf() {
      if (!document.referrer) return "direct";
      try {
        const host = new URL(document.referrer).hostname.toLowerCase().replace(/^www\./, "");
        if (host === "boztik.com" || host.endsWith(".boztik.com")) return "boztik_internal";
        if (host === "google.com" || host === "google.co.uk" || host === "google.co.za" || host.endsWith(".google.com") || host.endsWith(".google.co.uk") || host.endsWith(".google.co.za")) return "google";
        if (host === "bing.com" || host.endsWith(".bing.com")) return "bing";
        if (host === "reddit.com" || host.endsWith(".reddit.com")) return "reddit";
        if (host === "facebook.com" || host.endsWith(".facebook.com")) return "facebook";
        if (host === "instagram.com" || host.endsWith(".instagram.com")) return "instagram";
        if (host === "linkedin.com" || host.endsWith(".linkedin.com")) return "linkedin";
        if (host === "x.com" || host === "twitter.com" || host.endsWith(".twitter.com")) return "x";
        if (host === "youtube.com" || host === "youtu.be" || host.endsWith(".youtube.com")) return "youtube";
      } catch (_) {}
      return "other_referral";
    }
    function send(store, placement) {
      const body = JSON.stringify({ browser: browserFamily(), store, placement, source: sourceOf() });
      const url = API + "/api/public/toolkit-install-click";
      const type = "text/plain;charset=UTF-8";
      try { if (navigator.sendBeacon && navigator.sendBeacon(url, new Blob([body], { type }))) return; } catch (_) {}
      fetch(url, { method: "POST", headers: { "Content-Type": type }, body, keepalive: true, mode: "cors", credentials: "omit" }).catch(() => {});
    }
    function handle(event) {
      try {
        if (event.type === "auxclick" && event.button !== 1) return;
        const link = event.target && event.target.closest ? event.target.closest("a[data-toolkit-store]") : null;
        if (!link) return;
        const store = link.getAttribute("data-toolkit-store");
        if (!STORES.has(store)) return;
        send(store, placementOf(link));
      } catch (_) { /* never block navigation */ }
    }
    document.addEventListener("click", handle, true);
    document.addEventListener("auxclick", handle, true);
  } catch (_) {}
})();
