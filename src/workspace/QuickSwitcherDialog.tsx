import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import {
  BarChart3,
  BookOpen,
  CalendarCheck2,
  ClipboardCheck,
  ClipboardList,
  Columns2,
  CornerDownLeft,
  FileText,
  GraduationCap,
  LogIn,
  MessageSquare,
  PenTool,
  Search,
  UserRound,
  X,
} from 'lucide-react';
import {
  cleanChapterTitle,
  noteGrade,
  noteSubject,
} from '../notes/curriculumOrder';
import type { PlatformUser, StudentAssignment } from '../platform/studentTypes';
import { flattenQuestions } from '../questions';
import type { Homework, Note } from '../types';
import type { WhiteboardSummary } from '../whiteboard/whiteboardApi';
import { formatShortDue, makeItemKey, parseItemKey } from './workbenchState';
import type { ActiveKey, ItemKey, ItemKind, WorkbenchTab } from './workbenchState';

export interface QuickSwitcherDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user: PlatformUser | null;
  activeKey: ActiveKey;
  tabs: WorkbenchTab[];
  recentKeys: readonly ItemKey[];
  assignments: StudentAssignment[];
  homeworks: Homework[];
  notes: Note[];
  boards?: WhiteboardSummary[];
  unreadMessages: number;
  completedLessonIds: ReadonlySet<string>;
  draftIds: ReadonlySet<string>;
  isDesktopSplitAllowed: boolean;
  onNavigate: (to: string) => void;
  onOpenItem: (kind: ItemKind, id: string, options?: { keep?: boolean }) => void;
  onOpenAssignmentSmart: (assignment: StudentAssignment, options?: { keep?: boolean }) => void;
  onOpenInSplit: (kind: ItemKind, id: string) => void;
}

type PaletteGroupId = 'recent' | 'sections' | 'assignments' | 'homeworks' | 'notes';

type PaletteIconKind =
  | 'plan'
  | 'courses'
  | 'mastery'
  | 'messages'
  | 'boards'
  | 'profile'
  | 'homeworks'
  | 'notes'
  | 'login'
  | ItemKind;

interface PaletteItem {
  id: string;
  group: PaletteGroupId;
  title: string;
  subtitle?: string;
  badge?: string;
  icon: PaletteIconKind;
  isActive?: boolean;
  canSplit?: boolean;
  onSelect: () => void;
  onSplit?: () => void;
}

interface PaletteGroup {
  id: PaletteGroupId;
  label: string;
  items: PaletteItem[];
}

const MAX_ASSIGNMENTS_RESULTS = 12;
const MAX_HOMEWORKS_RESULTS = 12;
const MAX_NOTES_RESULTS = 24;
const MAX_RECENT_EMPTY = 6;

function renderPaletteIcon(kind: PaletteIconKind) {
  switch (kind) {
    case 'plan':
      return <CalendarCheck2 size={16} className="wb-palette-item__icon" aria-hidden="true" />;
    case 'courses':
      return <GraduationCap size={16} className="wb-palette-item__icon" aria-hidden="true" />;
    case 'mastery':
      return <BarChart3 size={16} className="wb-palette-item__icon" aria-hidden="true" />;
    case 'messages':
      return <MessageSquare size={16} className="wb-palette-item__icon" aria-hidden="true" />;
    case 'boards':
    case 'board':
      return <PenTool size={16} className="wb-palette-item__icon" aria-hidden="true" />;
    case 'profile':
      return <UserRound size={16} className="wb-palette-item__icon" aria-hidden="true" />;
    case 'homeworks':
    case 'homework':
    case 'assignment':
      return <ClipboardList size={16} className="wb-palette-item__icon" aria-hidden="true" />;
    case 'submission':
      return <ClipboardCheck size={16} className="wb-palette-item__icon" aria-hidden="true" />;
    case 'notes':
      return <BookOpen size={16} className="wb-palette-item__icon" aria-hidden="true" />;
    case 'note':
      return <FileText size={16} className="wb-palette-item__icon" aria-hidden="true" />;
    case 'login':
      return <LogIn size={16} className="wb-palette-item__icon" aria-hidden="true" />;
  }
}

