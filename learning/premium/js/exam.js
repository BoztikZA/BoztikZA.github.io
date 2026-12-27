// Premium final exam. The server decides what is open, when time runs out, how answers are marked and what is revealed.
// This page keeps the learner's answers saved as they go, survives reloads and short network drops, and never holds
// correct answers or explanations until the server returns a submitted attempt.
import { api, h, $, clear, toast, modal, inline, ApiError } from "../../js/core.js";
import { slugParam } from "./api-helpers.js";
import {
  KIND_HINT, isMultiKind, formatRemaining, secondsLeft, toggleChoice, compactAnswers, countAnswered,
  firstUnanswered, retryDelayMs, chooseAnswers, resultLabel, closedMessage,
} from "./exam-logic.js";

const app = $("#app");
const params = new URLSearchParams(location.search);
const slug = slugParam(params.get("course"));
const ATTEMPT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const requestedAttempt = ATTEMPT_RE.test(params.get("attempt") || "") ? params.get("attempt") : null;
const examBase = `/learning/premium/exam/?course=${encodeURIComponent(slug || "")}`;
const attemptDateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

const S = {
  courseTitle: "Final exam",
  attempt: null,          // open attempt as the server returned it (questions, expiresAt, serverTime, ...)
  answers: {},            // question id -> array of option indexes
  draftVersion: 0,        // server-side compare-and-swap revision
  draftConflict: null,    // explicit choice required when another tab saved first
  flagged: new Set(),     // question ids marked for review (kept on this device only)
  localDraftAvailable: true,
  index: 0,
  dirty: false,           // true while a change has not reached the server
  saving: false,
  saveFailures: 0,
  saveTimer: null,
  fetchedAt: 0,           // device time when serverTime was received, used to count down without trusting the device clock
  tick: null,
  warned: new Set(),
  closed: false,
  submitting: false,
  submitFailed: false,
  closeSubmitModal: null,
  ui: {},
};

const tabId = (() => {
  try {
    let id = sessionStorage.getItem("bzl.exam.tab");
    if (!id) { id = crypto.randomUUID(); sessionStorage.setItem("bzl.exam.tab", id); }
    return id;
  } catch { return crypto.randomUUID(); }
})();
const draftKey = (id) => `bzl.exam.draft.${id}.${tabId}`;
function readLocal(id) {
  try {
    const scoped = localStorage.getItem(draftKey(id));
    if (scoped) { S.localDraftAvailable = true; return JSON.parse(scoped); }
    const legacyKey = `bzl.exam.draft.${id}`;
    const legacy = localStorage.getItem(legacyKey);
    if (!legacy) { S.localDraftAvailable = true; return null; }
    const parsed = JSON.parse(legacy);
    // A failed migration must not discard a readable legacy draft from this open tab.
    try {
      localStorage.setItem(draftKey(id), legacy);
      localStorage.removeItem(legacyKey);
      S.localDraftAvailable = true;
    } catch {
      S.localDraftAvailable = false;
    }
    return parsed;
  } catch {
    S.localDraftAvailable = false;
    return null;
  }
}
function writeLocal(id, value) {
  try {
    if (value) localStorage.setItem(draftKey(id), JSON.stringify(value));
    else {
      localStorage.removeItem(draftKey(id));
      localStorage.removeItem(`bzl.exam.draft.${id}`);
    }
    return true;
  } catch {
    S.localDraftAvailable = false;
    return false;
  }
}
function setUrlAttempt(id) {
  try { history.replaceState(null, "", `${examBase}&attempt=${encodeURIComponent(id)}`); } catch { /* ignore */ }
}

function message(title, text, links = []) {
  stopTimer();
  clear(app).append(h("div", { class: "lh-panel lh-narrow" }, h("h1", { text: title }),
    h("p", { class: "lh-muted", style: "margin:12px 0 18px", text }), h("p", { class: "lh-btnrow" }, links)));
}
const courseLink = () => h("a", { class: "lh-btn", href: `/learning/premium/course/?course=${encodeURIComponent(slug || "")}`, text: "Back to the course" });

function handleError(e) {
  if (e instanceof ApiError && e.status === 401) {
    return message("Open your private link", "Use your private link or recovery code on this device to continue.", [courseLink()]);
  }
  if (e instanceof ApiError && e.status === 402) {
    S.closed = true;
    return message("Your access to this course is not active", closedMessage("premium_access_required"), [courseLink()]);
  }
  if (e instanceof ApiError && e.status === 0) {
    return message("We could not reach Boztik Learning", "Check your connection and reload this page. Nothing has been lost if you were mid-exam: your saved answers are kept on the server.", [
      h("button", { class: "lh-btn lh-btn--primary", type: "button", onclick: () => location.reload(), text: "Reload" }), courseLink()]);
  }
  message("This exam is unavailable", e?.message || "Please try again shortly.", [courseLink()]);
}

