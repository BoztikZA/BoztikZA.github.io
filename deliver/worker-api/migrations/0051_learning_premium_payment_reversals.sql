-- Track PayPal capture reversals separately from customer refunds.
-- Existing purchase rows retain their original payment amounts; net revenue subtracts both refunds and reversals.
ALTER TABLE learning_purchases ADD COLUMN reversed_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE learning_purchases ADD COLUMN reversed_at INTEGER;

-- Extend the entitlement revocation source without conflating a payment reversal with a refund.
CREATE TABLE learning_entitlements_reversal_new (
  id            TEXT PRIMARY KEY,
  learner_id    TEXT NOT NULL,
  course_slug   TEXT NOT NULL,
  source        TEXT NOT NULL CHECK (source IN ('purchase','manual')),
  purchase_id   TEXT,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  revoke_source TEXT CHECK (revoke_source IN ('refund','admin','reversal')),
  email_hash    TEXT,
  granted_at    INTEGER NOT NULL,
  revoked_at    INTEGER,
  updated_at    INTEGER NOT NULL,
  UNIQUE (learner_id, course_slug)
);
INSERT INTO learning_entitlements_reversal_new
  (id, learner_id, course_slug, source, purchase_id, status, revoke_source, email_hash, granted_at, revoked_at, updated_at)
SELECT id, learner_id, course_slug, source, purchase_id, status, revoke_source, email_hash, granted_at, revoked_at, updated_at
  FROM learning_entitlements;
DROP TABLE learning_entitlements;
ALTER TABLE learning_entitlements_reversal_new RENAME TO learning_entitlements;
CREATE INDEX IF NOT EXISTS idx_learning_entitlements_course ON learning_entitlements(course_slug, status);
CREATE INDEX IF NOT EXISTS idx_learning_entitlements_email ON learning_entitlements(email_hash, course_slug);
