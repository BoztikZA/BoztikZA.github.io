/**
 * Boztik Spotlight — Homepage Featured Creators Carousel & Editorial Creator of the Week.
 *
 * Rules enforced:
 *  - Max 4 visible profiles in the Featured Creators carousel.
 *  - Auto-rotates only when > 4 eligible profiles exist and prefers-reduced-motion is not set.
 *  - Pauses on hover and keyboard focus.
 *  - Never invents featured creators, testimonials, or Premium badges.
 *  - Escapes/uses textContent for all API values and validates external links.
 */
import {
  fetchFeaturedProfiles,
  fetchWeeklyFeature,
  normalizeTier,
  safeHttpsUrl,
  safeSpotlightImageUrl,
} from "./services/spotlight-api.js";
import { cleanSpotlightText, truncateSpotlightText, categoryLabel, initials } from "./home-cards.js";

const PAGE_SIZE = 4;
const ROTATE_MS = 7000;
const BOZTIK_APP_DOWNLOAD_URL = "creative-toolkit.html";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function buildPremiumCard(profile) {
  const tier = normalizeTier(profile);
  const name = String(profile.display_name || profile.name || "").trim();
  const slug = typeof profile.slug === "string" && /^[a-z0-9-]{3,120}$/.test(profile.slug) ? profile.slug : "";
  const profileUrl = slug ? `spotlight/profile.html?slug=${encodeURIComponent(slug)}&src=home_showcase` : "spotlight/";
  const category = categoryLabel(profile.category) || "Creator";
  const descRaw = cleanSpotlightText(profile.tagline || profile.description || "");
  const description = descRaw
    ? truncateSpotlightText(descRaw, 150)
    : `Reviewed ${category.toLowerCase()} profile on Boztik Spotlight.`;
  const imageUrl = safeSpotlightImageUrl(profile.image_url);
  const websiteUrl = safeHttpsUrl(profile.website_url);

  const card = el("article", "sp-premium-card");
  card.dataset.tier = tier;

  const media = el("div", "sp-premium-card__media");
  if (imageUrl) {
    const img = document.createElement("img");
    img.src = imageUrl;
    img.alt = `${name} — ${category}`;
    img.loading = "lazy";
    img.decoding = "async";
    img.width = 480;
    img.height = 300;
    img.onerror = () => {
      media.replaceChildren(el("div", "sp-premium-card__initials", initials(name)));
      media.append(badge);
    };
    media.append(img);
  } else {
    media.append(el("div", "sp-premium-card__initials", initials(name)));
  }

  const badge = el(
    "span",
    `sp-tier-badge sp-premium-card__badge ${tier === "premium" ? "sp-tier-badge--premium" : "sp-tier-badge--featured"}`,
    tier === "premium" ? "Premium" : "Featured"
  );
  media.append(badge);

  const body = el("div", "sp-premium-card__body");
  body.append(el("span", "sp-premium-card__cat", category));

  const heading = el("h4", "sp-premium-card__name");
  const titleLink = el("a", "", name);
  titleLink.href = profileUrl;
  heading.append(titleLink);
  body.append(heading);
  body.append(el("p", "sp-premium-card__desc", description));

  const foot = el("div", "sp-premium-card__foot");
  const cta = el("a", "sp-premium-card__link", "View profile →");
  cta.href = profileUrl;
  foot.append(cta);

  const extWrap = el("div", "sp-premium-card__links");
  if (websiteUrl) {
    const web = el("a", "sp-premium-card__ext", "Website");
    web.href = websiteUrl;
    web.target = "_blank";
    web.rel = "noopener noreferrer nofollow";
    web.setAttribute("aria-label", `Visit ${name}'s website (opens in a new tab)`);
    extWrap.append(web);
  }
  if (extWrap.children.length) foot.append(extWrap);

  body.append(foot);
  card.append(media, body);
  return card;
}

