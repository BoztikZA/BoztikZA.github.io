# Premium Course 1 v2.7.0 — learner pilot and assessment-quality protocol

**Protocol status:** PREPARED — pilot not yet conducted  
**Candidate:** Advanced Cybersecurity and Ethical Hacking  
**Course revision:** 2.2  
**Assessment version:** 2.7.0  
**Protocol applies only to the exact source and learner-artifact hashes recorded in [the authoritative release status](premium-course1-v2-7-release-status.md).

This protocol defines a small, formative learner pilot. It is not a substitute for independent cybersecurity SME review (waived by the owner), legal/privacy review, accessibility approval (human review waived by the owner), or content-owner approval. No learner participation, results, or approval is implied by preparing this document.

## 1. Objectives

Collect evidence on whether representative learners can:

1. Understand the course instructions, terminology, lesson explanations and practical activities without facilitator interpretation.
2. Navigate the course and workbook and understand the relationship between lessons, workbook tasks and the final assessment.
3. Complete the 30-question assessment within its configured 45-minute limit (verify the live candidate configuration before a pilot; stop if it differs from the source contract).
4. Interpret single-select, scenario and multi-select questions consistently with the instructions.
5. Understand result feedback, pass threshold and the stated limits of the certificate and course.
6. Identify confusing, ambiguous, misleading, technically inaccurate or potentially unsafe content.

The pilot is formative usability and instructional QA. A small convenience sample cannot establish psychometric validity, population-wide pass rates, professional competence, cybersecurity expertise or accreditation.

## 2. Candidate identity — mandatory preflight

Before recruiting or exposing any learner to the candidate, the coordinator must verify and record:

- Course JSON SHA-256: `cd5bf9ec28293452acd232079e23565b8af216a537a8933511217a5460c52432`
- Exam JSON SHA-256: `8c06f83cc6036b10a94b97a8ac3039892a043d3073b6ea053ae7a7dddbacb86d`
- Workbook JSON SHA-256: `8d4394b79cc90895a03abca7040775dc57b5715f6b5eb0926305126c2e8c1c8a`
- Assessment blueprint SHA-256: `248a8fcd025faabe523afc4b454653efcd51241037ec68d6bc7bdbcfdd60402a`
- Assessment manifest SHA-256: `7317399e5be3270670770500841c95fa24133109a6fc9c5fabb5a775306c5b5c`
- Learner PDF SHA-256: `0e98ff88777dc8ebba16c95a82db2bf31921ac02ac4773778e0223da28cffed3`
- Semantic HTML SHA-256: `57d6756f67d49b141d5c5f2b75eec112d8c6595754f423f0dbd975df54153617`

Also record the exact pilot delivery build/revision, delivery method, date, facilitator, and whether the learner used PDF or HTML. If any source, renderer, artifact, exam sampling, pass mark or runtime behavior differs, stop and create a new pilot identity; do not combine observations across versions without explicit version separation.

The candidate contract is four modules, ten lessons, four workbook chapters, 60 unique questions (15 per module), 30 questions per attempt and a 70% pass mark. The bank comprises 33 scenario, 23 single-select and 4 multi-select questions, with 14 mapped objectives. These are structural facts, not evidence of item quality.

## 3. Participants and consent

- Target 5–8 adult volunteer learners for a first formative round. Seek a mix of prior cybersecurity familiarity; record experience as broad self-described bands, not employer, job title or sensitive personal details.
- Do not recruit minors for this protocol.
- Participation is voluntary. Explain the purpose, activities, expected time, what data will be observed, who can access notes, retention/deletion arrangements, and that participation does not create a qualification, certificate entitlement or preferential support.
- Obtain affirmative consent before collecting any notes or assessment telemetry. A participant may stop or withdraw without penalty.
- Use participant codes (P01, P02, …). Do not put names, email addresses, payment details, IP addresses, real client information, credentials, vulnerability reports or identifiable workplace details in the pilot report.
- Do not reuse production learner records or grant production entitlements for the pilot. Use a designated non-production environment and synthetic accounts/data. Confirm its isolation before testing.
- If an appropriate privacy notice, consent process or safe non-production environment is not available, do not start the pilot.

## 4. Session procedure

Each session should take approximately 60–90 minutes, with breaks as needed.

1. **Orientation (5–10 min):** explain the pilot, consent, course scope, authorised-lab-only boundary, certificate limitations and how to report a concern. Do not teach answers or coach assessment choices.
2. **Unaided course use (20–30 min):** ask the participant to navigate the four modules and ten lessons, locate key instructions, and complete selected workbook activities. Ask them to think aloud where comfortable. Record points of hesitation and requests for clarification.
3. **Comprehension probes (10–15 min):** ask the learner to explain selected concepts in their own words and describe when an activity must not be performed without explicit authorisation. Do not disclose or solicit operational attack instructions against real systems.
4. **Assessment usability (up to 45 min):** only if the isolated test environment is confirmed and the exact assessment candidate is loaded. Let the participant work independently. Record start/end times, interruptions, technical faults and whether instructions or item wording caused confusion. Do not provide answers.
5. **Debrief (5–10 min):** ask which explanations, terms, examples, options or instructions were unclear; which distractors seemed plausible and why; whether feedback made sense; and what should be corrected before release.

Do not ask participants to scan, probe, exploit, access, or test any real network, website, device, account or third-party system. All practical activity remains limited to explicitly authorised, isolated training environments. The pilot is not a penetration test.

## 5. Evidence to collect

For each participant, record only the participant code, experience band, artifact/build identity and:

