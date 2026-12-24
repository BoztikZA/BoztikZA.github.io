// Course landing page: start/continue, progress, sharing and "discover next".
import { api, catalogue, courseCard, enrolFlow, session, shareBlock, h, $, COMING_SOON, CATEGORIES } from "./core.js";

const btn = $("#start-btn");
const slug = btn.dataset.course;
const go = () => { location.href = `/learning/learn/?c=${slug}`; };
let title = document.querySelector("h1").textContent;
let action = () => enrolFlow({ slug, title }, { onDone: go });
btn.addEventListener("click", () => action());
$("#share-slot").append(shareBlock({ slug, title }));

(async function () {
  if (session.get()) {
    try {
      const p = await api("GET", `courses/${slug}`);
      if (p.enrolled) {
        const ready = p.percent >= 100 && !p.passed;
        btn.textContent = p.passed ? "Review this course" : ready ? "Take the assessment" : p.percent > 0 ? "Continue learning" : "Open the course";
        action = () => { location.href = ready ? `/learning/exam/?c=${slug}` : `/learning/learn/?c=${slug}`; };
        $("#progress-slot").append(
          h("div", { class: "lh-bar", role: "progressbar", "aria-valuenow": p.percent, "aria-valuemin": 0, "aria-valuemax": 100, "aria-label": "Your progress" }, h("span", { style: `width:${p.percent}%` })),
          h("small", { class: "lh-muted", text: `${p.percent}% complete${p.passed ? " · assessment passed" : ""}` }));
      }
    } catch { /* offline or link no longer valid: the public page still works */ }
  }

  const slot = $("#discover-slot");
  try {
    const all = await catalogue();
    const others = all.filter((c) => c.slug !== slug);
    slot.append(
      h("h2", { style: "margin-bottom:8px", text: "Discover what to learn next" }),
      h("p", { class: "lh-muted", style: "margin-bottom:20px", text: "Other free courses, plus more categories on the way." }),
      h("div", { class: "lh-grid lh-grid--3" }, others.map((c) => courseCard(c))));
    const soon = CATEGORIES.filter((c) => !all.some((x) => x.category === c.id));
    if (soon.length) slot.append(h("p", { class: "lh-muted", style: "margin-top:18px" }, h("strong", { text: `${soon.map((c) => c.name).join(", ")}: ` }), COMING_SOON));
  } catch { /* ignore */ }
})();


// Put the key completion expectations directly beside the course start action.
// Informational only: learners can still start without an extra acknowledgement or popup.
(function addBeforeYouBegin() {
  const hero = document.querySelector(".lh-hero");
  const actions = hero?.querySelector(".lh-btnrow");
  if (!hero || !actions || hero.querySelector("#course-start-expectations")) return;
  const notice = h("div", { class: "lh-panel", id: "course-start-expectations", style: "margin-top:20px;max-width:680px", "aria-labelledby": "course-start-expectations-title" },
    h("span", { class: "lh-eyebrow", text: "Before you begin" }),
    h("h2", { id: "course-start-expectations-title", style: "margin:8px 0 10px;font-size:1.15rem", text: "A few things to know about earning your certificate" }),
    h("ul", { class: "lh-outcomes", style: "grid-template-columns:1fr;gap:8px" },
      h("li", { text: "Study the lessons in sequence. Take time to work through the explanations, examples and activities." }),
      h("li", { text: "Your lesson progress is recorded and checked. Rapid or simultaneous lesson completion may not be accepted." }),
      h("li", { text: "The assessment unlocks after all required lessons are completed. Its completion requirements are validated by Boztik's server, so rushing through may prevent a submission from being accepted." }),
      h("li", { text: "You earn the course certificate by passing the assessment. Certificates are issued by Boztik and are not formally accredited." })),
    h("p", { class: "lh-muted", style: "margin-top:10px;font-size:.9rem", text: "Learn at your own pace. These checks support meaningful progress and fair assessment; they are not a countdown or a race." }),
    h("p", { style: "margin-top:8px" }, h("a", { class: "lh-text-link", href: "/learning/#learner-expectations", text: "Review the completion expectations on the Learning Hub" }))
  );
  actions.before(notice);
})();
