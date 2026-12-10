-- 0028_assignments_archive: soft-archive assignments with submissions and preserve submitted attachments

ALTER TABLE assignments ADD COLUMN IF NOT EXISTS archived_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_assignments_student_active
  ON assignments (student_id, archived_at)
  WHERE archived_at IS NULL;

DO $$
DECLARE
  fk_record RECORD;
BEGIN
  FOR fk_record IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_class ref ON ref.oid = c.confrelid
    WHERE t.relname = 'submission_attachments'
      AND ref.relname = 'assignments'
      AND c.contype = 'f'
      AND c.confdeltype <> 'n'
  LOOP
    EXECUTE format('ALTER TABLE submission_attachments DROP CONSTRAINT %I', fk_record.conname);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_class ref ON ref.oid = c.confrelid
    WHERE t.relname = 'submission_attachments'
      AND ref.relname = 'assignments'
      AND c.contype = 'f'
      AND c.confdeltype = 'n'
  ) THEN
    ALTER TABLE submission_attachments
      ADD CONSTRAINT submission_attachments_assignment_id_fkey
      FOREIGN KEY (assignment_id) REFERENCES assignments(id) ON DELETE SET NULL;
  END IF;
END $$;

ALTER TABLE submission_attachments
  DROP CONSTRAINT IF EXISTS submission_attachments_target_check;

ALTER TABLE submission_attachments
  ADD CONSTRAINT submission_attachments_target_check
  CHECK (assignment_id IS NOT NULL OR homework_id IS NOT NULL OR submission_id IS NOT NULL);
