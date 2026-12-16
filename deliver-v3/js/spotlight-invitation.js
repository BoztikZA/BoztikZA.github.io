// Boztik Premium Discovery Notifications
// One lightweight, non-modal promotional card per browser session.
// Uses approved public Spotlight content already rendered by the homepage and the public weekly endpoint.

const SESSION_KEY = "boztik-discovery-session-v1";
const HISTORY_KEY = "boztik-discovery-history-v1";
const COOLDOWN_KEY = "boztik-discovery-cooldowns-v1";
const LAST_KEY = "boztik-discovery-last-campaign-v1";
const MAX_PER_WEEK = 5;
const SESSION_LIMIT = 3;
const WINDOW_DAYS = 7;
const DISMISS_DAYS = 7;
const CLICK_DAYS = 30;
const DISPLAY_MS = 18000;
const SESSION_GAP_MIN_MS = 75000;
const SESSION_GAP_MAX_MS = 90000;
const EXIT_MS = 320;
const WEEKLY_API = "https://deliver-api.boztik.com/api/public/spotlight/weekly";

const ICONS = {
  discover: "M4 5h16v14H4z M8 9h8 M8 13h5",
  support: "M20.8 8.6c0 5.1-8.8 10.1-8.8 10.1S3.2 13.7 3.2 8.6A4.1 4.1 0 0 1 10.6 6l1.4 1.5L13.4 6a4.1 4.1 0 0 1 7.4 2.6Z",
  spotlight: "m12 2 2.2 6.8L21 11l-6.8 2.2L12 20l-2.2-6.8L3 11l6.8-2.2L12 2Z",
  toolkit: "M4 4h16v16H4z M8 8h8v8H8z",
  learning: "m2 9 10-5 10 5-10 5L2 9Z M6 11v5c3.5 3 8.5 3 12 0v-5",
  services: "M4 4h16v16H4z M8 15l3-3 2 2 3-4",
  weekly: "M12 2 14.7 8.5 22 9l-5.5 4.5L18 21l-6-3.7L6 21l1.5-7.5L2 9l7.3-.5L12 2Z",
  join: "M12 5v14 M5 12h14"
};

const PROMOS = [
  {
    id: "discover",
    weight: 2,
    eyebrow: "Explore the Boztik ecosystem",
    title: "There's more to discover on Boztik.",
    description: "Find useful software, practical guides and digital resources selected to make everyday work easier.",
    action: "Explore Boztik",
    href: "/discover/",
    icon: "discover"
  },
  {
    id: "support",
    weight: 1,
    eyebrow: "Independent development",
    title: "Enjoying what we're building?",
    description: "Optional support helps keep useful tools, resources and learning opportunities accessible.",
    action: "Support Boztik",
    href: "/support.html",
    icon: "support"
  },
  {
    id: "spotlight",
    weight: 2,
    eyebrow: "Creator and business discovery",
    title: "Find your next favourite independent project.",
    description: "Meet makers, creators, developers and small businesses sharing what they do.",
    action: "Explore Spotlight",
    secondary: { label: "Submit your work", href: "/spotlight/submit/" },
    href: "/spotlight/",
    icon: "spotlight"
  },
  {
    id: "spotlight-join",
    weight: 2,
    eyebrow: "For creators and small businesses",
    title: "Your work deserves to be discovered.",
    description: "Share your creative work, independent project or business with the Boztik community. Applications are free and reviewed by a person.",
    action: "Submit your work",
    href: "/spotlight/submit/",
    icon: "join"
  },
  {
    id: "toolkit",
    weight: 2,
    eyebrow: "Free browser extension",
    title: "Make more of your creative workflow.",
    description: "Explore Boztik Creative Toolkit for practical image, colour and design tools inside your browser.",
    action: "Explore Creative Toolkit",
    href: "/creative-toolkit.html",
    icon: "toolkit"
  },
  {
    id: "learning",
    weight: 1,
    eyebrow: "Practical, self-paced learning",
    title: "Build skills you can put to work.",
    description: "Explore practical courses and resources covering AI productivity, cybersecurity, data and more.",
    action: "Visit the Learning Hub",
    href: "/learning/",
    icon: "learning"
  },
  {
    id: "services",
    weight: 1,
    eyebrow: "Professional creative services",
    title: "Give your images the attention they deserve.",
    description: "Explore careful photo restoration, retouching, object removal and custom image work.",
    action: "Explore Creative Services",
    href: "/services.html",
    icon: "services"
  }
];

