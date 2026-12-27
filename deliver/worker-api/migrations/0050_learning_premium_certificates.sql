-- Premium certificates share the existing certificate identity, PDF and public verification pipeline.
-- Free Learning rows remain source='free'; Premium rows are tied to the exact published course and exam digests.
ALTER TABLE learning_certificates
  ADD COLUMN certificate_source TEXT NOT NULL DEFAULT 'free'
  CHECK (certificate_source IN ('free', 'premium'));

ALTER TABLE learning_certificates ADD COLUMN course_sha256 TEXT;
ALTER TABLE learning_certificates ADD COLUMN exam_sha256 TEXT;

CREATE INDEX IF NOT EXISTS idx_learning_cert_source_learner
  ON learning_certificates(certificate_source, learner_id, issued_at DESC);
