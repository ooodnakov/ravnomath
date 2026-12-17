import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { Popover } from '@base-ui/react/popover';
import {
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  FileText,
  PenTool,
  Search,
  X,
} from 'lucide-react';
import {
  cleanChapterTitle,
  groupNotesByGradeCurriculum,
  noteGrade,
  noteSubject,
} from '../notes/curriculumOrder';
import type { CurriculumGradeSection, CurriculumSubjectSection } from '../notes/curriculumOrder';
import type { StudentAssignment } from '../platform/studentTypes';
import type { Homework, Note } from '../types';
import type { WhiteboardSummary } from '../whiteboard/whiteboardApi';
import { renderTabIcon } from './WorkbenchTabBar';
import { makeItemKey } from './workbenchState';
import type { ItemKey, WorkbenchTab } from './workbenchState';

export interface SplitPanePickerProps {
  value: ItemKey;
  selectedItem: WorkbenchTab;
  selectedTitle: string;
  notes: Note[];
  assignments: StudentAssignment[];
  homeworks: Homework[];
  boards?: WhiteboardSummary[];
  showAssignments: boolean;
  completedLessonIds?: ReadonlySet<string>;
  onSelect: (key: ItemKey) => void;
}

const ASSIGNMENTS_GROUP_KEY = 'section:assignments';
const HOMEWORKS_GROUP_KEY = 'section:homeworks';
const BOARDS_GROUP_KEY = 'section:boards';

function gradeGroupKey(grade: number | null): string {
  return `grade:${grade ?? 'none'}`;
}

function subjectGroupKey(grade: number | null, subject: string): string {
  return `subject:${grade ?? 'none'}:${subject || '__none__'}`;
}

function chapterGroupKey(grade: number | null, subject: string, chapterKey: string): string {
  return `chapter:${grade ?? 'none'}:${subject || '__none__'}:${chapterKey}`;
}

function subjectHasNestedChapters(subject: CurriculumSubjectSection): boolean {
  return (
    subject.chapters.length > 1 ||
    (subject.chapters.length === 1 && !subject.chapters[0].isRedundantWithSubject)
  );
}

function matchesNoteQuery(note: Note, q: string): boolean {
  const grade = noteGrade(note);
  const gradeText = grade !== null ? `${grade} класс` : '';
  const cleanedTopic = cleanChapterTitle(note.topic, note.subject);
  return (
    note.title.toLowerCase().includes(q) ||
    note.topic.toLowerCase().includes(q) ||
    cleanedTopic.toLowerCase().includes(q) ||
    noteSubject(note).toLowerCase().includes(q) ||
    gradeText.includes(q)
  );
}

function computeActiveBranchKeys(
  value: ItemKey,
  selectedItem: WorkbenchTab,
  gradeSections: readonly CurriculumGradeSection[],
): Set<string> {
  const keys = new Set<string>();

  if (selectedItem.kind === 'assignment') {
    keys.add(ASSIGNMENTS_GROUP_KEY);
    return keys;
  }

  if (selectedItem.kind === 'homework') {
    keys.add(HOMEWORKS_GROUP_KEY);
    return keys;
  }

  if (selectedItem.kind === 'board') {
    keys.add(BOARDS_GROUP_KEY);
    return keys;
  }

  if (selectedItem.kind === 'note') {
    for (const gradeSection of gradeSections) {
      for (const subjectSection of gradeSection.subjects) {
        for (const chapter of subjectSection.chapters) {
          if (chapter.notes.some((note) => makeItemKey('note', note.id) === value)) {
            keys.add(gradeGroupKey(gradeSection.grade));
            keys.add(subjectGroupKey(gradeSection.grade, subjectSection.subject));
            keys.add(chapterGroupKey(gradeSection.grade, subjectSection.subject, chapter.key));
            return keys;
          }
        }
      }
    }
  }

  return keys;
}

