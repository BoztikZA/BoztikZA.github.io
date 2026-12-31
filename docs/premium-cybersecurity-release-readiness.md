# Premium Cybersecurity release readiness

> **Current authoritative status (2026-12-31):** use [Premium Course 1 v2.7.0 — authoritative release status](premium-course1-v2-7-release-status.md). This supersedes earlier “current candidate” claims, old source hashes, 52-question/13-per-module statements, and the old q28 answer-length warning. The v2.7.0 source manifest is an internal review candidate with `releaseApproved: false`; Course 1 is **not approved for sale or publication**. Historical detail below is retained for audit provenance only.

**Assessment: NOT READY for checkout or learner-content release.** This is a repository and public-read-only assessment, not approval to launch. No production settings, data, assets, or deployments were changed.

> **Supersession note (2026-12-29): exam question count.** Statements below that describe a 52-question exam with 13 questions per module (exam JSON hash beginning `da0386…`) record a *historical* candidate. They are **not** the current Rev 2.2 requirement. Since PR #583 (commit `4d249f0`, 2026-12-28), the repository validator (`deliver/worker-api/src/learning/premium/content-schema.ts`) requires the Course 1 exam to have exactly 60 questions, 15 per module (m01–m04), made up of 56 single/scenario and 4 multi-select questions, with 30 questions per attempt, a 70% pass mark, and each of the four answer positions correct exactly 14 times across the 56 single/scenario questions. The 52-question candidate would not pass the current validator. The original text and hashes in this record are preserved unchanged. **The authoritative 60-question exam package and its SHA-256 are not recorded in this repository and still require owner verification; no hash is asserted here.**


## Public production behavior and Worker mismatch

Unauthenticated GET requests returned:

| Resource | Result |
| --- | --- |
| `/learning/premium/` | HTTP 200 |
| `/learning/premium/data/courses.json` | HTTP 200 |
| `/api/learning/config` | HTTP 200, but the response has no `premium` configuration object |
| `/api/learning/premium/catalogue` | HTTP 401 with `code: "invalid_session"` |

The tracked Worker serves the catalogue before learner authentication and includes a Premium config object even when Premium checkout is disabled. Focused Worker tests verify both routes remain public with checkout disabled. The previously observed live response shape and 401 therefore did not match the tracked source; they indicated a stale/different Worker bundle or routing/configuration, not just the Premium feature flag. PR #549 introduced a manually gated production Worker deployment workflow, and PR #558 added a validated `buildSha` field to both public health routes. The workflow now injects the exact checked-out Git SHA and requires the post-deploy health response to match it before checking the public Premium API contract. This establishes a deterministic verification mechanism in source; it does not establish which revision is currently deployed, because no production Worker deployment has been run. The live mismatch remains unresolved until a separately approved deployment and fresh anonymous config/catalogue checks are completed.

The GitHub Pages workflow deploys only on pushes to `main` or manual dispatch; PR quality workflows are read-only. Cloudflare's official documentation confirms a `[CF-Pages-Skip]` commit-message directive skips that Pages build, while the repository's GitHub Actions checks still run. The connected Cloudflare Pages project settings were not accessible here, so the branch-level deployment configuration itself is unverified.

## Public/private boundary

- The Pages workflow uses an explicit allowlist for Premium files: public catalogue HTML, marketing-only JSON, and noindex application shells/client scripts. The exact-artifact regression test rejects unexpected Premium files and checks that course JSON contains only approved marketing fields.
- No Premium lesson, exam, workbook JSON, or PDF is present in the repository's public Premium tree. No recovered source files were copied into the repository.
- The Worker serves the public catalogue without learner authentication. Learner routes require a valid learner session; lesson outline, lesson, check, completion, exam, and workbook routes require an active course entitlement.
- Formative answers and explanations are stripped from learner-facing lesson data and evaluated by the Worker. Exam attempts and grading are server-side. Workbook delivery checks entitlement, reads a published master from the configured private-storage provider, personalizes the PDF, and returns it through the Worker rather than exposing a storage URL.
- Digital Marketing and AI remain Coming Soon. The Worker purchase allowlist contains only Cybersecurity; checkout also requires its server feature flag, PayPal configuration, and published course, exam, and workbook records.

These are source and automated-test findings. No production R2/Supabase inventory, D1 inspection, or private-file review was performed.

## Recovered Cybersecurity source materials

