-- 0030_whiteboards: interactive shared whiteboards (Excalidraw scenes)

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
