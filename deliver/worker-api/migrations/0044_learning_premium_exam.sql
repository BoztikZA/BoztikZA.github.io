-- Boztik Learning Premium: final exam attempts.
-- The question bank lives in private R2. Each attempt stores only the question ids it drew and the exam version it used,
-- so grading happens on the server and answers never reach the learner before submission.
-- Rows are deleted with the learner's session (DELETE /api/learning/me). Score history is not kept after that.

CREATE TABLE IF NOT EXISTS learning_premium_exam_attempts (
  id             TEXT PRIMARY KEY,
  learner_id     TEXT NOT NULL,
  course_slug    TEXT NOT NULL,
  exam_sha256    TEXT NOT NULL,
  pass_mark      INTEGER NOT NULL,
  question_ids   TEXT NOT NULL,
  started_at     INTEGER NOT NULL,
  expires_at     INTEGER,
  answers_json   TEXT NOT NULL DEFAULT '{}',
  answers_saved_at INTEGER,
  submitted_at   INTEGER,
  score_percent  INTEGER,
  passed         INTEGER CHECK (passed IN (0, 1) OR passed IS NULL)
);
CREATE INDEX IF NOT EXISTS idx_learning_premium_exam_attempts_learner ON learning_premium_exam_attempts(learner_id, course_slug, started_at);
