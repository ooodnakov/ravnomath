-- 0022_question_bank_rich_meta.sql
-- Add curriculum metadata, tags, source, deduplication fingerprint, and verification flag to question_bank.

ALTER TABLE question_bank ADD COLUMN IF NOT EXISTS grade smallint;
ALTER TABLE question_bank ADD COLUMN IF NOT EXISTS subject text NOT NULL DEFAULT '';
ALTER TABLE question_bank ADD COLUMN IF NOT EXISTS tags jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE question_bank ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT '';
ALTER TABLE question_bank ADD COLUMN IF NOT EXISTS fingerprint text;
ALTER TABLE question_bank ADD COLUMN IF NOT EXISTS verified boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_question_bank_grade_subject
  ON question_bank (grade, subject);

CREATE INDEX IF NOT EXISTS idx_question_bank_verified
  ON question_bank (verified);

CREATE UNIQUE INDEX IF NOT EXISTS idx_question_bank_fingerprint_unique
  ON question_bank (fingerprint)
  WHERE fingerprint IS NOT NULL AND fingerprint <> '';
