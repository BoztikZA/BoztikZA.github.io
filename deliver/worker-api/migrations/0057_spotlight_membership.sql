-- Boztik Spotlight membership foundation: Free / Featured (USD 2) / Premium (USD 5), one-time 30-day paid terms.
--
-- ADDITIVE ONLY. This file creates new tables, indexes and two counter seed rows in a new table. It does not ALTER,
-- UPDATE, DELETE from or DROP any existing table, so every existing Spotlight profile keeps every column value, its
-- listing_expires_at (and therefore its remaining days) and its URL. A profile with no membership row is a Free profile;
-- nothing here grants a paid benefit to anyone. Re-applying the file is a no-op (IF NOT EXISTS / INSERT OR IGNORE).
-- Rollback: docs/spotlight-membership-0057-rollback.sql (read its warning first; D1 has no down-migrations).
--
-- No foreign keys to spotlight_profiles, matching the Learning schema: financial records must outlive a deleted
-- profile, so each purchase keeps a name snapshot and the profile id as plain data.

-- Atomic counters for the human-readable identifiers (BZ-SP-000001 customer serial, BZ-RC-000001 receipt number).
-- A single "UPDATE ... SET value = value + 1 ... RETURNING value" hands every caller a different number.
CREATE TABLE IF NOT EXISTS spotlight_counters (
  name  TEXT PRIMARY KEY CHECK (name IN ('customer', 'receipt')),
  value INTEGER NOT NULL DEFAULT 0 CHECK (value >= 0)
);
INSERT OR IGNORE INTO spotlight_counters (name, value) VALUES ('customer', 0), ('receipt', 0);

-- One server-generated customer serial per profile owner. Never chosen or edited by the customer.
CREATE TABLE IF NOT EXISTS spotlight_customers (
  profile_id TEXT PRIMARY KEY,
  serial     TEXT NOT NULL UNIQUE CHECK (serial GLOB 'BZ-SP-[0-9][0-9][0-9][0-9][0-9][0-9]*'),
  created_at INTEGER NOT NULL
);

