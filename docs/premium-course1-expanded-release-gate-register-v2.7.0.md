# Premium Course 1 v2.7.0 — expanded release-gate register

**Status: INTERNAL REVIEW CANDIDATE — NOT APPROVED FOR SALE OR PUBLICATION**  
**Candidate:** Advanced Cybersecurity and Ethical Hacking, course revision 2.2 / assessment v2.7.0  
**Register owner:** Boztik content owner  
**Last structured expansion:** 2026-12-31

## Purpose and control model

This register expands release control beyond content, pilot, legal, payment and deployment checks. It is the authoritative checklist for deciding whether this exact candidate may progress. Each gate must have an evidence reference, named accountable owner, date, exact version/build identity, outcome and any exception. “Prepared”, “implemented”, “automated check passed”, “owner-waived”, “pending external review” and “approved” are different states and must never be conflated.

A gate is **PASS** only when its stated evidence exists and is reviewed. A missing artifact, unknown environment, stale hash, unverified production assumption or undocumented decision is **PENDING**, not PASS. A material failure is **BLOCKED**. A waiver is recorded only where expressly authorized and does not satisfy an unrelated gate.

No item in this register authorizes production deployment, database migration, storage upload, publication, payment activation, learner entitlement changes, live charges or destructive recovery actions. Those operations require a separate, explicit, operation-specific approval after preflight.

## Gate register

