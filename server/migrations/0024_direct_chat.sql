-- 0024_direct_chat: direct teacher-student chat messages

CREATE TABLE IF NOT EXISTS chat_messages (
  id text PRIMARY KEY,
  teacher_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  student_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sender_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body text NOT NULL,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_pair_created
  ON chat_messages (teacher_id, student_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_chat_messages_unread_student
  ON chat_messages (student_id, read_at)
  WHERE read_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_chat_messages_unread_teacher
  ON chat_messages (teacher_id, read_at)
  WHERE read_at IS NULL;
