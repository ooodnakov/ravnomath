-- 0021_notes_curriculum_meta.sql
-- Add optional school grade (5..11) and curriculum subject metadata to lessons (notes).

ALTER TABLE notes ADD COLUMN IF NOT EXISTS grade smallint;
ALTER TABLE notes ADD COLUMN IF NOT EXISTS subject text NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS notes_grade_subject_idx
  ON notes (grade, subject, sort_order);
