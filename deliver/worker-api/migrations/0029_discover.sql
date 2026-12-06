-- Boztik Discover (additive only: four new tables, no existing table is altered, rebuilt or backfilled).
-- Structured metadata only. No article bodies, images or media are copied into D1 or R2.
CREATE TABLE IF NOT EXISTS discover_items (
  id               TEXT PRIMARY KEY,
  slug             TEXT NOT NULL UNIQUE,
  dedupe_key       TEXT NOT NULL UNIQUE,
  source_id        TEXT NOT NULL,
  source_url       TEXT NOT NULL,
  canonical_url    TEXT NOT NULL,
  title            TEXT NOT NULL,
  summary          TEXT NOT NULL DEFAULT '',   -- public, original Boztik wording
  details          TEXT NOT NULL DEFAULT '',   -- public, who it suits / limits / eligibility
  source_excerpt   TEXT NOT NULL DEFAULT '',   -- admin review only, never returned publicly
  category         TEXT NOT NULL CHECK (category IN ('free-games','software-deals','game-deals','useful-software','free-finds','tech-news')),
  offer_type       TEXT NOT NULL CHECK (offer_type IN ('free_to_keep','free_to_play','free_software','freemium','free_trial','discount','free_resource','news')),
  publisher        TEXT NOT NULL DEFAULT '',
  price_minor      INTEGER,
  original_minor   INTEGER,
  currency         TEXT,
  discount_percent INTEGER,
  region           TEXT NOT NULL DEFAULT '',
  image_url        TEXT NOT NULL DEFAULT '',
  starts_at        INTEGER,
  ends_at          INTEGER,
  status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','published','rejected','unpublished','expired')),
  availability     TEXT NOT NULL DEFAULT 'unverified' CHECK (availability IN ('verified','unverified','unavailable')),
  featured         INTEGER NOT NULL DEFAULT 0,
  editors_pick     INTEGER NOT NULL DEFAULT 0,
  sponsored        INTEGER NOT NULL DEFAULT 0,
  affiliate        INTEGER NOT NULL DEFAULT 0,
  auto_published   INTEGER NOT NULL DEFAULT 0,
  edited           INTEGER NOT NULL DEFAULT 0,  -- 1 once an administrator edits copy; collectors then leave copy alone
  first_seen_at    INTEGER NOT NULL,
  last_verified_at INTEGER,
  published_at     INTEGER,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_discover_items_public ON discover_items(status, category, featured DESC, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_discover_items_canonical ON discover_items(canonical_url, status);
CREATE INDEX IF NOT EXISTS idx_discover_items_source ON discover_items(source_id, status);
CREATE INDEX IF NOT EXISTS idx_discover_items_steam_verify ON discover_items(source_id, status, last_verified_at);
CREATE INDEX IF NOT EXISTS idx_discover_items_steam_history ON discover_items(source_id, first_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_discover_items_ends ON discover_items(status, ends_at);
CREATE INDEX IF NOT EXISTS idx_discover_items_retention ON discover_items(status, updated_at);

CREATE TABLE IF NOT EXISTS discover_sources (
  id                   TEXT PRIMARY KEY,
  last_attempt_at      INTEGER,
  last_success_at      INTEGER,
  last_error           TEXT NOT NULL DEFAULT '',
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_seen_count      INTEGER NOT NULL DEFAULT 0,
  last_new_count       INTEGER NOT NULL DEFAULT 0,
  next_due_at          INTEGER NOT NULL DEFAULT 0,
  enabled              INTEGER NOT NULL DEFAULT 1,
  manual_at            INTEGER,
  lease_until          INTEGER
);

-- Anonymous daily counters. No visitor identifier, IP address or referrer is stored.
CREATE TABLE IF NOT EXISTS discover_metrics_daily (
  item_id         TEXT NOT NULL,
  day             TEXT NOT NULL,
  views           INTEGER NOT NULL DEFAULT 0,
  clicks          INTEGER NOT NULL DEFAULT 0,
  featured_clicks INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (item_id, day)
);
CREATE INDEX IF NOT EXISTS idx_discover_metrics_day ON discover_metrics_daily(day);

-- Random per-event ids sent by the page, kept for two days only so a retry or duplicate delivery of the SAME event is counted once.
-- The id is random, not derived from the visitor, and is removed by the nightly clean-up.
CREATE TABLE IF NOT EXISTS discover_event_seen (
  event_id TEXT PRIMARY KEY,
  seen_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_discover_event_seen_at ON discover_event_seen(seen_at);
