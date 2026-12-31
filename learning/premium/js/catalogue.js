// Premium catalogue page: shows the three courses, what they contain, the $5 price, and the purchase flow.
// A browser redirect is never treated as payment. The return page asks the server to verify with PayPal.
import { api, session, h, $, clear, modal, toast, dollars, saveLinkScreen, explainerNote, ApiError } from "../../js/core.js";
import { fetchPremiumAccount } from "./api-helpers.js?v=20261226b";

const app = $("#app");
const CYBERSECURITY_COURSE_SLUG = "advanced-cybersecurity-ethical-hacking";

async function loadMarketing() {
  const res = await fetch("/learning/premium/data/courses.json", { cache: "no-cache" });
  if (!res.ok) throw new Error("catalogue unavailable");
  return (await res.json()).courses;
}

function list(items, ordered = false) {
  return h(ordered ? "ol" : "ul", { class: "lh-muted", style: "margin:6px 0 0 18px" }, items.map((t) => h("li", { text: t })));
}

function courseCard(c, { price, owned, available, enabled }) {
  let action;
  if (owned) action = h("a", { class: "lh-btn lh-btn--primary", href: `/learning/premium/course/?course=${encodeURIComponent(c.slug)}`, text: "Open course" });
  else if (c.slug !== CYBERSECURITY_COURSE_SLUG) action = h("span", { class: "lh-muted", text: "Coming soon. This course is still being finished." });
  else if (available === false) action = h("span", { class: "lh-muted", text: "Coming soon. This course is still being finished." });
  else if (enabled === false) action = h("span", { class: "lh-muted", text: "Purchasing opens soon." });
  else if (available !== true || enabled !== true) action = h("span", { class: "lh-muted", text: "Purchasing is temporarily unavailable while course readiness is checked." });
  else action = h("button", { class: "lh-btn lh-btn--primary", type: "button", text: `Buy for ${dollars(price)} (USD)`, onclick: () => buy(c, price) });

  // Public overview only. Lesson bodies, exam banks and workbooks are never part of this page; they are served
  // privately by the Worker after a verified payment.
  const included = available === true && c.slug === CYBERSECURITY_COURSE_SLUG
    ? `Included: lifetime access to this course, all lessons, an optional self-guided capstone (not submitted to or graded by Boztik), a personalised PDF workbook (marked with your name and learner code), supplementary reference material, the final exam, and an achievement certificate after you complete all current-version lessons and pass the final knowledge exam. The certificate records those learning and exam achievements; it does not certify practical penetration-testing competence, a professional qualification, accreditation, or independent expert review. The capstone does not affect certificate eligibility. One payment of ${dollars(price)} (USD), once. Access unlocks automatically after your payment is verified by Boztik's server with PayPal. Independently developed and not formally accredited.`
    : `Planned: one payment of ${dollars(price)} (USD) for lifetime access, all lessons and a personalised PDF workbook once this course is released. ${available === null && c.slug === CYBERSECURITY_COURSE_SLUG ? "Its release status cannot be confirmed right now." : "It cannot be bought yet."} Not formally accredited.`;

  return h("article", { class: "lh-panel lh-premium-preview", id: courseAnchorId(c.slug), tabindex: "-1", "data-premium-course": c.slug, style: "display:grid;gap:14px", "aria-labelledby": `t-${c.slug}` },
    h("p", { class: "lh-muted", text: `${c.category} · ${c.level}${available ? "" : " · Coming soon"}` }),
    h("h2", { id: `t-${c.slug}`, text: c.title }),
    h("p", { text: c.summary }),
    h("h3", { text: "What you will be able to do" }), list(c.outcomes),
    h("h3", { text: "What is inside" }), list(c.modules, true),
    Array.isArray(c.skills) && c.skills.length ? [h("h3", { text: "Skills you will develop" }), list(c.skills)] : null,
    h("h3", { text: "Who it is for" }), h("p", { class: "lh-muted", text: c.targetLearner }),
    h("h3", { text: "Not for" }), h("p", { class: "lh-muted", text: c.notFor }),
    h("p", { class: "lh-muted", text: included }),
    owned ? null : h("p", { class: "lh-muted", text: "This is a public course overview. The lessons and your workbook open privately, only for the learner who has bought the course." }),
    h("div", { class: "lh-btnrow" }, action));
}

