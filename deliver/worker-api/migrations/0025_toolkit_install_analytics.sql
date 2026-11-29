-- Creative Toolkit store-referral analytics.
-- One compact daily aggregate per browser/store/placement/source combination.
-- No event-level visitor records, session IDs, IP addresses, user agents or file content.
CREATE TABLE IF NOT EXISTS toolkit_install_daily (
  day       TEXT NOT NULL,
  browser   TEXT NOT NULL CHECK (browser IN ('chrome','edge','brave','other')),
  store     TEXT NOT NULL CHECK (store IN ('chrome_web_store','edge_addons')),
  placement TEXT NOT NULL CHECK (placement IN ('homepage','creative_toolkit','about','support','other')),
  source    TEXT NOT NULL CHECK (source IN ('direct','boztik_internal','google','bing','reddit','facebook','instagram','linkedin','x','youtube','other_referral')),
  clicks    INTEGER NOT NULL DEFAULT 0 CHECK (clicks >= 0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (day, browser, store, placement, source)
);

CREATE INDEX IF NOT EXISTS idx_toolkit_install_daily_day ON toolkit_install_daily(day);
