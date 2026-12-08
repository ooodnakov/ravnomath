import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent, KeyboardEvent } from 'react';
import { Field } from '@base-ui/react/field';
import { Toast } from '@base-ui/react/toast';
import { ArrowLeft, BookMarked, Download, Plus, Trash2, Upload } from 'lucide-react';
import { ApiError, createNote, fetchTextbooks, updateNote } from '../api';
import type { ContentApiMode } from '../api';
import { sectionCountLabel, textbookCountLabel } from '../format';
import { humanizeSlug, numericPrefixOf, parseNoteMarkdown } from '../math/frontmatter';
import { MathMarkdown } from '../math/MathMarkdown';
import { MathText } from '../math/MathText';
import { extractHeadings, parseMarkdown } from '../math/markdown';
import { hasMath } from '../math/parse';
import type { Note, NoteInput, NoteTextbookRefInput, TextbookItem } from '../types';
import {
  BOLD_SNIPPET,
  SNIPPETS,
  downloadNoteMarkdown,
  emptyDraft,
  parseOrderInput,
  validateDraft,
} from './lessonImportExport';
import type { SnippetAction } from './lessonImportExport';

const COMPACT_MEDIA_QUERY = '(max-width: 860px)';
const GRADE_OPTIONS = [5, 6, 7, 8, 9, 10, 11] as const;
const SUBJECT_SUGGESTIONS = [
  'Математика',
  'Алгебра',
  'Геометрия',
  'Вероятность и статистика',
  'Алгебра и начала анализа',
  'Алгебра и начала математического анализа',
  'Подготовка к ЕГЭ',
] as const;

type EditorViewMode = 'write' | 'split' | 'preview';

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

export interface LessonEditorFormProps {
  secret: string;
  apiMode?: ContentApiMode;
  initialNote: Note | null;
  topics: string[];
  textbooksCatalog?: TextbookItem[];
  onCancel: () => void;
  onSaved: (note: Note) => void;
}

