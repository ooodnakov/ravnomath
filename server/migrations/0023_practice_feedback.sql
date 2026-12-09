-- 0023_practice_feedback: off-topic and quality feedback on auto-generated practice tests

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
