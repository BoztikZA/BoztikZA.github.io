-- Boztik Spotlight backend completion: controlled campaigns, profile edit drafts,
-- owner purchase snapshots, weekly queue, and campaign impression limits.

CREATE TABLE IF NOT EXISTS spotlight_profile_edit_drafts (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  owner_token_hash TEXT NOT NULL,
  draft_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected')),
  review_note TEXT,
  created_at INTEGER NOT NULL,
  reviewed_at INTEGER,
  reviewed_by TEXT,
  FOREIGN KEY(profile_id) REFERENCES spotlight_profiles(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_spotlight_edit_drafts_profile
  ON spotlight_profile_edit_drafts(profile_id, status, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_spotlight_edit_drafts_one_pending
  ON spotlight_profile_edit_drafts(profile_id) WHERE status='pending';

CREATE TABLE IF NOT EXISTS spotlight_campaigns (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  image_key TEXT,
  image_content_type TEXT,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','approved','active','paused','ended','rejected')),
  starts_at INTEGER,
  ends_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  approved_at INTEGER,
  approved_by TEXT,
  FOREIGN KEY(profile_id) REFERENCES spotlight_profiles(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_spotlight_campaigns_active
  ON spotlight_campaigns(status, starts_at, ends_at);
CREATE INDEX IF NOT EXISTS idx_spotlight_campaigns_profile
  ON spotlight_campaigns(profile_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_spotlight_campaign_one_active
  ON spotlight_campaigns(status) WHERE status='active';

CREATE TABLE IF NOT EXISTS spotlight_campaign_impressions (
  campaign_id TEXT NOT NULL,
  visitor_key TEXT NOT NULL,
  viewed_at INTEGER NOT NULL,
  window_key TEXT NOT NULL,
  PRIMARY KEY(campaign_id, visitor_key, window_key),
  FOREIGN KEY(campaign_id) REFERENCES spotlight_campaigns(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_spotlight_campaign_impressions_window
  ON spotlight_campaign_impressions(visitor_key, viewed_at);

CREATE TABLE IF NOT EXISTS spotlight_weekly_applications (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued','approved','scheduled','completed','cancelled','rejected','paused')),
  queue_position INTEGER,
  scheduled_week TEXT,
  cooldown_until INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  reviewed_at INTEGER,
  reviewed_by TEXT,
  rejection_reason TEXT,
  FOREIGN KEY(profile_id) REFERENCES spotlight_profiles(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_spotlight_weekly_application_one_active
  ON spotlight_weekly_applications(profile_id)
  WHERE state IN ('queued','approved','scheduled','paused');
CREATE UNIQUE INDEX IF NOT EXISTS idx_spotlight_weekly_application_week
  ON spotlight_weekly_applications(scheduled_week)
  WHERE scheduled_week IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_spotlight_weekly_application_queue
  ON spotlight_weekly_applications(queue_position, created_at);
