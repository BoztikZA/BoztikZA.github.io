-- Retire the legacy Boztik Stores promotion and click-tracking datasets.
-- Migration history 0008-0010 is intentionally retained for reproducible deployments.
-- Remove the old Stores page's first-party analytics rows as well.
DELETE FROM page_analytics WHERE page = 'stores';
DELETE FROM page_session_events WHERE page = 'stores';
DROP TABLE IF EXISTS store_promotions;
DROP TABLE IF EXISTS store_clicks;