async function mountFeaturedCreators(host) {
  const result = await fetchFeaturedProfiles();
  const profiles = result.profiles || [];
  // Prefer verified Premium profiles; if the live backend does not yet return separate tier metadata,
  // display currently featured profiles honestly with their actual Featured badge.
  const premiumOnly = profiles.filter((p) => normalizeTier(p) === "premium");
  const showcaseList = premiumOnly.length > 0 ? premiumOnly : profiles;
  const showingPremium = premiumOnly.length > 0;

  host.replaceChildren();
  const section = el("div", "sp-premium-showcase");

  const head = el("div", "sp-premium-showcase__head");
  const intro = el("div");
  intro.append(
    el("p", "sp-premium-showcase__kicker", showingPremium ? "PREMIUM SHOWCASE" : "SPOTLIGHT FEATURED CREATORS"),
    el("h3", "sp-premium-showcase__title", "Spotlight Featured Creators"),
    el(
      "p",
      "sp-premium-showcase__sub",
      showingPremium
        ? "Explore active Premium members reviewed and published on Boztik Spotlight. Up to four profiles appear at once."
        : "Explore currently featured, human-reviewed creators and independent businesses on Boztik Spotlight."
    )
  );
  head.append(intro);

  const pages = Math.max(1, Math.ceil(showcaseList.length / PAGE_SIZE));
  let page = 0;
  let paused = false;
  let timer = null;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const controls = el("div", "sp-premium-showcase__controls");
  const prevBtn = el("button", "sp-carousel-btn", "←");
  prevBtn.type = "button";
  prevBtn.setAttribute("aria-label", "Previous featured creators");
  const nextBtn = el("button", "sp-carousel-btn", "→");
  nextBtn.type = "button";
  nextBtn.setAttribute("aria-label", "Next featured creators");
  if (pages > 1) {
    controls.append(prevBtn, nextBtn);
    head.append(controls);
  }
  section.append(head);

  if (!showcaseList.length) {
    const empty = el("div", "sp-premium-showcase__empty");
    const copy = el("div");
    copy.append(
      el("h4", "", "No featured showcase profiles are active right now."),
      el(
        "p",
        "",
        "Boztik only displays real, reviewed profiles here. Browse the public directory or apply for Featured or Premium placement when you are ready."
      )
    );
    const actions = el("div", "sp-premium-showcase__actions");
    const explore = el("a", "sp-btn-solid", "Explore Spotlight →");
    explore.href = "spotlight/";
    const join = el("a", "sp-btn-ghost", "View memberships");
    join.href = "spotlight/#memberships";
    actions.append(explore, join);
    empty.append(copy, actions);
    section.append(empty);
    host.append(section);
    return;
  }

  const grid = el("div", "sp-premium-grid");
  grid.setAttribute("role", "region");
  grid.setAttribute("aria-label", "Spotlight Featured Creators");
  grid.setAttribute("aria-live", "polite");
  section.append(grid);

  const foot = el("div", "sp-premium-showcase__foot");
  const dots = el("div", "sp-carousel-dots");
  dots.setAttribute("role", "group");
  dots.setAttribute("aria-label", "Carousel pages");

  function renderPage(nextPage) {
    page = (nextPage + pages) % pages;
    grid.classList.add("is-transitioning");
    window.setTimeout(() => {
      grid.replaceChildren();
      const start = page * PAGE_SIZE;
      const slice = showcaseList.slice(start, start + PAGE_SIZE);
      for (const profile of slice) grid.append(buildPremiumCard(profile));
      grid.classList.remove("is-transitioning");
    }, reducedMotion ? 0 : 120);

    [...dots.children].forEach((dot, idx) => {
      dot.classList.toggle("is-active", idx === page);
      dot.setAttribute("aria-pressed", String(idx === page));
    });
  }

  if (pages > 1) {
    for (let i = 0; i < pages; i++) {
      const dot = el("button", `sp-carousel-dot${i === 0 ? " is-active" : ""}`);
      dot.type = "button";
      dot.setAttribute("aria-label", `Show slide ${i + 1} of ${pages}`);
      dot.setAttribute("aria-pressed", String(i === 0));
      dot.addEventListener("click", () => renderPage(i));
      dots.append(dot);
    }
    prevBtn.addEventListener("click", () => renderPage(page - 1));
    nextBtn.addEventListener("click", () => renderPage(page + 1));
    section.addEventListener("pointerenter", () => { paused = true; });
    section.addEventListener("pointerleave", () => { paused = false; });
    section.addEventListener("focusin", () => { paused = true; });
    section.addEventListener("focusout", (e) => {
      if (!section.contains(e.relatedTarget)) paused = false;
    });
    if (!reducedMotion) {
      timer = window.setInterval(() => {
        if (!paused) renderPage(page + 1);
      }, ROTATE_MS);
    }
  }

  renderPage(0);

  const actions = el("div", "sp-premium-showcase__actions");
  const explore = el("a", "sp-btn-solid", "Explore Spotlight →");
  explore.href = "spotlight/";
  const appLink = el("a", "sp-btn-ghost", "Get Creative Toolkit");
  appLink.href = BOZTIK_APP_DOWNLOAD_URL;
  actions.append(explore, appLink);

  foot.append(dots, actions);
  section.append(foot);
  host.append(section);

  const cleanup = () => {
    if (timer) {
      window.clearInterval(timer);
      timer = null;
    }
  };
  window.addEventListener("pagehide", cleanup, { once: true });
  window.addEventListener("beforeunload", cleanup, { once: true });
}

