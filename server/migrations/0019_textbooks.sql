-- 0019_textbooks.sql
-- Textbooks registry and lesson-to-textbook citation links.

CREATE TABLE IF NOT EXISTS textbooks (
  id text PRIMARY KEY,
  title text NOT NULL,
  authors text NOT NULL DEFAULT '',
  grade text NOT NULL DEFAULT '',
  year int,
  subject text NOT NULL DEFAULT 'Математика',
  publisher text NOT NULL DEFAULT '',
  url text NOT NULL DEFAULT '',
  sort_order int NOT NULL DEFAULT 100,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS note_textbooks (
  note_id text NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  textbook_id text NOT NULL REFERENCES textbooks(id) ON DELETE CASCADE,
  section text NOT NULL DEFAULT '',
  pages text NOT NULL DEFAULT '',
  sort_order int NOT NULL DEFAULT 0,
  PRIMARY KEY (note_id, textbook_id, section)
);

CREATE INDEX IF NOT EXISTS note_textbooks_textbook_idx
  ON note_textbooks (textbook_id);

CREATE INDEX IF NOT EXISTS note_textbooks_note_idx
  ON note_textbooks (note_id, sort_order);