const courseAnchorId = (slug) => `course-${slug}`;

// The public preview links point at /learning/premium/#course-<slug>. The cards are built after the catalogue
// loads, so the browser cannot scroll to the anchor by itself: do it here, and mark the card so it is easy to find.
function focusCourseFromHash() {
  let id = "";
  try { id = decodeURIComponent(location.hash.slice(1)); } catch { return; }
  document.querySelectorAll(".lh-premium-target").forEach((el) => el.classList.remove("lh-premium-target"));
  if (!/^course-[a-z0-9-]{3,80}$/.test(id)) return;
  const card = document.getElementById(id);
  if (!card) return;
  card.classList.add("lh-premium-target");
  const reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  card.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
  card.focus({ preventScroll: true });
}
window.addEventListener("hashchange", focusCourseFromHash);

async function buy(course, price) {
  if (!session.get()) return signupThenCheckout(course);
  return checkout(course, price);
}

async function checkout(course) {
  try {
    const r = await api("POST", "premium/checkout", { courseSlug: course.slug });
    window.location.assign(r.approveUrl);
  } catch (e) {
    if (e instanceof ApiError && e.code === "invalid_session") return signupThenCheckout(course);
    if (e instanceof ApiError && e.code === "already_owned") { toast("You already have this course."); return load(); }
    toast(e.message || "Checkout could not start. Nothing was charged.");
  }
}

function signupThenCheckout(course) {
  modal(`Buy ${course.title}`, (box, close) => {
    const err = h("p", { class: "lh-error", role: "alert" });
    const form = h("form", { novalidate: true },
      h("p", { class: "lh-muted", text: "Premium needs a private learning session so your purchase can be linked to you. You will get a private link and a recovery code. Keep both safe." }),
      h("div", { class: "lh-field" }, h("label", { for: "p-name", text: "Full name (required)" }), h("input", { id: "p-name", type: "text", name: "name", required: true, autocomplete: "name", maxlength: 80 })),
      h("div", { class: "lh-field" }, h("label", { for: "p-email", text: "Email (optional)" }), h("input", { id: "p-email", type: "email", name: "email", autocomplete: "email", maxlength: 254 })),
      explainerNote(),
      h("label", { class: "lh-check", style: "margin:14px 0" }, h("input", { type: "checkbox", name: "ack", required: true }),
        h("span", { text: "I understand that anyone with my private link can open my session, and I will keep it safe." })),
      err,
      h("div", { class: "lh-btnrow" }, h("button", { class: "lh-btn lh-btn--primary", type: "submit", text: "Continue to PayPal" }),
        h("button", { class: "lh-btn lh-btn--quiet", type: "button", onclick: close, text: "Not now" })));
    form.addEventListener("submit", async (e) => {
      e.preventDefault(); err.textContent = "";
      const f = new FormData(form);
      if (!f.get("ack")) { err.textContent = "Please tick the box to confirm you understand how the private link works."; return; }
      const btn = $("button[type=submit]", form); btn.disabled = true;
      try {
        const r = await api("POST", "premium/signup", { name: f.get("name"), email: f.get("email") || undefined }, { auth: false });
        session.set({ token: r.token, ref: r.ref, name: r.name });
        clear(box);
        saveLinkScreen(box, r, async () => { close(); await checkout(course); });
      } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
    });
    box.append(h("h2", { text: `Buy ${course.title}` }), form);
  });
}

async function downloadCertificate(certificateId, button) {
  button.disabled = true;
  try {
    const response = await api("GET", `certificates/${encodeURIComponent(certificateId)}/pdf`, undefined, { raw: true });
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = h("a", { href: url, download: `boztik-premium-certificate-${certificateId}.pdf` });
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  } catch (e) { toast(e.message || "The certificate PDF could not be downloaded."); }
  finally { button.disabled = false; }
}

