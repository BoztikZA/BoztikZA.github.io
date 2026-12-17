-- Reduce Discover moderation duplicate-check scans.
-- The existing canonical_url index already supports the first OR branch.
-- This expression index supports lower(x.title)=lower(d.title) without changing
-- duplicate matching semantics or the moderation API response.
-- Additive only; safe to apply after the preceding Discover migrations.

CREATE INDEX IF NOT EXISTS idx_discover_items_title_lower
  ON discover_items(lower(title));
