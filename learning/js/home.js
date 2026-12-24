// Learning homepage: learner progress, approved testimonials, private course suggestions and catalogue search/filter.
import { api, catalogue, courseCard, session, h, $, $$, clear } from "./core.js";
import { formatUsd, parseAmount } from "./support.js";

// Catalogue search + category filter. Enhances the server-rendered catalogue (every course and category link
// is real HTML already); this only shows/hides what is already there, so the page works with JS disabled too.
function setupCatalogueFilters() {
  const nav = $(".lh-catnav"), search = $("#course-search"), catalogueEl = $("#course-catalogue");
  if (!nav || !search || !catalogueEl) return;
  const buttons = $$(".lh-catnav__btn", nav);
  const groups = $$(".lh-catgroup", catalogueEl);
  const resultsCount = $("#course-results-count"), resetBtn = $("#course-filter-reset"), emptyMsg = $("#course-empty");
  let activeCategory = "all";

  function apply() {
    const query = search.value.trim().toLowerCase();
    let visible = 0;
    for (const group of groups) {
      const groupId = group.dataset.categoryGroup;
      const matchesCategory = activeCategory === "all" || activeCategory === groupId;
      let groupVisible = 0;
      for (const card of $$(".lh-card", group)) {
        const matchesQuery = !query || card.dataset.search.includes(query);
        const show = matchesCategory && matchesQuery;
        card.classList.toggle("is-hidden", !show);
        if (show) { groupVisible++; visible++; }
      }
      group.classList.toggle("is-hidden", groupVisible === 0);
    }
    if (resultsCount) resultsCount.textContent = query || activeCategory !== "all"
      ? `Showing ${visible} course${visible === 1 ? "" : "s"}${query ? ` matching “${search.value.trim()}”` : ""}`
      : `Showing all ${visible} course${visible === 1 ? "" : "s"}`;
    if (resetBtn) resetBtn.hidden = !query && activeCategory === "all";
    if (emptyMsg) emptyMsg.hidden = visible !== 0;
  }

  function reset() {
    activeCategory = "all"; search.value = "";
    for (const b of buttons) { b.classList.toggle("is-active", b.dataset.filter === "all"); b.setAttribute("aria-pressed", String(b.dataset.filter === "all")); }
    apply();
  }

  for (const button of buttons) {
    button.addEventListener("click", () => {
      activeCategory = button.dataset.filter;
      for (const b of buttons) { b.classList.toggle("is-active", b === button); b.setAttribute("aria-pressed", String(b === button)); }
      apply();
    });
  }
  search.addEventListener("input", apply);
  resetBtn?.addEventListener("click", reset);
  $("#course-empty-reset")?.addEventListener("click", reset);
}
setupCatalogueFilters();

async function loadLearnerVoices() {
  const section = $("#learner-voices"), list = $("#learner-voices-list"), summary = $("#learner-voices-summary");
  if (!section || !list || !summary) return;
  try {
    const data = await api("GET", "reviews", undefined, { auth: false });
    if (!data.count || !Array.isArray(data.reviews) || !data.reviews.length) return;
    summary.textContent = `${data.count} verified learner review${data.count === 1 ? "" : "s"} · average ${data.average}/5. Reviews are voluntary and published only with the learner’s permission after moderation.`;
    list.replaceChildren(...data.reviews.map((review) => {
      const stars = h("span", { class: "lh-review-stars", role: "img", "aria-label": `${review.rating} out of 5 stars`, text: "★".repeat(review.rating) + "☆".repeat(5 - review.rating) });
      return h("article", { class: "lh-panel lh-review-card" },
        h("div", { class: "lh-review-card__top" }, stars, h("span", { class: "lh-chip", text: "Verified learner" })),
        h("h3", { text: review.courseTitle }),
        h("blockquote", { class: "lh-review-quote" }, review.text),
        h("p", { class: "lh-muted lh-review-byline", text: `${review.displayName} · ${new Date(review.createdAt * 1000).toLocaleDateString("en-ZA", { month: "short", year: "numeric" })}` }));
    }));
    section.hidden = false;
  } catch { /* Public course content remains available if the feedback API is unavailable. */ }
}

