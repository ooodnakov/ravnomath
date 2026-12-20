-- AnyMath full reference schema (mirrors server/migrations/0001..0032)

CREATE TABLE IF NOT EXISTS schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

-- 0001_baseline
CREATE TABLE IF NOT EXISTS homework (
  id text PRIMARY KEY,
  title text NOT NULL,
  data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS submissions (
  id text PRIMARY KEY,
  homework_id text NOT NULL REFERENCES homework(id),
  answers jsonb NOT NULL,
  results jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE submissions ADD COLUMN IF NOT EXISTS skipped jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS self_checks jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS hints_opened jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS comments jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS notes (
  id text PRIMARY KEY,
  title text NOT NULL,
  topic text NOT NULL DEFAULT '',
  summary text NOT NULL DEFAULT '',
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE notes ADD COLUMN IF NOT EXISTS sort_order integer NOT NULL DEFAULT 1000;
ALTER TABLE notes ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'db';
ALTER TABLE notes ADD COLUMN IF NOT EXISTS content_hash text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS app_meta (
  key text PRIMARY KEY,
  value text NOT NULL
);

-- 0002_users_auth
CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY,
  email text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  full_name text NOT NULL,
  role text NOT NULL CHECK (role IN ('student', 'teacher', 'admin')),
  telegram_id text,
  telegram_username text NOT NULL DEFAULT '',
  email_verified_at timestamptz,
  timezone text NOT NULL DEFAULT 'Europe/Moscow',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text UNIQUE NOT NULL,
  user_agent text NOT NULL DEFAULT '',
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS invites (
  id text PRIMARY KEY,
  code_hash text UNIQUE NOT NULL,
  code_preview text NOT NULL DEFAULT '',
  role text NOT NULL CHECK (role IN ('student', 'teacher')),
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  teacher_id text REFERENCES users(id) ON DELETE SET NULL,
  course_id text,
  max_uses integer NOT NULL DEFAULT 1,
  used_count integer NOT NULL DEFAULT 0,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS teacher_students (
  teacher_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  student_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (teacher_id, student_id)
);

CREATE TABLE IF NOT EXISTS mcp_tokens (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label text NOT NULL,
  token_hash text UNIQUE NOT NULL,
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_teacher_students_student_id ON teacher_students(student_id);
CREATE INDEX IF NOT EXISTS idx_mcp_tokens_user_id ON mcp_tokens(user_id);

-- 0003_courses_plans_assignments
CREATE TABLE IF NOT EXISTS courses (
  id text PRIMARY KEY,
  slug text UNIQUE NOT NULL,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  grade_range text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'active',
  owner_id text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS modules (
  id text PRIMARY KEY,
  course_id text NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  title text NOT NULL,
  topic text NOT NULL DEFAULT '',
  sort_order integer NOT NULL DEFAULT 100,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE notes ADD COLUMN IF NOT EXISTS module_id text REFERENCES modules(id) ON DELETE SET NULL;

ALTER TABLE homework ADD COLUMN IF NOT EXISTS module_id text REFERENCES modules(id) ON DELETE SET NULL;
ALTER TABLE homework ADD COLUMN IF NOT EXISTS grading_mode text NOT NULL DEFAULT 'auto';
ALTER TABLE homework ADD COLUMN IF NOT EXISTS allow_attachments boolean NOT NULL DEFAULT true;
ALTER TABLE homework ADD COLUMN IF NOT EXISTS created_by text REFERENCES users(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS enrollments (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_id text NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  teacher_id text REFERENCES users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id, course_id)
);

CREATE TABLE IF NOT EXISTS study_plans (
  id text PRIMARY KEY,
  student_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  teacher_id text REFERENCES users(id) ON DELETE SET NULL,
  title text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS plan_items (
  id text PRIMARY KEY,
  plan_id text NOT NULL REFERENCES study_plans(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('lesson', 'assignment', 'milestone')),
  lesson_id text REFERENCES notes(id) ON DELETE SET NULL,
  assignment_id text,
  title text NOT NULL,
  due_at timestamptz,
  sort_order integer NOT NULL DEFAULT 100,
  status text NOT NULL DEFAULT 'todo',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS assignments (
  id text PRIMARY KEY,
  student_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  homework_id text NOT NULL REFERENCES homework(id) ON DELETE CASCADE,
  teacher_id text REFERENCES users(id) ON DELETE SET NULL,
  title_override text NOT NULL DEFAULT '',
  due_at timestamptz,
  max_attempts integer NOT NULL DEFAULT 3,
  status text NOT NULL DEFAULT 'todo',
  show_answers_after_review boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS drafts (
  assignment_id text NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  student_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (assignment_id, student_id)
);

CREATE TABLE IF NOT EXISTS lesson_progress (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  lesson_id text NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'reading',
  scroll_pct integer NOT NULL DEFAULT 0,
  bookmarks jsonb NOT NULL DEFAULT '[]'::jsonb,
  completed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, lesson_id)
);

ALTER TABLE submissions ADD COLUMN IF NOT EXISTS student_id text REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS assignment_id text REFERENCES assignments(id) ON DELETE SET NULL;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS attempt_no integer NOT NULL DEFAULT 1;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'submitted';
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS auto_score numeric;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS manual_score numeric;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS max_score numeric;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS summary_comment text NOT NULL DEFAULT '';
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_modules_course_id ON modules(course_id);
CREATE INDEX IF NOT EXISTS idx_enrollments_user_id ON enrollments(user_id);
CREATE INDEX IF NOT EXISTS idx_study_plans_student_id ON study_plans(student_id);
CREATE INDEX IF NOT EXISTS idx_plan_items_plan_id ON plan_items(plan_id);
CREATE INDEX IF NOT EXISTS idx_assignments_student_id ON assignments(student_id);
CREATE INDEX IF NOT EXISTS idx_assignments_teacher_id ON assignments(teacher_id);
CREATE INDEX IF NOT EXISTS idx_submissions_student_id ON submissions(student_id);
CREATE INDEX IF NOT EXISTS idx_submissions_assignment_id ON submissions(assignment_id);

-- 0004_media_reviews_annotations
CREATE TABLE IF NOT EXISTS submission_attachments (
  id text PRIMARY KEY,
  submission_id text REFERENCES submissions(id) ON DELETE CASCADE,
  assignment_id text REFERENCES assignments(id) ON DELETE CASCADE,
  question_id text NOT NULL DEFAULT '',
  uploader_id text REFERENCES users(id) ON DELETE SET NULL,
  storage_key text NOT NULL,
  original_name text NOT NULL DEFAULT '',
  mime_type text NOT NULL,
  size_bytes integer NOT NULL,
  width integer,
  height integer,
  page_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS submission_reviews (
  id text PRIMARY KEY,
  submission_id text NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  reviewer_id text REFERENCES users(id) ON DELETE SET NULL,
  question_id text NOT NULL,
  verdict text NOT NULL CHECK (verdict IN ('correct', 'partial', 'incorrect', 'revision')),
  points numeric NOT NULL DEFAULT 0,
  max_points numeric NOT NULL DEFAULT 1,
  comment_md text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(submission_id, question_id)
);

CREATE TABLE IF NOT EXISTS attachment_annotations (
  id text PRIMARY KEY,
  attachment_id text NOT NULL REFERENCES submission_attachments(id) ON DELETE CASCADE,
  author_id text REFERENCES users(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('pin', 'rect')),
  geometry jsonb NOT NULL,
  comment_md text NOT NULL DEFAULT '',
  color text NOT NULL DEFAULT '#1f4fd8',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS qr_upload_tokens (
  token_hash text PRIMARY KEY,
  assignment_id text NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  question_id text NOT NULL,
  student_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_submission_attachments_submission_id ON submission_attachments(submission_id);
CREATE INDEX IF NOT EXISTS idx_submission_attachments_assignment_id ON submission_attachments(assignment_id);
CREATE INDEX IF NOT EXISTS idx_submission_reviews_submission_id ON submission_reviews(submission_id);
CREATE INDEX IF NOT EXISTS idx_attachment_annotations_attachment_id ON attachment_annotations(attachment_id);

-- 0005_mastery_notifications_jobs_bank
CREATE TABLE IF NOT EXISTS topic_mastery (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  topic text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  correct integer NOT NULL DEFAULT 0,
  stability numeric NOT NULL DEFAULT 1.0,
  difficulty numeric NOT NULL DEFAULT 5.0,
  mastery_score numeric NOT NULL DEFAULT 0,
  last_practiced_at timestamptz NOT NULL DEFAULT now(),
  next_review_at timestamptz,
  PRIMARY KEY (user_id, topic)
);

CREATE TABLE IF NOT EXISTS notifications (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL,
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  link text NOT NULL DEFAULT '',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS jobs (
  id text PRIMARY KEY,
  queue text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  run_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS question_bank (
  id text PRIMARY KEY,
  topic text NOT NULL DEFAULT '',
  difficulty integer NOT NULL DEFAULT 2,
  question jsonb NOT NULL,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS entitlements (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope_type text NOT NULL,
  scope_id text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'active',
  starts_at timestamptz NOT NULL DEFAULT now(),
  ends_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_log (
  id text PRIMARY KEY,
  actor_id text REFERENCES users(id) ON DELETE SET NULL,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL DEFAULT '',
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications(user_id, read_at);
CREATE INDEX IF NOT EXISTS idx_jobs_status_run_at ON jobs(status, run_at);
CREATE INDEX IF NOT EXISTS idx_question_bank_topic ON question_bank(topic);
CREATE INDEX IF NOT EXISTS idx_entitlements_user_scope ON entitlements(user_id, scope_type, scope_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_actor_id ON audit_log(actor_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_entity ON audit_log(entity_type, entity_id);

-- 0006_profile_and_lesson_notes
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS grammatical_gender text NOT NULL DEFAULT 'neutral'
  CHECK (grammatical_gender IN ('female', 'male', 'neutral'));

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS grade text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS lesson_notes (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  note_id text NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  content text NOT NULL DEFAULT '',
  quote text NOT NULL DEFAULT '',
  prefix text NOT NULL DEFAULT '',
  suffix text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_lesson_notes_user_note
  ON lesson_notes(user_id, note_id, updated_at DESC);

-- 0008_telegram_auth
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS telegram_username text NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_telegram_id_unique
  ON users (telegram_id)
  WHERE telegram_id IS NOT NULL AND telegram_id <> '';

CREATE TABLE IF NOT EXISTS telegram_oidc_states (
  state_hash text PRIMARY KEY,
  purpose text NOT NULL CHECK (purpose IN ('login', 'link', 'register')),
  code_verifier text NOT NULL,
  nonce text NOT NULL,
  redirect_uri text NOT NULL,
  next_path text NOT NULL DEFAULT '',
  target_user_id text REFERENCES users(id) ON DELETE CASCADE,
  invite_code_hash text,
  grammatical_gender text NOT NULL DEFAULT 'neutral' CHECK (grammatical_gender IN ('female', 'male', 'neutral')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_telegram_oidc_states_expires_at
  ON telegram_oidc_states (expires_at);

-- 0009_email_verification
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at timestamptz;

CREATE TABLE IF NOT EXISTS email_verification_tokens (
  token_hash text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email text NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_email_verification_tokens_user_id
  ON email_verification_tokens (user_id, created_at DESC);

-- 0010_password_reset_and_email_prefs
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_notifications boolean NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  token_hash text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user_id
  ON password_reset_tokens (user_id, created_at DESC);

-- 0011_homework_uploads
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

-- 0012_fsrs_practice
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

-- 0013_telegram_bot_reminders
ALTER TABLE users ADD COLUMN IF NOT EXISTS telegram_reminders boolean NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS reminder_log (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL,
  ref_id text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id, kind, ref_id)
);

CREATE INDEX IF NOT EXISTS idx_reminder_log_user_sent_at
  ON reminder_log (user_id, sent_at DESC);

-- 0014_groups
CREATE TABLE IF NOT EXISTS student_groups (
  id text PRIMARY KEY,
  teacher_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS student_groups_teacher_idx
  ON student_groups (teacher_id, created_at DESC);

CREATE TABLE IF NOT EXISTS student_group_members (
  group_id text NOT NULL REFERENCES student_groups(id) ON DELETE CASCADE,
  student_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, student_id)
);

CREATE INDEX IF NOT EXISTS student_group_members_student_idx
  ON student_group_members (student_id);

-- 0015_mcp_oauth
CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id text PRIMARY KEY,
  client_secret_hash text,
  client_name text NOT NULL,
  redirect_uris jsonb NOT NULL DEFAULT '[]'::jsonb,
  grant_types jsonb NOT NULL DEFAULT '["authorization_code","refresh_token"]'::jsonb,
  response_types jsonb NOT NULL DEFAULT '["code"]'::jsonb,
  token_endpoint_auth_method text NOT NULL DEFAULT 'none',
  scope text NOT NULL DEFAULT 'mcp',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS oauth_codes (
  code_hash text PRIMARY KEY,
  client_id text NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  redirect_uri text NOT NULL,
  scope text NOT NULL DEFAULT 'mcp',
  resource text NOT NULL DEFAULT '',
  code_challenge text NOT NULL,
  code_challenge_method text NOT NULL DEFAULT 'S256',
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS oauth_codes_client_user_idx
  ON oauth_codes (client_id, user_id);

CREATE TABLE IF NOT EXISTS oauth_tokens (
  id text PRIMARY KEY,
  access_token_hash text NOT NULL UNIQUE,
  refresh_token_hash text UNIQUE,
  client_id text NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope text NOT NULL DEFAULT 'mcp',
  resource text NOT NULL DEFAULT '',
  expires_at timestamptz NOT NULL,
  refresh_expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS oauth_tokens_user_idx
  ON oauth_tokens (user_id);

CREATE INDEX IF NOT EXISTS oauth_tokens_client_idx
  ON oauth_tokens (client_id);

-- 0016_web_push_and_prefs
CREATE TABLE IF NOT EXISTS app_settings (
  key text PRIMARY KEY,
  value_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  user_agent text NOT NULL DEFAULT '',
  last_used_at timestamptz,
  failed_count int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id
  ON push_subscriptions (user_id);

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS notification_prefs jsonb NOT NULL DEFAULT '{"review":true,"assignments":true,"reminders":true,"submissions":true,"students":true}'::jsonb;

-- 0017_ocr_results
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

-- 0018_notes_created_by
ALTER TABLE notes ADD COLUMN IF NOT EXISTS created_by text REFERENCES users(id) ON DELETE SET NULL;

-- 0019_textbooks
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

-- 0020_telegram_bot_state
CREATE TABLE IF NOT EXISTS telegram_bot_sessions (
  user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  target_kind text CHECK (target_kind IN ('assignment', 'homework')),
  target_id text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS telegram_link_tokens (
  token_hash text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_telegram_link_tokens_user_created
  ON telegram_link_tokens (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS telegram_processed_updates (
  update_id bigint PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_telegram_processed_updates_created
  ON telegram_processed_updates (created_at);

-- 0021_notes_curriculum_meta
ALTER TABLE notes ADD COLUMN IF NOT EXISTS grade smallint;
ALTER TABLE notes ADD COLUMN IF NOT EXISTS subject text NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS notes_grade_subject_idx
  ON notes (grade, subject, sort_order);

-- 0022_question_bank_rich_meta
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

-- 0023_practice_feedback
CREATE TABLE IF NOT EXISTS practice_question_feedback (
  id text PRIMARY KEY,
  user_id text REFERENCES users(id) ON DELETE SET NULL,
  homework_id text NOT NULL,
  assignment_id text,
  submission_id text,
  question_id text NOT NULL,
  bank_item_id text,
  lesson_id text,
  lesson_title text NOT NULL DEFAULT '',
  expected_topic text NOT NULL DEFAULT '',
  question_topic text NOT NULL DEFAULT '',
  question_prompt text NOT NULL DEFAULT '',
  reason text NOT NULL DEFAULT 'off_topic',
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_practice_feedback_user_hw_q
  ON practice_question_feedback (user_id, homework_id, question_id)
  WHERE user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_practice_feedback_bank_item
  ON practice_question_feedback (bank_item_id);

CREATE INDEX IF NOT EXISTS idx_practice_feedback_created
  ON practice_question_feedback (created_at DESC);

-- 0024_direct_chat
CREATE TABLE IF NOT EXISTS chat_messages (
  id text PRIMARY KEY,
  teacher_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  student_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sender_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body text NOT NULL,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_pair_created
  ON chat_messages (teacher_id, student_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_chat_messages_unread_student
  ON chat_messages (student_id, read_at)
  WHERE read_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_chat_messages_unread_teacher
  ON chat_messages (teacher_id, read_at)
  WHERE read_at IS NULL;

-- 0025_chat_rich_features
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS reply_to_id text REFERENCES chat_messages(id) ON DELETE SET NULL;
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS edited_at timestamptz;
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

CREATE TABLE IF NOT EXISTS chat_attachments (
  id text PRIMARY KEY,
  message_id text NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  uploader_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  storage_key text NOT NULL,
  original_name text NOT NULL,
  mime_type text NOT NULL,
  size_bytes integer NOT NULL,
  sort_order smallint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_chat_attachments_message
  ON chat_attachments (message_id, sort_order, created_at);

CREATE TABLE IF NOT EXISTS chat_reactions (
  message_id text NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reaction text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, user_id, reaction)
);

CREATE INDEX IF NOT EXISTS idx_chat_reactions_message
  ON chat_reactions (message_id);

-- 0026_homework_core_hardening
ALTER TABLE homework ADD COLUMN IF NOT EXISTS is_public boolean NOT NULL DEFAULT false;
ALTER TABLE notes ADD COLUMN IF NOT EXISTS is_public boolean NOT NULL DEFAULT true;

ALTER TABLE submissions ADD COLUMN IF NOT EXISTS homework_snapshot jsonb;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS idempotency_scope text;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS idempotency_key text;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS manual_mastery_recorded_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS idx_submissions_idempotency
  ON submissions (idempotency_scope, idempotency_key)
  WHERE idempotency_scope IS NOT NULL AND idempotency_key IS NOT NULL;

ALTER TABLE jobs ADD COLUMN IF NOT EXISTS claim_token text;

ALTER TABLE submission_ocr_runs ADD COLUMN IF NOT EXISTS attempt integer NOT NULL DEFAULT 1;
ALTER TABLE submission_ocr_runs ADD COLUMN IF NOT EXISTS claim_token text;

CREATE INDEX IF NOT EXISTS idx_submission_ocr_runs_job_attempt
  ON submission_ocr_runs (job_id, attempt);

-- 0027_auth_security
ALTER TABLE users ADD COLUMN IF NOT EXISTS telegram_contact text NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS credentials_version integer NOT NULL DEFAULT 1;
ALTER TABLE password_reset_tokens ADD COLUMN IF NOT EXISTS credentials_version integer NOT NULL DEFAULT 1;
ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS session_id text REFERENCES sessions(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_session_id
  ON push_subscriptions (session_id);

UPDATE users
SET telegram_contact = CASE
      WHEN telegram_contact = '' THEN telegram_id
      ELSE telegram_contact
    END,
    telegram_id = NULL
WHERE telegram_id IS NOT NULL
  AND telegram_id <> ''
  AND telegram_id !~ '^[0-9]+$'
  AND LOWER(email) NOT LIKE '%@telegram.local';

-- 0028_assignments_archive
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

-- 0029_audit_indexes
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

-- 0030_whiteboards
CREATE TABLE IF NOT EXISTS whiteboards (
  id text PRIMARY KEY,
  title text NOT NULL DEFAULT 'Новая доска',
  owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  teacher_id text REFERENCES users(id) ON DELETE SET NULL,
  student_id text REFERENCES users(id) ON DELETE SET NULL,
  scene_data jsonb NOT NULL DEFAULT '{"elements":[],"appState":{},"files":{}}'::jsonb,
  version integer NOT NULL DEFAULT 1,
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_whiteboards_owner_updated
  ON whiteboards (owner_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_whiteboards_student_updated
  ON whiteboards (student_id, updated_at DESC)
  WHERE student_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_whiteboards_teacher_updated
  ON whiteboards (teacher_id, updated_at DESC)
  WHERE teacher_id IS NOT NULL;

-- 0031_question_bank_textbook_link
ALTER TABLE question_bank ADD COLUMN IF NOT EXISTS textbook_id text;
ALTER TABLE question_bank ADD COLUMN IF NOT EXISTS section_ref text;
ALTER TABLE question_bank ADD COLUMN IF NOT EXISTS exercise_number text;

CREATE INDEX IF NOT EXISTS idx_question_bank_textbook_id
  ON question_bank (textbook_id)
  WHERE textbook_id IS NOT NULL AND textbook_id <> '';

-- 0032_chat_enhancements
ALTER TABLE chat_messages ALTER COLUMN teacher_id DROP NOT NULL;
ALTER TABLE chat_messages ALTER COLUMN student_id DROP NOT NULL;

ALTER TABLE chat_messages
  ADD COLUMN IF NOT EXISTS group_id text REFERENCES student_groups(id) ON DELETE CASCADE;
ALTER TABLE chat_messages
  ADD COLUMN IF NOT EXISTS context_ref jsonb;
ALTER TABLE chat_messages
  ADD COLUMN IF NOT EXISTS mentions jsonb NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    WHERE t.relname = 'chat_messages'
      AND c.conname = 'chat_messages_scope_check'
  ) THEN
    ALTER TABLE chat_messages
      ADD CONSTRAINT chat_messages_scope_check
      CHECK (
        (group_id IS NOT NULL AND student_id IS NULL)
        OR (group_id IS NULL AND teacher_id IS NOT NULL AND student_id IS NOT NULL)
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_chat_messages_group_created_id
  ON chat_messages (group_id, created_at DESC, id DESC)
  WHERE group_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS chat_group_reads (
  group_id text NOT NULL REFERENCES student_groups(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, user_id)
);

CREATE TABLE IF NOT EXISTS telegram_chat_message_links (
  telegram_chat_id text NOT NULL,
  telegram_message_id bigint NOT NULL,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  peer_id text,
  group_id text REFERENCES student_groups(id) ON DELETE CASCADE,
  chat_message_id text REFERENCES chat_messages(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (telegram_chat_id, telegram_message_id)
);

CREATE INDEX IF NOT EXISTS idx_telegram_chat_message_links_user_created
  ON telegram_chat_message_links (user_id, created_at DESC);