-- A Spotlight payment attempt. Created BEFORE PayPal is called so an approved order can never exist without a row.
-- The product code and amount come from the server catalogue; nothing from the browser is stored here.
CREATE TABLE IF NOT EXISTS spotlight_purchases (
  id                TEXT PRIMARY KEY,
  reference         TEXT NOT NULL UNIQUE,            -- BZS-XXXX-XXXX-XXXX, sent to PayPal as custom_id / invoice_id
  profile_id        TEXT NOT NULL,
  profile_name      TEXT NOT NULL,                   -- snapshot so a receipt stays meaningful after a profile is deleted
  product           TEXT NOT NULL CHECK (product IN ('SPOTLIGHT_FEATURED', 'SPOTLIGHT_PREMIUM')),
  amount_cents      INTEGER NOT NULL CHECK (amount_cents > 0),
  currency          TEXT NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  paypal_order_id   TEXT UNIQUE,
  paypal_capture_id TEXT UNIQUE,
  paypal_env        TEXT NOT NULL DEFAULT 'sandbox' CHECK (paypal_env IN ('sandbox', 'live')),
  status            TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'approved', 'completed', 'failed', 'review', 'abandoned',
                                      'refunded', 'partially_refunded', 'reversed')),
  note              TEXT,                            -- machine-readable reason: amount_mismatch, duplicate_payment, ...
  paypal_fee_cents  INTEGER,
  refunded_cents    INTEGER NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0),
  reversed_cents    INTEGER NOT NULL DEFAULT 0 CHECK (reversed_cents >= 0),
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  completed_at      INTEGER,
  refunded_at       INTEGER,
  reversed_at       INTEGER,
  last_checked_at   INTEGER,
  reconciliation_token  TEXT,
  reconciliation_until  INTEGER,
  checkout_create_token TEXT,
  checkout_create_until INTEGER,
  checkout_create_origin TEXT
);
CREATE INDEX IF NOT EXISTS idx_spotlight_purchases_profile ON spotlight_purchases (profile_id, created_at);
CREATE INDEX IF NOT EXISTS idx_spotlight_purchases_status ON spotlight_purchases (status, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_spotlight_purchases_one_open ON spotlight_purchases (profile_id)
  WHERE status IN ('pending', 'approved', 'review');
-- The scheduled reconciliation only ever reads unfinished checkouts, so keep that scan tiny.
CREATE INDEX IF NOT EXISTS idx_spotlight_purchases_open ON spotlight_purchases (status, created_at)
  WHERE status IN ('pending', 'approved');
CREATE INDEX IF NOT EXISTS idx_spotlight_purchases_receipt_recovery ON spotlight_purchases (status, completed_at)
  WHERE completed_at IS NOT NULL AND paypal_capture_id IS NOT NULL;

-- The paid entitlement. Payment verification and publication approval are separate steps:
--   awaiting_review: paid and verified, no clock running yet (the customer loses no days while waiting);
--   active:          approved and published; the 30-day clock runs from activated_at;
--   expired / rejected / revoked: terminal; the profile and its history are kept.
CREATE TABLE IF NOT EXISTS spotlight_memberships (
  id            TEXT PRIMARY KEY,
  profile_id    TEXT NOT NULL,
  purchase_id   TEXT NOT NULL UNIQUE,                -- one verified payment can create at most one membership
  tier          TEXT NOT NULL CHECK (tier IN ('featured', 'premium')),
  state         TEXT NOT NULL DEFAULT 'awaiting_review'
                CHECK (state IN ('awaiting_review', 'active', 'expired', 'rejected', 'revoked')),
  term_days     INTEGER NOT NULL DEFAULT 30 CHECK (term_days > 0),
  activated_at  INTEGER,
  expires_at    INTEGER,
  -- How a rejected or revoked paid application was resolved, so money is never silently retained.
  resolution    TEXT CHECK (resolution IS NULL OR resolution IN ('refund_due', 'refunded', 'waived', 'disputed')),
  reason        TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  -- The clock exists only once the membership has been activated, and never before.
  CHECK (state NOT IN ('active', 'expired') OR (activated_at IS NOT NULL AND expires_at IS NOT NULL AND expires_at > activated_at)),
  CHECK (state <> 'awaiting_review' OR (activated_at IS NULL AND expires_at IS NULL))
);
-- Duplicate-purchase protection in the database itself: at most one live membership per profile.
CREATE UNIQUE INDEX IF NOT EXISTS idx_spotlight_memberships_one_live ON spotlight_memberships (profile_id)
  WHERE state IN ('awaiting_review', 'active');
CREATE INDEX IF NOT EXISTS idx_spotlight_memberships_profile ON spotlight_memberships (profile_id, created_at);
-- Expiry processing and the public Premium / Featured queries read only active rows.
CREATE INDEX IF NOT EXISTS idx_spotlight_memberships_expiry ON spotlight_memberships (expires_at) WHERE state = 'active';
CREATE INDEX IF NOT EXISTS idx_spotlight_memberships_active_tier ON spotlight_memberships (tier, expires_at) WHERE state = 'active';
CREATE INDEX IF NOT EXISTS idx_spotlight_memberships_review ON spotlight_memberships (created_at) WHERE state = 'awaiting_review';

-- Immutable history of every entitlement decision (who, what, why).
CREATE TABLE IF NOT EXISTS spotlight_membership_events (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  at            INTEGER NOT NULL,
  profile_id    TEXT NOT NULL,
  membership_id TEXT,
  purchase_id   TEXT,
  actor         TEXT NOT NULL,                       -- system:paypal | system:reconcile | system:expiry | admin:<email>
  action        TEXT NOT NULL,                       -- created | activate | expire | reject | revoke | refund_due | ...
  reason        TEXT
);
CREATE INDEX IF NOT EXISTS idx_spotlight_membership_events_profile ON spotlight_membership_events (profile_id, at);
CREATE INDEX IF NOT EXISTS idx_spotlight_membership_events_purchase ON spotlight_membership_events (purchase_id);

-- One receipt per verified purchase. The unique purchase_id makes issuing idempotent: a duplicate webhook can never
-- create a second, conflicting receipt. Payment status and approval status are NOT stored here; they are read live from
-- the purchase and membership so a receipt can never claim an approval that has not happened.
CREATE TABLE IF NOT EXISTS spotlight_receipts (
  id             TEXT PRIMARY KEY,
  receipt_number TEXT NOT NULL UNIQUE CHECK (receipt_number GLOB 'BZ-RC-[0-9][0-9][0-9][0-9][0-9][0-9]*'),
  purchase_id    TEXT NOT NULL UNIQUE,
  profile_id     TEXT NOT NULL,
  user_serial    TEXT NOT NULL,
  product        TEXT NOT NULL CHECK (product IN ('SPOTLIGHT_FEATURED', 'SPOTLIGHT_PREMIUM')),
  product_name   TEXT NOT NULL,
  amount_cents   INTEGER NOT NULL CHECK (amount_cents > 0),
  currency       TEXT NOT NULL DEFAULT 'USD',
  term_days      INTEGER NOT NULL CHECK (term_days > 0),
  paypal_ref     TEXT,                               -- the buyer's own PayPal capture/transaction id
  purchased_at   INTEGER NOT NULL,
  issued_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_spotlight_receipts_profile ON spotlight_receipts (profile_id, issued_at);

-- Webhook state for Spotlight orders. An event counts as processed only after its effects have committed, and a claim
-- token with a lease lets exactly one worker handle it while a crashed worker's claim becomes recoverable.
CREATE TABLE IF NOT EXISTS spotlight_paypal_events (
  event_id         TEXT PRIMARY KEY,
  event_type       TEXT NOT NULL,
  order_id         TEXT,
  received_at      INTEGER NOT NULL,
  processed_at     INTEGER,
  attempts         INTEGER NOT NULL DEFAULT 1,
  last_error       TEXT,
  processing_token TEXT,
  processing_until INTEGER
);
CREATE INDEX IF NOT EXISTS idx_spotlight_paypal_events_pending ON spotlight_paypal_events (processed_at, received_at)
  WHERE processed_at IS NULL;
