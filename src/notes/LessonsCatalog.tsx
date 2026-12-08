import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';
import { Check, ChevronRight, FileText, Search, X } from 'lucide-react';
import { AppHeader } from '../components/AppHeader';
import { TOPIC_FALLBACK, formatDate, noteCountLabel, sectionCountLabel } from '../format';
import { MathText } from '../math/MathText';
import { countMarkdownSections } from '../math/frontmatter';
import { isPlainLeftClick } from '../navigation';
import type { Note } from '../types';

const ALL_TOPICS = '__all__';
const ALL_GRADES = 'all';
const ALL_SUBJECTS = '__all__';
const DEFAULT_ORDER = 1000;
const AUTO_COLLAPSE_THRESHOLD = 25;
const TOPIC_PILL_LIMIT = 12;

export interface NoteTopicGroup {
  topic: string;
  notes: Note[];
}

export function noteTopic(note: Note): string {
  const trimmed = note.topic.trim();
  return trimmed ? trimmed : TOPIC_FALLBACK;
}

export function parseStudentGrade(raw?: string | null): number | null {
  if (!raw) return null;
  const match = /\b(10|11|[5-9])\b/.exec(raw);
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isInteger(num) && num >= 5 && num <= 11 ? num : null;
}

export function formatGradeLabel(grade: number): string {
  return `${grade} класс`;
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

function noteSectionCount(note: Note): number {
  if (typeof note.sectionCount === 'number' && note.sectionCount >= 0) {
    return note.sectionCount;
  }
  return note.content ? countMarkdownSections(note.content) : 0;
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
  studentGrade?: string | null;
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
  studentGrade,
  initialTopic,
  embedded = false,
}: NotesCatalogProps) {
  const studentGradeNum = useMemo(() => parseStudentGrade(studentGrade), [studentGrade]);
  const [selectedGrade, setSelectedGrade] = useState<string>(ALL_GRADES);
  const [selectedSubject, setSelectedSubject] = useState<string>(ALL_SUBJECTS);
  const [selectedTopic, setSelectedTopic] = useState<string>(
    () => (initialTopic && initialTopic.trim() ? initialTopic.trim() : ALL_TOPICS),
  );
  const [query, setQuery] = useState('');
  const [groupOverrides, setGroupOverrides] = useState<Record<string, boolean>>({});
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const userTouchedGradeRef = useRef(false);

  useEffect(() => {
    if (initialTopic && initialTopic.trim()) {
      setSelectedTopic(initialTopic.trim());
      setSelectedGrade(ALL_GRADES);
      setSelectedSubject(ALL_SUBJECTS);
    }
  }, [initialTopic]);

  const sectionCountById = useMemo(() => {
    const map = new Map<string, number>();
    for (const note of notes) {
      map.set(note.id, noteSectionCount(note));
    }
    return map;
  }, [notes]);

  const gradeStats = useMemo(() => {
    const counts = new Map<number, number>();
    for (const note of notes) {
      if (typeof note.grade === 'number' && note.grade >= 5 && note.grade <= 11) {
        counts.set(note.grade, (counts.get(note.grade) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([grade, count]) => ({ grade, count }))
      .sort((a, b) => a.grade - b.grade);
  }, [notes]);

  useEffect(() => {
    if (
      selectedGrade !== ALL_GRADES &&
      !gradeStats.some((item) => String(item.grade) === selectedGrade)
    ) {
      setSelectedGrade(ALL_GRADES);
    }
  }, [selectedGrade, gradeStats]);

  // Pre-select student's own grade when browsing a multi-grade catalog without explicit topic link
  useEffect(() => {
    if (userTouchedGradeRef.current) return;
    if (initialTopic && initialTopic.trim()) return;
    if (studentGradeNum === null) return;
    if (gradeStats.length <= 1) return;
    if (!gradeStats.some((item) => item.grade === studentGradeNum)) return;
    setSelectedGrade(String(studentGradeNum));
    userTouchedGradeRef.current = true;
  }, [studentGradeNum, gradeStats, initialTopic]);

  const notesByGrade = useMemo(() => {
    if (selectedGrade === ALL_GRADES) return notes;
    const target = Number(selectedGrade);
    return notes.filter((note) => note.grade === target);
  }, [notes, selectedGrade]);

  const subjectStats = useMemo(() => {
    const counts = new Map<string, number>();
    for (const note of notesByGrade) {
      const subject = (note.subject ?? '').trim();
      if (!subject) continue;
      counts.set(subject, (counts.get(subject) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([subject, count]) => ({ subject, count }))
      .sort((a, b) => a.subject.localeCompare(b.subject, 'ru'));
  }, [notesByGrade]);

  useEffect(() => {
    if (
      selectedSubject !== ALL_SUBJECTS &&
      !subjectStats.some((item) => item.subject === selectedSubject)
    ) {
      setSelectedSubject(ALL_SUBJECTS);
    }
  }, [selectedSubject, subjectStats]);

  const notesByGradeAndSubject = useMemo(() => {
    if (selectedSubject === ALL_SUBJECTS) return notesByGrade;
    return notesByGrade.filter((note) => (note.subject ?? '').trim() === selectedSubject);
  }, [notesByGrade, selectedSubject]);

  const scopedTopicGroups = useMemo(
    () => groupNotesByTopic(notesByGradeAndSubject),
    [notesByGradeAndSubject],
  );

  const topicStats = useMemo(
    () => scopedTopicGroups.map((group) => ({ topic: group.topic, count: group.notes.length })),
    [scopedTopicGroups],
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
    return notesByGradeAndSubject.filter((note) => {
      if (selectedTopic !== ALL_TOPICS && noteTopic(note) !== selectedTopic) {
        return false;
      }
      if (!normalizedQuery) return true;
      const gradeText = typeof note.grade === 'number' ? `${note.grade} класс` : '';
      return (
        note.title.toLowerCase().includes(normalizedQuery) ||
        note.topic.toLowerCase().includes(normalizedQuery) ||
        (note.subject ?? '').toLowerCase().includes(normalizedQuery) ||
        gradeText.includes(normalizedQuery) ||
        note.summary.toLowerCase().includes(normalizedQuery) ||
        (note.content ? note.content.toLowerCase().includes(normalizedQuery) : false)
      );
    });
  }, [notesByGradeAndSubject, selectedTopic, query]);

  const showGroupedByTopic =
    selectedTopic === ALL_TOPICS && query.trim() === '' && scopedTopicGroups.length > 1;

  const autoCollapseGroups = filteredNotes.length > AUTO_COLLAPSE_THRESHOLD;

  const isGroupExpanded = (topic: string, index: number): boolean => {
    if (topic in groupOverrides) {
      return groupOverrides[topic];
    }
    return autoCollapseGroups ? index === 0 : true;
  };

  const expandedGroupCount = useMemo(() => {
    if (!showGroupedByTopic) return 0;
    return scopedTopicGroups.filter((group, index) => isGroupExpanded(group.topic, index)).length;
  }, [showGroupedByTopic, scopedTopicGroups, groupOverrides, autoCollapseGroups]);

  const toggleGroup = (topic: string, index: number) => {
    setGroupOverrides((prev) => ({
      ...prev,
      [topic]: !isGroupExpanded(topic, index),
    }));
  };

  const handleToggleAllGroups = () => {
    const shouldExpandAll = expandedGroupCount < scopedTopicGroups.length;
    const next: Record<string, boolean> = {};
    for (const group of scopedTopicGroups) {
      next[group.topic] = shouldExpandAll;
    }
    setGroupOverrides(next);
  };

  const handleSelectGrade = (value: string) => {
    userTouchedGradeRef.current = true;
    setSelectedGrade(value);
    setGroupOverrides({});
  };

  const handleSelectSubject = (value: string) => {
    setSelectedSubject(value);
    setGroupOverrides({});
  };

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
    userTouchedGradeRef.current = true;
    setSelectedGrade(ALL_GRADES);
    setSelectedSubject(ALL_SUBJECTS);
    setSelectedTopic(ALL_TOPICS);
    setQuery('');
    setGroupOverrides({});
  };

  const hasFilters =
    selectedGrade !== ALL_GRADES ||
    selectedSubject !== ALL_SUBJECTS ||
    selectedTopic !== ALL_TOPICS ||
    query.trim() !== '';

  const showTopicSelect = topicStats.length > TOPIC_PILL_LIMIT;
  const showGradeMetaOnRow = selectedGrade === ALL_GRADES && gradeStats.length > 0;
  const showSubjectMetaOnRow = selectedSubject === ALL_SUBJECTS && subjectStats.length > 0;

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
            {gradeStats.length > 0 ? (
              <div className="notes-grades" role="group" aria-label="Класс">
                <button
                  type="button"
                  className={`notes-topic-pill notes-grade-pill${selectedGrade === ALL_GRADES ? ' notes-topic-pill--active' : ''}`}
                  aria-pressed={selectedGrade === ALL_GRADES}
                  onClick={() => handleSelectGrade(ALL_GRADES)}
                >
                  <span>Все классы</span>
                  <span className="notes-topic-pill__count num">{notes.length}</span>
                </button>
                {gradeStats.map(({ grade, count }) => {
                  const isActive = selectedGrade === String(grade);
                  const isStudentGrade = studentGradeNum === grade;
                  return (
                    <button
                      key={grade}
                      type="button"
                      className={`notes-topic-pill notes-grade-pill${isActive ? ' notes-topic-pill--active' : ''}${isStudentGrade ? ' notes-grade-pill--student' : ''}`}
                      aria-pressed={isActive}
                      aria-label={isStudentGrade ? `${grade} класс, ваш класс` : `${grade} класс`}
                      title={isStudentGrade ? 'Ваш класс' : `${grade} класс`}
                      onClick={() => handleSelectGrade(String(grade))}
                    >
                      <span className="num">{grade} кл</span>
                      {isStudentGrade ? (
                        <span className="notes-grade-pill__dot" aria-hidden="true" />
                      ) : null}
                      <span className="notes-topic-pill__count num">{count}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}

            {subjectStats.length > 1 ? (
              <div className="notes-subjects" role="group" aria-label="Предмет">
                <button
                  type="button"
                  className={`notes-topic-pill${selectedSubject === ALL_SUBJECTS ? ' notes-topic-pill--active' : ''}`}
                  aria-pressed={selectedSubject === ALL_SUBJECTS}
                  onClick={() => handleSelectSubject(ALL_SUBJECTS)}
                >
                  <span>Все предметы</span>
                  <span className="notes-topic-pill__count num">{notesByGrade.length}</span>
                </button>
                {subjectStats.map(({ subject, count }) => (
                  <button
                    key={subject}
                    type="button"
                    className={`notes-topic-pill${selectedSubject === subject ? ' notes-topic-pill--active' : ''}`}
                    aria-pressed={selectedSubject === subject}
                    onClick={() => handleSelectSubject(subject)}
                  >
                    <span>{subject}</span>
                    <span className="notes-topic-pill__count num">{count}</span>
                  </button>
                ))}
              </div>
            ) : null}

            {topicStats.length > 1 && !showTopicSelect ? (
              <div className="notes-topics" role="group" aria-label="Темы">
                <button
                  type="button"
                  className={`notes-topic-pill${selectedTopic === ALL_TOPICS ? ' notes-topic-pill--active' : ''}`}
                  aria-pressed={selectedTopic === ALL_TOPICS}
                  onClick={() => setSelectedTopic(ALL_TOPICS)}
                >
                  <span>Все темы</span>
                  <span className="notes-topic-pill__count num">
                    {notesByGradeAndSubject.length}
                  </span>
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
              <div className="notes-search-row">
                <div className="notes-search">
                  <Search className="notes-search__icon" size={17} aria-hidden="true" />
                  <input
                    ref={searchInputRef}
                    type="search"
                    name="notes-search"
                    autoComplete="off"
                    className="input notes-search__input"
                    placeholder="Поиск по названию, теме или описанию"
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

                {showTopicSelect ? (
                  <select
                    className="input notes-topic-select"
                    aria-label="Фильтр по теме"
                    value={selectedTopic}
                    onChange={(event) => setSelectedTopic(event.target.value)}
                  >
                    <option value={ALL_TOPICS}>Все темы ({topicStats.length})</option>
                    {topicStats.map(({ topic, count }) => (
                      <option key={topic} value={topic}>
                        {topic} ({count})
                      </option>
                    ))}
                  </select>
                ) : null}
              </div>
            ) : null}
          </section>

          {filteredNotes.length === 0 ? (
            <div className="sheet notes-empty" role="status" aria-live="polite">
              <p className="notes-empty__title">Ничего не нашлось</p>
              <p className="meta">Попробуйте другой класс, тему или очистите поиск.</p>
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
            <>
              {hasFilters || autoCollapseGroups ? (
                <div className="notes-status-bar">
                  <p className="meta num" role="status" aria-live="polite">
                    Показано: {noteCountLabel(filteredNotes.length)} в {scopedTopicGroups.length}{' '}
                    {scopedTopicGroups.length === 1 ? 'теме' : 'темах'}
                  </p>
                  <div className="notes-status-bar__actions">
                    <button
                      type="button"
                      className="btn btn--quiet notes-reset"
                      onClick={handleToggleAllGroups}
                    >
                      {expandedGroupCount < scopedTopicGroups.length
                        ? 'Развернуть все'
                        : 'Свернуть все'}
                    </button>
                    {hasFilters ? (
                      <button
                        type="button"
                        className="btn btn--quiet notes-reset"
                        onClick={handleResetFilters}
                      >
                        Сбросить
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : null}

              <div className="note-groups">
                {scopedTopicGroups.map((group, groupIndex) => {
                  const expanded = isGroupExpanded(group.topic, groupIndex);
                  const panelId = `notes-topic-panel-${groupIndex}`;
                  return (
                    <section
                      key={group.topic}
                      className="note-group"
                      aria-labelledby={`notes-topic-group-${groupIndex}`}
                    >
                      <button
                        type="button"
                        className="note-group__head note-group__toggle"
                        aria-expanded={expanded}
                        aria-controls={panelId}
                        onClick={() => toggleGroup(group.topic, groupIndex)}
                      >
                        <ChevronRight
                          size={16}
                          className="note-group__chevron"
                          data-expanded={expanded || undefined}
                          aria-hidden="true"
                        />
                        <h2 id={`notes-topic-group-${groupIndex}`} className="note-group__title">
                          {group.topic}
                        </h2>
                        <span className="note-group__rule" aria-hidden="true" />
                        <span className="note-group__count meta num">
                          {noteCountLabel(group.notes.length)}
                        </span>
                      </button>

                      {expanded ? (
                        <div id={panelId} className="sheet note-sheet-list">
                          {group.notes.map((note) => (
                            <NoteRow
                              key={note.id}
                              note={note}
                              sectionCount={sectionCountById.get(note.id) ?? 0}
                              showTopic={false}
                              showGrade={showGradeMetaOnRow}
                              showSubject={showSubjectMetaOnRow}
                              completed={Boolean(completedLessonIds?.has(note.id))}
                              onOpen={handleOpenNote(note.id)}
                            />
                          ))}
                        </div>
                      ) : null}
                    </section>
                  );
                })}
              </div>
            </>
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
                    showGrade={showGradeMetaOnRow}
                    showSubject={showSubjectMetaOnRow}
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
  showGrade: boolean;
  showSubject: boolean;
  completed?: boolean;
  onOpen: (event: MouseEvent<HTMLAnchorElement>) => void;
}

function NoteRow({
  note,
  sectionCount,
  showTopic,
  showGrade,
  showSubject,
  completed = false,
  onOpen,
}: NoteRowProps) {
  const topic = note.topic.trim();
  const subject = (note.subject ?? '').trim();
  const grade = typeof note.grade === 'number' ? note.grade : null;
  const metaText = formatNoteMeta(sectionCount, formatNoteDate(note));
  const hasTags =
    (showGrade && grade !== null) || (showSubject && Boolean(subject)) || (showTopic && Boolean(topic));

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
        {hasTags ? (
          <span className="note-row__tags">
            {showGrade && grade !== null ? (
              <span className="note-meta-badge num">{formatGradeLabel(grade)}</span>
            ) : null}
            {showSubject && subject ? <span className="note-meta-badge">{subject}</span> : null}
            {showTopic && topic ? <span className="topic-tag">{topic}</span> : null}
          </span>
        ) : null}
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
