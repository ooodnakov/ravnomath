import type { LessonNote } from '../platform/studentTypes';

export const GUEST_LESSON_NOTES_PREFIX = 'anymath-lesson-notes:';
export const GUEST_LESSON_NOTES_EVENT = 'anymath:guest-lesson-notes-change';

function storageKey(noteId: string): string {
  return `${GUEST_LESSON_NOTES_PREFIX}${noteId}`;
}

function makeLocalId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `local-${crypto.randomUUID()}`;
  }
  return `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function parseEntries(raw: string | null, fallbackNoteId: string): LessonNote[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const list: LessonNote[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      const content = typeof r.content === 'string' ? r.content : '';
      if (!content.trim()) continue;
      const now = new Date().toISOString();
      list.push({
        id: typeof r.id === 'string' && r.id ? r.id : makeLocalId(),
        noteId: typeof r.noteId === 'string' && r.noteId ? r.noteId : fallbackNoteId,
        content,
        ...(typeof r.quote === 'string' && r.quote ? { quote: r.quote } : {}),
        ...(typeof r.prefix === 'string' && r.prefix ? { prefix: r.prefix } : {}),
        ...(typeof r.suffix === 'string' && r.suffix ? { suffix: r.suffix } : {}),
        createdAt: typeof r.createdAt === 'string' && r.createdAt ? r.createdAt : now,
        updatedAt: typeof r.updatedAt === 'string' && r.updatedAt ? r.updatedAt : now,
        ...(typeof r.lessonTitle === 'string' && r.lessonTitle
          ? { lessonTitle: r.lessonTitle }
          : {}),
        ...(typeof r.lessonTopic === 'string' && r.lessonTopic
          ? { lessonTopic: r.lessonTopic }
          : {}),
      });
    }
    return list.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  } catch {
    return [];
  }
}

function dispatchChange(noteId: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(GUEST_LESSON_NOTES_EVENT, { detail: { noteId } }));
}

export function readGuestLessonNotes(noteId: string): LessonNote[] {
  if (typeof window === 'undefined') return [];
  try {
    return parseEntries(window.localStorage.getItem(storageKey(noteId)), noteId);
  } catch {
    return [];
  }
}

function writeGuestLessonNotes(noteId: string, notes: LessonNote[]): void {
  if (typeof window === 'undefined') return;
  try {
    if (notes.length === 0) {
      window.localStorage.removeItem(storageKey(noteId));
    } else {
      window.localStorage.setItem(storageKey(noteId), JSON.stringify(notes));
    }
  } catch {
    // Ignore quota / private browsing errors.
  }
  dispatchChange(noteId);
}

export function addGuestLessonNote(
  noteId: string,
  content: string,
  meta?: {
    lessonTitle?: string;
    lessonTopic?: string;
    quote?: string;
    prefix?: string;
    suffix?: string;
  },
): LessonNote {
  const now = new Date().toISOString();
  const entry: LessonNote = {
    id: makeLocalId(),
    noteId,
    content: content.trim(),
    ...(meta?.quote ? { quote: meta.quote.trim().slice(0, 500) } : {}),
    ...(meta?.prefix ? { prefix: meta.prefix.slice(-80) } : {}),
    ...(meta?.suffix ? { suffix: meta.suffix.slice(0, 80) } : {}),
    createdAt: now,
    updatedAt: now,
    ...(meta?.lessonTitle ? { lessonTitle: meta.lessonTitle } : {}),
    ...(meta?.lessonTopic ? { lessonTopic: meta.lessonTopic } : {}),
  };
  const next = [entry, ...readGuestLessonNotes(noteId)];
  writeGuestLessonNotes(noteId, next);
  return entry;
}

export function updateGuestLessonNote(
  noteId: string,
  entryId: string,
  content: string,
): LessonNote | null {
  const trimmed = content.trim();
  const existing = readGuestLessonNotes(noteId);
  let updated: LessonNote | null = null;
  const now = new Date().toISOString();
  const next = existing.map((item) => {
    if (item.id !== entryId) return item;
    updated = { ...item, content: trimmed, updatedAt: now };
    return updated;
  });
  if (!updated) return null;
  next.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  writeGuestLessonNotes(noteId, next);
  return updated;
}

export function deleteGuestLessonNote(noteId: string, entryId: string): void {
  const next = readGuestLessonNotes(noteId).filter((item) => item.id !== entryId);
  writeGuestLessonNotes(noteId, next);
}

export function listAllGuestLessonNotes(
  lessonMetaById?: ReadonlyMap<string, { title: string; topic: string }>,
): LessonNote[] {
  if (typeof window === 'undefined') return [];
  const collected: LessonNote[] = [];
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key || !key.startsWith(GUEST_LESSON_NOTES_PREFIX)) continue;
      const noteId = key.slice(GUEST_LESSON_NOTES_PREFIX.length);
      if (!noteId) continue;
      const entries = parseEntries(window.localStorage.getItem(key), noteId);
      const meta = lessonMetaById?.get(noteId);
      for (const entry of entries) {
        collected.push({
          ...entry,
          lessonTitle: meta?.title ?? entry.lessonTitle,
          lessonTopic: meta?.topic ?? entry.lessonTopic,
        });
      }
    }
  } catch {
    return [];
  }
  return collected.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}
