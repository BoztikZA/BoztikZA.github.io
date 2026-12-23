// Post-completion student feedback, optional testimonial consent and persistent reminder.
// Never gates certificates: learners can skip at any time or submit feedback later.
import { api, h, clear } from "./core.js";

export const FEEDBACK_MAX_CHARS = 1800;
export const RATING_LABELS = ["", "Poor", "Fair", "Good", "Very good", "Excellent"];

export const feedbackSkipKey = (courseSlug) => `bzl.feedback.skipped.${courseSlug}`;

export const normalizeFeedbackText = (value) =>
  String(value ?? "").replace(/\s+/g, " ").trim();

export function buildFeedbackPayload({ courseSlug, rating, text, publishConsent }) {
  const cleanText = normalizeFeedbackText(text);
  return {
    courseSlug,
    rating: Number(rating),
    text: cleanText,
    displayMode: "anonymous",
    publishConsent: Boolean(publishConsent && cleanText.length > 0),
    achievementConsent: false,
  };
}

const skipStorage = {
  get(courseSlug) {
    try { return localStorage.getItem(feedbackSkipKey(courseSlug)) === "1"; } catch { return false; }
  },
  set(courseSlug, skipped) {
    try {
      if (skipped) localStorage.setItem(feedbackSkipKey(courseSlug), "1");
      else localStorage.removeItem(feedbackSkipKey(courseSlug));
    } catch { /* storage unavailable */ }
  },
};

