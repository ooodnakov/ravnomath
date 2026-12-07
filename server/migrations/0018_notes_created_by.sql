-- 0018_notes_created_by.sql
-- Track lesson (note) author for teacher-scoped RBAC on /api/teacher/notes.

ALTER TABLE notes ADD COLUMN IF NOT EXISTS created_by text REFERENCES users(id) ON DELETE SET NULL;
