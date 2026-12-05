import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Field } from '@base-ui/react/field';
import { Toast } from '@base-ui/react/toast';
import { ArrowLeft, ExternalLink, FileText, Pencil, Plus, Trash2 } from 'lucide-react';
import { ApiError, createNote, deleteNote, updateNote } from '../api';
import { TOPIC_FALLBACK, formatDate, noteCountLabel, sectionCountLabel } from '../format';
import { MathText } from '../math/MathText';
import { hasMath } from '../math/parse.js';
import { MathMarkdown } from '../math/MathMarkdown';
import { extractHeadings, parseMarkdown } from '../math/markdown.js';
import type { Note, NoteInput } from '../types';
import './notes-admin.css';

const ALL_TOPICS = '__all__';
const COMPACT_MEDIA_QUERY = '(max-width: 860px)';

interface NotesManagerProps {
  secret: string;
  notes: Note[];
  topics: string[];
  onNoteSaved: (note: Note) => void;
  onNoteDeleted: (id: string) => void;
}

type EditorViewMode = 'write' | 'split' | 'preview';

interface SnippetAction {
  label: string;
  title: string;
  before: string;
  after?: string;
  placeholder: string;
  block?: boolean;
}

const BOLD_SNIPPET: SnippetAction = {
  label: 'Жирный',
  title: 'Выделить полужирным (Ctrl+B)',
  before: '**',
  after: '**',
  placeholder: 'важная мысль',
};

const SNIPPETS: SnippetAction[] = [
  {
    label: 'Заголовок',
    title: 'Вставить подзаголовок',
    before: '## ',
    placeholder: 'Название раздела',
    block: true,
  },
  BOLD_SNIPPET,
  {
    label: 'Список',
    title: 'Вставить маркированный список',
    before: '- ',
    placeholder: 'Пункт списка',
    block: true,
  },
  {
    label: 'Правило',
    title: 'Вставить блок правила',
    before: '> **Правило.** ',
    placeholder: 'Сформулируйте правило',
    block: true,
  },
  {
    label: 'Пример',
    title: 'Вставить блок примера',
    before: '> **Пример.** ',
    placeholder: 'Разбор примера',
    block: true,
  },
  {
    label: 'Важно',
    title: 'Вставить блок важного замечания',
    before: '> **Важно.** ',
    placeholder: 'Обратите внимание на это условие',
    block: true,
  },
  {
    label: 'Формула',
    title: 'Вставить строчную формулу KaTeX',
    before: '$',
    after: '$',
    placeholder: '\\frac{a}{b}',
  },
  {
    label: 'Блок формулы',
    title: 'Вставить вынесенную формулу KaTeX',
    before: '$$\n',
    after: '\n$$',
    placeholder: 'a^2 + b^2 = c^2',
    block: true,
  },
  {
    label: 'Таблица',
    title: 'Вставить таблицу Markdown',
    before: '| Показатель | Значение |\n| :--- | :---: |\n| ',
    after: ' | $1$ |',
    placeholder: 'Пример',
    block: true,
  },
];

function noteTopic(note: Note): string {
  const trimmed = note.topic.trim();
  return trimmed ? trimmed : TOPIC_FALLBACK;
}

function countNoteSections(content: string): number {
  const headings = extractHeadings(parseMarkdown(content));
  const major = headings.filter((heading) => heading.level <= 2).length;
  return major > 0 ? major : headings.length;
}

function emptyDraft(): NoteInput {
  return { title: '', topic: '', summary: '', content: '' };
}

function validateDraft(draft: NoteInput): Record<string, string> {
  const errors: Record<string, string> = {};
  const title = draft.title.trim();
  const topic = draft.topic.trim();
  const summary = draft.summary.trim();

  if (!title) errors.title = 'Укажите название конспекта';
  else if (title.length > 160) errors.title = 'Не больше 160 символов';

  if (topic.length > 60) errors.topic = 'Не больше 60 символов';
  if (summary.length > 300) errors.summary = 'Не больше 300 символов';

  if (!draft.content.trim()) errors.content = 'Добавьте текст конспекта';
  else if (draft.content.length > 40000) errors.content = 'Текст конспекта слишком длинный';

  return errors;
}

