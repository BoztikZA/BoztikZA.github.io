-- Never close learner attempts during a schema migration. If historical data has
-- duplicate open attempts, index creation fails and the migration must be paused
-- for explicit reconciliation instead of changing either attempt's state.
CREATE UNIQUE INDEX IF NOT EXISTS uq_learning_premium_one_open_attempt
  ON learning_premium_exam_attempts(learner_id, course_slug)
  WHERE submitted_at IS NULL;
