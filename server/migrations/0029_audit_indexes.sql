-- 0029_audit_indexes: hot-path query indexes across core, queue, OCR, and chat tables

CREATE INDEX IF NOT EXISTS idx_users_lower_email
  ON users (LOWER(email));

CREATE INDEX IF NOT EXISTS idx_question_bank_lower_topic
  ON question_bank (LOWER(topic));

CREATE INDEX IF NOT EXISTS idx_submissions_homework_id
  ON submissions (homework_id);

CREATE INDEX IF NOT EXISTS idx_submissions_status_created
  ON submissions (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_assignments_homework_id
  ON assignments (homework_id);

CREATE INDEX IF NOT EXISTS idx_assignments_active_due_at
  ON assignments (due_at)
  WHERE archived_at IS NULL AND due_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_notes_module_id
  ON notes (module_id);

CREATE INDEX IF NOT EXISTS idx_notes_source
  ON notes (source);

CREATE INDEX IF NOT EXISTS idx_plan_items_assignment_id
  ON plan_items (assignment_id);

CREATE INDEX IF NOT EXISTS idx_plan_items_lesson_id
  ON plan_items (lesson_id);

CREATE INDEX IF NOT EXISTS idx_jobs_queue_status_run_at
  ON jobs (queue, status, run_at);

CREATE INDEX IF NOT EXISTS idx_jobs_running_locked_at
  ON jobs (status, locked_at)
  WHERE status = 'running';

CREATE INDEX IF NOT EXISTS idx_topic_mastery_next_review_at
  ON topic_mastery (next_review_at);

CREATE INDEX IF NOT EXISTS idx_submission_attachments_storage_key
  ON submission_attachments (storage_key);

CREATE INDEX IF NOT EXISTS idx_submission_attachments_uploader_id
  ON submission_attachments (uploader_id);

CREATE INDEX IF NOT EXISTS idx_submission_ocr_runs_status_created
  ON submission_ocr_runs (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_chat_messages_pair_created_id
  ON chat_messages (teacher_id, student_id, created_at DESC, id DESC);
