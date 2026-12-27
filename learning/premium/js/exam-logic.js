// Pure helpers for the Premium exam page. No DOM, no network: everything here is unit-testable in the browser.
// The server is the authority on time, answers and marking. These helpers only decide what the page shows and when it saves.

export const KIND_HINT = {
  single: "Choose one answer",
  scenario: "Choose one answer",
  truefalse: "True or false",
  multi: "Choose all that apply",
};

export const isMultiKind = (kind) => kind === "multi";

/** Seconds as H:MM:SS when an hour or more remains, otherwise MM:SS. Never negative. */
export function formatRemaining(totalSeconds) {
  const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const seconds = s % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return hours ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

/** Seconds left on the server's clock. The page only uses its own clock for the difference, so a wrong device clock does not matter. */
export function secondsLeft(expiresAt, serverTime, clientNowMs, clientTimeAtFetchMs) {
  const elapsedSinceFetch = (clientNowMs - clientTimeAtFetchMs) / 1000;
  return Math.floor(expiresAt - (serverTime + elapsedSinceFetch));
}

/** Applies one click. Single-answer questions keep exactly one option; multi-answer questions toggle. */
export function toggleChoice(current, index, multi) {
  const list = Array.isArray(current) ? current : [];
  if (!multi) return [index];
  return list.includes(index) ? list.filter((x) => x !== index) : [...list, index].sort((a, b) => a - b);
}

/** Keeps only questions that have at least one option chosen, so the saved map stays small and honest. */
export function compactAnswers(answers) {
  const out = {};
  for (const [id, value] of Object.entries(answers || {})) {
    if (Array.isArray(value) && value.length) out[id] = [...value].sort((a, b) => a - b);
  }
  return out;
}

export function countAnswered(answers, ids) {
  return ids.filter((id) => Array.isArray(answers[id]) && answers[id].length > 0).length;
}

/** Index of the first question with no answer, or -1 when every question is answered. */
export function firstUnanswered(answers, ids) {
  return ids.findIndex((id) => !(Array.isArray(answers[id]) && answers[id].length > 0));
}

/** Milliseconds to wait before the next save attempt. Grows with each failure and stops at 30 seconds. */
export function retryDelayMs(failures) {
  return Math.min(30000, 1000 * 2 ** Math.min(Math.max(0, failures), 5));
}

/**
 * A local copy is kept only while a change is unsaved (dirty). It is the complete answer map as the learner last left it,
 * so it replaces the server copy when it exists. Otherwise the server copy is used.
 */
export function chooseAnswers(serverAnswers, localDraft) {
  if (localDraft && localDraft.dirty && localDraft.answers && typeof localDraft.answers === "object") {
    return compactAnswers(localDraft.answers);
  }
  return compactAnswers(serverAnswers);
}

/** Pass or fail for display only. The server's `passed` value is the one that counts. */
export function resultLabel(passed) {
  return passed ? "Passed" : "Not passed yet";
}

/** Plain-language reason for the message shown when an attempt is closed by the server. */
export function closedMessage(code) {
  switch (code) {
    case "already_submitted": return "This attempt has already been marked.";
    case "attempt_expired": return "The time for this attempt has run out.";
    case "exam_updated": return "The exam was updated after this attempt started. Start a new attempt to sit the updated exam.";
    case "premium_access_required": return "Your access to this course is not active, so this attempt cannot be saved or marked.";
    default: return "This attempt is no longer open.";
  }
}
