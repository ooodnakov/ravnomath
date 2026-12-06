import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';
import { ArrowLeft, BookOpen, Check, ChevronRight, FileText, Search, X } from 'lucide-react';
import { ApiError, fetchNotes } from '../api';
import { AppHeader } from '../components/AppHeader';
import { TOPIC_FALLBACK, formatDate, noteCountLabel, sectionCountLabel } from '../format';
import { MathText } from '../math/MathText';
import { MathMarkdown, renderInlineNodes } from '../math/MathMarkdown';
import { extractHeadings, parseMarkdown } from '../math/markdown.js';
import { isPlainLeftClick, navigate } from '../navigation';
import { fetchLessonProgress, updateLessonProgress } from '../platform/studentApi';
import type { Note } from '../types';
import './notes.css';

const BASE_TITLE = 'Математика';
const LIST_ERROR = 'Не получилось загрузить конспекты. Попробуйте ещё раз.';
const ALL_TOPICS = '__all__';
const DEFAULT_ORDER = 1000;

interface NotesState {
  status: 'loading' | 'error' | 'ready';
  notes: Note[];
  message: string;
}

export interface NoteTopicGroup {
  topic: string;
  notes: Note[];
}

export function noteTopic(note: Note): string {
  const trimmed = note.topic.trim();
  return trimmed ? trimmed : TOPIC_FALLBACK;
}

function noteOrder(note: Note): number {
  return typeof note.order === 'number' && Number.isFinite(note.order)
    ? note.order
    : DEFAULT_ORDER;
}

export function groupNotesByTopic(notes: Note[]): NoteTopicGroup[] {
  const grouped = new Map<string, { minOrder: number; items: Array<{ note: Note; idx: number }> }>();

  notes.forEach((note, idx) => {
    const topic = noteTopic(note);
    const order = noteOrder(note);
    const existing = grouped.get(topic);
    if (existing) {
      existing.items.push({ note, idx });
      if (order < existing.minOrder) existing.minOrder = order;
    } else {
      grouped.set(topic, { minOrder: order, items: [{ note, idx }] });
    }
  });

  return Array.from(grouped.entries())
    .sort(([topicA, dataA], [topicB, dataB]) => {
      if (topicA === TOPIC_FALLBACK) return 1;
      if (topicB === TOPIC_FALLBACK) return -1;
      if (dataA.minOrder !== dataB.minOrder) return dataA.minOrder - dataB.minOrder;
      return topicA.localeCompare(topicB, 'ru');
    })
    .map(([topic, data]) => ({
      topic,
      notes: data.items
        .sort((a, b) => {
          const orderDiff = noteOrder(a.note) - noteOrder(b.note);
          return orderDiff !== 0 ? orderDiff : a.idx - b.idx;
        })
        .map((entry) => entry.note),
    }));
}

function formatNoteDate(note: Note): string {
  const updated = formatDate(note.updatedAt);
  const created = formatDate(note.createdAt);
  if (updated && created && updated !== created) {
    return `Обновлён ${updated}`;
  }
  return updated || created;
}

function countNoteSections(content: string): number {
  const headings = extractHeadings(parseMarkdown(content));
  const major = headings.filter((heading) => heading.level <= 2).length;
  return major > 0 ? major : headings.length;
}

function formatNoteMeta(sectionCount: number, date: string): string {
  const parts: string[] = [];
  if (sectionCount > 0) parts.push(sectionCountLabel(sectionCount));
  if (date) parts.push(date);
  return parts.join(', ');
}

export interface NotesCatalogProps {
  status: 'loading' | 'error' | 'ready';
  notes: Note[];
  error: string;
  onRetry: () => void;
  onOpenNote: (id: string) => void;
  completedLessonIds?: ReadonlySet<string>;
  initialTopic?: string;
  embedded?: boolean;
}

