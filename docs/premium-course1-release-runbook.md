# Premium Course 1 production release runbook

> **Current authoritative status (2026-12-31):** use [Premium Course 1 v2.7.0 — authoritative release status](premium-course1-v2-7-release-status.md). This supersedes earlier “current candidate” claims, old source hashes, 52-question/13-per-module statements, and the old q28 answer-length warning. The v2.7.0 source manifest is an internal review candidate with `releaseApproved: false`; Course 1 is **not approved for sale or publication**. Historical detail below is retained for audit provenance only.

**Product:** Advanced Cybersecurity and Ethical Hacking  
**Price:** USD 5, one-time payment, lifetime access  
**Release style:** staged, fail-closed, private-content-first  
**Status at last review:** NOT READY FOR PUBLIC SALE

This runbook is the release source of truth for Course 1. It is not permission to perform production operations. Production D1 migrations, Worker deployment, private Supabase/R2 asset publication, payment configuration, feature activation and live charges each require a separate explicit release approval after their gates are evidenced.

> **Historical note (2026-12-29):** This audit-era discussion records the superseded 52-question candidate and its historical hashes. The authoritative 60-question v2.7.0 candidate, exact source hashes and current release gates are documented in [the current release-status record](premium-course1-v2-7-release-status.md).

## 1. Current known position

- PR #529 is merged and its recorded checks passed. That merge did not deploy the Cloudflare Worker or apply production D1 migrations.
- The production Worker was observed running a version from 23 December 2026, before the Premium implementation merged.
- The production D1 migration ledger was most recently observed at `0053_learning_premium_storage_provider.sql` (55 ledger entries). Migrations `0054`–`0056` are required by current `main` but are not applied in production. Use a fresh backup at `0053` and rehearse only the incremental `0054`–`0056` transition before any separately approved migration.
- The public Premium preview exists, but the live public config did not advertise Premium readiness. The current “server could not confirm course readiness” message is therefore a real backend readiness failure, not just a cosmetic frontend issue.
- The private Library contains two competing Course 1 archive snapshots, not one reconciled release bundle:
  - `Boztik-Premium-Cybersecurity-Source-Package-Rev2.zip` contains the 52-question exam JSON, QA_REPORT(5), a 33-page workbook PDF and an older/different course JSON. Its README-FIRST says the editable workbook JSON was not found.
  - `course1-revision-2.2-final-review-package.zip` contains the more carefully corrected course JSON, editable workbook JSON, a 33-page workbook PDF and Revision 2.2 QA, but no exam JSON.
  - The archive README's missing-workbook-JSON statement is incomplete: a separate final-review archive does contain the workbook JSON. The two course JSON files and two PDF files have different hashes, so they must not be silently treated as interchangeable.
- The following source hashes preserve the provenance of a **historical 52-question candidate**. They are retained for audit traceability only and must not be treated as a release-ready or currently valid source set:
  - Course JSON: from `course1-revision-2.2-final-review-package.zip`, SHA-256 `d2c4acdfc5d0b2e6f9611943e9e9b825e99efb70b4c0dbe4e3b3170c0c66a9ad`.
  - Historical 52-question exam JSON: from `Boztik-Premium-Cybersecurity-Source-Package-Rev2.zip`, SHA-256 `da0386fda97df99f71ba9b0539ed10e39b6be2b2fd0bdc4e473dec41dc016c8f`. **This exam fails the current 60-question repository requirement and is ineligible for release.**
  - Workbook JSON: from `course1-revision-2.2-final-review-package.zip`, SHA-256 `198a42f5d940dc1ba555113a05856bea2945ed1642e1cbb116302a091167ed3`.
  - Workbook PDF: from `course1-revision-2.2-final-review-package.zip`, SHA-256 `b9d56ce0d04331c15a56454c43db72d469387823ee58e41897ae5fc454650c27`.
  - Historical assessment blueprint: `ASSESSMENT_BLUEPRINT(2).md`, Revision 2.1, SHA-256 `a4e48061d1baa1070e0c92899169c337e1f7b59af5608590e201b5d5b7235a87`. It maps the historical 52-question candidate, not the required 60-question bank.
  - Historical exam QA report: `QA_REPORT(5).md`, Revision 2.1, SHA-256 `f4546ee3d5c99b664f5f75e3df624f5ae62c93150afced52c31d83365d5dde45`. It does not validate a 60-question bank.
