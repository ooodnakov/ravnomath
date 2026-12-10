-- 0026_homework_core_hardening.sql
-- Explicit homework public visibility, pinned homework snapshot on submissions,
-- idempotent submission keys, single-record manual FSRS mastery, and claim-scoped OCR jobs.

ALTER TABLE homework ADD COLUMN IF NOT EXISTS is_public boolean NOT NULL DEFAULT false;

UPDATE homework
SET is_public = true
WHERE id = 'initial-homework-01' AND is_public = false;

ALTER TABLE notes ADD COLUMN IF NOT EXISTS is_public boolean NOT NULL DEFAULT true;

UPDATE notes
SET is_public = false
WHERE module_id IS NOT NULL AND is_public = true;

ALTER TABLE submissions ADD COLUMN IF NOT EXISTS homework_snapshot jsonb;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS idempotency_scope text;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS idempotency_key text;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS manual_mastery_recorded_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS idx_submissions_idempotency
  ON submissions (idempotency_scope, idempotency_key)
  WHERE idempotency_scope IS NOT NULL AND idempotency_key IS NOT NULL;

UPDATE submissions
SET manual_mastery_recorded_at = COALESCE(reviewed_at, created_at)
WHERE status = 'reviewed' AND manual_mastery_recorded_at IS NULL;

UPDATE plan_items
SET status = 'done'
WHERE status = 'reviewed';

ALTER TABLE jobs ADD COLUMN IF NOT EXISTS claim_token text;

ALTER TABLE submission_ocr_runs ADD COLUMN IF NOT EXISTS attempt integer NOT NULL DEFAULT 1;
ALTER TABLE submission_ocr_runs ADD COLUMN IF NOT EXISTS claim_token text;

CREATE INDEX IF NOT EXISTS idx_submission_ocr_runs_job_attempt
  ON submission_ocr_runs (job_id, attempt);
