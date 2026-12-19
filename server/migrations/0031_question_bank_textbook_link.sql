-- 0031_question_bank_textbook_link.sql
-- Add optional textbook attribution metadata to question_bank.

ALTER TABLE question_bank ADD COLUMN IF NOT EXISTS textbook_id text;
ALTER TABLE question_bank ADD COLUMN IF NOT EXISTS section_ref text;
ALTER TABLE question_bank ADD COLUMN IF NOT EXISTS exercise_number text;

CREATE INDEX IF NOT EXISTS idx_question_bank_textbook_id
  ON question_bank (textbook_id)
  WHERE textbook_id IS NOT NULL AND textbook_id <> '';
