# Advanced Cybersecurity & Ethical Hacking — assessment blueprint

**Authoritative assessment mapping: Revision 2.1**  
**Status:** Editorial and structural reference; independent review and runtime validation remain outstanding.  
**Source artifact SHA-256:** `a4e48061d1baa1070e0c92899169c337e1f7b59af5608590e201b5d5b7235a87`

This repository copy preserves the Revision 2.1 assessment blueprint from the reviewed Course 1 source package. It is the current question-to-lesson mapping reference for the 52-item exam bank. The older `COURSE_ASSESSMENT_ALIGNMENT.md` Revision 1.7 document maps only 48 questions and is superseded for release planning; do not use it as the current assessment map.

The blueprint is not, by itself, proof that the source exam JSON, runtime exam behaviour, answer keys, or learner outcomes have been independently validated. Reconcile the exact source JSON and its SHA-256 against the release manifest before publication.

## Assessment design

- Question bank: 52 items; 13 per module.
- Questions per attempt: 30; pass mark: 70%.
- All existing question IDs are retained. No new questions were added merely to inflate the bank.
- All 52 items were reviewed for key defensibility, distractor plausibility, explanation quality and alignment to taught material.
- Four multi-select questions remain; runtime must use exact-set scoring unless a documented alternative is intentionally designed.
- Static single-answer key positions have been balanced across the four option positions to reduce positional cueing; runtime option shuffling must still be verified.

## Question-to-lesson alignment

