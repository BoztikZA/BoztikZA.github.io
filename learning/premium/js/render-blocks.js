// Renders Premium lesson blocks. Same vocabulary as the free courses (see learning/js/player.js).
// Text is always inserted as text or through the site's inline() helper, never as raw HTML.
import { h, inline } from "../../js/core.js";

export function renderBlocks(blocks, { storageKey = "bzl.premium", onCheck = null } = {}) {
  return (blocks || []).map((b, index) => renderBlock(b, `${storageKey}.b${index}`, onCheck)).filter(Boolean);
}

function renderBlock(b, storageKey, onCheck) {
  switch (b.type) {
    case "p": return h("p", {}, inline(b.text));
    case "h": return h("h2", {}, inline(b.text));
    case "list": return h(b.ordered ? "ol" : "ul", {}, b.items.map((i) => h("li", {}, inline(i))));
    case "callout": return h("div", { class: `lh-callout lh-callout--${b.tone || "tip"}`, role: "note" },
      h("strong", { class: "t" }, inline(b.title)), h("div", {}, inline(b.text)));
    case "steps": return h("div", {},
      h("h2", { style: "margin-bottom:10px" }, inline(b.title)),
      h("ol", { class: "lh-stepsblock" }, b.items.map((s) => h("li", {}, h("strong", {}, inline(s.title)), h("p", {}, inline(s.text))))));
    case "table": return h("div", { class: "lh-table-wrap", tabindex: "0", role: "region", "aria-label": b.caption || "Table" },
      h("table", {},
        h("caption", { text: b.caption || "" }),
        h("thead", {}, h("tr", {}, b.headers.map((x) => h("th", { scope: "col" }, inline(x))))),
        h("tbody", {}, b.rows.map((r) => h("tr", {}, r.map((c) => h("td", {}, inline(c))))))));
    case "code": return h("div", { class: "lh-codeblock" },
      h("header", {}, h("span", { text: b.label || "Example" })),
      h("pre", {}, h("code", { text: b.text })));
    case "exercise": return exercise(b, storageKey);
    case "check": return check(b, onCheck);
    default: return null; // unknown block types are skipped, never rendered as raw content
  }
}

function exerciseFingerprint(b) {
  // This is a namespacing fingerprint, not a security digest. It prevents exercises
  // with the same title from sharing local checklist state and resets stale state
  // when the exercise instructions change in a later course revision.
  const source = JSON.stringify([b.title, b.intro, b.tasks, b.reflection]);
  let hash = 2166136261;
  for (let i = 0; i < source.length; i++) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function exercise(b, storageKey) {
  const key = `${storageKey}.ex.${exerciseFingerprint(b)}`;
  let saved = [];
  const storageWarning = h("p", { class: "lh-muted", role: "status", "aria-live": "polite", "aria-atomic": "true" });
  const warnStorage = () => {
    storageWarning.textContent = "Browser storage is unavailable or blocked. Checklist ticks may not persist after leaving this lesson.";
  };
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || "[]");
    if (Array.isArray(parsed)) saved = [...new Set(parsed.filter((i) => Number.isInteger(i) && i >= 0 && i < b.tasks.length))];
  } catch { warnStorage(); }
  const items = b.tasks.map((t, i) => {
    const input = h("input", { type: "checkbox", "data-i": String(i) });
    if (saved.includes(i)) input.checked = true;
    input.addEventListener("change", () => {
      const now = [...box.querySelectorAll("input[data-i]")].filter((x) => x.checked).map((x) => Number(x.dataset.i));
      try { localStorage.setItem(key, JSON.stringify(now)); } catch { warnStorage(); }
    });
    return h("li", {}, h("label", { class: "lh-check", style: "margin:6px 0" }, input, h("span", {}, inline(t))));
  });
  const box = h("section", { class: "lh-exercise", "aria-label": "Exercise" },
    h("strong", { text: `Exercise: ${b.title}` }), h("p", {}, inline(b.intro)),
    h("p", { class: "lh-muted", role: "note", text: "When browser storage is available, your checklist ticks are saved on this device only. Your lesson completion and course progress are saved securely to your account." }),
    storageWarning,
    h("ul", {}, items),
    h("p", { class: "lh-muted", style: "margin-top:10px" }, h("em", {}, inline(`Reflect: ${b.reflection}`))));
  return box;
}

// Knowledge checks are graded by the Worker; only the passed flag is returned to the learner.
function check(b, onCheck) {
  const multi = b.kind === "multi";
  const name = "chk-" + b.id;
  const fb = h("p", { class: "lh-feedback", role: "status", "aria-live": "polite", "aria-atomic": "true" });
  const opts = b.options.map((o, i) => h("label", { class: "lh-opt" }, h("input", { type: multi ? "checkbox" : "radio", name, value: String(i), disabled: Boolean(b.passed) }), h("span", {}, inline(o))));
  const btn = h("button", { class: "lh-btn lh-btn--sm", type: "button", text: b.passed ? "Passed" : "Check answer", disabled: Boolean(b.passed) });
  if (b.passed) fb.textContent = "Previously passed. Your result is saved securely.";
  btn.addEventListener("click", async () => {
    const picked = opts.map((l, i) => (l.querySelector("input").checked ? i : -1)).filter((i) => i >= 0);
    if (!picked.length) { fb.textContent = "Choose an answer first."; return; }
    if (typeof onCheck !== "function") { fb.textContent = "This knowledge check is temporarily unavailable. Reload the lesson and try again."; return; }
    btn.disabled = true;
    fb.textContent = "Checking your answer…";
    try {
      const result = await onCheck(b.id, picked);
      opts.forEach((l, i) => {
        l.classList.toggle("is-right", result.correct && picked.includes(i));
        l.classList.toggle("is-wrong", !result.correct && picked.includes(i));
      });
      fb.replaceChildren(h("strong", { text: result.correct ? "Correct. " : "Not quite. " }), inline(result.explanation || ""));
      if (result.correct) {
        b.passed = true;
        opts.forEach((label) => { label.querySelector("input").disabled = true; });
        btn.textContent = "Passed";
      }
    } catch (e) { fb.textContent = e?.message || "Your answer could not be checked. Please try again."; }
    finally { btn.disabled = Boolean(b.passed); }
  });
  return h("section", { class: "lh-check-q", "aria-label": "Knowledge check" },
    h("strong", { text: "Check your understanding" }),
    h("fieldset", { style: "border:0;padding:0;margin:8px 0;min-width:0" },
      h("legend", { style: "padding:0;max-width:100%" }, inline(b.prompt)),
      h("div", {}, opts)),
    h("div", { style: "margin:10px 0" }, btn), fb);
}
