import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "../../..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

// Provide minimal browser globals before importing client modules that read location.hostname or window at load time.
(globalThis as any).location = { hostname: "localhost" };
(globalThis as any).window = { addEventListener: () => {} };
const feedbackMod = await import("../../../learning/js/feedback.js");

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL ${name}:`, err);
  }
}

console.log("\nBoztik Learning post-completion feedback");

await test("normalizeFeedbackText trims and collapses whitespace cleanly", () => {
  assert.equal(feedbackMod.normalizeFeedbackText("   \n\t  "), "");
  assert.equal(feedbackMod.normalizeFeedbackText("  Great   course!\n\nLoved it. "), "Great course! Loved it.");
  assert.equal(feedbackMod.normalizeFeedbackText(null), "");
});

await test("buildFeedbackPayload handles rating-only and written testimonial consent separately", () => {
  const ratingOnly = feedbackMod.buildFeedbackPayload({
    courseSlug: "practical-ai-productivity",
    rating: 4,
    text: "   ",
    publishConsent: true,
  });
  assert.equal(ratingOnly.rating, 4);
  assert.equal(ratingOnly.text, "");
  assert.equal(ratingOnly.publishConsent, false, "empty written text must never carry publishConsent=true");
  assert.equal(ratingOnly.displayMode, "anonymous");

  const withConsent = feedbackMod.buildFeedbackPayload({
    courseSlug: "practical-ai-productivity",
    rating: 5,
    text: "Clear examples and practical exercises.",
    publishConsent: true,
  });
  assert.equal(withConsent.text, "Clear examples and practical exercises.");
  assert.equal(withConsent.publishConsent, true);

  const withoutConsent = feedbackMod.buildFeedbackPayload({
    courseSlug: "practical-ai-productivity",
    rating: 2,
    text: "Pacing felt a bit fast in module 3.",
    publishConsent: false,
  });
  assert.equal(withoutConsent.publishConsent, false);
});

await test("feedbackSkipKey is scoped per course slug", () => {
  assert.equal(feedbackMod.feedbackSkipKey("practical-ai-productivity"), "bzl.feedback.skipped.practical-ai-productivity");
  assert.notEqual(
    feedbackMod.feedbackSkipKey("practical-ai-productivity"),
    feedbackMod.feedbackSkipKey("cybersecurity-digital-safety"),
  );
});

await test("feedback UI copy, accessibility attributes, consent defaults and non-gating flow", () => {
  const feedbackSrc = read("learning/js/feedback.js");
  const examSrc = read("learning/js/exam.js");
  const dashboardSrc = read("learning/js/dashboard.js");
  const cssSrc = read("learning/learning.css");

  // Required copy
  assert.match(feedbackSrc, /Help us improve Boztik Learning/);
  assert.match(feedbackSrc, /Your experience matters\. Take a moment to tell us what you thought of this course\. Your feedback helps us make learning better for everyone\./);
  assert.match(feedbackSrc, /What did you enjoy about this course\? What did you learn\? What could we improve\?/);
  assert.match(feedbackSrc, /Submit My Feedback/);
  assert.match(feedbackSrc, /Skip for now – Continue to Certificate/);
  assert.match(feedbackSrc, /Leave Course Feedback/);
  assert.match(feedbackSrc, /I give Boztik permission to publish my written feedback as a student testimonial in the Boztik Learning Hub, including its public 'What learners are saying' section\./);

  // Accessibility & keyboard controls
  assert.match(feedbackSrc, /role:\s*"radiogroup"/);
  assert.match(feedbackSrc, /role:\s*"radio"/);
  assert.match(feedbackSrc, /"aria-checked"/);
  assert.match(feedbackSrc, /ArrowRight/);
  assert.match(feedbackSrc, /ArrowLeft/);
  assert.match(feedbackSrc, /maxlength:\s*FEEDBACK_MAX_CHARS/);

  // XSS safety: never use innerHTML/outerHTML/insertAdjacentHTML
  for (const src of [feedbackSrc, examSrc, dashboardSrc]) {
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML/);
  }

  // Certificate claim always renders on pass, independent of feedback
  const passBlock = examSrc.slice(examSrc.indexOf("renderClaim(claim, r)") - 120, examSrc.indexOf("renderClaim(claim, r)") + 350);
  assert.match(passBlock, /renderClaim\(claim,\s*r\)/);
  assert.match(passBlock, /renderPostCompletionFeedback\(/);

  // 409 review_exists recovery logic
  assert.match(feedbackSrc, /review_exists/);
  assert.match(feedbackSrc, /api\("GET",\s*"reviews\/mine"\)/);
  assert.match(feedbackSrc, /We could not confirm whether your feedback was saved/);

  // Modal sits above sticky header (z-index: 999)
  assert.match(cssSrc, /\.lh-modal\{[^}]*z-index:1050/);

  // CSS tokens & star rating classes present
  assert.match(cssSrc, /\.lh-stars/);
  assert.match(cssSrc, /\.lh-star\.is-filled/);
  assert.match(cssSrc, /\.lh-feedback-reminder/);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
