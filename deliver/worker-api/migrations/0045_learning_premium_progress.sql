-- Durable Premium learner progression. No client-side state is authoritative.
CREATE TABLE IF NOT EXISTS learning_premium_lesson_visits (
  learner_id TEXT NOT NULL,
  course_slug TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  PRIMARY KEY (learner_id, course_slug, lesson_id)
);
CREATE INDEX IF NOT EXISTS idx_learning_premium_lesson_visits_course
  ON learning_premium_lesson_visits(learner_id, course_slug);

CREATE TABLE IF NOT EXISTS learning_premium_lesson_checks (
  learner_id TEXT NOT NULL,
  course_slug TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  check_id TEXT NOT NULL,
  completed_at INTEGER NOT NULL,
  PRIMARY KEY (learner_id, course_slug, lesson_id, check_id)
);
CREATE INDEX IF NOT EXISTS idx_learning_premium_lesson_checks_course
  ON learning_premium_lesson_checks(learner_id, course_slug);

CREATE TABLE IF NOT EXISTS learning_premium_lesson_completions (
  learner_id TEXT NOT NULL,
  course_slug TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  completed_at INTEGER NOT NULL,
  PRIMARY KEY (learner_id, course_slug, lesson_id)
);
CREATE INDEX IF NOT EXISTS idx_learning_premium_lesson_completions_course
  ON learning_premium_lesson_completions(learner_id, course_slug, completed_at);