Three source-package ZIPs were found in the local Downloads directory. The base ZIP and its `(1)` copy are byte-identical (SHA-256 `3DF9E2927CF763C667A9A9C0FDFF2D1356D22A2DBCF46626795DA19F849C0F1A`). Rev 2 differs in the course JSON's two `tone` fields; the other package files match. Review/extraction was kept in a temporary directory outside the repository.

- The recovered course JSON passes the repository validator: 4 modules, 10 lessons, 23,776 words, 0 schema errors.
- **Historical only:** the recovered archive exam contains 52 questions (13 per module). It is superseded and does not satisfy the current 60-question source contract. See the authoritative v2.7.0 status record.
- The package's `COURSE_ASSESSMENT_ALIGNMENT.md` is Revision 1.7 and maps only q01–q48. It does not map q49–q52 and describes a 48-item bank. This conflicts with the 52-question Revision 2.1/2.2 QA reports. Do not treat that older alignment document as complete.
- **Subsequent source reconciliation recorded in the production runbook:** the private `course1-revision-2.2-final-review-package.zip` does contain the editable workbook JSON (SHA-256 `198a42f5d940dc1ba555113a05856bea2945ed1642e1cbb116302a091167ed3`). The earlier statement that the JSON was not found is superseded. Those findings describe the historical 52-question candidate only. The current 60-question candidate, 14-objective blueprint, exact hashes and private integrity checks are recorded in the authoritative v2.7.0 status document. None of those structural checks is independent instructional or psychometric approval.
- The earlier Rev 2 source-package workbook PDF was 138,358 bytes, SHA-256 `C598144051DCD757E68E12143C8B7918CC6BAC953614D5FFED0D47FB96D82D97`, 33 pages, unencrypted. This is not the selected Revision 2.2 final-review-package PDF. The selected Revision 2.2 workbook PDF is SHA-256 `b9d56ce0d04331c15a56454c43db72d469387823ee58e41897ae5fc454650c27` (see the release runbook and PR #573); do not substitute the older PDF. The earlier PDF was parsed with `pdf-lib` and strict `pypdf`; all 33 pages yielded text, but `pypdf` emitted an xref-index correction warning. The selected Revision 2.2 PDF still requires its own rendered-page, accessibility and print review.
- The earlier Rev 2 source-package addendum PDF was 32,002 bytes, SHA-256 `CCF74ABF27066F88589384286FA35A358A2FBE09817B49D78D959D91769C4FC4`, 2 pages, unencrypted. The selected Revision 2.2 final-review package contains a distinct addendum with SHA-256 `ec420d39dccb7f88a602f0e8f81f87d665c25e460b00cee5c7d0da7707a7dc17` (see the release runbook and PR #573). Keep the selected Revision 2.2 addendum separately versioned until the content owner decides whether it is a companion or should be incorporated into a newly versioned master. The earlier addendum contains a detailed seven-phase evidence register and telemetry-source review that are not fully reproduced in its associated master; do not assume either addendum is redundant or silently discard/merge its content.
- Package QA describes the PDF as an editorial/structural pass, not independent SME, legal, accessibility, psychometric, or pilot approval. Visual rendering/print quality and full source-to-workbook alignment have not been independently established.

These files are review materials only. None were published, uploaded, imported, or added to Git.

## PayPal webhook flow and change

The existing webhook remains the single authoritative purchase lifecycle. `handlePaypalWebhook` checks PayPal configuration, parses the raw event, verifies PayPal's signature using its transmission headers, configured webhook ID, and environment-specific verification endpoint, then routes known Premium orders to `premiumWebhookHook`. Premium reconciliation re-fetches the order from PayPal; event claims or browser redirects alone cannot grant access. Stored PayPal environment, custom reference, capture amount and currency are checked before activation.

Premium handles `CHECKOUT.ORDER.APPROVED`, capture completed/pending/denied/declined, refunded, and reversed events. Event IDs and processed state are stored separately for Premium; failures remain retryable. Full refunds/reversals revoke purchase-derived access, partial refunds are recorded for review, and an earned certificate is preserved. Contributions use the existing separate idempotency table and handle approved, completed, denied/declined, refunded, and reversed events. Tests cover signature rejection, idempotency, amount/currency mismatches, sandbox/live isolation, PayPal API failure/retry, refunds, reversals, entitlement changes, and duplicate capture.

**Verified gaps fixed in this branch:** the handler still requires valid PayPal verification configuration and signature validation. After verification, Premium-owned events are routed first and can reconcile existing purchases even when both checkout switches are off. Non-Premium events are acknowledged without a database write when `LEARNING_CONTRIBUTIONS_ENABLED` is off; they cannot reach contribution idempotency or event handling, so APPROVED cannot capture and COMPLETED/REFUNDED cannot mutate contributions. With contributions enabled, the existing contribution handler remains active. Environment checks, PayPal order re-fetch, reference/amount validation, idempotency and entitlement controls are unchanged. Regression tests cover all disabled contribution event types, Premium refund/revocation after both flags are disabled, continued blocking of new Premium checkout, and contributions while enabled.

## Release gates

Before enabling checkout or releasing learner content:

1. Use the approved process to verify and align the deployed Worker and Pages revisions. The anonymous production config/catalogue mismatch remains unresolved; verify the public config and catalogue both return HTTP 200 and that the public catalogue data is accurate.
2. Use the exact v2.7.0 course, exam, workbook, blueprint and assessment-manifest hashes in the authoritative status record. Select and hash the final rendered learner PDF separately; review the full rendered/printed artifact and decide the disposition of any companion addendum.
3. Complete independent cybersecurity SME, legal/privacy, accessibility, and psychometric review. Verify the actual exam runtime's question sampling, option shuffling, exact-set multi-select scoring, timers, retries, and feedback.
4. Verify private outline, lesson, exam, and workbook routes reject unauthenticated and unentitled learners. Confirm an entitled learner can resume lessons and exam attempts, receive server-graded results, and download a personalized workbook without a public storage URL.
5. Reconcile D1 migrations, published-content metadata, and private object keys/digests using approved preflight and backup procedures. Do not infer production readiness from local migration tests.
6. Complete a PayPal Sandbox purchase, signed webhook replay/idempotency, verification, refund/reversal, and recovery exercise. Automated tests use mocks and are not a real payment test.
7. Keep the Premium feature flag, checkout, content publication, migrations, uploads, and production deployments disabled until the above checks are reviewed and explicitly approved.

## Validation performed

- Public, unauthenticated production GET checks only; no credentials were sent.
- Worker `npm test`: complete Worker API and Learning Hub test sequence passed.
- `npm run test:learning-premium`: 42 passed, 0 failed, including disabled contribution APPROVED/COMPLETED/REFUNDED callbacks and verified Premium refund after both checkout flags are disabled.
- Worker `npm run typecheck`: passed.
- `npm run test:learning-premium-access`: 51 passed, 0 failed.
- `npm run test:learning-premium-preview`: 10 passed.
- `npm run test:learning-premium-exam`: 44 passed, 0 failed.
- `npm run test:learning-premium-exam-ui`: 38 passed, 0 failed.
- `npm run test:premium-workbook`: passed, including PDF parsing and personalization checks.
- `npm run test:premium-storage-readiness`: passed.
- `npm run test:premium-database-readiness`: 6 passed.
- `npm run learning:check`: passed.
- `npm run test:pages-artifact`: passed for 56 sitemap URLs. The workflow-allowlisted Learning files were also staged into a temporary `_site`-equivalent directory and the exact-artifact mode passed: homepage, direct Premium preview, catalogue dependencies, all nine Free course routes, and private-content exclusions returned the expected results.
- `npm run test:learning-content`: 396 checks passed across all nine Free Learning courses.
- `npm run test:learning-resources`: 5 articles and related metadata/canonical/schema/link/sitemap checks passed.
- `npm run test:learning`: 46 passed, 0 failed.
- Recovered authoring validation: the initial course/exam-only validation reported the workbook JSON missing because that file was not in the first source snapshot. This finding is superseded by the later recovery of the workbook JSON from the Revision 2.2 final-review package (SHA-256 `198a42f5d940dc1ba555113a05856bea2945ed1642e1cbb116302a091167ed3`). The selected course, exam and workbook JSON files passed their respective structural validators; this is not independent instructional approval.
- PDF parsing: both files parsed with `pdf-lib` and `pypdf`; all pages yielded text. No visual rendering check was performed.

No real PayPal transaction, production database query or migration, private-storage inventory, feature-flag change, checkout activation, content import, upload, Worker/Pages deployment, merge, or preview deployment was performed.
