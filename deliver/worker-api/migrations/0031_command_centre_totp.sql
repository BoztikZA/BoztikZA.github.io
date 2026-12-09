-- Command Centre TOTP. The secret is AES-GCM encrypted by the Worker before storage.
CREATE TABLE IF NOT EXISTS admin_totp (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  secret_ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  enrolled_at INTEGER NOT NULL,
  last_counter INTEGER NOT NULL DEFAULT -1
);

CREATE TABLE IF NOT EXISTS admin_totp_enrollments (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  secret_ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