- Historical structural cross-checks found 4 modules, 10 lessons, 52 exam questions (13 per module), and all 52 question IDs represented in the Revision 2.1 blueprint. Those results describe the superseded candidate only; they do **not** satisfy the current requirement for 60 questions, 15 per module, or prove that a compliant exam exists. The workbook JSON has four chapters mapped to m01–m04. The selected workbook PDF's page count and extracted text checks are not a substitute for the current renderer's output, full-page visual review, accessibility review, or content-owner approval.
- **Historical source snapshot (superseded):** the hashes and q28 status in the following older audit notes describe earlier source versions. The authoritative v2.7.0 hashes, structural contract and release gates are maintained in [the current release-status record](premium-course1-v2-7-release-status.md); do not use the old hashes below as the current candidate.\n- **Historical QA renders (pre-v2.7.0 source):** two runs used the same course, exam and workbook hashes and renderer commit `f3a84ce48660458845567e8284468f939997284b`.
  - First render (run `52907024310`): 47-page A4 PDF, 133,947 bytes; SHA-256 `c4006290031b8da4de0e12381ab73a546123317394a75e3e0649721e1c0a280d`.
  - Repeat/latest render (run `52908139080`): 47-page A4 PDF, 133,939 bytes; SHA-256 `11656ee5a0f0162d526a706da7ef55fd19c81f34d4edacebcbd622c01fc82bdc`; source commit `e00d778af8d7a7666fc5e534ad437e9dc8bfecb6`.
  - Both runs passed the canonical Course 1 validator (course 27,267 words, exam 60 questions, workbook valid) and PDF structure checks. Their extracted text and page rasters were identical at the tested 45-dpi comparison; the hash difference is due to render-time PDF CreationDate/ModDate metadata. Record the exact hash for whichever artifact is selected.
  - Contact-sheet review covered all 47 pages; pages 8–9 were inspected at full resolution. The stranded table-header defect was corrected in renderer PR #622.
- Both PDFs report `Tagged: no`. They are private QA artifacts, not screen-reader-certified learner masters. The private render workflow was merged as PR #8 (`282f7290029dfcca051bf670b147be96ee0a7e1e`) and now runs on relevant source changes; artifacts expire after 14 days. A tagged PDF or equivalent accessible format and accessibility review remain required.
- **Current content blocker:** the missing 60-question source is no longer the blocker; a 60-question working candidate and exact hashes now exist in the private source repository, and the canonical Course 1 validator passed. The owner has explicitly waived independent cybersecurity SME review for this candidate; no such review was obtained and no independent expert approval is claimed. The remaining release gates are legal/privacy review, learner pilot/assessment-quality review and exact-asset content-owner approval. The owner has also directed that the formal human accessibility review be skipped for this candidate; this is a waiver, not an accessibility approval. Do not treat the historical 52-question candidate or Revision 2.1 blueprint as evidence for the current 60-question bank.
- The older package file `COURSE_ASSESSMENT_ALIGNMENT.md` Revision 1.7 maps only q01–q48 and describes a 48-question bank. The Revision 2.1 assessment blueprint maps the **historical 52-question candidate** only; it is not a valid alignment record for the required 60-question bank. Neither document can satisfy the current release mapping gate. Keep the Revision 1.7 file out of the authoritative release bundle unless it is updated and re-reviewed; do not cite it as evidence for q49–q52.
- A separate two-page addendum PDF was also recovered (SHA-256 `CCF74ABF27066F88589384286FA35A358A2FBE09817B49D78D959D91769C4FC4`). It contains a detailed seven-phase evidence register and telemetry-source review that are not fully reproduced in the 33-page master workbook PDF. The source package note claiming all addendum content is included in the master is too broad. The content owner must decide whether to incorporate the relevant addendum material into a newly versioned master or retain it as a separately referenced companion document; do not silently discard or merge it.
- The latest editorial/structural QA material records that no independent SME review was obtained and, at the owner's direction, will not be pursued for this candidate. Legal, accessibility, psychometric/pilot and final publication approvals remain outstanding.
- No production Worker deployment, D1 migration, R2 upload, Supabase change or live payment has been performed as part of this investigation.

