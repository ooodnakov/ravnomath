-- 0009_email_verification: email_verified_at on users and one-time email verification tokens

ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at timestamptz;

-- Grandfather already-registered non-Telegram accounts prior to enabling email confirmation
UPDATE users
SET email_verified_at = created_at
WHERE email_verified_at IS NULL
  AND LOWER(email) NOT LIKE '%@telegram.local'
  AND created_at < now() - interval '1 second';

CREATE TABLE IF NOT EXISTS email_verification_tokens (
  token_hash text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email text NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_email_verification_tokens_user_id
  ON email_verification_tokens (user_id, created_at DESC);
