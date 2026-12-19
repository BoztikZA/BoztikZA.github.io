import { classifySource, describeClick, sendEvent } from "./analytics.js?v=3";
import { socialLinksMarkup } from "./social-links.js";
import { describeSong, describeVideo, mediaLinkCardMarkup } from "./media.js";
import { linkRailMarkup } from "./showcase.js";
import { downloadButtonsMarkup } from "./downloads.js";

const API = "https://deliver-api.boztik.com/api/public/spotlight";
const visitorId = (() => {
  try {
    let id = localStorage.getItem("boztik_spotlight_visitor");
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem("boztik_spotlight_visitor", id);
    }
    return id;
  } catch {
    return crypto.randomUUID();
  }
})();
const host = document.querySelector("#sp-profile-content");
const slug = new URLSearchParams(location.search).get("slug");
const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[char]));
const label = value => String(value || "").replace(/-/g, " ").replace(/\b\w/g, char => char.toUpperCase());
function safeProfileImageUrl(value) {
  if (typeof value !== "string" || value.length > 2048) return "";
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.hostname !== "deliver-api.boztik.com"
      || url.username || url.password || url.port || url.search || url.hash
      || !/^\/api\/public\/spotlight\/image\/[a-f0-9]{20}(?:\/[1-4])?$/i.test(url.pathname)) return "";
    return url.href;
  } catch {
    return "";
  }
}
const sourceHint = new URLSearchParams(location.search).get("src") || "";
const event = (profileId, type, extra = {}) => sendEvent("/event", {
  profile_id: profileId,
  type,
  visitor_id: visitorId,
  ...(type === "view" ? { source: classifySource(document.referrer, location.hostname, sourceHint) } : {}),
  ...extra,
});

function setMeta(selector, attr, value, create) {
  let el = document.head.querySelector(selector);
  if (!el && create) { el = document.createElement(create.tag); Object.entries(create.attrs).forEach(([k, v]) => el.setAttribute(k, v)); document.head.appendChild(el); }
  if (el) el.setAttribute(attr, value);
}

function applySeo(profile, mainImage, websiteUrl) {
  const name = profile.display_name;
  const url = "https://www.boztik.com/spotlight/profile.html?slug=" + encodeURIComponent(profile.slug);
  const text = String(profile.tagline || profile.description || "").replace(/\s+/g, " ").trim();
  const desc = (name + " — " + (text || "independent business") + " Discover what they offer on Boztik Spotlight, the free business directory.").slice(0, 300);
  document.title = name + " — " + label(profile.category) + " | Boztik Spotlight";
  setMeta('meta[name="description"]', "content", desc, { tag: "meta", attrs: { name: "description" } });
  setMeta('link[rel="canonical"]', "href", url, { tag: "link", attrs: { rel: "canonical" } });
  [["og:title", document.title], ["og:description", desc], ["og:url", url], ["og:type", "profile"], ["og:site_name", "Boztik Spotlight"], ["og:image", mainImage || "https://www.boztik.com/images/boztik-og.png"]]
    .forEach(([prop, value]) => setMeta('meta[property="' + prop + '"]', "content", value, { tag: "meta", attrs: { property: prop } }));
  setMeta('meta[name="twitter:card"]', "content", "summary_large_image", { tag: "meta", attrs: { name: "twitter:card" } });
  const sameAs = (Array.isArray(profile.social_links) ? profile.social_links : Object.values(profile.social_links || {})).map(link => typeof link === "string" ? link : link?.url).filter(value => typeof value === "string" && value.startsWith("https://"));
  const entity = { "@type": "Organization", name, description: text || undefined, url: websiteUrl || undefined, image: mainImage || undefined, sameAs: sameAs.length ? sameAs : undefined };
  const ld = { "@context": "https://schema.org", "@type": "ProfilePage", name: document.title, url, mainEntity: entity };
  let script = document.getElementById("sp-jsonld");
  if (!script) { script = document.createElement("script"); script.type = "application/ld+json"; script.id = "sp-jsonld"; document.head.appendChild(script); }
  script.textContent = JSON.stringify(ld);
}

