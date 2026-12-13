-- Learner reviews and course ideas are separate records with separate moderation.
-- Reviews are private by default and are only public after explicit consent + admin approval.
CREATE TABLE IF NOT EXISTS learning_reviews (
  id TEXT PRIMARY KEY,
  learner_id TEXT NOT NULL REFERENCES learning_learners(id) ON DELETE CASCADE,
  course_slug TEXT NOT NULL,
  overall_rating INTEGER NOT NULL CHECK (overall_rating BETWEEN 1 AND 5),
  course_quality_rating INTEGER NOT NULL CHECK (course_quality_rating BETWEEN 1 AND 5),
  learning_experience_rating INTEGER NOT NULL CHECK (learning_experience_rating BETWEEN 1 AND 5),
  practical_usefulness_rating INTEGER NOT NULL CHECK (practical_usefulness_rating BETWEEN 1 AND 5),
  review_text TEXT NOT NULL,
  display_mode TEXT NOT NULL CHECK (display_mode IN ('anonymous','first_name','display_name')),
  display_name TEXT,
  publish_consent INTEGER NOT NULL DEFAULT 0 CHECK (publish_consent IN (0,1)),
  achievement_consent INTEGER NOT NULL DEFAULT 0 CHECK (achievement_consent IN (0,1)),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','private','approved','rejected','withdrawn')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  reviewed_at INTEGER,
  reviewed_by TEXT,
  review_note TEXT,
  UNIQUE (learner_id, course_slug)
);
CREATE INDEX IF NOT EXISTS idx_learning_reviews_public ON learning_reviews(status, publish_consent, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_learning_reviews_course ON learning_reviews(course_slug, status);

CREATE TABLE IF NOT EXISTS learning_course_requests (
  id TEXT PRIMARY KEY,
  suggestion TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','considering','planned','declined')),
  submitted_at INTEGER NOT NULL,
  reviewed_at INTEGER,
  reviewed_by TEXT,
  admin_note TEXT
);
CREATE INDEX IF NOT EXISTS idx_learning_course_requests_status ON learning_course_requests(status, submitted_at DESC);