/** Handles a reply that means this attempt is no longer open. Returns true when it was one of those replies. */
function handleClosed(e) {
  if (!(e instanceof ApiError)) return false;
  if (e.status === 402) { handleError(e); return true; }
  if (e.code === "already_submitted" || e.code === "attempt_expired") { showResultsById(requestedAttemptId()); return true; }
  if (e.code === "exam_updated") {
    S.closed = true;
    message("The exam was updated", closedMessage("exam_updated"), [
      h("button", { class: "lh-btn lh-btn--primary", type: "button", onclick: () => location.assign(examBase), text: "Start a new attempt" }), courseLink()]);
    return true;
  }
  if (e.status === 401) { handleError(e); return true; }
  return false;
}
const requestedAttemptId = () => S.attempt?.attemptId || requestedAttempt;

// ---------------------------------------------------------------- Entry
async function start() {
  if (!slug) return message("Exam not found", "Open the exam from your course page.", [h("a", { class: "lh-btn lh-btn--primary", href: "/learning/premium/", text: "Premium courses" })]);
  clear(app).append(h("p", { class: "lh-muted", text: "Loading exam…" }));
  try {
    const outline = await api("GET", `premium/courses/${slug}/outline`);
    S.courseTitle = outline.title || S.courseTitle;
  } catch (e) {
    // The title is cosmetic. Access problems still stop the page; anything else only means a generic heading.
    if (e instanceof ApiError && (e.status === 0 || e.status === 401 || e.status === 402)) return handleError(e);
  }
  if (requestedAttempt) return showResultsById(requestedAttempt);
  return loadIntro();
}

async function loadIntro() {
  try {
    const list = await api("GET", `premium/courses/${slug}/exam/attempts`);
    renderIntro(list);
  } catch (e) { handleError(e); }
}

function renderIntro(list) {
  const open = list.attempts.find((a) => a.status === "open");
  const passed = list.attempts.find((a) => a.status === "submitted" && a.passed === true);
  const minutes = Math.round((list.timeLimitSec || 5400) / 60);
  const startBtn = h("button", { class: "lh-btn lh-btn--primary", type: "button", disabled: !open && !!passed, text: open ? "Resume your attempt" : passed ? "Exam passed" : "Start the final exam" });
  if (!passed || open) startBtn.addEventListener("click", () => beginAttempt(startBtn));
  const history = list.attempts.length
    ? h("section", { style: "margin-top:24px" }, h("h2", { text: "Your attempts" }),
      h("ul", { style: "margin:10px 0 0 18px;display:grid;gap:8px" }, list.attempts.map((a) => h("li", {},
        h("span", { text: attemptDateFormatter.format(new Date(a.startedAt * 1000)) }),
        h("span", { class: "lh-muted", text: a.status === "submitted" ? ` · ${a.scorePercent}% · ${a.passed ? "passed" : "not passed yet"}` : a.status === "superseded" ? " · closed without a score" : a.status === "open" ? " · in progress" : " · time ran out" }),
        " ",
        a.status === "open" ? null : h("a", { href: `${examBase}&attempt=${encodeURIComponent(a.attemptId)}`, text: "View result" })))))
    : null;
  clear(app).append(h("section", { class: "lh-panel lh-narrow ex-intro" },
    h("p", { class: "lh-muted", text: S.courseTitle }),
    h("h1", { text: "Final exam" }),
    h("p", { text: "The exam draws a set of questions from every module. Answers are saved as you go. You can change them until you submit." }),
    h("ul", { class: "ex-rules" },
      h("li", { text: `Time limit: ${minutes} minutes. The clock is kept on our server and keeps running if you leave the page.` }),
      h("li", { text: "You get one submission per attempt. Once you submit, your answers are locked." }),
      h("li", { text: "Your score and module feedback appear after submission. Detailed correct answers and explanations are released after you pass or use all three available attempts within 24 hours." }),
      h("li", { text: "If your connection drops, answers are kept on this device when browser storage is available and sent when you are back online. Keep the exam tab open until all answers are saved." }),
      h("li", { text: "Use one exam tab where possible. If another tab saves first, you will be asked which draft to keep; older answers will never silently replace newer saved answers." })),
    passed && !open ? h("p", { class: "lh-note", style: "margin-top:14px", text: "You have passed this published exam version. Your result is final; a new attempt will become available if the exam is updated." }) : null,
    h("div", { class: "lh-btnrow", style: "margin-top:18px" }, startBtn, courseLink()),
    history));
}

async function beginAttempt(btn) {
  btn.disabled = true;
  try {
    const r = await api("POST", `premium/courses/${slug}/exam/attempts`);
    enterAttempt(r);
  } catch (e) {
    btn.disabled = false;
    if (!handleClosed(e)) toast(e.message || "The exam could not be started. Try again shortly.");
  }
}