| ID | Gate | Minimum evidence required | Current disposition |
|---|---|---|---|
| G01 | Candidate identity and provenance | Exact source, manifest, blueprint, exam, workbook, renderer, PDF, HTML and delivery-build hashes; immutable artifact receipt; reproducible build record; chain of custody | Exact course/exam/workbook/blueprint/manifest and PDF/HTML hashes plus renderer/workflow/artifact provenance recorded; refresh on any change |
| G02 | Scope, learning outcomes and instructional design | Outcome-to-module/lesson/activity/assessment traceability; prerequisites; workload; sequencing; terminology consistency; learning-objective coverage; gaps and duplication review | **PASS — internal documentary gate only.** Owner-approved level/workload are consistent in private source, workbook and public catalogue; exact source hashes and regenerated PDF/HTML are pinned. No learner-comprehension or psychometric claim. See [G02 review](premium-course1-g02-instructional-design-review-v2.7.0.md) |
| G03 | Technical accuracy and safe cybersecurity boundaries | Every technical claim, command, configuration and lab instruction checked against authoritative references; authorization-only language; no real-target activity; safe synthetic lab design; dated source references | Independent cybersecurity SME review waived by owner; waiver is not expert approval; other internal safety checks remain required |
| G04 | Assessment construction and scoring | Blueprint alignment; item bank integrity; answer-key verification; distractor review; multi-select rules; sampler coverage; pass threshold rationale; timing; retake behavior; score calculation; result feedback; regression fixtures | Structural checks exist; item-quality evidence pending learner pilot and internal review |
| G05 | Workbook and learner-material quality | PDF/HTML parity; all links; code/command formatting; page breaks; tables; diagrams; copy/paste integrity; print layout; spelling; glossary; references; version labels; final artifact visual inspection | 47-page A4 PDF and HTML render validated; contact-sheet and representative-page visual review completed; HTML anchor/fragment structure checked. PDF references are plain text (no clickable annotations); external destination and full parity checks remain open |
| G06 | Accessibility and inclusive usability | PDF tagging/reading order; semantic HTML; keyboard and focus; contrast; zoom/reflow; captions/alt text; forms/errors; assistive-technology testing; accommodation route | Human review explicitly waived by owner for this candidate; PDF untagged; HTML automated structural/keyboard checks only; not an accessibility approval or conformance claim |
| G07 | Learner pilot and usability | Approved notice/consent; adult volunteer cohort; isolated test delivery; task observations; comprehension; timing; item/distractor analysis; issue log; anonymised report; retests | Pilot protocol updated to exact current hashes and 90-minute runtime limit; no pilot conducted and no learner evidence exists. The protocol's initial 60–150-minute session is not a full-course workload validation |
| G08 | Legal, consumer and seller disclosures | Qualified review of seller identity, target jurisdictions, pre-contract information, digital-content rights, cancellation/refund wording, lifetime-access definition, taxes/currency, certificate claims and approved public terms | Review pack prepared; qualified review and approved policy revisions pending |
| G09 | Privacy and data protection | Data inventory and flow map; purposes/legal bases; controller/processor roles; notices; consent where required; minimisation; retention/deletion schedule; rights requests; cross-border transfers; backup treatment; qualified review | Review pack prepared; qualified privacy review and policy revisions pending |
| G10 | Application security and threat model | Threat model covering learner sessions, authentication, authorization, IDOR, CSRF, XSS, injection, rate limits, abuse, secrets, admin roles, file delivery, webhook trust, logging and dependency/supply-chain risk; remediation evidence | **IN REVIEW — internal static threat model recorded in the private assessment repository** (`docs/premium-course1-security-threat-model-v2.7.0.md`, merge commit `c03de1919cf0448731ec0b3d9ad600c5058b2663`). This is not a penetration test or independent sign-off; exact production-build reconciliation, log-redaction review and negative-path evidence remain pending. |
| G11 | Identity, authorization and entitlement integrity | Learner isolation; course-level entitlements; server-side authorization on every protected route; no client-trusted price/role/status; session expiry/revocation; account recovery; admin least privilege; duplicate/replay resistance | Prior controls/tests exist; exact release-build evidence and negative-path verification pending |
| G12 | Payment and financial integrity | Real PayPal Sandbox evidence for purchase, wrong amount/currency, invalid signature, duplicate/replay, delayed webhook, failed fulfilment, cancellation, full/partial refund, reversal, chargeback handling and reconciliation; no live transactions | Owner-confirmed Sandbox happy path only; remaining real Sandbox scenarios and evidence pending |
| G13 | Content delivery and storage security | Private object access; signed/authenticated delivery; path traversal prevention; MIME/type validation; size/count caps; no public bucket exposure; upload integrity; cache controls; backup copy consistency; access-denied tests | Private Supabase buckets exist and are correctly private (JSON 3 MiB / PDF 50 MiB) but are empty; R2 `learning-premium/` recovery prefix is also empty and D1 Premium content inventory is empty. No production Premium asset is published. Exact release-build authenticated delivery verification and asset publication remain pending |
| G14 | Data integrity, migrations and recovery | Migration ordering/idempotency; schema compatibility; backup freshness/integrity; isolated restore rehearsal; post-restore verifier; rollback/forward-fix plan; RPO/RTO; recovery ownership; no production restore without separate approval | **PARTIAL — isolated restore rehearsal completed and independently reconciled; operational recovery planning remains open.** Verified backup dated 2026-12-30 (SHA-256 recorded in [G14 evidence](premium-course1-g14-isolated-restore-evidence-2026-12-31.md)); imported only into isolated D1 `boztik-deliver-recovery-20261231` and migrations 0054–0056 applied. Postflight returned `ISOLATED_RESTORE_VERIFIED`; remote `quick_check` passed, foreign-key violations were zero, required schema/index checks passed, and aggregate counts matched. Exported snapshot passed local full `integrity_check`; all 78 data tables matched source and original 55 migration-ledger entries remained in order, with 0054–0056 appended. PR #665 merged the ledger-order fix. **Still pending:** documented RPO/RTO, named recovery owner, operational rollback/forward-fix runbook and a separately evidenced Worker recovery exercise. Remote D1 query API denies `PRAGMA integrity_check`; full check was performed on exported local snapshot, not remotely. Production D1, Worker deployment, Premium publication and live payments were not changed. No production recovery or migration is authorized |
| G15 | Runtime, configuration and environment separation | Exact Pages/Worker revisions; production vs sandbox isolation; secrets/bindings; feature flags; origin/CORS; cookie/session settings; webhook environment; catalogue config; cron; environment drift; no accidental live mode | Read-only production check confirms LEARNING_PREMIUM_ENABLED is absent; PAYPAL_ENV secret value not visible; Premium remains disabled. The production Worker is version 122 (created 2026-12-29), predating current checkout-recovery code from 2026-12-30. Contributions are enabled, so the shared PayPal environment must be confirmed before any payment test. Production Worker version/config reconciliation and sandbox/live separation evidence remain pending |
| G16 | Functional, integration and regression QA | End-to-end learner journey; enrolment; lesson progress; workbook access; exam start/submit/grade; save/resume; retakes; certificate issue/verify; expiry/revocation; deletion; admin workflows; negative and failure paths | Automated tests exist for portions; full exact-build matrix pending |
| G17 | Browser, device, performance and resilience | Supported browser/device matrix; mobile layout; slow network; interrupted sessions; concurrency; load and rate behavior; timeouts/retries; dependency failure; graceful degradation; accessibility-related usability limitations documented | Pending |
| G18 | Observability, audit and incident response | Security/business event coverage; actionable alerts; log redaction; correlation IDs; admin audit; monitoring ownership; incident severity/runbooks; breach escalation; restore escalation; retention and access controls | Worker observability/log persistence enabled; traces disabled and query-string redaction disabled. Alert coverage, log sensitivity review, monitoring owner and incident runbook sign-off pending |
| G19 | Support, learner communication and service operations | Published support route; response ownership; FAQs; payment/access troubleshooting; refund/dispute escalation; accessibility accommodation contact; complaints; course corrections; outage notices; certificate verification support | Pending |
| G20 | Marketing, catalogue and claims consistency | Course title/scope/price/currency; free vs Premium distinction; non-accredited status; certificate limitations; no implied certification or job/competence guarantee; no unreviewed claims; SEO/social copy matches delivered product | Pending final copy-to-product review |
| G21 | Analytics and learner-data boundaries | Events and metrics documented; no sensitive assessment answers or personal data in analytics; consent/preferences where required; retention; opt-out; test vs production separation; dashboard access | Pending |
| G22 | Change management and release traceability | Change freeze; release notes; source-to-artifact mapping; approvals; dependency lock; CI results; signed/tagged release identity; rollback decision tree; post-release verification plan | Partial provenance exists; complete release dossier pending |
| G23 | Content-owner acceptance | Owner reviews exact source and learner artifact hashes, pilot report, known limitations, policy decisions, issue disposition and product claims; explicit dated approve/reject decision | Pending; no approval inferred from prior merge instructions |
| G24 | Launch go/no-go and production authorization | All non-waived gates PASS; waivers explicitly listed; unresolved risks accepted in writing; exact production plan, target resources, operator, time window, rollback, monitoring and operation-specific owner approval | NOT AUTHORIZED |
| G25 | Post-launch monitoring and rollback window | Defined hypercare period; synthetic purchase/learner checks; error/payment/entitlement monitoring; support coverage; rollback triggers; incident comms; daily reconciliation; exit criteria | Pending; only applicable after separately approved launch |