function setupPublicContribution(config) {
  const section = $("#learning-support");
  if (!section || config?.publicCheckoutEnabled !== true) return;

  const minCents = Number.isInteger(config.minCents) ? config.minCents : 500;
  const maxCents = Number.isInteger(config.maxCents) ? config.maxCents : 50_000;
  if (minCents < 500 || maxCents < minCents || maxCents > 50_000) return;

  const limits = { minCents, maxCents };
  const buttons = [...section.querySelectorAll("[data-contribution-amount]")];
  const custom = $("#learning-support-custom", section);
  const summary = $("#learning-support-summary", section);
  const error = $("#learning-support-error", section);
  const checkout = $("#learning-support-checkout", section);
  if (!buttons.length || !custom || !summary || !error || !checkout) return;

  const presets = Array.isArray(config.presetsCents) ? config.presetsCents : [];
  buttons.forEach((button) => {
    const cents = Number(button.dataset.contributionAmount);
    const available = Number.isInteger(cents) && presets.includes(cents) && cents >= minCents && cents <= maxCents;
    button.hidden = !available;
    button.setAttribute("aria-pressed", "false");
  });

  let selected = null;
  const current = () => custom.value.trim()
    ? parseAmount(custom.value, limits)
    : selected != null ? { ok: true, cents: selected } : { ok: false, message: "Choose an amount or enter a custom amount." };
  const sync = () => buttons.forEach((button) => {
    button.setAttribute("aria-pressed", String(!custom.value.trim() && Number(button.dataset.contributionAmount) === selected));
  });
  const refresh = (showError = false) => {
    const choice = current();
    error.textContent = showError && !choice.ok ? choice.message : "";
    if (showError && !choice.ok && custom.value.trim()) custom.setAttribute("aria-invalid", "true");
    else custom.removeAttribute("aria-invalid");
    summary.textContent = choice.ok
      ? `Selected: ${formatUsd(choice.cents)} · secure PayPal checkout`
      : "Choose an amount to continue. Supporting Boztik is entirely optional.";
  };

  buttons.forEach((button) => button.addEventListener("click", () => {
    selected = Number(button.dataset.contributionAmount);
    custom.value = "";
    sync(); refresh(); error.textContent = "";
  }));
  custom.addEventListener("input", () => {
    selected = null; sync(); refresh();
  });
  custom.addEventListener("blur", () => { if (custom.value.trim()) refresh(true); });

  checkout.addEventListener("click", async () => {
    const choice = current();
    refresh(true);
    if (!choice.ok) return;
    checkout.disabled = true;
    checkout.textContent = "Connecting to PayPal…";
    error.textContent = "";
    try {
      const result = await api("POST", "contributions/public", { amountCents: choice.cents }, { auth: false });
      let destination;
      try { destination = new URL(result.approveUrl); } catch { throw new Error("PayPal returned an invalid checkout link. Please try again later."); }
      if (destination.protocol !== "https:" || !["www.paypal.com", "www.sandbox.paypal.com"].includes(destination.hostname)) {
        throw new Error("PayPal returned an unexpected checkout destination. Please try again later.");
      }
      location.assign(destination.href);
    } catch (e) {
      error.textContent = e.message || "We could not start PayPal checkout. Please try again later.";
      checkout.disabled = false;
      checkout.textContent = "Continue securely with PayPal";
    }
  });

  section.hidden = false;
  refresh();
}

function setupCourseIdeas() {
  const form = $("#course-idea-form"), status = $("#course-idea-status");
  if (!form || !status) return;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    const data = new FormData(form);
    const payload = {
      suggestion: String(data.get("suggestion") || ""),
      category: String(data.get("category") || ""),
      reason: String(data.get("reason") || ""),
      website: String(data.get("website") || "")
    };
    button.disabled = true; status.textContent = "Sending your idea…";
    try {
      const result = await api("POST", "course-requests", payload, { auth: false });
      form.reset();
      status.textContent = result.message || "Thank you. Your course idea has been sent privately to Boztik.";
    } catch (error) {
      status.textContent = error.message || "We could not send that idea. Please try again.";
    } finally { button.disabled = false; }
  });
}

