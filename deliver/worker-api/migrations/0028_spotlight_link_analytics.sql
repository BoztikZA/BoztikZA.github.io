-- Per-destination outbound click counters for Spotlight performance reports (additive only: no table is altered,
-- rebuilt or backfilled). link_key is a short validated label such as 'website', 'social:instagram',
-- 'download:google_play' or 'media:spotify'. No URL, visitor identifier or referrer is stored.
CREATE TABLE IF NOT EXISTS spotlight_link_daily (
  profile_id TEXT NOT NULL,
  day TEXT NOT NULL,
  link_key TEXT NOT NULL,
  clicks INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(profile_id, day, link_key),
  FOREIGN KEY(profile_id) REFERENCES spotlight_profiles(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_spotlight_link_daily_day ON spotlight_link_daily(day);
