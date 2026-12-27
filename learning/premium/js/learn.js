// Premium lesson player. Fetches ONE lesson at a time from the server (entitlement checked there).
import { api, h, $, clear, toast, ApiError } from "../../js/core.js";
import { renderBlocks } from "./render-blocks.js";
import { slugParam, lessonParam } from "./api-helpers.js";

const app = $("#app");
const q = new URLSearchParams(location.search);
const slug = slugParam(q.get("course"));
const lessonId = lessonParam(q.get("lesson"));

function message(title, text, links = []) {
  clear(app).append(h("div", { class: "lh-panel lh-narrow" }, h("h1", { text: title }), h("p", { class: "lh-muted", style: "margin:12px 0 18px", text }),
    h("p", { class: "lh-btnrow" }, links)));
}

async function load() {
  if (!slug || !lessonId) return message("Lesson not found", "Open the course outline and choose a lesson.", [h("a", { class: "lh-btn lh-btn--primary", href: "/learning/premium/", text: "Premium courses" })]);
  clear(app).append(h("p", { class: "lh-muted", text: "Loading lesson…" }));
  try {
    const lesson = await api("GET", `premium/courses/${slug}/lessons/${lessonId}`);
    const prev = lesson.navigation?.previous ?? null;
    const next = lesson.navigation?.next ?? null;
    const link = (l, label) => h("a", { class: "lh-btn", href: `/learning/premium/learn/?course=${encodeURIComponent(slug)}&lesson=${encodeURIComponent(l.id)}`, text: label });
    const nav = h("nav", { class: "lh-btnrow", "aria-label": "Lesson navigation", style: "margin:24px 0" },
      prev ? link(prev, "← Previous lesson") : null,
      h("a", { class: "lh-btn", href: `/learning/premium/course/?course=${encodeURIComponent(slug)}`, text: "Course outline" }),
      next ? link(next, "Next lesson →") : null);
    const currentProgress = () => lesson.progress?.lessons?.find((item) => item.lessonId === lessonId);
    const status = h("div", { class: "lh-panel", style: "margin-top:18px" });
    const feedback = h("p", { class: "lh-muted", role: "status", "aria-live": "polite", "aria-atomic": "true" });
    // Preserve the learner's acknowledgement when a knowledge-check result refreshes this panel.
    let exerciseAcknowledged = false;
    const renderStatus = () => {
      const p = currentProgress();
      if (p?.completed) {
        status.replaceChildren(h("strong", { text: "Lesson completed" }), h("p", { class: "lh-muted", text: "Your progress has been saved securely." }));
        feedback.textContent = "Lesson completed. Your progress has been saved.";
        return;
      }
      status.replaceChildren(
        h("strong", { text: "Complete this lesson" }),
        h("p", { class: "lh-muted", text: "Knowledge checks: " + (p?.checksPassed ?? 0) + " of " + (p?.checksTotal ?? 0) + " passed. Minimum study time: " + Math.ceil((p?.minimumEngagementSec ?? 90) / 60) + " minute(s)." })
      );
      const exerciseRequired = Boolean(p?.exerciseRequired);
      const exerciseAck = h("input", { type: "checkbox", id: "premium-exercise-ack", checked: exerciseAcknowledged });
      const ackLabel = exerciseRequired
        ? h("label", { class: "lh-check", for: "premium-exercise-ack" }, exerciseAck, h("span", { text: "I have completed the practical exercise and considered its reflection." }))
        : null;
      const completeBtn = h("button", { class: "lh-btn lh-btn--primary", type: "button", text: "Mark lesson complete", disabled: exerciseRequired && !exerciseAcknowledged });
      exerciseAck.addEventListener("change", () => {
        exerciseAcknowledged = exerciseAck.checked;
        completeBtn.disabled = exerciseRequired && !exerciseAcknowledged;
      });
      completeBtn.addEventListener("click", async () => {
        completeBtn.disabled = true;
        try {
          const result = await api("POST", "premium/courses/" + slug + "/lessons/" + lessonId + "/complete", { exerciseAcknowledged: exerciseAck.checked });
          lesson.progress = result.progress;
          renderStatus();
          feedback.textContent = "Lesson progress saved successfully.";
          toast("Lesson progress saved.");
        } catch (e) {
          feedback.textContent = e.message || "The lesson could not be completed yet. Check the requirements and try again.";
          toast(feedback.textContent);
        } finally { completeBtn.disabled = exerciseRequired && !exerciseAck.checked; }
      });
      status.append(ackLabel, h("div", { class: "lh-btnrow", style: "margin-top:12px" }, completeBtn));
    };
    const article = h("article", { class: "lh-blocks", style: "margin-top:18px;display:grid;gap:16px" },
      renderBlocks(lesson.lesson.blocks, {
        storageKey: "bzl.premium." + slug + "." + lessonId,
        onCheck: async (checkId, answers) => {
          const result = await api("POST", "premium/courses/" + slug + "/lessons/" + lessonId + "/checks/" + checkId, { answers });
          lesson.progress = result.progress;
          renderStatus();
          return result;
        },
      }));
    clear(app).append(
      h("p", { class: "lh-muted", text: `${lesson.module.title} · ${lesson.lesson.minutes} min` }),
      h("h1", { text: lesson.lesson.title }),
      article,
      status,
      feedback,
      nav);
    renderStatus();
    document.title = `${lesson.lesson.title} — Boztik Learning Premium`;
  } catch (e) {
    if (e instanceof ApiError && e.status === 402) return message("You do not have access to this lesson", "Purchase the course to open its lessons.", [h("a", { class: "lh-btn lh-btn--primary", href: "/learning/premium/", text: "See Premium courses" })]);
    if (e instanceof ApiError && e.status === 401) return message("Open your private link", "Use your private link or recovery code on this device to continue.");
    message("This lesson is unavailable", e.message || "Please try again shortly.", [h("a", { class: "lh-btn", href: "/learning/premium/", text: "Premium courses" })]);
  }
}
load();