function profileImages(profile) {
  const supplied = Array.isArray(profile.images) ? profile.images : [];
  const images = supplied
    .map((image, index) => ({ url: safeProfileImageUrl(image?.url), position: Number(image?.position ?? index) }))
    .filter(image => image.url);
  if (!images.length && profile.image_url) {
    const url = safeProfileImageUrl(profile.image_url);
    if (url) images.push({ url, position: 0 });
  }
  return images;
}

function renderGallery(images, name) {
  if (images.length < 2) return "";
  return `<section class="sp-profile-gallery" id="gallery" aria-label="${esc(name)} image gallery">
    <div class="sp-profile-gallery-heading"><span class="sp-kicker">A CLOSER LOOK</span><p>More from ${esc(name)}.</p></div>
    <div class="sp-profile-gallery-stage"><img id="sp-gallery-active-image" src="${esc(images[0].url)}" alt="${esc(name)} — image 1 of ${images.length}" loading="lazy" decoding="async"></div>
    <div class="sp-profile-gallery-controls" role="group" aria-label="Choose a profile image">
      ${images.map((image, index) => `<button type="button" class="sp-gallery-thumb${index === 0 ? " is-active" : ""}" data-gallery-index="${index}" aria-label="Show image ${index + 1} of ${images.length}" aria-pressed="${index === 0}"><img src="${esc(image.url)}" alt="" loading="lazy" decoding="async"></button>`).join("")}
    </div>
  </section>`;
}

function bindGallery(images, name) {
  const stageContainer = host.querySelector(".sp-profile-gallery-stage");
  let stage = stageContainer?.querySelector("#sp-gallery-active-image");
  if (!stage || !stageContainer) return;

  const fallback = document.createElement("p");
  fallback.className = "sp-gallery-fallback";
  fallback.setAttribute("role", "status");
  fallback.textContent = "This image is unavailable. Choose another thumbnail below.";

  const bindStageImage = image => {
    image.addEventListener("error", () => {
      if (image !== stage) return;
      image.hidden = true;
      if (!fallback.isConnected) stageContainer.append(fallback);
    }, { once: true });
    image.addEventListener("load", () => {
      if (image !== stage) return;
      image.hidden = false;
      fallback.remove();
    }, { once: true });
  };
  bindStageImage(stage);

  host.querySelectorAll("[data-gallery-index]").forEach(button => {
    button.addEventListener("click", () => {
      const index = Number(button.dataset.galleryIndex);
      const selected = images[index];
      if (!selected) return;

      const nextImage = document.createElement("img");
      nextImage.id = "sp-gallery-active-image";
      nextImage.alt = name + " — image " + (index + 1) + " of " + images.length;
      nextImage.loading = "lazy";
      nextImage.decoding = "async";
      bindStageImage(nextImage);
      fallback.remove();
      stage.replaceWith(nextImage);
      stage = nextImage;
      nextImage.src = selected.url;

      host.querySelectorAll("[data-gallery-index]").forEach(item => {
        const active = item === button;
        item.classList.toggle("is-active", active);
        item.setAttribute("aria-pressed", String(active));
      });
    });
  });

  host.querySelectorAll(".sp-gallery-thumb img").forEach(image => {
    image.addEventListener("error", () => {
      const button = image.closest("button");
      if (button) {
        button.hidden = true;
        button.disabled = true;
      }
    }, { once: true });
  });
}

function bindMediaArtworkFallbacks() {
  host.querySelectorAll(".sp-media-thumb img").forEach(image => {
    image.addEventListener("error", () => {
      const thumb = image.closest(".sp-media-thumb");
      if (!thumb) return;
      const fallback = document.createElement("span");
      fallback.setAttribute("aria-hidden", "true");
      fallback.textContent = thumb.dataset.platform === "spotify" ? "♫" : "▶";
      image.remove();
      thumb.classList.add("sp-media-thumb-placeholder");
      thumb.append(fallback);
    }, { once: true });
  });
}

function updateCountdown(profile) {
  const countdown = host.querySelector("[data-countdown]");
  if (!countdown) return;
  const remaining = Math.max(0, Number(countdown.dataset.countdown || 0) - Math.floor(Date.now() / 1000));
  const time = countdown.querySelector("time");
  if (time) {
    const hours = Math.floor(remaining / 3600);
    const minutes = Math.floor((remaining % 3600) / 60);
    const seconds = remaining % 60;
    time.textContent = [hours, minutes, seconds].map(value => String(value).padStart(2, "0")).join(":");
  }
  if (!remaining) {
    countdown.remove();
    const kicker = host.querySelector(".sp-profile-hero .sp-kicker");
    if (kicker) kicker.textContent = label(profile.category);
  }
}