function scoreMatch(title: string, haystack: string, tokens: readonly string[]): number {
  const lowerHaystack = haystack.toLowerCase();
  for (const token of tokens) {
    if (!lowerHaystack.includes(token)) return -1;
  }

  const lowerTitle = title.toLowerCase();
  const fullQuery = tokens.join(' ');
  if (lowerTitle === fullQuery) return 100;
  if (lowerTitle.startsWith(fullQuery)) return 80;
  if (lowerTitle.includes(fullQuery)) return 60;

  let score = 10;
  for (const token of tokens) {
    if (lowerTitle.startsWith(token)) score += 16;
    else if (lowerTitle.includes(token)) score += 8;
    else score += 2;
  }
  return score;
}

function buildNoteSubtitle(note: Note): string {
  const parts: string[] = [];
  const grade = noteGrade(note);
  if (grade !== null) parts.push(`${grade} класс`);
  const subject = noteSubject(note);
  if (subject) parts.push(subject);
  const topic = cleanChapterTitle(note.topic, note.subject) || note.topic.trim();
  if (topic && topic.toLowerCase() !== subject.toLowerCase()) {
    parts.push(topic);
  }
  return parts.join(' · ');
}

function homeworkTopics(hw: Homework): string[] {
  const unique = new Set<string>();
  for (const q of flattenQuestions(hw.questions)) {
    const t = q.topic?.trim();
    if (t) unique.add(t);
  }
  return Array.from(unique);
}

