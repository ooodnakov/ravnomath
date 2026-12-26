import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';
import { Check, ChevronRight, FileText, Search, X } from 'lucide-react';
import { AppHeader } from '../components/AppHeader';
import { formatDate, noteCountLabel, plural, sectionCountLabel } from '../format';
import { MathText } from '../math/MathText';
import { countMarkdownSections } from '../../shared/math/frontmatter';
import { isPlainLeftClick } from '../navigation';
import type { Note } from '../types';
import {
  ALL_GRADES,
  ALL_SUBJECTS,
  cleanChapterTitle,
  collectGradeStats,
  collectSubjectStats,
  formatGradeLabel,
  formatSubjectLabel,
  groupNotesByGradeCurriculum,
  groupNotesBySubjectAndChapter,
  isChapterRedundantWithSubject,
  noteGrade,
  noteSubject,
  noteTopic,
  parseStudentGrade,
  resolveDefaultGrade,
  sortNotesInCurriculumOrder,
} from './curriculumOrder';
import type { CurriculumSubjectSection } from './curriculumOrder';

export {
  formatGradeLabel,
  groupNotesByTopic,
  noteTopic,
  parseStudentGrade,
} from './curriculumOrder';
export type { NoteTopicGroup } from './curriculumOrder';

const ALL_GRADES_AUTO_COLLAPSE_THRESHOLD = 60;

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

function matchesSearchQuery(note: Note, normalizedQuery: string): boolean {
  const grade = noteGrade(note);
  const gradeText = grade !== null ? `${grade} класс` : '';
  const cleanedTopic = cleanChapterTitle(note.topic, note.subject);
  return (
    note.title.toLowerCase().includes(normalizedQuery) ||
    note.topic.toLowerCase().includes(normalizedQuery) ||
    cleanedTopic.toLowerCase().includes(normalizedQuery) ||
    noteSubject(note).toLowerCase().includes(normalizedQuery) ||
    gradeText.includes(normalizedQuery) ||
    note.summary.toLowerCase().includes(normalizedQuery) ||
    (note.content ? note.content.toLowerCase().includes(normalizedQuery) : false)
  );
}

function matchesTopicFilter(note: Note, targetTopic: string): boolean {
  const targetLower = targetTopic.toLowerCase();
  const rawTopic = noteTopic(note).toLowerCase();
  if (rawTopic === targetLower) return true;
  const cleaned = cleanChapterTitle(note.topic, note.subject).toLowerCase();
  return cleaned !== '' && cleaned === targetLower;
}

function countCompleted(notes: readonly Note[], completedLessonIds?: ReadonlySet<string>): number {
  if (!completedLessonIds || completedLessonIds.size === 0) return 0;
  let count = 0;
  for (const note of notes) {
    if (completedLessonIds.has(note.id)) count += 1;
  }
  return count;
}

function formatProgressCounter(
  total: number,
  completed: number,
  showProgress: boolean,
): string {
  if (showProgress) return `${completed}/${total}`;
  return String(total);
}

