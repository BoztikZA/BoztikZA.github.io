// Private dashboard: progress across courses, certificates, the private link, recovery and data deletion.
import { api, session, h, $, clear, catalogue, courseCard, copyText, toast, fmtDate, explainerNote, COMING_SOON } from "./core.js";

const app = $("#app");
window.addEventListener("bzl:session-lost", () => recovery());

(async function () {
  if (!session.get()) return recovery();
  try { render(await api("GET", "me")); }
  catch (e) { if (e.code !== "invalid_session") clear(app).append(h("div", { class: "lh-note lh-note--bad", text: e.message })); }
})();

function recovery() {
  clear(app);
  const err = h("p", { class: "lh-error", role: "alert" });
  const f = h("form", { class: "lh-panel lh-panel--neon", novalidate: true },
    h("h2", { style: "font-size:1.3rem;margin-bottom:8px", text: "Get back into your session" }),
    h("p", { class: "lh-muted", style: "margin-bottom:14px", text: "Best: open your private link (it looks like …/learning/resume/#t=…). Lost it? Enter the reference and recovery code you saved when you started. We will issue a new private link, and the old one will stop working." }),
    h("div", { class: "lh-field" }, h("label", { for: "r-ref", text: "Reference (LN-XXXXXXXX)" }), h("input", { id: "r-ref", type: "text", autocomplete: "off", maxlength: 12, style: "text-transform:uppercase" })),
    h("div", { class: "lh-field" }, h("label", { for: "r-code", text: "Recovery code (XXXX-XXXX-XXXX-XXXX)" }), h("input", { id: "r-code", type: "text", autocomplete: "off", maxlength: 24, style: "text-transform:uppercase" })),
    err, h("button", { class: "lh-btn lh-btn--primary", type: "submit", text: "Recover my session" }));
  f.addEventListener("submit", async (e) => {
    e.preventDefault(); err.textContent = "";
    try { const r = await api("POST", "recover", { ref: $("#r-ref").value, code: $("#r-code").value }, { auth: false }); session.set({ token: r.token, ref: r.ref, name: r.name }); toast("Welcome back"); location.reload(); }
    catch (ex) { err.textContent = ex.message; }
  });
  app.append(h("div", { class: "lh-narrow", style: "display:grid;gap:20px;margin-inline:auto" }, h("span", { class: "lh-eyebrow", text: "My learning" }), h("h1", { text: "Welcome to Boztik Learning" }), h("p", { class: "lh-lead", text: "New here? Choose a course and enrol — it only takes a name." }), h("div", { class: "lh-btnrow" }, h("a", { class: "lh-btn lh-btn--primary", href: "/learning/#courses", text: "Browse courses" })), f, explainerNote()));
}

