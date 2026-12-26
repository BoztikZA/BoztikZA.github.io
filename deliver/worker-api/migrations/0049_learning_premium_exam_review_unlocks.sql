-- Once a learner exhausts the three-attempt rolling allowance for an exam version,
-- retain access to detailed review even after the rolling window resets.
CREATE TABLE IF NOT EXISTS learning_premium_exam_review_unlocks (
  learner_id TEXT NOT NULL,
  course_slug TEXT NOT NULL,
  exam_sha256 TEXT NOT NULL,
  unlocked_at INTEGER NOT NULL,
  PRIMARY KEY (learner_id, course_slug, exam_sha256)
);

CREATE INDEX IF NOT EXISTS idx_learning_premium_exam_review_unlocks_course
  ON learning_premium_exam_review_unlocks(course_slug, exam_sha256);