async function showResultsById(id) {
  if (!id) return message("Attempt not found", "Open the exam from your course page.", [courseLink()]);
  try {
    const r = await api("GET", `premium/courses/${slug}/exam/attempts/${encodeURIComponent(id)}`);
    if (r.status === "open") return enterAttempt(r);
    if (r.status === "exam_updated") return message("The exam was updated", closedMessage("exam_updated"), [courseLink()]);
    setUrlAttempt(id);
    closeLocal(id);
    renderResults(r);
  } catch (e) { handleError(e); }
}

// ---------------------------------------------------------------- Attempt
function enterAttempt(r) {
  stopTimer();
  S.attempt = r;
  S.fetchedAt = Date.now();
  S.closed = false;
  S.submitting = false;
  S.submitFailed = false;
  S.saveFailures = 0;
  S.warned = new Set();
  const local = readLocal(r.attemptId);
  S.draftVersion = Number.isInteger(r.draftVersion) ? r.draftVersion : 0;
  S.draftConflict = null;
  S.flagged = new Set(Array.isArray(local?.flagged) ? local.flagged : []);
  if (local?.dirty && local.draftVersion !== S.draftVersion) {
    // Preserve this tab's unsaved work, but never send it over a newer server revision silently.
    S.answers = compactAnswers(local.answers);
    S.dirty = false;
    S.draftConflict = {
      serverAnswers: compactAnswers(r.savedAnswers),
      serverVersion: S.draftVersion,
      localAnswers: compactAnswers(local.answers),
    };
  } else {
    S.answers = chooseAnswers(r.savedAnswers, local);
    S.dirty = !!(local && local.dirty);
  }
  S.index = 0;
  setUrlAttempt(r.attemptId);
  renderExam();
  startTimer();
  if (!S.draftConflict && S.dirty) queueSave(0);
}

function closeLocal(id) {
  S.closed = true;
  stopTimer();
  clearTimeout(S.saveTimer);
  S.dirty = false;
  writeLocal(id, null);
}

function renderExam() {
  const qs = S.attempt.questions;
  const timer = h("span", { class: "ex-timer", id: "ex-timer", role: "timer", "aria-label": "Time remaining", text: "--:--" });
  const saveStatus = h("span", { class: "ex-save", "aria-live": "polite", id: "ex-save", text: "All answers saved" });
  const progress = h("span", { class: "ex-progress", id: "ex-progress", "aria-live": "polite", "aria-atomic": "true", "aria-label": "Exam questions answered" });
  const bar = h("header", { class: "lh-exambar" },
    h("div", {}, h("strong", { text: S.courseTitle }), h("div", { class: "lh-muted", text: "Final exam" })),
    h("div", { class: "ex-bar-mid" }, timer, progress),
    saveStatus);
  const navGrid = h("div", { class: "ex-nav-grid" }, qs.map((q, i) => {
    const b = h("button", { type: "button", class: "ex-qbtn", "data-index": String(i), text: String(i + 1) });
    b.addEventListener("click", () => goTo(i));
    return b;
  }));
  const card = h("section", { class: "ex-card", "aria-live": "off", id: "ex-card", "aria-labelledby": "ex-q-title" });
  const notice = h("div", { id: "ex-notice", role: "alert" });
  const submitBtn = h("button", { class: "lh-btn lh-btn--primary", type: "button", id: "ex-submit", text: "Review and submit" });
  submitBtn.addEventListener("click", confirmSubmit);
  const announce = h("div", { class: "lh-sr", "aria-live": "polite", id: "ex-announce" });

  S.ui = { timer, saveStatus, progress, navGrid, card, notice, submitBtn };
  clear(app).append(
    bar,
    notice,
    h("div", { class: "ex-layout" },
      h("nav", { class: "ex-nav", "aria-label": "Questions" },
        h("p", { class: "lh-muted ex-nav-title", text: "Questions" }), navGrid,
        h("div", { class: "ex-legend lh-muted" },
          h("span", { class: "ex-dot ex-dot--answered" }, " answered"), h("span", { class: "ex-dot ex-dot--flag" }, " flagged"))),
      card),
    h("div", { class: "ex-foot" }, submitBtn),
    announce);
  S.ui.announce = announce;
  renderProgress();
  renderDraftConflict();
  const firstOpen = firstUnanswered(S.answers, qs.map((q) => q.id));
  goTo(firstOpen >= 0 ? firstOpen : 0, { focus: false });
}

function goTo(index, { focus = true } = {}) {
  const n = S.attempt.questions.length;
  S.index = Math.max(0, Math.min(n - 1, index));
  renderQuestion();
  renderNav();
  if (focus) {
    S.ui.card.querySelector("legend, h2")?.focus?.();
    const q = S.attempt.questions[S.index];
    const answered = (S.answers[q.id] || []).length > 0;
    S.ui.announce.textContent = `Question ${S.index + 1} of ${n}. ${answered ? "Answered." : "Not answered."}`;
  }
}