async function render(me) {
  clear(app);
  const [all, reviewData] = await Promise.all([catalogue().catch(() => []), api("GET", "reviews/mine").catch(() => ({ reviews: [], feedbackEnabled: false }))]);
  const reviewByCourse = new Map((reviewData.reviews || []).map((r) => [r.course_slug, r]));
  const link = session.link(session.get().token);
  let shown = false;
  const linkText = h("code", { class: "lh-reveal", text: link });
  const mine = me.courses.filter((c) => c.enrolled);
  app.append(h("div", { style: "display:grid;gap:36px" },
    h("div", {}, h("span", { class: "lh-eyebrow", text: "My learning" }), h("h1", { style: "margin:10px 0 6px", text: `Hello, ${me.learner.name.split(" ")[0]}` }), h("p", { class: "lh-muted", text: `Reference ${me.learner.ref}` })),
    section("My courses", mine.length ? h("div", { class: "lh-grid lh-grid--3" }, mine.map((p) => { const c = all.find((x) => x.slug === p.courseSlug); return c ? courseCard(c, p) : null; })) : h("p", { class: "lh-muted" }, "You have not started a course yet. ", h("a", { href: "/learning/#courses", text: "Browse the courses" }), ".")),
    reviewData.feedbackEnabled && mine.some((p) => p.passed) ? section("Share your learning experience", reviewsSection(mine.filter((p) => p.passed), all, reviewByCourse, me.certificates)) : null,
    section("My certificates", me.certificates.length ? h("div", { class: "lh-grid lh-grid--2" }, me.certificates.map(certCard)) : h("p", { class: "lh-muted", text: "Certificates you earn will appear here. They are issued when you pass an assessment." })),
    section("Private link", h("div", { class: "lh-panel" },
      explainerNote(),
      h("div", { class: "lh-linkbox", style: "margin:14px 0" }, linkText, h("button", { class: "lh-btn lh-btn--sm", type: "button", onclick: () => { shown = !shown; linkText.classList.toggle("on", shown); }, text: "Show / hide" }), h("button", { class: "lh-btn lh-btn--sm", type: "button", onclick: () => copyText(link, "Private link copied"), text: "Copy" })),
      h("p", { class: "lh-muted", style: "font-size:.92rem", text: "Open this link on another device to continue there. If you think it has been seen by someone else, recover your session with your recovery code to replace it." }),
      h("div", { class: "lh-btnrow", style: "margin-top:14px" }, h("button", { class: "lh-btn lh-btn--sm lh-btn--quiet", type: "button", onclick: () => { session.clear(); location.reload(); }, text: "Sign out on this device" })))),
    all.length ? section("Discover what to learn next", h("div", {}, h("div", { class: "lh-grid lh-grid--3" }, all.filter((c) => !mine.some((p) => p.courseSlug === c.slug)).map((c) => courseCard(c))), h("p", { class: "lh-muted", style: "margin-top:16px", text: `More categories are on the way: ${COMING_SOON}` }))) : null,
    section("Your data", h("div", { class: "lh-panel" }, h("p", { class: "lh-muted", text: "You can delete your private session, profile, plain-text email, country and saved progress. To prevent a new private link from resetting a course attempt limit, a keyed pseudonymous email identifier and a minimal course-specific attempt record (course, random attempt reference and start time) are retained; this is not a fully anonymous record." }), h("div", { class: "lh-btnrow", style: "margin-top:14px" }, h("button", { class: "lh-btn lh-btn--sm lh-btn--danger", type: "button", onclick: del, text: "Delete my data…" }))))));
}

