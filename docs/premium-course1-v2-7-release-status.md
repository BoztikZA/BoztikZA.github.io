# Premium Course 1 — authoritative v2.7.0 release status

**Status: INTERNAL REVIEW CANDIDATE — NOT APPROVED FOR SALE OR PUBLICATION.**  
**Last reconciled:** 2026-12-31

**Owner-directed review decision:** Independent cybersecurity SME review was not obtained and will not be pursued for this candidate. This is a disclosed limitation, not an endorsement or validation; no independent expert approval or professional certification is claimed.  
**Course:** Advanced Cybersecurity and Ethical Hacking  
**Course revision:** 2.2  
**Assessment version:** 2.7.0

This document supersedes earlier statements in the Course 1 release runbook, readiness assessment and Revision 2.2 reconciliation where they describe the current source candidate, exam size, source hashes, q28 status or release gates. Historical findings remain in those records for provenance; they must not be used as current release evidence.

## Authoritative private source

The canonical source is maintained in the private repository `BoztikZA/boztik-assessment-source`:

- Manifest: `courses/premium/cybersecurity-course-1/rev-2.2/release/source-manifest-v2.7.0.json`
- Current private `main` merge commit: `438013fb050563a6d17a772d2d810453d168c7e3`
- PR #25 aligned the owner-selected level and source metadata; PR #26 clarified the workload breakdown, workbook disclosures, waiver record and exact render receipt.
- Manifest status: `internal-review-candidate`
- `releaseApproved`: `false`

The manifest records these exact source assets:

| Asset | Bytes | SHA-256 |
|---|---:|---|
| Course JSON | 250,910 | `aa9bf6d956516c3364d36d04bbb6f0cbda1ced5dddb08d4c50779d5ab4f3e43a` |
| Exam JSON | 68,288 | `8c06f83cc6036b10a94b97a8ac3039892a043d3073b6ea053ae7a7dddbacb86d` |
| Workbook JSON | 141,643 | `0ced85bc9d91ddf3d7cab5a9a23b464f41f992a0998bc7940f9bc0eee384c046` |
| Assessment blueprint | 4,382 | `248a8fcd025faabe523afc4b454653efcd51241037ec68d6bc7bdbcfdd60402a` |
| Assessment manifest | 343 | `7317399e5be3270670770500841c95fa24133109a6fc9c5fabb5a775306c5b5c` |

The selected course level is **Intermediate to advanced**. The owner-approved workload is **14–18 hours overall**, consisting of approximately **9 hours of guided lessons** plus **5–9 hours** for lab setup, workbook activities and independent practice. The optional portfolio capstone is additional self-guided enrichment and is not required for course completion or Premium certificate eligibility.

The private source and workbook now record this breakdown. The public catalogue was aligned in public PR #653. Source validation and the official workbook render/QA workflow passed on the exact candidate before merge. These checks establish structural consistency and reproducible validation; they do not establish learner comprehension, psychometric validity, independent SME approval, accessibility conformance or release approval.

## Current structural contract

The private source manifest and validator enforce:

- 4 modules, 10 lessons and 4 workbook chapters.
- 60 unique exam questions, 15 per module.
- 30 questions per attempt and a 70% pass mark.
- Question composition: 33 scenario, 23 single-select and 4 multi-select.
- Correct-answer positions across the 56 single/scenario questions: 14 in each of the four positions.
- 14 mapped learning objectives.

The objective-aware public sampler was merged in public PR #625 and the public assessment-version marker was updated to 2.7.0 in PR #626. These checks establish structural traceability only; they do not establish learner comprehension, item discrimination or psychometric validity.

## Exact rendered learner-artifact candidate

The latest private render workflow completed successfully on 2026-12-31 (run `52979049016`), using source commit `6dba530ac9c4982eae4fb2f681d768ed30ce23d1` and the pinned public renderer commit `c9663f038f9ae17724e7760d217b0b4a7739fcc0`. The private artifact was recorded in the receipt and merged into private `main` at `438013fb050563a6d17a772d2d810453d168c7e3`.

