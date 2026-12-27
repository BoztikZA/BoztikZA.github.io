-- Boztik Learning Premium: metadata for PRIVATE content stored in R2 under learning-premium/.
-- The bytes live in R2 only. This table records what is currently published, its hash and size, and who published it.

CREATE TABLE IF NOT EXISTS learning_premium_content (
  course_slug  TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('course','exam','workbook')),
  r2_key       TEXT NOT NULL,
  sha256       TEXT NOT NULL,
  size_bytes   INTEGER NOT NULL,
  version      INTEGER NOT NULL DEFAULT 1,
  published_at INTEGER NOT NULL,
  published_by TEXT NOT NULL,
  PRIMARY KEY (course_slug, kind)
);

-- One row per workbook download. Kept for abuse review; pruned by the retention job (not yet implemented).
CREATE TABLE IF NOT EXISTS learning_workbook_downloads (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          INTEGER NOT NULL,
  learner_id  TEXT,
  course_slug TEXT NOT NULL,
  bytes       INTEGER NOT NULL,
  sha256      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_learning_workbook_downloads_learner ON learning_workbook_downloads(learner_id, at);