Re-check every live state immediately before release; the observations above are not a substitute for a fresh preflight.

## 2. Non-negotiable release gates

A gate is complete only when its evidence is recorded against the exact content/build version being released.

### A. Content and instructional approval

- [ ] Identify the single authoritative Course 1 course JSON, exam JSON, workbook JSON and final combined PDF. Preserve source originals and backups unchanged.
- [ ] Reconcile the two Library archive snapshots described above. Record which archive supplied each approved file, why that revision was selected, and the exact SHA-256 of each file; do not assume the latest upload contains every latest source.
- [x] Record SHA-256 hashes for the current course, exam, workbook and private QA PDF, including the 47-page PDF count. Re-record all hashes if any source or renderer input changes.
- [x] Run `scripts/premium-content-check.mts` against the current private Course 1 authoring directory. The canonical validator passed for the exact current hashes: course (27,267 words), exam (60 questions) and workbook. Re-run against any changed source hashes before release.
- [ ] Confirm the course/exam/workbook are aligned: every outcome is taught, assessed and supported by workbook activity; all 60 question-to-lesson mappings resolve. The current validator requires exactly 60 questions, 15 per module (m01–m04). The current q28 answer-length clue was addressed in private PR #9. No independent cybersecurity SME review was obtained; the owner has waived that review for this candidate. Do not describe the assessment as independently validated.
- [ ] Course owner explicitly approves the exact course, exam, workbook and PDF hashes recorded in section 1 for the intended release. The current 60-question exam hash is now recorded, but exact-asset release approval is still outstanding.
- [x] Owner-directed decision recorded: independent cybersecurity SME review will not be pursued for this candidate. No independent SME review or expert approval is claimed; disclose this limitation in release-facing material.
- [ ] Qualified legal reviewer signs off jurisdiction-neutral authorisation language, legal caveats, privacy/evidence handling and disclaimers. Written authorisation may be recommended as a professional safeguard; do not present it as a universal statutory requirement.
- [x] Owner-directed decision recorded: skip the formal human accessibility review for this candidate. This is a waiver only, not a finding of accessibility conformance. The current PDF remains untagged (`Tagged: no`), and the HTML alternative has automated structural/keyboard checks only; no human assistive-technology review or screen-reader certification is claimed. Preserve these limitations in learner-facing disclosures and do not claim that either artifact is fully accessible.
- [ ] Course owner approves the final level label. Do not claim accreditation, professional certification or proven penetration-testing competence from an unpiloted knowledge exam.
- [ ] Complete a representative learner pilot and assessment-quality review before making validated-exam or professional-competence claims. Until that evidence exists, do not make those claims; if the pilot is not completed, keep the course in Preview / Coming soon or clearly labelled non-production beta.

### B. Learner application and assessment

- [ ] Verify public preview and config behaviour when Premium is disabled, unavailable, and ready.
- [ ] Verify an unauthenticated visitor cannot read lesson bodies, exam banks, answer keys, workbook files or learner-specific data.
- [ ] Verify a paid learner can open the private course shell and retrieve only the content for their active entitlement.
- [ ] Verify module-aware exam sampling, option randomisation, exact-set multi-select scoring, timer, retry limits, draft/resume, submission idempotency and duplicate/concurrent attempt protection.
- [ ] Verify answers and explanations are not exposed before the permitted review state.
- [ ] Verify completion/certificate issuance is idempotent and bound to the correct course/exam content digests.
- [ ] Verify entitlement revocation and payment reversal block future access without damaging existing Free Learning records.

### C. Payment and customer support

- [ ] Complete the controlled, isolated PayPal Sandbox acceptance procedure in [Premium PayPal Sandbox acceptance](premium-paypal-sandbox-acceptance.md). Record the exact Worker build SHA and redacted evidence; the procedure is not evidence until executed. Do not point Sandbox webhooks at production or enable live checkout.