function certificateWallet(certificates) {
  if (!certificates.length) return null;
  return h("section", { class: "lh-panel", style: "margin-top:24px" },
    h("h2", { text: "Your Premium certificates" }),
    h("p", { class: "lh-muted", text: "Your issued Premium certificates are listed here. Public verification details remain private unless you chose to share them." }),
    h("div", { style: "display:grid;gap:12px;margin-top:16px" }, certificates.map((c) => {
      const download = h("button", { class: "lh-btn lh-btn--primary lh-btn--sm", type: "button", text: "Download PDF", disabled: c.revoked });
      download.addEventListener("click", () => downloadCertificate(c.certificateId, download));
      return h("article", { class: "lh-panel", style: "display:grid;gap:8px" },
        h("div", { class: "lh-btnrow", style: "justify-content:space-between;align-items:center" },
          h("h3", { text: c.courseTitle }),
          h("span", { class: "lh-muted", text: c.revoked ? "Revoked" : "Valid" })),
        h("p", { class: "lh-muted", text: `Issued to ${c.learnerName} · ${c.scorePercent}% · ${new Date(c.issuedAt * 1000).toLocaleDateString()}` }),
        h("div", { class: "lh-btnrow" }, download,
          h("a", { class: "lh-btn lh-btn--sm", href: c.verifyUrl, target: "_blank", rel: "noopener noreferrer", text: "Verify certificate" })));
    })));
}

function purchaseHistory(purchases = []) {
  if (!purchases.length) return null;
  return h("section", { class: "lh-panel", style: "margin:24px 0", "aria-labelledby": "premium-purchase-history" },
    h("h2", { id: "premium-purchase-history", text: "Your Premium purchases" }),
    h("p", { class: "lh-muted", text: "Your payment history and available receipts are listed below." }),
    h("div", { class: "lh-purchase-history" }, purchases.map((p) => {
      const date = p.createdAt ? new Date(p.createdAt * 1000).toLocaleDateString() : "Date unavailable";
      const paid = p.status === "completed" && p.access === "active";
      const partial = p.status === "partially_refunded";
      const status = partial
        ? (p.access === "active" ? "Partially refunded · access active" : "Partially refunded · access on hold")
        : paid ? "Paid · access active" : String(p.status || "Payment status unavailable").replace(/_/g, " ");
      const amount = new Intl.NumberFormat(undefined, { style: "currency", currency: p.currency || "USD" }).format((p.amountCents || 0) / 100);
      const refund = partial
        ? p.refundAmountKnown
          ? " · refunded " + new Intl.NumberFormat(undefined, { style: "currency", currency: p.currency || "USD" }).format((p.refundedCents || 0) / 100)
          : " · refund amount under review"
        : "";
      return h("article", { class: "lh-purchase-history__item" },
        h("div", {},
          h("strong", { text: p.courseTitle || p.courseSlug }),
          h("p", { class: "lh-muted", text: `${date} · ${amount}${refund} · ${p.reference}` })),
        h("span", { class: "lh-chip " + (paid ? "lh-chip--free" : ""), text: status }),
        h("a", { class: "lh-btn lh-btn--sm", href: `/learning/premium/return/?ref=${encodeURIComponent(p.reference)}`, text: partial ? "View payment record" : paid ? "View receipt" : "Check payment" }));
    })));
}

function learnerFaq(price) {
  const items = [
    ["How is Premium different from Free Learning?", "All nine Free Learning courses remain completely free. Premium courses are separate, deeper paid programmes that include a personalised PDF workbook, supplementary reference material, and a longer server-graded final exam."],
    ["How does payment and enrolment work?", `Each Premium course is a single ${dollars(price)} (USD) payment via PayPal. Access is never unlocked by a browser redirect alone — it activates automatically once Boztik's server verifies the completed payment with PayPal. If a verification is delayed, you can retry from your payment record page using your reference.`],
    ["How does the personalised workbook work?", "When you download your workbook, the server verifies the master PDF integrity and adds a personal cover page with your learner name and unique learner code. Downloads are private to your session and never cached publicly. Any companion alignment addendum is provided as supplementary material alongside the main workbook."],
    ["How does the Course 1 final exam and certificate work?", "After completing every lesson in the current course version, you can start the server-graded final knowledge exam: 30 questions across all four modules, with 7–8 questions per module and all 14 mapped learning objectives represented. The pass mark is 70%, and answer keys are never sent to the browser. The certificate records completion of the current-version lessons and passing this knowledge exam. It does not certify practical penetration-testing competence, a professional qualification, accreditation, or independent expert review. Course 1 also includes an optional self-guided capstone; it is not submitted to or graded by Boztik and does not affect certificate eligibility. Existing earned certificates remain valid even if the course is updated later."],
    ["Are these courses formally accredited?", "No. Boztik Learning courses are independently developed educational programmes and are not formally accredited, certified by a third-party body, or a guarantee of employment or income."],
    ["What happens when a course is updated?", "Course progress, exam attempts, and certificates are pinned to the exact published content version digest. Future updates will not alter an exam attempt already in progress or invalidate an already-earned certificate."],
  ];
  return h("section", { class: "lh-panel", style: "margin-top:24px", "aria-labelledby": "premium-faq-heading" },
    h("h2", { id: "premium-faq-heading", text: "Frequently asked questions" }),
    h("div", { style: "display:grid;gap:14px;margin-top:12px" }, items.map(([q, a]) =>
      h("details", {},
        h("summary", { style: "cursor:pointer;font-weight:600", text: q }),
        h("p", { class: "lh-muted", style: "margin:8px 0 0 0", text: a })))));
}

