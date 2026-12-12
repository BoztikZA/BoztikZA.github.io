-- Command Centre 2.0: 15-day performance review history and an admin activity trail.
-- Additive only: two new tables, no existing table is altered, rebuilt or backfilled.
CREATE TABLE IF NOT EXISTS performance_reviews (
  id            TEXT PRIMARY KEY,
  period_from   TEXT NOT NULL,            -- YYYY-MM-DD, inclusive
  period_to     TEXT NOT NULL,            -- YYYY-MM-DD, inclusive
  generated_at  INTEGER NOT NULL,
  completed_at  INTEGER,                  -- only this moves the 15-day schedule
  report_md     TEXT NOT NULL DEFAULT '',
  data_json     TEXT NOT NULL DEFAULT '{}',
  notes         TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_performance_reviews_generated ON performance_reviews(generated_at DESC);
CREATE INDEX IF NOT EXISTS idx_performance_reviews_completed ON performance_reviews(completed_at DESC);

-- What changed and when. Never stores request bodies, passwords, tokens or client details.
CREATE TABLE IF NOT EXISTS admin_activity (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  at     INTEGER NOT NULL,
  area   TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT ''
);