- [ ] Confirm the USD 5 price is consistent across catalogue, checkout creation, server-side payment verification and receipt.
- [ ] Complete PayPal sandbox purchase, webhook verification, duplicate webhook/idempotency, wrong amount/currency, cancellation, timeout and refund/reversal tests.
- [ ] Confirm entitlement is created only from a verified server-side payment event or an audited administrator grant.
- [ ] Confirm failed, pending or cancelled payments never grant access.
- [ ] Confirm learner confirmation email, receipt/reference, support route and recovery process.
- [ ] Do not use a real payment or enable live checkout until the user explicitly approves the live-payment step.

### D. Private workbook and storage

- [ ] The Worker now supports private Supabase Storage for all three Premium deliverables: course JSON and exam JSON in `premium-course-content`; workbook PDFs in `premium-workbooks`. D1 records the provider per published asset. Existing R2-backed records remain readable for compatibility and recovery.
- [ ] Create/verify `premium-course-content` as a private bucket, exactly 3 MiB maximum, with only `application/json` allowed. The Worker exposes a read-only `GET /api/admin/learning/premium/content-storage-readiness` preflight; it must report `ready`.
- [ ] Verify `premium-workbooks` is private, allows at least 10 MiB, and permits only `application/pdf`. The Worker enforces a stricter 10 MiB application limit regardless of a larger bucket-level ceiling; the current 50 MiB bucket limit is therefore acceptable.
- [ ] Configure `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` as Worker secrets only. Never expose the service-role secret to the browser, commit it to the repository, or paste it into chat.
- [ ] New course/exam publication uploads to the private JSON bucket and performs an authenticated read-back size/SHA-256 verification before D1 points at the new immutable object. Workbook publication similarly verifies the private PDF copy before switching the D1 provider pointer. The retained R2 copy is not automatically deleted.
- [ ] Confirm the R2 bucket remains private: no public bucket, public custom domain, or direct browser credentials.
- [ ] Previous read-only inspection found the Boztik Deliver project is `ACTIVE_HEALTHY`, `premium-workbooks` exists as a private PDF-only bucket with a 50 MiB limit, and it had no Premium objects. The new `premium-course-content` bucket and Worker secrets still require separate configuration and readiness verification.
- [ ] The `premium-workbooks` bucket currently has no objects. The existing `deliveries` bucket has 145 objects; those are not Premium course assets.
- [ ] The manually gated Worker deployment workflow performs its own authenticated, read-only Supabase bucket-policy check using `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` stored as secrets in the GitHub `production` environment. The former `premium_storage_ready` checkbox is removed; missing credentials or a bucket-policy mismatch blocks deployment. The operator script remains available for standalone verification.
- [ ] The live Worker settings did not list `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, or `LEARNING_PREMIUM_ENABLED` bindings. Secret values were not read. The Premium Supabase Storage adapters and the Premium feature switch therefore still need deliberate configuration and verification.
- [ ] Current R2 inventory returned 88 objects, all under the existing `deliveries/` and `spotlight/` prefixes; none under `learning-premium/`. No Premium course, exam or workbook objects are published there yet.
- [ ] Verify the exact expected object keys, file sizes, SHA-256 hashes, MIME types and version metadata before upload.
- [ ] Verify publication metadata points to the exact approved course/exam/workbook digests.
- [ ] Verify only a learner with an active entitlement can request a workbook.
- [ ] Verify the generated PDF carries the verified learner display name and unique learner code, and that neither value is used as an access token.
- [ ] Verify short-lived authenticated download behaviour, revocation, retry/recovery, and that one learner cannot retrieve another learner's PDF.
- [ ] Confirm the master PDF is the approved final edition and not an earlier revision or alignment addendum.

### E. Production infrastructure and recovery

For the isolated non-production restore procedure and read-only target guard, follow [the Premium isolated D1 restore rehearsal](../deliver/worker-api/docs/premium-d1-isolated-restore-rehearsal.md). A green preflight does not mean a restore was performed; the destructive restore step requires separate explicit approval.

- [ ] Confirm the target Worker is `boztik-deliver-api`, the target D1 is `boztik-deliver`, and the existing private R2 bucket is `boztik-deliveries`.
- [ ] Confirm current production Worker variables and secrets are preserved. Never print, copy into Git, or send secret values in chat.
- [ ] Confirm the Worker config has `keep_vars = true`; review any proposed config diff before deployment.
- [ ] Export a fresh D1 SQL backup outside the Git repository. It must be less than 24 hours old and its SHA-256 must be recorded.
- [ ] Export a fresh production D1 backup at baseline `0053_learning_premium_storage_provider.sql` (less than 24 hours old) and run `node scripts/premium-d1-backup-rehearsal-0053.mjs <backup.sql>`. It must confirm exact ledger parity, SQLite/foreign-key integrity, preservation of existing rows/views/triggers/indexes, required Premium schema/indexes, and successful replay of only `0054`–`0056`.
- [ ] Run the offline Premium migration preflight and inspect its full migration manifest.
- [ ] Review the remote migration list with the guarded migration command. The review invocation must not apply anything.
- [ ] Stop if the live migration ledger differs from the reviewed baseline or if any unexpected migration is pending/applied. Never fake, delete or manually edit the migration ledger to force a release.
- [ ] Record a tested rollback/recovery plan for Worker version and database backup. D1 schema migrations are not assumed reversible merely because a Worker version can be rolled back.
- [ ] After the separately approved isolated restore and migration replay, run `npm run db:premium:isolated-restore-postflight` with the same raw baseline-0053 backup, isolated config, D1 UUID, account ID and backup SHA used for the rehearsal. The script replays migrations 0054–0056 in memory to derive expected counts, then compares the isolated D1 row counts using read-only queries. Retain the redacted `ISOLATED_RESTORE_VERIFIED` report; the script does not perform the restore.

### Explicit launch-approval gates

The aggregated endpoint now returns a separate `launchApproval` section. Its status is intentionally independent of the technical checkout preflight:

- `ready` at the top level means only that the current technical checks passed; it does not authorize publication, sale or production changes.
- `launchApproval.status` remains `blocked` until every required external gate has documented evidence and the appropriate owner/reviewer accepts it.
- The current register records qualified legal/privacy review, learner pilot, exact-version content-owner approval, isolated D1 restore rehearsal, incomplete PayPal Sandbox acceptance and explicit live-release approval as outstanding. Formal human accessibility review is owner-waived for this candidate; the PDF remains untagged and no screen-reader certification or full accessibility conformance is claimed.
- Independent cybersecurity SME review is recorded as `waived_by_owner`, not completed. No expert approval, accreditation or professional certification is claimed.
- The endpoint is read-only. It does not accept evidence uploads, change gate status, activate checkout or grant release authority.

The Sandbox record is deliberately partial: the owner confirmed one successful Sandbox purchase visible in Command Centre records. Other scenarios in the acceptance matrix are not inferred from that purchase.

### Aggregated Command Centre release-readiness preflight

The authenticated Command Centre now exposes a single read-only operator endpoint:

`GET /api/admin/learning/premium/release-readiness`

It aggregates the actual Premium D1 migration/schema inspection, the private workbook and course-content bucket policy checks, Premium PayPal/feature-switch configuration, and publication metadata for each configured Premium course. It identifies whether every required learner deliverable (course JSON, exam JSON and workbook PDF) is published with valid version/digest metadata, and whether the explicitly purchasable course is technically checkout-ready.

- `readiness.status = ready` means the inspected technical prerequisites passed at the time of the request; it is not permission to launch.
- `readiness.blockers` contains bounded blocker codes suitable for an operator checklist. Credential values, raw upstream errors, learner records and PayPal transaction identifiers are not returned.
- The endpoint performs read-only database queries and authenticated bucket-metadata GET requests. It does not apply migrations, write audit or payment records, publish or migrate content, grant access, change feature flags, or make PayPal API calls.
- The response explicitly keeps `livePaymentsAuthorised = false`. Live checkout still requires separate explicit owner approval and the remaining release gates below.
- This preflight does not replace the controlled Sandbox acceptance matrix, qualified legal/privacy review, learner pilot, exact-asset content-owner approval, backup/recovery rehearsal or production deployment review. Formal human accessibility review is owner-waived and is not represented as completed.

Run it before any proposed release activity and retain a redacted response tied to the exact Worker build. Re-run after any schema, configuration, storage policy or published-content change.

### Read-only Supabase bucket policy preflight

Before a production Worker deployment, verify both private Supabase bucket policies directly using the existing server-side credentials loaded from the approved operator secret manager. The script is read-only: it performs authenticated bucket-metadata GET requests only. It does not list objects, upload files, or change bucket settings.

From `deliver/worker-api`:

```powershell
$env:SUPABASE_URL = <securely-load-existing-project-url>
$env:SUPABASE_SERVICE_ROLE_KEY = <securely-load-existing-service-role-key>
node scripts/premium-supabase-bucket-preflight.mjs
Remove-Item Env:SUPABASE_URL
Remove-Item Env:SUPABASE_SERVICE_ROLE_KEY
```

It verifies that `premium-course-content` is private, JSON-only, and exactly 3 MiB, and that `premium-workbooks` is private, PDF-only, and allows at least 10 MiB. It prints only bounded status/failure codes, never the URL, key, or upstream response body. A successful check proves bucket policy only; it does not prove that approved course objects have been uploaded. Never paste credentials into chat, shell history, source files, or logs.

### Premium checkout recovery support rule

An ambiguous PayPal Orders v2 create response retains the original purchase row and idempotency key. The learner may retry that same checkout only inside a conservative 5.5-hour window; the retry reuses the same PayPal request ID and deterministic payload. PayPal documents a six-hour default retention period for Orders v2 create idempotency keys. After the safety window, Boztik must not send another create-order request for that purchase: leave it in manual review until a verified signed webhook links the order or an authorised operator resolves it. Never tell the learner to start a fresh checkout while the original purchase is unresolved.

## 3. Required offline checks

From `deliver/worker-api`, on the reviewed `main` commit:

```powershell
npm ci
npm run typecheck
npm test
npm run test:e2e
npm run learning:check
npm run db:premium:preflight
npm run test:premium-migration-guard
npm run test:premium-d1-backup-rehearsal
npm run test:learning-premium
npm run test:learning-premium-access
npm run test:learning-premium-preview
npm run test:learning-premium-exam
npm run test:learning-premium-exam-ui
npm run test:premium-workbook
npm run test:premium-storage-readiness
npm run test:premium-content-storage
npm run test:premium-database-readiness
npx wrangler deploy --dry-run
```

Run the repository's actual scripts only after confirming their names against the current `package.json`. A passing local suite or dry-run is not proof of production readiness.

The private content validator is separate and needs the secured authoring directory containing the exact files named by the validator:

```powershell
npx tsx scripts/premium-content-check.mts <private-authoring-directory> advanced-cybersecurity-ethical-hacking
```

Do not put private course content, learner data, backups, credentials or generated personalised PDFs into the Git repository.

## 4. Guarded production D1 migration procedure

This is a high-impact production operation. It must be performed by an authorised operator only after explicit approval for the migration step.

The repository guard is intentionally fail-closed:

1. Store a fresh SQL export outside the repository.
2. Run `node scripts/premium-d1-backup-rehearsal-0053.mjs <fresh-0053-backup.sql>` and retain the complete result securely.
3. Run `node scripts/premium-d1-migration-preflight.mjs --verify-backup <backup.sql>`.
4. Obtain and review the local migration digest with `npm run db:migrate:remote:digest`.
5. Set the guard's required local environment variables: `CLOUDFLARE_ACCOUNT_ID`, `BOZTIK_CONFIRM_CLOUDFLARE_ACCOUNT_ID`, `BOZTIK_CONFIRM_D1_DATABASE_ID`, `BOZTIK_PLAN_REVIEWED_DIGEST`, `BOZTIK_VERIFIED_BACKUP_PATH` and `BOZTIK_CONFIRM_BACKUP_SHA256`. Keep these in the operator's local session only; never commit or share them.
6. Run `npm run db:migrate:remote` with no extra arguments. This is the review-only invocation. Inspect the complete remote list and record the exact pending-list SHA-256 it prints.
7. Only after a separate explicit production migration approval, run a second invocation with all three exact confirmation arguments printed/required by the guard: `--confirm-database-id`, `--confirm-migration-digest` and `--confirm-pending-list-digest`. The values must match the same reviewed target, local migration files and current remote pending list.
8. Confirm the command reports success, then re-list migrations and run read-only schema checks. If the guard refuses, stop; do not bypass it.

The guard independently checks the Wrangler-authenticated account, live D1 database identity, current migration list, reviewed migration digest, backup age/hash and CI/automation environment. Never disable or weaken these checks.

## 5. Worker deployment and staged activation

Worker deployment is separate from Pages deployment and from D1 migration. The Worker CI workflow's Wrangler dry-run does not deploy production.

After content, payment, storage and migration gates are complete and separately approved:

1. Confirm the exact `main` commit to deploy and review `git status`, the diff and `wrangler.toml`.
2. Confirm `keep_vars = true` and all required existing secret bindings are present by name only. Do not rotate credentials as part of this release.
3. Use the manually gated `Deploy Cloudflare Worker` GitHub Actions workflow on `main`. It injects the exact checked-out Git SHA as `WORKER_BUILD_SHA` during dry-run and deployment; do not substitute a feature branch or an unreviewed local checkout.
4. The workflow must verify that `GET /api/health` reports the exact checked-out SHA after deployment. Record that SHA and the Cloudflare deployment/version, and confirm 100% traffic is on the intended version.
5. Verify health, public Learning config, Premium catalogue, admin publishing, private content retrieval, payment webhook and all existing Free Learning/Spotlight/Deliver routes.
6. Publish the approved private course/exam/workbook assets using the implementation's supported authenticated publication path. Do not use ad hoc public R2 URLs or direct browser uploads.
7. Verify published content digests and storage metadata match the signed-off source manifest.
8. Keep the public Premium availability flag disabled until every end-to-end test passes. Then request explicit approval to enable the first course for live purchase.
9. After activation, perform a controlled production smoke test without making an unauthorised real charge. Verify checkout creation and the live public catalogue; use sandbox for payment completion unless a live transaction is separately approved.
10. Monitor Worker errors, webhook reconciliation, enrolments, entitlement events, workbook delivery and support reports. Have a documented disable/rollback path.

Do not deploy a feature branch directly to production. The intended release source is reviewed `main`.

## 6. Final launch acceptance

Course 1 may be marked **LIVE** only when all of the following are true:

- The content owner has approved the exact content revision and legal/privacy review is complete. The owner-directed waiver of independent cybersecurity SME review is recorded and disclosed; no independent SME approval is claimed.
- The final exam and workbook match the same course revision.
- The learner journey passes from public preview → registration/verification → USD 5 checkout → verified webhook → entitlement → private course → assessment → certificate → personalised workbook.
- Access-control, duplicate payment, refund/reversal and cross-learner isolation tests pass.
- The production Worker version and D1 schema are confirmed to match the release.
- Private storage and workbook delivery are verified.
- Customer support, privacy notice, refund policy and non-accredited status are clear.
- The user has explicitly approved live course activation and live payment processing.

Until then, show the course as **Preview / Coming soon** or a clearly labelled non-production beta. Never silently convert a backend readiness failure into an apparently purchasable course.

## 7. Release evidence log

Record these values in the release issue/PR or an access-controlled operations record. Do not put secrets or learner personal data here.

| Evidence | Recorded value |
|---|---|
| Release date / operator | Pending |
| Git `main` commit | Pending |
| Course content revision + SHA-256 | Pending |
| Exam revision + SHA-256 | Pending |
| Workbook JSON revision + SHA-256 | Pending |
| Final PDF revision + SHA-256 | Pending |
| SME approval reference | Pending |
| Legal approval reference | Pending |
| Accessibility review reference | Pending |
| D1 backup timestamp + SHA-256 | Pending |
| Backup rehearsal result | Pending |
| Premium migration manifest digest | Pending |
| Reviewed remote pending-list digest | Pending |
| D1 migration result | Not performed |
| Worker deployment/version | Not performed |
| Private asset publication manifest (Supabase primary / R2 recovery) | Not performed |
| PayPal sandbox result | Pending |
| Live payment approval | Not granted |
| Course activation approval | Not granted |
| Final launch decision | NOT READY |