function reviewsSection(passedCourses, all, reviewByCourse, certificates) {
  const cards = passedCourses.map((progress) => {
    const course = all.find((x) => x.slug === progress.courseSlug);
    const existing = reviewByCourse.get(progress.courseSlug);
    if (existing && !["rejected", "withdrawn"].includes(existing.status) && !(existing.status === "private" && !existing.publish_consent && !existing.achievement_consent)) {
      const statusText = existing.status === "approved" ? "Approved and published" :
        existing.status === "rejected" ? "Reviewed by Boztik" :
        existing.status === "withdrawn" ? "Publication withdrawn" :
        existing.publish_consent ? "Awaiting moderation" : "Private feedback received";
      const certificate = (certificates || []).find((item) => item.courseSlug === progress.courseSlug && !item.revoked);
      const status = h("div", { class: "lh-panel lh-panel--neon" },
        h("span", { class: "lh-eyebrow", text: "Your feedback" }),
        h("h3", { style: "margin:8px 0", text: course?.title || progress.courseSlug }),
        h("p", { class: "lh-muted", text: statusText }),
        h("p", { class: "lh-muted", text: "Your certificate and course access are never affected by reviews. You can withdraw publication permission at any time." }));
      if (existing.achievement_consent && certificate?.verifyUrl) {
        status.append(h("button", { class: "lh-btn lh-btn--sm", type: "button", text: "Share achievement link", onclick: async () => {
          const shareData = { title: "Boztik Learning achievement", text: `I completed ${course?.title || progress.courseSlug} with Boztik Learning. View the certificate verification page:`, url: certificate.verifyUrl };
          try {
            if (navigator.share) await navigator.share(shareData);
            else await copyText(`${shareData.text} ${shareData.url}`, "Achievement link copied");
          } catch (e) { if (e?.name !== "AbortError") toast("Sharing was not available. You can copy your certificate verification link from My certificates."); }
        }}));
      }
      if (existing.publish_consent) {
        status.append(h("button", { class: "lh-btn lh-btn--sm lh-btn--quiet", type: "button", text: "Withdraw publication permission", onclick: async () => {
          if (!confirm("Remove this review from public display and keep it as private feedback?")) return;
          try { await api("POST", `reviews/${encodeURIComponent(existing.id)}/withdraw-publication`, {}); toast("Publication permission withdrawn"); location.reload(); }
          catch (e) { toast(e.message); }
        }}));
      }
      if (existing.achievement_consent) {
        status.append(h("button", { class: "lh-btn lh-btn--sm lh-btn--quiet", type: "button", text: "Withdraw achievement-sharing permission", onclick: async () => {
          if (!confirm("Withdraw permission to create and share your achievement link?")) return;
          try { await api("POST", `reviews/${encodeURIComponent(existing.id)}/withdraw-achievement`, {}); toast("Achievement-sharing permission withdrawn"); location.reload(); }
          catch (e) { toast(e.message); }
        }}));
      }
      return status;
    }
    const form = h("form", { class: "lh-panel lh-review-form" },
      h("span", { class: "lh-eyebrow", text: existing?.status === "private" ? "Update private feedback" : "Course completed" }),
      h("h3", { style: "margin:8px 0", text: course?.title || progress.courseSlug }),
      h("p", { class: "lh-muted", text: "Your experience can help us improve lessons and choose what to build next. A review is optional and takes about two minutes." }),
      ...[
        ["rating", "Overall experience"], ["courseQuality", "Course quality"], ["learningExperience", "Learning experience"], ["practicalUsefulness", "Practical usefulness"]
      ].map(([name, label]) => h("div", { class: "lh-field" }, h("label", { for: `review-${name}-${progress.courseSlug}`, text: label }), h("select", { id: `review-${name}-${progress.courseSlug}`, name, required: true }, [5,4,3,2,1].map((v) => h("option", { value: v, selected: v === 5, text: `${v} — ${["","Poor","Fair","Good","Very good","Excellent"][v]}` }))))),
      h("div", { class: "lh-field" }, h("label", { for: `review-text-${progress.courseSlug}`, text: "What worked well, and what could be improved?" }), h("textarea", { id: `review-text-${progress.courseSlug}`, name: "text", rows: 4, minlength: 40, maxlength: 1800, required: true, placeholder: "Share specific details that could help another learner decide whether this course is right for them." })),
      h("div", { class: "lh-field" }, h("label", { for: `review-display-${progress.courseSlug}`, text: "How should your name appear if your review is published?" }), h("select", { id: `review-display-${progress.courseSlug}`, name: "displayMode" },
        h("option", { value: "anonymous", text: "No name — Boztik learner" }), h("option", { value: "first_name", text: "First name only" }), h("option", { value: "display_name", text: "Use a display name" }))),
      h("div", { class: "lh-field", id: `review-display-name-wrap-${progress.courseSlug}`, hidden: true }, h("label", { for: `review-display-name-${progress.courseSlug}`, text: "Display name" }), h("input", { id: `review-display-name-${progress.courseSlug}`, name: "displayName", maxlength: 40, placeholder: "Your chosen display name" })),
      h("label", { class: "lh-check" }, h("input", { type: "checkbox", name: "publishConsent" }), h("span", {}, h("strong", { text: "I give permission for my review to be published." }), " I understand it will only appear on the Boztik Learning website after moderation. I can withdraw this permission later.")),
      h("label", { class: "lh-check" }, h("input", { type: "checkbox", name: "achievementConsent" }), h("span", {}, "I would like a shareable achievement link for my own use. This is optional and does not publish my review.")),
      h("p", { class: "lh-muted", style: "font-size:.88rem", text: "Reviews are voluntary. Your certificate, results and access are not affected if you skip this, give critical feedback or choose not to publish." }),
      h("p", { class: "lh-error", role: "alert", hidden: true }),
      h("button", { class: "lh-btn lh-btn--primary", type: "submit", text: "Send my feedback" }));
    const display = form.querySelector("[name=displayMode]");
    const displayWrap = form.querySelector("#review-display-name-wrap-" + progress.courseSlug);
    display.addEventListener("change", () => { displayWrap.hidden = display.value !== "display_name"; });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const error = form.querySelector('[role="alert"]'), button = form.querySelector('button[type="submit"]');
      error.hidden = true; button.disabled = true;
      const data = Object.fromEntries(new FormData(form).entries());
      try {
        await api("POST", "reviews", {
          courseSlug: progress.courseSlug, rating: Number(data.rating), courseQuality: Number(data.courseQuality),
          learningExperience: Number(data.learningExperience), practicalUsefulness: Number(data.practicalUsefulness),
          text: data.text, displayMode: data.displayMode, displayName: data.displayName || "",
          publishConsent: form.querySelector("[name=publishConsent]").checked,
          achievementConsent: form.querySelector("[name=achievementConsent]").checked
        });
        toast("Thank you — your feedback has been received");
        location.reload();
      } catch (ex) { error.textContent = ex.message; error.hidden = false; button.disabled = false; }
    });
    return form;
  });
  return h("div", { class: "lh-grid lh-grid--2" }, cards);
}

