# Protected exam-bank storage

## Security boundary

The nine free-course exam banks contain correct option indexes and explanations. These fields must never be delivered to a browser. The private assessment-source repository is the authoring source; D1 is the runtime source used by the Worker. The public website repository must not contain copies of the full answer-bearing banks. The source-removal release deletes the bundled TypeScript copies and makes D1 mandatory.

## Storage model

Migration `0043_learning_exam_bank_storage.sql` creates:

- `learning_exam_bank_versions`: immutable metadata for each imported course/version, including question count and a SHA-256 content digest.
- `learning_exam_bank_questions`: private question rows, including options, correct indexes and explanations.
- `learning_exam_bank_active`: one mutable pointer per course to the active immutable version.

Importers must insert a complete version and all its questions, independently verify counts and digest, then update the active pointer. A failed or partial import must never activate. New releases create new versions; historical versions are not edited in place.

## Runtime requirements

- Resolve the active version by exact course slug. This source-removal release requires D1 for every attempt; do not deploy it until the private import has been reconciled and the cutover is approved.
- Load only that version's questions.
- Verify the loaded row count matches version metadata before starting or grading an attempt.
- Fail closed if there is no active version, the count differs, JSON is malformed, or any answer index is outside the option array.
- Keep answer keys and explanations out of every learner-facing response and logs.
- Preserve attempt question IDs and option-order mappings so an in-progress attempt is graded against the exact bank version used at start. Migration `0044_learning_attempt_bank_version.sql` pins the selected immutable version on each new attempt. The initial importer pins existing in-progress attempts only when every question ID reconciles; any remaining NULL-version attempts must be reconciled or allowed to expire before this source-removal release. The runtime fails closed if a legacy attempt cannot be matched to the active D1 bank.
- Never add a public endpoint for full bank retrieval.

## Release sequence

1. Review and merge the private source PR.
2. Review and merge the schema/runtime PRs in dependency order.
3. Generate a private import artifact from a clean checkout at an explicitly reviewed private commit.
4. Test the artifact against local D1 and reconcile every course count and digest.
5. Obtain separate approval before applying the migration or importing production data.
6. Deploy the Worker only after the active data release and runtime compatibility have been verified.
7. Before source removal, verify zero in-progress attempts remain with a NULL `bank_version`; reconcile or expire any exceptions.
8. Merge and deploy the D1-only Worker/source-removal release only after the active data release and compatibility checks are verified.

No production migration or import is performed by this PR.
