-- Boztik Discover 2.0 (additive only; no existing table is dropped or rebuilt).
-- Separates automated Technology News and Gaming News streams, adds editorial/software metadata,
-- tracks internal R2 image keys for safe deletion, and tracks 24h pipeline state & source counts.

ALTER TABLE discover_items ADD COLUMN news_stream TEXT;
ALTER TABLE discover_items ADD COLUMN meta_title TEXT NOT NULL DEFAULT '';
ALTER TABLE discover_items ADD COLUMN meta_description TEXT NOT NULL DEFAULT '';
ALTER TABLE discover_items ADD COLUMN summary_source TEXT NOT NULL DEFAULT '';
ALTER TABLE discover_items ADD COLUMN why_useful TEXT NOT NULL DEFAULT '';
ALTER TABLE discover_items ADD COLUMN licence TEXT NOT NULL DEFAULT '';
ALTER TABLE discover_items ADD COLUMN software_category TEXT NOT NULL DEFAULT '';
ALTER TABLE discover_items ADD COLUMN verification_status TEXT NOT NULL DEFAULT 'unverified';
ALTER TABLE discover_items ADD COLUMN rank_score REAL NOT NULL DEFAULT 0;
ALTER TABLE discover_items ADD COLUMN r2_image_key TEXT;
ALTER TABLE discover_items ADD COLUMN is_fallback INTEGER NOT NULL DEFAULT 0;

UPDATE discover_items
   SET news_stream = CASE WHEN publisher LIKE 'Gaming ·%' THEN 'gaming' ELSE 'tech' END
 WHERE offer_type = 'news' AND news_stream IS NULL;

ALTER TABLE discover_sources ADD COLUMN last_accepted_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE discover_sources ADD COLUMN last_rejected_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS discover_pipelines (
  stream          TEXT PRIMARY KEY CHECK (stream IN ('tech','gaming')),
  paused          INTEGER NOT NULL DEFAULT 0,
  last_attempt_at INTEGER,
  last_success_at INTEGER,
  next_refresh_at INTEGER NOT NULL DEFAULT 0,
  last_error      TEXT NOT NULL DEFAULT '',
  published_count INTEGER NOT NULL DEFAULT 0,
  fallback_active INTEGER NOT NULL DEFAULT 0,
  updated_at      INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_discover_items_stream ON discover_items(news_stream, status, published_at DESC) WHERE news_stream IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_discover_items_r2_key ON discover_items(r2_image_key) WHERE r2_image_key IS NOT NULL;
