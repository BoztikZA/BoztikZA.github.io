# Premium Cybersecurity Course 1 — Revision 2.2 reconstruction follow-up

**Status:** private candidate audit note only. This does not approve the course for sale, upload, publication, deployment, or learner delivery.

> **Supersession note (2026-12-29): exam question count.** Statements below that describe a 52-question exam with 13 questions per module (exam JSON hash beginning `da0386…`) record a *historical* candidate. They are **not** the current Rev 2.2 requirement. Since PR #583 (commit `4d249f0`, 2026-12-28), the repository validator (`deliver/worker-api/src/learning/premium/content-schema.ts`) requires the Course 1 exam to have exactly 60 questions, 15 per module (m01–m04), made up of 56 single/scenario and 4 multi-select questions, with 30 questions per attempt, a 70% pass mark, and each of the four answer positions correct exactly 14 times across the 56 single/scenario questions. The 52-question candidate would not pass the current validator. The original text and hashes in this record are preserved unchanged. **The authoritative 60-question exam package and its SHA-256 are not recorded in this repository and still require owner verification; no hash is asserted here.**


## Why this follow-up exists

After PR #575 was merged, a deeper independent mirror of the repository's `content-schema.ts` rules identified one malformed nested `steps` item in the first independent workbook reconstruction (chapter 4, capstone steps). The reconstruction routine had wrapped an already-converted step object a second time. This was a reconstruction defect, not a defect in the original Revision 2.2 source.

The workbook candidate was rebuilt from the original Revision 2.2 source strings, not patched from the malformed intermediate. A targeted structural recheck then confirmed:
- all workbook `steps` blocks have a title and at least three objects with string `title` and `text` fields;
- all workbook `exercise` blocks have title, intro, at least two tasks, and reflection;
- no nested step objects remain;
- the original capstone assessor requirement is retained: criterion scores, safety-gate outcome, feedback, and resubmission requirements.

## Updated private candidate provenance

| Asset | SHA-256 |
|---|---|
| Course JSON | `89d9bdb6efbd86a711155c324732a288447b5f47a24ea4c8652f3e412072ca03` |
| Workbook JSON (corrected follow-up) | `b2a0e0e261033cf479745ca66e65a04e0845cab7413c1b1cfa51bf3338dfb328` |
| Exam JSON (unchanged) | `da0386fda97df99f71ba9b0539ed10e39b6be2b2fd0bdc4e473dec41dc016c8f` |
| Private candidate ZIP | `e65936f558b1beb1c5f9f292cfc53822f9be397ff4e249fc17db18d4a289feb9` |

The ZIP was recreated and its archive integrity test passed. The private candidate is available only as a separate reconstruction; it is **not byte-identical** to the course/workbook candidate hashes recorded in PR #573. The exact PR #573 candidate files were not found in the project Library or in the PR's public changed files, so byte-for-byte reconciliation remains unresolved. This does not prove the PR #573 hashes are wrong.

## Validation boundaries

- The official repository validator `scripts/premium-content-check.mts` and Premium regression suites have **not** been executed against this exact candidate in a complete repository checkout.
- The independent mirror of schema rules caught the nested step defect in the earlier reconstruction. The corrected candidate passed the targeted structural recheck described above; this is not an official validator pass.
- Runtime exam behavior, private content delivery, payment entitlement, workbook personalization, certificate issuance, and learner access still require the relevant repository regression and end-to-end tests.
- The detailed professional-artefact addendum remains separate from the selected master pending explicit content-owner disposition.
- Cybersecurity SME, legal/privacy, accessibility, full PDF review, and assessment pilot/psychometric approval remain outstanding.

## Safety boundary

No private course files are committed here. No private storage upload, D1 change, migration, checkout activation, payment, Worker deployment, production publication, or learner release was performed or authorised.