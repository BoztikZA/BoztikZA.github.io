-- Keep the archived-profile retention sweep ordered by its exact due-date expression.
-- The existing retention index does not match COALESCE(archived_at, updated_at), so SQLite otherwise sorts
-- the eligible archived/unredacted set during every scheduled maintenance run.
CREATE INDEX IF NOT EXISTS idx_spotlight_profiles_retention_queue
  ON spotlight_profiles(status, redacted_at, COALESCE(archived_at, updated_at));