function bindShare(profile) {
  const shareButton = host.querySelector("#sp-share-profile");
  const shareStatus = host.querySelector("#sp-share-status");
  const shareFallback = host.querySelector("#sp-share-fallback");
  const shareUrl = "https://deliver-api.boztik.com/api/public/spotlight/share/" + encodeURIComponent(profile.slug);
  shareButton?.addEventListener("click", async () => {
    const shareData = {
      title: profile.display_name + " — Boztik Spotlight",
      text: "Discover " + profile.display_name + " on Boztik Spotlight.",
      url: shareUrl
    };
    try {
      if (navigator.share) {
        await navigator.share(shareData);
        shareStatus.textContent = "Thanks for sharing.";
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
        shareStatus.textContent = "Profile link copied. Share it wherever you like.";
      } else {
        shareFallback.hidden = false;
        shareFallback.querySelector("input").value = shareUrl;
        shareFallback.querySelector("input").focus();
        shareFallback.querySelector("input").select();
        shareStatus.textContent = "Select and copy the profile link below.";
      }
    } catch (error) {
      if (error?.name !== "AbortError") {
        shareFallback.hidden = false;
        shareFallback.querySelector("input").value = shareUrl;
        shareStatus.textContent = "Copy the profile link below to share it.";
      }
    }
  });
}

const PROFILE_REQUEST_TIMEOUT_MS = 10000;

function showProfileError(message, retryable = true) {
  host.innerHTML = `<div class="sp-empty" role="alert"><h2>We couldn’t load that profile.</h2><p>${esc(message)}</p>${
    retryable
      ? '<button class="sp-button sp-button-primary" type="button" data-profile-retry>Try again</button>'
      : '<a class="sp-button sp-button-primary" href="./">Return to Spotlight</a>'
  }</div>`;
  host.querySelector("[data-profile-retry]")?.addEventListener("click", load, { once: true });
}

