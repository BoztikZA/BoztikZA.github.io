# Premium Cybersecurity Course 1 — independent Revision 2.2 source reconciliation

> **Current authoritative status (2026-12-31):** use [Premium Course 1 v2.7.0 — authoritative release status](premium-course1-v2-7-release-status.md). This supersedes earlier “current candidate” claims, old source hashes, 52-question/13-per-module statements, and the old q28 answer-length warning. The v2.7.0 source manifest is an internal review candidate with `releaseApproved: false`; Course 1 is **not approved for sale or publication**. Historical detail below is retained for audit provenance only.

**Historical audit scope:** the source reconstruction and 52-question findings below describe the earlier archive candidate only. They are not a review of the v2.7.0 candidate.

**Status:** audit record only. This document does not approve the course for sale, publication, upload, deployment, or checkout activation.

> **Supersession note (2026-12-29): exam question count.** Statements below that describe a 52-question exam with 13 questions per module (exam JSON hash beginning `da0386…`) record a *historical* candidate. They are **not** the current Rev 2.2 requirement. Since PR #583 (commit `4d249f0`, 2026-12-28), the repository validator (`deliver/worker-api/src/learning/premium/content-schema.ts`) requires the Course 1 exam to have exactly 60 questions, 15 per module (m01–m04), made up of 56 single/scenario and 4 multi-select questions, with 30 questions per attempt, a 70% pass mark, and each of the four answer positions correct exactly 14 times across the 56 single/scenario questions. The 52-question candidate would not pass the current validator. The original text and hashes in this record are preserved unchanged. **The authoritative 60-question exam package and its SHA-256 are not recorded in this repository and still require owner verification; no hash is asserted here.**


## Scope and source provenance

The independent review used the three source archives already supplied in the project Library:

| Archive | SHA-256 |
|---|---|
| `course1-revision-2.2-final-review-package.zip` | `21ccd426be369495fe33d6e1371dcf15124dd94681cd72c2fb1c190cb2447ce2` |
| `Boztik-Premium-Cybersecurity-Source-Package-Rev2.zip` | `025fb0ab3bed407c333da26f71e869dff1f412ecd1b0340d27038fa3d4acb855` |
| `Boztik-Course1-Global-Edition-Revision-2.1-Draft.zip` | `597ffe5acb7f9a721961f161baa95190c07ffae9d51483150bfcdd609e44bc14` |

The selected Revision 2.2 source assets have these original hashes:

| Asset | SHA-256 |
|---|---|
| Course JSON | `d2c4acdfc5d0b2e6f9611943e9e9b825e99efb70b4c0dbe4e3b3170c0c66a9ad` |
| Workbook JSON | `198a42f5d940dc1ba555113a05856bea2945ed1642e1cbb116302a091167ed3` |
| Exam JSON (Rev2 package) | `da0386fda97df99f71ba9b0539ed10e39b6be2b2fd0bdc4e473dec41dc016c8f` |
| Master workbook PDF | `b9d56ce0d04331c15a56454c43db72d469387823ee58e41897ae5fc454650c27` |
| Small writable addendum PDF | `ec420d39dccb7f88a602f0e8f81f87d665c25e460b00cee5c7d0da7707a7dc17` |
| Assessment blueprint | `a4e48061d1baa1070e0c92899169c337e1f7b59af5608590e201b5d5b7235a87` |

## Independent compatibility reconstruction

