-- Serialize Premium reconciliation across different PayPal event IDs, cron and learner returns.
-- Also prevent a learner from opening overlapping checkouts for the same course.
ALTER TABLE learning_purchases ADD COLUMN reconciliation_token TEXT;
ALTER TABLE learning_purchases ADD COLUMN reconciliation_until INTEGER;

CREATE INDEX IF NOT EXISTS idx_learning_purchases_reconciliation_lease
  ON learning_purchases(reconciliation_until, last_checked_at)
  WHERE reconciliation_token IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_learning_purchases_one_open_per_learner_course
  ON learning_purchases(learner_id, course_slug)
  WHERE learner_id IS NOT NULL AND status IN ('pending', 'approved');
