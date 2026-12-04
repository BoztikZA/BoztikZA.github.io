/**
 * Boztik — important-action tracking for GA4.
 *
 * ONE event, four low-cardinality parameters, only for the links that matter to the business:
 *
 *   gtag('event', 'boztik_action', { action, destination, position, page_key })
 *
 *   action       e.g. chrome_web_store, edge_store, kofi, paypal, redbubble_store, teepublic_store, stores_page,
 *                contact_email, contact_page, portfolio_page, external_portfolio, creative_toolkit, image_inspector, services_page,
 *                creative_assistant, launchzone_listing, social_link, deliver, resource_partner, learning_hub, learning_course,
 *                guides_page, support_page, spotlight_page, spotlight_apply,
 *                photo_check_page, photo_check_run, photo_check_download, photo_check_share
 *   destination  a hostname (external links) or a path (internal links). Never a full URL, never a query
 *                string, never an email address.
 *   position     nav | hero | footer | content
 *   page_key     which Boztik page the click happened on (same keys as js/pageview.js)
 *
 * Rules this file keeps:
 *   - It only talks to the gtag() that the page already loads for the existing GA4 property. It adds no
 *     tag, no provider, no cookie and no request of its own; if gtag is missing it does nothing.
 *   - It is loaded only on the public pages that already carry GA4 — never on Deliver pages.
 *   - No personal data: no names, e-mail addresses, IPs, form content or free text.
 *   - Failure is always silent: analytics must never be able to break a page or a link.
 *
 * To read these in GA4: Reports > Engagement > Events > boztik_action. To break them down by parameter,
 * register action / destination / position / page_key as event-scoped custom dimensions
 * (Admin > Custom definitions). See the Command Centre Analytics page for the full note.
 */
(function () {
  "use strict";

  try {
    if (document.cookie.split(";").some(function (part) { return part.trim() === "boztik_analytics_optout=1"; })) return;
    var PAGE_KEYS = {
      "/photo-check.html": "tools",
      "/": "homepage",
      "/index.html": "homepage",
      "/stores.html": "stores",
      "/services.html": "services",
      "/portfolio.html": "portfolio",
      "/creative-toolkit.html": "toolkit",
      "/deliver.html": "deliver",
      "/spotlight/": "spotlight",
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
      "/privacy.html": "privacy",
      "/terms.html": "terms",
      "/learning/": "learning"
    };
    var COURSE_PATH = /^\/learning\/courses\/[a-z0-9-]+\/$/;
    var pagePath = location.pathname.replace(/\/index\.html$/, "/");
    var GUIDE_PATH = /^\/guide-[a-z0-9-]+\.html$/;
    var pageKey = PAGE_KEYS[pagePath] || (GUIDE_PATH.test(pagePath) ? "guides" : COURSE_PATH.test(pagePath) ? "learning_course" : "other");

    var EXTERNAL = {
      "chromewebstore.google.com": "chrome_web_store",
      "microsoftedge.microsoft.com": "edge_store",
      "ko-fi.com": "kofi",
      "paypal.me": "paypal",
      "paypal.com": "paypal",
      "redbubble.com": "redbubble_store",
      "teepublic.com": "teepublic_store",
      "launchzone.co": "launchzone_listing",
      "adobe.com": "resource_partner",
      "elements.envato.com": "resource_partner",
      "x.com": "social_link",
      "linkedin.com": "social_link",
      "reddit.com": "social_link",
      "github.com": "social_link"
    };
    var INTERNAL = {
      "/stores.html": "stores_page",
      "/guides.html": "guides_page",
      "/photo-check.html": "photo_check_page",
      "/support.html": "support_page",
      "/spotlight/": "spotlight_page",
      "/spotlight/submit/": "spotlight_apply",
      "/contact.html": "contact_page",
      "/portfolio.html": "portfolio_page",
      "/services.html": "services_page",
      "/creative-toolkit.html": "creative_toolkit",
      "/image-inspector.html": "image_inspector",
      "/creative-assistant.html": "creative_assistant"
    };

    var classify = function (a) {
      var href = a.getAttribute("href");
      if (!href || href.charAt(0) === "#") return null;
      var url;
      try { url = new URL(href, location.href); } catch (e) { return null; }

      if (url.protocol === "mailto:") return { action: "contact_email", destination: "email" }; // never the address itself
      if (url.protocol !== "http:" && url.protocol !== "https:") return null;

      var host = url.hostname.replace(/^www\./, "");
      var own = host === location.hostname.replace(/^www\./, "") || host === "boztik.com";
      if (own) {
        var path = url.pathname.replace(/\/index\.html$/, "/");
        if (path.indexOf("/deliver") === 0) return { action: "deliver", destination: "/deliver" };
        if (path === "/learning/") return { action: "learning_hub", destination: path }; // hub / catalogue (a #fragment is never sent)
        if (COURSE_PATH.test(path)) return { action: "learning_course", destination: path }; // one of a handful of course pages
        var internal = INTERNAL[path];
        return internal ? { action: internal, destination: path } : null;
      }
      if (/(^|\.)myportfolio\.com$/.test(host)) return { action: "external_portfolio", destination: host };
      var external = EXTERNAL[host];
      return external ? { action: external, destination: host } : null;
    };

    var positionOf = function (a) {
      if (a.closest(".navbar, nav")) return "nav";
      if (a.closest("footer")) return "footer";
      if (a.closest('[class*="hero"]')) return "hero";
      return "content";
    };

    var handle = function (event) {
      try {
        if (typeof window.gtag !== "function") return;
        if (event.type === "auxclick" && event.button !== 1) return; // middle-click opens a new tab; ignore right-click
        var a = event.target && event.target.closest ? event.target.closest("a[href]") : null;
        if (!a) return;
        var info = classify(a);
        if (!info) return;
        window.gtag("event", "boztik_action", {
          action: info.action,
          destination: info.destination,
          position: positionOf(a),
          page_key: pageKey,
          transport_type: "beacon" // survives the page unloading as the link is followed
        });
      } catch (e) {
        /* analytics must never break a link */
      }
    };

    document.addEventListener("click", handle, true);
    document.addEventListener("auxclick", handle, true);
  } catch (e) {
    /* analytics must never break the page */
  }
})();
