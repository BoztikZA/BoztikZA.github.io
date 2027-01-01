# Premium Course 1 — legal and privacy review pack

**Status: PREPARED FOR QUALIFIED REVIEW — NOT LEGAL APPROVAL**  
**Candidate:** Advanced Cybersecurity and Ethical Hacking, course revision 2.2 / assessment v2.7.0  
**Prepared:** 2026-12-31  
**Release status:** Internal review candidate only. No sale, publication, production activation or live payment is authorised.

## Purpose and limits

This pack organises the current public disclosures and implementation design for a qualified reviewer. It is not legal advice, a compliance certification, a privacy impact assessment signed by a competent reviewer, or a finding that Boztik complies with any particular law. The reviewer must determine the applicable jurisdictions, legal bases, consumer rights, required notices and enforceability of the proposed terms.

No personal data, payment data, credentials or production records are reproduced here.

## Findings from the current public disclosures

### 1. Site-wide Terms do not yet describe Premium course purchases

The current `terms.html` section 6 describes optional Learning Hub contributions and commissioned photo-editing payments. It does not expressly describe a paid Premium course, its USD 5 one-time price, lifetime course access, digital content delivery, entitlement activation, course-specific support, refunds, reversals or failed/delayed payment handling.

**Reviewer decision required:** approve course-specific purchase terms and how they interact with mandatory consumer rights. Do not simply extend the commissioned-photo-editing “work has begun” wording to digital course access.

### 2. Learning Privacy Notice does not yet describe Premium purchase processing

The current `learning/privacy/index.html` lists optional contributions and PayPal order references, but does not expressly describe Premium course purchases or distinguish their records from contributions.

The site-wide `privacy.html` links to the Learning Privacy Notice for private sessions, assessments, reviews, certificates and optional contributions. It does not currently explain Premium purchase processing in a dedicated section.

**Reviewer decision required:** confirm and disclose the personal data processed for a Premium purchase, its purpose, access controls, recipients/processors, cross-border processing, retention, deletion exceptions and data-subject request route.

### 3. Technical design facts to validate against the live implementation

The Premium architecture and payment code are designed around:
- A learner session and course-specific purchase record.
- A unique Boztik payment reference and PayPal order/capture identifiers.
- Server-side USD catalogue pricing and server-side PayPal order verification.
- A verified webhook / server verification flow before entitlement activation.
- Duplicate webhook idempotency and audit events.
- Full refunds or payment reversals revoking the entitlement; partial refunds being recorded for manual review rather than silently treated as a full refund.
- Minimal purchase/financial records being retained when a learner session is deleted, with the learner link nulled (this is stated in the architecture design and must be checked against the current implementation and applicable record-keeping duties).
- Payer/card details and raw PayPal payloads not being stored or exposed in administrator lists, as described by the Premium admin implementation.
- Premium course content and workbooks delivered through authenticated Worker routes and private storage; current release runbook describes Supabase as the intended primary store with R2 compatibility/recovery. Older architecture documentation describes R2 as primary and is stale in that respect.

These are implementation/design statements, not proof of current production configuration or deployed behaviour. Production Premium is not enabled and no production Premium purchase records were observed in the earlier read-only inspection. Reconfirm code paths and current configuration before relying on these statements.

## Required reviewer checklist

### A. Applicable law and seller identity
- Identify the contracting seller/operator, business address/contact details to be disclosed, governing law and target markets.
- Determine which consumer-protection, electronic-commerce, privacy, tax and digital-content rules apply to each target market.
- Review whether any cooling-off, cancellation, refund, conformity, accessibility or pre-contract information rights apply to instant digital access, and what valid consent/acknowledgement is required.
- Review age/minor eligibility and whether parental consent or age restrictions are needed.

### B. Before-purchase information and contract
- Confirm the product identity, course scope, USD 5 total price, currency conversion/bank fees caveat, one-time nature of payment and lifetime-access meaning.
- Define when access starts, what “lifetime” means operationally, service availability limits and what happens if Boztik discontinues the course or platform.
- Explain the course is self-guided and non-accredited; certificates record completion/achievement and are not professional certification, accreditation or proof of penetration-testing competence.
- State technical requirements, support route, expected fulfilment and payment failure/recovery process.
- Confirm the learner must receive durable confirmation of the order and applicable terms.

### C. Refunds, cancellations and payment disputes
- Specify the request route and process for cancellation, refunds, duplicate charges, failed fulfilment, partial refunds, full refunds, reversals and chargebacks.
- Ensure policy language does not purport to remove mandatory statutory rights.
- Explain that a verified full refund/reversal revokes Premium entitlement, while partial refunds require manual assessment (subject to legal review).
- Confirm how a learner is informed of access changes and how payment disputes are handled.

### D. Privacy and data lifecycle
- Map each field collected at enrolment, checkout, PayPal return, webhook, reconciliation, entitlement, assessment, certificate, workbook delivery, support and administrator audit.
- Identify controller/operator roles and each processor/subprocessor, including Cloudflare, PayPal, Supabase (if used), email delivery and analytics where applicable.
- Identify hosting/processing locations and any cross-border transfer mechanism or notice required.
- Document purpose and lawful basis for each processing activity; separate service delivery, fraud/security, statutory accounting, support and optional marketing.
- Specify retention periods for learner sessions, purchase/financial records, PayPal identifiers, webhook events, audit records, assessment attempts, certificates, support messages and backups.
- Explain deletion limits where minimal transaction records must be retained, and distinguish deletion from pseudonymisation/anonymisation.
- Confirm access, correction, deletion, objection and complaint routes and response handling.
- Confirm no card data or PayPal payer details are retained by Boztik if that remains true in the implementation; do not imply PayPal itself does not process them.

### E. Security and incident handling
- Review least-privilege administrator access, audit trails, secret handling, payment webhook verification, retention/deletion controls and private asset delivery.
- Confirm breach detection, internal escalation, processor notification and any regulator/data-subject notification timelines.
- Confirm backups and recovery copies are included in the retention/deletion model.

## Evidence to attach during qualified review

- Current `terms.html`, `privacy.html` and `learning/privacy/index.html` revisions.
- Current Premium payment, purchase, entitlement, webhook, refund/reversal, learner deletion and audit implementation files.
- Current migration definitions for Premium purchase/event/entitlement tables.
- Current processor/subprocessor inventory and hosting-region evidence.
- Approved retention schedule and operational deletion/backup evidence.
- Exact candidate source and learner-artifact hashes from [the v2.7.0 release status](premium-course1-v2-7-release-status.md).

Do not attach secrets, raw PayPal payloads, full payment identifiers, learner records or database exports to a public PR.

## Decision record — reviewer to complete

| Decision | Reviewer outcome / reference |
|---|---|
| Applicable jurisdictions and governing law | Pending |
| Seller identity and required disclosures | Pending |
| Digital-content cancellation/refund wording | Pending |
| Privacy purposes and lawful bases | Pending |
| Processor/subprocessor and transfer review | Pending |
| Retention and deletion schedule | Pending |
| Security and breach-response review | Pending |
| Approved terms/privacy revision and date | Pending |
| Reviewer name, qualification and sign-off reference | Pending |

**Release control:** this gate remains `pending` until a qualified reviewer provides a documented outcome tied to the final terms/privacy revisions and the exact Course 1 candidate. This pack alone does not satisfy the gate.
