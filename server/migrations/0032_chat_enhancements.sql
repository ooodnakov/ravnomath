-- 0032_chat_enhancements: group chat, context refs, mentions, group reads, and telegram message links

ALTER TABLE chat_messages ALTER COLUMN teacher_id DROP NOT NULL;
ALTER TABLE chat_messages ALTER COLUMN student_id DROP NOT NULL;

ALTER TABLE chat_messages
  ADD COLUMN IF NOT EXISTS group_id text REFERENCES student_groups(id) ON DELETE CASCADE;
ALTER TABLE chat_messages
  ADD COLUMN IF NOT EXISTS context_ref jsonb;
ALTER TABLE chat_messages
  ADD COLUMN IF NOT EXISTS mentions jsonb NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    WHERE t.relname = 'chat_messages'
      AND c.conname = 'chat_messages_scope_check'
  ) THEN
    ALTER TABLE chat_messages
      ADD CONSTRAINT chat_messages_scope_check
      CHECK (
        (group_id IS NOT NULL AND student_id IS NULL)
        OR (group_id IS NULL AND teacher_id IS NOT NULL AND student_id IS NOT NULL)
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_chat_messages_group_created_id
  ON chat_messages (group_id, created_at DESC, id DESC)
  WHERE group_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS chat_group_reads (
  group_id text NOT NULL REFERENCES student_groups(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, user_id)
);

CREATE TABLE IF NOT EXISTS telegram_chat_message_links (
  telegram_chat_id text NOT NULL,
  telegram_message_id bigint NOT NULL,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  peer_id text,
  group_id text REFERENCES student_groups(id) ON DELETE CASCADE,
  chat_message_id text REFERENCES chat_messages(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (telegram_chat_id, telegram_message_id)
);

CREATE INDEX IF NOT EXISTS idx_telegram_chat_message_links_user_created
  ON telegram_chat_message_links (user_id, created_at DESC);
