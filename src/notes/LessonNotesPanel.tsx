import { useEffect, useId, useState } from 'react';
import type { FormEvent } from 'react';
import { Check, NotebookPen, Pencil, Plus, Trash2, X } from 'lucide-react';
import { ApiError } from '../api';
import { formatDateTime, lessonNoteCountLabel } from '../format';
import { MathText } from '../math/MathText';
import {
  createLessonNote,
  deleteLessonNote,
  fetchLessonNotes,
  updateLessonNote,
} from '../platform/studentApi';
import type { LessonNote } from '../platform/studentTypes';
import {
  GUEST_LESSON_NOTES_EVENT,
  addGuestLessonNote,
  deleteGuestLessonNote,
  readGuestLessonNotes,
  updateGuestLessonNote,
} from './lessonNotesStorage';

export interface LessonNotesPanelProps {
  lessonId: string;
  lessonTitle: string;
  lessonTopic: string;
  isAuthenticated: boolean;
  sectionId?: string;
  onCountChange?: (count: number) => void;
}

export function LessonNotesPanel({
  lessonId,
  lessonTitle,
  lessonTopic,
  isAuthenticated,
  sectionId,
  onCountChange,
}: LessonNotesPanelProps) {
  const uid = useId();
  const [entries, setEntries] = useState<LessonNote[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);

  const [newContent, setNewContent] = useState('');
  const [savingNew, setSavingNew] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    setEditingId(null);
    setEditContent('');
    setFormError(null);

    if (!isAuthenticated) {
      const refreshLocal = () => {
        const list = readGuestLessonNotes(lessonId);
        setEntries(list);
        setStatus('ready');
        setError('');
      };
      refreshLocal();
      const onLocal = () => refreshLocal();
      const onStorage = (event: StorageEvent) => {
        if (!event.key || event.key === `anymath-lesson-notes:${lessonId}`) {
          refreshLocal();
        }
      };
      window.addEventListener(GUEST_LESSON_NOTES_EVENT, onLocal);
      window.addEventListener('storage', onStorage);
      return () => {
        window.removeEventListener(GUEST_LESSON_NOTES_EVENT, onLocal);
        window.removeEventListener('storage', onStorage);
      };
    }

    const controller = new AbortController();
    setStatus('loading');
    setError('');
    fetchLessonNotes(lessonId, controller.signal)
      .then((res) => {
        setEntries(res.notes);
        setStatus('ready');
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          err instanceof ApiError
            ? err.message
            : 'Не получилось загрузить заметки к уроку. Попробуйте ещё раз.',
        );
        setStatus('error');
      });

    return () => controller.abort();
  }, [lessonId, isAuthenticated, reloadToken]);

  useEffect(() => {
    onCountChange?.(entries.length);
  }, [entries.length, onCountChange]);

  const handleAdd = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = newContent.trim();
    if (!trimmed) {
      setFormError('Введите текст заметки.');
      return;
    }
    if (trimmed.length > 5000) {
      setFormError('Заметка слишком длинная. Максимум — 5000 символов.');
      return;
    }

    setFormError(null);
    if (!isAuthenticated) {
      const created = addGuestLessonNote(lessonId, trimmed, { lessonTitle, lessonTopic });
      setEntries((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
      setNewContent('');
      return;
    }

    if (savingNew) return;
    setSavingNew(true);
    try {
      const res = await createLessonNote(lessonId, trimmed);
      setEntries((prev) => [res.note, ...prev]);
      setNewContent('');
    } catch (err: unknown) {
      setFormError(
        err instanceof ApiError
          ? err.message
          : 'Не получилось сохранить заметку. Попробуйте ещё раз.',
      );
    } finally {
      setSavingNew(false);
    }
  };

  const startEdit = (entry: LessonNote) => {
    setEditingId(entry.id);
    setEditContent(entry.content);
    setFormError(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditContent('');
    setFormError(null);
  };

  const handleSaveEdit = async (entryId: string) => {
    const trimmed = editContent.trim();
    if (!trimmed) {
      setFormError('Текст заметки не может быть пустым.');
      return;
    }
    if (trimmed.length > 5000) {
      setFormError('Заметка слишком длинная. Максимум — 5000 символов.');
      return;
    }

    setFormError(null);
    if (!isAuthenticated) {
      const updated = updateGuestLessonNote(lessonId, entryId, trimmed);
      if (updated) {
        setEntries((prev) => prev.map((item) => (item.id === entryId ? updated : item)));
      }
      setEditingId(null);
      setEditContent('');
      return;
    }

    if (savingEdit) return;
    setSavingEdit(true);
    try {
      const res = await updateLessonNote(entryId, trimmed);
      setEntries((prev) => prev.map((item) => (item.id === entryId ? res.note : item)));
      setEditingId(null);
      setEditContent('');
    } catch (err: unknown) {
      setFormError(
        err instanceof ApiError
          ? err.message
          : 'Не получилось обновить заметку. Попробуйте ещё раз.',
      );
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDelete = async (entryId: string) => {
    setFormError(null);
    if (!isAuthenticated) {
      deleteGuestLessonNote(lessonId, entryId);
      setEntries((prev) => prev.filter((item) => item.id !== entryId));
      if (editingId === entryId) cancelEdit();
      return;
    }

    if (deletingId) return;
    setDeletingId(entryId);
    try {
      await deleteLessonNote(entryId);
      setEntries((prev) => prev.filter((item) => item.id !== entryId));
      if (editingId === entryId) cancelEdit();
    } catch (err: unknown) {
      setFormError(
        err instanceof ApiError
          ? err.message
          : 'Не получилось удалить заметку. Попробуйте ещё раз.',
      );
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <section
      id={sectionId}
      className="sheet lesson-notes-panel"
      aria-labelledby={`${uid}-heading`}
    >
      <header className="lesson-notes-panel__head">
        <div className="lesson-notes-panel__title-row">
          <NotebookPen size={18} className="lesson-notes-panel__icon" aria-hidden="true" />
          <h2 id={`${uid}-heading`} className="lesson-notes-panel__title">
            Мои заметки к уроку
          </h2>
          {status === 'ready' && entries.length > 0 ? (
            <span className="meta num">· {lessonNoteCountLabel(entries.length)}</span>
          ) : null}
        </div>
        <p className="meta">
          {isAuthenticated
            ? 'Видны только вам. Поддерживаются формулы в формате $...$.'
            : 'Сохраняются в этом браузере. Поддерживаются формулы в формате $...$.'}
        </p>
      </header>

      <form className="lesson-notes-form" onSubmit={handleAdd} noValidate>
        <label className="sr-only" htmlFor={`${uid}-new`}>
          Новая заметка к уроку
        </label>
        <textarea
          id={`${uid}-new`}
          className="input lesson-notes-textarea"
          rows={3}
          maxLength={5000}
          placeholder="Запишите правило, формулу или вопрос к уроку…"
          value={newContent}
          onChange={(event) => {
            setNewContent(event.target.value);
            if (formError) setFormError(null);
          }}
        />
        {newContent.includes('$') ? (
          <div className="lesson-notes-preview" aria-live="polite">
            <span className="meta">Предпросмотр формул</span>
            <div className="lesson-notes-preview__body">
              <MathText text={newContent} />
            </div>
          </div>
        ) : null}
        <div className="lesson-notes-form__actions">
          <button
            type="submit"
            className="btn btn--secondary"
            disabled={savingNew || !newContent.trim()}
          >
            <Plus size={16} aria-hidden="true" />
            <span>{savingNew ? 'Сохраняем…' : 'Добавить заметку'}</span>
          </button>
        </div>
      </form>

      {formError ? (
        <p className="notice notice--error" role="alert" aria-live="polite">
          {formError}
        </p>
      ) : null}

      {status === 'loading' ? (
        <p className="meta" role="status" aria-live="polite">
          Загружаем заметки…
        </p>
      ) : status === 'error' ? (
        <div className="notice notice--error notes-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="btn btn--quiet notes-error__action"
            onClick={() => setReloadToken((t) => t + 1)}
          >
            Повторить
          </button>
        </div>
      ) : entries.length === 0 ? (
        <p className="meta lesson-notes-empty">
          Пока заметок нет. Добавьте первую пометку по этому уроку выше.
        </p>
      ) : (
        <ul className="lesson-notes-list">
          {entries.map((entry) => {
            const isEditing = editingId === entry.id;
            const isDeleting = deletingId === entry.id;
            const stamp = formatDateTime(entry.updatedAt || entry.createdAt);

            return (
              <li key={entry.id} className="lesson-note-card">
                {isEditing ? (
                  <div className="lesson-note-card__edit">
                    <label className="sr-only" htmlFor={`${uid}-edit-${entry.id}`}>
                      Редактировать заметку
                    </label>
                    <textarea
                      id={`${uid}-edit-${entry.id}`}
                      className="input lesson-notes-textarea"
                      rows={3}
                      maxLength={5000}
                      value={editContent}
                      onChange={(event) => setEditContent(event.target.value)}
                    />
                    {editContent.includes('$') ? (
                      <div className="lesson-notes-preview" aria-live="polite">
                        <span className="meta">Предпросмотр формул</span>
                        <div className="lesson-notes-preview__body">
                          <MathText text={editContent} />
                        </div>
                      </div>
                    ) : null}
                    <div className="lesson-note-card__edit-actions">
                      <button
                        type="button"
                        className="btn"
                        disabled={savingEdit || !editContent.trim()}
                        onClick={() => void handleSaveEdit(entry.id)}
                      >
                        <Check size={16} aria-hidden="true" />
                        <span>{savingEdit ? 'Сохраняем…' : 'Сохранить'}</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn--quiet"
                        disabled={savingEdit}
                        onClick={cancelEdit}
                      >
                        <X size={16} aria-hidden="true" />
                        <span>Отмена</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="lesson-note-card__body">
                      <MathText text={entry.content} />
                    </div>
                    <footer className="lesson-note-card__foot">
                      <span className="meta num">{stamp}</span>
                      <div className="lesson-note-card__actions">
                        <button
                          type="button"
                          className="lesson-note-card__btn"
                          aria-label="Редактировать заметку"
                          disabled={isDeleting}
                          onClick={() => startEdit(entry)}
                        >
                          <Pencil size={15} aria-hidden="true" />
                          <span>Изменить</span>
                        </button>
                        <button
                          type="button"
                          className="lesson-note-card__btn lesson-note-card__btn--danger"
                          aria-label="Удалить заметку"
                          disabled={isDeleting}
                          onClick={() => void handleDelete(entry.id)}
                        >
                          <Trash2 size={15} aria-hidden="true" />
                          <span>{isDeleting ? 'Удаляем…' : 'Удалить'}</span>
                        </button>
                      </div>
                    </footer>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
