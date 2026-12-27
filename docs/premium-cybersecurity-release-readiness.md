# Premium Cybersecurity release readiness

**Assessment: NOT READY for checkout or learner-content release.** This is a repository and public-read-only assessment, not approval to launch. No production settings, data, assets, or deployments were changed.

## Public production behavior observed

Unauthenticated GET requests returned:

| Resource | Result |
| --- | --- |
| `/learning/premium/` | HTTP 200 |
| `/learning/premium/data/courses.json` | HTTP 200 |
| `/api/learning/config` | HTTP 200, but the response has no `premium` configuration object |
| `/api/learning/premium/catalogue` | HTTP 401 with `code: "invalid_session"` |

The live catalogue page consequently replaces its public course previews with a private-link error. The tracked Worker source instead serves the catalogue before learner authentication and includes the public Premium configuration. The live API and repository source therefore do not currently agree. The frontend change in this branch keeps marketing previews available when readiness APIs fail, but disables checkout; it does not update the live site or Worker.

## Public/private boundary

- The Pages workflow stages Premium files through an explicit allowlist: public catalogue HTML, marketing-only JSON, and application shells/client scripts. The staged-artifact test rejects unexpected Premium files and checks that course JSON contains only approved marketing fields.
- No Premium lesson, exam, workbook JSON, or PDF files were found under the repository's `learning/premium/` tree. This does not establish whether complete private materials exist in an approved authoring location or private storage.
- The Worker route serves the public catalogue without learner authentication. Learner routes first require a learner session; lesson outline, lesson, check, completion, and workbook routes require an active course entitlement.
- Formative answers and explanations are stripped from learner-facing lesson data and evaluated by the Worker. Exam attempts and grading are handled server-side. Workbook delivery checks entitlement, reads a published master through the configured private-storage provider, personalizes the PDF, and returns the file through the Worker rather than exposing a storage URL.
- Digital Marketing and AI remain Coming Soon in the public UI. The Worker purchase allowlist contains only the Cybersecurity course; checkout also requires the server feature flag, PayPal configuration, and complete published course, exam, and workbook records.

These are source and automated-test findings. No production R2/Supabase inventory, D1 inspection, or private-file review was performed.

## Release gates

Before enabling checkout or releasing learner content:

1. Deploy and verify the matching Worker and Pages revisions through the approved release process. Without credentials, confirm config and catalogue both return HTTP 200; verify Cybersecurity readiness is accurate and Marketing/AI are unavailable. Confirm the public preview renders even if either readiness endpoint is unavailable.
2. Verify private outline, lesson, exam, and workbook routes reject unauthenticated and unentitled learners. Confirm an entitled learner can resume lessons and exam attempts, receive server-graded results, and download a personalized workbook without any public storage URL.
3. In an approved private environment, validate the complete Cybersecurity lesson, exam, and workbook source with `premium-content-check.mts`. Separately review workbook completeness and rendered PDF quality. Synthetic test fixtures do not prove production materials exist or are complete.
4. Reconcile D1 migrations, published-content metadata, and private object keys/digests using the approved preflight and backup procedures. Do not infer production readiness from local migration tests.
5. Complete a PayPal Sandbox purchase, webhook replay/idempotency, verification, refund/reversal, and recovery exercise. Automated tests use mocks and are not a real payment test.
6. Keep the Premium feature flag, checkout, content publication, migrations, uploads, and production deployments disabled until the above checks are reviewed and explicitly approved.

## Validation performed for this assessment

- Premium preview UI regression tests, including legacy-Worker 401 and incomplete catalogue cases.
- Worker TypeScript typecheck.
- Premium payment, access, exam/UI, workbook, storage-readiness, and database-readiness test suites.
- Free Learning API/content/resource tests and generated-page checks.
- Pages artifact test against a temporary local staging directory built from the workflow's Learning allowlist. It verified the homepage, Premium preview, catalogue dependencies, all nine free course URLs, and private-content exclusions.
- Public production GET checks only. No credentials were sent.

No real PayPal transaction, production database query or migration, private-storage inventory, feature-flag change, checkout activation, content import, upload, Worker/Pages deployment, merge, or PR preview was performed. Cloudflare Pages preview suppression has not been verified; do not push or open a PR until that deployment risk is resolved or explicitly approved.