async function mountWeeklyEditorial(host) {
  const { current } = await fetchWeeklyFeature();
  host.replaceChildren();

  const card = el("article", "sp-weekly-editorial");
  const grid = el("div", "sp-weekly-editorial__grid");

  const media = el("div", "sp-weekly-editorial__media");
  const content = el("div", "sp-weekly-editorial__content");

  if (current) {
    const name = String(current.display_name || "").trim();
    const category = String(current.category_label || "Independent Creator");
    const imageUrl = safeSpotlightImageUrl(current.editorial_image_url || current.main_image_url);
    if (imageUrl) {
      const img = document.createElement("img");
      img.src = imageUrl;
      img.alt = `${name} — Creator of the Week`;
      img.loading = "lazy";
      img.decoding = "async";
      img.width = 640;
      img.height = 420;
      img.onerror = () => {
        const mono = el("div", "sp-weekly-editorial__monogram");
        mono.append(el("span", "", initials(name)));
        media.replaceChildren(mono);
      };
      media.append(img);
    } else {
      const mono = el("div", "sp-weekly-editorial__monogram");
      mono.append(el("span", "", initials(name)));
      media.append(mono);
    }

    content.append(
      el("span", "sp-weekly-editorial__label", "Creator of the Week"),
      el("h3", "sp-weekly-editorial__title", current.headline || name),
      el("p", "sp-weekly-editorial__meta", `${name} · ${category}`)
    );

    const summary = cleanSpotlightText(current.intro || current.tagline || "");
    if (summary) {
      content.append(el("p", "sp-weekly-editorial__copy", truncateSpotlightText(summary, 240)));
    }

    const actions = el("div", "sp-weekly-editorial__actions");
    const story = el("a", "sp-btn-solid", "Read full feature →");
    const weeklySlug = typeof current.slug === "string" && /^[a-z0-9-]{3,120}$/.test(current.slug) ? current.slug : "";
    story.href = weeklySlug ? `spotlight/weekly/?w=${encodeURIComponent(weeklySlug)}` : "spotlight/weekly/";
    actions.append(story);
    const linkedSlug =
      typeof current.profile_slug === "string" && /^[a-z0-9-]{3,120}$/.test(current.profile_slug)
        ? current.profile_slug
        : weeklySlug;
    if (linkedSlug) {
      const profile = el("a", "sp-btn-ghost", "View profile");
      profile.href = `spotlight/profile.html?slug=${encodeURIComponent(linkedSlug)}`;
      actions.append(profile);
    }
    content.append(actions);
  } else {
    const mono = el("div", "sp-weekly-editorial__monogram");
    mono.append(el("span", "", "WEEKLY"));
    media.append(mono);

    content.append(
      el("span", "sp-weekly-editorial__label", "Spotlight of the Week"),
      el("h3", "sp-weekly-editorial__title", "One creator. Seven days in focus."),
      el(
        "p",
        "sp-weekly-editorial__copy",
        "Every week, Boztik Spotlight highlights one approved creator, freelancer or independent business. No creator is currently scheduled — explore the directory or learn how eligible members can apply for upcoming weeks."
      )
    );
    const actions = el("div", "sp-weekly-editorial__actions");
    const apply = el("a", "sp-btn-solid", "Learn about Creator of the Week →");
    apply.href = "spotlight/weekly/";
    const explore = el("a", "sp-btn-ghost", "Explore Spotlight");
    explore.href = "spotlight/";
    actions.append(apply, explore);
    content.append(actions);
  }

  grid.append(media, content);
  card.append(grid);
  host.append(card);
}

const premiumHost = document.getElementById("sp-home-featured-creators");
if (premiumHost) mountFeaturedCreators(premiumHost);

const weeklyHost = document.getElementById("sp-home-weekly-editorial");
if (weeklyHost) mountWeeklyEditorial(weeklyHost);