export function NotesCatalog({
  status,
  notes,
  error,
  onRetry,
  onOpenNote,
  completedLessonIds,
  initialTopic,
  embedded = false,
}: NotesCatalogProps) {
  const [selectedTopic, setSelectedTopic] = useState<string>(
    () => (initialTopic && initialTopic.trim() ? initialTopic.trim() : ALL_TOPICS),
  );
  const [query, setQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (initialTopic && initialTopic.trim()) {
      setSelectedTopic(initialTopic.trim());
    }
  }, [initialTopic]);

  const sectionCountById = useMemo(() => {
    const map = new Map<string, number>();
    for (const note of notes) {
      map.set(note.id, countNoteSections(note.content));
    }
    return map;
  }, [notes]);

  const allTopicGroups = useMemo(() => groupNotesByTopic(notes), [notes]);

  const topicStats = useMemo(
    () => allTopicGroups.map((group) => ({ topic: group.topic, count: group.notes.length })),
    [allTopicGroups],
  );

  useEffect(() => {
    if (
      selectedTopic !== ALL_TOPICS &&
      !topicStats.some((item) => item.topic === selectedTopic)
    ) {
      setSelectedTopic(ALL_TOPICS);
    }
  }, [selectedTopic, topicStats]);

  const filteredNotes = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return notes.filter((note) => {
      if (selectedTopic !== ALL_TOPICS && noteTopic(note) !== selectedTopic) {
        return false;
      }
      if (!normalizedQuery) return true;
      return (
        note.title.toLowerCase().includes(normalizedQuery) ||
        note.topic.toLowerCase().includes(normalizedQuery) ||
        note.summary.toLowerCase().includes(normalizedQuery) ||
        note.content.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [notes, selectedTopic, query]);

  const showGroupedByTopic =
    selectedTopic === ALL_TOPICS && query.trim() === '' && topicStats.length > 1;

  const handleOpenNote = (id: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    onOpenNote(id);
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape' && query) {
      event.preventDefault();
      event.stopPropagation();
      setQuery('');
    }
  };

  const handleClearSearch = () => {
    setQuery('');
    searchInputRef.current?.focus();
  };

  const handleResetFilters = () => {
    setSelectedTopic(ALL_TOPICS);
    setQuery('');
  };

  const hasFilters = selectedTopic !== ALL_TOPICS || query.trim() !== '';

  const content = (
    <div className="wrap">
      <header className="notes-intro">
        <h1>Конспекты</h1>
        <p className="notes-lead">
          Правила, формулы и разобранные примеры по темам.
        </p>
      </header>

      {status === 'loading' ? (
        <p className="notice" role="status" aria-live="polite">
          Загружаем конспекты…
        </p>
      ) : null}

      {status === 'error' ? (
        <div className="notice notice--error notes-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="btn btn--quiet notes-error__action"
            onClick={onRetry}
          >
            Повторить
          </button>
        </div>
      ) : null}

      {status === 'ready' && notes.length === 0 ? (
        <div className="sheet notes-empty">
          <p className="notes-empty__title">Пока нет конспектов</p>
          <p className="meta">Преподаватель добавит материалы по темам здесь.</p>
        </div>
      ) : null}

      {status === 'ready' && notes.length > 0 ? (
        <>
          <section className="notes-controls" aria-label="Фильтр конспектов">
            {topicStats.length > 1 ? (
              <div className="notes-topics" role="group" aria-label="Темы">
                <button
                  type="button"
                  className={`notes-topic-pill${selectedTopic === ALL_TOPICS ? ' notes-topic-pill--active' : ''}`}
                  aria-pressed={selectedTopic === ALL_TOPICS}
                  onClick={() => setSelectedTopic(ALL_TOPICS)}
                >
                  <span>Все темы</span>
                  <span className="notes-topic-pill__count num">{notes.length}</span>
                </button>
                {topicStats.map(({ topic, count }) => (
                  <button
                    key={topic}
                    type="button"
                    className={`notes-topic-pill${selectedTopic === topic ? ' notes-topic-pill--active' : ''}`}
                    aria-pressed={selectedTopic === topic}
                    onClick={() => setSelectedTopic(topic)}
                  >
                    <span>{topic}</span>
                    <span className="notes-topic-pill__count num">{count}</span>
                  </button>
                ))}
              </div>
            ) : null}

            {notes.length > 1 ? (
              <div className="notes-search">
                <Search className="notes-search__icon" size={17} aria-hidden="true" />
                <input
                  ref={searchInputRef}
                  type="search"
                  name="notes-search"
                  autoComplete="off"
                  className="input notes-search__input"
                  placeholder="Поиск по темам и формулам"
                  aria-label="Поиск по конспектам"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={handleSearchKeyDown}
                />
                {query ? (
                  <button
                    type="button"
                    className="notes-search__clear"
                    aria-label="Очистить поиск"
                    onClick={handleClearSearch}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            ) : null}
          </section>

          {filteredNotes.length === 0 ? (
            <div className="sheet notes-empty" role="status" aria-live="polite">
              <p className="notes-empty__title">Ничего не нашлось</p>
              <p className="meta">Попробуйте другую тему или очистите поиск.</p>
              {hasFilters ? (
                <button
                  type="button"
                  className="btn btn--secondary notes-empty__reset"
                  onClick={handleResetFilters}
                >
                  Показать все конспекты
                </button>
              ) : null}
            </div>
          ) : showGroupedByTopic ? (
            <div className="note-groups">
              {allTopicGroups.map((group, groupIndex) => (
                <section
                  key={group.topic}
                  className="note-group"
                  aria-labelledby={`notes-topic-group-${groupIndex}`}
                >
                  <header className="note-group__head">
                    <h2 id={`notes-topic-group-${groupIndex}`} className="note-group__title">
                      {group.topic}
                    </h2>
                    <span className="note-group__rule" aria-hidden="true" />
                    <span className="note-group__count meta num">
                      {noteCountLabel(group.notes.length)}
                    </span>
                  </header>
                  <div className="sheet note-sheet-list">
                    {group.notes.map((note) => (
                      <NoteRow
                        key={note.id}
                        note={note}
                        sectionCount={sectionCountById.get(note.id) ?? 0}
                        showTopic={false}
                        completed={Boolean(completedLessonIds?.has(note.id))}
                        onOpen={handleOpenNote(note.id)}
                      />
                    ))}
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <>
              {hasFilters ? (
                <div className="notes-status-bar">
                  <p className="meta num" role="status" aria-live="polite">
                    {query.trim() ? 'Найдено' : 'Показано'}: {noteCountLabel(filteredNotes.length)}
                  </p>
                  <button
                    type="button"
                    className="btn btn--quiet notes-reset"
                    onClick={handleResetFilters}
                  >
                    Сбросить
                  </button>
                </div>
              ) : null}
              <div className="sheet note-sheet-list">
                {filteredNotes.map((note) => (
                  <NoteRow
                    key={note.id}
                    note={note}
                    sectionCount={sectionCountById.get(note.id) ?? 0}
                    showTopic
                    completed={Boolean(completedLessonIds?.has(note.id))}
                    onOpen={handleOpenNote(note.id)}
                  />
                ))}
              </div>
            </>
          )}
        </>
      ) : null}
    </div>
  );

  if (embedded) {
    return <div className="page page-enter notes-catalog--embedded">{content}</div>;
  }

  return (
    <div className="notes-app">
      <a className="skip-link" href="#main-content">
        К содержимому
      </a>
      <AppHeader activeSection="notes" />
      <main id="main-content" className="page page-enter">
        {content}
      </main>
    </div>
  );
}

interface NoteRowProps {
  note: Note;
  sectionCount: number;
  showTopic: boolean;
  completed?: boolean;
  onOpen: (event: MouseEvent<HTMLAnchorElement>) => void;
}

function NoteRow({ note, sectionCount, showTopic, completed = false, onOpen }: NoteRowProps) {
  const topic = note.topic.trim();
  const metaText = formatNoteMeta(sectionCount, formatNoteDate(note));

  return (
    <a
      href={`/notes/${encodeURIComponent(note.id)}`}
      className="note-row"
      onClick={onOpen}
    >
      <span className="note-row__icon" aria-hidden="true">
        <FileText size={18} />
      </span>
      <span className="note-row__body">
        {showTopic && topic ? <span className="topic-tag">{topic}</span> : null}
        <span className="note-row__title">{note.title}</span>
        {note.summary ? (
          <span className="note-row__summary">
            <MathText text={note.summary} />
          </span>
        ) : null}
        {metaText ? <span className="note-row__meta meta num">{metaText}</span> : null}
      </span>
      {completed ? (
        <span className="note-done-mark" title="Изучено" aria-label="Изучено">
          <Check size={12} aria-hidden="true" />
        </span>
      ) : null}
      <ChevronRight className="note-row__chevron" size={18} aria-hidden="true" />
    </a>
  );
}

interface NextNoteSuggestion {
  note: Note;
  label: string;
  sameTopic: boolean;
}

function findNextNote(notes: Note[], current: Note): NextNoteSuggestion | null {
  if (notes.length <= 1) return null;
  const currentTopic = noteTopic(current);
  const sameTopicNotes = notes.filter((item) => noteTopic(item) === currentTopic);
  if (sameTopicNotes.length > 1) {
    const index = sameTopicNotes.findIndex((item) => item.id === current.id);
    const next = sameTopicNotes[(index + 1) % sameTopicNotes.length];
    const label =
      currentTopic === TOPIC_FALLBACK
        ? 'Ещё в этом разделе'
        : `Ещё по теме «${currentTopic}»`;
    return { note: next, label, sameTopic: true };
  }
  const allIndex = notes.findIndex((item) => item.id === current.id);
  const next = notes[(allIndex + 1) % notes.length];
  return { note: next, label: 'Следующий конспект', sameTopic: false };
}

export interface NoteReaderProps {
  status: 'loading' | 'error' | 'ready';
  error: string;
  note: Note | null;
  notes: Note[];
  onRetry: () => void;
  onOpenNote: (id: string) => void;
  onBackToNotes: () => void;
  onBackToHomeworks: () => void;
  isAuthenticated?: boolean;
  lessonCompleted?: boolean;
  onLessonStatusChange?: (lessonId: string, status: 'reading' | 'completed') => void;
  embedded?: boolean;
  isSecondaryPane?: boolean;
}

export function NoteReader({
  status,
  error,
  note,
  notes,
  onRetry,
  onOpenNote,
  onBackToNotes,
  onBackToHomeworks,
  isAuthenticated = false,
  lessonCompleted,
  onLessonStatusChange,
  embedded = false,
  isSecondaryPane = false,
}: NoteReaderProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const blocks = useMemo(() => (note ? parseMarkdown(note.content) : []), [note]);
  const headings = useMemo(() => extractHeadings(blocks), [blocks]);
  const [completed, setCompleted] = useState(Boolean(lessonCompleted));
  const [progressSaving, setProgressSaving] = useState(false);

  useEffect(() => {
    setCompleted(Boolean(lessonCompleted));
  }, [lessonCompleted, note?.id]);

  useEffect(() => {
    if (!isAuthenticated || !note) return;
    const controller = new AbortController();
    fetchLessonProgress(note.id, controller.signal)
      .then((progress) => {
        const isDone = progress.status === 'completed';
        setCompleted(isDone);
        if (isDone) onLessonStatusChange?.(note.id, 'completed');
      })
      .catch(() => {
        // Non-blocking progress lookup.
      });
    return () => controller.abort();
  }, [isAuthenticated, note?.id]);

  const handleToggleCompleted = async () => {
    if (!isAuthenticated || !note || progressSaving) return;
    const nextStatus = completed ? 'reading' : 'completed';
    setProgressSaving(true);
    try {
      await updateLessonProgress(note.id, {
        status: nextStatus,
        scrollPct: nextStatus === 'completed' ? 100 : 50,
      });
      setCompleted(nextStatus === 'completed');
      onLessonStatusChange?.(note.id, nextStatus);
    } catch {
      // Keep previous state on transient network failure.
    } finally {
      setProgressSaving(false);
    }
  };

  const nextSuggestion = useMemo(
    () => (note ? findNextNote(notes, note) : null),
    [notes, note],
  );

  useEffect(() => {
    if (!note) return;
    if (embedded) {
      const scroller = containerRef.current?.closest('.wb-pane__scroll');
      if (scroller) {
        scroller.scrollTo({ top: 0, behavior: 'auto' });
      }
      return;
    }
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [embedded, note?.id]);

  const handleBack = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    onBackToNotes();
  };

  const handleHomeworks = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    onBackToHomeworks();
  };

  const handleOpenNote = (id: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    onOpenNote(id);
  };

  const handleJumpHeading = (headingId: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    const scope = containerRef.current;
    const target = scope
      ? Array.from(scope.querySelectorAll<HTMLElement>('h2[id], h3[id], h4[id]')).find(
          (element) => element.id === headingId,
        ) ?? null
      : document.getElementById(headingId);
    if (!target) return;
    event.preventDefault();
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    if (!isSecondaryPane) {
      window.history.replaceState(null, '', `#${headingId}`);
    }
  };

  const sectionCount = useMemo(() => {
    if (!note) return 0;
    const major = headings.filter((heading) => heading.level <= 2).length;
    return major > 0 ? major : headings.length;
  }, [note, headings]);

  const noteMeta = note ? formatNoteMeta(sectionCount, formatNoteDate(note)) : '';
  const noteTopicText = note ? note.topic.trim() : '';
  const HeadingTag = isSecondaryPane ? 'h2' : 'h1';

  let majorIndex = 0;

  const content = (
    <div className="wrap" ref={containerRef}>
      {!isSecondaryPane ? (
        <div className="note-breadcrumbs">
          <a href="/notes" className="btn btn--quiet note-back" onClick={handleBack}>
            <ArrowLeft size={17} aria-hidden="true" />
            <span>Все конспекты</span>
          </a>
          {noteTopicText ? (
            <>
              <span className="note-breadcrumbs__sep" aria-hidden="true">
                /
              </span>
              <span className="note-breadcrumbs__topic meta">{noteTopicText}</span>
            </>
          ) : null}
        </div>
      ) : null}

      {status === 'loading' ? (
        <p className="notice" role="status" aria-live="polite">
          Загружаем конспект…
        </p>
      ) : null}

      {status === 'error' ? (
        <div className="notice notice--error notes-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="btn btn--quiet notes-error__action"
            onClick={onRetry}
          >
            Повторить
          </button>
        </div>
      ) : null}

      {status === 'ready' && !note ? (
        <div className="sheet notes-empty">
          <p className="notes-empty__title">Конспект не найден</p>
          <p className="meta">Возможно, его удалили или ссылка устарела.</p>
          {!isSecondaryPane ? (
            <a
              href="/notes"
              className="btn btn--secondary notes-empty__reset"
              onClick={handleBack}
            >
              Вернуться к списку
            </a>
          ) : null}
        </div>
      ) : null}

      {status === 'ready' && note ? (
        <article className="note-article">
          <div className="sheet note-sheet">
            <header className="note-head">
              {noteTopicText || noteMeta ? (
                <div className="note-head__meta">
                  {noteTopicText ? <span className="topic-tag">{noteTopicText}</span> : null}
                  {noteMeta ? <span className="meta num">{noteMeta}</span> : null}
                </div>
              ) : null}
              <HeadingTag className="note-head__title">{note.title}</HeadingTag>
              {note.summary ? (
                <p className="note-head__summary">
                  <MathText text={note.summary} />
                </p>
              ) : null}
              {isAuthenticated ? (
                <div className="note-progress-row">
                  <button
                    type="button"
                    className="note-complete-btn"
                    aria-pressed={completed}
                    disabled={progressSaving}
                    onClick={() => void handleToggleCompleted()}
                  >
                    <Check size={16} aria-hidden="true" />
                    <span>
                      {progressSaving
                        ? 'Сохраняем…'
                        : completed
                          ? 'Изучено'
                          : 'Отметить изученным'}
                    </span>
                  </button>
                </div>
              ) : null}
            </header>

            <hr className="divider note-head__rule" />

            {headings.length >= 2 ? (
              <nav className="note-toc" aria-label="Оглавление конспекта">
                <p className="note-toc__title">
                  <BookOpen size={15} aria-hidden="true" />
                  <span>Оглавление</span>
                </p>
                <ol className="note-toc__list">
                  {headings.map((heading) => {
                    const isSub = heading.level >= 3;
                    if (!isSub) majorIndex += 1;
                    return (
                      <li
                        key={heading.id}
                        className={`note-toc__item${isSub ? ' note-toc__item--sub' : ''}`}
                      >
                        <a
                          className="note-toc__link"
                          href={`#${heading.id}`}
                          onClick={handleJumpHeading(heading.id)}
                        >
                          <span className="note-toc__marker num" aria-hidden="true">
                            {isSub ? '—' : majorIndex}
                          </span>
                          <span className="note-toc__text">
                            {renderInlineNodes(heading.children)}
                          </span>
                        </a>
                      </li>
                    );
                  })}
                </ol>
              </nav>
            ) : null}

            <div className="note-body">
              <MathMarkdown content={note.content} blocks={blocks} />
            </div>
          </div>

          {nextSuggestion ? (
            <nav className="note-next-wrap" aria-label="Дальше">
              <a
                href={`/notes/${encodeURIComponent(nextSuggestion.note.id)}`}
                className="sheet note-next"
                onClick={handleOpenNote(nextSuggestion.note.id)}
              >
                <span className="note-next__body">
                  <span className="note-next__head">
                    <span className="meta">{nextSuggestion.label}</span>
                    {!nextSuggestion.sameTopic && nextSuggestion.note.topic.trim() ? (
                      <span className="topic-tag">{nextSuggestion.note.topic.trim()}</span>
                    ) : null}
                  </span>
                  <span className="note-next__title">{nextSuggestion.note.title}</span>
                </span>
                <ChevronRight className="note-next__chevron" size={18} aria-hidden="true" />
              </a>
            </nav>
          ) : null}

          {!isSecondaryPane ? (
            <footer className="note-footer">
              <a
                href="/notes"
                className="btn btn--secondary"
                onClick={handleBack}
              >
                <ArrowLeft size={16} aria-hidden="true" />
                Все конспекты
              </a>
              <a
                href="/"
                className="btn btn--quiet"
                onClick={handleHomeworks}
              >
                К домашним работам
              </a>
            </footer>
          ) : null}
        </article>
      ) : null}
    </div>
  );

  if (embedded) {
    return <div className="page page-enter note-reader--embedded">{content}</div>;
  }

  return (
    <div className="notes-app">
      <a className="skip-link" href="#main-content">
        К содержимому
      </a>
      <AppHeader activeSection="notes" />
      <main id="main-content" className="page page-enter">
        {content}
      </main>
    </div>
  );
}

interface NotesAppProps {
  noteId: string | null;
}

export function NotesApp({ noteId }: NotesAppProps) {
  const [state, setState] = useState<NotesState>({
    status: 'loading',
    notes: [],
    message: '',
  });
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: 'loading', notes: [], message: '' });

    fetchNotes(controller.signal)
      .then((response) => {
        setState({ status: 'ready', notes: response.notes, message: '' });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          status: 'error',
          notes: [],
          message: error instanceof ApiError ? error.message : LIST_ERROR,
        });
      });

    return () => controller.abort();
  }, [reloadToken]);

  const activeNote = useMemo(
    () => (noteId ? state.notes.find((item) => item.id === noteId) ?? null : null),
    [noteId, state.notes],
  );

  useEffect(() => {
    if (activeNote) {
      document.title = `${activeNote.title} — ${BASE_TITLE}`;
    } else {
      document.title = `Конспекты — ${BASE_TITLE}`;
    }
    return () => {
      document.title = BASE_TITLE;
    };
  }, [activeNote]);

  const handleRetry = () => setReloadToken((token) => token + 1);
  const handleOpenNote = (id: string) => navigate(`/notes/${encodeURIComponent(id)}`);

  if (noteId) {
    return (
      <NoteReader
        status={state.status}
        error={state.message}
        note={activeNote}
        notes={state.notes}
        onRetry={handleRetry}
        onOpenNote={handleOpenNote}
        onBackToNotes={() => navigate('/notes')}
        onBackToHomeworks={() => navigate('/')}
      />
    );
  }

  return (
    <NotesCatalog
      status={state.status}
      notes={state.notes}
      error={state.message}
      onRetry={handleRetry}
      onOpenNote={handleOpenNote}
    />
  );
}
