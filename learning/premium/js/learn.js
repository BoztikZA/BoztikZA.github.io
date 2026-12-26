// Premium lesson player. Fetches ONE lesson at a time from the server (entitlement checked there).
import { api, h, $, clear, ApiError } from "../../js/core.js";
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
    const [lesson, outline] = await Promise.all([
      api("GET", `premium/courses/${slug}/lessons/${lessonId}`),
      api("GET", `premium/courses/${slug}/outline`),
    ]);
    const flat = outline.modules.flatMap((m) => m.lessons.map((l) => ({ ...l, moduleTitle: m.title })));
    const i = flat.findIndex((l) => l.id === lessonId);
    const prev = i > 0 ? flat[i - 1] : null, next = i >= 0 && i < flat.length - 1 ? flat[i + 1] : null;
    const link = (l, label) => h("a", { class: "lh-btn", href: `/learning/premium/learn/?course=${encodeURIComponent(slug)}&lesson=${encodeURIComponent(l.id)}`, text: label });
    const nav = h("nav", { class: "lh-btnrow", "aria-label": "Lesson navigation", style: "margin:24px 0" },
      prev ? link(prev, "← Previous lesson") : null,
      h("a", { class: "lh-btn", href: `/learning/premium/course/?course=${encodeURIComponent(slug)}`, text: "Course outline" }),
      next ? link(next, "Next lesson →") : null);
    clear(app).append(
      h("p", { class: "lh-muted", text: `${lesson.module.title} · ${lesson.lesson.minutes} min` }),
      h("h1", { text: lesson.lesson.title }),
      h("article", { class: "lh-blocks", style: "margin-top:18px;display:grid;gap:16px" }, renderBlocks(lesson.lesson.blocks, { storageKey: `bzl.premium.${slug}.${lessonId}` })),
      nav);
    document.title = `${lesson.lesson.title} — Boztik Learning Premium`;
  } catch (e) {
    if (e instanceof ApiError && e.status === 402) return message("You do not have access to this lesson", "Purchase the course to open its lessons.", [h("a", { class: "lh-btn lh-btn--primary", href: "/learning/premium/", text: "See Premium courses" })]);
    if (e instanceof ApiError && e.status === 401) return message("Open your private link", "Use your private link or recovery code on this device to continue.");
    message("This lesson is unavailable", e.message || "Please try again shortly.", [h("a", { class: "lh-btn", href: "/learning/premium/", text: "Premium courses" })]);
  }
}
load();
