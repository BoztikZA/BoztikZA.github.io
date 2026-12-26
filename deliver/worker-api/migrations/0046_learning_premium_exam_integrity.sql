-- Enforce at most one unsubmitted Premium exam attempt per learner and course.
-- If older data contains duplicate open attempts, keep the newest and close the rest before adding the constraint.
WITH ranked_open_attempts AS (
  SELECT id,
         ROW_NUMBER() OVER (
           PARTITION BY learner_id, course_slug
           ORDER BY started_at DESC, id DESC
         ) AS attempt_rank
  FROM learning_premium_exam_attempts
  WHERE submitted_at IS NULL
)
UPDATE learning_premium_exam_attempts
SET submitted_at = CAST(strftime('%s', 'now') AS INTEGER),
    score_percent = COALESCE(score_percent, 0),
    passed = 0
WHERE id IN (SELECT id FROM ranked_open_attempts WHERE attempt_rank > 1);

CREATE UNIQUE INDEX IF NOT EXISTS uq_learning_premium_one_open_attempt
  ON learning_premium_exam_attempts(learner_id, course_slug)
  WHERE submitted_at IS NULL;
