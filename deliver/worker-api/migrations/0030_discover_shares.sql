-- Discover sharing metrics. Existing daily rows remain intact and new counters start at zero.
ALTER TABLE discover_metrics_daily ADD COLUMN shares INTEGER NOT NULL DEFAULT 0;
ALTER TABLE discover_metrics_daily ADD COLUMN copies INTEGER NOT NULL DEFAULT 0;
