-- Protected, versioned free-course exam banks.
-- Correct indexes and explanations stay in D1 and are never returned by learner APIs.
-- Import a complete immutable version first, verify its count and digest, then
-- switch the per-course active pointer. Never overwrite an existing version.

CREATE TABLE IF NOT EXISTS learning_exam_bank_versions (
  course_slug       TEXT NOT NULL,
  bank_version      TEXT NOT NULL CHECK (length(bank_version) = 64),
  schema_version    INTEGER NOT NULL CHECK (schema_version = 1),
  question_count    INTEGER NOT NULL CHECK (question_count BETWEEN 1 AND 1000),
  content_sha256    TEXT NOT NULL CHECK (length(content_sha256) = 64),
  imported_at       INTEGER NOT NULL,
  PRIMARY KEY (course_slug, bank_version)
);

CREATE TABLE IF NOT EXISTS learning_exam_bank_questions (
  course_slug          TEXT NOT NULL,
  bank_version         TEXT NOT NULL,
  question_id          TEXT NOT NULL,
  question_position    INTEGER NOT NULL CHECK (question_position BETWEEN 0 AND 999),
  module_id            TEXT NOT NULL CHECK (module_id GLOB 'm[0-9][0-9]'),
  kind                 TEXT NOT NULL CHECK (kind IN ('single', 'scenario', 'multi', 'truefalse')),
  prompt               TEXT NOT NULL CHECK (length(trim(prompt)) >= 12),
  options_json         TEXT NOT NULL CHECK (
    json_valid(options_json) AND
    json_type(options_json) = 'array' AND
    json_array_length(options_json) BETWEEN 2 AND 20
  ),
  correct_indexes_json TEXT NOT NULL CHECK (
    json_valid(correct_indexes_json) AND
    json_type(correct_indexes_json) = 'array' AND
    json_array_length(correct_indexes_json) >= 1
  ),
  explanation          TEXT NOT NULL CHECK (length(trim(explanation)) >= 20),
  PRIMARY KEY (course_slug, bank_version, question_id),
  UNIQUE (course_slug, bank_version, question_position),
  FOREIGN KEY (course_slug, bank_version)
    REFERENCES learning_exam_bank_versions(course_slug, bank_version)
);

CREATE INDEX IF NOT EXISTS idx_learning_exam_bank_questions_module
  ON learning_exam_bank_questions(course_slug, bank_version, module_id);

CREATE TABLE IF NOT EXISTS learning_exam_bank_active (
  course_slug   TEXT PRIMARY KEY,
  bank_version  TEXT NOT NULL,
  activated_at  INTEGER NOT NULL,
  FOREIGN KEY (course_slug, bank_version)
    REFERENCES learning_exam_bank_versions(course_slug, bank_version)
);

-- Imported versions are immutable. A new import creates a new version and the
-- active pointer is switched only after independent verification.
CREATE TRIGGER IF NOT EXISTS learning_exam_bank_versions_no_update
BEFORE UPDATE ON learning_exam_bank_versions
BEGIN
  SELECT RAISE(ABORT, 'exam bank versions are immutable');
END;

CREATE TRIGGER IF NOT EXISTS learning_exam_bank_versions_no_delete
BEFORE DELETE ON learning_exam_bank_versions
BEGIN
  SELECT RAISE(ABORT, 'exam bank versions are immutable');
END;

CREATE TRIGGER IF NOT EXISTS learning_exam_bank_questions_no_update
BEFORE UPDATE ON learning_exam_bank_questions
BEGIN
  SELECT RAISE(ABORT, 'exam bank questions are immutable');
END;

CREATE TRIGGER IF NOT EXISTS learning_exam_bank_questions_no_delete
BEFORE DELETE ON learning_exam_bank_questions
BEGIN
  SELECT RAISE(ABORT, 'exam bank questions are immutable');
END;
