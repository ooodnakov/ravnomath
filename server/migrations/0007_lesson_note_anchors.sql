-- 0007_lesson_note_anchors: text-selection anchors (quote/prefix/suffix) for lesson_notes

ALTER TABLE lesson_notes ADD COLUMN IF NOT EXISTS quote text NOT NULL DEFAULT '';
ALTER TABLE lesson_notes ADD COLUMN IF NOT EXISTS prefix text NOT NULL DEFAULT '';
ALTER TABLE lesson_notes ADD COLUMN IF NOT EXISTS suffix text NOT NULL DEFAULT '';