- Artifact: `course1-rev22-official-workbook-render`
- Artifact ID: `18335437296`
- Archive SHA-256: `cd0a3b7fec2e5b1df1f3c0e343616705c83c353e17b51047485f09baaaae9d7d`
- Receipt: `courses/premium/cybersecurity-course-1/rev-2.2/release/render-artifact-receipt-v2.7.0.json`

| Output | Bytes | SHA-256 | Current limitations |
|---|---:|---|---|
| Learner PDF | 135,446 | `0df5587764589711d4757ca38365b6b903f2ea0ec16a38b1cddd926576dd90a1` | 47-page A4; PDF is untagged |
| Semantic HTML alternative | 142,660 | `c716f30b69860194e73a010457aeaebb39d0575afe759d41ea2b56a568b609ec` | Automated structural/keyboard checks only; human accessibility review waived by owner; no screen-reader certification or full conformance claimed |

The exact source and output hashes are enforced by the private validation and render workflows. The workbook is Revision 2.2.1 within Course 1 revision 2.2. A manual visual pass reviewed the 47-page contact sheet and representative high-resolution pages, including the revised workload page. No blank PDF pages were found. The HTML alternative has 26 anchors, 18 external links, no duplicate IDs, no broken internal fragment links, no empty hrefs, no scripts and no images missing alt text. The PDF contains no clickable link annotations; its references are printed as text, while the HTML references are clickable. External destination availability and complete PDF/HTML parity remain separate checks.

**This is exact-artifact provenance, not publication approval.** The PDF remains untagged. The owner waived the formal human accessibility review for this candidate; no human assistive-technology review, screen-reader certification or full accessibility conformance is claimed. The exact outputs remain an internal QA candidate until the content owner approves these hashes and all other release gates are satisfied.

## Corrections to earlier audit notes