async function load() {
  clear(app).append(h("p", { class: "lh-muted", text: "Loading Premium courses…" }));
  try {
    const marketing = await loadMarketing();
    const [configResult, statusResult] = await Promise.allSettled([
      api("GET", "config", undefined, { auth: false }),
      api("GET", "premium/catalogue", undefined, { auth: false }),
    ]);
    const config = configResult.status === "fulfilled" ? configResult.value : null;
    const status = statusResult.status === "fulfilled" ? statusResult.value : null;
    const premium = config?.premium;
    const configReady = typeof premium?.enabled === "boolean" &&
      Number.isSafeInteger(premium.priceCents) && premium.priceCents > 0;
    const statusBySlug = new Map(
      (Array.isArray(status?.courses) ? status.courses : [])
        .filter((course) => typeof course?.slug === "string" && typeof course.available === "boolean")
        .map((course) => [course.slug, course.available]),
    );
    const statusReady = marketing.every((course) => statusBySlug.has(course.slug));
    const readinessConfirmed = configReady && statusReady;
    let account = { owned: new Set(), certificates: [], purchases: [] };
    let accountUnavailable = false;
    if (readinessConfirmed) {
      try { account = await fetchPremiumAccount(); }
      catch { accountUnavailable = true; }
    }
    const owned = account.owned;
    const releaseStatusUnavailable = !readinessConfirmed;
    const price = configReady ? premium.priceCents : 500;
    clear(app).append(
      h("section", { class: "lh-panel lh-panel--neon", style: "margin-bottom:24px" },
        h("h1", { text: "Boztik Learning Premium" }),
        h("p", { text: `Deeper, practical courses with a PDF workbook for each. ${dollars(price)} (USD) per course, one payment, lifetime access. The free courses stay free.` }),
        releaseStatusUnavailable
          ? h("p", { class: "lh-note lh-note--warn", role: "status", text: "Public course previews remain available. Purchasing is temporarily unavailable because the server could not confirm course readiness." })
          : null,
        accountUnavailable
          ? h("p", { class: "lh-note lh-note--warn", role: "status", text: "Your Premium account details could not be loaded. Reload the page or open your private learner link to try again." })
          : null,
        owned.size ? h("p", { class: "lh-muted", text: `You have access to ${owned.size} Premium course${owned.size === 1 ? "" : "s"}.` }) : null),
      h("div", { class: "lh-grid" }, marketing.map((c) => courseCard(c, {
        price,
        owned: owned.has(c.slug),
        available: readinessConfirmed && statusBySlug.has(c.slug) ? statusBySlug.get(c.slug) : null,
        enabled: readinessConfirmed ? premium.enabled : null,
      }))),
      // Element.append() turns null into the visible text "null", so only append the sections that exist
      // (a visitor with no purchases or certificates has neither).
      ...[purchaseHistory(account.purchases), certificateWallet(account.certificates)].filter(Boolean),
      learnerFaq(price));
    focusCourseFromHash();
  } catch (e) {
    clear(app).append(h("div", { class: "lh-panel lh-narrow" }, h("h1", { text: "Premium is unavailable right now" }),
      h("p", { class: "lh-muted", text: e.message || "Please try again in a moment." })));
  }
}
load();