function safeRead(storage, key, fallback) {
  try {
    const value = storage.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

function safeWrite(storage, key, value) {
  try {
    storage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function daysFromNow(days) {
  return Date.now() + days * 86400000;
}

function isExcludedPath(path) {
  const blocked = [
    /^\/learning\/learn(?:\/|$)/,
    /^\/learning\/exam(?:\/|$)/,
    /^\/learning\/dashboard(?:\/|$)/,
    /^\/learning\/resume(?:\/|$)/,
    /^\/learning\/thanks(?:\/|$)/,
    /^\/learning\/verify(?:\/|$)/,
    /^\/learning\/(?:enrol|enroll|apply|application)(?:\/|$)/,
    /^\/learning\/privacy(?:\/|$)/,
    /^\/spotlight\/submit(?:\/|$)/,
    /^\/deliver\/(?:|.*)/,
    /^\/deliver-v3(?:\/|$)/,
    /^\/command-centre(?:\/|$)/,
    /^\/admin(?:\/|$)/
  ];
  return blocked.some(pattern => pattern.test(path));
}

function isLearningApplicationPage(path) {
  if (!/^\/learning\/courses\/[^/]+(?:\/|$)/.test(path)) return false;
  return Boolean(document.querySelector("form"));
}

function hasVisibleConsentUI() {
  const selectors = '[aria-modal="true"], .fc-consent-root, .fc-dialog-overlay, .fc-dialog-container, #onetrust-consent-sdk, [data-consent-banner]';
  return Array.from(document.querySelectorAll(selectors)).some(element => {
    const style = window.getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return style.display !== "none" && style.visibility !== "hidden" && Number.parseFloat(style.opacity || "1") > 0.05 && rect.width > 0 && rect.height > 0;
  });
}

function hasActiveTask() {
  if (document.querySelector("dialog[open]") || hasVisibleConsentUI()) return true;
  const active = document.activeElement;
  if (active && typeof active.closest === "function" && active.closest("form")) return true;
  if (isLearningApplicationPage(location.pathname)) return true;
  return false;
}

function analyticsAllowed() {
  try {
    if (navigator.doNotTrack === "1" || window.doNotTrack === "1" || navigator.globalPrivacyControl === true) return false;
    return !document.cookie.split(";").some(part => part.trim() === "boztik_analytics_optout=1");
  } catch {
    return false;
  }
}

function track(eventName, promo) {
  if (!analyticsAllowed() || typeof window.gtag !== "function") return;
  try {
    window.gtag("event", eventName, {
      campaign_id: promo.id,
      campaign_type: promo.type || "discovery",
      campaign_destination: promo.href
    });
  } catch {
    // Analytics must never affect navigation or the page.
  }
}

function getCooldowns() {
  const value = readLocal(COOLDOWN_KEY, {});
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function isCoolingDown(promo) {
  const record = getCooldowns()[promo.id];
  if (!record || typeof record !== "object") return false;
  return Number(record.dismissedUntil) > Date.now() || Number(record.clickedUntil) > Date.now();
}

function setCooldown(promo, kind) {
  const cooldowns = getCooldowns();
  const record = cooldowns[promo.id] && typeof cooldowns[promo.id] === "object" ? cooldowns[promo.id] : {};
  if (kind === "dismissed") record.dismissedUntil = daysFromNow(DISMISS_DAYS);
  if (kind === "clicked") record.clickedUntil = daysFromNow(CLICK_DAYS);
  cooldowns[promo.id] = record;
  writeLocal(COOLDOWN_KEY, cooldowns);
}

function recentImpressions() {
  const cutoff = Date.now() - WINDOW_DAYS * 86400000;
  const history = readLocal(HISTORY_KEY, []);
  return Array.isArray(history) ? history.filter(value => Number.isFinite(Number(value)) && Number(value) >= cutoff) : [];
}

function canShowThisWeek() {
  return recentImpressions().length < MAX_PER_WEEK;
}

function getSessionState() {
  const value = readSession(SESSION_KEY, {});
  if (value && value.shown === true && !Number.isFinite(Number(value.count))) {
    // Honour the previous one-popup-per-session behaviour for tabs already open during rollout.
    return { count: SESSION_LIMIT, campaigns: [], nextEligibleAt: 0, legacy: true };
  }
  const count = Number(value && value.count);
  return {
    count: Number.isInteger(count) && count >= 0 ? count : 0,
    campaigns: Array.isArray(value && value.campaigns) ? value.campaigns.filter(item => typeof item === "string") : [],
    nextEligibleAt: Number(value && value.nextEligibleAt) || 0
  };
}

function recordImpression(promo) {
  const history = recentImpressions();
  history.push(Date.now());
  writeLocal(HISTORY_KEY, history);
  const session = getSessionState();
  const campaigns = Array.from(new Set([...session.campaigns, promo.id]));
  writeSession(SESSION_KEY, {
    count: Math.min(SESSION_LIMIT, session.count + 1),
    campaigns,
    nextEligibleAt: Date.now() + randomBetween(SESSION_GAP_MIN_MS, SESSION_GAP_MAX_MS)
  });
  writeLocal(LAST_KEY, promo.id);
  track("boztik_promo_view", promo);
}

function readLocal(key, fallback) {
  try { return safeRead(window.localStorage, key, fallback); } catch { return fallback; }
}
function writeLocal(key, value) {
  try { return safeWrite(window.localStorage, key, value); } catch { return false; }
}
function readSession(key, fallback) {
  try { return safeRead(window.sessionStorage, key, fallback); } catch { return fallback; }
}
function writeSession(key, value) {
  try { return safeWrite(window.sessionStorage, key, value); } catch { return false; }
}

function randomBetween(min, max) {
  return min + Math.floor(Math.random() * (max - min + 1));
}

function weightedPick(candidates) {
  if (!candidates.length) return null;
  const last = readLocal(LAST_KEY, "");
  let pool = candidates.filter(item => item.id !== last);
  if (!pool.length) pool = candidates;
  const total = pool.reduce((sum, item) => sum + Math.max(1, Number(item.weight) || 1), 0);
  let choice = Math.random() * total;
  for (const item of pool) {
    choice -= Math.max(1, Number(item.weight) || 1);
    if (choice < 0) return item;
  }
  return pool[pool.length - 1] || null;
}

function safeSpotlightImage(value, weekly) {
  if (typeof value !== "string" || value.length > 2048) return "";
  try {
    const url = new URL(value, location.origin);
    const prefix = weekly ? "/api/public/spotlight/weekly/image/" : "/api/public/spotlight/image/";
    if (url.protocol !== "https:" || url.hostname !== "deliver-api.boztik.com" || !url.pathname.startsWith(prefix)) return "";
    return url.href;
  } catch {
    return "";
  }
}

function safeProfileLink(value) {
  if (typeof value !== "string") return "";
  try {
    const url = new URL(value, location.href);
    if (url.origin !== location.origin || url.pathname !== "/spotlight/profile.html" || !/^[a-z0-9-]{3,120}$/i.test(url.searchParams.get("slug") || "")) return "";
    return url.href;
  } catch {
    return "";
  }
}

function homepageFeaturedPromo() {
  const card = document.querySelector("#hm-spotlight-grid .hm-spotlight-card[data-featured='1']");
  if (!card) return null;
  const name = card.querySelector(".hm-spotlight-card-content h3")?.textContent.trim() || "";
  const profileAnchor = card.querySelector(".hm-spotlight-card-content h3 a, .hm-spotlight-image-link");
  const href = safeProfileLink(profileAnchor?.getAttribute("href") || "");
  if (!name || !href) return null;
  const category = card.querySelector(".hm-spotlight-category")?.textContent.trim() || "Featured creator";
  const tagline = card.querySelector(".hm-spotlight-tagline")?.textContent.trim() || "";
  const image = card.querySelector(".hm-spotlight-image img.is-active");
  const imageUrl = safeSpotlightImage(image?.currentSrc || image?.getAttribute("src") || "", false);
  return {
    id: "featured-today",
    type: "featured-spotlight",
    weight: 10,
    eyebrow: "TODAY'S FEATURED SPOTLIGHT · " + category,
    title: "Meet " + name + ".",
    description: tagline ? tagline + " Discover their work and story on Boztik Spotlight." : "Discover " + name + " and the work they're sharing with the Boztik community.",
    action: "Meet the Creator",
    href: href,
    imageUrl: imageUrl,
    imageAlt: name + " — Today's Featured Spotlight",
    icon: "spotlight"
  };
}

async function weeklyPromo() {
  try {
    const response = await fetch(WEEKLY_API, { headers: { Accept: "application/json" }, credentials: "omit" });
    if (!response.ok) return null;
    const data = await response.json();
    const entry = data && data.current;
    if (!entry || typeof entry.slug !== "string" || !/^[a-z0-9-]{3,120}$/.test(entry.slug)) return null;
    const name = String(entry.display_name || "").trim();
    if (!name) return null;
    return {
      id: "spotlight-weekly",
      type: "spotlight-weekly",
      weight: 2,
      eyebrow: "SPOTLIGHT OF THE WEEK · " + String(entry.category_label || "FEATURED").toUpperCase(),
      title: "Meet this week's featured creator.",
      description: entry.tagline ? name + " — " + entry.tagline : "Discover " + name + ", this week's Spotlight of the Week.",
      action: "Discover Their Story",
      href: "/spotlight/weekly/?w=" + encodeURIComponent(entry.slug),
      imageUrl: safeSpotlightImage(entry.editorial_image_url, true),
      imageAlt: name + " — Spotlight of the Week",
      icon: "weekly"
    };
  } catch {
    return null;
  }
}

function eligiblePromos(path) {
  return PROMOS.filter(promo => {
    if (promo.id === "support" && path === "/support.html") return false;
    if (promo.id === "learning" && path.startsWith("/learning/")) return false;
    if (promo.id === "discover" && path.startsWith("/discover/")) return false;
    if (promo.id === "toolkit" && path === "/creative-toolkit.html") return false;
    if (promo.id === "services" && path === "/services.html") return false;
    if (promo.id === "spotlight" && path.startsWith("/spotlight/")) return false;
    return true;
  });
}

async function choosePromo(path) {
  const session = getSessionState();
  const alreadyShown = new Set(session.campaigns);
  const isHome = path === "/" || path === "/index.html";
  if (isHome) {
    const featured = homepageFeaturedPromo();
    if (featured && !alreadyShown.has(featured.id) && !isCoolingDown(featured)) return featured;
  }

  let candidates = eligiblePromos(path).filter(promo => !alreadyShown.has(promo.id) && !isCoolingDown(promo));
  if (path !== "/spotlight/weekly/" && path !== "/spotlight/weekly/index.html") {
    const weekly = await weeklyPromo();
    if (weekly && !alreadyShown.has(weekly.id) && !isCoolingDown(weekly)) candidates.push(weekly);
  }
  return weightedPick(candidates);
}

function adCollision(cardHeight) {
  const width = Math.min(440, Math.max(280, window.innerWidth - 28));
  const mobile = window.innerWidth <= 600;
  const right = mobile ? 14 : 22;
  const bottom = mobile ? 14 : 22;
  const leftEdge = window.innerWidth - right - width - 24;
  const rightEdge = window.innerWidth - right + 24;
  const topEdge = window.innerHeight - bottom - cardHeight - 24;
  const bottomEdge = window.innerHeight - bottom + 24;
  const selectors = "ins.adsbygoogle, iframe[id*='google_ads_iframe'], iframe[src*='doubleclick'], [data-ad-slot], [data-ad-client]";
  return Array.from(document.querySelectorAll(selectors)).some(ad => {
    const style = window.getComputedStyle(ad);
    if (style.display === "none" || style.visibility === "hidden") return false;
    const rect = ad.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2 || rect.bottom < 0 || rect.top > window.innerHeight) return false;
    return rect.right > leftEdge && rect.left < rightEdge && rect.bottom > topEdge && rect.top < bottomEdge;
  });
}

function addStyles() {
  if (document.getElementById("boztik-discovery-promo-style")) return;
  const style = document.createElement("style");
  style.id = "boztik-discovery-promo-style";
  style.textContent = [
    ".boztik-discovery-promo{position:fixed;z-index:80;right:max(22px,env(safe-area-inset-right));bottom:max(22px,env(safe-area-inset-bottom));display:grid;grid-template-columns:58px minmax(0,1fr) 30px;gap:14px;width:min(440px,calc(100vw - 36px));padding:17px 17px 16px;border:1px solid rgba(210,235,205,.18);border-radius:20px;background:linear-gradient(145deg,rgba(24,32,27,.97),rgba(8,13,10,.985));color:#f4f8f2;box-shadow:0 22px 68px rgba(0,0,0,.42),inset 0 1px rgba(255,255,255,.10);opacity:0;transform:perspective(900px) translate3d(0,22px,0) rotateX(7deg) scale(.965);filter:blur(5px);pointer-events:none;transition:opacity 420ms ease,transform 680ms cubic-bezier(.16,1,.3,1),filter 520ms ease;isolation:isolate;transform-origin:90% 100%}",
    ".boztik-discovery-promo:before{position:absolute;top:0;left:24px;right:24px;height:1px;background:linear-gradient(90deg,transparent,rgba(142,255,61,.18),rgba(142,255,61,.9),rgba(142,255,61,.18),transparent);background-size:220% 100%;content:'';animation:boztikPromoShimmer 4.8s ease-in-out infinite}",
    ".boztik-discovery-promo.is-visible{opacity:1;transform:perspective(900px) translate3d(0,0,0) rotateX(0) scale(1);filter:blur(0);pointer-events:auto;box-shadow:0 24px 76px rgba(0,0,0,.46),0 0 0 1px rgba(142,255,61,.035),inset 0 1px rgba(255,255,255,.12)}",
    ".boztik-discovery-promo.is-leaving{opacity:0;transform:perspective(900px) translate3d(0,12px,0) rotateX(-5deg) scale(.975);filter:blur(7px);pointer-events:none}",
    "@keyframes boztikPromoShimmer{0%,100%{background-position:100% 0}50%{background-position:0 0}}",
    ".boztik-discovery-promo__visual{display:grid;width:58px;height:58px;place-items:center;overflow:hidden;border:1px solid rgba(142,255,61,.25);border-radius:15px;background:linear-gradient(145deg,rgba(142,255,61,.13),rgba(142,255,61,.035));color:#b9ff91}",
    ".boztik-discovery-promo__visual img{width:100%;height:100%;object-fit:cover}",
    ".boztik-discovery-promo__visual svg{width:25px;height:25px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}",
    ".boztik-discovery-promo__body{min-width:0}",
    ".boztik-discovery-promo__eyebrow{display:block;margin:1px 0 6px;color:#a8f477;font:800 9px/1.45 Inter,system-ui,sans-serif;letter-spacing:.13em;text-transform:uppercase}",
    ".boztik-discovery-promo__title{margin:0 0 6px;color:#f5f8f3;font:750 15px/1.32 Inter,system-ui,sans-serif;letter-spacing:-.025em}",
    ".boztik-discovery-promo__description{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden;margin:0;color:#c1cbc0;font:400 11.8px/1.58 Inter,system-ui,sans-serif}",
    ".boztik-discovery-promo__links{display:flex;align-items:center;flex-wrap:wrap;gap:9px 16px;margin-top:12px}",
    ".boztik-discovery-promo__action{display:inline-flex;align-items:center;gap:7px;color:#b6ff86;font:750 11px/1.45 Inter,system-ui,sans-serif;text-decoration:none}",
    ".boztik-discovery-promo__secondary{color:#d0d9ce;font:600 10.5px/1.45 Inter,system-ui,sans-serif;text-decoration:underline;text-decoration-color:rgba(208,217,206,.4);text-underline-offset:3px}",
    ".boztik-discovery-promo__action:hover,.boztik-discovery-promo__secondary:hover{color:#e5ffd6}",
    ".boztik-discovery-promo__close{display:grid;width:30px;height:30px;place-items:center;border:1px solid rgba(255,255,255,.14);border-radius:50%;background:rgba(255,255,255,.045);color:#d1d9cf;font:400 17px/1 Arial,sans-serif;cursor:pointer;transition:background 160ms ease,border-color 160ms ease,color 160ms ease}",
    ".boztik-discovery-promo__close:hover{border-color:rgba(142,255,61,.45);background:rgba(142,255,61,.10);color:#e1ffd1}",
    ".boztik-discovery-promo a:focus-visible,.boztik-discovery-promo button:focus-visible{outline:2px solid #8eff3d;outline-offset:3px}",
    "@supports ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){.boztik-discovery-promo{background:linear-gradient(145deg,rgba(25,34,28,.88),rgba(8,13,10,.91));backdrop-filter:blur(18px) saturate(135%);-webkit-backdrop-filter:blur(18px) saturate(135%)}}",
    "@media(max-width:600px){.boztik-discovery-promo{right:max(14px,env(safe-area-inset-right));bottom:max(14px,env(safe-area-inset-bottom));width:calc(100vw - 28px);grid-template-columns:46px minmax(0,1fr) 28px;gap:10px;padding:14px 12px;border-radius:17px}.boztik-discovery-promo__visual{width:46px;height:46px;border-radius:12px}.boztik-discovery-promo__title{font-size:14px}.boztik-discovery-promo__description{font-size:11.2px}.boztik-discovery-promo__close{width:28px;height:28px}}",
    "@media(max-width:360px){.boztik-discovery-promo{grid-template-columns:38px minmax(0,1fr) 26px;gap:8px;padding:12px 10px}.boztik-discovery-promo__visual{width:38px;height:38px}.boztik-discovery-promo__eyebrow{font-size:8px}.boztik-discovery-promo__title{font-size:13px}.boztik-discovery-promo__description{font-size:10.7px}}",
    "@media(prefers-reduced-motion:reduce){.boztik-discovery-promo,.boztik-discovery-promo.is-visible,.boztik-discovery-promo.is-leaving{transition:none;animation:none;filter:none;transform:none}.boztik-discovery-promo:before{animation:none}}"
  ].join("\n");
  document.head.appendChild(style);
}

function createIcon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[name] || ICONS.discover);
  svg.appendChild(path);
  return svg;
}

function createPromoCard(promo, onDismiss, onClick) {
  const card = document.createElement("aside");
  card.className = "boztik-discovery-promo";
  card.id = "boztik-discovery-promo";
  card.setAttribute("role", "region");
  card.setAttribute("aria-label", "Boztik discovery suggestion");
  card.setAttribute("aria-live", "polite");

  const visual = document.createElement("span");
  visual.className = "boztik-discovery-promo__visual";
  if (promo.imageUrl) {
    const image = document.createElement("img");
    image.src = promo.imageUrl;
    image.alt = promo.imageAlt || "";
    image.width = 116;
    image.height = 116;
    image.loading = "lazy";
    image.decoding = "async";
    image.addEventListener("error", () => {
      visual.replaceChildren(createIcon(promo.icon));
    }, { once: true });
    visual.appendChild(image);
  } else {
    visual.appendChild(createIcon(promo.icon));
  }

  const body = document.createElement("div");
  body.className = "boztik-discovery-promo__body";
  const eyebrow = document.createElement("span");
  eyebrow.className = "boztik-discovery-promo__eyebrow";
  eyebrow.textContent = promo.eyebrow;
  const title = document.createElement("h2");
  title.className = "boztik-discovery-promo__title";
  title.textContent = promo.title;
  const description = document.createElement("p");
  description.className = "boztik-discovery-promo__description";
  description.textContent = promo.description;
  const links = document.createElement("div");
  links.className = "boztik-discovery-promo__links";

  const action = document.createElement("a");
  action.className = "boztik-discovery-promo__action";
  action.href = promo.href;
  action.append(document.createTextNode(promo.action + " "));
  const arrow = document.createElement("span");
  arrow.setAttribute("aria-hidden", "true");
  arrow.textContent = "↗";
  action.appendChild(arrow);
  action.addEventListener("click", onClick);

  links.appendChild(action);
  if (promo.secondary && promo.secondary.href && promo.secondary.label) {
    const secondary = document.createElement("a");
    secondary.className = "boztik-discovery-promo__secondary";
    secondary.href = promo.secondary.href;
    secondary.textContent = promo.secondary.label;
    secondary.addEventListener("click", onClick);
    links.appendChild(secondary);
  }

  body.append(eyebrow, title, description, links);
  const close = document.createElement("button");
  close.className = "boztik-discovery-promo__close";
  close.type = "button";
  close.setAttribute("aria-label", "Dismiss this Boztik suggestion");
  close.title = "Not now";
  close.textContent = "×";
  close.addEventListener("click", onDismiss);
  card.append(visual, body, close);
  return card;
}

export function initSpotlightInvitation() {
  const path = location.pathname.replace(/\/index\.html$/, "/") || "/";
  if (isExcludedPath(path) || document.body?.hasAttribute("data-no-promotions")) return;
  if (document.getElementById("boztik-discovery-promo")) return;

  const session = getSessionState();
  if (session.count >= SESSION_LIMIT || !canShowThisWeek()) return;

  let disposed = false;
  let shown = false;
  let timer = 0;
  let retryTimer = 0;
  let displayTimer = 0;
  let removeTimer = 0;
  let card = null;
  let activePromo = null;
  const startedAt = Date.now();
  let dueAt = session.count === 0
    ? startedAt + randomBetween(25000, 35000)
    : (session.nextEligibleAt > startedAt
      ? session.nextEligibleAt
      : startedAt + randomBetween(12000, 20000));

  const cleanup = () => {
    window.clearTimeout(timer);
    window.clearTimeout(retryTimer);
    window.clearTimeout(displayTimer);
    window.removeEventListener("scroll", onScroll);
    document.removeEventListener("keydown", onKeyDown);
  };

  const removeCard = () => {
    if (!card) return;
    const oldCard = card;
    card = null;
    oldCard.classList.remove("is-visible");
    oldCard.classList.add("is-leaving");
    window.clearTimeout(removeTimer);
    removeTimer = window.setTimeout(() => oldCard.remove(), EXIT_MS);
  };

  const dismiss = () => {
    if (disposed) return;
    disposed = true;
    cleanup();
    if (activePromo) {
      setCooldown(activePromo, "dismissed");
      track("boztik_promo_dismiss", activePromo);
    }
    removeCard();
  };

  const onKeyDown = event => {
    if (event.key === "Escape" && card) {
      event.preventDefault();
      dismiss();
    }
  };

  const onScroll = () => {
    const scrollable = document.documentElement.scrollHeight - window.innerHeight;
    const progress = scrollable > 0 ? window.scrollY / scrollable : 0;
    if (Date.now() - startedAt >= 15000 && progress >= 0.28) attemptShow();
  };

  const autoHide = () => {
    if (disposed) return;
    document.removeEventListener("keydown", onKeyDown);
    shown = false;
    removeCard();

    const latest = getSessionState();
    if (latest.count >= SESSION_LIMIT || !canShowThisWeek()) {
      disposed = true;
      cleanup();
      return;
    }

    dueAt = Math.max(Date.now(), latest.nextEligibleAt || Date.now() + SESSION_GAP_MIN_MS);
    timer = window.setTimeout(attemptShow, Math.max(0, dueAt - Date.now()));
  };

  const show = async () => {
    if (disposed || shown || document.visibilityState !== "visible") {
      if (!disposed && !shown) retryTimer = window.setTimeout(show, 5000);
      return;
    }
    if (hasActiveTask()) {
      retryTimer = window.setTimeout(show, 8000);
      return;
    }
    if (adCollision(window.innerWidth <= 600 ? 270 : 245)) {
      disposed = true;
      cleanup();
      return;
    }

    const promo = await choosePromo(path);
    if (disposed || shown || !promo || isCoolingDown(promo)) {
      disposed = true;
      cleanup();
      return;
    }

    shown = true;
    window.clearTimeout(timer);
    window.clearTimeout(retryTimer);
    window.removeEventListener("scroll", onScroll);
    addStyles();
    activePromo = promo;
    card = createPromoCard(promo, dismiss, () => {
      setCooldown(promo, "clicked");
      track("boztik_promo_click", promo);
      disposed = true;
      cleanup();
      removeCard();
    });
    card.dataset.campaignId = promo.id;
    document.body.appendChild(card);
    recordImpression(promo);
    document.addEventListener("keydown", onKeyDown);
    window.requestAnimationFrame(() => card?.classList.add("is-visible"));
    displayTimer = window.setTimeout(autoHide, DISPLAY_MS);
  };

  let attemptPending = false;
  function attemptShow() {
    if (disposed || shown || attemptPending || Date.now() < dueAt) return;
    attemptPending = true;
    window.clearTimeout(timer);
    window.clearTimeout(retryTimer);
    show().finally(() => { attemptPending = false; });
  }

  timer = window.setTimeout(attemptShow, Math.max(0, dueAt - Date.now()));
  window.addEventListener("scroll", onScroll, { passive: true });

  return { cancel: () => { disposed = true; cleanup(); removeCard(); } };
}
