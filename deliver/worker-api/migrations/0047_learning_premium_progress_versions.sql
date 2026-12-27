-- Bind learner progress to the exact published course content digest.
-- Legacy rows are retained with an empty digest and deliberately do not unlock a republished course.
-- Rebuild the tables so the digest participates in each primary key; this avoids cross-version upsert races.
ALTER TABLE learning_premium_lesson_visits RENAME TO learning_premium_lesson_visits_legacy;
CREATE TABLE learning_premium_lesson_visits (
  learner_id TEXT NOT NULL,
  course_slug TEXT NOT NULL,
  course_sha256 TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  PRIMARY KEY (learner_id, course_slug, course_sha256, lesson_id)
);
INSERT INTO learning_premium_lesson_visits (learner_id, course_slug, course_sha256, lesson_id, started_at)
  SELECT learner_id, course_slug, '', lesson_id, started_at FROM learning_premium_lesson_visits_legacy;
DROP TABLE learning_premium_lesson_visits_legacy;
CREATE INDEX idx_learning_premium_lesson_visits_course
  ON learning_premium_lesson_visits(learner_id, course_slug, course_sha256);

ALTER TABLE learning_premium_lesson_checks RENAME TO learning_premium_lesson_checks_legacy;
CREATE TABLE learning_premium_lesson_checks (
  learner_id TEXT NOT NULL,
  course_slug TEXT NOT NULL,
  course_sha256 TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  check_id TEXT NOT NULL,
  completed_at INTEGER NOT NULL,
  PRIMARY KEY (learner_id, course_slug, course_sha256, lesson_id, check_id)
);
INSERT INTO learning_premium_lesson_checks (learner_id, course_slug, course_sha256, lesson_id, check_id, completed_at)
  SELECT learner_id, course_slug, '', lesson_id, check_id, completed_at FROM learning_premium_lesson_checks_legacy;
DROP TABLE learning_premium_lesson_checks_legacy;
CREATE INDEX idx_learning_premium_lesson_checks_course
  ON learning_premium_lesson_checks(learner_id, course_slug, course_sha256);

ALTER TABLE learning_premium_lesson_completions RENAME TO learning_premium_lesson_completions_legacy;
CREATE TABLE learning_premium_lesson_completions (
  learner_id TEXT NOT NULL,
  course_slug TEXT NOT NULL,
  course_sha256 TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  completed_at INTEGER NOT NULL,
  PRIMARY KEY (learner_id, course_slug, course_sha256, lesson_id)
);
INSERT INTO learning_premium_lesson_completions (learner_id, course_slug, course_sha256, lesson_id, completed_at)
  SELECT learner_id, course_slug, '', lesson_id, completed_at FROM learning_premium_lesson_completions_legacy;
DROP TABLE learning_premium_lesson_completions_legacy;
CREATE INDEX idx_learning_premium_lesson_completions_course
  ON learning_premium_lesson_completions(learner_id, course_slug, course_sha256, completed_at);
