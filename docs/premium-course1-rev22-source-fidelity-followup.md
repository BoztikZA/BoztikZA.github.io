# Premium Cybersecurity Course 1 — Revision 2.2 source-fidelity follow-up

**Status:** private candidate audit record only. This document does not approve the course for sale, upload, publication, deployment, checkout activation, or learner delivery.

> **Supersession note (2026-12-29): exam question count.** Statements below that describe a 52-question exam with 13 questions per module (exam JSON hash beginning `da0386…`) record a *historical* candidate. They are **not** the current Rev 2.2 requirement. Since PR #583 (commit `4d249f0`, 2026-12-28), the repository validator (`deliver/worker-api/src/learning/premium/content-schema.ts`) requires the Course 1 exam to have exactly 60 questions, 15 per module (m01–m04), made up of 56 single/scenario and 4 multi-select questions, with 30 questions per attempt, a 70% pass mark, and each of the four answer positions correct exactly 14 times across the 56 single/scenario questions. The 52-question candidate would not pass the current validator. The original text and hashes in this record are preserved unchanged. **The authoritative 60-question exam package and its SHA-256 are not recorded in this repository and still require owner verification; no hash is asserted here.**


## Why this follow-up exists

A further content-fidelity review of the independent reconstruction found that several legacy workbook exercise conversions had paraphrased or reorganised source instructions. The conversions were structurally valid, but they did not preserve every original source phrase. That was avoidable and was corrected before any private release.

The workbook was rebuilt from the original Revision 2.2 workbook JSON. Legacy exercises now retain their original instructional wording across the current `intro`, `tasks`, and `reflection` fields. The original ordered step text remains verbatim; the asset-inventory table's overflow cell is retained in its merged two-column row.

A token-level comparison of all source and reconstructed workbook string content reported **zero missing tokens and zero added tokens**. This is a content-preservation check, not a semantic or subject-matter approval.

## Updated private candidate hashes

| Asset | SHA-256 |
|---|---|
| Course JSON | `89d9bdb6efbd86a711155c324732a288447b5f47a24ea4c8652f3e412072ca03` |
| Workbook JSON — source-fidelity follow-up | `87d0b43ea8e7c9c85adebbee6734b8d3ae880d90d6022c6077c9867ec0dc4bc3` |
| Exam JSON — unchanged | `da0386fda97df99f71ba9b0539ed10e39b6be2b2fd0bdc4e473dec41dc016c8f` |
| Master workbook PDF — unchanged | `b9d56ce0d04331c15a56454c43db72d469387823ee58e41897ae5fc454650c27` |
| Private candidate ZIP | `bf62a8d90277beff11e72a08d9cbd88c1b33564238b610f1e68f313b75088523` |

The ZIP integrity test passed. It contains both Revision 2.2 addendum PDFs as separate assets: the selected worksheets already represented in the 33-page master, and the detailed professional-artefact companion.

## Validation performed in this follow-up

- A full independent Python mirror of the current repository `content-schema.ts` constraints was run against the exact candidate course, exam, and workbook JSON: **0 reported schema errors**.
- Workbook text-token preservation against the original Revision 2.2 source: **0 missing / 0 added tokens**.
- Structural counts: 4 modules, 10 lessons, 540 guided minutes; 52 exam questions (13 per module), 30 questions per attempt, 70% pass mark; 4 workbook chapters, 27 glossary entries, 13 further-reading entries.
- Workbook structure checks: 4 steps blocks, 20 exercise blocks, 28 tables; no malformed step, exercise, or table shapes found.
- Master PDF: 33 pages; every page returned extractable text; no page fell below 100 extracted characters; 13 PDF links detected.

**Validation limits:** this independent mirror is not the official repository TypeScript validator. The official `scripts/premium-content-check.mts` and Premium runtime/regression suites have not been executed against this exact candidate in a complete repository checkout. The PDF was not subjected to full high-resolution visual, accessibility-tagging, embedded-font, or screen-reader review.

## Provenance and remaining decisions

- This candidate remains a separate reconstruction. Its hashes do not match the private candidate hashes recorded in PR #573 (`87c87b...` course and `0991f3...` workbook). The exact PR #573 files remain unavailable for byte-for-byte comparison. This does not establish that the earlier hashes are wrong.
- PR #573 remains open and unmerged; this follow-up does not replace or close it.
- The detailed two-page professional-artefact addendum remains separate pending explicit content-owner disposition.
- Cybersecurity SME, legal/privacy, accessibility, assessment pilot/psychometric, full PDF review, and signed release-manifest approvals remain outstanding.

No private storage upload, D1 change, migration, checkout activation, payment, Worker deployment, production publication, or learner release was performed.