function formatSectionProgressLabel(
  total: number,
  completed: number,
  showProgress: boolean,
): string {
  if (showProgress) return `${completed}/${total}`;
  return noteCountLabel(total);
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
  const showProgress = completedLessonIds !== undefined;
  const studentGradeNum = useMemo(() => parseStudentGrade(studentGrade), [studentGrade]);
  const gradeStats = useMemo(() => collectGradeStats(notes), [notes]);
  const availableGradeNumbers = useMemo(
    () => gradeStats.map((item) => item.grade),
    [gradeStats],
  );

  const [activeTopicFilter, setActiveTopicFilter] = useState<string>(() =>
    initialTopic?.trim() ? initialTopic.trim() : '',
  );
  const [selectedGrade, setSelectedGrade] = useState<string>(() => {
    if (initialTopic?.trim()) return ALL_GRADES;
    return resolveDefaultGrade(
      collectGradeStats(notes).map((item) => item.grade),
      studentGrade,
    );
  });
  const [selectedSubject, setSelectedSubject] = useState<string>(ALL_SUBJECTS);
  const [query, setQuery] = useState('');
  const [panelOverrides, setPanelOverrides] = useState<Record<string, boolean>>({});
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const userTouchedGradeRef = useRef(false);

  useEffect(() => {
    const trimmed = initialTopic?.trim() ?? '';
    if (trimmed) {
      setActiveTopicFilter(trimmed);
      setSelectedGrade(ALL_GRADES);
      setSelectedSubject(ALL_SUBJECTS);
      setPanelOverrides({});
    } else {
      setActiveTopicFilter('');
    }
  }, [initialTopic]);

  // Keep grade defaulted to student's grade (or first available grade) until user explicitly picks a grade.
  useEffect(() => {
    if (activeTopicFilter) return;
    if (availableGradeNumbers.length === 0) {
      if (selectedGrade !== ALL_GRADES) setSelectedGrade(ALL_GRADES);
      return;
    }

    if (!userTouchedGradeRef.current) {
      const nextDefault = resolveDefaultGrade(availableGradeNumbers, studentGrade);
      if (selectedGrade !== nextDefault) {
        setSelectedGrade(nextDefault);
        setSelectedSubject(ALL_SUBJECTS);
        setPanelOverrides({});
      }
      return;
    }

    if (
      selectedGrade !== ALL_GRADES &&
      !availableGradeNumbers.some((grade) => String(grade) === selectedGrade)
    ) {
      setSelectedGrade(resolveDefaultGrade(availableGradeNumbers, studentGrade));
      setSelectedSubject(ALL_SUBJECTS);
      setPanelOverrides({});
    }
  }, [availableGradeNumbers, studentGrade, selectedGrade, activeTopicFilter]);

  const sectionCountById = useMemo(() => {
    const map = new Map<string, number>();
    for (const note of notes) {
      map.set(note.id, noteSectionCount(note));
    }
    return map;
  }, [notes]);

  const notesByGrade = useMemo(() => {
    if (selectedGrade === ALL_GRADES) return notes;
    const target = Number(selectedGrade);
    return notes.filter((note) => noteGrade(note) === target);
  }, [notes, selectedGrade]);

  const subjectStats = useMemo(() => {
    if (selectedGrade === ALL_GRADES) return [];
    const base = collectSubjectStats(notesByGrade);
    return base.map((item) => {
      const subjectNotes = notesByGrade.filter((note) => noteSubject(note) === item.subject);
      return {
        ...item,
        completed: countCompleted(subjectNotes, completedLessonIds),
      };
    });
  }, [selectedGrade, notesByGrade, completedLessonIds]);

  useEffect(() => {
    if (
      selectedSubject !== ALL_SUBJECTS &&
      !subjectStats.some((item) => item.subject === selectedSubject)
    ) {
      setSelectedSubject(ALL_SUBJECTS);
    }
  }, [selectedSubject, subjectStats]);

  const notesByGradeAndSubject = useMemo(() => {
    if (selectedGrade === ALL_GRADES || selectedSubject === ALL_SUBJECTS) {
      return notesByGrade;
    }
    return notesByGrade.filter((note) => noteSubject(note) === selectedSubject);
  }, [selectedGrade, selectedSubject, notesByGrade]);

  const normalizedQuery = query.trim().toLowerCase();

  const gradeQueryMatchCount = useMemo(() => {
    if (!normalizedQuery || selectedGrade === ALL_GRADES) return 0;
    let count = 0;
    for (const note of notesByGrade) {
      if (matchesSearchQuery(note, normalizedQuery)) count += 1;
    }
    return count;
  }, [notesByGrade, normalizedQuery, selectedGrade]);

  const globalQueryMatchCount = useMemo(() => {
    if (!normalizedQuery) return 0;
    let count = 0;
    for (const note of notes) {
      if (matchesSearchQuery(note, normalizedQuery)) count += 1;
    }
    return count;
  }, [notes, normalizedQuery]);

  const filteredNotes = useMemo(() => {
    const matching = notesByGradeAndSubject.filter((note) => {
      if (activeTopicFilter && !matchesTopicFilter(note, activeTopicFilter)) {
        return false;
      }
      if (!normalizedQuery) return true;
      return matchesSearchQuery(note, normalizedQuery);
    });
    return sortNotesInCurriculumOrder(matching);
  }, [notesByGradeAndSubject, activeTopicFilter, normalizedQuery]);

  const gradeSubjectSections = useMemo(
    () =>
      selectedGrade !== ALL_GRADES
        ? groupNotesBySubjectAndChapter(notesByGradeAndSubject)
        : [],
    [selectedGrade, notesByGradeAndSubject],
  );

  const allGradeSections = useMemo(
    () => (selectedGrade === ALL_GRADES ? groupNotesByGradeCurriculum(notes) : []),
    [selectedGrade, notes],
  );

  const isFlatMode = normalizedQuery !== '' || activeTopicFilter !== '';
  const isAllGradesMode = !isFlatMode && selectedGrade === ALL_GRADES;
  const autoCollapseAllGrades = notes.length > ALL_GRADES_AUTO_COLLAPSE_THRESHOLD;

  const defaultExpandedGradeKey = useMemo(() => {
    if (allGradeSections.length === 0) return '';
    if (studentGradeNum !== null) {
      const studentSection = allGradeSections.find((sec) => sec.grade === studentGradeNum);
      if (studentSection) return `grade:${studentSection.grade}`;
    }
    return `grade:${allGradeSections[0].grade ?? 'none'}`;
  }, [allGradeSections, studentGradeNum]);

  const isGradeCardExpanded = (gradeKey: string): boolean => {
    if (gradeKey in panelOverrides) return panelOverrides[gradeKey];
    if (!autoCollapseAllGrades) return true;
    return gradeKey === defaultExpandedGradeKey;
  };

  const isChapterExpanded = (chapterKey: string): boolean => {
    if (chapterKey in panelOverrides) return panelOverrides[chapterKey];
    return true;
  };

  const collapsibleKeys = useMemo(() => {
    if (isFlatMode) return [];
    if (isAllGradesMode) {
      return allGradeSections.map((sec) => `grade:${sec.grade ?? 'none'}`);
    }
    const keys: string[] = [];
    for (const section of gradeSubjectSections) {
      const isDirectSingle =
        section.chapters.length === 1 && section.chapters[0].isRedundantWithSubject;
      if (isDirectSingle) continue;
      for (const chapter of section.chapters) {
        keys.push(`ch:${selectedGrade}:${section.subject}:${chapter.key}`);
      }
    }
    return keys;
  }, [isFlatMode, isAllGradesMode, allGradeSections, gradeSubjectSections, selectedGrade]);

  const expandedCollapsibleCount = useMemo(() => {
    if (collapsibleKeys.length === 0) return 0;
    return collapsibleKeys.filter((key) =>
      isAllGradesMode ? isGradeCardExpanded(key) : isChapterExpanded(key),
    ).length;
  }, [collapsibleKeys, isAllGradesMode, panelOverrides, autoCollapseAllGrades, defaultExpandedGradeKey]);

  const togglePanel = (key: string, currentExpanded: boolean) => {
    setPanelOverrides((prev) => ({
      ...prev,
      [key]: !currentExpanded,
    }));
  };

  const handleToggleAllPanels = () => {
    const shouldExpandAll = expandedCollapsibleCount < collapsibleKeys.length;
    const next: Record<string, boolean> = {};
    for (const key of collapsibleKeys) {
      next[key] = shouldExpandAll;
    }
    setPanelOverrides(next);
  };

  const handleSelectGrade = (value: string) => {
    userTouchedGradeRef.current = true;
    setSelectedGrade(value);
    setSelectedSubject(ALL_SUBJECTS);
    setActiveTopicFilter('');
    setPanelOverrides({});
  };

  const handleSelectSubject = (value: string) => {
    setSelectedSubject(value);
    setPanelOverrides({});
  };

  const handleSearchInGradeAllSubjects = () => {
    setSelectedSubject(ALL_SUBJECTS);
    setActiveTopicFilter('');
    setPanelOverrides({});
  };

  const handleSearchInAllGrades = () => {
    userTouchedGradeRef.current = true;
    setSelectedGrade(ALL_GRADES);
    setSelectedSubject(ALL_SUBJECTS);
    setActiveTopicFilter('');
    setPanelOverrides({});
  };

  const handleClearTopicFilter = () => {
    setActiveTopicFilter('');
    if (!userTouchedGradeRef.current && availableGradeNumbers.length > 0) {
      setSelectedGrade(resolveDefaultGrade(availableGradeNumbers, studentGrade));
    }
    setPanelOverrides({});
  };

  const handleResetSearchAndFilters = () => {
    setQuery('');
    setActiveTopicFilter('');
    setSelectedSubject(ALL_SUBJECTS);
    setPanelOverrides({});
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

  const selectedGradeNum =
    selectedGrade !== ALL_GRADES ? Number(selectedGrade) : null;
  const isViewingStudentGrade =
    selectedGradeNum !== null && studentGradeNum === selectedGradeNum;

  const gradeCompletedTotal = useMemo(
    () => countCompleted(notesByGrade, completedLessonIds),
    [notesByGrade, completedLessonIds],
  );
  const scopedCompletedTotal = useMemo(
    () => countCompleted(notesByGradeAndSubject, completedLessonIds),
    [notesByGradeAndSubject, completedLessonIds],
  );
  const allCompletedTotal = useMemo(
    () => countCompleted(notes, completedLessonIds),
    [notes, completedLessonIds],
  );

  const activeSubjectLabel =
    selectedGradeNum !== null && selectedSubject !== ALL_SUBJECTS
      ? formatSubjectLabel(selectedSubject, true)
      : '';

  const searchPlaceholder =
    selectedGradeNum !== null && activeSubjectLabel
      ? `Поиск: ${selectedGradeNum} класс · ${activeSubjectLabel}`
      : selectedGradeNum !== null
        ? `Поиск в ${selectedGradeNum} классе`
        : 'Поиск по всем урокам';

  const renderSubjectChapters = (
    section: CurriculumSubjectSection,
    opts: { scopeKey: string; subjectIndex: number; headingLevel: 2 | 3; collapsible: boolean },
  ) => {
    const isDirectSingle =
      section.chapters.length === 1 && section.chapters[0].isRedundantWithSubject;

    if (isDirectSingle) {
      return (
        <div className="sheet note-sheet-list">
          {section.chapters[0].notes.map((note, idx) => (
            <NoteRow
              key={note.id}
              note={note}
              lessonNumber={idx + 1}
              sectionCount={sectionCountById.get(note.id) ?? 0}
              showTopic={false}
              showGrade={false}
              showSubject={false}
              completed={Boolean(completedLessonIds?.has(note.id))}
              onOpen={handleOpenNote(note.id)}
            />
          ))}
        </div>
      );
    }

    let runningLessonNumber = 0;

    return (
      <div className="note-groups">
        {section.chapters.map((chapter, chapterIndex) => {
          const startNumber = runningLessonNumber + 1;
          runningLessonNumber += chapter.notes.length;

          const chapterKey = `ch:${opts.scopeKey}:${section.subject}:${chapter.key}`;
          const expanded = opts.collapsible ? isChapterExpanded(chapterKey) : true;
          const panelId = `notes-ch-${opts.scopeKey}-${opts.subjectIndex}-${chapterIndex}`;
          const chapterTitle =
            chapter.title || (section.chapters.length > 1 ? 'Общие уроки' : section.label);
          const chapterDone = countCompleted(chapter.notes, completedLessonIds);
          const isChapterAllDone =
            showProgress && chapter.notes.length > 0 && chapterDone === chapter.notes.length;

          const chapterButton = (
            <button
              type="button"
              className="note-group__head note-group__toggle"
              aria-expanded={expanded}
              aria-controls={panelId}
              onClick={() => togglePanel(chapterKey, expanded)}
            >
              <ChevronRight
                size={16}
                className="note-group__chevron"
                data-expanded={expanded || undefined}
                aria-hidden="true"
              />
              <span
                className={`note-group__title${opts.headingLevel === 3 ? ' note-group__title--chapter' : ''}`}
              >
                {chapterTitle}
              </span>
              <span className="note-group__rule" aria-hidden="true" />
              <span
                className={`note-group__count meta num${isChapterAllDone ? ' note-group__count--done' : ''}`}
              >
                {formatSectionProgressLabel(chapter.notes.length, chapterDone, showProgress)}
              </span>
            </button>
          );

          return (
            <section key={chapterKey} className="note-group">
              {opts.collapsible ? (
                opts.headingLevel === 2 ? (
                  <h2 className="note-group__heading">{chapterButton}</h2>
                ) : (
                  <h3 className="note-group__heading">{chapterButton}</h3>
                )
              ) : (
                <div className="note-group__head">
                  {opts.headingLevel === 2 ? (
                    <h2 className="note-group__title">{chapterTitle}</h2>
                  ) : (
                    <h3 className="note-group__title note-group__title--chapter">
                      {chapterTitle}
                    </h3>
                  )}
                  <span className="note-group__rule" aria-hidden="true" />
                  <span
                    className={`note-group__count meta num${isChapterAllDone ? ' note-group__count--done' : ''}`}
                  >
                    {formatSectionProgressLabel(chapter.notes.length, chapterDone, showProgress)}
                  </span>
                </div>
              )}

              {expanded ? (
                <div id={panelId} className="sheet note-sheet-list">
                  {chapter.notes.map((note, idx) => (
                    <NoteRow
                      key={note.id}
                      note={note}
                      lessonNumber={startNumber + idx}
                      sectionCount={sectionCountById.get(note.id) ?? 0}
                      showTopic={false}
                      showGrade={false}
                      showSubject={false}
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
    );
  };

  const singleGradeTitle = useMemo(() => {
    if (selectedGradeNum === null) return '';
    if (selectedSubject !== ALL_SUBJECTS) {
      return `${formatGradeLabel(selectedGradeNum)} · ${formatSubjectLabel(selectedSubject, true)}`;
    }
    if (gradeSubjectSections.length === 1 && gradeSubjectSections[0].subject) {
      return `${formatGradeLabel(selectedGradeNum)} · ${gradeSubjectSections[0].compactLabel}`;
    }
    return formatGradeLabel(selectedGradeNum);
  }, [selectedGradeNum, selectedSubject, gradeSubjectSections]);

  const content = (
    <div className="wrap">
      <header className="notes-intro">
        <h1>Уроки</h1>
        <p className="notes-lead">
          Школьная программа по классам и предметам: правила, формулы и разобранные примеры.
        </p>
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
          <section className="notes-controls" aria-label="Навигация по классам и предметам">
            {gradeStats.length > 0 ? (
              <div className="notes-grade-rail" role="group" aria-label="Класс">
                {gradeStats.map(({ grade }) => {
                  const isActive = selectedGrade === String(grade);
                  const isStudentGrade = studentGradeNum === grade;
                  return (
                    <button
                      key={grade}
                      type="button"
                      className={`notes-grade-tab${isActive ? ' notes-grade-tab--active' : ''}${isStudentGrade ? ' notes-grade-tab--student' : ''}`}
                      aria-pressed={isActive}
                      aria-label={isStudentGrade ? `${grade} класс, ваш класс` : `${grade} класс`}
                      title={isStudentGrade ? 'Ваш класс' : `${grade} класс`}
                      onClick={() => handleSelectGrade(String(grade))}
                    >
                      <span className="num">{formatGradeLabel(grade)}</span>
                      {isStudentGrade ? (
                        <span className="notes-grade-tab__dot" aria-hidden="true" />
                      ) : null}
                    </button>
                  );
                })}
                <button
                  type="button"
                  className={`notes-grade-tab notes-grade-tab--all${selectedGrade === ALL_GRADES ? ' notes-grade-tab--active' : ''}`}
                  aria-pressed={selectedGrade === ALL_GRADES}
                  onClick={() => handleSelectGrade(ALL_GRADES)}
                >
                  <span>Все классы</span>
                </button>
              </div>
            ) : null}

            {selectedGrade !== ALL_GRADES && subjectStats.length > 1 ? (
              <div className="notes-subjects" role="group" aria-label="Школьный предмет">
                <button
                  type="button"
                  className={`notes-subject-tab${selectedSubject === ALL_SUBJECTS ? ' notes-subject-tab--active' : ''}`}
                  aria-pressed={selectedSubject === ALL_SUBJECTS}
                  onClick={() => handleSelectSubject(ALL_SUBJECTS)}
                >
                  <span>Все предметы</span>
                  <span className="notes-subject-tab__count num">
                    {formatProgressCounter(
                      notesByGrade.length,
                      gradeCompletedTotal,
                      showProgress,
                    )}
                  </span>
                </button>
                {subjectStats.map((item) => {
                  const isActive = selectedSubject === item.subject;
                  const isComplete =
                    showProgress && item.count > 0 && item.completed === item.count;
                  return (
                    <button
                      key={item.subject}
                      type="button"
                      className={`notes-subject-tab${isActive ? ' notes-subject-tab--active' : ''}`}
                      aria-pressed={isActive}
                      title={item.compactLabel !== item.label ? item.label : undefined}
                      onClick={() => handleSelectSubject(item.subject)}
                    >
                      <span>{item.compactLabel}</span>
                      <span
                        className={`notes-subject-tab__count num${isComplete ? ' notes-subject-tab__count--done' : ''}`}
                      >
                        {formatProgressCounter(item.count, item.completed, showProgress)}
                      </span>
                    </button>
                  );
                })}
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
                    placeholder={searchPlaceholder}
                    aria-label={searchPlaceholder}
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
              </div>
            ) : null}

            {activeTopicFilter ? (
              <div className="notes-topic-banner" role="status" aria-live="polite">
                <span className="meta">
                  Показана тема: <strong>{activeTopicFilter}</strong>
                </span>
                <button
                  type="button"
                  className="btn btn--quiet notes-reset"
                  onClick={handleClearTopicFilter}
                >
                  Сбросить фильтр
                </button>
              </div>
            ) : null}
          </section>

          {filteredNotes.length === 0 ? (
            <div className="sheet notes-empty" role="status" aria-live="polite">
              <p className="notes-empty__title">Ничего не нашлось</p>
              {normalizedQuery && selectedGradeNum !== null && activeSubjectLabel ? (
                <p className="meta">
                  {gradeQueryMatchCount > 0
                    ? `В предмете «${activeSubjectLabel}» (${selectedGradeNum} класс) совпадений нет. В других предметах ${selectedGradeNum} класса найдено: ${noteCountLabel(gradeQueryMatchCount)}.`
                    : globalQueryMatchCount > 0
                      ? `В предмете «${activeSubjectLabel}» (${selectedGradeNum} класс) совпадений нет. Во всех классах найдено: ${noteCountLabel(globalQueryMatchCount)}.`
                      : `В предмете «${activeSubjectLabel}» (${selectedGradeNum} класс) совпадений нет. Попробуйте поискать во всех предметах или во всех классах.`}
                </p>
              ) : normalizedQuery && selectedGradeNum !== null ? (
                <p className="meta">
                  {globalQueryMatchCount > 0
                    ? `В ${selectedGradeNum} классе совпадений нет. Во всех классах найдено: ${noteCountLabel(globalQueryMatchCount)}.`
                    : `В ${selectedGradeNum} классе совпадений нет. Попробуйте поискать во всех классах или изменить запрос.`}
                </p>
              ) : (
                <p className="meta">Попробуйте изменить запрос или выбрать другой класс.</p>
              )}
              <div className="notes-empty__actions">
                {normalizedQuery &&
                selectedGradeNum !== null &&
                activeSubjectLabel &&
                gradeQueryMatchCount > 0 ? (
                  <button
                    type="button"
                    className="btn btn--secondary"
                    onClick={handleSearchInGradeAllSubjects}
                  >
                    Все предметы {selectedGradeNum} класса ({gradeQueryMatchCount})
                  </button>
                ) : null}
                {normalizedQuery && selectedGrade !== ALL_GRADES ? (
                  <button
                    type="button"
                    className={
                      activeSubjectLabel && gradeQueryMatchCount > 0
                        ? 'btn btn--quiet'
                        : 'btn btn--secondary'
                    }
                    onClick={handleSearchInAllGrades}
                  >
                    {globalQueryMatchCount > 0
                      ? `Искать во всех классах (${globalQueryMatchCount})`
                      : 'Искать во всех классах'}
                  </button>
                ) : null}
                {normalizedQuery || activeTopicFilter ? (
                  <button
                    type="button"
                    className="btn btn--quiet"
                    onClick={handleResetSearchAndFilters}
                  >
                    {normalizedQuery ? 'Очистить поиск' : 'Сбросить фильтр'}
                  </button>
                ) : null}
              </div>
            </div>
          ) : isFlatMode ? (
            <>
              <div className="notes-status-bar">
                <p className="meta num" role="status" aria-live="polite">
                  {normalizedQuery ? 'Найдено' : 'Показано'}:{' '}
                  {noteCountLabel(filteredNotes.length)}
                </p>
                <div className="notes-status-bar__actions">
                  {normalizedQuery &&
                  selectedGradeNum !== null &&
                  activeSubjectLabel &&
                  gradeQueryMatchCount > filteredNotes.length ? (
                    <button
                      type="button"
                      className="btn btn--quiet notes-reset"
                      onClick={handleSearchInGradeAllSubjects}
                    >
                      Все предметы {selectedGradeNum} класса ({gradeQueryMatchCount})
                    </button>
                  ) : null}
                  {normalizedQuery &&
                  selectedGrade !== ALL_GRADES &&
                  globalQueryMatchCount >
                    (activeSubjectLabel
                      ? Math.max(filteredNotes.length, gradeQueryMatchCount)
                      : filteredNotes.length) ? (
                    <button
                      type="button"
                      className="btn btn--quiet notes-reset"
                      onClick={handleSearchInAllGrades}
                    >
                      Искать во всех классах ({globalQueryMatchCount})
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn btn--quiet notes-reset"
                    onClick={handleResetSearchAndFilters}
                  >
                    {normalizedQuery ? 'Очистить поиск' : 'Сбросить'}
                  </button>
                </div>
              </div>
              <div className="sheet note-sheet-list">
                {filteredNotes.map((note) => (
                  <NoteRow
                    key={note.id}
                    note={note}
                    sectionCount={sectionCountById.get(note.id) ?? 0}
                    showTopic
                    showGrade={selectedGrade === ALL_GRADES && gradeStats.length > 0}
                    showSubject={selectedSubject === ALL_SUBJECTS}
                    completed={Boolean(completedLessonIds?.has(note.id))}
                    onOpen={handleOpenNote(note.id)}
                  />
                ))}
              </div>
            </>
          ) : isAllGradesMode ? (
            allGradeSections.length === 1 && allGradeSections[0].grade === null ? (
              allGradeSections[0].subjects.length > 1 ? (
                <div className="notes-subject-sections">
                  {allGradeSections[0].subjects.map((subjectSection, subjectIndex) => {
                    const subjDone = countCompleted(subjectSection.notes, completedLessonIds);
                    return (
                      <section
                        key={subjectSection.subject || '__none__'}
                        className="notes-subject-section"
                      >
                        <div className="notes-subject-section__head">
                          <h2 className="notes-subject-section__title">{subjectSection.label}</h2>
                          <span className="notes-subject-section__count meta num">
                            {formatSectionProgressLabel(
                              subjectSection.notes.length,
                              subjDone,
                              showProgress,
                            )}
                          </span>
                        </div>
                        {renderSubjectChapters(subjectSection, {
                          scopeKey: 'ungraded',
                          subjectIndex,
                          headingLevel: 3,
                          collapsible: true,
                        })}
                      </section>
                    );
                  })}
                </div>
              ) : allGradeSections[0].subjects.length === 1 ? (
                renderSubjectChapters(allGradeSections[0].subjects[0], {
                  scopeKey: 'ungraded',
                  subjectIndex: 0,
                  headingLevel: 2,
                  collapsible: true,
                })
              ) : null
            ) : (
            <>
              <div className="notes-curriculum-bar">
                <div className="notes-curriculum-bar__info">
                  <span className="notes-curriculum-bar__title">Вся школьная программа</span>
                  <span className="meta num">
                    {showProgress
                      ? `Изучено ${allCompletedTotal} из ${notes.length}`
                      : noteCountLabel(notes.length)}
                  </span>
                </div>
                {collapsibleKeys.length > 1 ? (
                  <button
                    type="button"
                    className="btn btn--quiet notes-reset"
                    onClick={handleToggleAllPanels}
                  >
                    {expandedCollapsibleCount < collapsibleKeys.length
                      ? 'Развернуть все'
                      : 'Свернуть все'}
                  </button>
                ) : null}
              </div>

              <div className="notes-grade-sections">
                {allGradeSections.map((gradeSection) => {
                  const gradeKey = `grade:${gradeSection.grade ?? 'none'}`;
                  const expanded = isGradeCardExpanded(gradeKey);
                  const panelId = `notes-grade-panel-${gradeSection.grade ?? 'none'}`;
                  const isStudent =
                    gradeSection.grade !== null && studentGradeNum === gradeSection.grade;
                  const gradeDone = countCompleted(gradeSection.notes, completedLessonIds);
                  const isGradeAllDone =
                    showProgress &&
                    gradeSection.notes.length > 0 &&
                    gradeDone === gradeSection.notes.length;
                  const subjectSummary = gradeSection.subjects
                    .filter((s) => Boolean(s.subject))
                    .map((s) => s.compactLabel)
                    .join(' · ');

                  return (
                    <section key={gradeKey} className="notes-grade-card">
                      <div className="notes-grade-card__head">
                        <h2 className="notes-grade-card__heading-wrap">
                          <button
                            type="button"
                            className="notes-grade-card__toggle"
                            aria-expanded={expanded}
                            aria-controls={panelId}
                            onClick={() => togglePanel(gradeKey, expanded)}
                          >
                            <ChevronRight
                              size={18}
                              className="note-group__chevron"
                              data-expanded={expanded || undefined}
                              aria-hidden="true"
                            />
                            <span className="notes-grade-card__heading">
                              <span className="notes-grade-card__title-row">
                                <span className="notes-grade-card__title num">
                                  {gradeSection.label}
                                </span>
                                {isStudent ? (
                                  <span className="notes-student-badge">Ваш класс</span>
                                ) : null}
                              </span>
                              {subjectSummary ? (
                                <span className="notes-grade-card__subjects meta">
                                  {subjectSummary}
                                </span>
                              ) : null}
                            </span>
                            <span
                              className={`notes-grade-card__count meta num${isGradeAllDone ? ' note-group__count--done' : ''}`}
                            >
                              {formatSectionProgressLabel(
                                gradeSection.notes.length,
                                gradeDone,
                                showProgress,
                              )}
                            </span>
                          </button>
                        </h2>
                        {gradeSection.grade !== null ? (
                          <button
                            type="button"
                            className="btn btn--quiet notes-grade-card__open"
                            aria-label={`Открыть ${gradeSection.label}`}
                            onClick={() => handleSelectGrade(String(gradeSection.grade))}
                          >
                            Открыть
                          </button>
                        ) : null}
                      </div>

                      {expanded ? (
                        <div id={panelId} className="notes-grade-card__body">
                          {gradeSection.subjects.length > 1 ? (
                            <div className="notes-subject-sections">
                              {gradeSection.subjects.map((subjectSection, subjectIndex) => {
                                const subjDone = countCompleted(
                                  subjectSection.notes,
                                  completedLessonIds,
                                );
                                return (
                                  <div
                                    key={subjectSection.subject || '__none__'}
                                    className="notes-subject-section"
                                  >
                                    <div className="notes-subject-section__head">
                                      <h3 className="notes-subject-section__title">
                                        {subjectSection.label}
                                      </h3>
                                      <span className="notes-subject-section__count meta num">
                                        {formatSectionProgressLabel(
                                          subjectSection.notes.length,
                                          subjDone,
                                          showProgress,
                                        )}
                                      </span>
                                    </div>
                                    {renderSubjectChapters(subjectSection, {
                                      scopeKey: `all-${gradeSection.grade ?? 'none'}`,
                                      subjectIndex,
                                      headingLevel: 3,
                                      collapsible: false,
                                    })}
                                  </div>
                                );
                              })}
                            </div>
                          ) : gradeSection.subjects.length === 1 ? (
                            renderSubjectChapters(gradeSection.subjects[0], {
                              scopeKey: `all-${gradeSection.grade ?? 'none'}`,
                              subjectIndex: 0,
                              headingLevel: 3,
                              collapsible: false,
                            })
                          ) : null}
                        </div>
                      ) : null}
                    </section>
                  );
                })}
              </div>
            </>
            )
          ) : (
            <>
              <div className="notes-curriculum-bar">
                <div className="notes-curriculum-bar__info">
                  <span className="notes-curriculum-bar__title num">{singleGradeTitle}</span>
                  {isViewingStudentGrade ? (
                    <span className="notes-student-badge">Ваш класс</span>
                  ) : null}
                  <span className="meta num">
                    {showProgress
                      ? `Изучено ${scopedCompletedTotal} из ${notesByGradeAndSubject.length}`
                      : noteCountLabel(notesByGradeAndSubject.length)}
                    {selectedSubject === ALL_SUBJECTS && gradeSubjectSections.length > 1
                      ? ` · ${gradeSubjectSections.length} ${plural(gradeSubjectSections.length, ['предмет', 'предмета', 'предметов'])}`
                      : ''}
                  </span>
                </div>
                {collapsibleKeys.length > 1 ? (
                  <button
                    type="button"
                    className="btn btn--quiet notes-reset"
                    onClick={handleToggleAllPanels}
                  >
                    {expandedCollapsibleCount < collapsibleKeys.length
                      ? 'Развернуть все'
                      : 'Свернуть все'}
                  </button>
                ) : null}
              </div>

              {selectedSubject === ALL_SUBJECTS && gradeSubjectSections.length > 1 ? (
                <div className="notes-subject-sections">
                  {gradeSubjectSections.map((subjectSection, subjectIndex) => {
                    const subjDone = countCompleted(subjectSection.notes, completedLessonIds);
                    const isSubjAllDone =
                      showProgress &&
                      subjectSection.notes.length > 0 &&
                      subjDone === subjectSection.notes.length;
                    return (
                      <section
                        key={subjectSection.subject || '__none__'}
                        className="notes-subject-section"
                      >
                        <div className="notes-subject-section__head">
                          <h2 className="notes-subject-section__title">{subjectSection.label}</h2>
                          <span
                            className={`notes-subject-section__count meta num${isSubjAllDone ? ' note-group__count--done' : ''}`}
                          >
                            {formatSectionProgressLabel(
                              subjectSection.notes.length,
                              subjDone,
                              showProgress,
                            )}
                          </span>
                        </div>
                        {renderSubjectChapters(subjectSection, {
                          scopeKey: selectedGrade,
                          subjectIndex,
                          headingLevel: 3,
                          collapsible: true,
                        })}
                      </section>
                    );
                  })}
                </div>
              ) : gradeSubjectSections.length === 1 ? (
                renderSubjectChapters(gradeSubjectSections[0], {
                  scopeKey: selectedGrade,
                  subjectIndex: 0,
                  headingLevel: 2,
                  collapsible: true,
                })
              ) : null}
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
  lessonNumber?: number;
  sectionCount: number;
  showTopic: boolean;
  showGrade: boolean;
  showSubject: boolean;
  completed?: boolean;
  onOpen: (event: MouseEvent<HTMLAnchorElement>) => void;
}

function NoteRow({
  note,
  lessonNumber,
  sectionCount,
  showTopic,
  showGrade,
  showSubject,
  completed = false,
  onOpen,
}: NoteRowProps) {
  const subject = noteSubject(note);
  const grade = noteGrade(note);
  const cleanedTopic = cleanChapterTitle(note.topic, subject);
  const displayTopic =
    cleanedTopic && !isChapterRedundantWithSubject(cleanedTopic, subject) ? cleanedTopic : '';
  const metaText = formatNoteMeta(sectionCount, formatNoteDate(note));
  const hasTags =
    (showGrade && grade !== null) ||
    (showSubject && Boolean(subject)) ||
    (showTopic && Boolean(displayTopic));

  return (
    <a
      href={`/notes/${encodeURIComponent(note.id)}`}
      className="note-row"
      onClick={onOpen}
    >
      {lessonNumber !== undefined ? (
        <span className="note-row__index num" aria-hidden="true">
          {lessonNumber}
        </span>
      ) : (
        <span className="note-row__icon" aria-hidden="true">
          <FileText size={18} />
        </span>
      )}
      <span className="note-row__body">
        {hasTags ? (
          <span className="note-row__tags">
            {showGrade && grade !== null ? (
              <span className="note-meta-badge num">{formatGradeLabel(grade)}</span>
            ) : null}
            {showSubject && subject ? (
              <span className="note-meta-badge">{formatSubjectLabel(subject, true)}</span>
            ) : null}
            {showTopic && displayTopic ? (
              <span className="topic-tag">{displayTopic}</span>
            ) : null}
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
