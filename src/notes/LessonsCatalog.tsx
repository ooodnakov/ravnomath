import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';
import { Check, ChevronRight, FileText, Search, X } from 'lucide-react';
import { AppHeader } from '../components/AppHeader';
import { TOPIC_FALLBACK, formatDate, noteCountLabel, sectionCountLabel } from '../format';
import { MathText } from '../math/MathText';
import { extractHeadings, parseMarkdown } from '../math/markdown.js';
import { isPlainLeftClick } from '../navigation';
import type { Note } from '../types';

const ALL_TOPICS = '__all__';
const DEFAULT_ORDER = 1000;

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
  const grouped = new Map<
    string,
    { minOrder: number; items: Array<{ note: Note; idx: number }> }
  >();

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

export function formatNoteDate(note: Note): string {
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

export function formatNoteMeta(sectionCount: number, date: string): string {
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
        <h1>Уроки</h1>
        <p className="notes-lead">Правила, формулы и разобранные примеры по темам.</p>
      </header>

      {status === 'loading' ? (
        <p className="notice" role="status" aria-live="polite">
          Загружаем уроки…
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
          <p className="notes-empty__title">Пока нет уроков</p>
          <p className="meta">Преподаватель добавит материалы по темам здесь.</p>
        </div>
      ) : null}

      {status === 'ready' && notes.length > 0 ? (
        <>
          <section className="notes-controls" aria-label="Фильтр уроков">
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
                  aria-label="Поиск по урокам"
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
                  Показать все уроки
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