function renderQuestion() {
  const qs = S.attempt.questions;
  const q = qs[S.index];
  const multi = isMultiKind(q.kind);
  const chosen = S.answers[q.id] || [];
  const isFlagged = S.flagged.has(q.id);
  const name = `q-${q.id}`;

  const options = q.options.map((text, idx) => {
    const input = h("input", { type: multi ? "checkbox" : "radio", name, value: String(idx), id: `${name}-${idx}`, disabled: !!S.draftConflict });
    if (chosen.includes(idx)) input.checked = true;
    input.addEventListener("change", () => {
      S.answers = compactAnswers({ ...S.answers, [q.id]: toggleChoice(S.answers[q.id] || [], idx, multi) });
      onAnswerChanged();
    });
    return h("label", { class: "lh-opt", for: `${name}-${idx}` }, input, h("span", {}, inline(text)));
  });

  const flagBtn = h("button", { class: "lh-btn lh-btn--sm", type: "button", "aria-pressed": isFlagged ? "true" : "false", text: isFlagged ? "Flagged for review" : "Flag for review" });
  flagBtn.addEventListener("click", () => {
    const flagged = !S.flagged.has(q.id);
    if (flagged) S.flagged.add(q.id); else S.flagged.delete(q.id);
    persistLocal();
    renderQuestion();
    renderNav();
    S.ui.card.querySelector(".ex-card-actions button")?.focus?.();
    S.ui.announce.textContent = `Question ${S.index + 1} ${flagged ? "flagged for review." : "removed from review flags."}`;
  });

  const last = S.index === qs.length - 1;
  const prev = h("button", { class: "lh-btn", type: "button", text: "← Previous", disabled: S.index === 0 ? true : null });
  prev.addEventListener("click", () => goTo(S.index - 1));
  const next = h("button", { class: "lh-btn lh-btn--primary", type: "button", text: last ? "Review and submit" : "Next →" });
  next.addEventListener("click", () => (last ? confirmSubmit() : goTo(S.index + 1)));

  clear(S.ui.card).append(
    h("p", { class: "lh-muted ex-meta", text: `Question ${S.index + 1} of ${qs.length} · Module ${Number(q.module.slice(1))} · ${KIND_HINT[q.kind] || "Choose an answer"}` }),
    h("fieldset", { class: "ex-fieldset" },
      h("legend", { class: "ex-q-title", id: "ex-q-title", tabindex: "-1" }, inline(q.prompt)),
      h("div", { class: "lh-opts" }, options)),
    h("div", { class: "ex-card-actions" }, flagBtn),
    h("div", { class: "lh-btnrow ex-pager" }, prev, next));
}

function renderNav() {
  const qs = S.attempt.questions;
  S.ui.navGrid.querySelectorAll(".ex-qbtn").forEach((btn, i) => {
    const q = qs[i];
    const answered = (S.answers[q.id] || []).length > 0;
    const flagged = S.flagged.has(q.id);
    btn.classList.toggle("is-answered", answered);
    btn.classList.toggle("is-flagged", flagged);
    btn.classList.toggle("is-current", i === S.index);
    btn.setAttribute("aria-current", i === S.index ? "step" : "false");
    btn.setAttribute("aria-label", `Question ${i + 1}${answered ? ", answered" : ", not answered"}${flagged ? ", flagged" : ""}`);
  });
}

function renderProgress() {
  const ids = S.attempt.questions.map((q) => q.id);
  S.ui.progress.textContent = `${countAnswered(S.answers, ids)} of ${ids.length} answered`;
}

function onAnswerChanged() {
  S.dirty = true;
  persistLocal();
  renderNav();
  renderProgress();
  setSaveStatus("pending");
  queueSave(700);
}

function persistLocal() {
  if (!S.attempt) return;
  S.localDraftAvailable = writeLocal(S.attempt.attemptId, { answers: S.answers, flagged: [...S.flagged], dirty: S.dirty, draftVersion: S.draftVersion });
}

function renderDraftConflict() {
  if (!S.draftConflict || !S.ui.notice) return;
  const box = h("div", { class: "lh-note lh-note--warn", role: "alert" },
    h("strong", { text: "This exam was updated in another tab" }),
    h("p", { text: "Your unsaved answers on this tab are still here. Another tab has newer saved answers. Choose which version to continue with; keeping this tab's answers will replace the newer saved draft." }),
    h("div", { class: "lh-btnrow", style: "margin-top:12px" },
      h("button", { class: "lh-btn", type: "button", text: "Use latest saved answers", onclick: () => resolveDraftConflict("server") }),
      h("button", { class: "lh-btn lh-btn--primary", type: "button", text: "Keep this tab's answers", onclick: () => resolveDraftConflict("local") })));
  S.ui.notice.replaceChildren(box);
}

