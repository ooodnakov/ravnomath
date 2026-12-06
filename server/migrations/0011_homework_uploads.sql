-- 0011_homework_uploads: allow homework-scoped draft attachments and QR upload tokens

ALTER TABLE submission_attachments
  ADD COLUMN IF NOT EXISTS homework_id text REFERENCES homework(id) ON DELETE CASCADE;

ALTER TABLE submission_attachments
  ALTER COLUMN assignment_id DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'submission_attachments_target_check'
  ) THEN
    ALTER TABLE submission_attachments
      ADD CONSTRAINT submission_attachments_target_check
      CHECK (assignment_id IS NOT NULL OR homework_id IS NOT NULL);
  END IF;
END $$;

ALTER TABLE qr_upload_tokens
  ADD COLUMN IF NOT EXISTS homework_id text REFERENCES homework(id) ON DELETE CASCADE;

ALTER TABLE qr_upload_tokens
  ALTER COLUMN assignment_id DROP NOT NULL;

ALTER TABLE qr_upload_tokens
  ALTER COLUMN question_id SET DEFAULT '';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'qr_upload_tokens_target_check'
  ) THEN
    ALTER TABLE qr_upload_tokens
      ADD CONSTRAINT qr_upload_tokens_target_check
      CHECK (assignment_id IS NOT NULL OR homework_id IS NOT NULL);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_submission_attachments_uploader_homework_draft
  ON submission_attachments(uploader_id, homework_id)
  WHERE submission_id IS NULL;
