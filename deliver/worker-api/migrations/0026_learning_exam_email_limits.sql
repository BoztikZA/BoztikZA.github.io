-- Boztik Learning Hub — verified-email attempt controls for Courses 4–6.
-- Additive only. Apply deliberately after code review and approval.
-- Email identity is stored as a keyed HMAC, never as a second plaintext email copy.
-- Verification codes are HMACed, expire after 15 minutes, allow five guesses and are single-use.

ALTER TABLE learning_certificates
  ADD COLUMN certificate_wording TEXT NOT NULL DEFAULT 'achievement'
  CHECK (certificate_wording IN ('achievement', 'completion'));

CREATE TABLE IF NOT EXISTS learning_verified_emails (
  email_hash   TEXT PRIMARY KEY CHECK (length(email_hash) = 64),
  email_hint   TEXT NOT NULL,
  verified_at  INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_learning_verified_emails_used ON learning_verified_emails(last_used_at);

CREATE TABLE IF NOT EXISTS learning_learner_emails (
  learner_id  TEXT NOT NULL REFERENCES learning_learners(id) ON DELETE CASCADE,
  email_hash  TEXT NOT NULL REFERENCES learning_verified_emails(email_hash) ON DELETE CASCADE,
  verified_at INTEGER NOT NULL,
  PRIMARY KEY (learner_id, email_hash)
);
CREATE INDEX IF NOT EXISTS idx_learning_learner_emails_hash ON learning_learner_emails(email_hash);

CREATE TABLE IF NOT EXISTS learning_email_verifications (
  id              TEXT PRIMARY KEY,
  learner_id      TEXT NOT NULL REFERENCES learning_learners(id) ON DELETE CASCADE,
  email_hash      TEXT NOT NULL CHECK (length(email_hash) = 64),
  email_hint      TEXT NOT NULL,
  code_hash       TEXT NOT NULL CHECK (length(code_hash) = 64),
  expires_at      INTEGER NOT NULL,
  failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts BETWEEN 0 AND 5),
  sent_at         INTEGER NOT NULL,
  created_at      INTEGER NOT NULL,
  UNIQUE (learner_id, email_hash)
);
CREATE INDEX IF NOT EXISTS idx_learning_email_verifications_expiry ON learning_email_verifications(expires_at);

CREATE TABLE IF NOT EXISTS learning_exam_ledger (
  email_hash  TEXT NOT NULL REFERENCES learning_verified_emails(email_hash) ON DELETE CASCADE,
  course_slug TEXT NOT NULL,
  attempt_id  TEXT NOT NULL UNIQUE REFERENCES learning_attempts(id) ON DELETE CASCADE,
  started_at  INTEGER NOT NULL,
  PRIMARY KEY (email_hash, course_slug, attempt_id)
);
CREATE INDEX IF NOT EXISTS idx_learning_exam_ledger_email_course ON learning_exam_ledger(email_hash, course_slug, started_at);