export async function renderPostCompletionFeedback(slot, { courseSlug, onContinueToCertificate } = {}) {
  if (!slot || !courseSlug) return;

  let mine;
  try {
    mine = await api("GET", "reviews/mine");
  } catch {
    return; // Feedback is optional; never block or error the completion screen if unavailable.
  }
  if (!mine?.feedbackEnabled) return;

  const existing = (mine.reviews || []).find(
    (r) => r.course_slug === courseSlug && !["rejected", "withdrawn"].includes(r.status),
  );
  if (existing) {
    skipStorage.set(courseSlug, false);
    clear(slot);
    return;
  }

  let draft = { rating: 0, text: "", publishConsent: false };

  const renderThankYou = (queuedForModeration) => {
    clear(slot).append(
      h("section", { class: "lh-panel lh-panel--neon lh-feedback lh-feedback--done", "aria-labelledby": "feedback-done-title" },
        h("span", { class: "lh-eyebrow", text: "Feedback received" }),
        h("h2", { id: "feedback-done-title", tabindex: "-1", style: "font-size:1.3rem;margin:8px 0 8px", text: "Thank you for your feedback" }),
        h("p", { class: "lh-muted", text: "Your course feedback has been received and saved. It helps us improve Boztik Learning for everyone." }),
        queuedForModeration
          ? h("p", { class: "lh-muted", style: "margin-top:8px", text: "Your written testimonial will be reviewed by our team before any public display." })
          : null),
    );
    slot.querySelector("#feedback-done-title")?.focus({ preventScroll: true });
  };

  const renderReminder = () => {
    clear(slot).append(
      h("aside", { class: "lh-panel lh-feedback-reminder", "aria-labelledby": "feedback-reminder-title" },
        h("div", { class: "lh-feedback-reminder__body" },
          h("span", { class: "lh-eyebrow", text: "Course feedback" }),
          h("h2", { id: "feedback-reminder-title", style: "font-size:1.08rem;margin:6px 0 4px", text: "Have a moment to share how this course went?" }),
          h("p", { class: "lh-muted", style: "font-size:.92rem;margin:0", text: "You can leave a quick star rating and optional feedback whenever you are ready." })),
        h("button", {
          class: "lh-btn lh-btn--sm",
          type: "button",
          text: "Leave Course Feedback",
          onclick: () => {
            skipStorage.set(courseSlug, false);
            renderForm(true);
          },
        })),
    );
  };

  const renderForm = (focusHeading) => {
    let selectedRating = draft.rating;
    let hoveredRating = 0;
    let submitting = false;

    const ratingStatus = h("p", {
      id: "feedback-rating-status",
      class: "lh-feedback__rating-status",
      "aria-live": "polite",
    });

    const starButtons = [1, 2, 3, 4, 5].map((value) =>
      h("button", {
        type: "button",
        class: "lh-star",
        role: "radio",
        "aria-checked": "false",
        "aria-label": `${value} ${value === 1 ? "star" : "stars"} — ${RATING_LABELS[value]}`,
        "data-value": String(value),
        tabindex: (selectedRating ? value === selectedRating : value === 1) ? "0" : "-1",
      }, "★"),
    );

    const syncStars = () => {
      const displayValue = hoveredRating || selectedRating;
      starButtons.forEach((btn, idx) => {
        const v = idx + 1;
        const isSelected = v === selectedRating;
        const isFilled = v <= displayValue;
        btn.classList.toggle("is-filled", isFilled);
        btn.classList.toggle("is-selected", isSelected);
        btn.setAttribute("aria-checked", String(isSelected));
        btn.setAttribute("tabindex", (selectedRating ? isSelected : v === 1) ? "0" : "-1");
      });
      ratingStatus.textContent = selectedRating
        ? `${selectedRating} of 5 stars — ${RATING_LABELS[selectedRating]}`
        : "Select a rating from 1 to 5 stars";
    };

    const selectRating = (value, moveFocus = false) => {
      selectedRating = value;
      draft.rating = value;
      err.hidden = true;
      err.textContent = "";
      syncStars();
      if (moveFocus) starButtons[value - 1]?.focus();
    };

    const starsGroup = h("div", {
      class: "lh-stars",
      role: "radiogroup",
      "aria-labelledby": "feedback-rating-label",
      "aria-describedby": "feedback-rating-status",
      onmouseleave: () => { hoveredRating = 0; syncStars(); },
    }, starButtons);

    starButtons.forEach((btn, idx) => {
      const v = idx + 1;
      btn.addEventListener("click", () => selectRating(v));
      btn.addEventListener("mouseenter", () => { hoveredRating = v; syncStars(); });
      btn.addEventListener("keydown", (e) => {
        if (e.key === "ArrowRight" || e.key === "ArrowUp") {
          e.preventDefault();
          selectRating(v < 5 ? v + 1 : 1, true);
        } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
          e.preventDefault();
          selectRating(v > 1 ? v - 1 : 5, true);
        } else if (e.key === "Home") {
          e.preventDefault();
          selectRating(1, true);
        } else if (e.key === "End") {
          e.preventDefault();
          selectRating(5, true);
        }
      });
    });

    const textarea = h("textarea", {
      id: "feedback-text",
      name: "text",
      rows: 4,
      maxlength: FEEDBACK_MAX_CHARS,
      placeholder: "Share what you enjoyed, what you learned, or what could be improved (optional)…",
    });
    textarea.value = draft.text;

    const charCount = h("span", {
      id: "feedback-char-count",
      class: "lh-feedback__count",
      "aria-live": "polite",
    });

    const updateCounter = () => {
      const len = textarea.value.length;
      draft.text = textarea.value;
      charCount.textContent = `${len.toLocaleString()} / ${FEEDBACK_MAX_CHARS.toLocaleString()} characters`;
      charCount.classList.toggle("is-near", len >= FEEDBACK_MAX_CHARS - 150);
    };
    textarea.addEventListener("input", updateCounter);

    const consentCheckbox = h("input", {
      type: "checkbox",
      id: "feedback-consent",
      name: "publishConsent",
      checked: draft.publishConsent || null,
      onchange: () => { draft.publishConsent = consentCheckbox.checked; },
    });

    const err = h("p", { id: "feedback-error", class: "lh-error", role: "alert", hidden: true });
    const submitBtn = h("button", { class: "lh-btn lh-btn--primary", type: "submit", text: "Submit My Feedback" });
    const skipBtn = h("button", {
      class: "lh-btn lh-btn--quiet",
      type: "button",
      text: "Skip for now – Continue to Certificate",
      onclick: () => {
        if (submitting) return;
        skipStorage.set(courseSlug, true);
        renderReminder();
        onContinueToCertificate?.();
      },
    });

    const form = h("form", { class: "lh-panel lh-panel--neon lh-feedback", "aria-labelledby": "feedback-title", novalidate: true },
      h("span", { class: "lh-eyebrow", text: "Course completed · Optional feedback" }),
      h("h2", { id: "feedback-title", tabindex: "-1", style: "font-size:clamp(1.28rem,2.8vw,1.6rem);margin:8px 0 8px", text: "Help us improve Boztik Learning" }),
      h("p", { class: "lh-muted", style: "margin-bottom:18px", text: "Your experience matters. Take a moment to tell us what you thought of this course. Your feedback helps us make learning better for everyone." }),
      h("div", { class: "lh-field" },
        h("label", { id: "feedback-rating-label", text: "Course rating" }),
        starsGroup,
        ratingStatus),
      h("div", { class: "lh-field" },
        h("label", { for: "feedback-text", text: "What did you enjoy about this course? What did you learn? What could we improve?" }),
        textarea,
        h("div", { class: "lh-feedback__counter" },
          h("span", { class: "lh-muted", text: "Written feedback is optional." }),
          charCount)),
      h("label", { class: "lh-check lh-feedback__consent" },
        consentCheckbox,
        h("span", {},
          h("strong", { text: "I give Boztik permission to publish my written feedback as a student testimonial in the Boztik Learning Hub, including its public 'What learners are saying' section." }),
          " My testimonial will only be published after moderation.")),
      err,
      h("div", { class: "lh-btnrow", style: "margin-top:16px" }, submitBtn, skipBtn));

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (submitting) return;
      err.hidden = true;
      err.textContent = "";

      if (selectedRating < 1 || selectedRating > 5) {
        err.textContent = "Please select a star rating from 1 to 5 before submitting.";
        err.hidden = false;
        starButtons[0]?.focus();
        return;
      }

      const payload = buildFeedbackPayload({
        courseSlug,
        rating: selectedRating,
        text: textarea.value,
        publishConsent: consentCheckbox.checked,
      });

      if (payload.text.length > FEEDBACK_MAX_CHARS) {
        err.textContent = `Written feedback must be ${FEEDBACK_MAX_CHARS.toLocaleString()} characters or fewer.`;
        err.hidden = false;
        textarea.focus();
        return;
      }

      submitting = true;
      submitBtn.disabled = true;
      skipBtn.disabled = true;
      submitBtn.textContent = "Submitting…";

      try {
        await api("POST", "reviews", payload);
        skipStorage.set(courseSlug, false);
        renderThankYou(payload.publishConsent);
      } catch (ex) {
        if (ex?.status === 409 || ex?.code === "review_exists") {
          try {
            const check = await api("GET", "reviews/mine");
            const saved = (check?.reviews || []).find(
              (r) => r.course_slug === courseSlug && !["rejected", "withdrawn"].includes(r.status),
            );
            if (saved) {
              skipStorage.set(courseSlug, false);
              renderThankYou(Boolean(saved.publish_consent));
              return;
            }
          } catch { /* fall through to retry message */ }
          submitting = false;
          submitBtn.disabled = false;
          skipBtn.disabled = false;
          submitBtn.textContent = "Submit My Feedback";
          err.textContent = "We could not confirm whether your feedback was saved. Your comments are still here — please try again.";
          err.hidden = false;
          return;
        }
        submitting = false;
        submitBtn.disabled = false;
        skipBtn.disabled = false;
        submitBtn.textContent = "Submit My Feedback";
        err.textContent = ex?.message || "We could not save your feedback right now. Your comments are still here — please try again.";
        err.hidden = false;
      }
    });

    syncStars();
    updateCounter();
    clear(slot).append(form);
    if (focusHeading) form.querySelector("#feedback-title")?.focus({ preventScroll: true });
  };

  if (skipStorage.get(courseSlug)) renderReminder();
  else renderForm(false);
}
