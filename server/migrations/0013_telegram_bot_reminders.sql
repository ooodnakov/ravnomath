-- 0013_telegram_bot_reminders: user telegram_reminders preference and reminder_log deduplication table

ALTER TABLE users ADD COLUMN IF NOT EXISTS telegram_reminders boolean NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS reminder_log (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL,
  ref_id text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id, kind, ref_id)
);

CREATE INDEX IF NOT EXISTS idx_reminder_log_user_sent_at
  ON reminder_log (user_id, sent_at DESC);