function resolveDraftConflict(choice) {
  const conflict = S.draftConflict;
  if (!conflict || !S.attempt) return;
  S.answers = choice === "local" ? conflict.localAnswers : conflict.serverAnswers;
  S.draftVersion = conflict.serverVersion;
  S.draftConflict = null;
  S.dirty = choice === "local" && JSON.stringify(compactAnswers(S.answers)) !== JSON.stringify(conflict.serverAnswers);
  persistLocal();
  renderQuestion();
  renderNav();
  renderProgress();
  S.ui.notice.replaceChildren();
  if (S.dirty) {
    setSaveStatus("pending");
    queueSave(0);
  } else {
    writeLocal(S.attempt.attemptId, null);
    setSaveStatus("saved");
  }
}

async function refreshDraftConflict(id) {
  try {
    const latest = await api("GET", `premium/courses/${slug}/exam/attempts/${id}`);
    if (latest.status === "open") {
      enterAttempt(latest);
    } else if (latest.status === "exam_updated") {
      closeLocal(id);
      message("The exam was updated", closedMessage("exam_updated"), [courseLink()]);
    } else {
      closeLocal(id);
      renderResults(latest);
    }
  } catch (e) {
    if (handleClosed(e)) return;
    setSaveStatus("offline");
    showNotice("Your answers were not overwritten. Reconnect and reload this attempt to resolve the draft conflict.");
  }
}

function setSaveStatus(state) {
  const el = S.ui.saveStatus;
  if (!el) return;
  const storageWarning = " Browser storage is unavailable; keep this tab open and do not close or reload it until your answers are saved.";
  const text = {
    pending: S.localDraftAvailable ? "Saving…" : `Saving…${storageWarning}`,
    saving: S.localDraftAvailable ? "Saving…" : `Saving…${storageWarning}`,
    saved: "All answers saved",
    offline: S.localDraftAvailable
      ? "Not saved yet. Your answers are kept on this device and will be sent when the connection is back."
      : "Not saved yet." + storageWarning,
  }[state] || "";
  el.textContent = text;
  el.classList.toggle("is-warn", state === "offline" || ((state === "pending" || state === "saving") && !S.localDraftAvailable));
}

function queueSave(delay) {
  clearTimeout(S.saveTimer);
  S.saveTimer = setTimeout(flushSave, delay);
}

/** Sends the complete answer map. One request runs at a time; a change made during a request is sent next. */
async function flushSave() {
  S.saveTimer = null;
  if (S.closed || S.draftConflict || !S.dirty || !S.attempt) return;
  if (S.saving) return queueSave(300);
  const id = S.attempt.attemptId;
  const snapshot = compactAnswers(S.answers);
  S.saving = true;
  setSaveStatus("saving");
  try {
    const saved = await api("PUT", `premium/courses/${slug}/exam/attempts/${id}/answers`, { answers: snapshot, draftVersion: S.draftVersion });
    S.saving = false;
    S.saveFailures = 0;
    S.draftVersion = saved.draftVersion;
    if (JSON.stringify(compactAnswers(S.answers)) === JSON.stringify(snapshot)) S.dirty = false;
    persistLocal();
    setSaveStatus(S.dirty ? "pending" : "saved");
    if (S.dirty) queueSave(0);
  } catch (e) {
    S.saving = false;
    if (e instanceof ApiError && e.code === "draft_conflict") {
      await refreshDraftConflict(id);
      return;
    }
    if (handleClosed(e)) return;
    S.saveFailures++;
    setSaveStatus("offline");
    queueSave(retryDelayMs(S.saveFailures));
  }
}

// ---------------------------------------------------------------- Timer
function startTimer() {
  stopTimer();
  // Announce a warning only when this running page crosses its threshold.
  // Loading or reloading an attempt that already has less time must not announce
  // that ten minutes (or one minute) remain when that is no longer true.
  let previousLeft = secondsLeft(S.attempt.expiresAt, S.attempt.serverTime, Date.now(), S.fetchedAt);
  const tick = () => {
    if (S.closed || !S.attempt) return stopTimer();
    const left = secondsLeft(S.attempt.expiresAt, S.attempt.serverTime, Date.now(), S.fetchedAt);
    S.ui.timer.textContent = formatRemaining(left);
    S.ui.timer.classList.toggle("is-warn", left <= 300);
    for (const mark of [600, 60]) {
      if (previousLeft > mark && left <= mark && !S.warned.has(mark)) {
        S.warned.add(mark);
        S.ui.announce.textContent = mark === 600 ? "Ten minutes remaining." : "One minute remaining.";
      }
    }
    previousLeft = left;
    if (left <= 0) {
      stopTimer();
      S.ui.announce.textContent = "Time is up. Your answers are being submitted.";
      submitAttempt({ auto: true });
    }
  };
  tick();
  S.tick = setInterval(tick, 1000);
}

