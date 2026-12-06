-- 0008_telegram_auth: telegram_username, unique telegram_id, and OIDC state/PKCE records

ALTER TABLE users ADD COLUMN IF NOT EXISTS telegram_username text NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_telegram_id_unique
  ON users (telegram_id)
  WHERE telegram_id IS NOT NULL AND telegram_id <> '';

CREATE TABLE IF NOT EXISTS telegram_oidc_states (
  state_hash text PRIMARY KEY,
  purpose text NOT NULL CHECK (purpose IN ('login', 'link', 'register')),
  code_verifier text NOT NULL,
  nonce text NOT NULL,
  redirect_uri text NOT NULL,
  next_path text NOT NULL DEFAULT '',
  target_user_id text REFERENCES users(id) ON DELETE CASCADE,
  invite_code_hash text,
  grammatical_gender text NOT NULL DEFAULT 'neutral' CHECK (grammatical_gender IN ('female', 'male', 'neutral')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_telegram_oidc_states_expires_at
  ON telegram_oidc_states (expires_at);
