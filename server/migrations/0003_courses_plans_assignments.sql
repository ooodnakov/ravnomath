-- 0003_courses_plans_assignments: courses, modules, enrollments, study_plans, assignments, drafts, lesson_progress, submissions extensions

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