function stopTimer() {
  if (S.tick) clearInterval(S.tick);
  S.tick = null;
}

// ---------------------------------------------------------------- Submit
function closeSubmitDialog() {
  const close = S.closeSubmitModal;
  S.closeSubmitModal = null;
  close?.();
}

function confirmSubmit() {
  if (!S.attempt || S.closed || S.submitting) return;
  closeSubmitDialog();
  const ids = S.attempt.questions.map((q) => q.id);
  const unanswered = ids.length - countAnswered(S.answers, ids);
  const first = firstUnanswered(S.answers, ids);
  const flagged = ids.filter((id) => S.flagged.has(id)).length;
  const firstFlagged = ids.findIndex((id) => S.flagged.has(id));
  S.closeSubmitModal = modal("Submit your exam?", (box, close) => {
    const dismiss = () => { close(); S.closeSubmitModal = null; };
    const actions = [
      h("button", { class: "lh-btn lh-btn--quiet", type: "button", text: "Keep working", onclick: dismiss }),
    ];
    if (first >= 0) {
      actions.push(h("button", { class: "lh-btn", type: "button", text: "Go to first unanswered", onclick: () => { dismiss(); goTo(first); } }));
    }
    if (firstFlagged >= 0) {
      actions.push(h("button", { class: "lh-btn", type: "button", text: "Review first flagged question", onclick: () => { dismiss(); goTo(firstFlagged); } }));
    }
    actions.push(h("button", { class: "lh-btn lh-btn--primary", type: "button", text: "Submit now", onclick: () => { dismiss(); submitAttempt(); } }));
    box.append(
      h("h2", { text: "Submit your exam?" }),
      h("p", { class: "lh-muted", text: unanswered
        ? `You have answered ${ids.length - unanswered} of ${ids.length} questions. ${unanswered} ${unanswered === 1 ? "is" : "are"} still unanswered and will be marked wrong.`
        : `You have answered all ${ids.length} questions.` }),
      flagged ? h("p", { text: `You have flagged ${flagged} ${flagged === 1 ? "question" : "questions"} for review. Check them before submitting if needed.` }) : null,
      h("p", { text: "Once you submit, your answers are locked for this attempt. Your score and module feedback appear immediately. Detailed answer explanations are released after you pass or use all three available attempts within 24 hours." }),
      h("div", { class: "lh-btnrow", style: "margin-top:16px" }, actions));
  });
}

async function submitAttempt({ auto = false } = {}) {
  if (S.submitting || S.closed || !S.attempt) return;
  closeSubmitDialog();
  if (S.draftConflict) {
    showNotice("Resolve the draft conflict above before submitting. Your answers have not been overwritten.");
    return;
  }
  const id = S.attempt.attemptId;
  S.submitting = true;
  clearTimeout(S.saveTimer);
  setSubmitBusy(true);
  try {
    while (S.saving) await new Promise((resolve) => setTimeout(resolve, 40));
    if (S.closed || !S.attempt) return;
    if (S.draftConflict) {
      S.submitting = false;
      setSubmitBusy(false);
      showNotice("Resolve the draft conflict above before submitting. Your answers have not been overwritten.");
      return;
    }
    const r = await api("POST", `premium/courses/${slug}/exam/attempts/${id}/submit`, { answers: compactAnswers(S.answers), draftVersion: S.draftVersion });
    S.submitting = false;
    S.submitFailed = false;
    closeLocal(id);
    setUrlAttempt(id);
    renderResults(r);
  } catch (e) {
    S.submitting = false;
    setSubmitBusy(false);
    if (e instanceof ApiError && e.code === "draft_conflict") {
      await refreshDraftConflict(id);
      return;
    }
    if (handleClosed(e)) return;
    if (e instanceof ApiError && (e.status === 0 || e.status >= 500)) {
      S.submitFailed = true;
      const recovery = S.localDraftAvailable
        ? "Your answers are saved on this device. Reconnect and press Submit again."
        : "Browser storage is unavailable, so your latest answers remain only in this open tab. Keep this tab open, reconnect, and press Submit again. Do not close or reload this tab.";
      showNotice(auto
        ? `Time is up, but we could not reach the server. ${recovery}`
        : `We could not submit. ${recovery}`);
      return;
    }
    toast(e.message || "Your answers could not be submitted. Try again shortly.");
  }
}

function setSubmitBusy(busy) {
  const btn = S.ui.submitBtn;
  if (btn) {
    btn.disabled = busy;
    btn.textContent = busy ? "Submitting…" : "Review and submit";
  }
  if (S.ui.card) {
    S.ui.card.setAttribute("aria-busy", busy ? "true" : "false");
    S.ui.card.querySelectorAll("input, button").forEach((control) => {
      control.disabled = busy || (control.matches("input") && !!S.draftConflict);
    });
  }
  S.ui.navGrid?.querySelectorAll("button").forEach((control) => { control.disabled = busy; });
}

