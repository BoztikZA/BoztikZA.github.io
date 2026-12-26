-- Persist each attempt's randomized display order so grading and resume remain deterministic.
-- Existing attempts retain their original option order through the empty-object fallback.
ALTER TABLE learning_premium_exam_attempts
  ADD COLUMN option_orders_json TEXT NOT NULL DEFAULT '{}';
