import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, RefObject } from 'react';
import type { CSSProperties } from 'react';
import {
  BarChart3,
  BookOpen,
  CalendarCheck2,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ClipboardList,
  Columns2,
  Compass,
  GraduationCap,
  LogIn,
  LogOut,
  MessageSquare,
  Monitor,
  Moon,
  PanelLeftClose,
  PenTool,
  Search,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import { Popover } from '@base-ui/react/popover';
import { isPlainLeftClick } from '../navigation';
import { flattenQuestions } from '../questions';
import {
  ALL_GRADES,
  buildSidebarLessonFolders,
  cleanChapterTitle,
  collectGradeStats,
  noteGrade,
  noteSubject,
  parseStudentGrade,
  resolveDefaultGrade,
} from '../notes/curriculumOrder';
import type { NoteTopicGroup, SidebarLessonFolder } from '../notes/curriculumOrder';
import type { StudentRoute } from '../navigation';
import { NotificationsPopover } from '../platform/NotificationsPopover';
import { assignmentStatusMeta } from '../platform/StudyPlanView';
import type { PlatformUser, StudentAssignment } from '../platform/studentTypes';
import {
  ACCENT_PRESETS,
  applyAccent,
  applyThemeMode,
  readAccentId,
  readThemeMode,
} from '../theme';
import type { ThemeMode } from '../theme';
import type { Homework, Note } from '../types';
import {
  ROLE_LABELS,
  formatShortDue,
  makeItemKey,
} from './workbenchState';
import type { ActiveKey, ItemKey, ItemKind, ResourceState } from './workbenchState';

const THEME_OPTIONS: ReadonlyArray<{ id: ThemeMode; label: string; icon: typeof Sun }> = [
  { id: 'light', label: 'Светлая', icon: Sun },
  { id: 'dark', label: 'Тёмная', icon: Moon },
  { id: 'system', label: 'Система', icon: Monitor },
];

export interface WorkbenchSidebarProps {
  route: StudentRoute;
  activeKey: ActiveKey;
  splitKey: ItemKey | null;
  isSplitActive: boolean;
  isDesktopSplitAllowed: boolean;
  isMobileDrawerMode: boolean;
  mobileDrawerOpen: boolean;
  isDesktopSidebarHidden: boolean;
  drawerCloseBtnRef: RefObject<HTMLButtonElement | null>;
  openSidebarBtnRef: RefObject<HTMLButtonElement | null>;
  user: PlatformUser | null;
  authChecked: boolean;
  unreadNotifications: number;
  unreadMessages: number;
  loggingOut: boolean;
  completedLessonIds: ReadonlySet<string>;
  draftIds: ReadonlySet<string>;
  homeworksState: ResourceState<Homework>;
  notesState: ResourceState<Note>;
  assignmentsState: ResourceState<StudentAssignment>;
  allNoteGroups: NoteTopicGroup[];
  onCloseMobileDrawer: () => void;
  onCollapseSidebar: () => void;
  onUnreadChange: (count: number) => void;
  onLogout: () => Promise<void>;
  onNavigate: (to: string) => void;
  onOpenItem: (kind: ItemKind, id: string, options?: { keep?: boolean }) => void;
  onOpenAssignmentSmart: (assignment: StudentAssignment, options?: { keep?: boolean }) => void;
  onOpenInSplit: (kind: ItemKind, id: string) => void;
  onRetryHomeworks: () => void;
  onRetryNotes: () => void;
  onRetryAssignments: () => void;
  onOpenGuide: () => void;
}
type ContinueTarget =
  | {
      kind: 'assignment';
      item: StudentAssignment;
      title: string;
      href: string;
      meta: { label: string; tone: 'neutral' | 'accent' | 'warn' | 'success' } | null;
    }
  | {
      kind: 'homework';
      item: Homework;
      title: string;
      href: string;
      meta: { label: string; tone: 'neutral' | 'accent' | 'warn' | 'success' } | null;
    }
  | {
      kind: 'note';
      item: Note;
      title: string;
      href: string;
      meta: { label: string; tone: 'neutral' | 'accent' | 'warn' | 'success' } | null;
    };

function assignmentContinueMeta(
  assignment: StudentAssignment,
  isNext: boolean,
): ContinueTarget['meta'] {
  if (assignment.draftUpdatedAt) {
    return { label: 'Есть черновик', tone: 'accent' };
  }
  const status = assignmentStatusMeta(assignment.status, false);
  if (status.label === 'Черновик') {
    return { label: 'Есть черновик', tone: status.tone };
  }
  if (status.label === 'Доработать') {
    return { label: 'На доработку', tone: status.tone };
  }
  if (status.label === 'На проверке') {
    return status;
  }
  if (isNext && assignment.status === 'todo') {
    return { label: 'Следующее задание', tone: status.tone };
  }
  return null;
}

function assignmentContinueHref(assignment: StudentAssignment): string {
  if (
    assignment.lastSubmissionId &&
    (assignment.status === 'submitted' ||
      assignment.status === 'in_review' ||
      assignment.status === 'reviewed' ||
      assignment.status === 'needs_revision' ||
      assignment.status === 'revision')
  ) {
    return `/submission/${encodeURIComponent(assignment.lastSubmissionId)}`;
  }
  return `/assignment/${encodeURIComponent(assignment.id)}`;
}

export function WorkbenchSidebar({
  route,
  activeKey,
  splitKey,
  isSplitActive,
  isDesktopSplitAllowed,
  isMobileDrawerMode,
  mobileDrawerOpen,
  isDesktopSidebarHidden,
  drawerCloseBtnRef,
  openSidebarBtnRef,
  user,
  authChecked,
  unreadNotifications,
  unreadMessages,
  loggingOut,
  completedLessonIds,
  draftIds,
  homeworksState,
  notesState,
  assignmentsState,
  onCloseMobileDrawer,
  onCollapseSidebar,
  onUnreadChange,
  onLogout,
  onNavigate,
  onOpenItem,
  onOpenAssignmentSmart,
  onOpenInSplit,
  onRetryHomeworks,
  onRetryNotes,
  onRetryAssignments,
  onOpenGuide,
}: WorkbenchSidebarProps) {
  const [sidebarQuery, setSidebarQuery] = useState('');
  const [assignmentsOpen, setAssignmentsOpen] = useState(
    () => route.view === 'assignment' || route.view === 'submission',
  );
  const [homeworksOpen, setHomeworksOpen] = useState(
    () => route.view === 'homework',
  );
  const [notesOpen, setNotesOpen] = useState(
    () => route.view === 'note',
  );
  const [quickNavOpen, setQuickNavOpen] = useState(() =>
    ['courses', 'mastery', 'messages', 'boards', 'board'].includes(route.view),
  );
  const [profileOpen, setProfileOpen] = useState(false);
  const [accentId, setAccentId] = useState(() => readAccentId());
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => readThemeMode());
  const [folderOverrides, setFolderOverrides] = useState<Record<string, boolean>>({});
  const sidebarSearchRef = useRef<HTMLInputElement | null>(null);
  const userTouchedGradeRef = useRef(false);
  const userPickedAllRef = useRef(false);
  const lastSyncedNoteIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (route.view === 'assignment' || route.view === 'submission') {
      setAssignmentsOpen(true);
    } else if (route.view === 'homework') {
      setHomeworksOpen(true);
    } else if (route.view === 'note') {
      setNotesOpen(true);
    }
  }, [route.view]);

  const normalizedSidebarQuery = sidebarQuery.trim().toLowerCase();
  const studentGradeNum = useMemo(() => parseStudentGrade(user?.grade), [user?.grade]);

  const availableGrades = useMemo(
    () => collectGradeStats(notesState.items),
    [notesState.items],
  );
  const availableGradeNumbers = useMemo(
    () => availableGrades.map((item) => item.grade),
    [availableGrades],
  );

  const currentOpenNote = useMemo(() => {
    if (route.view !== 'note') return null;
    return notesState.items.find((item) => item.id === route.id) ?? null;
  }, [route, notesState.items]);

  const [sidebarGrade, setSidebarGrade] = useState<string>(() => {
    const initialGrades = collectGradeStats(notesState.items).map((item) => item.grade);
    const activeLessonGrade =
      route.view === 'note'
        ? noteGrade(
            notesState.items.find((item) => item.id === route.id) ?? { grade: null },
          )
        : null;
    return resolveDefaultGrade(initialGrades, user?.grade, activeLessonGrade);
  });

  // Default sidebar grade to active lesson's grade, else student's grade, else first grade (e.g. 5 класс).
  useEffect(() => {
    if (availableGradeNumbers.length === 0) {
      if (sidebarGrade !== ALL_GRADES) setSidebarGrade(ALL_GRADES);
      return;
    }

    if (!userTouchedGradeRef.current) {
      const preferred = currentOpenNote ? noteGrade(currentOpenNote) : null;
      const nextDefault = resolveDefaultGrade(
        availableGradeNumbers,
        user?.grade,
        preferred,
      );
      if (currentOpenNote) {
        lastSyncedNoteIdRef.current = currentOpenNote.id;
      }
      if (sidebarGrade !== nextDefault) {
        setSidebarGrade(nextDefault);
        setFolderOverrides({});
      }
      return;
    }

    if (
      sidebarGrade !== ALL_GRADES &&
      !availableGradeNumbers.some((grade) => String(grade) === sidebarGrade)
    ) {
      setSidebarGrade(resolveDefaultGrade(availableGradeNumbers, user?.grade));
      setFolderOverrides({});
    }
  }, [availableGradeNumbers, user?.grade, currentOpenNote, sidebarGrade]);

  // Auto-sync sidebar grade when the user opens a lesson from another grade (unless they explicitly picked "Все классы").
  useEffect(() => {
    if (route.view !== 'note' || !currentOpenNote) return;
    if (lastSyncedNoteIdRef.current === currentOpenNote.id) return;
    lastSyncedNoteIdRef.current = currentOpenNote.id;

    if (userPickedAllRef.current || sidebarGrade === ALL_GRADES) return;
    const openedGrade = noteGrade(currentOpenNote);
    if (openedGrade === null || !availableGradeNumbers.includes(openedGrade)) return;
    if (String(openedGrade) !== sidebarGrade) {
      setSidebarGrade(String(openedGrade));
      setFolderOverrides({});
    }
  }, [route, currentOpenNote, sidebarGrade, availableGradeNumbers]);

  const gradeScopedFolders = useMemo(
    () => buildSidebarLessonFolders(notesState.items, sidebarGrade),
    [notesState.items, sidebarGrade],
  );

  const filteredAssignments = useMemo(() => {
    if (!normalizedSidebarQuery) return assignmentsState.items;
    return assignmentsState.items.filter(
      (a) =>
        a.title.toLowerCase().includes(normalizedSidebarQuery) ||
        a.description.toLowerCase().includes(normalizedSidebarQuery) ||
        a.topics.some((t) => t.toLowerCase().includes(normalizedSidebarQuery)),
    );
  }, [assignmentsState.items, normalizedSidebarQuery]);

  const filteredHomeworks = useMemo(() => {
    if (!normalizedSidebarQuery) return homeworksState.items;
    return homeworksState.items.filter(
      (hw) =>
        hw.title.toLowerCase().includes(normalizedSidebarQuery) ||
        hw.description.toLowerCase().includes(normalizedSidebarQuery) ||
        flattenQuestions(hw.questions).some((question) =>
          (question.topic ?? '').toLowerCase().includes(normalizedSidebarQuery),
        ),
    );
  }, [homeworksState.items, normalizedSidebarQuery]);

  const matchesSidebarNote = (note: Note, q: string): boolean => {
    const grade = noteGrade(note);
    const gradeText = grade !== null ? `${grade} класс` : '';
    const cleanedTopic = cleanChapterTitle(note.topic, note.subject);
    return (
      note.title.toLowerCase().includes(q) ||
      note.summary.toLowerCase().includes(q) ||
      note.topic.toLowerCase().includes(q) ||
      cleanedTopic.toLowerCase().includes(q) ||
      noteSubject(note).toLowerCase().includes(q) ||
      gradeText.includes(q)
    );
  };

  const filteredLessonFolders = useMemo(() => {
    if (!normalizedSidebarQuery) return gradeScopedFolders;
    return gradeScopedFolders
      .map((folder) => {
        const folderMatches =
          folder.label.toLowerCase().includes(normalizedSidebarQuery) ||
          folder.fullLabel.toLowerCase().includes(normalizedSidebarQuery);
        if (folderMatches) return folder;
        const matchingItems = folder.items.filter(({ note }) =>
          matchesSidebarNote(note, normalizedSidebarQuery),
        );
        return { ...folder, items: matchingItems };
      })
      .filter((folder) => folder.items.length > 0);
  }, [gradeScopedFolders, normalizedSidebarQuery]);

  const filteredNoteCount = useMemo(
    () => filteredLessonFolders.reduce((sum, folder) => sum + folder.items.length, 0),
    [filteredLessonFolders],
  );

  const continueTarget = useMemo<ContinueTarget | null>(() => {
    const activeAssignment =
      route.view === 'assignment'
        ? assignmentsState.items.find((assignment) => assignment.id === route.id)
        : route.view === 'submission'
          ? assignmentsState.items.find(
              (assignment) => assignment.lastSubmissionId === route.id,
            )
          : null;
    if (activeAssignment) {
      return {
        kind: 'assignment',
        item: activeAssignment,
        title: activeAssignment.title,
        href: assignmentContinueHref(activeAssignment),
        meta: assignmentContinueMeta(activeAssignment, false),
      };
    }

    const activeHomework =
      route.view === 'homework'
        ? homeworksState.items.find((homework) => homework.id === route.id)
        : null;
    if (activeHomework) {
      return {
        kind: 'homework',
        item: activeHomework,
        title: activeHomework.title,
        href: `/homework/${encodeURIComponent(activeHomework.id)}`,
        meta: draftIds.has(activeHomework.id)
          ? { label: 'Есть черновик', tone: 'accent' }
          : null,
      };
    }

    const nextAssignment = assignmentsState.items.find(
      (assignment) =>
        assignment.status !== 'reviewed' || Boolean(assignment.draftUpdatedAt),
    );
    if (nextAssignment) {
      return {
        kind: 'assignment',
        item: nextAssignment,
        title: nextAssignment.title,
        href: assignmentContinueHref(nextAssignment),
        meta: assignmentContinueMeta(nextAssignment, true),
      };
    }

    const firstHomework = homeworksState.items[0];
    if (firstHomework) {
      return {
        kind: 'homework',
        item: firstHomework,
        title: firstHomework.title,
        href: `/homework/${encodeURIComponent(firstHomework.id)}`,
        meta: draftIds.has(firstHomework.id)
          ? { label: 'Есть черновик', tone: 'accent' }
          : null,
      };
    }

    const firstLesson = notesState.items[0];
    if (firstLesson) {
      return {
        kind: 'note',
        item: firstLesson,
        title: firstLesson.title,
        href: `/notes/${encodeURIComponent(firstLesson.id)}`,
        meta: null,
      };
    }

    return null;
  }, [
    assignmentsState.items,
    draftIds,
    homeworksState.items,
    notesState.items,
    route,
  ]);

  const globalSidebarNoteMatches = useMemo(() => {
    if (!normalizedSidebarQuery || sidebarGrade === ALL_GRADES) return 0;
    let count = 0;
    for (const note of notesState.items) {
      if (matchesSidebarNote(note, normalizedSidebarQuery)) count += 1;
    }
    return count;
  }, [notesState.items, normalizedSidebarQuery, sidebarGrade]);

  const folderContainsActiveItem = (folder: SidebarLessonFolder): boolean =>
    folder.items.some(({ note }) => {
      const key = makeItemKey('note', note.id);
      return activeKey === key || (isSplitActive && splitKey === key);
    });

  const hasActiveFolder = useMemo(
    () => filteredLessonFolders.some((folder) => folderContainsActiveItem(folder)),
    [filteredLessonFolders, activeKey, isSplitActive, splitKey],
  );

  const autoCollapseFolders = filteredNoteCount > 25;

  const isFolderExpanded = (folder: SidebarLessonFolder, index: number): boolean => {
    if (normalizedSidebarQuery !== '') return true;
    if (folder.key in folderOverrides) return folderOverrides[folder.key];
    if (!autoCollapseFolders) return true;
    if (folderContainsActiveItem(folder)) return true;
    return !hasActiveFolder && index === 0;
  };

  const toggleFolder = (folder: SidebarLessonFolder, index: number) => {
    const currentlyExpanded = isFolderExpanded(folder, index);
    setFolderOverrides((current) => ({
      ...current,
      [folder.key]: !currentlyExpanded,
    }));
  };

  const handleSelectSidebarGrade = (value: string) => {
    userTouchedGradeRef.current = true;
    userPickedAllRef.current = value === ALL_GRADES;
    setSidebarGrade(value);
    setFolderOverrides({});
  };

  const handleSidebarSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape' && sidebarQuery) {
      event.preventDefault();
      event.stopPropagation();
      setSidebarQuery('');
    }
  };

  const handleNavLinkClick = (to: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    onNavigate(to);
  };

  const handleProfileMenuNavigate = (to: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    setProfileOpen(false);
    handleNavLinkClick(to)(event);
  };

  const handleItemLinkClick =
    (kind: ItemKind, id: string) => (event: MouseEvent<HTMLAnchorElement>) => {
      if (!isPlainLeftClick(event)) return;
      event.preventDefault();
      onOpenItem(kind, id);
    };

  const handleItemLinkDoubleClick =
    (kind: ItemKind, id: string) => (event: MouseEvent<HTMLAnchorElement>) => {
      event.preventDefault();
      onOpenItem(kind, id, { keep: true });
    };

  const handleContinueClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    if (!continueTarget) {
      onNavigate('/');
      return;
    }
    if (continueTarget.kind === 'assignment') {
      onOpenAssignmentSmart(continueTarget.item);
      return;
    }
    onOpenItem(continueTarget.kind, continueTarget.item.id);
  };

  const continueTargetIsActive = continueTarget
    ? continueTarget.kind === 'assignment'
      ? (route.view === 'assignment' && route.id === continueTarget.item.id) ||
        (route.view === 'submission' && route.id === continueTarget.item.lastSubmissionId)
      : continueTarget.kind === 'homework'
        ? route.view === 'homework' && route.id === continueTarget.item.id
        : route.view === 'note' && route.id === continueTarget.item.id
    : false;

  const hasSidebarSearchEmpty =
    normalizedSidebarQuery !== '' &&
    filteredHomeworks.length === 0 &&
    filteredAssignments.length === 0 &&
    filteredNoteCount === 0 &&
    globalSidebarNoteMatches === 0;

  const isStaff = user?.role === 'teacher' || user?.role === 'admin';
  const userSubtitle = user
    ? user.grade
      ? `${ROLE_LABELS[user.role]} · ${user.grade}`
      : ROLE_LABELS[user.role]
    : '';
  const userInitials = useMemo(() => {
    if (!user) return '';
    const parts = user.fullName.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return '';
    const first = parts[0]?.[0] ?? '';
    const last = parts.length > 1 ? parts[parts.length - 1]?.[0] ?? '' : '';
    return `${first}${last}`.toUpperCase();
  }, [user]);

  const quickNavExtraActive =
    route.view === 'courses' ||
    route.view === 'mastery' ||
    route.view === 'messages' ||
    route.view === 'boards' ||
    route.view === 'board';
  const showQuickNavExtras = quickNavOpen || quickNavExtraActive;

  return (
    <aside
      id="wb-sidebar"
      className="wb-sidebar"
      aria-label="Навигация по урокам и заданиям"
      aria-hidden={
        (isMobileDrawerMode && !mobileDrawerOpen) || isDesktopSidebarHidden || undefined
      }
      inert={
        (isMobileDrawerMode && !mobileDrawerOpen) || isDesktopSidebarHidden ? true : undefined
      }
    >
      <div className="wb-sidebar__head">
        <a
          href={user ? '/plan' : '/'}
          className="wordmark wb-sidebar__brand"
          onClick={handleNavLinkClick(user ? '/plan' : '/')}
        >
          <span className="wordmark__mark" aria-hidden="true" />
          <span>RavnoMath</span>
        </a>
        <div className="wb-sidebar__head-actions">
          {authChecked && user ? (
            <NotificationsPopover
              unreadCount={unreadNotifications}
              onUnreadChange={onUnreadChange}
              onNavigate={onNavigate}
            />
          ) : null}
          <button
            ref={drawerCloseBtnRef}
            type="button"
            className="wb-icon-btn"
            aria-label={isMobileDrawerMode ? 'Закрыть меню' : 'Свернуть боковую панель'}
            title={isMobileDrawerMode ? 'Закрыть меню' : 'Свернуть панель'}
            onClick={() => {
              if (isMobileDrawerMode) {
                onCloseMobileDrawer();
                requestAnimationFrame(() => openSidebarBtnRef.current?.focus());
              } else {
                onCollapseSidebar();
              }
            }}
          >
            {isMobileDrawerMode ? (
              <X size={18} aria-hidden="true" />
            ) : (
              <PanelLeftClose size={18} aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      <div className="wb-sidebar__search-wrap">
        <div className="wb-sidebar__search">
          <Search className="wb-sidebar__search-icon" size={16} aria-hidden="true" />
          <input
            ref={sidebarSearchRef}
            type="search"
            name="sidebar-search"
            autoComplete="off"
            className="wb-sidebar__search-input"
            data-has-value={sidebarQuery ? 'true' : undefined}
            placeholder="Поиск по урокам, заданиям и темам"
            aria-label="Поиск по урокам, заданиям и темам"
            title="Ищет по урокам, заданиям, темам и классам"
            value={sidebarQuery}
            onChange={(event) => setSidebarQuery(event.target.value)}
            onKeyDown={handleSidebarSearchKeyDown}
          />
          {sidebarQuery ? (
            <button
              type="button"
              className="wb-sidebar__search-clear"
              aria-label="Очистить поиск"
              title="Очистить поиск"
              onClick={() => {
                setSidebarQuery('');
                sidebarSearchRef.current?.focus();
              }}
            >
              <span className="wb-hit-visual">
                <X size={14} aria-hidden="true" />
              </span>
            </button>
          ) : null}
        </div>
      </div>

      <nav className="wb-sidebar__scroll" aria-label="Учебные материалы">
        {!normalizedSidebarQuery ? (
          <div className="wb-quick-nav">
            {user && continueTarget ? (
              <a
                href={continueTarget.href}
                className="wb-nav-link wb-continue-link"
                data-active={continueTargetIsActive || undefined}
                aria-current={continueTargetIsActive ? 'page' : undefined}
                aria-label={`Продолжить: ${continueTarget.title}`}
                title={continueTarget.title}
                onClick={handleContinueClick}
              >
                {continueTarget.kind === 'note' ? (
                  <BookOpen size={16} className="wb-nav-icon" aria-hidden="true" />
                ) : (
                  <CalendarCheck2 size={16} className="wb-nav-icon" aria-hidden="true" />
                )}
                <span className="wb-continue-link__body">
                  <span className="wb-continue-link__eyebrow">Продолжить</span>
                  <span className="wb-nav-label">{continueTarget.title}</span>
                  {continueTarget.meta ? (
                    <span
                      className={`wb-continue-link__meta wb-continue-link__meta--${continueTarget.meta.tone}`}
                    >
                      {continueTarget.meta.label}
                    </span>
                  ) : null}
                </span>
                <ChevronRight size={16} className="wb-continue-link__arrow" aria-hidden="true" />
              </a>
            ) : (
              <a
                href="/"
                className="wb-nav-link"
                data-active={route.view === 'homeworks' || undefined}
                aria-current={route.view === 'homeworks' ? 'page' : undefined}
                onClick={handleNavLinkClick('/')}
              >
                <ClipboardList size={16} className="wb-nav-icon" aria-hidden="true" />
                <span className="wb-nav-label">Начать с задания</span>
              </a>
            )}

            {user ? (
              <>
                <a
                  href="/"
                  className="wb-nav-link"
                  data-active={route.view === 'homeworks' || undefined}
                  aria-current={route.view === 'homeworks' ? 'page' : undefined}
                  onClick={handleNavLinkClick('/')}
                >
                  <ClipboardList size={16} className="wb-nav-icon" aria-hidden="true" />
                  <span className="wb-nav-label">Задания</span>
                </a>
                <a
                  href="/notes"
                  className="wb-nav-link"
                  data-active={route.view === 'notes' || route.view === 'note' || undefined}
                  aria-current={route.view === 'notes' || route.view === 'note' ? 'page' : undefined}
                  onClick={handleNavLinkClick('/notes')}
                >
                  <BookOpen size={16} className="wb-nav-icon" aria-hidden="true" />
                  <span className="wb-nav-label">Уроки</span>
                </a>
                <button
                  type="button"
                  className="wb-section__toggle"
                  aria-expanded={showQuickNavExtras}
                  aria-label={
                    showQuickNavExtras
                      ? 'Свернуть дополнительные разделы'
                      : 'Показать все разделы'
                  }
                  onClick={() => setQuickNavOpen((open) => !open)}
                >
                  <ChevronDown
                    size={15}
                    className="wb-section__chevron"
                    data-collapsed={!showQuickNavExtras || undefined}
                    aria-hidden="true"
                  />
                  <span className="wb-nav-label">
                    {showQuickNavExtras ? 'Свернуть разделы' : 'Все разделы'}
                  </span>
                </button>
                {showQuickNavExtras ? (
                  <>
                    <a
                      href="/courses"
                      className="wb-nav-link"
                      data-active={route.view === 'courses' || undefined}
                      aria-current={route.view === 'courses' ? 'page' : undefined}
                      onClick={handleNavLinkClick('/courses')}
                    >
                      <GraduationCap size={16} className="wb-nav-icon" aria-hidden="true" />
                      <span className="wb-nav-label">Курсы</span>
                    </a>
                    <a
                      href="/mastery"
                      className="wb-nav-link"
                      data-active={route.view === 'mastery' || undefined}
                      aria-current={route.view === 'mastery' ? 'page' : undefined}
                      onClick={handleNavLinkClick('/mastery')}
                    >
                      <BarChart3 size={16} className="wb-nav-icon" aria-hidden="true" />
                      <span className="wb-nav-label">Прогресс</span>
                    </a>
                    <a
                      href="/messages"
                      className="wb-nav-link"
                      data-active={route.view === 'messages' || undefined}
                      aria-current={route.view === 'messages' ? 'page' : undefined}
                      onClick={handleNavLinkClick('/messages')}
                    >
                      <MessageSquare size={16} className="wb-nav-icon" aria-hidden="true" />
                      <span className="wb-nav-label">Сообщения</span>
                      {unreadMessages > 0 ? (
                        <span
                          className="wb-nav-badge num"
                          aria-label={`Непрочитанных: ${unreadMessages}`}
                        >
                          {unreadMessages > 99 ? '99+' : unreadMessages}
                        </span>
                      ) : null}
                    </a>
                    <a
                      href="/boards"
                      className="wb-nav-link"
                      data-active={route.view === 'boards' || route.view === 'board' || undefined}
                      aria-current={route.view === 'boards' ? 'page' : undefined}
                      onClick={handleNavLinkClick('/boards')}
                    >
                      <PenTool size={16} className="wb-nav-icon" aria-hidden="true" />
                      <span className="wb-nav-label">Доски</span>
                    </a>
                  </>
                ) : null}
              </>
            ) : (
              <a
                href="/notes"
                className="wb-nav-link"
                data-active={route.view === 'notes' || route.view === 'note' || undefined}
                aria-current={route.view === 'notes' || route.view === 'note' ? 'page' : undefined}
                onClick={handleNavLinkClick('/notes')}
              >
                <BookOpen size={16} className="wb-nav-icon" aria-hidden="true" />
                <span className="wb-nav-label">Уроки</span>
              </a>
            )}
          </div>
        ) : null}

        {hasSidebarSearchEmpty ? (
          <div className="wb-sidebar__empty" role="status" aria-live="polite">
            <p className="meta">Ничего не нашлось</p>
            <button
              type="button"
              className="btn btn--quiet wb-sidebar__reset"
              onClick={() => {
                setSidebarQuery('');
                sidebarSearchRef.current?.focus();
              }}
            >
              Сбросить
            </button>
          </div>
        ) : (
          <>
            {/* Assigned Homeworks section (logged-in users) */}
            {user ? (
              <section className="wb-section" aria-label="Мои задания">
                <div className="wb-section__head">
                  <button
                    type="button"
                    className="wb-section__toggle"
                    aria-expanded={assignmentsOpen}
                    onClick={() => setAssignmentsOpen((open) => !open)}
                  >
                    <ChevronDown
                      size={15}
                      className="wb-section__chevron"
                      data-collapsed={!assignmentsOpen || undefined}
                      aria-hidden="true"
                    />
                    <span className="wb-section__title">Мои задания</span>
                    <span className="wb-section__count num">{filteredAssignments.length}</span>
                  </button>
                </div>

                {assignmentsOpen ? (
                  <div className="wb-section__body">
                    {assignmentsState.status === 'loading' ? (
                      <p className="wb-sidebar__hint meta">Загружаем…</p>
                    ) : assignmentsState.status === 'error' ? (
                      <div className="wb-sidebar__hint">
                        <span className="meta">Не загрузилось</span>
                        <button
                          type="button"
                          className="wb-inline-retry"
                          onClick={onRetryAssignments}
                        >
                          Повторить
                        </button>
                      </div>
                    ) : filteredAssignments.length === 0 ? (
                      <p className="wb-sidebar__hint meta">
                        {normalizedSidebarQuery ? 'Нет совпадений' : 'Нет назначенных работ'}
                      </p>
                    ) : (
                      <ul className="wb-nav-list">
                        {filteredAssignments.map((asgn) => {
                          const asgnKey = makeItemKey('assignment', asgn.id);
                          const subKey = asgn.lastSubmissionId
                            ? makeItemKey('submission', asgn.lastSubmissionId)
                            : null;
                          const isActive =
                            activeKey === asgnKey || (subKey !== null && activeKey === subKey);
                          const isInSplit =
                            isSplitActive &&
                            (splitKey === asgnKey || (subKey !== null && splitKey === subKey));
                          const pill = assignmentStatusMeta(
                            asgn.status,
                            Boolean(asgn.draftUpdatedAt),
                          );
                          const shortDue = formatShortDue(asgn.dueAt);
                          const href =
                            asgn.lastSubmissionId &&
                            (asgn.status === 'submitted' ||
                              asgn.status === 'in_review' ||
                              asgn.status === 'reviewed' ||
                              asgn.status === 'needs_revision' ||
                              asgn.status === 'revision')
                              ? `/submission/${encodeURIComponent(asgn.lastSubmissionId)}`
                              : `/assignment/${encodeURIComponent(asgn.id)}`;

                          return (
                            <li
                              key={asgn.id}
                              className="wb-nav-item"
                              data-active={isActive || undefined}
                              data-in-split={isInSplit || undefined}
                            >
                              <a
                                href={href}
                                className="wb-nav-link wb-nav-link--assignment"
                                aria-current={isActive ? 'page' : undefined}
                                title={asgn.title}
                                onClick={(event) => {
                                  if (!isPlainLeftClick(event)) return;
                                  event.preventDefault();
                                  onOpenAssignmentSmart(asgn);
                                }}
                                onDoubleClick={(event) => {
                                  event.preventDefault();
                                  onOpenAssignmentSmart(asgn, { keep: true });
                                }}
                              >
                                <span className="wb-asgn-row__top">
                                  <ClipboardList
                                    size={15}
                                    className="wb-nav-icon"
                                    aria-hidden="true"
                                  />
                                  <span className="wb-nav-label">{asgn.title}</span>
                                </span>
                                <span className="wb-asgn-row__meta">
                                  <span className={`wb-mini-pill wb-mini-pill--${pill.tone}`}>
                                    {pill.label}
                                  </span>
                                  {shortDue ? (
                                    <span className="wb-asgn-row__due num">до {shortDue}</span>
                                  ) : null}
                                </span>
                              </a>
                              {isDesktopSplitAllowed ? (
                                <button
                                  type="button"
                                  className="wb-nav-split-btn"
                                  data-active={isInSplit || undefined}
                                  aria-pressed={isInSplit}
                                  aria-label={
                                    isInSplit
                                      ? `Открыто рядом, в правой панели: «${asgn.title}»`
                                      : `Открыть «${asgn.title}» рядом, в правой панели`
                                  }
                                  title={
                                    isInSplit
                                      ? 'Открыто рядом, в правой панели'
                                      : 'Открыть рядом, в правой панели'
                                  }
                                  onClick={() => onOpenInSplit('assignment', asgn.id)}
                                >
                                  <span className="wb-hit-visual">
                                    <Columns2 size={15} aria-hidden="true" />
                                  </span>
                                </button>
                              ) : null}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                ) : null}
              </section>
            ) : null}

            {/* Lessons section with topic folders */}
            <section className="wb-section" aria-label="Уроки">
              <div className="wb-section__head">
                <button
                  type="button"
                  className="wb-section__toggle"
                  aria-expanded={notesOpen}
                  onClick={() => setNotesOpen((open) => !open)}
                >
                  <ChevronDown
                    size={15}
                    className="wb-section__chevron"
                    data-collapsed={!notesOpen || undefined}
                    aria-hidden="true"
                  />
                  <span className="wb-section__title">Уроки</span>
                  <span className="wb-section__count num">{filteredNoteCount}</span>
                </button>
                <a
                  href="/notes"
                  className="wb-section__all"
                  aria-current={route.view === 'notes' ? 'page' : undefined}
                  onClick={handleNavLinkClick('/notes')}
                >
                  Все
                </a>
              </div>

              {notesOpen ? (
                <div className="wb-section__body">
                  {notesState.status === 'loading' ? (
                    <p className="wb-sidebar__hint meta">Загружаем…</p>
                  ) : notesState.status === 'error' ? (
                    <div className="wb-sidebar__hint">
                      <span className="meta">Не загрузилось</span>
                      <button
                        type="button"
                        className="wb-inline-retry"
                        onClick={onRetryNotes}
                      >
                        Повторить
                      </button>
                    </div>
                  ) : (
                    <>
                      {availableGrades.length > 0 ? (
                        <div className="wb-grade-filter" role="group" aria-label="Класс">
                          <div className="wb-grade-pills">
                            {availableGrades.map(({ grade }) => {
                              const isActive = sidebarGrade === String(grade);
                              const isStudent = studentGradeNum === grade;
                              return (
                                <button
                                  key={grade}
                                  type="button"
                                  className={`wb-grade-pill num${isActive ? ' wb-grade-pill--active' : ''}${isStudent ? ' wb-grade-pill--student' : ''}`}
                                  aria-pressed={isActive}
                                  aria-label={
                                    isStudent ? `${grade} класс, ваш класс` : `${grade} класс`
                                  }
                                  title={isStudent ? `${grade} класс — ваш класс` : `${grade} класс`}
                                  onClick={() => handleSelectSidebarGrade(String(grade))}
                                >
                                  <span>{grade} кл</span>
                                  {isStudent ? (
                                    <span className="wb-grade-pill__dot" aria-hidden="true" />
                                  ) : null}
                                </button>
                              );
                            })}
                            <button
                              type="button"
                              className={`wb-grade-pill wb-grade-pill--all${sidebarGrade === ALL_GRADES ? ' wb-grade-pill--active' : ''}`}
                              aria-pressed={sidebarGrade === ALL_GRADES}
                              aria-label="Все классы"
                              title="Все классы"
                              onClick={() => handleSelectSidebarGrade(ALL_GRADES)}
                            >
                              Все
                            </button>
                          </div>
                        </div>
                      ) : null}

                      {filteredLessonFolders.length === 0 ? (
                        <div className="wb-sidebar__hint wb-sidebar__hint--stack">
                          <p className="meta">
                            {normalizedSidebarQuery || sidebarGrade !== ALL_GRADES
                              ? 'Нет совпадений'
                              : 'Пока нет уроков'}
                          </p>
                          {normalizedSidebarQuery &&
                          sidebarGrade !== ALL_GRADES &&
                          globalSidebarNoteMatches > 0 ? (
                            <button
                              type="button"
                              className="wb-inline-retry"
                              onClick={() => handleSelectSidebarGrade(ALL_GRADES)}
                            >
                              Искать во всех классах ({globalSidebarNoteMatches})
                            </button>
                          ) : null}
                        </div>
                      ) : (
                        <div className="wb-topic-tree">
                          {filteredLessonFolders.map((folder, folderIndex) => {
                            const isExpanded = isFolderExpanded(folder, folderIndex);
                            return (
                              <div key={folder.key} className="wb-folder">
                                <button
                                  type="button"
                                  className="wb-folder__toggle"
                                  aria-expanded={isExpanded}
                                  title={
                                    folder.fullLabel !== folder.label
                                      ? folder.fullLabel
                                      : undefined
                                  }
                                  onClick={() => toggleFolder(folder, folderIndex)}
                                >
                                  <ChevronRight
                                    size={14}
                                    className="wb-folder__chevron"
                                    data-expanded={isExpanded || undefined}
                                    aria-hidden="true"
                                  />
                                  <span className="wb-folder__name">{folder.label}</span>
                                  <span className="wb-folder__count num">
                                    {folder.items.length}
                                  </span>
                                </button>

                                {isExpanded ? (
                                  <ul className="wb-nav-list wb-nav-list--nested">
                                    {folder.items.map(({ note, lessonNumber }) => {
                                      const key = makeItemKey('note', note.id);
                                      const isActive = activeKey === key;
                                      const isInSplit = isSplitActive && splitKey === key;
                                      const isDone = Boolean(user && completedLessonIds.has(note.id));
                                      return (
                                        <li
                                          key={note.id}
                                          className="wb-nav-item"
                                          data-active={isActive || undefined}
                                          data-in-split={isInSplit || undefined}
                                        >
                                          <a
                                            href={`/notes/${encodeURIComponent(note.id)}`}
                                            className="wb-nav-link wb-nav-link--nested"
                                            aria-current={isActive ? 'page' : undefined}
                                            title={note.title}
                                            onClick={handleItemLinkClick('note', note.id)}
                                            onDoubleClick={handleItemLinkDoubleClick('note', note.id)}
                                          >
                                            <span
                                              className="wb-lesson-index num"
                                              aria-hidden="true"
                                            >
                                              {lessonNumber}
                                            </span>
                                            <span className="wb-nav-label">{note.title}</span>
                                            {isDone ? (
                                              <span
                                                className="wb-note-done"
                                                title="Изучено"
                                                aria-label="Изучено"
                                              >
                                                <Check size={12} aria-hidden="true" />
                                              </span>
                                            ) : null}
                                          </a>
                                          {isDesktopSplitAllowed ? (
                                            <button
                                              type="button"
                                              className="wb-nav-split-btn"
                                              data-active={isInSplit || undefined}
                                              aria-pressed={isInSplit}
                                              aria-label={
                                                isInSplit
                                                  ? `Открыто рядом, в правой панели: «${note.title}»`
                                                  : `Открыть «${note.title}» рядом, в правой панели`
                                              }
                                              title={
                                                isInSplit
                                                  ? 'Открыто рядом, в правой панели'
                                                  : 'Открыть рядом, в правой панели'
                                              }
                                              onClick={() => onOpenInSplit('note', note.id)}
                                            >
                                              <span className="wb-hit-visual">
                                                <Columns2 size={15} aria-hidden="true" />
                                              </span>
                                            </button>
                                          ) : null}
                                        </li>
                                      );
                                    })}
                                  </ul>
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </>
                  )}
                </div>
              ) : null}
            </section>

            {/* Public Homeworks section */}
            <section className="wb-section" aria-label="Домашние работы">
              <div className="wb-section__head">
                <button
                  type="button"
                  className="wb-section__toggle"
                  aria-expanded={homeworksOpen}
                  onClick={() => setHomeworksOpen((open) => !open)}
                >
                  <ChevronDown
                    size={15}
                    className="wb-section__chevron"
                    data-collapsed={!homeworksOpen || undefined}
                    aria-hidden="true"
                  />
                  <span className="wb-section__title">
                    {user ? 'Общие работы' : 'Домашние работы'}
                  </span>
                  <span className="wb-section__count num">{filteredHomeworks.length}</span>
                </button>
                <a
                  href="/"
                  className="wb-section__all"
                  aria-current={route.view === 'homeworks' ? 'page' : undefined}
                  onClick={handleNavLinkClick('/')}
                >
                  Все
                </a>
              </div>

              {homeworksOpen ? (
                <div className="wb-section__body">
                  {homeworksState.status === 'loading' ? (
                    <p className="wb-sidebar__hint meta">Загружаем…</p>
                  ) : homeworksState.status === 'error' ? (
                    <div className="wb-sidebar__hint">
                      <span className="meta">Не загрузилось</span>
                      <button
                        type="button"
                        className="wb-inline-retry"
                        onClick={onRetryHomeworks}
                      >
                        Повторить
                      </button>
                    </div>
                  ) : filteredHomeworks.length === 0 ? (
                    <p className="wb-sidebar__hint meta">
                      {normalizedSidebarQuery ? 'Нет совпадений' : 'Пока нет работ'}
                    </p>
                  ) : (
                    <ul className="wb-nav-list">
                      {filteredHomeworks.map((hw) => {
                        const key = makeItemKey('homework', hw.id);
                        const isActive = activeKey === key;
                        const isInSplit = isSplitActive && splitKey === key;
                        const hasDraft = draftIds.has(hw.id);
                        return (
                          <li
                            key={hw.id}
                            className="wb-nav-item"
                            data-active={isActive || undefined}
                            data-in-split={isInSplit || undefined}
                          >
                            <a
                              href={`/homework/${encodeURIComponent(hw.id)}`}
                              className="wb-nav-link"
                              aria-current={isActive ? 'page' : undefined}
                              title={hw.title}
                              onClick={handleItemLinkClick('homework', hw.id)}
                              onDoubleClick={handleItemLinkDoubleClick('homework', hw.id)}
                            >
                              <ClipboardList
                                size={16}
                                className="wb-nav-icon"
                                aria-hidden="true"
                              />
                              <span className="wb-nav-label">{hw.title}</span>
                              {hasDraft ? (
                                <span
                                  className="wb-draft-dot"
                                  title="Есть сохранённый черновик"
                                  aria-label="Есть черновик"
                                />
                              ) : null}
                            </a>
                            {isDesktopSplitAllowed ? (
                              <button
                                type="button"
                                className="wb-nav-split-btn"
                                data-active={isInSplit || undefined}
                                aria-pressed={isInSplit}
                                aria-label={
                                  isInSplit
                                    ? `Открыто рядом, в правой панели: «${hw.title}»`
                                    : `Открыть «${hw.title}» рядом, в правой панели`
                                }
                                title={
                                  isInSplit
                                    ? 'Открыто рядом, в правой панели'
                                    : 'Открыть рядом, в правой панели'
                                }
                                onClick={() => onOpenInSplit('homework', hw.id)}
                              >
                                <span className="wb-hit-visual">
                                  <Columns2 size={15} aria-hidden="true" />
                                </span>
                              </button>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              ) : null}
            </section>
          </>
        )}
      </nav>

      {authChecked ? (
        <div className="wb-sidebar__foot">
          {user ? (
            <Popover.Root open={profileOpen} onOpenChange={setProfileOpen}>
              <Popover.Trigger
                type="button"
                className="wb-profile-trigger"
                data-active={route.view === 'profile' || undefined}
                aria-label={`Аккаунт и настройки: ${user.fullName}`}
              >
                <span className="wb-avatar" aria-hidden="true">
                  {userInitials}
                </span>
                <span className="wb-profile-trigger__meta">
                  <span className="wb-profile-trigger__name">{user.fullName}</span>
                  <span className="wb-profile-trigger__role">{userSubtitle}</span>
                </span>
                <ChevronUp
                  size={15}
                  className="wb-profile-trigger__chevron"
                  aria-hidden="true"
                />
              </Popover.Trigger>

              <Popover.Portal>
                <Popover.Positioner
                  side="top"
                  align="start"
                  sideOffset={6}
                  collisionPadding={10}
                  className="wb-profile-positioner"
                >
                  <Popover.Popup className="wb-profile-popup">
                    <Popover.Title className="sr-only">Аккаунт и настройки</Popover.Title>
                    <div className="wb-profile-card">
                      <span className="wb-avatar wb-avatar--lg" aria-hidden="true">
                        {userInitials}
                      </span>
                      <span className="wb-profile-card__meta">
                        <span className="wb-profile-card__name">{user.fullName}</span>
                        <span className="wb-profile-card__role">{userSubtitle}</span>
                      </span>
                    </div>

                    <div className="wb-profile-menu">
                      <a
                        href="/profile"
                        className="wb-profile-menu__item"
                        data-active={route.view === 'profile' || undefined}
                        aria-current={route.view === 'profile' ? 'page' : undefined}
                        onClick={handleProfileMenuNavigate('/profile')}
                      >
                        <Settings size={16} aria-hidden="true" />
                        <span>Профиль и настройки</span>
                        {route.view === 'profile' ? (
                          <Check
                            size={15}
                            className="wb-profile-menu__mark"
                            aria-hidden="true"
                          />
                        ) : null}
                      </a>
                      {isStaff ? (
                        <a
                          href="/teacher"
                          className="wb-profile-menu__item"
                          onClick={handleProfileMenuNavigate('/teacher')}
                        >
                          <GraduationCap size={16} aria-hidden="true" />
                          <span>Кабинет преподавателя</span>
                        </a>
                      ) : null}
                      <a
                        href="/messages"
                        className="wb-profile-menu__item"
                        data-active={route.view === 'messages' || undefined}
                        aria-current={route.view === 'messages' ? 'page' : undefined}
                        onClick={handleProfileMenuNavigate('/messages')}
                      >
                        <MessageSquare size={16} aria-hidden="true" />
                        <span>Сообщения</span>
                        {unreadMessages > 0 ? (
                          <span
                            className="wb-profile-menu__badge num"
                            aria-label={`Непрочитанных: ${unreadMessages}`}
                          >
                            {unreadMessages > 99 ? '99+' : unreadMessages}
                          </span>
                        ) : null}
                      </a>
                      <button
                        type="button"
                        className="wb-profile-menu__item"
                        title="Открыть подсказки и гид по интерфейсу"
                        onClick={() => {
                          setProfileOpen(false);
                          onOpenGuide();
                        }}
                      >
                        <Compass size={16} aria-hidden="true" />
                        <span>Гид по интерфейсу</span>
                      </button>
                    </div>

                    <div className="wb-profile-accent">
                      <span className="wb-profile-accent__label">Цвет акцента</span>
                      <div
                        className="wb-profile-accent__row"
                        role="radiogroup"
                        aria-label="Цвет акцента сайта"
                      >
                        {ACCENT_PRESETS.map((preset) => (
                          <button
                            key={preset.id}
                            type="button"
                            role="radio"
                            aria-checked={accentId === preset.id}
                            aria-label={preset.label}
                            title={preset.label}
                            className="wb-accent-swatch"
                            style={{ '--swatch': preset.accent } as CSSProperties}
                            onClick={() => setAccentId(applyAccent(preset.id))}
                          >
                            <span className="wb-accent-swatch__dot" aria-hidden="true">
                              {accentId === preset.id ? <Check size={13} aria-hidden="true" /> : null}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="wb-profile-theme">
                      <span className="wb-profile-accent__label">Тема</span>
                      <div className="wb-theme-switch" role="radiogroup" aria-label="Тема оформления">
                        {THEME_OPTIONS.map((option) => {
                          const Icon = option.icon;
                          return (
                            <button
                              key={option.id}
                              type="button"
                              role="radio"
                              aria-checked={themeMode === option.id}
                              aria-label={option.label}
                              title={option.label}
                              className="wb-theme-option"
                              onClick={() => {
                                applyThemeMode(option.id);
                                setThemeMode(option.id);
                              }}
                            >
                              <Icon size={17} aria-hidden="true" />
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="wb-profile-menu wb-profile-menu--foot">
                      <button
                        type="button"
                        className="wb-profile-menu__item"
                        disabled={loggingOut}
                        onClick={() => {
                          setProfileOpen(false);
                          void onLogout();
                        }}
                      >
                        <LogOut size={16} aria-hidden="true" />
                        <span>{loggingOut ? 'Выходим…' : 'Выйти из аккаунта'}</span>
                      </button>
                    </div>
                  </Popover.Popup>
                </Popover.Positioner>
              </Popover.Portal>
            </Popover.Root>
          ) : (
            <a
              href="/login"
              className="wb-sidebar__login"
              onClick={handleNavLinkClick('/login')}
            >
              <LogIn size={16} aria-hidden="true" />
              <span>Войти в личный кабинет</span>
            </a>
          )}
        </div>
      ) : null}
    </aside>
  );
}
