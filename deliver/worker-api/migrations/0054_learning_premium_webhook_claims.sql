-- Atomically claim Premium webhook events so simultaneous PayPal retries do not
-- independently reconcile the same event. Expired claims are recoverable after a crash.
ALTER TABLE learning_premium_events ADD COLUMN processing_token TEXT;
ALTER TABLE learning_premium_events ADD COLUMN processing_until INTEGER;

CREATE INDEX IF NOT EXISTS idx_learning_premium_events_claim
  ON learning_premium_events(processing_until, received_at)
  WHERE processed_at IS NULL;