const section = (title, body) => h("section", {}, h("h2", { style: "font-size:1.4rem;margin-bottom:16px", text: title }), body);

function certCard(c) {
  const consent = h("input", { type: "checkbox", checked: c.publicDetails || null, disabled: c.revoked || null });
  consent.addEventListener("change", async () => { try { await api("PATCH", `certificates/${c.certificateId}`, { publicDetails: consent.checked }); toast(consent.checked ? "Name and score will show on the verification page" : "Only the course and date will show"); } catch (e) { toast(e.message); consent.checked = !consent.checked; } });
  const dl = h("button", { class: "lh-btn lh-btn--primary lh-btn--sm", type: "button", text: "Download PDF", disabled: c.revoked || null });
  dl.addEventListener("click", async () => { dl.disabled = true; try { const res = await api("GET", `certificates/${c.certificateId}/pdf`, undefined, { raw: true }); const url = URL.createObjectURL(await res.blob()); const a = h("a", { href: url, download: `Boztik-Learning-Certificate-${c.certificateId}.pdf` }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000); } catch (e) { toast(e.message); } dl.disabled = false; });
  return h("div", { class: "lh-panel lh-panel--neon" }, c.revoked ? h("span", { class: "lh-chip", style: "color:var(--lh-danger)", text: "Revoked" }) : null, h("h3", { style: "margin:6px 0 8px", text: c.courseTitle }), h("p", { class: "lh-muted", text: `${c.learnerName} · ${fmtDate(c.issuedAt)} · score ${c.scorePercent}% (pass mark ${c.passMark}%)` }), h("p", { class: "lh-muted", style: "font-size:.9rem", text: c.certificateId }),
    h("label", { class: "lh-check", style: "margin:12px 0;font-size:.92rem" }, consent, h("span", { text: "Show my name and score on the public verification page" })),
    h("div", { class: "lh-btnrow" }, dl, h("button", { class: "lh-btn lh-btn--sm", type: "button", onclick: () => copyText(c.verifyUrl, "Verification link copied"), text: "Copy verification link" })));
}

function del() {
  if (!confirm("Delete your private session, profile, plain-text email and saved progress? A keyed pseudonymous email identifier and a minimal course-specific attempt record (course, random attempt reference and start time) will remain so a new private link cannot reset the assessment limit. This cannot be undone.")) return;
  const certs = confirm("Also delete your certificates? Press OK to delete them too, or Cancel to keep them (they stay verifiable by ID but will no longer show your name publicly).");
  api("DELETE", "me", { confirm: true, alsoDeleteCertificates: certs }).then((result) => { session.clear(); toast(result.retainedPseudonymousAttemptRecord ? "Your session data was deleted; the pseudonymous attempt limit record remains" : "Your session data has been deleted"); setTimeout(() => (location.href = "/learning/"), 1200); }).catch((e) => toast(e.message));
}