function showNotice(text) {
  const n = S.ui.notice;
  if (!n) return;
  n.replaceChildren();
  if (text) n.append(h("div", { class: "lh-note lh-note--warn", text }));
}

// Retry automatically when the device comes back online, so a dropped connection never leaves a submit stranded.
window.addEventListener("online", () => {
  if (!S.attempt || S.closed) return;
  if (S.dirty) { S.saveFailures = 0; queueSave(0); }
  if (S.submitFailed) { showNotice(""); submitAttempt(); }
});
window.addEventListener("bzl:session-lost", () => {
  if (!S.closed) { stopTimer(); S.closed = true; message("Open your private link", "Use your private link or recovery code on this device to continue.", []); }
});
window.addEventListener("beforeunload", (e) => {
  if (S.attempt && !S.closed && (S.dirty || S.submitting)) { e.preventDefault(); e.returnValue = ""; }
});

// ---------------------------------------------------------------- Results
async function downloadPremiumCertificate(certificateId, button) {
  button.disabled = true;
  try {
    const response = await api("GET", `certificates/${encodeURIComponent(certificateId)}/pdf`, undefined, { raw: true });
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = h("a", { href: url, download: `boztik-premium-certificate-${certificateId}.pdf` });
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  } catch (e) {
    toast(e.message || "The certificate PDF could not be downloaded. Try again.");
  } finally { button.disabled = false; }
}

function premiumCertificatePanel(result) {
  if (!result.passed || !result.attemptId || result.resultsAvailable === false) return null;
  const panel = h("section", { class: "lh-panel", style: "margin-top:16px" },
    h("h2", { text: "Your Premium certificate" }),
    h("p", { class: "lh-muted", text: "You passed this published exam. Claim your certificate when you are ready. The public verification page confirms certificate status; your name and course details stay hidden unless you explicitly choose to share them." }),
    h("p", { class: "lh-note", role: "note", text: "Certificate scope: this records completion of the published lessons and a pass in the automated final exam. The separate capstone project is not submitted to or graded by Boztik for certificate issuance. This certificate does not verify capstone work or independently certify practical competence, and it is not a formally accredited qualification." }));
  const name = h("input", { id: "ex-certificate-name", type: "text", maxlength: "80", autocomplete: "name", placeholder: "Name to print (leave blank to use your learning profile)" });
  const consent = h("input", { id: "ex-certificate-public-consent", type: "checkbox" });
  const consentLabel = h("label", { class: "lh-check", for: "ex-certificate-public-consent", style: "margin:12px 0" }, consent,
    h("span", { text: "I agree to show my name and course title on the public certificate verification page." }));
  const claim = h("button", { class: "lh-btn lh-btn--primary", type: "button", text: "Claim my certificate" });
  const status = h("p", { class: "lh-muted", role: "status", "aria-live": "polite" });
  claim.addEventListener("click", async () => {
    claim.disabled = true;
    status.textContent = "Issuing your certificate…";
    try {
      const body = { publicDetails: consent.checked };
      if (name.value.trim()) body.name = name.value.trim();
      const response = await api("POST", `premium/courses/${encodeURIComponent(slug)}/certificates/${encodeURIComponent(result.attemptId)}`, body);
      const c = response.certificate;
      const verify = h("a", { class: "lh-btn", href: c.verifyUrl, target: "_blank", rel: "noopener noreferrer", text: "View verification page" });
      const download = h("button", { class: "lh-btn lh-btn--primary", type: "button", text: "Download certificate (PDF)" });
      download.addEventListener("click", () => downloadPremiumCertificate(c.certificateId, download));
      panel.replaceChildren(
        h("h2", { text: "Certificate issued" }),
        h("p", { text: c.courseTitle }),
        h("p", { class: "lh-muted", text: `Issued to ${c.learnerName} · ${c.scorePercent}%` }),
        h("p", { class: "lh-muted", text: c.publicDetails ? "Your name and course title are visible on the public verification page." : "Your public verification page does not disclose your name or course details." }),
        h("div", { class: "lh-btnrow" }, download, verify));
    } catch (e) {
      status.textContent = e.message || "The certificate could not be issued. Your exam result is unchanged.";
      claim.disabled = false;
    }
  });
  panel.append(
    h("div", { class: "lh-field" }, h("label", { for: "ex-certificate-name", text: "Certificate name" }), name),
    consentLabel,
    h("p", { class: "lh-muted", text: "Public details are off by default. This choice affects the public verification page, not your private certificate PDF." }),
    status,
    h("div", { class: "lh-btnrow", style: "margin-top:12px" }, claim));
  return panel;
}

