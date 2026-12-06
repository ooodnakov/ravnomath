-- 0006_profile_and_lesson_notes: grammatical gender, grade, and personal lesson notes

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS grammatical_gender text NOT NULL DEFAULT 'neutral'
  CHECK (grammatical_gender IN ('female', 'male', 'neutral'));

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS grade text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS lesson_notes (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  note_id text NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  content text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_lesson_notes_user_note
  ON lesson_notes(user_id, note_id, updated_at DESC);
