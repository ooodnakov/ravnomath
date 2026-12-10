import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent, FormEvent } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Field } from '@base-ui/react/field';
import { Toast } from '@base-ui/react/toast';
import { BookMarked, Download, ExternalLink, FileText, Pencil, Plus, Search, Trash2, Upload, X } from 'lucide-react';
import { AppSelect } from '../components/AppSelect';
import {
  ApiError,
  createNote,
  createTextbook,
  deleteNote,
  deleteTextbook,
  fetchTeacherTextbooks,
  fetchTextbooks,
} from '../api';
import type { ContentApiMode } from '../api';
import {
  TOPIC_FALLBACK,
  formatDate,
  noteCountLabel,
  sectionCountLabel,
  textbookCountLabel,
} from '../format';
import { humanizeSlug, numericPrefixOf, parseNoteMarkdown } from '../math/frontmatter';
import { MathText } from '../math/MathText';
import type { Note, NoteInput, TextbookItem, TextbookWriteBody } from '../types';
import { LessonEditorForm } from './LessonEditorForm';
import {
  countNoteSections,
  downloadNoteMarkdown,
  isMarkdownFile,
  noteTopic,
  sortAdminNotes,
  validateDraft,
} from './lessonImportExport';
import './admin-dialog.css';
import './notes-admin.css';

const ALL_TOPICS = '__all__';
const ALL_GRADES = 'all';
const NO_GRADE = 'none';
const ALL_SUBJECTS = '__all__';
const ADMIN_TOPIC_PILL_LIMIT = 12;

type ManagerView = 'lessons' | 'textbooks';

interface NewTextbookFormState {
  id: string;
  title: string;
  authors: string;
  grade: string;
  year: string;
  subject: string;
  publisher: string;
  url: string;
}

const EMPTY_TEXTBOOK_FORM: NewTextbookFormState = {
  id: '',
  title: '',
  authors: '',
  grade: '',
  year: '',
  subject: 'Математика',
  publisher: '',
  url: '',
};

function isSafeHttpsUrl(raw: string): boolean {
  return /^https:\/\/\S+$/i.test(raw.trim());
}

function formatPages(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^(?:с\.|стр\.)/i.test(trimmed)) return trimmed;
  return `с. ${trimmed}`;
}

export interface NotesManagerProps {
  secret: string;
  apiMode?: ContentApiMode;
  notes: Note[];
  topics: string[];
  canManageNote?: (note: Note) => boolean;
  onNoteSaved: (note: Note) => void;
  onNoteDeleted: (id: string) => void;
}

