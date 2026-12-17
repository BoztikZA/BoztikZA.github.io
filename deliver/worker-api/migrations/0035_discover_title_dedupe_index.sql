-- Reduce Discover moderation reads without changing duplicate matching semantics.
-- The canonical_url branch already has idx_discover_items_canonical.
-- This expression index lets SQLite seek by case-insensitive title instead of
-- scanning every Discover row for each item in the admin list.
-- Additive only: no data changes and no existing index is removed.

CREATE INDEX IF NOT EXISTS idx_discover_items_title_lower
  ON discover_items(lower(title));
