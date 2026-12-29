// Premium course outline. The server decides who may see it; this page only renders what it is given.
import { api, h, $, clear, toast, ApiError } from "../../js/core.js";
import { slugParam } from "./api-helpers.js";

const app = $("#app");
const slug = slugParam(new URLSearchParams(location.search).get("course"));

function message(title, text, links) {
  clear(app).append(h("div", { class: "lh-panel lh-narrow" }, h("h1", { text: title }), h("p", { class: "lh-muted", style: "margin:12px 0 18px", text }),
    h("p", { class: "lh-btnrow" }, links)));
}

async function downloadAddendum(btn, status) {
  btn.disabled = true;
  status.textContent = "Preparing supplementary addendum download…";
  try {
    const res = await api("GET", `premium/courses/${slug}/addendum`, undefined, { raw: true });
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = h("a", { href: url, download: `boztik-${slug}-alignment-addendum.pdf` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    status.textContent = "Your supplementary addendum download has been prepared.";
  } catch (e) {
    const message = e instanceof ApiError && e.status === 404
      ? "The supplementary alignment addendum has not been published yet."
      : e instanceof ApiError && e.status === 402
        ? "Your access to this course is no longer active. If you think this is a mistake, contact Boztik Support."
        : e.message || "The supplementary addendum could not be downloaded. Try again shortly.";
    status.textContent = message;
    toast(message);
  } finally { btn.disabled = false; }
}

async function downloadWorkbook(btn, status) {
  btn.disabled = true;
  status.textContent = "Preparing your workbook download…";
  try {
    const res = await api("GET", `premium/courses/${slug}/workbook`, undefined, { raw: true });
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = h("a", { href: url, download: `boztik-${slug}-workbook.pdf` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    status.textContent = "Your workbook download has been prepared. Check your browser downloads if it does not appear.";
  } catch (e) {
    const message = e instanceof ApiError && e.status === 402
      ? "Your access to this course is no longer active. If you think this is a mistake, contact Boztik Support."
      : e.message || "The workbook could not be downloaded. Try again shortly.";
    status.textContent = message;
    toast(message);
  } finally { btn.disabled = false; }
}

async function load() {
  if (!slug) return message("Course not found", "Open the course from the Premium courses page.", [h("a", { class: "lh-btn lh-btn--primary", href: "/learning/premium/", text: "Premium courses" })]);
  clear(app).append(h("p", { class: "lh-muted", text: "Loading course…" }));
  try {
    const o = await api("GET", `premium/courses/${slug}/outline`);
    const lessonHref = (lessonId) => `/learning/premium/learn/?course=${encodeURIComponent(slug)}&lesson=${encodeURIComponent(lessonId)}`;
    const progressByLesson = new Map((o.progress?.lessons || []).map((item) => [item.lessonId, item]));
    const examAction = o.progress?.examUnlocked
      ? h("a", { class: "lh-btn lh-btn--primary", href: `/learning/premium/exam/?course=${encodeURIComponent(slug)}`, text: "Final exam" })
      : h("p", { class: "lh-muted", text: `Final exam unlocks after all lessons are completed · ${o.progress?.completedLessons ?? 0}/${o.progress?.totalLessons ?? 0} complete.` });
    const resumeLesson = o.progress?.resumeLessonId;
    const resumeAction = resumeLesson
      ? h("a", { class: "lh-btn lh-btn--primary", href: lessonHref(resumeLesson), text: o.progress?.completedLessons ? "Continue learning" : "Start learning" })
      : null;
    const progressSummary = h("section", { class: "lh-panel", style: "margin-bottom:16px" },
      h("div", { class: "lh-btnrow", style: "justify-content:space-between;align-items:center" },
        h("h2", { text: "Your progress" }),
        h("strong", { text: `${o.progress?.percent ?? 0}% complete` })),
      h("progress", { max: 100, value: o.progress?.percent ?? 0, "aria-label": "Course completion" }),
      h("p", { class: "lh-muted", text: `${o.progress?.completedLessons ?? 0} of ${o.progress?.totalLessons ?? 0} lessons completed.` }));
    const workbookBtn = h("button", { class: "lh-btn", type: "button", text: "Download workbook (PDF)" });
    const addendumBtn = h("button", { class: "lh-btn", type: "button", text: "Supplementary addendum (PDF)" });
    const workbookStatus = h("p", { id: "premium-workbook-status", class: "lh-sr", role: "status", "aria-live": "polite", "aria-atomic": "true" });
    workbookBtn.addEventListener("click", () => downloadWorkbook(workbookBtn, workbookStatus));
    addendumBtn.addEventListener("click", () => downloadAddendum(addendumBtn, workbookStatus));
    clear(app).append(
      h("section", { class: "lh-panel lh-panel--neon", style: "margin-bottom:24px" },
        h("p", { class: "lh-muted", text: `${o.level} · ${o.estimatedHours}` }),
        h("h1", { text: o.title }), h("p", { text: o.subtitle }),
        h("div", { class: "lh-btnrow", style: "margin-top:14px" }, workbookBtn,
          addendumBtn,
          resumeAction,
          examAction,
          h("a", { class: "lh-btn", href: "/learning/premium/", text: "All Premium courses" })),
        workbookStatus),
      progressSummary,
      ...o.modules.map((m, moduleIndex) => {
        const headingId = `premium-module-${moduleIndex + 1}`;
        return h("section", { class: "lh-panel", style: "margin-bottom:16px", "aria-labelledby": headingId },
          h("h2", { id: headingId, text: m.title }), h("p", { class: "lh-muted", text: m.summary }),
          h("ol", { style: "margin:10px 0 0 18px;display:grid;gap:8px" }, m.lessons.map((l, lessonIndex) => {
            const completed = Boolean(progressByLesson.get(l.id)?.completed);
            const current = l.id === resumeLesson;
            const statusId = `premium-lesson-status-${moduleIndex + 1}-${lessonIndex + 1}`;
            const statusText = completed ? "Completed" : current ? "Continue here" : "Not yet completed";
            return h("li", {},
              h("a", { href: lessonHref(l.id), "aria-current": current ? "step" : undefined, "aria-describedby": statusId, text: l.title }),
              h("span", { id: statusId, class: "lh-muted", text: ` · ${l.minutes} min · ${statusText}` }));
          })));
      }),
      h("section", { class: "lh-panel", style: "margin-bottom:16px" }, h("h2", { text: "References" }),
        h("ul", { style: "margin-left:18px;display:grid;gap:8px" }, (o.references || []).map((r) => h("li", {},
          h("a", { href: r.url, rel: "noopener noreferrer", target: "_blank", text: r.title }), h("span", { class: "lh-muted", text: ` — ${r.provider}` }))))));
  } catch (e) {
    if (e instanceof ApiError && e.status === 402) return message("You do not have access to this course yet", "Purchase it once to open every lesson and the workbook.", [h("a", { class: "lh-btn lh-btn--primary", href: "/learning/premium/", text: "See Premium courses" })]);
    // This page is the private learner area. A visitor without a session lands here from an old link or bookmark,
    // so point them at the public overview, which needs no sign-in.
    if (e instanceof ApiError && e.status === 401) return message("Open your private link", "This is the private learner area. Use your private link or recovery code on this device to see the courses you have bought. Not bought a course yet? You can read the full course overview and buy it on the public Premium page.", [h("a", { class: "lh-btn lh-btn--primary", href: `/learning/premium/#course-${encodeURIComponent(slug)}`, text: "View the public course overview" })]);
    message("This course is unavailable", e.message || "Please try again shortly.", [h("a", { class: "lh-btn", href: "/learning/premium/", text: "Premium courses" })]);
  }
}
load();
