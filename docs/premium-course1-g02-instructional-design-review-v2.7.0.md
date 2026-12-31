# Premium Course 1 v2.7.0 — G02 instructional-design review

**Review date:** 2026-12-31  
**Candidate:** Advanced Cybersecurity & Ethical Hacking, course revision 2.2 / assessment v2.7.0  
**Gate:** G02 — Scope, learning outcomes and instructional design  
**Review type:** Internal documentary review of the pinned source and public catalogue metadata  
**Disposition:** IN REVIEW — NOT PASSED; owner clarification required

## Evidence examined

- Private course source: `courses/premium/cybersecurity-course-1/rev-2.2/source/advanced-cybersecurity-ethical-hacking.course.json`
- Private workbook source: `courses/premium/cybersecurity-course-1/rev-2.2/workbooks/advanced-cybersecurity-ethical-hacking.workbook.json`
- Private assessment blueprint: `courses/premium/cybersecurity-course-1/rev-2.2/assessments/assessment-blueprint.json`
- Private source manifest: `courses/premium/cybersecurity-course-1/rev-2.2/release/source-manifest-v2.7.0.json`
- Public catalogue: `learning/premium/data/courses.json`
- Existing internal traceability review: `Course-Workbook-Exam-Alignment-Review-v3.md`
- Existing v2.7.0 content audit: `Course1-Internal-Content-Audit-v2.7.0.md`
- Public assessment objective projection: `deliver/worker-api/src/learning/premium/assessment-objectives.ts`

The private source manifest identifies the exact course, exam, workbook and blueprint hashes. It remains `internal-review-candidate` with `releaseApproved: false`. This review does not change those source assets or their hashes.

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
**Private source:** `level: "Advanced"`  
**Public catalogue:** `level: "Intermediate to advanced"`

The learner-facing catalogue and the actual course source currently describe different levels. The course prerequisites require basic networking concepts, command-line comfort and sufficient hardware for the lab; the source itself labels the course Advanced. The public catalogue label may be more accessible, but the mismatch should not be resolved by silently changing either asset.

**Required action:** Content owner must choose the intended learner-facing level after considering the prerequisite burden and actual lesson difficulty. Then update the appropriate source/catalogue field, regenerate affected artifacts if course source changes, refresh hashes and rerun the relevant validations. Until reconciled, catalogue-to-product consistency remains open.

### G02-02 — Guided lesson time and total study estimate need an explicit explanation

**Severity:** Low / clarification  
The ten lesson durations total 540 minutes (9 hours). The course estimates 14–18 hours overall. The difference may reasonably represent lab setup, workbook exercises, independent practice and the optional capstone, but the inspected metadata does not itself explain the allocation.

**Required action:** Confirm that 14–18 hours is the intended total learner workload, distinguish guided lesson time from independent practice, and ensure the learner-facing course page does not imply that all 14–18 hours are guided instruction. If the current course introduction already explains this clearly, cite the exact section and retain the existing estimate.

### G02-03 — Practical portfolio outcome must remain distinct from certificate eligibility

**Severity:** High consequence if misrepresented; correction already documented  
The course includes a portfolio-report outcome, while the learner platform's certificate eligibility is based on lesson completion and passing the final exam. The v2.7.0 internal audit records the correction that the capstone is optional, self-guided, ungraded by Boztik and not a certificate condition.

**Disposition:** No new change proposed. Preserve this exact distinction in course copy, workbook, catalogue, certificate wording and marketing. Reopen if any downstream surface implies that a certificate proves practical penetration-testing competence or capstone assessment.

## G02 decision

**IN REVIEW — NOT PASSED.**

Structural traceability is documented, but G02 cannot be marked PASS until:
1. The course-level label discrepancy is resolved by the content owner and reconciled across source and catalogue.
2. The 9-hour guided / 14–18-hour total workload distinction is confirmed and clearly explained to learners.
3. The final exact-version course, workbook, assessment and catalogue are rechecked after any resulting edits.

No learner pilot has been conducted. No learner-comprehension or psychometric claim is made. The independent cybersecurity SME review remains owner-waived and is not represented as completed. The accessibility waiver and its limitations remain unchanged.

## Change and safety boundary

This is a documentation-only review. No private course source, exam, workbook, public catalogue, runtime code, payment setting, database, storage object, entitlement, feature flag or production resource was changed. No content was published and no production operation was performed.
