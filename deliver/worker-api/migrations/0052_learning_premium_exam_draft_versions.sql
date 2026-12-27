-- Prevent stale tabs or delayed autosaves from replacing a newer Premium exam draft.
ALTER TABLE learning_premium_exam_attempts
  ADD COLUMN draft_version INTEGER NOT NULL DEFAULT 0 CHECK (draft_version >= 0);
