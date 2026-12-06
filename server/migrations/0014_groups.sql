-- 0014_groups.sql
-- Teacher student groups for bulk assignment management.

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
