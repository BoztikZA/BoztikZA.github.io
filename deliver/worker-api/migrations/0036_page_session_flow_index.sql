-- Cover the date-range filter and requested output order for page-flow analytics.
-- Existing primary-key ordering within each session/timestamp is preserved by page.
CREATE INDEX IF NOT EXISTS idx_page_session_events_flow
  ON page_session_events(seen_at, session_id, page);
