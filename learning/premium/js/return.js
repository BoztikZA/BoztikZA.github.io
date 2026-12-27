// Return page after PayPal. A redirect is NOT proof of payment: this page asks the server to verify the order with PayPal,
// and shows whatever the server reports. Nothing on this page grants access.
import { api, session, h, $, clear } from "../../js/core.js";

const app = $("#app");
const q = new URLSearchParams(location.search);
const ref = /^BZP-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/.test(q.get("ref") || "") ? q.get("ref") : null;

const panel = (title, text, links = []) => {
  clear(app).append(h("div", { class: "lh-panel lh-panel--neon lh-narrow" },
    h("h1", { text: title }), h("p", { class: "lh-muted", style: "margin:12px 0 18px", text }),
    h("p", { class: "lh-btnrow" }, [
      h("a", { class: "lh-btn lh-btn--primary", href: "/learning/premium/", text: "Premium courses" }),
      ...links,
    ])));
};

function courseLink(slug) {
  return h("a", { class: "lh-btn", href: `/learning/premium/course/?course=${encodeURIComponent(slug)}`, text: "Open course" });
}

(async function () {
  if (q.get("cancelled") === "1") return panel("Checkout cancelled", "No payment was taken. You can start again from the Premium page whenever you like.");
  if (!ref) return panel("Payment reference missing", "Open your Premium courses page to see your purchases.");
  if (!session.get()) return panel("Open your private link", "This payment is linked to your private learning session. Open your private link on this device, or recover your session, to see its status.");

  clear(app).append(h("div", { class: "lh-panel lh-narrow" }, h("h1", { text: "Checking with PayPal…" }),
    h("p", { class: "lh-muted", text: "We are asking PayPal to confirm this payment. This usually takes a few seconds." })));

  let last = null;
  for (let i = 0; i < 12; i++) {
    try {
      const r = await api("POST", `premium/purchases/${ref}/verify`);
      last = r.purchase;
      if (last.access === "active") return panel("Payment confirmed", last.message, [courseLink(last.courseSlug)]);
      if (last.access === "failed" || last.access === "none") return panel("Payment not completed", last.message);
    } catch (e) {
      if (e.status === 404) return panel("Purchase not found", "We could not find this purchase on your session. If you bought from another device, open your private link there.");
      if (e.code === "invalid_session") return panel("Open your private link", "Your session is no longer valid on this device. Use your private link or recovery code to continue.");
      last = { message: e.message };
    }
    await new Promise((resolve) => setTimeout(resolve, 2500));
  }
  panel("Still waiting for PayPal", last?.message || "PayPal has not confirmed this payment yet. If you completed checkout, this can take a few minutes. Keep your reference: " + ref + ". You will get access once PayPal confirms the payment, and you can come back to this page.");
})();
