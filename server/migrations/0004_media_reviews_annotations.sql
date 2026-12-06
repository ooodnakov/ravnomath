-- 0004_media_reviews_annotations: attachments, reviews, annotations, qr upload tokens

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
