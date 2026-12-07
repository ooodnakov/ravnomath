-- 0017_ocr_results.sql
-- Asynchronous whole-work OCR runs and per-question extracted solutions/answers/bboxes.

CREATE TABLE IF NOT EXISTS submission_ocr_runs (
  id text PRIMARY KEY,
  submission_id text NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  job_id text REFERENCES jobs(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'processing', 'done', 'failed')),
  model text NOT NULL DEFAULT '',
  worker_id text NOT NULL DEFAULT '',
  matches jsonb NOT NULL DEFAULT '[]'::jsonb,
  raw_pages jsonb NOT NULL DEFAULT '[]'::jsonb,
  error text,
  duration_ms integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_submission_ocr_runs_submission_created
  ON submission_ocr_runs (submission_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_submission_ocr_runs_job_id
  ON submission_ocr_runs (job_id)
  WHERE job_id IS NOT NULL;
