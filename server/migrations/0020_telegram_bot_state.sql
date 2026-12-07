-- 0020_telegram_bot_state.sql
-- Telegram bot upload-target sessions, deep-link binding tokens, and webhook update_id deduplication.

CREATE TABLE IF NOT EXISTS telegram_bot_sessions (
  user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  target_kind text CHECK (target_kind IN ('assignment', 'homework')),
  target_id text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS telegram_link_tokens (
  token_hash text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_telegram_link_tokens_user_created
  ON telegram_link_tokens (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS telegram_processed_updates (
  update_id bigint PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_telegram_processed_updates_created
  ON telegram_processed_updates (created_at);
