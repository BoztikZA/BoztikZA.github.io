-- Discover duplicate-review lookup indexes.
-- Additive only: preserves existing rows and duplicate matching semantics.
CREATE INDEX IF NOT EXISTS idx_discover_items_title_lower
  ON discover_items(lower(title));