| ID | Module | Lesson | Primary skill |
|---|---|---|---|
| q01 | m01 | m01-l01 | authority, legal boundaries, scope and escalation |
| q02 | m01 | m01-l01 | authority, legal boundaries, scope and escalation |
| q03 | m01 | m01-l01 | authority, legal boundaries, scope and escalation |
| q04 | m01 | m01-l01 | authority, legal boundaries, scope and escalation |
| q05 | m01 | m01-l01 | authority, legal boundaries, scope and escalation |
| q06 | m01 | m01-l03 | lab isolation, safe configuration and recovery |
| q07 | m01 | m01-l03 | lab isolation, safe configuration and recovery |
| q08 | m01 | m01-l02 | assessment phases, validation, evidence discipline and reproducibility |
| q09 | m01 | m01-l02 | assessment phases, validation, evidence discipline and reproducibility |
| q10 | m01 | m01-l02 | assessment phases, validation, evidence discipline and reproducibility |
| q11 | m01 | m01-l02 | assessment phases, validation, evidence discipline and reproducibility |
| q12 | m01 | m01-l01 | authority, legal boundaries, scope and escalation |
| q13 | m02 | m02-l01 | network reachability, DNS and service-state interpretation |
| q14 | m02 | m02-l01 | network reachability, DNS and service-state interpretation |
| q15 | m02 | m02-l01 | network reachability, DNS and service-state interpretation |
| q16 | m02 | m02-l01 | network reachability, DNS and service-state interpretation |
| q17 | m02 | m02-l02 | bounded discovery, scan interpretation and safe validation |
| q18 | m02 | m02-l02 | bounded discovery, scan interpretation and safe validation |
| q19 | m02 | m02-l03 | asset inventory, ownership, exposure and attack-surface prioritisation |
| q20 | m02 | m02-l03 | asset inventory, ownership, exposure and attack-surface prioritisation |
| q21 | m02 | m02-l03 | asset inventory, ownership, exposure and attack-surface prioritisation |
| q22 | m02 | m02-l02 | bounded discovery, scan interpretation and safe validation |
| q23 | m02 | m02-l02 | bounded discovery, scan interpretation and safe validation |
| q24 | m02 | m02-l02 | bounded discovery, scan interpretation and safe validation |
| q25 | m03 | m03-l01 | OWASP risk taxonomy and application-specific test planning |
| q26 | m03 | m03-l01 | OWASP risk taxonomy and application-specific test planning |
| q27 | m03 | m03-l01 | OWASP risk taxonomy and application-specific test planning |
| q28 | m03 | m03-l01 | OWASP risk taxonomy and application-specific test planning |
| q29 | m03 | m03-l02 | object/function authorisation, session lifecycle and API access boundaries |
| q30 | m03 | m03-l02 | object/function authorisation, session lifecycle and API access boundaries |
| q31 | m03 | m03-l02 | object/function authorisation, session lifecycle and API access boundaries |
| q32 | m03 | m03-l02 | object/function authorisation, session lifecycle and API access boundaries |
| q33 | m03 | m03-l02 | object/function authorisation, session lifecycle and API access boundaries |
| q34 | m03 | m03-l02 | object/function authorisation, session lifecycle and API access boundaries |
| q35 | m03 | m03-l02 | object/function authorisation, session lifecycle and API access boundaries |
| q36 | m03 | m03-l02 | object/function authorisation, session lifecycle and API access boundaries |
| q37 | m04 | m04-l01 | finding quality, reproduction, limitations and remediation |
| q38 | m04 | m04-l01 | finding quality, reproduction, limitations and remediation |
| q39 | m04 | m04-l02 | CVSS v4.0, business priority, defensive telemetry and engagement close-out |
| q40 | m04 | m04-l02 | CVSS v4.0, business priority, defensive telemetry and engagement close-out |
| q41 | m04 | m04-l02 | CVSS v4.0, business priority, defensive telemetry and engagement close-out |
| q42 | m04 | m04-l02 | CVSS v4.0, business priority, defensive telemetry and engagement close-out |
| q43 | m04 | m04-l02 | CVSS v4.0, business priority, defensive telemetry and engagement close-out |
| q44 | m04 | m04-l01 | finding quality, reproduction, limitations and remediation |
| q45 | m04 | m04-l02 | CVSS v4.0, business priority, defensive telemetry and engagement close-out |
| q46 | m04 | m04-l02 | CVSS v4.0, business priority, defensive telemetry and engagement close-out |
| q47 | m04 | m04-l02 | CVSS v4.0, business priority, defensive telemetry and engagement close-out |
| q48 | m04 | m04-l01 | finding quality, reproduction, limitations and remediation |
| q49 | m01 | m01-l01 | authority, legal boundaries, scope and escalation |
| q50 | m02 | m02-l03 | asset inventory, ownership, exposure and attack-surface prioritisation |
| q51 | m03 | m03-l02 | object/function authorisation, session lifecycle and API access boundaries |
| q52 | m04 | m04-l02 | CVSS v4.0, business priority, defensive telemetry and engagement close-out |

## Review findings and changes recorded in Revision 2.1

- Reworked weak distractors in q05, q08, q13, q16, q17, q19, q20, q24, q26, q30, q32, q34, q39, q40, q42, q44, q48 and q52.
- Reframed q20 so an uncertain DNS asset is not automatically labelled high risk from a hostname alone; ownership and destination must be verified before active interaction.
- Clarified that a filtered port is indeterminate from the current scan vantage point, not proof of security or closure.
- Improved cookie-attribute item q30: Path is not presented as a robust same-host isolation boundary.
- Improved CVSS item wording to require the CVSS v4.0 nomenclature and full vector, and to separate technical severity from organisational remediation priority.
- Balanced static answer positions across single-answer items; multi-select answer sets were not changed.

## Release checks still required

1. Verify the actual exam runtime’s option shuffling, module-stratified sampling, timer, retries, exact-set multi-select grading and duplicate-submission protection.
2. Pilot with representative learners and analyse item difficulty, discrimination and distractor selection. A content review does not establish psychometric validity.
3. Obtain independent cybersecurity SME review of every lesson and answer key.
4. Complete accessibility and learner usability review.
5. Keep the course described as non-accredited education unless a recognised accrediting body confirms otherwise.