export function NotesManager({
  secret,
  apiMode = 'admin',
  notes,
  topics,
  canManageNote = () => true,
  onNoteSaved,
  onNoteDeleted,
}: NotesManagerProps) {
  const toast = Toast.useToastManager();
  const [editing, setEditing] = useState<'new' | Note | null>(null);
  const [view, setView] = useState<ManagerView>('lessons');
  const [pendingDelete, setPendingDelete] = useState<Note | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [selectedTopic, setSelectedTopic] = useState<string>(ALL_TOPICS);
  const [selectedGrade, setSelectedGrade] = useState<string>(ALL_GRADES);
  const [selectedSubject, setSelectedSubject] = useState<string>(ALL_SUBJECTS);
  const [searchQuery, setSearchQuery] = useState<string>('');

  const [textbooks, setTextbooks] = useState<TextbookItem[]>([]);
  const [textbooksLoading, setTextbooksLoading] = useState(false);
  const [textbooksError, setTextbooksError] = useState<string | null>(null);
  const [showAddTextbook, setShowAddTextbook] = useState(false);
  const [tbForm, setTbForm] = useState<NewTextbookFormState>(EMPTY_TEXTBOOK_FORM);
  const [tbError, setTbError] = useState<string | null>(null);
  const [tbSaving, setTbSaving] = useState(false);
  const [pendingDeleteTextbook, setPendingDeleteTextbook] = useState<TextbookItem | null>(null);
  const [deletingTextbook, setDeletingTextbook] = useState(false);

  const importInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);

  const loadTextbooks = useCallback(
    async (signal?: AbortSignal) => {
      setTextbooksLoading(true);
      setTextbooksError(null);
      try {
        const res =
          apiMode === 'teacher'
            ? await fetchTeacherTextbooks(signal)
            : await fetchTextbooks(signal);
        setTextbooks(res.textbooks);
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setTextbooksError(
          error instanceof ApiError
            ? error.message
            : 'Не получилось загрузить список учебников.',
        );
      } finally {
        setTextbooksLoading(false);
      }
    },
    [apiMode],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadTextbooks(controller.signal);
    return () => controller.abort();
  }, [loadTextbooks]);

  const sectionCountById = useMemo(() => {
    const map = new Map<string, number>();
    for (const note of notes) {
      map.set(
        note.id,
        typeof note.sectionCount === 'number' ? note.sectionCount : countNoteSections(note.content),
      );
    }
    return map;
  }, [notes]);

  const gradeStats = useMemo(() => {
    const counts = new Map<number, number>();
    let withoutGrade = 0;
    for (const note of notes) {
      if (typeof note.grade === 'number' && note.grade >= 5 && note.grade <= 11) {
        counts.set(note.grade, (counts.get(note.grade) ?? 0) + 1);
      } else {
        withoutGrade += 1;
      }
    }
    return {
      grades: Array.from(counts.entries())
        .map(([grade, count]) => ({ grade, count }))
        .sort((a, b) => a.grade - b.grade),
      withoutGrade,
    };
  }, [notes]);

  const subjectStats = useMemo(() => {
    const counts = new Map<string, number>();
    for (const note of notes) {
      const subject = (note.subject ?? '').trim();
      if (!subject) continue;
      counts.set(subject, (counts.get(subject) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([subject, count]) => ({ subject, count }))
      .sort((a, b) => a.subject.localeCompare(b.subject, 'ru'));
  }, [notes]);

  const notesByMeta = useMemo(() => {
    return notes.filter((note) => {
      if (selectedGrade === NO_GRADE) {
        if (typeof note.grade === 'number') return false;
      } else if (selectedGrade !== ALL_GRADES) {
        if (note.grade !== Number(selectedGrade)) return false;
      }
      if (selectedSubject !== ALL_SUBJECTS) {
        if ((note.subject ?? '').trim() !== selectedSubject) return false;
      }
      return true;
    });
  }, [notes, selectedGrade, selectedSubject]);

  const topicStats = useMemo(() => {
    const counts = new Map<string, number>();
    for (const note of notesByMeta) {
      const topic = noteTopic(note);
      counts.set(topic, (counts.get(topic) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([topic, count]) => ({ topic, count }))
      .sort((a, b) => {
        if (a.topic === TOPIC_FALLBACK) return 1;
        if (b.topic === TOPIC_FALLBACK) return -1;
        return a.topic.localeCompare(b.topic, 'ru');
      });
  }, [notesByMeta]);

  useEffect(() => {
    if (
      selectedGrade !== ALL_GRADES &&
      selectedGrade !== NO_GRADE &&
      !gradeStats.grades.some((item) => String(item.grade) === selectedGrade)
    ) {
      setSelectedGrade(ALL_GRADES);
    } else if (selectedGrade === NO_GRADE && gradeStats.withoutGrade === 0) {
      setSelectedGrade(ALL_GRADES);
    }
  }, [selectedGrade, gradeStats]);

  useEffect(() => {
    if (
      selectedSubject !== ALL_SUBJECTS &&
      !subjectStats.some((item) => item.subject === selectedSubject)
    ) {
      setSelectedSubject(ALL_SUBJECTS);
    }
  }, [selectedSubject, subjectStats]);

  useEffect(() => {
    if (
      selectedTopic !== ALL_TOPICS &&
      !topicStats.some((item) => item.topic === selectedTopic)
    ) {
      setSelectedTopic(ALL_TOPICS);
    }
  }, [selectedTopic, topicStats]);

  const hasActiveFilters =
    selectedGrade !== ALL_GRADES ||
    selectedSubject !== ALL_SUBJECTS ||
    selectedTopic !== ALL_TOPICS ||
    searchQuery.trim() !== '';

  const showGradeSelect = gradeStats.grades.length > 0;
  const showSubjectSelect = subjectStats.length > 0;
  const showTopicSelect = topicStats.length > ADMIN_TOPIC_PILL_LIMIT;
  const filterSelectCount =
    (showGradeSelect ? 1 : 0) + (showSubjectSelect ? 1 : 0) + (showTopicSelect ? 1 : 0);
  const lastSelectIsOdd = filterSelectCount === 1 || filterSelectCount === 3;
  const gradeSelectWide = showGradeSelect && !showSubjectSelect && !showTopicSelect && lastSelectIsOdd;
  const subjectSelectWide = showSubjectSelect && !showTopicSelect && lastSelectIsOdd;
  const topicSelectWide = showTopicSelect && lastSelectIsOdd;

  const visibleNotes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = notesByMeta.filter((note) => {
      if (selectedTopic !== ALL_TOPICS && noteTopic(note) !== selectedTopic) {
        return false;
      }
      if (!q) return true;
      const gradeText = typeof note.grade === 'number' ? `${note.grade} класс` : '';
      return (
        note.title.toLowerCase().includes(q) ||
        note.topic.toLowerCase().includes(q) ||
        (note.subject ?? '').toLowerCase().includes(q) ||
        gradeText.includes(q) ||
        note.summary.toLowerCase().includes(q) ||
        note.id.toLowerCase().includes(q)
      );
    });
    return sortAdminNotes(filtered);
  }, [notesByMeta, selectedTopic, searchQuery]);

  const handleResetFilters = () => {
    setSelectedGrade(ALL_GRADES);
    setSelectedSubject(ALL_SUBJECTS);
    setSelectedTopic(ALL_TOPICS);
    setSearchQuery('');
  };

  const importMarkdownFiles = async (files: File[]) => {
    if (importing || files.length === 0) return;
    setImporting(true);
    let imported = 0;
    const skipped: string[] = [];

    try {
      for (const file of files) {
        if (!isMarkdownFile(file)) {
          skipped.push(`${file.name}: нужен файл .md`);
          continue;
        }

        let raw = '';
        try {
          raw = await file.text();
        } catch {
          skipped.push(`${file.name}: не удалось прочитать файл`);
          continue;
        }

        const parsed = parseNoteMarkdown(raw, {
          fallbackTitle: humanizeSlug(file.name),
          fallbackOrder: numericPrefixOf(file.name),
        });

        const payload: NoteInput = {
          title: parsed.title,
          topic: parsed.topic,
          summary: parsed.summary,
          content: parsed.content,
          ...(parsed.order !== null ? { order: parsed.order } : {}),
          ...(parsed.grade !== undefined ? { grade: parsed.grade } : {}),
          ...(parsed.subject !== undefined ? { subject: parsed.subject } : {}),
          ...(parsed.textbooks ? { textbooks: parsed.textbooks } : {}),
        };

        const validationErrors = validateDraft(payload);
        const firstError = Object.values(validationErrors)[0];
        if (firstError) {
          skipped.push(`${file.name}: ${firstError}`);
          continue;
        }

        try {
          const response = await createNote(secret, payload, apiMode);
          onNoteSaved(response.note);
          imported += 1;
        } catch (error) {
          const reason =
            error instanceof ApiError ? error.message : 'не удалось сохранить урок';
          skipped.push(`${file.name}: ${reason}`);
        }
      }
    } finally {
      setImporting(false);
    }

    const skippedPreview =
      skipped.length > 3
        ? `${skipped.slice(0, 3).join('; ')} и ещё ${skipped.length - 3}`
        : skipped.join('; ');

    if (imported > 0 && skipped.length === 0) {
      void loadTextbooks();
      toast.add({
        title: `Импортировано: ${noteCountLabel(imported)}`,
        type: 'success',
        timeout: 4500,
      });
    } else if (imported > 0 && skipped.length > 0) {
      void loadTextbooks();
      toast.add({
        title: `Импортировано: ${noteCountLabel(imported)}, пропущено: ${skipped.length}`,
        description: skippedPreview,
        type: 'success',
        timeout: 7000,
      });
    } else if (skipped.length > 0) {
      toast.add({
        title: 'Не получилось импортировать файлы',
        description: skippedPreview,
        type: 'error',
        timeout: 7000,
      });
    }
  };

  const handleImportInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (selected.length > 0) {
      void importMarkdownFiles(selected);
    }
  };

  const hasDraggedFiles = (event: DragEvent<HTMLDivElement>): boolean =>
    Array.from(event.dataTransfer?.types ?? []).includes('Files');

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragging(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    if (!dragging) setDragging(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(event)) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragging(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setDragging(false);
    const dropped = Array.from(event.dataTransfer?.files ?? []);
    if (dropped.length > 0) {
      void importMarkdownFiles(dropped);
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    try {
      await deleteNote(secret, pendingDelete.id, apiMode);
      onNoteDeleted(pendingDelete.id);
      void loadTextbooks();
      toast.add({ title: 'Урок удалён', type: 'success', timeout: 4000 });
      setPendingDelete(null);
    } catch (error) {
      toast.add({
        title: 'Не получилось удалить урок',
        description: error instanceof ApiError ? error.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 6000,
      });
    } finally {
      setDeleting(false);
    }
  };

  const handleCreateTextbook = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (tbSaving) return;

    const title = tbForm.title.trim();
    if (!title) {
      setTbError('Укажите название учебника.');
      return;
    }

    const rawId = tbForm.id.trim().toLowerCase();
    if (rawId && !/^[a-z0-9][a-z0-9_-]{0,79}$/.test(rawId)) {
      setTbError(
        'Идентификатор учебника должен содержать строчные латинские буквы, цифры, дефис или подчёркивание.',
      );
      return;
    }

    const rawYear = tbForm.year.trim();
    let parsedYear: number | null = null;
    if (rawYear) {
      const yearNum = Number(rawYear);
      if (!/^\d{4}$/.test(rawYear) || yearNum < 1800 || yearNum > 2100) {
        setTbError('Укажите год издания в формате 1800–2100.');
        return;
      }
      parsedYear = yearNum;
    }

    const rawUrl = tbForm.url.trim();
    if (rawUrl && !/^https?:\/\//i.test(rawUrl)) {
      setTbError('Ссылка должна начинаться с https:// или http://.');
      return;
    }

    const payload: TextbookWriteBody = {
      ...(rawId ? { id: rawId } : {}),
      title,
      authors: tbForm.authors.trim(),
      grade: tbForm.grade.trim(),
      year: parsedYear,
      subject: tbForm.subject.trim() || 'Математика',
      publisher: tbForm.publisher.trim(),
      url: rawUrl,
    };

    setTbSaving(true);
    setTbError(null);
    try {
      const res = await createTextbook(secret, payload, apiMode);
      setTextbooks((prev) => [...prev.filter((item) => item.id !== res.textbook.id), res.textbook]);
      setTbForm(EMPTY_TEXTBOOK_FORM);
      setShowAddTextbook(false);
      toast.add({
        title: `Учебник «${res.textbook.title}» добавлен`,
        type: 'success',
        timeout: 4000,
      });
    } catch (error) {
      setTbError(
        error instanceof ApiError
          ? error.message
          : 'Не получилось добавить учебник. Попробуйте ещё раз.',
      );
    } finally {
      setTbSaving(false);
    }
  };

  const handleConfirmDeleteTextbook = async () => {
    if (!pendingDeleteTextbook || deletingTextbook) return;
    setDeletingTextbook(true);
    try {
      await deleteTextbook(secret, pendingDeleteTextbook.id);
      setTextbooks((prev) => prev.filter((item) => item.id !== pendingDeleteTextbook.id));
      toast.add({ title: 'Учебник удалён', type: 'success', timeout: 4000 });
      setPendingDeleteTextbook(null);
    } catch (error) {
      toast.add({
        title: 'Не получилось удалить учебник',
        description: error instanceof ApiError ? error.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 6000,
      });
    } finally {
      setDeletingTextbook(false);
    }
  };

  if (editing !== null) {
    return (
      <LessonEditorForm
        secret={secret}
        apiMode={apiMode}
        initialNote={editing === 'new' ? null : editing}
        topics={topics}
        textbooksCatalog={textbooks}
        onCancel={() => setEditing(null)}
        onSaved={(saved) => {
          onNoteSaved(saved);
          void loadTextbooks();
          setEditing(null);
        }}
      />
    );
  }

  return (
    <div
      className={`admin-notes${dragging && view === 'lessons' ? ' admin-notes--dragging' : ''}`}
      onDragEnter={view === 'lessons' ? handleDragEnter : undefined}
      onDragOver={view === 'lessons' ? handleDragOver : undefined}
      onDragLeave={view === 'lessons' ? handleDragLeave : undefined}
      onDrop={view === 'lessons' ? handleDrop : undefined}
    >
      <div className="admin-notes__views" role="group" aria-label="Разделы материалов">
        <button
          type="button"
          className={`admin-notes__view-tab${view === 'lessons' ? ' admin-notes__view-tab--active' : ''}`}
          aria-pressed={view === 'lessons'}
          onClick={() => setView('lessons')}
        >
          <FileText size={16} aria-hidden="true" />
          <span>Уроки</span>
          <span className="admin-notes__view-count num">{notes.length}</span>
        </button>
        <button
          type="button"
          className={`admin-notes__view-tab${view === 'textbooks' ? ' admin-notes__view-tab--active' : ''}`}
          aria-pressed={view === 'textbooks'}
          onClick={() => setView('textbooks')}
        >
          <BookMarked size={16} aria-hidden="true" />
          <span>Учебники</span>
          <span className="admin-notes__view-count num">{textbooks.length}</span>
        </button>
      </div>

      {view === 'textbooks' ? (
        <div className="admin-textbooks">
          <div className="admin-notes__toolbar">
            <p className="meta num" role="status" aria-live="polite">
              {textbooksLoading && textbooks.length === 0
                ? 'Загружаем учебники…'
                : textbooks.length === 0
                  ? 'Учебников пока нет'
                  : textbookCountLabel(textbooks.length)}
            </p>
            <div className="admin-notes__toolbar-actions">
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setShowAddTextbook((prev) => !prev);
                  setTbError(null);
                }}
              >
                <Plus size={18} aria-hidden="true" />
                {showAddTextbook ? 'Скрыть форму' : 'Добавить учебник'}
              </button>
            </div>
          </div>

          {showAddTextbook ? (
            <form
              className="sheet admin-textbook-form"
              onSubmit={(event) => void handleCreateTextbook(event)}
              noValidate
            >
              <h3 className="admin-textbook-form__title">Новый учебник</h3>
              <div className="admin-textbook-form__grid">
                <Field.Root className="field admin-textbook-form__wide">
                  <Field.Label className="field__label">Название</Field.Label>
                  <Field.Control
                    className="input"
                    value={tbForm.title}
                    maxLength={240}
                    placeholder="Например: Математика. 6 класс"
                    onChange={(event) =>
                      setTbForm((prev) => ({ ...prev, title: event.target.value }))
                    }
                  />
                </Field.Root>

                <Field.Root className="field">
                  <Field.Label className="field__label">Авторы</Field.Label>
                  <Field.Control
                    className="input"
                    value={tbForm.authors}
                    maxLength={240}
                    placeholder="Например: Виленкин Н. Я. и др."
                    onChange={(event) =>
                      setTbForm((prev) => ({ ...prev, authors: event.target.value }))
                    }
                  />
                </Field.Root>

                <Field.Root className="field">
                  <Field.Label className="field__label">Класс</Field.Label>
                  <Field.Control
                    className="input"
                    value={tbForm.grade}
                    maxLength={60}
                    placeholder="Например: 6 класс"
                    onChange={(event) =>
                      setTbForm((prev) => ({ ...prev, grade: event.target.value }))
                    }
                  />
                </Field.Root>

                <Field.Root className="field">
                  <Field.Label className="field__label">Год издания</Field.Label>
                  <Field.Control
                    className="input num"
                    inputMode="numeric"
                    value={tbForm.year}
                    maxLength={4}
                    placeholder="Например: 2023"
                    onChange={(event) =>
                      setTbForm((prev) => ({ ...prev, year: event.target.value }))
                    }
                  />
                </Field.Root>

                <Field.Root className="field">
                  <Field.Label className="field__label">Предмет</Field.Label>
                  <Field.Control
                    className="input"
                    value={tbForm.subject}
                    maxLength={80}
                    placeholder="Математика"
                    onChange={(event) =>
                      setTbForm((prev) => ({ ...prev, subject: event.target.value }))
                    }
                  />
                </Field.Root>

                <Field.Root className="field">
                  <Field.Label className="field__label">Издательство</Field.Label>
                  <Field.Control
                    className="input"
                    value={tbForm.publisher}
                    maxLength={160}
                    placeholder="Например: Просвещение"
                    onChange={(event) =>
                      setTbForm((prev) => ({ ...prev, publisher: event.target.value }))
                    }
                  />
                </Field.Root>

                <Field.Root className="field">
                  <Field.Label className="field__label">Идентификатор (необязательно)</Field.Label>
                  <Field.Control
                    className="input"
                    value={tbForm.id}
                    maxLength={80}
                    placeholder="Например: vilenkin-6"
                    onChange={(event) =>
                      setTbForm((prev) => ({ ...prev, id: event.target.value }))
                    }
                  />
                </Field.Root>

                <Field.Root className="field admin-textbook-form__wide">
                  <Field.Label className="field__label">Ссылка (необязательно)</Field.Label>
                  <Field.Control
                    className="input"
                    type="url"
                    value={tbForm.url}
                    maxLength={500}
                    placeholder="https://..."
                    onChange={(event) =>
                      setTbForm((prev) => ({ ...prev, url: event.target.value }))
                    }
                  />
                </Field.Root>
              </div>

              {tbError ? (
                <p className="field__error" role="alert">
                  {tbError}
                </p>
              ) : null}

              <div className="admin-textbook-form__actions">
                <button type="submit" className="btn" disabled={tbSaving}>
                  {tbSaving ? 'Сохраняем…' : 'Сохранить учебник'}
                </button>
                <button
                  type="button"
                  className="btn btn--secondary"
                  disabled={tbSaving}
                  onClick={() => {
                    setShowAddTextbook(false);
                    setTbError(null);
                  }}
                >
                  Отмена
                </button>
              </div>
            </form>
          ) : null}

          {textbooksError ? (
            <div className="notice notice--error" role="alert">
              <span>{textbooksError}</span>
              <button
                type="button"
                className="btn btn--quiet"
                onClick={() => void loadTextbooks()}
              >
                Повторить
              </button>
            </div>
          ) : null}

          {!textbooksLoading && textbooks.length === 0 ? (
            <div className="sheet admin-notes__empty">
              <p className="admin-notes__empty-title">Учебников пока нет</p>
              <p className="meta">
                Добавьте учебники в каталог, чтобы привязывать их с параграфами и страницами к урокам.
              </p>
              <button
                type="button"
                className="btn btn--secondary"
                onClick={() => setShowAddTextbook(true)}
              >
                Добавить учебник
              </button>
            </div>
          ) : textbooks.length > 0 ? (
            <div className="sheet admin-notes__sheet">
              <ul className="admin-notes__list">
                {textbooks.map((tb) => {
                  const metaParts = [
                    tb.authors,
                    tb.grade,
                    tb.year ? `${tb.year} г.` : '',
                    tb.publisher,
                    tb.subject,
                  ].filter(Boolean);
                  const safeHref = isSafeHttpsUrl(tb.url) ? tb.url.trim() : '';

                  return (
                    <li className="admin-textbook" key={tb.id}>
                      <div className="admin-textbook__top">
                        <span className="admin-note__icon" aria-hidden="true">
                          <BookMarked size={18} />
                        </span>
                        <div className="admin-textbook__main">
                          <p className="admin-note__title">{tb.title}</p>
                          <div className="admin-note__head">
                            <code className="admin-textbook__id">{tb.id}</code>
                            <span className="meta num">{noteCountLabel(tb.lessonCount)}</span>
                          </div>
                          {metaParts.length > 0 ? (
                            <p className="meta num">{metaParts.join(' · ')}</p>
                          ) : null}
                        </div>
                        <div className="admin-note__actions">
                          {safeHref ? (
                            <a
                              className="btn btn--quiet admin-note__action"
                              href={safeHref}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              <ExternalLink size={16} aria-hidden="true" />
                              <span>Источник</span>
                            </a>
                          ) : null}
                          {apiMode === 'admin' ? (
                            <button
                              type="button"
                              className="admin-note__delete"
                              onClick={() => setPendingDeleteTextbook(tb)}
                              aria-label={`Удалить учебник «${tb.title}»`}
                            >
                              <Trash2 size={17} aria-hidden="true" />
                            </button>
                          ) : null}
                        </div>
                      </div>

                      {tb.lessons.length > 0 ? (
                        <ul className="admin-textbook__lessons">
                          {tb.lessons.map((lesson) => {
                            const loc = [
                              lesson.section,
                              lesson.pages ? formatPages(lesson.pages) : '',
                            ]
                              .filter(Boolean)
                              .join(' · ');
                            return (
                              <li
                                key={`${lesson.id}:${lesson.section}`}
                                className="admin-textbook__lesson"
                              >
                                <a
                                  href={`/notes/${encodeURIComponent(lesson.id)}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="admin-textbook__lesson-link"
                                >
                                  <span className="admin-textbook__lesson-title">
                                    {lesson.title}
                                  </span>
                                  {lesson.topic ? (
                                    <span className="topic-tag">{lesson.topic}</span>
                                  ) : null}
                                  {loc ? (
                                    <span className="meta num admin-textbook__lesson-loc">
                                      {loc}
                                    </span>
                                  ) : null}
                                </a>
                              </li>
                            );
                          })}
                        </ul>
                      ) : (
                        <p className="meta admin-textbook__empty-links">
                          Пока нет привязанных уроков
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
        </div>
      ) : (
        <>
      <div className="admin-notes__toolbar">
        <p className="meta num" role="status" aria-live="polite">
          {notes.length === 0
            ? 'Уроков пока нет'
            : hasActiveFilters
              ? `Показано: ${noteCountLabel(visibleNotes.length)} из ${notes.length}`
              : noteCountLabel(notes.length)}
        </p>
        <div className="admin-notes__toolbar-actions">
          <input
            ref={importInputRef}
            type="file"
            accept=".md,.markdown,text/markdown"
            multiple
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={handleImportInputChange}
          />
          <button
            type="button"
            className="btn btn--secondary"
            disabled={importing}
            onClick={() => importInputRef.current?.click()}
          >
            <Upload size={17} aria-hidden="true" />
            {importing ? 'Импортируем…' : 'Импорт .md'}
          </button>
          <button
            type="button"
            className="btn"
            disabled={importing}
            onClick={() => setEditing('new')}
          >
            <Plus size={18} aria-hidden="true" />
            Новый урок
          </button>
        </div>
      </div>

      {dragging ? (
        <div className="admin-notes__drop-banner" role="status" aria-live="polite">
          Отпустите файлы .md, чтобы импортировать уроки
        </div>
      ) : null}

      {notes.length > 0 ? (
        <div className="admin-notes__filters">
          <div
            className="admin-notes__search-row"
            data-selects={filterSelectCount}
            data-has-reset={hasActiveFilters ? 'true' : undefined}
          >
            <div className="admin-notes__search">
              <Search className="admin-notes__search-icon" size={16} aria-hidden="true" />
              <input
                type="search"
                className="input admin-notes__search-input"
                placeholder="Поиск урока"
                aria-label="Поиск уроков"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
              />
              {searchQuery ? (
                <button
                  type="button"
                  className="admin-notes__search-clear"
                  aria-label="Очистить поиск"
                  onClick={() => setSearchQuery('')}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              ) : null}
            </div>

            {showGradeSelect ? (
              <AppSelect
                className={`admin-notes__filter-select${gradeSelectWide ? ' admin-notes__filter-select--wide' : ''}`}
                ariaLabel="Фильтр по классу"
                value={selectedGrade}
                onValueChange={setSelectedGrade}
                options={[
                  { value: ALL_GRADES, label: 'Все классы' },
                  ...gradeStats.grades.map(({ grade, count }) => ({
                    value: String(grade),
                    label: `${grade} класс (${count})`,
                  })),
                  ...(gradeStats.withoutGrade > 0
                    ? [{ value: NO_GRADE, label: `Без класса (${gradeStats.withoutGrade})` }]
                    : []),
                ]}
              />
            ) : null}

            {showSubjectSelect ? (
              <AppSelect
                className={`admin-notes__filter-select${subjectSelectWide ? ' admin-notes__filter-select--wide' : ''}`}
                ariaLabel="Фильтр по предмету"
                value={selectedSubject}
                onValueChange={setSelectedSubject}
                options={[
                  { value: ALL_SUBJECTS, label: 'Все предметы' },
                  ...subjectStats.map(({ subject, count }) => ({
                    value: subject,
                    label: `${subject} (${count})`,
                  })),
                ]}
              />
            ) : null}

            {showTopicSelect ? (
              <AppSelect
                className={`admin-notes__filter-select${topicSelectWide ? ' admin-notes__filter-select--wide' : ''}`}
                ariaLabel="Фильтр по теме"
                value={selectedTopic}
                onValueChange={setSelectedTopic}
                options={[
                  { value: ALL_TOPICS, label: `Все темы (${topicStats.length})` },
                  ...topicStats.map(({ topic, count }) => ({
                    value: topic,
                    label: `${topic} (${count})`,
                  })),
                ]}
              />
            ) : null}

            {hasActiveFilters ? (
              <button
                type="button"
                className="btn btn--quiet admin-notes__filter-reset"
                onClick={handleResetFilters}
              >
                Сбросить
              </button>
            ) : null}
          </div>

          {topicStats.length > 1 && topicStats.length <= ADMIN_TOPIC_PILL_LIMIT ? (
            <div className="admin-notes__topics" role="group" aria-label="Фильтр по темам">
              <button
                type="button"
                className={`admin-topic-pill${selectedTopic === ALL_TOPICS ? ' admin-topic-pill--active' : ''}`}
                aria-pressed={selectedTopic === ALL_TOPICS}
                onClick={() => setSelectedTopic(ALL_TOPICS)}
              >
                <span>Все темы</span>
                <span className="admin-topic-pill__count num">{notesByMeta.length}</span>
              </button>
              {topicStats.map(({ topic, count }) => (
                <button
                  key={topic}
                  type="button"
                  className={`admin-topic-pill${selectedTopic === topic ? ' admin-topic-pill--active' : ''}`}
                  aria-pressed={selectedTopic === topic}
                  onClick={() => setSelectedTopic(topic)}
                >
                  <span>{topic}</span>
                  <span className="admin-topic-pill__count num">{count}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {notes.length === 0 ? (
        <div className="sheet admin-notes__empty">
          <p className="admin-notes__empty-title">Уроков пока нет</p>
          <p className="meta">
            Добавьте первый урок с правилами, примерами и формулами в формате Markdown и KaTeX.
          </p>
          <button
            type="button"
            className="btn btn--secondary"
            onClick={() => setEditing('new')}
          >
            Создать урок
          </button>
        </div>
      ) : visibleNotes.length === 0 ? (
        <div className="sheet admin-notes__empty">
          <p className="admin-notes__empty-title">Ничего не нашлось</p>
          <p className="meta">Попробуйте изменить фильтры или очистить строку поиска.</p>
          <button
            type="button"
            className="btn btn--secondary"
            onClick={handleResetFilters}
          >
            Сбросить фильтры
          </button>
        </div>
      ) : (
        <div className="sheet admin-notes__sheet">
          <ul className="admin-notes__list">
            {visibleNotes.map((note) => {
              const topic = note.topic.trim();
              const subject = (note.subject ?? '').trim();
              const grade = typeof note.grade === 'number' ? note.grade : null;
              const date = formatDate(note.updatedAt || note.createdAt);
              const sections = sectionCountById.get(note.id) ?? 0;
              const textbookCount = note.textbooks?.length ?? 0;
              const metaParts = [
                sections > 0 ? sectionCountLabel(sections) : '',
                textbookCount > 0 ? textbookCountLabel(textbookCount) : '',
                typeof note.order === 'number' && note.order !== 1000
                  ? `порядок ${note.order}`
                  : '',
                date,
              ].filter(Boolean);

              const canManage = canManageNote(note);

              return (
                <li className="admin-note" key={note.id}>
                  <span className="admin-note__icon" aria-hidden="true">
                    <FileText size={18} />
                  </span>
                  <div className="admin-note__main">
                    <p className="admin-note__title">{note.title}</p>
                    <div className="admin-note__head">
                      {grade !== null ? (
                        <span className="admin-note__source num">{grade} класс</span>
                      ) : null}
                      {subject ? <span className="admin-note__source">{subject}</span> : null}
                      {topic ? <span className="topic-tag">{topic}</span> : null}
                      {note.source === 'repo' ? (
                        <span className="admin-note__source">Из файла</span>
                      ) : null}
                    </div>
                    {note.summary ? (
                      <p className="admin-note__summary">
                        <MathText text={note.summary} />
                      </p>
                    ) : null}
                    {metaParts.length > 0 ? (
                      <p className="meta num admin-note__meta">{metaParts.join(' · ')}</p>
                    ) : null}
                  </div>

                  <div className="admin-note__actions">
                    <a
                      className="btn btn--quiet admin-note__action"
                      href={`/notes/${encodeURIComponent(note.id)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Открыть урок «${note.title}» на сайте`}
                    >
                      <ExternalLink size={16} aria-hidden="true" />
                      <span>Открыть</span>
                    </a>
                    <button
                      type="button"
                      className="btn btn--quiet admin-note__action"
                      onClick={() => downloadNoteMarkdown(note)}
                      aria-label={`Скачать урок «${note.title}» в формате .md`}
                    >
                      <Download size={16} aria-hidden="true" />
                      <span>Скачать .md</span>
                    </button>
                    {canManage ? (
                      <>
                        <button
                          type="button"
                          className="btn btn--secondary admin-note__action"
                          onClick={() => setEditing(note)}
                        >
                          <Pencil size={16} aria-hidden="true" />
                          <span>Изменить</span>
                        </button>
                        <button
                          type="button"
                          className="admin-note__delete"
                          onClick={() => setPendingDelete(note)}
                          aria-label={`Удалить урок «${note.title}»`}
                        >
                          <Trash2 size={17} aria-hidden="true" />
                        </button>
                      </>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
        </>
      )}

      <AlertDialog.Root
        open={pendingDeleteTextbook !== null}
        onOpenChange={(open) => {
          if (!open && !deletingTextbook) setPendingDeleteTextbook(null);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="results-dialog-backdrop" />
          <AlertDialog.Popup className="results-dialog-popup">
            <AlertDialog.Title className="results-dialog-title">
              Удалить учебник?
            </AlertDialog.Title>
            <AlertDialog.Description className="results-dialog-text">
              {pendingDeleteTextbook
                ? `Учебник «${pendingDeleteTextbook.title}» и ссылки на него в уроках будут удалены. Отменить это действие нельзя.`
                : ''}
            </AlertDialog.Description>
            <div className="results-dialog-actions">
              <AlertDialog.Close className="btn btn--secondary" disabled={deletingTextbook}>
                Отмена
              </AlertDialog.Close>
              <button
                type="button"
                className="btn results-dialog-confirm"
                disabled={deletingTextbook}
                onClick={() => void handleConfirmDeleteTextbook()}
              >
                {deletingTextbook ? 'Удаляем…' : 'Удалить'}
              </button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>

      <AlertDialog.Root
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setPendingDelete(null);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="results-dialog-backdrop" />
          <AlertDialog.Popup className="results-dialog-popup">
            <AlertDialog.Title className="results-dialog-title">
              Удалить урок?
            </AlertDialog.Title>
            <AlertDialog.Description className="results-dialog-text">
              {pendingDelete
                ? `Урок «${pendingDelete.title}» будет удалён с сайта. Отменить это действие нельзя.`
                : ''}
            </AlertDialog.Description>
            <div className="results-dialog-actions">
              <AlertDialog.Close className="btn btn--secondary" disabled={deleting}>
                Отмена
              </AlertDialog.Close>
              <button
                type="button"
                className="btn results-dialog-confirm"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
              >
                {deleting ? 'Удаляем…' : 'Удалить'}
              </button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </div>
  );
}