A separate private working copy was reconstructed from the selected Revision 2.2 course and workbook JSON. It applies only the ten schema-shape corrections documented in [PR #573](https://github.com/BoztikZA/BoztikZA.github.io/pull/573): two callout tone vocabulary changes, five legacy exercise conversions, two legacy steps conversions, and one table-row width correction.

The independently reconstructed copy hashes are:

| Asset | Independent reconstruction SHA-256 |
|---|---|
| Course JSON | `89d9bdb6efbd86a711155c324732a288447b5f47a24ea4c8652f3e412072ca03` |
| Workbook JSON | `638b906e97049d49437633ee185f22b0bfef708f0a9edd857a0f9d96b800e245` |
| Exam JSON | unchanged: `da0386fda97df99f71ba9b0539ed10e39b6be2b2fd0bdc4e473dec41dc016c8f` |

**Important provenance distinction:** these reconstructed hashes do not match the private candidate hashes recorded in PR #573 (`87c87b...` course and `0991f3...` workbook). The private candidate files referenced by PR #573 were not available for byte-for-byte comparison. This independent reconstruction must therefore be treated as a separate candidate, not as proof that the PR #573 candidate hashes are correct or incorrect, and not as a replacement for that candidate.

A local structural recheck of the corrected callout, exercise, steps, and table shapes reported no errors. The exam source contains 52 questions, 13 per module, 30 questions per attempt, and a 70% pass mark. The blueprint independently maps all 52 unique question IDs to existing lesson IDs, with 13 questions per module.

**Validator limitation:** the official repository TypeScript command `scripts/premium-content-check.mts` was inspected, but it was not executed against this reconstruction because a complete repository checkout and its installed Worker API toolchain were not available in the audit environment. The structural recheck is independent and is not represented as an official validator pass. The official validator remains a required gate.

## Workbook addendum discrepancy — preserve both sources

Two distinct two-page addenda are present in the supplied archives, both labelled Revision 2.2:

| Asset | SHA-256 | Content |
|---|---|---|
| Selected final-review package addendum | `ec420d39dccb7f88a602f0e8f81f87d665c25e460b00cee5c7d0da7707a7dc17` | Writable worksheets 1C and 4G only; these pages are already appended to the 33-page master PDF. |
| Rev2 source-package detailed addendum | `ccf74abf27066f88589384286fa35a358a2fbe09817b49d78d959d91769c4fc4` | Contains a seven-phase assessment/evidence register and a defender visibility/telemetry review, in addition to worksheets 1C and 4G. |

The detailed addendum contains substantive professional artefact material that is absent from the selected 33-page master. It must not be silently discarded or substituted. Until the content owner makes an explicit disposition decision, retain it as a separate companion and do not merge its content into the master PDF.

## Workbook PDF review

- Selected master: 33 A4 pages; text extraction succeeds.
- The selected and Rev2 package master PDFs have identical extracted text and identical low-resolution rendered page images, although their binary hashes differ.
- Pages 32–33 (the appended writable worksheets) were visually inspected and are legible.
- The PDF is untagged and uses non-embedded Type 1 Helvetica fonts. Accessibility, font embedding/print review, and a full rendered-page review remain outstanding. No claim is made that every page received a high-resolution visual inspection.

## Course and assessment structure confirmed

- 4 modules and 10 lessons.
- 540 guided minutes (9 hours); advertised study range is 14–18 hours.
- Workbook: 4 chapters, 27 glossary entries, 13 further-reading entries.
- Exam: 52 unique questions; 13 per module; 30 per attempt; 70% pass threshold.
- The 52-question blueprint has no missing/extra question IDs, invalid module mappings, or missing lesson references.
- The course source reviewed is globally framed and contains no South Africa-specific jurisdictional examples in the selected course assets.

Static source alignment does not prove runtime behavior. Exam sampling, option shuffling, timer, retry handling, exact-set multi-select grading, idempotency, certificate issuance, and learner access still require the relevant automated and end-to-end tests.

## Release gates still open

The six release gates in the [authoritative v2.7.0 status record](premium-course1-v2-7-release-status.md) supersede this historical list. The current private source manifest and integrity validator are merged; the manifest deliberately remains `releaseApproved: false`. Independent SME, legal/privacy, accessibility, learner-pilot/assessment-quality, final artifact and content-owner approvals are still outstanding.

The course remains non-accredited unless and until a recognised accrediting body confirms otherwise. No private asset upload, database migration, production storage change, checkout activation, payment activity, Worker deployment, publication, or merge is authorised by this audit record.
