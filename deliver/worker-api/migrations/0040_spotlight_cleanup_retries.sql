-- Durable, task-specific retry state prevents failed Spotlight cleanup rows from monopolising bounded cron queues.
CREATE TABLE IF NOT EXISTS spotlight_cleanup_retries (
  profile_id TEXT NOT NULL REFERENCES spotlight_profiles(id) ON DELETE CASCADE,
  task TEXT NOT NULL CHECK (task IN ('expiry','retention')),
  attempts INTEGER NOT NULL DEFAULT 1 CHECK (attempts BETWEEN 1 AND 16),
  next_attempt_at INTEGER NOT NULL,
  last_error TEXT NOT NULL CHECK (last_error IN ('expiry_cleanup_failed','retention_redaction_failed')),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (profile_id, task)
);
CREATE INDEX IF NOT EXISTS idx_spotlight_cleanup_retries_due
  ON spotlight_cleanup_retries(task, next_attempt_at, profile_id);
