# Premium Course 1 v2.7.0 — G02 instructional-design review

**Review date:** 2026-12-31  
**Candidate:** Advanced Cybersecurity & Ethical Hacking, course revision 2.2 / assessment v2.7.0  
**Gate:** G02 — Scope, learning outcomes and instructional design  
**Review type:** Internal documentary review of the pinned source and public catalogue metadata  
**Disposition:** PASS — internal documentary gate only; no learner-validation or psychometric claim

## Evidence examined

- Private course source: `courses/premium/cybersecurity-course-1/rev-2.2/source/advanced-cybersecurity-ethical-hacking.course.json`
- Private workbook source: `courses/premium/cybersecurity-course-1/rev-2.2/workbooks/advanced-cybersecurity-ethical-hacking.workbook.json`
- Private assessment blueprint: `courses/premium/cybersecurity-course-1/rev-2.2/assessments/assessment-blueprint.json`
- Private source manifest: `courses/premium/cybersecurity-course-1/rev-2.2/release/source-manifest-v2.7.0.json`
- Public catalogue: `learning/premium/data/courses.json`
- Existing internal traceability review: `Course-Workbook-Exam-Alignment-Review-v3.md`
- Existing v2.7.0 content audit: `Course1-Internal-Content-Audit-v2.7.0.md`
- Public assessment objective projection: `deliver/worker-api/src/learning/premium/assessment-objectives.ts`

The private source manifest identifies the exact course, exam, workbook and blueprint hashes. It remains `internal-review-candidate` with `releaseApproved: false`. Private PR #25 merged the owner-selected level and source metadata; private PR #26 merged the workload breakdown, workbook revision 2.2.1, accessibility-waiver disclosure and exact artifact receipt. Public PR #653 aligned the catalogue. The exact private source `main` merge commit is `438013fb050563a6d17a772d2d810453d168c7e3`.

## Confirmed structural alignment

- Four course modules align by subject and sequence with four workbook chapters.
- The course contains ten lessons across the four modules.
- The course defines six top-level outcomes and fourteen module-level objectives.
- The assessment blueprint maps fourteen objective IDs to question IDs and specifies at least one mapped question per objective in a 30-question attempt.
- The current bank contains 60 questions, 15 per module; the attempt size is 30 and the pass mark is 70%.
- The existing v2.7.0 internal audit records the material capstone correction: the capstone is optional and self-guided, its rubric is learner self-review only, and it does not affect Premium certificate eligibility.
- The earlier traceability review documents the lesson/workbook/question mapping. The v2.7.0 blueprint and public safe projection provide the current objective IDs; the public projection intentionally excludes prompts, answers and explanations.

These checks support structural traceability. They do not establish learner comprehension, workload suitability, assessment validity or psychometric quality. The portfolio-report objective remains a practical activity and is not fully assessed by multiple-choice sampling.

## Findings requiring owner disposition

### G02-01 — Course-level label differs between private source and public catalogue

**Severity:** Medium  
**Owner decision (2026-12-31):** Use `Intermediate to advanced` consistently in the authoritative private source and public catalogue.

The course prerequisites require command-line comfort, basic networking knowledge and suitable hardware for the lab. Its stated audience includes learners with foundational cybersecurity study or equivalent self-study, alongside IT support staff, developers and administrators. `Intermediate to advanced` is the more defensible learner-facing level: it signals that this is not a beginner course without overstating that every learner must already be an advanced practitioner. The course title remains unchanged.

**Disposition: PASS.** `Intermediate to advanced` is now recorded consistently in the private course source and public catalogue. The owner-selected level is appropriate to the stated prerequisites and target learner profile; it avoids implying that this is a beginner course.

### G02-02 — Guided lesson time and total study estimate need an explicit explanation

**Severity:** Low / clarification  
The ten lesson durations total 540 minutes (9 hours). The course estimates 14–18 hours overall. The owner-approved explanation is 14–18 hours total: approximately 9 hours of guided lesson content plus 5–9 hours for lab setup, workbook activities and independent practice. The optional portfolio capstone is additional self-guided enrichment and is not required for course completion or certificate eligibility.

**Disposition: PASS.** The private source, workbook introduction and public catalogue now explain the 14–18-hour total as approximately 9 hours of guided lessons plus 5–9 hours for lab setup, workbook activities and independent practice. The workbook also states that the optional capstone is additional self-guided enrichment and is not required for course completion or certificate eligibility.

### G02-03 — Practical portfolio outcome must remain distinct from certificate eligibility

**Severity:** High consequence if misrepresented; correction already documented  
The course includes a portfolio-report outcome, while the learner platform's certificate eligibility is based on lesson completion and passing the final exam. The v2.7.0 internal audit records the correction that the capstone is optional, self-guided, ungraded by Boztik and not a certificate condition.

**Disposition: PASS.** The source, workbook and public course copy consistently describe the capstone as optional, self-guided and ungraded by Boztik; it does not affect certificate eligibility. The learner-facing certificate explanation states that the certificate records lesson completion and the final knowledge exam, not practical penetration-testing competence, professional qualification, accreditation or independent expert review. Preserve this boundary on every downstream surface.

## G02 decision

**PASS — internal documentary gate only.**

Structural traceability is documented and the owner decisions are implemented in the exact private source, workbook and public catalogue. The source validator and official render-and-validate workflow passed. The 47-page PDF and semantic HTML outputs are pinned in the render receipt. A manual visual pass reviewed the full-page contact sheet and representative high-resolution pages; the revised workload page was inspected. HTML structure checks found no duplicate IDs, broken internal fragments, empty links, scripts or missing image alt text. The PDF is untagged and has no clickable link annotations; the references are printed as text. These limitations do not change the G02 structural decision, but remain relevant to G05/G06.

No learner pilot has been conducted. No learner-comprehension or psychometric claim is made; G07 and G04 remain independently open. The independent cybersecurity SME review remains owner-waived and is not represented as completed. The formal human accessibility review remains owner-waived; the PDF is untagged and no screen-reader certification or full conformance is claimed.

## Change and safety boundary

This review records the completed source/catalogue/workbook reconciliation and exact render evidence. The source and workbook changes were merged privately; the public catalogue/documentation update was merged in PR #653. No exam bank, answer key, runtime code, payment setting, database, storage object, entitlement, feature flag or production resource was changed by those merges. No Premium content was published and no checkout was activated.
