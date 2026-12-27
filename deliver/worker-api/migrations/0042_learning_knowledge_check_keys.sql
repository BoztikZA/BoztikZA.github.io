-- Private, versioned answer keys for formative free-course knowledge checks.
-- The browser never reads this table. The active release pointer is switched only
-- after the importer has loaded and counted the complete nine-course release.

CREATE TABLE IF NOT EXISTS learning_knowledge_check_keys (
  release_id           TEXT NOT NULL,
  course_slug          TEXT NOT NULL,
  lesson_id            TEXT NOT NULL,
  check_id             TEXT NOT NULL,
  kind                 TEXT NOT NULL CHECK (kind IN ('single', 'multi', 'truefalse')),
  options_count        INTEGER NOT NULL CHECK (options_count BETWEEN 2 AND 20),
  correct_indexes_json TEXT NOT NULL CHECK (json_valid(correct_indexes_json) AND json_type(correct_indexes_json) = 'array'),
  explanation          TEXT NOT NULL,
  source_sha256        TEXT NOT NULL CHECK (length(source_sha256) = 64),
  PRIMARY KEY (release_id, course_slug, lesson_id, check_id)
);
CREATE INDEX IF NOT EXISTS idx_learning_check_keys_course_lesson
  ON learning_knowledge_check_keys(release_id, course_slug, lesson_id);

CREATE TABLE IF NOT EXISTS learning_knowledge_check_release (
  id                INTEGER PRIMARY KEY CHECK (id = 1),
  active_release_id TEXT NOT NULL,
  activated_at      INTEGER NOT NULL
);

-- A release is content-addressed; its answer records must never be edited in place.
CREATE TRIGGER IF NOT EXISTS learning_knowledge_check_keys_no_update
BEFORE UPDATE ON learning_knowledge_check_keys
BEGIN
  SELECT RAISE(ABORT, 'knowledge check key releases are immutable');
END;

CREATE TRIGGER IF NOT EXISTS learning_knowledge_check_keys_no_delete
BEFORE DELETE ON learning_knowledge_check_keys
BEGIN
  SELECT RAISE(ABORT, 'knowledge check key releases are immutable');
END;