- The historical 52-question / 13-per-module candidate and its `da0386…` exam hash are obsolete and ineligible for release.
- The q28 answer-length clue was addressed in private PR #9. The old statements that q28 remains uniquely longest or requires the same distractor rework are superseded. No independent cybersecurity SME review was obtained; at the owner's direction it will not be pursued for this candidate. This limitation is disclosed and must not be represented as independent expert validation.
- Later private assessment work improved answer-option balance and precision (PRs #14, #15 and #19). Assessment version 2.7.0 is the current candidate; older 2.1–2.6 notes are historical.
- The public objective-aware sampling contract covers all 14 objectives in a 30-question attempt. It does not prove that each objective is adequately assessed or that the assessment is psychometrically validated.
- Public renderer PR #622 corrected the table-header pagination defect. That renderer fix does not certify the workbook's accessibility or final visual quality.

## Release status and remaining gates

The release controls have been expanded into a 25-gate register covering instructional design, technical safety, assessment, learner materials, accessibility, pilot evidence, legal/privacy, application security, identity and entitlements, payment integrity, private delivery/storage, migration and recovery, runtime configuration, functional regression, browser/performance/resilience, observability, support, marketing claims, analytics, change management, owner acceptance, launch authorization and post-launch monitoring.

See the [expanded v2.7.0 release-gate register](premium-course1-expanded-release-gate-register-v2.7.0.md) for evidence requirements, current dispositions, stop conditions and waiver boundaries.

**Current decision: NO-GO — internal review candidate only.** The existence of the register or its protocols does not mean any gate has passed. Each gate requires evidence tied to the exact candidate and a recorded reviewer decision. Only the independent cybersecurity SME review and formal human accessibility review are owner-waived, with limitations disclosed. All other gates remain open until evidence is reviewed. Production operations remain separately approval-controlled.

## Read-only production snapshot — 2026-12-31

The following checks were read-only; no production resource was changed:

- The production D1 migration ledger currently ends at `0053_learning_premium_storage_provider.sql`. Current repository `main` also requires migrations `0054_learning_premium_webhook_claims.sql`, `0055_learning_premium_purchase_claims.sql` and `0056_learning_premium_checkout_recovery.sql`. These are not recorded as applied in production. The Premium database-readiness code requires all 16 Premium migrations through 0056.
- The production Worker settings do not contain `LEARNING_PREMIUM_ENABLED=1`. The `PAYPAL_ENV` secret binding exists, but its value is not exposed by the read-only settings listing. Premium checkout remains disabled.
- The private Supabase buckets `premium-course-content` (JSON, 3 MiB limit) and `premium-workbooks` (PDF, 50 MiB limit) exist and are configured private. Both contain zero objects. The Cloudflare R2 `boztik-deliveries` bucket also has zero objects under the `learning-premium/` recovery prefix. D1 reports zero Premium purchase rows, zero Premium-specific webhook-event rows, zero Premium content metadata rows and zero Premium exam attempts.
- The public Pages deployment for public `main` commit `ec73e923e4b5b77f2825af82f2b8232cdc44e5d0` completed successfully after PR #654. The public catalogue/documentation update is live; it does not publish Premium assets or activate checkout.
- The production Worker `boztik-deliver-api` latest observed deployment is version 122 (`9767c6a2-9280-488c-94e3-ea26a0c0e327`), created 2026-12-29. Current source includes the Premium checkout-recovery implementation from 2026-12-30 (commit `41612f9868a31225cbe2d8d3f6abcf2e00486e73`) and migrations 0054–0056, so the deployed Worker is not reconciled to the current release code.
- The deployed Worker has `LEARNING_CONTRIBUTIONS_ENABLED=1` and a `PAYPAL_ENV` secret binding. The secret value is not exposed by the read-only listing; therefore the live/sandbox mode for existing contribution payments cannot be confirmed from this inspection. Verify the environment in the authenticated Command Centre before any PayPal test. Premium itself remains disabled because `LEARNING_PREMIUM_ENABLED` is absent.
- The production Worker has observability and persistent invocation logs enabled; traces are disabled and query-string redaction is disabled. Monitoring ownership, alert coverage and the incident runbook still need review.
- No fresh production D1 backup file or completed isolated restore-rehearsal evidence was available in the accessible project file library during this check. The previously noted backup has not been revalidated against the current 0053 ledger and 24-hour freshness requirement, so it cannot be treated as the migration backup. The new 0053→0056 rehearsal tooling is under PR #657; backup freshness/integrity and restore evidence remain unverified.

The missing migrations, unpublished private assets, disabled checkout, incomplete recovery evidence and outstanding human/operational gates prevent launch. Production migration, asset publication and checkout activation require a separate operation-specific approval after preflight.

## Operational boundary

This is a source/release-status reconciliation, not a production preflight or launch approval. No production deployment, D1 migration, R2/Supabase upload, content publication, payment activation, learner entitlement grant or live charge is authorized by this document. Recheck live infrastructure immediately before any separately approved release operation.


## Owner-directed accessibility-review waiver (2026-12-31)

The course owner has directed that the formal human accessibility review be skipped for this candidate. The release register records this as `waived_by_owner`, not completed or approved. This does **not** establish accessibility conformance: the 47-page PDF remains untagged, and the semantic HTML alternative has automated structural/keyboard checks only. No human assistive-technology review, screen-reader certification or full accessibility conformance is claimed. Preserve these limitations in learner-facing disclosures. Other release gates remain independently applicable, and launch remains blocked until the remaining required gates and explicit release authorization are addressed.


## G02 instructional-design review — 2026-12-31

The internal documentary review is recorded in [the Course 1 v2.7.0 instructional-design review](premium-course1-g02-instructional-design-review-v2.7.0.md).

**Disposition: PASS — internal documentary gate only.** The owner-approved course level and workload breakdown are now consistent across the private source, workbook and public catalogue. The 4-module/10-lesson structure, 14 objectives, 4 aligned workbook chapters and 60-question assessment blueprint have been checked for structural traceability. The optional portfolio capstone remains self-guided, ungraded by Boztik and outside Premium certificate eligibility.

This PASS does **not** imply learner validation, psychometric validity, independent cybersecurity SME approval, accessibility conformance or launch approval. No learner pilot has been conducted; G07 remains pending. The independent cybersecurity SME and formal human accessibility reviews remain owner-waived with limitations disclosed.