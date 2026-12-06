-- 0012_fsrs_practice: support self-generated FSRS weak-topic practice assignments

ALTER TABLE assignments
  ADD COLUMN IF NOT EXISTS source_kind text NOT NULL DEFAULT 'teacher';

ALTER TABLE assignments
  ALTER COLUMN teacher_id DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'assignments_source_kind_check'
  ) THEN
    ALTER TABLE assignments
      ADD CONSTRAINT assignments_source_kind_check
      CHECK (source_kind IN ('teacher', 'fsrs_practice'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_assignments_student_source
  ON assignments(student_id, source_kind);
