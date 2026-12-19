import { socialLinksMarkup } from "./social-links.js";
import { mediaChipsMarkup, mountMediaPlayers } from "./media.js";
import { featuredShowcaseMarkup, remainingFraction } from "./showcase.js";
import { adminHeaders, analyticsAllowed, trackFeaturedPlayer } from "./analytics.js";

const API = "https://deliver-api.boztik.com/api/public/spotlight";
const $ = selector => document.querySelector(selector);
const grid = $("#sp-grid");
const featuredShowcase = $("#sp-featured-showcase");
trackFeaturedPlayer(featuredShowcase);
const empty = $("#sp-empty");
const count = $("#sp-count");
const search = $("#sp-search");
const filters = $("#sp-filters");
const loadMore = $("#sp-load-more");
const loadStatus = $("#sp-load-status");

let profiles = [];
let category = "all";
let nextCursor = null;
let loading = false;
let loaded = false;
let lastFailedReset = false;
let lastFailedMore = false;
let requestNumber = 0;
let controller = null;
let searchTimer;
const impressionsSent = new Set();

const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[char]));
const label = value => String(value || "").replace(/-/g, " ").replace(/\b\w/g, char => char.toUpperCase());

function renderFeaturedShowcase(profile) {
  if (!profile) { featuredShowcase.hidden = true; featuredShowcase.innerHTML = ""; return; }
  featuredShowcase.innerHTML = featuredShowcaseMarkup(profile);
  featuredShowcase.hidden = false;
  mountMediaPlayers(featuredShowcase);
}

function card(profile) {
  const initials = profile.display_name.split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase();
  const platformIcons = socialLinksMarkup(profile.social_links, profile.display_name, "sp-social-link");
  const featured = profile.featured
    ? (profile.featured_open_ended === true
      ? `<span class="sp-featured">FEATURED CREATOR</span>`
      : `<span class="sp-featured">FEATURED TODAY</span><span class="sp-countdown" data-countdown="${Number(profile.featured_until || 0)}">Ends in <time>--:--:--</time></span>`)
    : Date.now() / 1000 - profile.created_at < 604800 ? '<span class="sp-new">JUST ADDED</span>' : "";

  return `<article class="sp-card" data-profile-id="${esc(profile.id)}" data-featured="${profile.featured ? "1" : "0"}">
    ${featured}
    <div class="sp-card-top">
      <div class="sp-avatar" data-initials="${esc(initials)}" aria-hidden="true">${profile.image_url ? `<img src="${esc(profile.image_url)}" alt="" loading="lazy" decoding="async">` : esc(initials)}</div>
      <div><h3 class="sp-card-name">${esc(profile.display_name)}</h3><span class="sp-card-category">${esc(label(profile.category))}</span></div>
    </div>
    ${profile.tagline ? `<h3 class="sp-card-offer">${esc(profile.tagline)}</h3>` : ""}
    <p>${esc(profile.description)}</p>
    ${mediaChipsMarkup(profile)}
    <div class="sp-card-foot">
      ${platformIcons ? `<span class="sp-card-platforms" aria-label="Social profiles">${platformIcons}</span>` : ""}
      <a class="sp-card-link" href="profile.html?slug=${encodeURIComponent(profile.slug)}">See what they offer ↗</a>
      <button class="sp-card-share" type="button" data-share-slug="${esc(profile.slug)}" data-share-name="${esc(profile.display_name)}" aria-label="Share ${esc(profile.display_name)}'s Spotlight profile">Share ↗</button>
    </div>
    <p class="sp-card-share-status" role="status" aria-live="polite"></p>
  </article>`;
}

function updateCountdowns() {
  const timestamp = Math.floor(Date.now() / 1000);
  document.querySelectorAll("[data-countdown]").forEach(element => {
    const remaining = Math.max(0, Number(element.dataset.countdown || 0) - timestamp);
    const time = element.querySelector("time");
    element.closest(".sp-featured-shell")?.style.setProperty("--sp-remaining", remainingFraction(element.dataset.countdown, timestamp).toFixed(4));
    if (time) {
      const hours = Math.floor(remaining / 3600);
      const minutes = Math.floor((remaining % 3600) / 60);
      const seconds = remaining % 60;
      time.textContent = [hours, minutes, seconds].map(value => String(value).padStart(2, "0")).join(":");
    }
    if (!remaining) {
      const profileCard = element.closest(".sp-card");
      if (profileCard) {
        profileCard.dataset.featured = "0";
        profileCard.querySelector(".sp-featured")?.remove();
      }
      if (element.closest("#sp-featured-showcase")) {
        const showcase = element.closest("#sp-featured-showcase");
        if (showcase) { showcase.hidden = true; showcase.innerHTML = ""; }
      }
      element.remove();
    }
  });
}

