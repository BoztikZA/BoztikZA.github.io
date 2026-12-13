// Learning homepage: learner progress, approved testimonials and private course suggestions.
import { api, catalogue, courseCard, session, h, $, clear } from "./core.js";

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

(async function () {
  const feedbackConfig = await api("GET", "config", undefined, { auth: false }).catch(() => null);
  if (feedbackConfig?.feedbackEnabled === true) {
    const ideas = $("#course-ideas"); if (ideas) ideas.hidden = false;
    setupCourseIdeas();
    await loadLearnerVoices();
  }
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