function renderResults(r) {
  stopTimer();
  const passed = !!r.passed;
  const resultsAvailable = r.resultsAvailable !== false;
  const answerReviewAvailable = r.answerReviewAvailable !== false;
  const moduleRows = Object.entries(r.byModule || {}).map(([m, v]) => {
    const pct = v.total ? Math.round((100 * v.correct) / v.total) : 0;
    return h("div", { class: "lh-modbar" },
      h("span", { class: "t", text: `Module ${Number(m.slice(1))}` }),
      h("b", { text: `${v.correct}/${v.total}` }),
      h("div", { class: "lh-bar", role: "progressbar", "aria-valuenow": pct, "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuetext": `${v.correct} of ${v.total} correct (${pct}%)`, "aria-label": `Module ${Number(m.slice(1))} score` }, h("span", { style: `width:${pct}%` })));
  });
  const review = (resultsAvailable && answerReviewAvailable ? r.results || [] : []).map((q, i) => {
    const chosen = q.chosen || [];
    const correctSet = new Set(q.correctIndexes || []);
    const youWereRight = !!q.correct;
    return h("article", { class: "lh-q ex-review", "aria-labelledby": `ex-review-title-${i + 1}` },
      h("p", { class: "lh-muted", text: `Question ${i + 1} · ${youWereRight ? "Correct" : "Not correct"}` }),
      h("h3", { class: "ex-q-title", id: `ex-review-title-${i + 1}` }, inline(q.prompt)),
      h("div", { class: "lh-opts" }, q.options.map((text, idx) => {
        const cls = correctSet.has(idx) ? "is-right" : chosen.includes(idx) ? "is-wrong" : "";
        const tag = correctSet.has(idx) ? "Correct answer" : chosen.includes(idx) ? "Your answer" : "";
        return h("div", { class: `lh-opt ${cls}` }, h("span", { class: "ex-opt-text" }, inline(text)), tag ? h("small", { class: "lh-muted", text: ` · ${tag}` }) : null);
      })),
      h("div", { class: "lh-callout lh-callout--tip", role: "note" }, h("strong", { class: "t", text: "Why" }), h("div", {}, inline(q.explain))));
  });
  clear(app).append(
    h("section", { class: `lh-panel ex-score ${passed ? "is-pass" : "is-fail"}`, "aria-labelledby": "ex-result-title" },
      h("p", { class: "lh-muted", text: `${S.courseTitle} · Final exam result` }),
      h("h1", { id: "ex-result-title", tabindex: "-1", text: "Final exam result" }),
      h("p", { class: "ex-score-num", "aria-label": `Score ${r.scorePercent} percent` }, `${r.scorePercent ?? 0}%`),
      h("p", { class: "ex-score-label", role: "status", "aria-live": "polite", text: resultLabel(passed) }),
      h("p", { class: "lh-muted", text: resultsAvailable
        ? `You answered ${r.correctCount} of ${r.total} correctly. The pass mark is ${r.passMark}%.`
        : `The exam was updated after this attempt, so question-by-question results are no longer available. Your recorded score is ${r.scorePercent ?? 0}%.` }),
      r.expired ? h("p", { class: "lh-note", text: "Time ran out, so your last saved answers were marked." }) : null,
      h("div", { class: "lh-btnrow", style: "margin-top:16px" },
        h("a", { class: "lh-btn", href: `/learning/premium/course/?course=${encodeURIComponent(slug || "")}`, text: "Back to the course" }),
        h("a", { class: "lh-btn", href: examBase, text: "Exam overview and new attempt" }))),
    premiumCertificatePanel(r),
    moduleRows.length ? h("section", { class: "lh-panel", style: "margin-top:16px" },
      h("h2", { text: "By module" }),
      h("p", { class: "lh-muted", text: "These module scores are diagnostic feedback to guide your revision. The pass mark applies to your overall exam score; individual modules do not have separate pass thresholds." }),
      h("div", { class: "lh-modbars", style: "margin-top:12px" }, moduleRows)) : null,
    resultsAvailable && answerReviewAvailable ? h("section", { style: "margin-top:24px" }, h("h2", { text: "Review your answers" }), h("p", { class: "lh-muted", text: "Detailed correct answers and explanations are available for this attempt." }), ...review)
      : resultsAvailable ? h("section", { class: "lh-panel", style: "margin-top:24px" }, h("h2", { text: "Detailed answer review is not available yet" }), h("p", { class: "lh-muted", text: "To protect exam integrity, correct options and explanations are released after you pass or use all three available attempts within the rolling 24-hour window. Your score and module-level feedback are available above." })) : null);
  document.title = `Final exam result — ${S.courseTitle}`;
  window.scrollTo?.(0, 0);
  document.getElementById("ex-result-title")?.focus?.();
}

start();