function trackImpressions() {
  if (!analyticsAllowed()) return;
  const cards = [...grid.querySelectorAll('[data-featured="1"]')];
  const send = element => {
    const profileId = element.dataset.profileId;
    if (impressionsSent.has(profileId)) return;
    impressionsSent.add(profileId);
    fetch(API + "/impression", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...adminHeaders() },
      body: JSON.stringify({ event_id: crypto.randomUUID().replace(/-/g, ""), profile_id: profileId }),
      keepalive: true
    }).catch(() => {});
  };

  if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver(entries => entries.forEach(entry => {
      if (entry.isIntersecting) {
        send(entry.target);
        observer.unobserve(entry.target);
      }
    }), { threshold: 0.35 });
    cards.forEach(element => observer.observe(element));
  } else {
    cards.forEach(send);
  }
}

function render() {
  const showFeatured = category === "all" && !search.value.trim();
  const featuredProfile = showFeatured ? profiles.find(profile => profile.featured) : null;
  renderFeaturedShowcase(featuredProfile);
  grid.innerHTML = profiles.map(card).join("");
  grid.hidden = profiles.length === 0;
  empty.hidden = profiles.length > 0 || !loaded || lastFailedReset;
  if (!empty.hidden) {
    const filtered = Boolean(document.querySelector("#sp-search")?.value.trim())
      || (document.querySelector("#sp-filters .is-active")?.dataset.category || "all") !== "all";
    empty.querySelector("h3").textContent = filtered ? "No matches just yet." : "Be the first featured business.";
    empty.querySelector("p").textContent = filtered
      ? "Try another search or category, or be one of the first to join."
      : "New profiles are added as they are approved. Apply now to get your logo, a clear description of what you offer and a direct link to your website on Boztik, free.";
    empty.querySelector("a").textContent = "Get featured for free ↗";
  }
  count.textContent = profiles.length
    ? `Showing ${profiles.length} ${profiles.length === 1 ? "profile" : "profiles"}`
    : lastFailedReset ? "Directory unavailable" : (document.querySelector("#sp-search")?.value.trim() ? "No profiles found" : "Profiles coming soon");
  trackImpressions();
  updateCountdowns();
}

function updateLoadControls() {
  loadMore.hidden = profiles.length === 0 && !lastFailedReset;
  loadMore.disabled = loading;
  loadMore.textContent = loading
    ? "Loading profiles…"
    : lastFailedReset ? "Retry loading Spotlight"
      : lastFailedMore ? "Retry loading more profiles"
        : "Load more profiles";
  if (!loading && !lastFailedReset && !nextCursor && profiles.length) {
    loadMore.hidden = true;
    loadStatus.textContent = "You’re all caught up.";
  } else if (nextCursor && !loading) {
    loadMore.hidden = false;
    loadStatus.textContent = "";
  }
}

