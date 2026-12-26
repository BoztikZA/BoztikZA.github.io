-- Explicit storage location for Premium published content.
-- Existing rows remain on R2; the object key stays in r2_key during the
-- transition so rollback never depends on reconstructing a path.
ALTER TABLE learning_premium_content
  ADD COLUMN storage_provider TEXT NOT NULL DEFAULT 'r2'
  CHECK (storage_provider IN ('r2', 'supabase'));

CREATE INDEX IF NOT EXISTS idx_learning_premium_content_provider
  ON learning_premium_content(storage_provider, kind);
