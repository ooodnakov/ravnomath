import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';
import { ArrowLeft, BookOpen, ChevronRight, FileText, Search, X } from 'lucide-react';
import { ApiError, fetchNotes } from '../api';
import { AppHeader } from '../components/AppHeader';
import { TOPIC_FALLBACK, formatDate, noteCountLabel, sectionCountLabel } from '../format';
import { MathText } from '../math/MathText';
import { MathMarkdown, renderInlineNodes } from '../math/MathMarkdown';
import { extractHeadings, parseMarkdown } from '../math/markdown.js';
import { isPlainLeftClick, navigate } from '../navigation';
import type { Note } from '../types';
import './notes.css';

const BASE_TITLE = 'Математика';
const LIST_ERROR = 'Не получилось загрузить конспекты. Попробуйте ещё раз.';
const ALL_TOPICS = '__all__';

interface NotesState {
  status: 'loading' | 'error' | 'ready';
  notes: Note[];
  message: string;
}

function noteTopic(note: Note): string {
  const trimmed = note.topic.trim();
  return trimmed ? trimmed : TOPIC_FALLBACK;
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
  const [selectedTopic, setSelectedTopic] = useState<string>(ALL_TOPICS);
  const [query, setQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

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

  const sectionCountById = useMemo(() => {
    const map = new Map<string, number>();
    for (const note of state.notes) {
      map.set(note.id, countNoteSections(note.content));
    }
    return map;
  }, [state.notes]);

  const topicStats = useMemo(() => {
    const counts = new Map<string, number>();
    for (const note of state.notes) {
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
  }, [state.notes]);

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
    return state.notes.filter((note) => {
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
  }, [state.notes, selectedTopic, query]);

  const showGroupedByTopic =
    selectedTopic === ALL_TOPICS && query.trim() === '' && topicStats.length > 1;

  const topicGroups = useMemo(() => {
    if (!showGroupedByTopic) return [];
    const grouped = new Map<string, Note[]>();
    for (const note of state.notes) {
      const topic = noteTopic(note);
      const list = grouped.get(topic);
      if (list) list.push(note);
      else grouped.set(topic, [note]);
    }
    return topicStats
      .map(({ topic }) => ({ topic, notes: grouped.get(topic) ?? [] }))
      .filter((group) => group.notes.length > 0);
  }, [showGroupedByTopic, state.notes, topicStats]);

  if (noteId) {
    return (
      <NoteDetailView
        status={state.status}
        error={state.message}
        note={activeNote}
        notes={state.notes}
        sectionCountById={sectionCountById}
        onRetry={() => setReloadToken((token) => token + 1)}
      />
    );
  }

  const handleOpenNote = (id: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    navigate(`/notes/${encodeURIComponent(id)}`);
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape' && query) {
      event.preventDefault();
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

  return (
    <div className="notes-app">
      <a className="skip-link" href="#main-content">
        К содержимому
      </a>
      <AppHeader activeSection="notes" />
      <main id="main-content" className="page page-enter">
        <div className="wrap">
          <header className="notes-intro">
            <h1>Конспекты</h1>
            <p className="notes-lead">
              Правила, формулы и разобранные примеры по темам.
            </p>
          </header>

          {state.status === 'loading' ? (
            <p className="notice" role="status" aria-live="polite">
              Загружаем конспекты…
            </p>
          ) : null}

          {state.status === 'error' ? (
            <div className="notice notice--error notes-error" role="alert">
              <span>{state.message}</span>
              <button
                type="button"
                className="btn btn--quiet notes-error__action"
                onClick={() => setReloadToken((token) => token + 1)}
              >
                Повторить
              </button>
            </div>
          ) : null}

          {state.status === 'ready' && state.notes.length === 0 ? (
            <div className="sheet notes-empty">
              <p className="notes-empty__title">Пока нет конспектов</p>
              <p className="meta">Преподаватель добавит материалы по темам здесь.</p>
            </div>
          ) : null}

          {state.status === 'ready' && state.notes.length > 0 ? (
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
                      <span className="notes-topic-pill__count num">{state.notes.length}</span>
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

                {state.notes.length > 1 ? (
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
                  {topicGroups.map((group, groupIndex) => (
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
                        onOpen={handleOpenNote(note.id)}
                      />
                    ))}
                  </div>
                </>
              )}
            </>
          ) : null}
        </div>
      </main>
    </div>
  );
}

interface NoteRowProps {
  note: Note;
  sectionCount: number;
  showTopic: boolean;
  onOpen: (event: MouseEvent<HTMLAnchorElement>) => void;
}

function NoteRow({ note, sectionCount, showTopic, onOpen }: NoteRowProps) {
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

interface NoteDetailViewProps {
  status: 'loading' | 'error' | 'ready';
  error: string;
  note: Note | null;
  notes: Note[];
  sectionCountById: Map<string, number>;
  onRetry: () => void;
}

function NoteDetailView({
  status,
  error,
  note,
  notes,
  sectionCountById,
  onRetry,
}: NoteDetailViewProps) {
  const blocks = useMemo(() => (note ? parseMarkdown(note.content) : []), [note]);
  const headings = useMemo(() => extractHeadings(blocks), [blocks]);

  const nextSuggestion = useMemo(
    () => (note ? findNextNote(notes, note) : null),
    [notes, note],
  );

  useEffect(() => {
    if (!note) return;
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [note?.id]);

  const handleBack = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    navigate('/notes');
  };

  const handleHomeworks = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    navigate('/');
  };

  const handleOpenNote = (id: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    navigate(`/notes/${encodeURIComponent(id)}`);
  };

  const handleJumpHeading = (headingId: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    const target = document.getElementById(headingId);
    if (!target) return;
    event.preventDefault();
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    window.history.replaceState(null, '', `#${headingId}`);
  };

  const sectionCount = note ? sectionCountById.get(note.id) ?? 0 : 0;
  const noteMeta = note ? formatNoteMeta(sectionCount, formatNoteDate(note)) : '';
  const noteTopicText = note ? note.topic.trim() : '';

  let majorIndex = 0;

  return (
    <div className="notes-app">
      <a className="skip-link" href="#main-content">
        К содержимому
      </a>
      <AppHeader activeSection="notes" />
      <main id="main-content" className="page page-enter">
        <div className="wrap">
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
              <a
                href="/notes"
                className="btn btn--secondary notes-empty__reset"
                onClick={handleBack}
              >
                Вернуться к списку
              </a>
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
                  <h1>{note.title}</h1>
                  {note.summary ? (
                    <p className="note-head__summary">
                      <MathText text={note.summary} />
                    </p>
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
            </article>
          ) : null}
        </div>
      </main>
    </div>
  );
}
