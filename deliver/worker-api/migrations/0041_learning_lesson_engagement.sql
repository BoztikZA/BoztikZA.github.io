-- Server-owned lesson visit timestamps used to enforce a minimum engagement window.
-- Existing learning_progress rows are intentionally untouched.
CREATE TABLE IF NOT EXISTS learning_lesson_visits (
  learner_id TEXT NOT NULL REFERENCES learning_learners(id) ON DELETE CASCADE,
  course_slug TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  PRIMARY KEY (learner_id, course_slug, lesson_id)
);
CREATE INDEX IF NOT EXISTS idx_learning_lesson_visits_started_at
  ON learning_lesson_visits(started_at);