export function SplitPanePicker({
  value,
  selectedItem,
  selectedTitle,
  notes,
  assignments,
  homeworks,
  boards = [],
  showAssignments,
  completedLessonIds,
  onSelect,
}: SplitPanePickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const selectedRowRef = useRef<HTMLButtonElement | null>(null);

  const gradeSections = useMemo(() => groupNotesByGradeCurriculum(notes), [notes]);

  const activeBranchKeys = useMemo(
    () => computeActiveBranchKeys(value, selectedItem, gradeSections),
    [value, selectedItem, gradeSections],
  );

  const selectedGradeBadge = useMemo(() => {
    if (selectedItem.kind !== 'note') return '';
    const found = notes.find((note) => note.id === selectedItem.id);
    if (!found) return '';
    const g = noteGrade(found);
    return g !== null ? `${g} кл.` : '';
  }, [selectedItem, notes]);

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      setQuery('');
      setExpandedKeys(new Set(activeBranchKeys));
    }
    setOpen(nextOpen);
  };

  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      selectedRowRef.current?.scrollIntoView({ block: 'center', behavior: 'auto' });
      searchInputRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (query.trim()) {
      scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [open, query]);

  const normalizedQuery = query.trim().toLowerCase();
  const isSearching = normalizedQuery.length > 0;

  const filteredGradeSections = useMemo(() => {
    if (!isSearching) return gradeSections;

    const result: CurriculumGradeSection[] = [];
    for (const gradeSection of gradeSections) {
      const gradeMatches = gradeSection.label.toLowerCase().includes(normalizedQuery);
      const nextSubjects: CurriculumSubjectSection[] = [];

      for (const subjectSection of gradeSection.subjects) {
        const subjectMatches =
          gradeMatches ||
          subjectSection.label.toLowerCase().includes(normalizedQuery) ||
          subjectSection.compactLabel.toLowerCase().includes(normalizedQuery);

        const nextChapters = subjectSection.chapters
          .map((chapter) => {
            const chapterMatches =
              subjectMatches || chapter.title.toLowerCase().includes(normalizedQuery);
            const matchingNotes = chapterMatches
              ? chapter.notes
              : chapter.notes.filter((note) => matchesNoteQuery(note, normalizedQuery));
            return { ...chapter, notes: matchingNotes };
          })
          .filter((chapter) => chapter.notes.length > 0);

        if (nextChapters.length > 0) {
          nextSubjects.push({
            ...subjectSection,
            chapters: nextChapters,
            notes: nextChapters.flatMap((chapter) => chapter.notes),
          });
        }
      }

      if (nextSubjects.length > 0) {
        result.push({
          ...gradeSection,
          subjects: nextSubjects,
          notes: nextSubjects.flatMap((subjectSection) => subjectSection.notes),
        });
      }
    }

    return result;
  }, [gradeSections, isSearching, normalizedQuery]);

  const filteredAssignments = useMemo(() => {
    if (!showAssignments) return [];
    if (!isSearching) return assignments;
    return assignments.filter(
      (a) =>
        a.title.toLowerCase().includes(normalizedQuery) ||
        a.description.toLowerCase().includes(normalizedQuery) ||
        a.topics.some((topic) => topic.toLowerCase().includes(normalizedQuery)),
    );
  }, [showAssignments, assignments, isSearching, normalizedQuery]);

  const filteredHomeworks = useMemo(() => {
    if (!isSearching) return homeworks;
    return homeworks.filter(
      (hw) =>
        hw.title.toLowerCase().includes(normalizedQuery) ||
        (hw.description ?? '').toLowerCase().includes(normalizedQuery),
    );
  }, [homeworks, isSearching, normalizedQuery]);

  const filteredBoards = useMemo(() => {
    if (!showAssignments) return [];
    if (!isSearching) return boards;
    return boards.filter(
      (b) =>
        b.title.toLowerCase().includes(normalizedQuery) ||
        (b.teacherName ?? '').toLowerCase().includes(normalizedQuery) ||
        (b.studentName ?? '').toLowerCase().includes(normalizedQuery),
    );
  }, [showAssignments, boards, isSearching, normalizedQuery]);

  const toggleGroup = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const isGroupExpanded = (key: string) => isSearching || expandedKeys.has(key);

  const handleSelectItem = (key: ItemKey) => {
    onSelect(key);
    setOpen(false);
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape' && query) {
      event.preventDefault();
      event.stopPropagation();
      setQuery('');
    }
  };

  const hasAnyResults =
    filteredGradeSections.length > 0 ||
    filteredAssignments.length > 0 ||
    filteredHomeworks.length > 0 ||
    filteredBoards.length > 0;

  const renderLessonRow = (note: Note, indexInList: number, depthClass: string) => {
    const key = makeItemKey('note', note.id);
    const isSelected = key === value;
    const isCompleted = completedLessonIds?.has(note.id) ?? false;

    return (
      <li key={note.id} className="wb-picker-leaf">
        <button
          ref={isSelected ? selectedRowRef : undefined}
          type="button"
          className={`wb-picker-item ${depthClass}`}
          data-selected={isSelected || undefined}
          onClick={() => handleSelectItem(key)}
        >
          <span className="wb-picker-item__num num" aria-hidden="true">
            {indexInList}
          </span>
          <span className="wb-picker-item__title">{note.title}</span>
          {isSelected ? (
            <Check size={15} className="wb-picker-item__check" aria-hidden="true" />
          ) : isCompleted ? (
            <span className="wb-picker-item__done" title="Изучено" aria-label="Изучено">
              <Check size={13} aria-hidden="true" />
            </span>
          ) : null}
        </button>
      </li>
    );
  };

  return (
    <Popover.Root open={open} onOpenChange={handleOpenChange}>
      <Popover.Trigger
        type="button"
        className="wb-split-picker-trigger"
        aria-label={`Материал в правой панели: ${selectedTitle}`}
        title={selectedTitle}
      >
        {renderTabIcon(selectedItem.kind, 'wb-split-picker-trigger__icon')}
        <span className="wb-split-picker-trigger__title">{selectedTitle}</span>
        {selectedGradeBadge ? (
          <span className="wb-split-picker-trigger__badge num">{selectedGradeBadge}</span>
        ) : null}
        <ChevronDown
          size={15}
          className="wb-split-picker-trigger__chevron"
          aria-hidden="true"
        />
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Positioner
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          className="wb-split-picker-positioner"
        >
          <Popover.Popup
            className="sheet wb-split-picker-popup"
            aria-label="Выбор материала для правой панели"
          >
            <div className="wb-picker-search">
              <Search size={15} className="wb-picker-search__icon" aria-hidden="true" />
              <input
                ref={searchInputRef}
                type="text"
                role="searchbox"
                inputMode="search"
                autoComplete="off"
                className="wb-picker-search__input"
                placeholder="Поиск урока, задания или доски"
                aria-label="Поиск урока, задания или доски"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={handleSearchKeyDown}
              />
              {query ? (
                <button
                  type="button"
                  className="wb-picker-search__clear"
                  aria-label="Очистить поиск"
                  onClick={() => {
                    setQuery('');
                    searchInputRef.current?.focus();
                  }}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              ) : null}
            </div>

            <div ref={scrollContainerRef} className="wb-picker-scroll">
              {!hasAnyResults ? (
                <p className="wb-picker-empty meta">Ничего не найдено.</p>
              ) : (
                <>
                  {filteredBoards.length > 0 ? (
                    <div className="wb-picker-section">
                      <button
                        type="button"
                        className="wb-picker-group wb-picker-group--grade"
                        aria-expanded={isGroupExpanded(BOARDS_GROUP_KEY)}
                        data-has-active={activeBranchKeys.has(BOARDS_GROUP_KEY) || undefined}
                        onClick={() => toggleGroup(BOARDS_GROUP_KEY)}
                      >
                        {isGroupExpanded(BOARDS_GROUP_KEY) ? (
                          <ChevronDown
                            size={15}
                            className="wb-picker-group__chevron"
                            aria-hidden="true"
                          />
                        ) : (
                          <ChevronRight
                            size={15}
                            className="wb-picker-group__chevron"
                            aria-hidden="true"
                          />
                        )}
                        <PenTool
                          size={14}
                          className="wb-picker-group__icon"
                          aria-hidden="true"
                        />
                        <span className="wb-picker-group__label">Интерактивные доски</span>
                        {activeBranchKeys.has(BOARDS_GROUP_KEY) &&
                        !isGroupExpanded(BOARDS_GROUP_KEY) ? (
                          <span className="wb-picker-group__dot" aria-hidden="true" />
                        ) : null}
                        <span className="wb-picker-group__count num">
                          {filteredBoards.length}
                        </span>
                      </button>

                      {isGroupExpanded(BOARDS_GROUP_KEY) ? (
                        <ul className="wb-picker-leaves">
                          {filteredBoards.map((board) => {
                            const key = makeItemKey('board', board.id);
                            const isSelected = key === value;
                            return (
                              <li key={board.id} className="wb-picker-leaf">
                                <button
                                  ref={isSelected ? selectedRowRef : undefined}
                                  type="button"
                                  className="wb-picker-item wb-picker-item--depth-1"
                                  data-selected={isSelected || undefined}
                                  onClick={() => handleSelectItem(key)}
                                >
                                  <PenTool
                                    size={14}
                                    className="wb-picker-item__icon"
                                    aria-hidden="true"
                                  />
                                  <span className="wb-picker-item__title">{board.title}</span>
                                  {isSelected ? (
                                    <Check
                                      size={15}
                                      className="wb-picker-item__check"
                                      aria-hidden="true"
                                    />
                                  ) : null}
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      ) : null}
                    </div>
                  ) : null}

                  {filteredGradeSections.length > 0 ? (
                    <div className="wb-picker-section">
                      <p className="wb-picker-section__label">
                        <FileText size={13} aria-hidden="true" />
                        <span>Уроки по классам и темам</span>
                      </p>

                      <ul className="wb-picker-tree">
                        {filteredGradeSections.map((gradeSection) => {
                          const gKey = gradeGroupKey(gradeSection.grade);
                          const gradeOpen = isGroupExpanded(gKey);
                          const gradeHasActive = activeBranchKeys.has(gKey);
                          const singleSubject = gradeSection.subjects.length === 1;

                          return (
                            <li key={gKey} className="wb-picker-node">
                              <button
                                type="button"
                                className="wb-picker-group wb-picker-group--grade"
                                aria-expanded={gradeOpen}
                                data-has-active={gradeHasActive || undefined}
                                onClick={() => toggleGroup(gKey)}
                              >
                                {gradeOpen ? (
                                  <ChevronDown
                                    size={15}
                                    className="wb-picker-group__chevron"
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <ChevronRight
                                    size={15}
                                    className="wb-picker-group__chevron"
                                    aria-hidden="true"
                                  />
                                )}
                                <span className="wb-picker-group__label">{gradeSection.label}</span>
                                {gradeHasActive && !gradeOpen ? (
                                  <span className="wb-picker-group__dot" aria-hidden="true" />
                                ) : null}
                                <span className="wb-picker-group__count num">
                                  {gradeSection.notes.length}
                                </span>
                              </button>

                              {gradeOpen ? (
                                <ul className="wb-picker-children">
                                  {singleSubject &&
                                  subjectHasNestedChapters(gradeSection.subjects[0]) ? (
                                    gradeSection.subjects[0].chapters.map((chapter) => {
                                      const onlySubject = gradeSection.subjects[0];
                                      const cKey = chapterGroupKey(
                                        gradeSection.grade,
                                        onlySubject.subject,
                                        chapter.key,
                                      );
                                      const chapterOpen = isGroupExpanded(cKey);
                                      const chapterHasActive = activeBranchKeys.has(cKey);
                                      const chapterTitle =
                                        chapter.title || onlySubject.compactLabel;

                                      return (
                                        <li key={cKey} className="wb-picker-node">
                                          <button
                                            type="button"
                                            className="wb-picker-group wb-picker-group--topic"
                                            aria-expanded={chapterOpen}
                                            data-has-active={chapterHasActive || undefined}
                                            onClick={() => toggleGroup(cKey)}
                                          >
                                            {chapterOpen ? (
                                              <ChevronDown
                                                size={14}
                                                className="wb-picker-group__chevron"
                                                aria-hidden="true"
                                              />
                                            ) : (
                                              <ChevronRight
                                                size={14}
                                                className="wb-picker-group__chevron"
                                                aria-hidden="true"
                                              />
                                            )}
                                            <span className="wb-picker-group__label">
                                              {chapterTitle}
                                            </span>
                                            {chapterHasActive && !chapterOpen ? (
                                              <span
                                                className="wb-picker-group__dot"
                                                aria-hidden="true"
                                              />
                                            ) : null}
                                            <span className="wb-picker-group__count num">
                                              {chapter.notes.length}
                                            </span>
                                          </button>

                                          {chapterOpen ? (
                                            <ul className="wb-picker-leaves">
                                              {chapter.notes.map((note, idx) =>
                                                renderLessonRow(
                                                  note,
                                                  idx + 1,
                                                  'wb-picker-item--depth-2',
                                                ),
                                              )}
                                            </ul>
                                          ) : null}
                                        </li>
                                      );
                                    })
                                  ) : (
                                    gradeSection.subjects.map((subjectSection) => {
                                      const sKey = subjectGroupKey(
                                        gradeSection.grade,
                                        subjectSection.subject,
                                      );
                                      const subjectOpen = isGroupExpanded(sKey);
                                      const subjectHasActive = activeBranchKeys.has(sKey);
                                      const hasChapters =
                                        subjectHasNestedChapters(subjectSection);

                                      return (
                                        <li key={sKey} className="wb-picker-node">
                                          <button
                                            type="button"
                                            className="wb-picker-group wb-picker-group--subject"
                                            aria-expanded={subjectOpen}
                                            data-has-active={subjectHasActive || undefined}
                                            onClick={() => toggleGroup(sKey)}
                                          >
                                            {subjectOpen ? (
                                              <ChevronDown
                                                size={14}
                                                className="wb-picker-group__chevron"
                                                aria-hidden="true"
                                              />
                                            ) : (
                                              <ChevronRight
                                                size={14}
                                                className="wb-picker-group__chevron"
                                                aria-hidden="true"
                                              />
                                            )}
                                            <span className="wb-picker-group__label">
                                              {subjectSection.compactLabel}
                                            </span>
                                            {subjectHasActive && !subjectOpen ? (
                                              <span
                                                className="wb-picker-group__dot"
                                                aria-hidden="true"
                                              />
                                            ) : null}
                                            <span className="wb-picker-group__count num">
                                              {subjectSection.notes.length}
                                            </span>
                                          </button>

                                          {subjectOpen ? (
                                            hasChapters ? (
                                              <ul className="wb-picker-children">
                                                {subjectSection.chapters.map((chapter) => {
                                                  const cKey = chapterGroupKey(
                                                    gradeSection.grade,
                                                    subjectSection.subject,
                                                    chapter.key,
                                                  );
                                                  const chapterOpen = isGroupExpanded(cKey);
                                                  const chapterHasActive =
                                                    activeBranchKeys.has(cKey);
                                                  const chapterTitle =
                                                    chapter.title || subjectSection.compactLabel;

                                                  return (
                                                    <li key={cKey} className="wb-picker-node">
                                                      <button
                                                        type="button"
                                                        className="wb-picker-group wb-picker-group--subtopic"
                                                        aria-expanded={chapterOpen}
                                                        data-has-active={
                                                          chapterHasActive || undefined
                                                        }
                                                        onClick={() => toggleGroup(cKey)}
                                                      >
                                                        {chapterOpen ? (
                                                          <ChevronDown
                                                            size={14}
                                                            className="wb-picker-group__chevron"
                                                            aria-hidden="true"
                                                          />
                                                        ) : (
                                                          <ChevronRight
                                                            size={14}
                                                            className="wb-picker-group__chevron"
                                                            aria-hidden="true"
                                                          />
                                                        )}
                                                        <span className="wb-picker-group__label">
                                                          {chapterTitle}
                                                        </span>
                                                        {chapterHasActive && !chapterOpen ? (
                                                          <span
                                                            className="wb-picker-group__dot"
                                                            aria-hidden="true"
                                                          />
                                                        ) : null}
                                                        <span className="wb-picker-group__count num">
                                                          {chapter.notes.length}
                                                        </span>
                                                      </button>

                                                      {chapterOpen ? (
                                                        <ul className="wb-picker-leaves">
                                                          {chapter.notes.map((note, idx) =>
                                                            renderLessonRow(
                                                              note,
                                                              idx + 1,
                                                              'wb-picker-item--depth-3',
                                                            ),
                                                          )}
                                                        </ul>
                                                      ) : null}
                                                    </li>
                                                  );
                                                })}
                                              </ul>
                                            ) : (
                                              <ul className="wb-picker-leaves">
                                                {subjectSection.notes.map((note, idx) =>
                                                  renderLessonRow(
                                                    note,
                                                    idx + 1,
                                                    'wb-picker-item--depth-2',
                                                  ),
                                                )}
                                              </ul>
                                            )
                                          ) : null}
                                        </li>
                                      );
                                    })
                                  )}
                                </ul>
                              ) : null}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ) : null}

                  {filteredAssignments.length > 0 ? (
                    <div className="wb-picker-section wb-picker-section--bordered">
                      <button
                        type="button"
                        className="wb-picker-group wb-picker-group--grade"
                        aria-expanded={isGroupExpanded(ASSIGNMENTS_GROUP_KEY)}
                        data-has-active={activeBranchKeys.has(ASSIGNMENTS_GROUP_KEY) || undefined}
                        onClick={() => toggleGroup(ASSIGNMENTS_GROUP_KEY)}
                      >
                        {isGroupExpanded(ASSIGNMENTS_GROUP_KEY) ? (
                          <ChevronDown
                            size={15}
                            className="wb-picker-group__chevron"
                            aria-hidden="true"
                          />
                        ) : (
                          <ChevronRight
                            size={15}
                            className="wb-picker-group__chevron"
                            aria-hidden="true"
                          />
                        )}
                        <ClipboardList
                          size={14}
                          className="wb-picker-group__icon"
                          aria-hidden="true"
                        />
                        <span className="wb-picker-group__label">Мои задания</span>
                        {activeBranchKeys.has(ASSIGNMENTS_GROUP_KEY) &&
                        !isGroupExpanded(ASSIGNMENTS_GROUP_KEY) ? (
                          <span className="wb-picker-group__dot" aria-hidden="true" />
                        ) : null}
                        <span className="wb-picker-group__count num">
                          {filteredAssignments.length}
                        </span>
                      </button>

                      {isGroupExpanded(ASSIGNMENTS_GROUP_KEY) ? (
                        <ul className="wb-picker-leaves">
                          {filteredAssignments.map((asgn) => {
                            const key = makeItemKey('assignment', asgn.id);
                            const isSelected = key === value;
                            return (
                              <li key={asgn.id} className="wb-picker-leaf">
                                <button
                                  ref={isSelected ? selectedRowRef : undefined}
                                  type="button"
                                  className="wb-picker-item wb-picker-item--depth-1"
                                  data-selected={isSelected || undefined}
                                  onClick={() => handleSelectItem(key)}
                                >
                                  <ClipboardList
                                    size={14}
                                    className="wb-picker-item__icon"
                                    aria-hidden="true"
                                  />
                                  <span className="wb-picker-item__title">{asgn.title}</span>
                                  {isSelected ? (
                                    <Check
                                      size={15}
                                      className="wb-picker-item__check"
                                      aria-hidden="true"
                                    />
                                  ) : null}
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      ) : null}
                    </div>
                  ) : null}

                  {filteredHomeworks.length > 0 ? (
                    <div className="wb-picker-section wb-picker-section--bordered">
                      <button
                        type="button"
                        className="wb-picker-group wb-picker-group--grade"
                        aria-expanded={isGroupExpanded(HOMEWORKS_GROUP_KEY)}
                        data-has-active={activeBranchKeys.has(HOMEWORKS_GROUP_KEY) || undefined}
                        onClick={() => toggleGroup(HOMEWORKS_GROUP_KEY)}
                      >
                        {isGroupExpanded(HOMEWORKS_GROUP_KEY) ? (
                          <ChevronDown
                            size={15}
                            className="wb-picker-group__chevron"
                            aria-hidden="true"
                          />
                        ) : (
                          <ChevronRight
                            size={15}
                            className="wb-picker-group__chevron"
                            aria-hidden="true"
                          />
                        )}
                        <ClipboardList
                          size={14}
                          className="wb-picker-group__icon"
                          aria-hidden="true"
                        />
                        <span className="wb-picker-group__label">Домашние работы</span>
                        {activeBranchKeys.has(HOMEWORKS_GROUP_KEY) &&
                        !isGroupExpanded(HOMEWORKS_GROUP_KEY) ? (
                          <span className="wb-picker-group__dot" aria-hidden="true" />
                        ) : null}
                        <span className="wb-picker-group__count num">
                          {filteredHomeworks.length}
                        </span>
                      </button>

                      {isGroupExpanded(HOMEWORKS_GROUP_KEY) ? (
                        <ul className="wb-picker-leaves">
                          {filteredHomeworks.map((hw) => {
                            const key = makeItemKey('homework', hw.id);
                            const isSelected = key === value;
                            return (
                              <li key={hw.id} className="wb-picker-leaf">
                                <button
                                  ref={isSelected ? selectedRowRef : undefined}
                                  type="button"
                                  className="wb-picker-item wb-picker-item--depth-1"
                                  data-selected={isSelected || undefined}
                                  onClick={() => handleSelectItem(key)}
                                >
                                  <ClipboardList
                                    size={14}
                                    className="wb-picker-item__icon"
                                    aria-hidden="true"
                                  />
                                  <span className="wb-picker-item__title">{hw.title}</span>
                                  {isSelected ? (
                                    <Check
                                      size={15}
                                      className="wb-picker-item__check"
                                      aria-hidden="true"
                                    />
                                  ) : null}
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      ) : null}
                    </div>
                  ) : null}
                </>
              )}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
