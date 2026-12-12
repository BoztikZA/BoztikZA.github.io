-- Retire the legacy Boztik Stores promotion and click-tracking datasets.
-- Migration history 0008-0010 is intentionally retained for reproducible deployments.
DROP TABLE IF EXISTS store_promotions;
DROP TABLE IF EXISTS store_clicks;
