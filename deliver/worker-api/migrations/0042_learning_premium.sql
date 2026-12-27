-- Boztik Learning Premium: paid courses (USD 5, lifetime access per course).
-- Purchases are created by the Worker and confirmed ONLY by server-side verification against PayPal.
-- No foreign keys, matching the existing Learning schema; DELETE /api/learning/me handles these tables explicitly.

CREATE TABLE IF NOT EXISTS learning_purchases (
  id                TEXT PRIMARY KEY,
  reference         TEXT NOT NULL UNIQUE,          -- Learning Hub payment reference, BZP-XXXX-XXXX-XXXX
  learner_id        TEXT,                          -- NULL after the learner deletes their session (financial record is kept)
  course_slug       TEXT NOT NULL,
  amount_cents      INTEGER NOT NULL CHECK (amount_cents > 0),
  currency          TEXT NOT NULL DEFAULT 'USD',
  paypal_order_id   TEXT UNIQUE,
  paypal_capture_id TEXT UNIQUE,
  paypal_env        TEXT NOT NULL DEFAULT 'sandbox',
  status            TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending','approved','completed','failed','review','refunded','partially_refunded')),
  activation_status TEXT NOT NULL DEFAULT 'none' CHECK (activation_status IN ('none','active','failed','revoked')),
  note              TEXT,                          -- machine-readable reason: amount_mismatch, duplicate_payment, ...
  activation_error  TEXT,
  paypal_fee_cents  INTEGER,
  refunded_cents    INTEGER NOT NULL DEFAULT 0,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  completed_at      INTEGER,
  activated_at      INTEGER,
  refunded_at       INTEGER,
  last_checked_at   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_learning_purchases_learner ON learning_purchases(learner_id, course_slug);
CREATE INDEX IF NOT EXISTS idx_learning_purchases_status ON learning_purchases(status, created_at);
CREATE INDEX IF NOT EXISTS idx_learning_purchases_activation ON learning_purchases(activation_status, status);

CREATE TABLE IF NOT EXISTS learning_entitlements (
  id            TEXT PRIMARY KEY,
  learner_id    TEXT NOT NULL,
  course_slug   TEXT NOT NULL,
  source        TEXT NOT NULL CHECK (source IN ('purchase','manual')),
  purchase_id   TEXT,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  revoke_source TEXT CHECK (revoke_source IN ('refund','admin')),
  email_hash    TEXT,
  granted_at    INTEGER NOT NULL,
  revoked_at    INTEGER,
  updated_at    INTEGER NOT NULL,
  UNIQUE (learner_id, course_slug)
);
CREATE INDEX IF NOT EXISTS idx_learning_entitlements_course ON learning_entitlements(course_slug, status);
CREATE INDEX IF NOT EXISTS idx_learning_entitlements_email ON learning_entitlements(email_hash, course_slug);

-- Access history. Never updated or deleted by application code except the learner-deletion path.
CREATE TABLE IF NOT EXISTS learning_entitlement_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          INTEGER NOT NULL,
  learner_id  TEXT,
  course_slug TEXT NOT NULL,
  purchase_id TEXT,
  actor       TEXT NOT NULL,                       -- system:paypal | system:reconcile | admin:<email>
  action      TEXT NOT NULL,                       -- activate | revoke | restore | grant | relink | skipped
  reason      TEXT
);
CREATE INDEX IF NOT EXISTS idx_learning_ent_events_learner ON learning_entitlement_events(learner_id, at);
CREATE INDEX IF NOT EXISTS idx_learning_ent_events_purchase ON learning_entitlement_events(purchase_id);

-- Webhook state for premium orders. An event is "processed" only after its effects have committed,
-- so a crash between receipt and completion leaves it retryable (unlike learning_webhook_events).
CREATE TABLE IF NOT EXISTS learning_premium_events (
  event_id     TEXT PRIMARY KEY,
  event_type   TEXT NOT NULL,
  order_id     TEXT,
  received_at  INTEGER NOT NULL,
  processed_at INTEGER,
  attempts     INTEGER NOT NULL DEFAULT 1,
  last_error   TEXT
);
CREATE INDEX IF NOT EXISTS idx_learning_premium_events_pending ON learning_premium_events(processed_at, received_at);