function useCompactViewport(): boolean {
  const [compact, setCompact] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia(COMPACT_MEDIA_QUERY).matches : false,
  );

  useEffect(() => {
    const media = window.matchMedia(COMPACT_MEDIA_QUERY);
    const onChange = (event: MediaQueryListEvent) => setCompact(event.matches);
    setCompact(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  return compact;
}

export function NotesManager({
  secret,
  notes,
  topics,
  onNoteSaved,
  onNoteDeleted,
}: NotesManagerProps) {
  const toast = Toast.useToastManager();
  const [editing, setEditing] = useState<'new' | Note | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Note | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [selectedTopic, setSelectedTopic] = useState<string>(ALL_TOPICS);

  const sectionCountById = useMemo(() => {
    const map = new Map<string, number>();
    for (const note of notes) {
      map.set(note.id, countNoteSections(note.content));
    }
    return map;
  }, [notes]);

  const topicStats = useMemo(() => {
    const counts = new Map<string, number>();
    for (const note of notes) {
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
  }, [notes]);

  useEffect(() => {
    if (
      selectedTopic !== ALL_TOPICS &&
      !topicStats.some((item) => item.topic === selectedTopic)
    ) {
      setSelectedTopic(ALL_TOPICS);
    }
  }, [selectedTopic, topicStats]);

  const visibleNotes = useMemo(() => {
    if (selectedTopic === ALL_TOPICS) return notes;
    return notes.filter((note) => noteTopic(note) === selectedTopic);
  }, [notes, selectedTopic]);

  const handleConfirmDelete = async () => {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    try {
      await deleteNote(secret, pendingDelete.id);
      onNoteDeleted(pendingDelete.id);
      toast.add({ title: 'Конспект удалён', type: 'success', timeout: 4000 });
      setPendingDelete(null);
    } catch (error) {
      toast.add({
        title: 'Не получилось удалить конспект',
        description: error instanceof ApiError ? error.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 6000,
      });
    } finally {
      setDeleting(false);
    }
  };

  if (editing !== null) {
    return (
      <NoteEditorForm
        secret={secret}
        initialNote={editing === 'new' ? null : editing}
        topics={topics}
        onCancel={() => setEditing(null)}
        onSaved={(saved) => {
          onNoteSaved(saved);
          setEditing(null);
        }}
      />
    );
  }

  return (
    <div className="admin-notes">
      <div className="admin-notes__toolbar">
        <p className="meta num" role="status" aria-live="polite">
          {notes.length === 0
            ? 'Конспектов пока нет'
            : selectedTopic !== ALL_TOPICS
              ? `Показано: ${noteCountLabel(visibleNotes.length)} из ${notes.length}`
              : noteCountLabel(notes.length)}
        </p>
        <button
          type="button"
          className="btn"
          onClick={() => setEditing('new')}
        >
          <Plus size={18} aria-hidden="true" />
          Новый конспект
        </button>
      </div>

      {topicStats.length > 1 ? (
        <div className="admin-notes__topics" role="group" aria-label="Фильтр по темам">
          <button
            type="button"
            className={`admin-topic-pill${selectedTopic === ALL_TOPICS ? ' admin-topic-pill--active' : ''}`}
            aria-pressed={selectedTopic === ALL_TOPICS}
            onClick={() => setSelectedTopic(ALL_TOPICS)}
          >
            <span>Все темы</span>
            <span className="admin-topic-pill__count num">{notes.length}</span>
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

      {notes.length === 0 ? (
        <div className="sheet admin-notes__empty">
          <p className="admin-notes__empty-title">Конспектов пока нет</p>
          <p className="meta">
            Добавьте первый конспект с правилами, примерами и формулами в формате Markdown и KaTeX.
          </p>
          <button
            type="button"
            className="btn btn--secondary"
            onClick={() => setEditing('new')}
          >
            Создать конспект
          </button>
        </div>
      ) : (
        <div className="sheet admin-notes__sheet">
          <ul className="admin-notes__list">
            {visibleNotes.map((note) => {
              const topic = note.topic.trim();
              const date = formatDate(note.updatedAt || note.createdAt);
              const sections = sectionCountById.get(note.id) ?? 0;
              const metaParts = [
                sections > 0 ? sectionCountLabel(sections) : '',
                date,
              ].filter(Boolean);

              return (
                <li className="admin-note" key={note.id}>
                  <span className="admin-note__icon" aria-hidden="true">
                    <FileText size={18} />
                  </span>
                  <div className="admin-note__main">
                    <div className="admin-note__head">
                      {topic ? <span className="topic-tag">{topic}</span> : null}
                      {metaParts.length > 0 ? (
                        <span className="meta num">{metaParts.join(', ')}</span>
                      ) : null}
                    </div>
                    <p className="admin-note__title">{note.title}</p>
                    {note.summary ? (
                      <p className="admin-note__summary">
                        <MathText text={note.summary} />
                      </p>
                    ) : null}
                  </div>

                  <div className="admin-note__actions">
                    <a
                      className="btn btn--quiet admin-note__action"
                      href={`/notes/${encodeURIComponent(note.id)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Открыть конспект «${note.title}» на сайте`}
                    >
                      <ExternalLink size={16} aria-hidden="true" />
                      <span>Открыть</span>
                    </a>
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
                      aria-label={`Удалить конспект «${note.title}»`}
                    >
                      <Trash2 size={17} aria-hidden="true" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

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
              Удалить конспект?
            </AlertDialog.Title>
            <AlertDialog.Description className="results-dialog-text">
              {pendingDelete
                ? `Конспект «${pendingDelete.title}» будет удалён с сайта. Отменить это действие нельзя.`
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

interface NoteEditorFormProps {
  secret: string;
  initialNote: Note | null;
  topics: string[];
  onCancel: () => void;
  onSaved: (note: Note) => void;
}

function NoteEditorForm({
  secret,
  initialNote,
  topics,
  onCancel,
  onSaved,
}: NoteEditorFormProps) {
  const toast = Toast.useToastManager();
  const uid = useId();
  const topicListId = `${uid}-topics`;
  const contentId = `${uid}-content`;
  const isCompactViewport = useCompactViewport();

  const formRef = useRef<HTMLFormElement | null>(null);
  const titleRef = useRef<HTMLInputElement | null>(null);
  const topicRef = useRef<HTMLInputElement | null>(null);
  const summaryRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const initialDraft = useMemo<NoteInput>(
    () =>
      initialNote
        ? {
            title: initialNote.title,
            topic: initialNote.topic,
            summary: initialNote.summary,
            content: initialNote.content,
          }
        : emptyDraft(),
    [initialNote],
  );

  const [draft, setDraft] = useState<NoteInput>(initialDraft);
  const [mode, setMode] = useState<EditorViewMode>(() => (isCompactViewport ? 'write' : 'split'));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const effectiveMode: EditorViewMode =
    isCompactViewport && mode === 'split' ? 'write' : mode;

  const isDirty =
    draft.title !== initialDraft.title ||
    draft.topic !== initialDraft.topic ||
    draft.summary !== initialDraft.summary ||
    draft.content !== initialDraft.content;

  useEffect(() => {
    if (!isDirty || saving) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDirty, saving]);

  const summaryHasMath = useMemo(() => hasMath(draft.summary), [draft.summary]);
  const previewBlocks = useMemo(() => parseMarkdown(draft.content), [draft.content]);
  const previewSectionCount = useMemo(() => {
    const headings = extractHeadings(previewBlocks);
    const major = headings.filter((heading) => heading.level <= 2).length;
    return major > 0 ? major : headings.length;
  }, [previewBlocks]);

  const updateField = <K extends keyof NoteInput>(field: K, value: NoteInput[K]) => {
    setDraft((prev) => ({ ...prev, [field]: value }));
    setErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
    setSubmitError(null);
  };

  const applySnippet = (snippet: SnippetAction) => {
    const el = textareaRef.current;
    const value = draft.content;
    const start = el ? el.selectionStart : value.length;
    const end = el ? el.selectionEnd : value.length;
    const selected = value.slice(start, end) || snippet.placeholder;
    const needsLeadingBreak =
      snippet.block && start > 0 && value[start - 1] !== '\n' ? '\n\n' : '';
    const after = snippet.after ?? '';
    const insertion = `${needsLeadingBreak}${snippet.before}${selected}${after}`;
    const nextValue = `${value.slice(0, start)}${insertion}${value.slice(end)}`;

    updateField('content', nextValue);

    const selectionStart = start + needsLeadingBreak.length + snippet.before.length;
    const selectionEnd = selectionStart + selected.length;
    requestAnimationFrame(() => {
      if (!textareaRef.current) return;
      textareaRef.current.focus();
      textareaRef.current.setSelectionRange(selectionStart, selectionEnd);
    });
  };

  const handleTextareaKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const mod = event.ctrlKey || event.metaKey;
    if (!mod) return;
    if (event.key.toLowerCase() === 'b' && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      applySnippet(BOLD_SNIPPET);
      return;
    }
    if (event.key === 'Enter' && !saving) {
      event.preventDefault();
      formRef.current?.requestSubmit();
    }
  };

  const focusFirstInvalid = (validationErrors: Record<string, string>) => {
    if (validationErrors.title) {
      titleRef.current?.focus();
    } else if (validationErrors.topic) {
      topicRef.current?.focus();
    } else if (validationErrors.summary) {
      summaryRef.current?.focus();
    } else if (validationErrors.content) {
      if (effectiveMode === 'preview') {
        setMode(isCompactViewport ? 'write' : 'split');
        requestAnimationFrame(() => textareaRef.current?.focus());
      } else {
        textareaRef.current?.focus();
      }
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const validationErrors = validateDraft(draft);
    if (Object.keys(validationErrors).length > 0) {
      setErrors(validationErrors);
      setSubmitError('Проверьте отмеченные поля.');
      focusFirstInvalid(validationErrors);
      return;
    }

    setSaving(true);
    setSubmitError(null);
    try {
      const response = initialNote
        ? await updateNote(secret, initialNote.id, draft)
        : await createNote(secret, draft);
      toast.add({
        title: initialNote ? 'Конспект сохранён' : 'Конспект опубликован',
        type: 'success',
        timeout: 4000,
      });
      onSaved(response.note);
    } catch (error) {
      const message =
        error instanceof ApiError
          ? error.message
          : 'Не получилось сохранить конспект. Попробуйте ещё раз.';
      setSubmitError(message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form ref={formRef} className="note-editor" onSubmit={handleSubmit} noValidate>
      <div className="note-editor__top">
        <button
          type="button"
          className="btn btn--quiet note-editor__back"
          onClick={onCancel}
          disabled={saving}
        >
          <ArrowLeft size={17} aria-hidden="true" />
          Все конспекты
        </button>
        <h2 className="note-editor__heading">
          {initialNote ? 'Редактирование конспекта' : 'Новый конспект'}
        </h2>
      </div>

      <div className="note-editor__meta">
        <Field.Root className="field">
          <Field.Label className="field__label">Название</Field.Label>
          <Field.Control
            ref={titleRef}
            name="note-title"
            autoComplete="off"
            className="input"
            value={draft.title}
            maxLength={160}
            placeholder="Например: Дроби и проценты"
            aria-invalid={errors.title ? true : undefined}
            onChange={(event) => updateField('title', event.target.value)}
          />
          {errors.title ? (
            <p className="field__error" role="alert">
              {errors.title}
            </p>
          ) : null}
        </Field.Root>

        <Field.Root className="field">
          <Field.Label className="field__label">Тема</Field.Label>
          <Field.Control
            ref={topicRef}
            name="note-topic"
            autoComplete="off"
            className="input"
            list={topicListId}
            value={draft.topic}
            maxLength={60}
            placeholder="Например: Дроби"
            aria-invalid={errors.topic ? true : undefined}
            onChange={(event) => updateField('topic', event.target.value)}
          />
          <datalist id={topicListId}>
            {topics.map((topic) => (
              <option key={topic} value={topic} />
            ))}
          </datalist>
          {errors.topic ? (
            <p className="field__error" role="alert">
              {errors.topic}
            </p>
          ) : null}
        </Field.Root>
      </div>

      <Field.Root className="field">
        <Field.Label className="field__label">Краткое описание</Field.Label>
        <Field.Control
          ref={summaryRef}
          name="note-summary"
          autoComplete="off"
          className="input"
          value={draft.summary}
          maxLength={300}
          placeholder="Коротко: о чём этот конспект (показывается в списке)"
          aria-invalid={errors.summary ? true : undefined}
          onChange={(event) => updateField('summary', event.target.value)}
        />
        {summaryHasMath ? (
          <div className="note-editor__summary-preview">
            <span className="meta">Предпросмотр:</span>
            <MathText className="note-editor__summary-preview-value" text={draft.summary} />
          </div>
        ) : null}
        {errors.summary ? (
          <p className="field__error" role="alert">
            {errors.summary}
          </p>
        ) : null}
      </Field.Root>

      <div className="note-editor__body-header">
        <div className="note-editor__modes" role="group" aria-label="Режим просмотра">
          <button
            type="button"
            className={`note-editor__mode${effectiveMode === 'write' ? ' note-editor__mode--active' : ''}`}
            aria-pressed={effectiveMode === 'write'}
            onClick={() => setMode('write')}
          >
            Текст
          </button>
          {!isCompactViewport ? (
            <button
              type="button"
              className={`note-editor__mode${effectiveMode === 'split' ? ' note-editor__mode--active' : ''}`}
              aria-pressed={effectiveMode === 'split'}
              onClick={() => setMode('split')}
            >
              Рядом
            </button>
          ) : null}
          <button
            type="button"
            className={`note-editor__mode${effectiveMode === 'preview' ? ' note-editor__mode--active' : ''}`}
            aria-pressed={effectiveMode === 'preview'}
            onClick={() => setMode('preview')}
          >
            Предпросмотр
          </button>
        </div>

        <p className="field__hint">
          Markdown и формулы <code>$...$</code> и <code>$$...$$</code>
        </p>
      </div>

      {effectiveMode !== 'preview' ? (
        <div className="note-editor__snippets" role="toolbar" aria-label="Вставка форматирования">
          {SNIPPETS.map((snippet) => (
            <button
              key={snippet.label}
              type="button"
              className="note-editor__snippet"
              title={snippet.title}
              onClick={() => applySnippet(snippet)}
            >
              {snippet.label}
            </button>
          ))}
        </div>
      ) : null}

      <div className={`note-editor__panes note-editor__panes--${effectiveMode}`}>
        {effectiveMode !== 'preview' ? (
          <div className="field note-editor__write-pane">
            <label className="sr-only" htmlFor={contentId}>
              Текст конспекта
            </label>
            <textarea
              id={contentId}
              name="note-content"
              ref={textareaRef}
              className="textarea note-editor__textarea"
              value={draft.content}
              placeholder={'## Правило\n\nЗапиши формулу с помощью $\\frac{a}{b}$ или вынеси её на отдельную строку:\n\n$$\na^2 + b^2 = c^2\n$$'}
              aria-invalid={errors.content ? true : undefined}
              onChange={(event) => updateField('content', event.target.value)}
              onKeyDown={handleTextareaKeyDown}
            />
            {errors.content ? (
              <p className="field__error" role="alert">
                {errors.content}
              </p>
            ) : null}
          </div>
        ) : null}

        {effectiveMode !== 'write' ? (
          <div className="sheet note-editor__preview-pane" aria-label="Предпросмотр конспекта">
            <div className="note-editor__preview-head">
              {draft.topic.trim() || previewSectionCount > 0 ? (
                <div className="note-editor__preview-meta">
                  {draft.topic.trim() ? (
                    <span className="topic-tag">{draft.topic.trim()}</span>
                  ) : null}
                  {previewSectionCount > 0 ? (
                    <span className="meta num">{sectionCountLabel(previewSectionCount)}</span>
                  ) : null}
                </div>
              ) : null}
              <h3 className="note-editor__preview-title">
                {draft.title.trim() || 'Без названия'}
              </h3>
              {draft.summary.trim() ? (
                <p className="note-editor__preview-summary">
                  <MathText text={draft.summary} />
                </p>
              ) : null}
            </div>
            {draft.content.trim() ? (
              <MathMarkdown content={draft.content} blocks={previewBlocks} />
            ) : (
              <p className="meta">Здесь появится предпросмотр текста и формул.</p>
            )}
          </div>
        ) : null}
      </div>

      {submitError ? (
        <p className="notice notice--error" role="alert">
          {submitError}
        </p>
      ) : null}

      <div className="note-editor__actions">
        <button type="submit" className="btn" disabled={saving}>
          {saving
            ? 'Сохраняем…'
            : initialNote
              ? 'Сохранить изменения'
              : 'Опубликовать конспект'}
        </button>
        <button
          type="button"
          className="btn btn--secondary"
          onClick={onCancel}
          disabled={saving}
        >
          Отмена
        </button>
      </div>
    </form>
  );
}