export function LessonEditorForm({
  secret,
  apiMode = 'admin',
  initialNote,
  topics,
  textbooksCatalog,
  onCancel,
  onSaved,
}: LessonEditorFormProps) {
  const toast = Toast.useToastManager();
  const uid = useId();
  const topicListId = `${uid}-topics`;
  const subjectListId = `${uid}-subjects`;
  const contentId = `${uid}-content`;
  const isCompactViewport = useCompactViewport();

  const formRef = useRef<HTMLFormElement | null>(null);
  const titleRef = useRef<HTMLInputElement | null>(null);
  const topicRef = useRef<HTMLInputElement | null>(null);
  const orderRef = useRef<HTMLInputElement | null>(null);
  const summaryRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const loadFileRef = useRef<HTMLInputElement | null>(null);

  const initialDraft = useMemo<NoteInput>(
    () =>
      initialNote
        ? {
            title: initialNote.title,
            topic: initialNote.topic,
            summary: initialNote.summary,
            grade: initialNote.grade ?? null,
            subject: initialNote.subject ?? '',
            content: initialNote.content,
            textbooks: (initialNote.textbooks ?? []).map((tb) => ({
              textbookId: tb.textbookId,
              section: tb.section,
              pages: tb.pages,
            })),
          }
        : emptyDraft(),
    [initialNote],
  );
  const initialOrderInput =
    initialNote && typeof initialNote.order === 'number' ? String(initialNote.order) : '';

  const [draft, setDraft] = useState<NoteInput>(initialDraft);
  const [orderInput, setOrderInput] = useState<string>(initialOrderInput);
  const [mode, setMode] = useState<EditorViewMode>(() => (isCompactViewport ? 'write' : 'split'));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadedCatalog, setLoadedCatalog] = useState<TextbookItem[]>(textbooksCatalog ?? []);

  useEffect(() => {
    if (textbooksCatalog !== undefined) {
      setLoadedCatalog(textbooksCatalog);
      return;
    }
    const controller = new AbortController();
    fetchTextbooks(controller.signal)
      .then((res) => setLoadedCatalog(res.textbooks))
      .catch(() => {
        // Non-blocking catalog lookup.
      });
    return () => controller.abort();
  }, [textbooksCatalog]);

  const catalogById = useMemo(
    () => new Map(loadedCatalog.map((item) => [item.id, item])),
    [loadedCatalog],
  );

  const effectiveMode: EditorViewMode =
    isCompactViewport && mode === 'split' ? 'write' : mode;

  const isDirty =
    draft.title !== initialDraft.title ||
    draft.topic !== initialDraft.topic ||
    draft.summary !== initialDraft.summary ||
    (draft.grade ?? null) !== (initialDraft.grade ?? null) ||
    (draft.subject ?? '') !== (initialDraft.subject ?? '') ||
    draft.content !== initialDraft.content ||
    orderInput.trim() !== initialOrderInput.trim() ||
    JSON.stringify(draft.textbooks ?? []) !== JSON.stringify(initialDraft.textbooks ?? []);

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

  const updateOrderInput = (value: string) => {
    setOrderInput(value);
    setErrors((prev) => {
      if (!prev.order) return prev;
      const next = { ...prev };
      delete next.order;
      return next;
    });
    setSubmitError(null);
  };

  const updateTextbookRef = (
    index: number,
    patch: Partial<NoteTextbookRefInput>,
  ) => {
    setDraft((prev) => {
      const next = [...(prev.textbooks ?? [])];
      const current = next[index] ?? { textbookId: '', section: '', pages: '' };
      next[index] = { ...current, ...patch };
      return { ...prev, textbooks: next };
    });
    setErrors((prev) => {
      if (!prev.textbooks) return prev;
      const next = { ...prev };
      delete next.textbooks;
      return next;
    });
    setSubmitError(null);
  };

  const addTextbookRef = () => {
    const current = draft.textbooks ?? [];
    if (current.length >= 20) return;
    const defaultId = loadedCatalog[0]?.id ?? '';
    updateField('textbooks', [...current, { textbookId: defaultId, section: '', pages: '' }]);
  };

  const removeTextbookRef = (index: number) => {
    const next = (draft.textbooks ?? []).filter((_, idx) => idx !== index);
    updateField('textbooks', next);
  };

  const handleLoadMarkdownFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    try {
      const raw = await file.text();
      const parsed = parseNoteMarkdown(raw, {
        fallbackTitle: humanizeSlug(file.name),
        fallbackOrder: numericPrefixOf(file.name),
      });
      setDraft((prev) => ({
        title: parsed.title || prev.title,
        topic: parsed.topic || prev.topic,
        summary: parsed.summary,
        grade: parsed.grade !== undefined ? parsed.grade : prev.grade ?? null,
        subject: parsed.subject !== undefined ? parsed.subject : prev.subject ?? '',
        content: parsed.content,
        textbooks: parsed.textbooks ? [...parsed.textbooks] : [],
      }));
      if (parsed.order !== null) {
        setOrderInput(String(parsed.order));
      }
      setErrors({});
      setSubmitError(null);
      toast.add({
        title: `Загружен файл «${file.name}»`,
        type: 'success',
        timeout: 3500,
      });
    } catch {
      toast.add({
        title: 'Не получилось прочитать файл',
        description: file.name,
        type: 'error',
        timeout: 5000,
      });
    }
  };

  const handleExportCurrent = () => {
    const parsedOrder = parseOrderInput(orderInput);
    downloadNoteMarkdown({
      ...(initialNote?.id ? { id: initialNote.id } : {}),
      title: draft.title.trim() || 'Урок',
      topic: draft.topic.trim(),
      summary: draft.summary.trim(),
      order: parsedOrder.error ? null : parsedOrder.value,
      grade: draft.grade ?? null,
      subject: (draft.subject ?? '').trim(),
      content: draft.content,
      textbooks: (draft.textbooks ?? []).filter((ref) => ref.textbookId.trim()),
    });
  };

  const focusFirstInvalid = (validationErrors: Record<string, string>) => {
    if (validationErrors.title) {
      titleRef.current?.focus();
    } else if (validationErrors.topic) {
      topicRef.current?.focus();
    } else if (validationErrors.order) {
      orderRef.current?.focus();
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
    const validationErrors = validateDraft(draft, orderInput);
    if (Object.keys(validationErrors).length > 0) {
      setErrors(validationErrors);
      setSubmitError('Проверьте отмеченные поля.');
      focusFirstInvalid(validationErrors);
      return;
    }

    const parsedOrder = parseOrderInput(orderInput);
    const cleanTextbooks: NoteTextbookRefInput[] = (draft.textbooks ?? [])
      .map((ref) => ({
        textbookId: ref.textbookId.trim(),
        section: (ref.section ?? '').trim(),
        pages: (ref.pages ?? '').trim(),
      }))
      .filter((ref) => ref.textbookId.length > 0);
    const payload: NoteInput = {
      title: draft.title,
      topic: draft.topic,
      summary: draft.summary,
      grade: draft.grade ?? null,
      subject: (draft.subject ?? '').trim(),
      content: draft.content,
      textbooks: cleanTextbooks,
      ...(parsedOrder.value !== null ? { order: parsedOrder.value } : {}),
    };

    setSaving(true);
    setSubmitError(null);
    try {
      const response = initialNote
        ? await updateNote(secret, initialNote.id, payload, apiMode)
        : await createNote(secret, payload, apiMode);
      toast.add({
        title: initialNote ? 'Урок сохранён' : 'Урок опубликован',
        type: 'success',
        timeout: 4000,
      });
      onSaved(response.note);
    } catch (error) {
      const message =
        error instanceof ApiError
          ? error.message
          : 'Не получилось сохранить урок. Попробуйте ещё раз.';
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
          Все уроки
        </button>
        <div className="note-editor__top-row">
          <div className="note-editor__heading-group">
            <h2 className="note-editor__heading">
              {initialNote ? 'Редактирование урока' : 'Новый урок'}
            </h2>
            {initialNote?.source === 'repo' ? (
              <span className="admin-note__source">Из файла</span>
            ) : null}
          </div>
          <div className="note-editor__file-actions">
            <input
              ref={loadFileRef}
              type="file"
              accept=".md,.markdown,text/markdown"
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(event) => void handleLoadMarkdownFile(event)}
            />
            <button
              type="button"
              className="btn btn--secondary note-editor__file-btn"
              onClick={() => loadFileRef.current?.click()}
              disabled={saving}
            >
              <Upload size={16} aria-hidden="true" />
              Загрузить .md
            </button>
            <button
              type="button"
              className="btn btn--secondary note-editor__file-btn"
              onClick={handleExportCurrent}
              disabled={saving || (!draft.title.trim() && !draft.content.trim())}
            >
              <Download size={16} aria-hidden="true" />
              Скачать .md
            </button>
          </div>
        </div>
      </div>

      <div className="sheet note-editor__meta-card">
        <div className="note-editor__primary-row">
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
            <Field.Label className="field__label">Краткое описание</Field.Label>
            <Field.Control
              ref={summaryRef}
              name="note-summary"
              autoComplete="off"
              className="input"
              value={draft.summary}
              maxLength={300}
              placeholder="Кратко о теме урока"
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
        </div>

        <div className="note-editor__curriculum">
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
              placeholder="Дроби"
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

          <Field.Root className="field">
            <Field.Label className="field__label">Класс</Field.Label>
            <select
              name="note-grade"
              className="input"
              value={typeof draft.grade === 'number' ? String(draft.grade) : ''}
              aria-invalid={errors.grade ? true : undefined}
              onChange={(event) => {
                const raw = event.target.value;
                updateField('grade', raw ? Number(raw) : null);
              }}
            >
              <option value="">Не указан</option>
              {GRADE_OPTIONS.map((g) => (
                <option key={g} value={String(g)}>
                  {g} класс
                </option>
              ))}
            </select>
            {errors.grade ? (
              <p className="field__error" role="alert">
                {errors.grade}
              </p>
            ) : null}
          </Field.Root>

          <Field.Root className="field">
            <Field.Label className="field__label">Предмет</Field.Label>
            <Field.Control
              name="note-subject"
              autoComplete="off"
              className="input"
              list={subjectListId}
              value={draft.subject ?? ''}
              maxLength={80}
              placeholder="Алгебра"
              aria-invalid={errors.subject ? true : undefined}
              onChange={(event) => updateField('subject', event.target.value)}
            />
            <datalist id={subjectListId}>
              {SUBJECT_SUGGESTIONS.map((item) => (
                <option key={item} value={item} />
              ))}
            </datalist>
            {errors.subject ? (
              <p className="field__error" role="alert">
                {errors.subject}
              </p>
            ) : null}
          </Field.Root>

          <Field.Root className="field">
            <Field.Label className="field__label">Порядок</Field.Label>
            <Field.Control
              ref={orderRef}
              type="number"
              inputMode="numeric"
              step={1}
              min={-100000}
              max={100000}
              name="note-order"
              autoComplete="off"
              className="input num"
              value={orderInput}
              placeholder="1000"
              aria-invalid={errors.order ? true : undefined}
              onChange={(event) => updateOrderInput(event.target.value)}
            />
            {errors.order ? (
              <p className="field__error" role="alert">
                {errors.order}
              </p>
            ) : null}
          </Field.Root>
        </div>
      </div>

      <section className="note-editor__sources" aria-label="Учебники и источники">
        <div className="note-editor__sources-head">
          <div className="note-editor__sources-title-group">
            <BookMarked size={16} aria-hidden="true" />
            <span className="field__label">Учебники и источники</span>
            {(draft.textbooks?.length ?? 0) > 0 ? (
              <span className="meta num">
                {textbookCountLabel(draft.textbooks?.length ?? 0)}
              </span>
            ) : null}
          </div>
          <button
            type="button"
            className="btn btn--quiet note-editor__source-add"
            disabled={saving || (draft.textbooks?.length ?? 0) >= 20}
            onClick={addTextbookRef}
          >
            <Plus size={16} aria-hidden="true" />
            <span>Добавить источник</span>
          </button>
        </div>

        {(draft.textbooks?.length ?? 0) > 0 ? (
          <div className="note-editor__sources-list">
            {(draft.textbooks ?? []).map((ref, index) => {
              const hasInCatalog =
                ref.textbookId !== '' && catalogById.has(ref.textbookId);
              return (
                <div className="note-editor__source-row" key={index}>
                  {loadedCatalog.length > 0 ? (
                    <select
                      aria-label={`Учебник ${index + 1}`}
                      className="input note-editor__source-select"
                      value={ref.textbookId}
                      disabled={saving}
                      onChange={(event) =>
                        updateTextbookRef(index, { textbookId: event.target.value })
                      }
                    >
                      <option value="">Выберите учебник</option>
                      {!hasInCatalog && ref.textbookId ? (
                        <option value={ref.textbookId}>{ref.textbookId}</option>
                      ) : null}
                      {loadedCatalog.map((tb) => {
                        const suffix = [tb.authors, tb.grade].filter(Boolean).join(', ');
                        return (
                          <option key={tb.id} value={tb.id}>
                            {suffix ? `${tb.title} (${suffix})` : tb.title}
                          </option>
                        );
                      })}
                    </select>
                  ) : (
                    <input
                      aria-label={`Идентификатор учебника ${index + 1}`}
                      className="input note-editor__source-select"
                      value={ref.textbookId}
                      maxLength={80}
                      disabled={saving}
                      placeholder="Идентификатор, например: vilenkin-6"
                      onChange={(event) =>
                        updateTextbookRef(index, { textbookId: event.target.value })
                      }
                    />
                  )}
                  <input
                    aria-label={`Раздел учебника ${index + 1}`}
                    className="input note-editor__source-section"
                    value={ref.section ?? ''}
                    maxLength={200}
                    disabled={saving}
                    placeholder="Раздел, например: § 13 «Умножение дробей»"
                    onChange={(event) =>
                      updateTextbookRef(index, { section: event.target.value })
                    }
                  />
                  <input
                    aria-label={`Страницы учебника ${index + 1}`}
                    className="input num note-editor__source-pages"
                    value={ref.pages ?? ''}
                    maxLength={80}
                    disabled={saving}
                    placeholder="Стр., например: 68–74"
                    onChange={(event) =>
                      updateTextbookRef(index, { pages: event.target.value })
                    }
                  />
                  <button
                    type="button"
                    className="admin-note__delete note-editor__source-remove"
                    disabled={saving}
                    aria-label={`Удалить источник ${index + 1}`}
                    onClick={() => removeTextbookRef(index)}
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="field__hint">
            Укажите учебники, параграфы и страницы, на которые опирается урок.
          </p>
        )}

        {errors.textbooks ? (
          <p className="field__error" role="alert">
            {errors.textbooks}
          </p>
        ) : null}
      </section>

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
              Текст урока
            </label>
            <textarea
              id={contentId}
              name="note-content"
              ref={textareaRef}
              className="textarea note-editor__textarea"
              value={draft.content}
              placeholder={
                '## Правило\n\nЗапиши формулу с помощью $\\frac{a}{b}$ или вынеси её на отдельную строку:\n\n$$\na^2 + b^2 = c^2\n$$'
              }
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
          <div className="sheet note-editor__preview-pane" aria-label="Предпросмотр урока">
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
            {(draft.textbooks?.filter((ref) => ref.textbookId.trim()).length ?? 0) > 0 ? (
              <div className="note-editor__preview-sources">
                <p className="note-editor__preview-sources-title">Учебники и источники</p>
                <ul className="note-editor__preview-sources-list">
                  {(draft.textbooks ?? [])
                    .filter((ref) => ref.textbookId.trim())
                    .map((ref, idx) => {
                      const tb = catalogById.get(ref.textbookId.trim());
                      const title = tb
                        ? [tb.authors, tb.title, tb.grade].filter(Boolean).join(' · ')
                        : ref.textbookId.trim();
                      const loc = [
                        (ref.section ?? '').trim(),
                        (ref.pages ?? '').trim() ? `с. ${(ref.pages ?? '').trim()}` : '',
                      ]
                        .filter(Boolean)
                        .join(' · ');
                      return (
                        <li key={`${idx}-${ref.textbookId}`}>
                          <span>{title}</span>
                          {loc ? <span className="meta num"> — {loc}</span> : null}
                        </li>
                      );
                    })}
                </ul>
              </div>
            ) : null}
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
              : 'Опубликовать урок'}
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
