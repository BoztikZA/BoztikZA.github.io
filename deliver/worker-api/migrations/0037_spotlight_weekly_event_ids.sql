-- Short-lived idempotency keys for public Spotlight of the Week analytics.
-- The public beacon can be retried by the browser; one event ID may increment its
-- aggregate counter only once. Records are removed by the hourly 90-day retention job.
CREATE TABLE IF NOT EXISTS spotlight_weekly_events (
  event_id TEXT NOT NULL,
  weekly_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('view','website','download')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (weekly_id, event_id),
  FOREIGN KEY (weekly_id) REFERENCES spotlight_weekly(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_spotlight_weekly_events_created
  ON spotlight_weekly_events(created_at);
