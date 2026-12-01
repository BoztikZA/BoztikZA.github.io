-- Spotlight 2.0: editorial applications, Spotlight of the Week, multi-slot featured placements and
-- archived-record data minimisation.
--
-- Safety: spotlight_profiles (the parent) is only ALTERed additively; nothing is dropped or rewritten.
-- The one rebuilt table is the email outbox, a leaf table nothing references; every row is copied across
-- (same approach as migration 0020). Historical migrations are untouched.

-- ---------------------------------------------------------------------------
-- Editorial ("Spotlight of the Week") application data. Stored apart from the public listing description.
-- ---------------------------------------------------------------------------
ALTER TABLE spotlight_profiles ADD COLUMN editorial_opt_in INTEGER NOT NULL DEFAULT 0;
-- Applicant's preferred category; an administrator may change it during review.
ALTER TABLE spotlight_profiles ADD COLUMN editorial_category TEXT
  CHECK (editorial_category IS NULL OR editorial_category IN ('business','creator','indie','startup'));
-- none = did not apply, candidate = applied and awaiting review, approved = eligible to be selected, declined.
ALTER TABLE spotlight_profiles ADD COLUMN editorial_status TEXT NOT NULL DEFAULT 'none'
  CHECK (editorial_status IN ('none','candidate','approved','declined'));
-- JSON: the seven editorial answers plus optional extra information. Never rendered by public listing endpoints.
ALTER TABLE spotlight_profiles ADD COLUMN editorial_story TEXT;
ALTER TABLE spotlight_profiles ADD COLUMN editorial_image_key TEXT;
ALTER TABLE spotlight_profiles ADD COLUMN editorial_image_size INTEGER NOT NULL DEFAULT 0;
ALTER TABLE spotlight_profiles ADD COLUMN editorial_image_content_type TEXT;
ALTER TABLE spotlight_profiles ADD COLUMN editorial_consent_at INTEGER;
ALTER TABLE spotlight_profiles ADD COLUMN editorial_reviewed_at INTEGER;
ALTER TABLE spotlight_profiles ADD COLUMN interview_completed_at INTEGER;

-- ---------------------------------------------------------------------------
-- Featured placements: up to four concurrent slots. featured_until stays the single source of truth for
-- "currently featured" so every existing `featured_until > now` query keeps working.
-- ---------------------------------------------------------------------------
-- manual = chosen by an administrator, auto = filled by the fair rotation queue when a slot is free.
ALTER TABLE spotlight_profiles ADD COLUMN featured_source TEXT;
ALTER TABLE spotlight_profiles ADD COLUMN featured_started_at INTEGER;
ALTER TABLE spotlight_profiles ADD COLUMN featured_order INTEGER;
-- 1 = empty featured slots are filled automatically from the rotation queue (the pre-2.0 behaviour).
ALTER TABLE spotlight_rotation_state ADD COLUMN auto_fill INTEGER NOT NULL DEFAULT 1;

-- ---------------------------------------------------------------------------
-- Archive / data minimisation. A tombstone keeps the administrative and reporting record; personal data is
-- cleared at redacted_at (see lib/spotlight-retention.ts).
-- ---------------------------------------------------------------------------
ALTER TABLE spotlight_profiles ADD COLUMN archived_at INTEGER;
ALTER TABLE spotlight_profiles ADD COLUMN redacted_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_spotlight_profiles_retention
  ON spotlight_profiles(status, redacted_at, archived_at);
CREATE INDEX IF NOT EXISTS idx_spotlight_profiles_editorial
  ON spotlight_profiles(editorial_status, editorial_category);

-- ---------------------------------------------------------------------------
-- Spotlight of the Week. One row per ISO-style week (Monday 00:00 Africa/Johannesburg).
-- Rows are self-contained snapshots so the permanent archive survives the profile's own expiry/redaction.
-- Nothing becomes public without status 'scheduled' (set only by an administrator after applicant approval).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS spotlight_weekly (
  id TEXT PRIMARY KEY,
  week_start TEXT NOT NULL UNIQUE,
  profile_id TEXT,
  category TEXT NOT NULL CHECK (category IN ('business','creator','indie','startup')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','scheduled','published','archived','cancelled')),
  slug TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  tagline TEXT NOT NULL DEFAULT '',
  headline TEXT NOT NULL DEFAULT '',
  intro TEXT NOT NULL DEFAULT '',
  -- JSON array of {heading, body} sections written/approved by an administrator.
  article TEXT NOT NULL DEFAULT '[]',
  editorial_image_key TEXT,
  editorial_image_content_type TEXT,
  main_image_key TEXT,
  main_image_content_type TEXT,
  website_url TEXT,
  social_links TEXT NOT NULL DEFAULT '{}',
  download_links TEXT,
  applicant_approved_at INTEGER,
  applicant_approval_note TEXT,
  starts_at INTEGER,
  ends_at INTEGER,
  published_at INTEGER,
  created_by TEXT NOT NULL DEFAULT 'admin',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY(profile_id) REFERENCES spotlight_profiles(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_spotlight_weekly_status ON spotlight_weekly(status, starts_at);
CREATE INDEX IF NOT EXISTS idx_spotlight_weekly_profile ON spotlight_weekly(profile_id);

-- Database-level guarantee: at most ONE weekly feature can be published at any moment, so a retried or overlapping
-- cron run can never produce a duplicate weekly feature.
CREATE UNIQUE INDEX IF NOT EXISTS idx_spotlight_weekly_one_published
  ON spotlight_weekly(status) WHERE status='published';

-- Privacy-light weekly engagement counters (no visitor identifiers are stored).
CREATE TABLE IF NOT EXISTS spotlight_weekly_daily (
  weekly_id TEXT NOT NULL,
  day TEXT NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  website_clicks INTEGER NOT NULL DEFAULT 0,
  download_clicks INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(weekly_id, day),
  FOREIGN KEY(weekly_id) REFERENCES spotlight_weekly(id) ON DELETE CASCADE
);

-- ---------------------------------------------------------------------------
-- Email outbox: add the Spotlight 2.0 notification kinds (rebuild of a leaf table, rows preserved).
-- ---------------------------------------------------------------------------
CREATE TABLE spotlight_email_outbox_v3 (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (
    'new_submission','declined','info_requested','approved','info_received',
    'submission_received','expiry_reminder','editorial_invitation','editorial_approval_request','weekly_published'
  )),
  ref TEXT NOT NULL DEFAULT '',
  recipient TEXT,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sending','sent')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  locked_until INTEGER,
  created_at INTEGER NOT NULL,
  sent_at INTEGER,
  last_error TEXT,
  UNIQUE(profile_id, kind, ref),
  FOREIGN KEY(profile_id) REFERENCES spotlight_profiles(id) ON DELETE CASCADE
);
INSERT INTO spotlight_email_outbox_v3 (id,profile_id,kind,ref,recipient,state,attempts,next_attempt_at,locked_until,created_at,sent_at,last_error)
  SELECT id,profile_id,kind,ref,recipient,state,attempts,next_attempt_at,locked_until,created_at,sent_at,last_error FROM spotlight_email_outbox;
DROP TABLE spotlight_email_outbox;
ALTER TABLE spotlight_email_outbox_v3 RENAME TO spotlight_email_outbox;
CREATE INDEX IF NOT EXISTS idx_spotlight_email_outbox_due
  ON spotlight_email_outbox(state, next_attempt_at, locked_until);
