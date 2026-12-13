// Contribution return page. A browser redirect is NOT proof of payment: this page only reports what PayPal's verified webhook has recorded.
import { api, session, h, $, clear, dollars } from "./core.js";

const app = $("#app");
const q = new URLSearchParams(location.search);
const id = q.get("c") || "";
const publicFlow = q.get("public") === "1";
const hasLearnerSession = Boolean(session.get());

const box = (title, text, extra) => {
  const links = publicFlow || !hasLearnerSession
    ? [h("a", { class: "lh-btn lh-btn--primary", href: "/learning/", text: "Back to the Learning Hub" })]
    : [h("a", { class: "lh-btn lh-btn--primary", href: "/learning/dashboard/", text: "My learning" })];
  links.push(h("a", { class: "lh-btn", href: "/learning/", text: "Browse free courses" }));
  clear(app).append(h("div", { class: "lh-panel lh-panel--neon lh-narrow" },
    h("h1", { text: title }),
    h("p", { class: "lh-muted", style: "margin:12px 0 18px", text }),
    extra,
    h("p", { class: "lh-btnrow", style: "margin-top:16px" }, links)));
};

(async function () {
  if (q.get("cancelled") === "1") return box("No problem", "The checkout was cancelled. No contribution was confirmed, and all courses, assessments and certificates remain free.");
  if (!/^[a-z0-9]{16}$/.test(id)) return box("Thank you", "If you completed a contribution, thank you. Payment confirmation is handled securely by PayPal and never affects your learning.");
  if (!publicFlow && !hasLearnerSession) return box("Thank you", "If you completed a contribution linked to your learner session, open your private learning link to check its status. Your certificate does not depend on it.");

  box("Checking with PayPal…", "Waiting for PayPal to confirm your contribution. This usually takes a few seconds.");
  const statusPath = publicFlow ? `contributions/public/${id}` : `contributions/${id}`;
  for (let i = 0; i < 12; i++) {
    try {
      const s = await api("GET", statusPath, undefined, { auth: !publicFlow });
      if (s.status === "completed") return box("Thank you so much", `Your ${dollars(s.amountCents)} contribution was confirmed. It helps maintain the Learning Hub and develop more free courses.`);
      if (s.status === "failed") return box("That did not go through", "PayPal did not confirm the payment, so it has not been recorded as a contribution. You can try again whenever you like — or not at all.");
      if (s.status === "refunded") return box("Contribution refunded", "This contribution was refunded. Thank you for supporting free learning.");
    } catch (e) {
      return box("We could not check that", e.message || "Please return to the Learning Hub. A redirect alone is not proof of payment.");
    }
    await new Promise((resolve) => setTimeout(resolve, 2500));
  }
  box("Still waiting for PayPal", "PayPal has not confirmed this contribution yet. If you completed checkout, confirmation can take a few minutes. We only record a contribution after PayPal verifies the payment.");
})();