## Mandatory evidence record

For every gate, maintain:
- Gate ID and exact candidate version/build hashes.
- Status: `pending`, `in_review`, `pass`, `blocked`, or `waived_by_owner`.
- Evidence links/paths and the exact revision they support.
- Accountable reviewer/owner, review date and decision.
- Findings, severity, remediation PR/commit, retest result and residual risk.
- Expiry/revalidation trigger (for example, source change, deployment, policy change, new processor, migration or payment-flow change).

Do not mark a gate PASS solely because a document or checklist exists. Evidence must be completed, reviewed and tied to the exact candidate.

## Cross-gate stop conditions

Stop progression and reopen affected gates if:
- Any source, assessment, renderer, artifact, runtime, configuration or delivery build changes.
- A security, privacy, legal, safety, scoring, answer-key, payment or entitlement defect is found.
- A learner can access another learner's data or paid content without a valid entitlement.
- A refund/reversal fails to produce the intended access state.
- The actual production or sandbox environment differs from the recorded target.
- A backup cannot be restored and independently verified.
- Public marketing, terms, privacy notices, catalogue or certificate wording diverges from the delivered product.
- A reviewer discovers that prior evidence was simulated, stale, incomplete or collected against a different version.

## Explicit waivers and non-waivers

- **Cybersecurity SME:** owner waived independent SME review for this candidate. This is not expert approval, technical validation, professional certification or accreditation. Internal accuracy/safety checks and all other gates remain applicable.
- **Human accessibility review:** owner waived the formal human review for this candidate. The PDF remains untagged and HTML has automated structural/keyboard checks only. This is not accessibility approval or conformance. Learner-facing limitations must remain clear.
- No other gate is waived by implication. In particular, legal/privacy review, learner pilot, production security, payment acceptance, recovery rehearsal, content-owner acceptance and launch authorization remain open.

## Current decision

**NO-GO — internal review candidate only.** The expanded register is a control framework, not evidence that its gates have passed. Do not sell, publish, enable live checkout, grant production entitlements or deploy production changes on the strength of this register.
