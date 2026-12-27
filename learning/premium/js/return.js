// Return page after PayPal. A redirect is NOT proof of payment: this page asks the server to verify the order with PayPal,
// and shows whatever the server reports. Nothing on this page grants access.
import { api, session, h, $, clear } from "../../js/core.js";

const app = $("#app");
const q = new URLSearchParams(location.search);
const ref = /^BZP-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/.test(q.get("ref") || "") ? q.get("ref") : null;

const panel = (title, text, links = [], receipt = null) => {
  clear(app).append(h("div", { class: "lh-panel lh-panel--neon lh-narrow" },
    h("h1", { text: title }), h("p", { class: "lh-muted", style: "margin:12px 0 18px", text }),
    receipt,
    h("p", { class: "lh-btnrow" }, [
      h("a", { class: "lh-btn lh-btn--primary", href: "/learning/premium/", text: "Premium courses" }),
      ...links,
    ])));
};

function paymentReceipt(purchase) {
  const partialRefund = purchase?.status === "partially_refunded";
  if (!purchase || (!partialRefund && purchase.status !== "completed") || !purchase.paidAt) return null;
  const date = new Date(purchase.paidAt * 1000);
  const paid = Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat(undefined, { dateStyle: "long", timeStyle: "short" }).format(date);
  const money = (cents) => new Intl.NumberFormat(undefined, { style: "currency", currency: purchase.currency || "USD" }).format((cents || 0) / 100);
  const row = (label, value) => h("div", { class: "lh-receipt__row" }, h("dt", { text: label }), h("dd", { text: value || "—" }));
  const refundDescription = !partialRefund ? null : purchase.refundAmountKnown
    ? money(purchase.refundedCents)
    : "Under review — exact amount not confirmed";
  const netDescription = partialRefund && purchase.refundAmountKnown
    ? money(Math.max(0, (purchase.amountCents || 0) - (purchase.refundedCents || 0)))
    : null;
  const accessDescription = purchase.access === "active"
    ? "Active — lifetime course access"
    : purchase.access === "pending"
      ? "Being activated — not yet available"
      : "Not active — contact Boztik support";
  const receipt = h("section", { class: "lh-receipt", "aria-labelledby": "lh-receipt-title" },
    h("div", { class: "lh-receipt__brand" },
      h("div", { class: "lh-receipt__issuer" },
        h("img", { class: "lh-receipt__logo", src: "/learning/assets/brand/boztik-learning-mark.svg", alt: "Boztik Learning" }),
        h("span", { class: "lh-eyebrow", text: "Boztik Learning Premium" })),
      h("span", { class: "lh-receipt__paid", text: partialRefund ? "Partial refund recorded" : "Payment received" })),
    h("h2", { id: "lh-receipt-title", text: partialRefund ? "Payment and refund record" : "Payment receipt" }),
    h("p", { class: "lh-muted", text: partialRefund
      ? purchase.refundAmountKnown
        ? `PayPal recorded a partial refund of ${money(purchase.refundedCents)}. ${purchase.access === "active" ? "Your course access remains active while the payment is reviewed." : "Course access is not active while the payment is reviewed."}`
        : `PayPal reported a partial refund, but the exact amount could not be confirmed. ${purchase.access === "active" ? "Your course access remains active while the payment is reviewed." : "Course access is not active while the payment is reviewed."}`
      : purchase.access === "active"
        ? "Your payment has been verified with PayPal and your course access is active."
        : "Your payment has been verified with PayPal. Course access is still being activated; keep this receipt and return to your Premium page to check its status." }),
    h("dl", { class: "lh-receipt__details" },
      row("Learner", purchase.learnerName),
      row("Learner code", purchase.learnerRef),
      row("Course", purchase.courseTitle),
      row("Original amount paid", money(purchase.amountCents)),
      ...(partialRefund ? [row("Amount refunded", refundDescription)] : []),
      ...(netDescription ? [row("Net amount retained", netDescription)] : []),
      row("Payment date", paid),
      row("Payment reference", purchase.reference),
      row("Payment provider", "PayPal"),
      row("PayPal order ID", purchase.paypalOrderId),
      row("PayPal capture ID", purchase.paypalCaptureId),
      row("Payment status", partialRefund ? "Partially refunded" : "Completed"),
      row("Course access", accessDescription)),
    h("p", { class: "lh-receipt__footnote", text: "Keep this receipt and your learner code for your records. Boztik does not store card details; payment processing is handled by PayPal." }));
  const print = h("button", { class: "lh-btn lh-btn--primary", type: "button", text: "Print / Save receipt as PDF" });
  print.addEventListener("click", () => window.print());
  return h("div", { class: "lh-receipt-wrap" }, receipt, h("div", { class: "lh-btnrow lh-receipt__actions" }, print));
}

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
      if (last.status === "partially_refunded") {
        const links = last.access === "active" ? [courseLink(last.courseSlug)] : [];
        return panel("Partial refund recorded", last.message, links, paymentReceipt(last));
      }
      if (last.access === "active") return panel("Payment confirmed", last.message, [courseLink(last.courseSlug)], paymentReceipt(last));
      if (last.status === "completed" && last.access === "pending") {
        return panel("Payment received — access is being prepared", last.message, [], paymentReceipt(last));
      }
      if (last.status === "review") return panel("Payment needs review", last.message);
      if (last.status === "refunded") return panel("Payment refunded", last.message);
      if (last.access === "failed") return panel("Payment not completed", last.message);
      if (last.access === "none") return panel("Course access unavailable", last.message);
    } catch (e) {
      if (e.status === 404) return panel("Purchase not found", "We could not find this purchase on your session. If you bought from another device, open your private link there.");
      if (e.code === "invalid_session") return panel("Open your private link", "Your session is no longer valid on this device. Use your private link or recovery code to continue.");
      last = { message: e.message };
    }
    await new Promise((resolve) => setTimeout(resolve, 2500));
  }
  panel("Still waiting for PayPal", last?.message || "PayPal has not confirmed this payment yet. If you completed checkout, this can take a few minutes. Keep your reference: " + ref + ". You will get access once PayPal confirms the payment, and you can come back to this page.");
})();
