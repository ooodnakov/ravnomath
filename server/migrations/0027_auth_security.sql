-- 0027_auth_security: separate telegram_contact, version credentials for password reset invalidation, and bind push subscriptions to sessions

ALTER TABLE users ADD COLUMN IF NOT EXISTS telegram_contact text NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS credentials_version integer NOT NULL DEFAULT 1;
ALTER TABLE password_reset_tokens ADD COLUMN IF NOT EXISTS credentials_version integer NOT NULL DEFAULT 1;
ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS session_id text REFERENCES sessions(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_session_id
  ON push_subscriptions (session_id);

-- Migrate any legacy non-numeric profile-entered handles out of telegram_id into telegram_contact
UPDATE users
SET telegram_contact = CASE
      WHEN telegram_contact = '' THEN telegram_id
      ELSE telegram_contact
    END,
    telegram_id = NULL
WHERE telegram_id IS NOT NULL
  AND telegram_id <> ''
  AND telegram_id !~ '^[0-9]+$'
  AND LOWER(email) NOT LIKE '%@telegram.local';