async function load(reset = true) {
  if (loading && !reset) return;
  if (reset) {
    requestNumber += 1;
    controller?.abort();
    controller = new AbortController();
    loading = false;
    loaded = false;
    profiles = [];
    nextCursor = null;
    lastFailedReset = false;
    lastFailedMore = false;
    render();
  }

  const thisRequest = requestNumber;
  const thisController = controller || new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    thisController.abort();
  }, 10000);
  loading = true;
  loadStatus.textContent = reset ? "Loading profiles…" : "Loading more profiles…";
  updateLoadControls();

  const url = new URL(API);
  url.searchParams.set("limit", "30");
  if (category !== "all") url.searchParams.set("category", category);
  const query = search.value.trim().slice(0, 80);
  if (query) url.searchParams.set("q", query);
  if (!reset && nextCursor) url.searchParams.set("cursor", nextCursor);

  try {
    const response = await fetch(url, { headers: { Accept: "application/json" }, signal: thisController.signal });
    if (!response.ok) throw new Error("Spotlight is temporarily unavailable.");
    const data = await response.json();
    if (thisRequest !== requestNumber) return;
    if (!data || data.ok !== true || !Array.isArray(data.profiles)
      || !(data.next_cursor === null || typeof data.next_cursor === "string" || typeof data.next_cursor === "undefined")) {
      throw new Error("Spotlight returned an invalid directory response.");
    }
    const incoming = data.profiles.filter(profile =>
      profile && typeof profile === "object" && !Array.isArray(profile)
      && typeof profile.id === "string" && profile.id.trim()
      && typeof profile.slug === "string" && profile.slug.trim()
      && typeof profile.display_name === "string" && profile.display_name.trim()
    );
    if (data.profiles.length > 0 && incoming.length === 0) {
      throw new Error("Spotlight returned no usable profile records.");
    }
    const seen = new Set(profiles.map(profile => profile.id));
    for (const profile of incoming) {
      if (!seen.has(profile.id)) {
        profiles.push({
          ...profile,
          display_name: profile.display_name.trim(),
          tagline: typeof profile.tagline === "string" ? profile.tagline : "",
          description: typeof profile.description === "string" ? profile.description : "",
          category: typeof profile.category === "string" && profile.category ? profile.category : "other",
          created_at: Number.isFinite(Number(profile.created_at)) ? Number(profile.created_at) : 0,
          social_links: profile.social_links && typeof profile.social_links === "object" && !Array.isArray(profile.social_links) ? profile.social_links : {},
          featured: profile.featured === true
        });
        seen.add(profile.id);
      }
    }
    nextCursor = typeof data.next_cursor === "string" && data.next_cursor ? data.next_cursor : null;
    loaded = true;
    lastFailedReset = false;
    lastFailedMore = false;
    render();
    loadStatus.textContent = nextCursor ? "More profiles are available." : "You’re all caught up.";
  } catch (error) {
    if ((!timedOut && error?.name === "AbortError") || thisRequest !== requestNumber) return;
    lastFailedReset = reset;
    lastFailedMore = !reset;
    loadStatus.textContent = reset
      ? "Spotlight is taking a short break. Please retry."
      : "Could not load more profiles. Your current results are still available.";
    if (reset) {
      grid.innerHTML = '<div class="sp-loading">Spotlight is taking a short break. Please try again.</div>';
      grid.hidden = false;
      empty.hidden = true;
      count.textContent = "Directory unavailable";
    }
  } finally {
    clearTimeout(timeout);
    if (thisRequest === requestNumber) {
      loading = false;
      updateLoadControls();
    }
  }
}

grid.addEventListener("error", event => {
  const image = event.target;
  if (!(image instanceof HTMLImageElement) || !image.closest(".sp-avatar")) return;
  const avatar = image.closest(".sp-avatar");
  avatar.textContent = avatar.dataset.initials || "";
}, true);

grid.addEventListener("click", async event => {
  const button = event.target.closest("button[data-share-slug]");
  if (!button) return;
  const slug = button.dataset.shareSlug;
  const name = button.dataset.shareName || "this creator";
  const status = button.closest(".sp-card")?.querySelector(".sp-card-share-status");
  const url = "https://deliver-api.boztik.com/api/public/spotlight/share/" + encodeURIComponent(slug);
  try {
    if (navigator.share) {
      await navigator.share({ title: name + " — Boztik Spotlight", text: "Discover " + name + " on Boztik Spotlight.", url });
      if (status) status.textContent = "Thanks for sharing.";
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url);
      if (status) status.textContent = "Profile share link copied.";
    } else if (status) status.textContent = "Copy this link: " + url;
  } catch (error) {
    if (error?.name !== "AbortError" && status) status.textContent = "Copy this link: " + url;
  }
});

filters.addEventListener("click", event => {
  const button = event.target.closest("button[data-category]");
  if (!button || loading) return;
  category = button.dataset.category;
  filters.querySelectorAll("button").forEach(item => item.classList.toggle("is-active", item === button));
  load(true);
});

search.addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => load(true), 250);
});

loadMore.addEventListener("click", () => {
  if (lastFailedReset) load(true);
  else load(false);
});

load();
setInterval(updateCountdowns, 1000);