- Completion status by module/lesson/workbook activity.
- Time per section and total assessment time; distinguish active work from interruptions.
- Where the learner hesitated, re-read, asked for clarification or interpreted an instruction differently.
- Comprehension probe outcome: correct, partially correct, incorrect or not assessed, with a short anonymised note.
- Assessment item ID and response only where the pilot consent and data-minimisation plan permit it; never include the answer key in a public report.
- Item-level time where reliably available; missing or unreliable timing must be marked as such.
- Technical issues, navigation problems, save/resume behavior and perceived feedback clarity.
- Participant-reported confidence and perceived difficulty, clearly labelled as self-report.

Do not collect passwords, payment information, government identifiers, exact location, employer/customer names, production logs or unrelated personal data. Store the restricted raw notes securely with access limited to the pilot coordinator; publish only aggregated, de-identified findings. Set and follow a documented retention/deletion date before recruitment.

## 6. Assessment item analysis

The exam has 60 bank items and a 30-item attempt. The objective-aware sampler targets coverage across 14 objectives. Analyse the actual questions seen by participants, not merely the full bank.

For each item, where sample size permits, examine:

- **Difficulty (p-value):** proportion answering correctly. Treat extreme values as review signals, not automatic deletion; the small sample makes estimates unstable.
- **Discrimination:** compare performance by total score with the item included/excluded as appropriate. With a small sample, label this exploratory only; do not present it as validated psychometrics.
- **Distractor functioning:** whether incorrect options attract any learners, whether learners can explain why an option seemed plausible, and whether any distractor is implausible, overlapping or inadvertently correct.
- **Ambiguity and cueing:** multiple defensible answers, hidden assumptions, answer-length/grammar clues, negative phrasing, inconsistent terminology, and mismatch between lesson teaching and assessment wording.
- **Objective alignment:** whether the taught material prepares learners for the item and whether the item genuinely measures its mapped objective.
- **Multi-select scoring:** confirm that instructions explain whether all and only correct choices are required; inspect whether learners misunderstand partial-credit/no-partial-credit behavior.
- **Timing:** identify items that consume disproportionate time because of reading burden or unclear wording, separating that from legitimate reasoning time.

Report denominators for every percentage. If fewer than five responses exist for an item, show counts and qualitative observations rather than interpreting percentages. Do not set universal pass/fail item thresholds from this small pilot. Every suspected technical/security inaccuracy, unsafe instruction, materially ambiguous item, scoring defect or answer-key defect is a blocking issue regardless of frequency.

## 7. Review thresholds and decisions

Classify findings:

- **Blocker:** unsafe or unauthorised activity implication; technically incorrect security guidance; wrong answer key/scoring; material ambiguity; privacy/security issue; broken save/submit/grade behavior; missing or misleading certificate/qualification claim.
- **Major:** learners cannot complete a core task without help; a lesson does not teach an assessed concept; repeated misunderstanding of an instruction; assessment timing is routinely infeasible for reasons unrelated to learner preparation; objective coverage or sampling is materially misleading.
- **Moderate:** isolated wording, navigation, formatting or feedback issue that does not change the meaning or result.
- **Minor:** cosmetic issue with no material effect.

Decision after each round:

- **STOP:** any blocker is found. Preserve evidence safely, suspend affected pilot activity and resolve before continuing.
- **REVISE AND RETEST:** major findings, repeated moderate findings, or a source/runtime change. Version the affected source and repeat the relevant pilot tasks on the new exact hashes.
- **FORMATIVE ROUND COMPLETE:** no unresolved blockers or major findings; remaining moderate/minor findings have an owner and disposition. This means only that the formative pilot round is documented. It does not equal legal, SME, accessibility, psychometric or release approval.

A source, exam, scoring, sampler, renderer or learner artifact change invalidates the corresponding evidence for the changed version. Re-run relevant checks and record a new version identity.

## 8. Pilot report template

The coordinator must complete and attach a report containing:

- Protocol version and date; coordinator; non-production environment identifier (no secrets).
- Exact source, PDF/HTML, renderer and delivery build hashes.
- Number recruited, number consented, number completing, and reasons for withdrawal where voluntarily provided.
- Participant experience bands and delivery format counts; no identifying details.
- Session completion and timing summary with denominators and missing-data notes.
- Comprehension findings by module/objective.
- Item-level counts and qualitative notes, with small-cell suppression where identification is possible.
- Distractor and ambiguity findings; technical and scoring observations.
- Blocker/major/moderate/minor issue register with item/lesson reference, evidence, severity, owner, proposed correction and retest status.
- Decision: STOP, REVISE AND RETEST, or FORMATIVE ROUND COMPLETE.
- Explicit limitations: convenience sample, small N, exploratory item statistics, no psychometric validation, no independent cybersecurity SME review, and owner-waived human accessibility review.

The report must not include answer keys, sensitive learner data, exploitable target details or identifiable participant quotations without separate explicit permission.

## 9. Completion checklist

- [ ] Exact candidate hashes and non-production environment verified.
- [ ] Consent, privacy notice, access controls and retention/deletion plan approved.
- [ ] Adult volunteers recruited and consent recorded.
- [ ] Sessions conducted without coaching or real-target activity.
- [ ] Findings analysed with denominators and small-sample limitations.
- [ ] All blockers resolved and retested on exact revised hashes.
- [ ] Major findings resolved or explicitly kept as a release blocker.
- [ ] De-identified report reviewed and attached to the release record.
- [ ] Content owner reviews pilot findings and separately approves or rejects the exact candidate.

**Current state:** all checklist items are unchecked. The protocol is prepared; no pilot has been conducted and no learner evidence exists.
