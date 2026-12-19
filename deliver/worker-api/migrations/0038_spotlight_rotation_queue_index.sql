-- Keep the automatic Spotlight round-robin queue ordered by its exact cursor expression.
-- This lets the bounded candidate query seek and stop without sorting the full published-profile set.
CREATE INDEX IF NOT EXISTS idx_spotlight_profiles_rotation_queue
  ON spotlight_profiles(status, COALESCE(published_at, created_at), id);
