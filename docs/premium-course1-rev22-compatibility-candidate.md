# Premium Course 1 Revision 2.2 compatibility candidate

**Status:** private authoring candidate for independent review only. This document records a local, non-production compatibility correction. It does not approve content, authorise publication, or change the authoritative release manifest.

## Source provenance

The candidate was assembled outside this public repository from these verified originals:

| Asset | Origin | Original SHA-256 | Candidate SHA-256 |
|---|---|---|---|
| Course JSON | `course1-revision-2.2-final-review-package.zip` | `d2c4acdfc5d0b2e6f9611943e9e9b825e99efb70b4c0dbe4e3b3170c0c66a9ad` | `87c87b08e86e85eb5a7caab236ee6c7c594013743baf50fcc8762516f8462e99` |
| Exam JSON | `Boztik-Premium-Cybersecurity-Source-Package-Rev2.zip` | `da0386fda97df99f71ba9b0539ed10e39b6be2b2fd0bdc4e473dec41dc016c8f` | unchanged |
| Workbook JSON | `course1-revision-2.2-final-review-package.zip` | `198a42f5d940dc1ba555113a05856bea2945ed1642e1c2bb116302a091167ed3` | `0991f399dbd6eeebd1e7956c5e7c84abe12c4d7e08145a1ba33571d305d0786c` |
| Workbook master PDF | `course1-revision-2.2-final-review-package.zip` | `b9d56ce0d04331c15a56454c43db72d469387823ee58e41897ae5fc454650c27` | unchanged; not copied or modified |
| Addendum PDF | `course1-revision-2.2-final-review-package.zip` | `ec420d39dccb7f88a602f0e8f81f87d665c25e460b00cee5c7d0da7707a7dc17` | unchanged; separately retained |
| Assessment blueprint | `Boztik-Course1-Global-Edition-Revision-2.1-Draft.zip` | `a4e48061d1baa1070e0c92899169c337e1f7b59af5608590e201b5d5b7235a87` | unchanged |

Private source material is deliberately not committed to this public repository. The hashes above identify the candidate for authorised private handling.

## Schema-only corrections

No learning outcome, lesson prose, assessment prompt, answer key, rationale, reference, workbook PDF, or addendum content was changed.

| Location | Compatibility correction | Rationale |
|---|---|---|
| Course `m03-l02`, block 41 | `tone: info` changed to `warning` | The existing assessment-boundary warning prohibits unauthorised targets and real data. `warning` is the existing renderer/validator vocabulary. |
| Course `m04-l02`, block 35 | `tone: info` changed to `key` | The existing CVSS-integrity statement is a key reporting principle. `key` is the existing renderer/validator vocabulary. |
| Workbook chapter 1, block 22 | Legacy `prompt` and `fields` represented as `intro`, `tasks`, and `reflection` | Preserves the supplied phase-gate wording and six existing field labels in the current exercise shape. |
| Workbook chapter 2, block 18 | Merged the third overflow cell of the `Evidence status` row into its existing second cell | Restores the declared two-column table without omitting either supplied statement. |
| Workbook chapter 3, block 27 | Added a title and represented each existing step string as numbered `title`/`text` entries | Meets the current steps renderer contract while preserving each supplied instruction verbatim as text. |
| Workbook chapter 3, block 33 | Legacy `instructions` represented as `intro`, two tasks, and reflection | Retains the supplied case-study requirements and data-protection warning. |
| Workbook chapter 4, block 32 | Legacy `instructions` represented as `intro`, five tasks, and reflection | Retains the five existing CVSS interpretation points and FIRST-source instruction. |
| Workbook chapter 4, block 37 | Added a title and represented existing step strings as numbered `title`/`text` entries | Meets the current steps renderer contract without changing safe-lab guidance. |
| Workbook chapter 4, block 42 | Legacy `instructions` represented as `intro`, two task groups, and reflection | Retains every supplied capstone item and the existing secrecy/assessment statement. |
| Workbook chapter 4, block 46 | Legacy `prompt` and `fields` represented as `intro`, `tasks`, and `reflection` | Preserves the supplied telemetry worksheet wording and six existing field labels. |

## Validation record

`npx tsx scripts/premium-content-check.mts <private-candidate-directory> advanced-cybersecurity-ethical-hacking` passed after the corrections.

- Course: 4 modules, 10 lessons.
- Exam: 52 unique questions; 13 each for `m01` through `m04`; 30 questions per attempt; 70% pass mark.
- Blueprint: all 52 question IDs map to valid candidate lesson IDs.
- Workbook: 4 chapters map to `m01` through `m04`.

## Review gates retained

- The Revision 2.2 addendum remains a separate companion asset. Its inclusion or separate-delivery disposition requires content-owner confirmation.
- The corrected candidate needs independent cybersecurity SME, legal/privacy, accessibility, and psychometric/pilot review.
- The approved master PDF is unchanged and still needs its own final accessibility, rendered-PDF, and content-owner review.
- No private upload, publication, deployment, migration, checkout activation, or payment activity is authorised by this candidate.