export function QuickSwitcherDialog({
  open,
  onOpenChange,
  user,
  activeKey,
  tabs,
  recentKeys,
  assignments,
  homeworks,
  notes,
  boards = [],
  unreadMessages,
  completedLessonIds,
  draftIds,
  isDesktopSplitAllowed,
  onNavigate,
  onOpenItem,
  onOpenAssignmentSmart,
  onOpenInSplit,
}: QuickSwitcherDialogProps) {
  const [query, setQuery] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);

  const listboxId = useId();
  const optionIdPrefix = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const optionRefs = useRef<Record<number, HTMLLIElement | null>>({});

  useEffect(() => {
    if (open) {
      setQuery('');
      setHighlightedIndex(0);
    }
  }, [open]);

  const assignmentById = useMemo(() => {
    const map = new Map<string, StudentAssignment>();
    for (const item of assignments) map.set(item.id, item);
    return map;
  }, [assignments]);

  const assignmentBySubmissionId = useMemo(() => {
    const map = new Map<string, StudentAssignment>();
    for (const item of assignments) {
      if (item.lastSubmissionId) map.set(item.lastSubmissionId, item);
    }
    return map;
  }, [assignments]);

  const homeworkById = useMemo(() => {
    const map = new Map<string, Homework>();
    for (const item of homeworks) map.set(item.id, item);
    return map;
  }, [homeworks]);

  const noteById = useMemo(() => {
    const map = new Map<string, Note>();
    for (const item of notes) map.set(item.id, item);
    return map;
  }, [notes]);

  const sectionEntries = useMemo(() => {
    const list: Array<{
      id: string;
      title: string;
      subtitle: string;
      keywords: string;
      icon: PaletteIconKind;
      badge?: string;
      isActive: boolean;
      to: string;
    }> = user
      ? [
          {
            id: 'sec:/plan',
            title: 'Мой план',
            subtitle: 'Учебный план и ближайшие задачи',
            keywords: 'мой план расписание задачи сегодня',
            icon: 'plan',
            isActive: activeKey === 'overview:plan',
            to: '/plan',
          },
          {
            id: 'sec:/courses',
            title: 'Курсы',
            subtitle: 'Модули и учебные программы',
            keywords: 'курсы программы модули',
            icon: 'courses',
            isActive: activeKey === 'overview:courses',
            to: '/courses',
          },
          {
            id: 'sec:/mastery',
            title: 'Успеваемость',
            subtitle: 'Прогресс и освоение тем',
            keywords: 'успеваемость прогресс темы навыки повторение',
            icon: 'mastery',
            isActive: activeKey === 'overview:mastery',
            to: '/mastery',
          },
          {
            id: 'sec:/messages',
            title: 'Сообщения',
            subtitle: 'Чат с преподавателем',
            keywords: 'сообщения чат переписка преподаватель',
            icon: 'messages',
            badge:
              unreadMessages > 0
                ? unreadMessages > 99
                  ? '99+'
                  : String(unreadMessages)
                : undefined,
            isActive: activeKey === 'overview:messages',
            to: '/messages',
          },
          {
            id: 'sec:/boards',
            title: 'Интерактивные доски',
            subtitle: 'Совместная доска для формул и чертежей',
            keywords: 'доска доски whiteboard рисовать чертеж формулы excalidraw',
            icon: 'boards',
            isActive: activeKey === 'overview:boards',
            to: '/boards',
          },
          {
            id: 'sec:/profile',
            title: 'Профиль',
            subtitle: 'Настройки аккаунта и темы',
            keywords: 'профиль настройки аккаунт заметки',
            icon: 'profile',
            isActive: activeKey === 'overview:profile',
            to: '/profile',
          },
          {
            id: 'sec:/homeworks',
            title: 'Все задания',
            subtitle: 'Каталог домашних работ',
            keywords: 'все задания домашние работы задачи каталог',
            icon: 'homeworks',
            isActive: activeKey === 'overview:homeworks',
            to: '/homeworks',
          },
          {
            id: 'sec:/notes',
            title: 'Все уроки',
            subtitle: 'Каталог конспектов и теории',
            keywords: 'все уроки конспекты теория справочник',
            icon: 'notes',
            isActive: activeKey === 'overview:notes',
            to: '/notes',
          },
        ]
      : [
          {
            id: 'sec:/homeworks',
            title: 'Все задания',
            subtitle: 'Каталог домашних работ',
            keywords: 'все задания домашние работы задачи каталог',
            icon: 'homeworks',
            isActive: activeKey === 'overview:homeworks',
            to: '/homeworks',
          },
          {
            id: 'sec:/notes',
            title: 'Все уроки',
            subtitle: 'Каталог конспектов и теории',
            keywords: 'все уроки конспекты теория справочник',
            icon: 'notes',
            isActive: activeKey === 'overview:notes',
            to: '/notes',
          },
          {
            id: 'sec:/profile',
            title: 'Профиль',
            subtitle: 'Настройки отображения',
            keywords: 'профиль настройки',
            icon: 'profile',
            isActive: activeKey === 'overview:profile',
            to: '/profile',
          },
          {
            id: 'sec:/login',
            title: 'Войти',
            subtitle: 'Личный кабинет ученика',
            keywords: 'войти вход авторизация аккаунт',
            icon: 'login',
            isActive: false,
            to: '/login',
          },
        ];

    return list;
  }, [user, activeKey, unreadMessages]);

  const groups = useMemo<PaletteGroup[]>(() => {
    const trimmed = query.trim().toLowerCase();
    const tokens = trimmed ? trimmed.split(/\s+/).filter(Boolean) : [];

    // Empty query: show open/recent tabs + top sections
    if (tokens.length === 0) {
      const nextGroups: PaletteGroup[] = [];

      const openTabKeySet = new Set(tabs.map((tab) => makeItemKey(tab.kind, tab.id)));
      const orderedKeys: ItemKey[] = [];
      const seenKeys = new Set<ItemKey>();

      for (const key of recentKeys) {
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          orderedKeys.push(key);
        }
      }
      for (const tab of tabs) {
        const key = makeItemKey(tab.kind, tab.id);
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          orderedKeys.push(key);
        }
      }

      const recentItems: PaletteItem[] = [];
      for (const key of orderedKeys) {
        if (recentItems.length >= MAX_RECENT_EMPTY) break;
        const parsed = parseItemKey(key);
        if (!parsed) continue;
        const isOpenTab = openTabKeySet.has(key);

        if (parsed.kind === 'note') {
          const note = noteById.get(parsed.id);
          if (!note) continue;
          const meta = buildNoteSubtitle(note);
          recentItems.push({
            id: `recent:${key}`,
            group: 'recent',
            title: note.title,
            subtitle: isOpenTab
              ? meta
                ? `Открытая вкладка · ${meta}`
                : 'Открытая вкладка · Урок'
              : meta || 'Урок',
            badge: completedLessonIds.has(note.id) ? 'Изучено' : undefined,
            icon: 'note',
            isActive: activeKey === key,
            canSplit: true,
            onSelect: () => onOpenItem('note', note.id, { keep: true }),
            onSplit: () => onOpenInSplit('note', note.id),
          });
        } else if (parsed.kind === 'homework') {
          const hw = homeworkById.get(parsed.id);
          if (!hw) continue;
          recentItems.push({
            id: `recent:${key}`,
            group: 'recent',
            title: hw.title,
            subtitle: isOpenTab ? 'Открытая вкладка · Домашняя работа' : 'Домашняя работа',
            badge: draftIds.has(hw.id) ? 'Черновик' : undefined,
            icon: 'homework',
            isActive: activeKey === key,
            canSplit: true,
            onSelect: () => onOpenItem('homework', hw.id, { keep: true }),
            onSplit: () => onOpenInSplit('homework', hw.id),
          });
        } else if (parsed.kind === 'assignment') {
          const asgn = assignmentById.get(parsed.id);
          if (!asgn) continue;
          const due = formatShortDue(asgn.dueAt);
          recentItems.push({
            id: `recent:${key}`,
            group: 'recent',
            title: asgn.title,
            subtitle: isOpenTab
              ? due
                ? `Открытая вкладка · до ${due}`
                : 'Открытая вкладка · Моё задание'
              : due
                ? `Моё задание · до ${due}`
                : 'Моё задание',
            icon: 'assignment',
            isActive: activeKey === key,
            canSplit: true,
            onSelect: () => onOpenAssignmentSmart(asgn, { keep: true }),
            onSplit: () => onOpenInSplit('assignment', asgn.id),
          });
        } else if (parsed.kind === 'submission') {
          const asgn = assignmentBySubmissionId.get(parsed.id);
          if (!asgn) continue;
          recentItems.push({
            id: `recent:${key}`,
            group: 'recent',
            title: asgn.title,
            subtitle: isOpenTab ? 'Открытая вкладка · Проверка работы' : 'Проверка работы',
            icon: 'submission',
            isActive: activeKey === key,
            canSplit: true,
            onSelect: () => onOpenItem('submission', parsed.id, { keep: true }),
            onSplit: () => onOpenInSplit('submission', parsed.id),
          });
        } else if (parsed.kind === 'board') {
          const board = boards.find((b) => b.id === parsed.id);
          if (!board) continue;
          recentItems.push({
            id: `recent:${key}`,
            group: 'recent',
            title: board.title,
            subtitle: isOpenTab ? 'Открытая вкладка · Доска' : 'Интерактивная доска',
            icon: 'board',
            isActive: activeKey === key,
            canSplit: true,
            onSelect: () => onOpenItem('board', board.id, { keep: true }),
            onSplit: () => onOpenInSplit('board', board.id),
          });
        }
      }

      if (recentItems.length > 0) {
        nextGroups.push({
          id: 'recent',
          label: 'Открытые и недавние',
          items: recentItems,
        });
      }

      nextGroups.push({
        id: 'sections',
        label: 'Разделы',
        items: sectionEntries.map((entry) => ({
          id: entry.id,
          group: 'sections',
          title: entry.title,
          subtitle: entry.subtitle,
          badge: entry.badge,
          icon: entry.icon,
          isActive: entry.isActive,
          canSplit: false,
          onSelect: () => onNavigate(entry.to),
        })),
      });

      return nextGroups;
    }

    // Search query active
    const nextGroups: PaletteGroup[] = [];

    const matchedSections = sectionEntries
      .map((entry) => ({
        entry,
        score: scoreMatch(entry.title, `${entry.title} ${entry.subtitle} ${entry.keywords}`, tokens),
      }))
      .filter((row) => row.score >= 0)
      .sort((a, b) => b.score - a.score)
      .map<PaletteItem>(({ entry }) => ({
        id: entry.id,
        group: 'sections',
        title: entry.title,
        subtitle: entry.subtitle,
        badge: entry.badge,
        icon: entry.icon,
        isActive: entry.isActive,
        canSplit: false,
        onSelect: () => onNavigate(entry.to),
      }));

    if (matchedSections.length > 0) {
      nextGroups.push({ id: 'sections', label: 'Разделы', items: matchedSections });
    }

    if (user && assignments.length > 0) {
      const matchedAssignments = assignments
        .map((asgn) => {
          const topicsText = asgn.topics.join(' ');
          const score = scoreMatch(
            asgn.title,
            `${asgn.title} ${topicsText} ${asgn.description}`,
            tokens,
          );
          return { asgn, score };
        })
        .filter((row) => row.score >= 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, MAX_ASSIGNMENTS_RESULTS)
        .map<PaletteItem>(({ asgn }) => {
          const parts: string[] = [];
          if (asgn.topics.length > 0) parts.push(asgn.topics.slice(0, 2).join(', '));
          const due = formatShortDue(asgn.dueAt);
          if (due) parts.push(`до ${due}`);
          const key = makeItemKey('assignment', asgn.id);
          return {
            id: `asgn:${asgn.id}`,
            group: 'assignments',
            title: asgn.title,
            subtitle: parts.join(' · ') || 'Назначенное задание',
            icon: 'assignment',
            isActive: activeKey === key,
            canSplit: true,
            onSelect: () => onOpenAssignmentSmart(asgn, { keep: true }),
            onSplit: () => onOpenInSplit('assignment', asgn.id),
          };
        });

      if (matchedAssignments.length > 0) {
        nextGroups.push({
          id: 'assignments',
          label: 'Мои задания',
          items: matchedAssignments,
        });
      }
    }

    if (homeworks.length > 0) {
      const matchedHomeworks = homeworks
        .map((hw) => {
          const topics = homeworkTopics(hw);
          const score = scoreMatch(
            hw.title,
            `${hw.title} ${topics.join(' ')} ${hw.description ?? ''}`,
            tokens,
          );
          return { hw, topics, score };
        })
        .filter((row) => row.score >= 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, MAX_HOMEWORKS_RESULTS)
        .map<PaletteItem>(({ hw, topics }) => {
          const key = makeItemKey('homework', hw.id);
          return {
            id: `hw:${hw.id}`,
            group: 'homeworks',
            title: hw.title,
            subtitle: topics.length > 0 ? topics.slice(0, 2).join(', ') : 'Домашняя работа',
            badge: draftIds.has(hw.id) ? 'Черновик' : undefined,
            icon: 'homework',
            isActive: activeKey === key,
            canSplit: true,
            onSelect: () => onOpenItem('homework', hw.id, { keep: true }),
            onSplit: () => onOpenInSplit('homework', hw.id),
          };
        });

      if (matchedHomeworks.length > 0) {
        nextGroups.push({
          id: 'homeworks',
          label: 'Домашние работы',
          items: matchedHomeworks,
        });
      }
    }

    if (notes.length > 0) {
      const matchedNotes = notes
        .map((note) => {
          const grade = noteGrade(note);
          const gradeText = grade !== null ? `${grade} класс ${grade} кл` : '';
          const subject = noteSubject(note);
          const cleanedTopic = cleanChapterTitle(note.topic, note.subject);
          const score = scoreMatch(
            note.title,
            `${note.title} ${note.topic} ${cleanedTopic} ${subject} ${gradeText} ${note.summary}`,
            tokens,
          );
          return { note, score };
        })
        .filter((row) => row.score >= 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, MAX_NOTES_RESULTS)
        .map<PaletteItem>(({ note }) => {
          const key = makeItemKey('note', note.id);
          return {
            id: `note:${note.id}`,
            group: 'notes',
            title: note.title,
            subtitle: buildNoteSubtitle(note) || 'Урок',
            badge: completedLessonIds.has(note.id) ? 'Изучено' : undefined,
            icon: 'note',
            isActive: activeKey === key,
            canSplit: true,
            onSelect: () => onOpenItem('note', note.id, { keep: true }),
            onSplit: () => onOpenInSplit('note', note.id),
          };
        });

      if (matchedNotes.length > 0) {
        nextGroups.push({
          id: 'notes',
          label: 'Уроки',
          items: matchedNotes,
        });
      }
    }

    return nextGroups;
  }, [
    query,
    tabs,
    recentKeys,
    noteById,
    homeworkById,
    assignmentById,
    assignmentBySubmissionId,
    sectionEntries,
    user,
    assignments,
    homeworks,
    notes,
    activeKey,
    completedLessonIds,
    draftIds,
    onNavigate,
    onOpenItem,
    onOpenAssignmentSmart,
    onOpenInSplit,
  ]);

  const flatItems = useMemo(() => groups.flatMap((group) => group.items), [groups]);

  useEffect(() => {
    setHighlightedIndex(0);
  }, [query]);

  useEffect(() => {
    if (highlightedIndex >= flatItems.length && flatItems.length > 0) {
      setHighlightedIndex(0);
    }
  }, [highlightedIndex, flatItems.length]);

  useEffect(() => {
    if (!open || flatItems.length === 0) return;
    const el = optionRefs.current[highlightedIndex];
    el?.scrollIntoView({ block: 'nearest' });
  }, [open, highlightedIndex, flatItems.length]);

  const activeOptionId =
    flatItems.length > 0 && highlightedIndex < flatItems.length
      ? `${optionIdPrefix}-${highlightedIndex}`
      : undefined;

  const activateItem = (item: PaletteItem, inSplit = false) => {
    if (inSplit && item.canSplit && item.onSplit && isDesktopSplitAllowed) {
      item.onSplit();
    } else {
      item.onSelect();
    }
    onOpenChange(false);
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;

    if (event.key === 'ArrowDown') {
      if (flatItems.length === 0) return;
      event.preventDefault();
      setHighlightedIndex((prev) => (prev + 1) % flatItems.length);
      return;
    }

    if (event.key === 'ArrowUp') {
      if (flatItems.length === 0) return;
      event.preventDefault();
      setHighlightedIndex((prev) => (prev - 1 + flatItems.length) % flatItems.length);
      return;
    }

    if (event.key === 'Enter') {
      const target = flatItems[highlightedIndex];
      if (!target) return;
      event.preventDefault();
      activateItem(target, event.shiftKey);
    }
  };

  let runningIndex = 0;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="wb-palette-backdrop" />
        <Dialog.Popup className="wb-palette-popup" initialFocus={inputRef}>
          <Dialog.Title className="sr-only">Быстрый поиск</Dialog.Title>
          <Dialog.Description className="sr-only">
            Переход к разделам, заданиям и урокам с клавиатуры
          </Dialog.Description>

          <div className="wb-palette__head">
            <Search size={18} className="wb-palette__search-icon" aria-hidden="true" />
            <input
              ref={inputRef}
              type="text"
              role="combobox"
              aria-expanded={open}
              aria-autocomplete="list"
              aria-controls={listboxId}
              aria-activedescendant={activeOptionId}
              aria-label="Поиск по урокам, заданиям и разделам"
              placeholder="Перейти к уроку, заданию или разделу…"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              className="wb-palette__input"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={handleInputKeyDown}
            />
            {query ? (
              <button
                type="button"
                className="wb-palette__clear"
                aria-label="Очистить запрос"
                onClick={() => {
                  setQuery('');
                  inputRef.current?.focus();
                }}
              >
                <span className="wb-hit-visual">
                  <X size={15} aria-hidden="true" />
                </span>
              </button>
            ) : null}
            <Dialog.Close className="wb-icon-btn wb-palette__close" aria-label="Закрыть поиск">
              <X size={18} aria-hidden="true" />
            </Dialog.Close>
          </div>

          <div className="wb-palette__body">
            {flatItems.length === 0 ? (
              <div className="wb-palette__empty" role="status" aria-live="polite">
                <p className="wb-palette__empty-title">
                  Ничего не найдено по запросу «{query.trim()}»
                </p>
                <p className="wb-palette__empty-hint">
                  Попробуйте другое название урока, темы, класса или раздела.
                </p>
              </div>
            ) : (
              <ul
                ref={listRef}
                id={listboxId}
                role="listbox"
                aria-label="Результаты поиска"
                className="wb-palette__list"
              >
                {groups.map((group) => (
                  <Fragment key={group.id}>
                    <li role="presentation" className="wb-palette__group-label">
                      {group.label}
                    </li>
                    {group.items.map((item) => {
                      const itemIndex = runningIndex;
                      runningIndex += 1;
                      const isHighlighted = itemIndex === highlightedIndex;
                      const optionId = `${optionIdPrefix}-${itemIndex}`;

                      return (
                        <li
                          key={item.id}
                          id={optionId}
                          ref={(node) => {
                            optionRefs.current[itemIndex] = node;
                          }}
                          role="option"
                          aria-selected={isHighlighted}
                          className="wb-palette-item"
                          data-highlighted={isHighlighted || undefined}
                          data-current={item.isActive || undefined}
                          onMouseMove={() => {
                            if (highlightedIndex !== itemIndex) {
                              setHighlightedIndex(itemIndex);
                            }
                          }}
                          onClick={() => activateItem(item, false)}
                        >
                          {renderPaletteIcon(item.icon)}
                          <span className="wb-palette-item__text">
                            <span className="wb-palette-item__title">{item.title}</span>
                            {item.subtitle ? (
                              <span className="wb-palette-item__sub">{item.subtitle}</span>
                            ) : null}
                          </span>
                          {item.badge ? (
                            <span
                              className={`wb-palette-item__badge${
                                item.icon === 'messages' ? ' wb-palette-item__badge--accent num' : ''
                              }`}
                            >
                              {item.badge}
                            </span>
                          ) : null}
                          {item.canSplit && isDesktopSplitAllowed ? (
                            <button
                              type="button"
                              tabIndex={-1}
                              className="wb-palette-item__split"
                              aria-label={`Открыть «${item.title}» справа`}
                              title="Открыть справа (Shift+Enter)"
                              onClick={(event) => {
                                event.stopPropagation();
                                activateItem(item, true);
                              }}
                            >
                              <span className="wb-hit-visual">
                                <Columns2 size={14} aria-hidden="true" />
                              </span>
                            </button>
                          ) : null}
                          {isHighlighted ? (
                            <CornerDownLeft
                              size={14}
                              className="wb-palette-item__enter"
                              aria-hidden="true"
                            />
                          ) : null}
                        </li>
                      );
                    })}
                  </Fragment>
                ))}
              </ul>
            )}
          </div>

          <div className="wb-palette__foot" aria-hidden="true">
            <span className="wb-palette__hint">
              <kbd className="wb-kbd">↑↓</kbd> выбор
            </span>
            <span className="wb-palette__hint">
              <kbd className="wb-kbd">Enter</kbd> открыть
            </span>
            {isDesktopSplitAllowed ? (
              <span className="wb-palette__hint">
                <kbd className="wb-kbd">Shift</kbd>
                <kbd className="wb-kbd">Enter</kbd> справа
              </span>
            ) : null}
            <span className="wb-palette__hint">
              <kbd className="wb-kbd">Esc</kbd> закрыть
            </span>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