async function load() {
  if (!slug || !/^[a-z0-9-]{3,120}$/.test(slug)) {
    showProfileError("That profile link is invalid or incomplete.", false);
    return;
  }

  host.innerHTML = '<p class="sp-loading" role="status">Loading this profile…</p>';
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PROFILE_REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(API + "/profile/" + encodeURIComponent(slug), {
      method: "GET",
      headers: { Accept: "application/json" },
      credentials: "omit",
      signal: controller.signal
    });
    if (response.status === 404) {
      showProfileError("It may have been removed or is no longer published.", false);
      return;
    }
    if (!response.ok) throw new Error("Spotlight is temporarily unavailable.");

    let data;
    try {
      data = await response.json();
    } catch {
      throw new Error("Spotlight returned an unreadable profile response.");
    }
    const profile = data?.profile;
    if (!data || data.ok !== true || !profile || typeof profile !== "object" || Array.isArray(profile)
      || typeof profile.id !== "string" || !/^[a-f0-9]{20}$/i.test(profile.id)
      || typeof profile.slug !== "string" || profile.slug !== slug
      || typeof profile.display_name !== "string" || !profile.display_name.trim()) {
      throw new Error("Spotlight returned an invalid profile response.");
    }

    const initials = profile.display_name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase();
    const images = profileImages(profile);
    const mainImage = images[0]?.url || "";
    let websiteUrl = "";
    try {
      const url = new URL(profile.website_url);
      if (url.protocol === "https:" && !url.username && !url.password) websiteUrl = url.href;
    } catch {}
    const socialLinks = socialLinksMarkup(profile.social_links, profile.display_name, "sp-profile-social-link", true);
    applySeo(profile, mainImage, websiteUrl);
    const name = profile.display_name;
    const host_ = websiteUrl ? new URL(websiteUrl).hostname.replace(/^www\./, "") : "";
    const music = mediaLinkCardMarkup(describeSong(profile.song));
    const featuredVideo = mediaLinkCardMarkup(describeVideo(profile.video));
    const downloads = downloadButtonsMarkup(profile.download_links, { variant: "profile", profileName: name });
    const featuredLabel = !profile.featured ? ""
      : profile.featured_open_ended === true ? " · FEATURED CREATOR"
      : ` · FEATURED TODAY <span class="sp-countdown" data-countdown="${Number(profile.featured_until || 0)}">Ends in <time>--:--:--</time></span>`;

    host.innerHTML = `
      <div class="sp-profile-hero">
        <div class="sp-profile-avatar">${mainImage ? `<img src="${esc(mainImage)}" alt="${esc(name)} logo or profile photograph" loading="eager" decoding="async">` : esc(initials)}</div>
        <div class="sp-profile-hero-body">
          <p class="sp-kicker">${esc(label(profile.category))}${featuredLabel}</p>
          <h1>${esc(name)}</h1>
          ${profile.tagline ? `<p class="sp-profile-tagline">${esc(profile.tagline)}</p>` : ""}
          <div class="sp-profile-badges"><span>✓ Listed on Boztik Spotlight</span><span>Reviewed by Boztik</span></div>
          ${linkRailMarkup(profile)}
        </div>
      </div>
      <dl class="sp-profile-facts">
        <div><dt>Category</dt><dd>${esc(label(profile.category))}</dd></div>
        ${host_ ? `<div><dt>Website</dt><dd>${esc(host_)}</dd></div>` : ""}
        <div><dt>Listing</dt><dd>Boztik Spotlight</dd></div>
      </dl>
      ${downloads}
      ${renderGallery(images, profile.display_name)}
      <article class="sp-profile-about">
        <p class="sp-kicker">WHAT THEY OFFER</p>
        <h2>About ${esc(name)}</h2>
        <p>${esc(profile.description || profile.tagline || "")}</p>
        <div class="sp-profile-links">
          ${websiteUrl ? `<a href="${esc(websiteUrl)}" target="_blank" rel="noopener noreferrer" data-outbound><span>Website</span><b>↗</b></a>` : ""}
          ${socialLinks}
        </div>
      </article>
      ${music}
      ${featuredVideo}
      ${websiteUrl ? `<section class="sp-visit-band" aria-label="Visit ${esc(name)}"><div><strong>Like what you see?</strong><p>Go straight to ${esc(name)} to learn more, get in touch or buy.</p></div><a class="sp-button sp-button-primary" href="${esc(websiteUrl)}" target="_blank" rel="noopener noreferrer" data-outbound>Visit ${esc(host_)} <span aria-hidden="true">↗</span></a></section>` : ""}
      <section class="sp-share-panel" aria-label="Share this creator">
        <div><strong>Know someone who should discover this work?</strong><p>Share this Spotlight profile and help more people find them.</p></div>
        <button class="sp-share-button" type="button" id="sp-share-profile">Share this profile <span aria-hidden="true">↗</span></button>
        <p class="sp-share-status" id="sp-share-status" role="status" aria-live="polite"></p>
        <div class="sp-share-fallback" id="sp-share-fallback" hidden><label for="sp-share-url">Profile link</label><input id="sp-share-url" type="url" readonly></div>
      </section>
      <section class="sp-profile-join"><div><strong>Run a business or create something original?</strong><p>Get your own professional Spotlight profile, free during our pilot.</p></div><a class="sp-button sp-button-outline" href="submit/">Get featured for free <span aria-hidden="true">↗</span></a></section>
      <p class="sp-profile-note">Discovered on <a href="./">Boztik Spotlight</a> · Independent work deserves to be seen.</p>`;

    if (profile.featured) {
      updateCountdown(profile);
      setInterval(() => updateCountdown(profile), 1000);
    }
    event(profile.id, "view");
    bindShare(profile);
    bindGallery(images, profile.display_name);
    host.querySelector(".sp-profile-avatar img")?.addEventListener("error", event => {
      const avatar = event.currentTarget.closest(".sp-profile-avatar");
      avatar.textContent = initials;
    }, { once: true });
    bindMediaArtworkFallbacks();
    host.querySelectorAll("[data-outbound]").forEach(link => {
      link.addEventListener("click", () => event(profile.id, "click", describeClick(link, profile)));
    });
  } catch (error) {
    const message = error?.name === "AbortError"
      ? "The request took too long. Check your connection and try again."
      : "Spotlight is temporarily unavailable. Please try again in a moment.";
    showProfileError(message, true);
  } finally {
    clearTimeout(timeout);
  }
}

load();