// Returning-learner progress is shown as soon as it's ready, on its own, rather than waiting behind the
// optional feedback-config and reviews fetches below (which are unrelated and can legitimately take longer).
(async function () {
  if (!session.get()) return;
  try {
    const [me, courses] = await Promise.all([api("GET", "me"), catalogue()]);
    const mine = me.courses.filter((c) => c.enrolled);
    if (!mine.length) return;
    for (const p of mine) {
      const card = $(`[data-course="${p.courseSlug}"]`);
      if (!card) continue;
      const slot = $("[data-progress]", card);
      slot.append(h("div", { class: "lh-bar", role: "progressbar", "aria-valuenow": p.percent, "aria-valuemin": 0, "aria-valuemax": 100, "aria-label": "Your progress" }, h("span", { style: `width:${p.percent}%` })), h("small", { class: "lh-muted", text: `${p.percent}% complete` }));
      $("[data-cta]", card).textContent = p.passed ? "Review" : p.percent >= 100 ? "Take assessment" : "Continue";
    }
    const grid = $("#continue-grid"); clear(grid);
    for (const p of mine) { const course = courses.find((x) => x.slug === p.courseSlug); if (course) grid.append(courseCard(course, p)); }
    $("#continue").hidden = false;
  } catch { /* offline or link no longer valid: the public page remains usable */ }
})();

// Feedback config, the optional contribution prompt and learner-voice reviews: independent of the above,
// and never block it.
(async function () {
  const feedbackConfig = await api("GET", "config", undefined, { auth: false }).catch(() => null);
  setupPublicContribution(feedbackConfig?.contributions);
  if (feedbackConfig?.feedbackEnabled === true) {
    const ideas = $("#course-ideas"); if (ideas) ideas.hidden = false;
    setupCourseIdeas();
    await loadLearnerVoices();
  }
})();


// Make the learning and completion expectations visible before learners choose a course.
// This is informational only: it does not block enrolment or add another acknowledgement step.
(function addLearnerExpectations() {
  const catalogueSection = $("#courses");
  if (!catalogueSection || $("#learner-expectations")) return;
  const section = h("section", { class: "lh-section", id: "learner-expectations", "aria-labelledby": "learner-expectations-title" },
    h("div", { class: "lh-wrap" },
      h("div", { class: "lh-panel lh-panel--neon" },
        h("span", { class: "lh-eyebrow", text: "Before you enrol" }),
        h("h2", { id: "learner-expectations-title", style: "margin:10px 0 12px", text: "Understand how course completion works" }),
        h("p", { class: "lh-muted", text: "Boztik Learning is self-paced. You can study in your own time, but certificates are earned through meaningful lesson progress and a successfully completed assessment—not by simply opening pages or rushing through the course." }),
        h("ul", { class: "lh-outcomes", style: "grid-template-columns:1fr;margin:16px 0" },
          h("li", { text: "Work through the lessons in sequence and engage with the examples and activities." }),
          h("li", { text: "Lesson progress and completion are checked by Boztik's learning system. Some progress checks require time to engage with the lesson; rapid or simultaneous completion may not be accepted." }),
          h("li", { text: "The final assessment becomes available after all required lessons are completed. Assessment submissions also have server-validated completion requirements." }),
          h("li", { text: "Pass the assessment to qualify for your certificate. Retakes are available where permitted; review the feedback and course material before trying again." })),
        h("p", { class: "lh-muted", text: "These checks are designed to protect the value and fairness of the learning experience. They are not a race or a requirement to study at a particular speed." }),
        h("p", { style: "margin-top:12px" }, h("a", { class: "lh-text-link", href: "#course-completion-guide", text: "Read the full course completion guide" }))
      )
    )
  );
  catalogueSection.before(section);
})();
