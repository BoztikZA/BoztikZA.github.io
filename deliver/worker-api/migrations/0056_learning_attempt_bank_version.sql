-- Pin each attempt to the immutable exam-bank version used to create it.
-- Existing attempts remain NULL and continue through the legacy bundled bank during cutover.
ALTER TABLE learning_attempts ADD COLUMN bank_version TEXT;
CREATE INDEX IF NOT EXISTS idx_learning_attempts_bank_version
  ON learning_attempts(course_slug, bank_version);
