import { useEffect, useMemo, useState } from 'react';
import type { MouseEvent } from 'react';
import { BookOpen, ChevronRight, NotebookPen, RefreshCw } from 'lucide-react';
import { ApiError } from '../../api';
import { formatDateTime, lessonNoteCountLabel } from '../../format';
import { MathText } from '../../math/MathText';
import { isPlainLeftClick } from '../../navigation';
import {
  GUEST_LESSON_NOTES_EVENT,
  listAllGuestLessonNotes,
} from '../../notes/lessonNotesStorage';
import type { Note } from '../../types';
import { fetchMyLessonNotes } from '../studentApi';
import type { LessonNote, PlatformUser } from '../studentTypes';

export interface ProfileLessonNotesSectionProps {
  uid: string;
  user: PlatformUser | null;
  notes: Note[];
  onOpenNote: (noteId: string) => void;
  onNavClick: (to: string) => (event: MouseEvent<HTMLAnchorElement>) => void;
}

export function ProfileLessonNotesSection({
  uid,
  user,
  notes,
  onOpenNote,
  onNavClick,
}: ProfileLessonNotesSectionProps) {
  const [lessonNotes, setLessonNotes] = useState<LessonNote[]>([]);
  const [lessonNotesStatus, setLessonNotesStatus] = useState<'loading' | 'ready' | 'error'>(
    'loading',
  );
  const [lessonNotesError, setLessonNotesError] = useState('');
  const [notesReloadToken, setNotesReloadToken] = useState(0);

  const lessonMetaById = useMemo(() => {
    const map = new Map<string, { title: string; topic: string }>();
    for (const note of notes) {
      map.set(note.id, { title: note.title, topic: note.topic });
    }
    return map;
  }, [notes]);

  // Load personal lesson notes from localStorage for guests
  useEffect(() => {
    if (user) return;
    const refreshLocal = () => {
      setLessonNotes(listAllGuestLessonNotes(lessonMetaById));
      setLessonNotesStatus('ready');
      setLessonNotesError('');
    };
    refreshLocal();
    const onLocalChange = () => refreshLocal();
    const onStorage = (event: StorageEvent) => {
      if (!event.key || event.key.startsWith('anymath-lesson-notes:')) {
        refreshLocal();
      }
    };
    window.addEventListener(GUEST_LESSON_NOTES_EVENT, onLocalChange);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(GUEST_LESSON_NOTES_EVENT, onLocalChange);
      window.removeEventListener('storage', onStorage);
    };
  }, [user?.id, lessonMetaById]);

  // Load personal lesson notes from API for signed-in users (independent of lessonMetaById)
  useEffect(() => {
    if (!user) return;

    const controller = new AbortController();
    setLessonNotesStatus('loading');
    setLessonNotesError('');

    fetchMyLessonNotes(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setLessonNotes(res.notes);
        setLessonNotesStatus('ready');
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setLessonNotesError(
          err instanceof ApiError
            ? err.message
            : 'Не получилось загрузить личные заметки по урокам.',
        );
        setLessonNotesStatus('error');
      });

    return () => controller.abort();
  }, [user?.id, notesReloadToken]);

  const handleOpenNoteClick =
    (noteId: string) => (event: MouseEvent<HTMLAnchorElement>) => {
      if (!isPlainLeftClick(event)) return;
      event.preventDefault();
      onOpenNote(noteId);
    };

  return (
    <section
      id="profile-section-notes"
      tabIndex={-1}
      className="sheet profile-card"
      aria-labelledby={`${uid}-notes-heading`}
    >
      <div className="profile-card__head">
        <div>
          <h2 id={`${uid}-notes-heading`} className="profile-card__title">
            Мои заметки по урокам
          </h2>
          <p className="profile-card__lead">
            {user
              ? 'Все личные заметки, которые вы оставили во время чтения уроков.'
              : 'Локальные заметки по урокам, сохранённые в этом браузере.'}
          </p>
        </div>
        {lessonNotesStatus === 'ready' ? (
          <span className="status-pill status-pill--neutral num">
            {lessonNoteCountLabel(lessonNotes.length)}
          </span>
        ) : null}
      </div>

      {lessonNotesStatus === 'loading' ? (
        <p className="meta" role="status" aria-live="polite">
          Загружаем заметки…
        </p>
      ) : lessonNotesStatus === 'error' ? (
        <div className="notice notice--error student-error" role="alert">
          <span>{lessonNotesError}</span>
          <button
            type="button"
            className="btn btn--quiet student-error__action"
            onClick={() => setNotesReloadToken((t) => t + 1)}
          >
            <RefreshCw size={15} aria-hidden="true" />
            <span>Повторить</span>
          </button>
        </div>
      ) : lessonNotes.length === 0 ? (
        <div className="profile-guest-cta">
          <p className="profile-identity__name">Заметок пока нет</p>
          <p className="meta">
            Откройте любой урок и выделите фрагмент текста, чтобы оставить к нему заметку.
          </p>
          <div className="profile-guest-cta__actions">
            <a
              href="/notes"
              className="btn btn--secondary profile-quick-link"
              onClick={onNavClick('/notes')}
            >
              <BookOpen size={16} aria-hidden="true" />
              <span>Открыть уроки</span>
            </a>
          </div>
        </div>
      ) : (
        <div className="profile-notes-list">
          {lessonNotes.map((entry) => {
            const fallbackMeta = lessonMetaById.get(entry.noteId);
            const lessonTitle = entry.lessonTitle || fallbackMeta?.title || 'Урок';
            const lessonTopic = entry.lessonTopic || fallbackMeta?.topic || '';
            const stamp = formatDateTime(entry.updatedAt || entry.createdAt);

            return (
              <a
                key={entry.id}
                href={`/notes/${encodeURIComponent(entry.noteId)}`}
                className="profile-note-item"
                onClick={handleOpenNoteClick(entry.noteId)}
              >
                <div className="profile-note-item__head">
                  <span className="profile-note-item__lesson">
                    <NotebookPen size={15} aria-hidden="true" />
                    <span>{lessonTitle}</span>
                  </span>
                  {lessonTopic ? (
                    <span className="status-pill status-pill--neutral">{lessonTopic}</span>
                  ) : null}
                </div>
                {entry.quote ? (
                  <blockquote className="profile-note-item__quote">«{entry.quote}»</blockquote>
                ) : null}
                <div className="profile-note-item__content">
                  <MathText text={entry.content} />
                </div>
                <div className="profile-note-item__foot">
                  <span className="num">{stamp}</span>
                  <span className="profile-note-item__jump">
                    <span>К уроку</span>
                    <ChevronRight size={15} aria-hidden="true" />
                  </span>
                </div>
              </a>
            );
          })}
        </div>
      )}
    </section>
  );
}
