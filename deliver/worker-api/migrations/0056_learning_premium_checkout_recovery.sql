-- Persist a lease for retries of ambiguous PayPal Orders v2 create requests.
-- The lease serializes retries; the application stops automatic retries before PayPal's
-- documented six-hour idempotency-key retention expires.
ALTER TABLE learning_purchases ADD COLUMN checkout_create_token TEXT;
ALTER TABLE learning_purchases ADD COLUMN checkout_create_until INTEGER;
ALTER TABLE learning_purchases ADD COLUMN checkout_create_origin TEXT;
