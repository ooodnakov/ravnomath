import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, RefObject } from 'react';
import {
  BarChart3,
  CalendarCheck2,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Columns2,
  FileText,
  GraduationCap,
  LogIn,
  LogOut,
  PanelLeftClose,
  Search,
  UserRound,
  X,
} from 'lucide-react';
import { isPlainLeftClick } from '../navigation';
import { flattenQuestions } from '../questions';
import { formatGradeLabel, groupNotesByTopic, parseStudentGrade } from '../notes/NotesApp';
import type { StudentRoute } from '../navigation';
import type { NoteTopicGroup } from '../notes/NotesApp';
import { NotificationsPopover } from '../platform/NotificationsPopover';
import { assignmentStatusMeta } from '../platform/StudyPlanView';
import type { PlatformUser, StudentAssignment } from '../platform/studentTypes';
import type { Homework, Note } from '../types';
import {
  ROLE_LABELS,
  formatShortDue,
  makeItemKey,
} from './workbenchState';
import type { ActiveKey, ItemKey, ItemKind, ResourceState } from './workbenchState';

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
  onOpenItem: (kind: ItemKind, id: string) => void;
  onOpenAssignmentSmart: (assignment: StudentAssignment) => void;
  onOpenInSplit: (kind: ItemKind, id: string) => void;
  onRetryHomeworks: () => void;
  onRetryNotes: () => void;
  onRetryAssignments: () => void;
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
  loggingOut,
  completedLessonIds,
  draftIds,
  homeworksState,
  notesState,
  assignmentsState,
  allNoteGroups,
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
}: WorkbenchSidebarProps) {
  const [sidebarQuery, setSidebarQuery] = useState('');
  const [sidebarGrade, setSidebarGrade] = useState<string>('all');
  const [assignmentsOpen, setAssignmentsOpen] = useState(true);
  const [homeworksOpen, setHomeworksOpen] = useState(true);
  const [notesOpen, setNotesOpen] = useState(true);
  const [topicOverrides, setTopicOverrides] = useState<Record<string, boolean>>({});
  const sidebarSearchRef = useRef<HTMLInputElement | null>(null);
  const userTouchedGradeRef = useRef(false);

  const normalizedSidebarQuery = sidebarQuery.trim().toLowerCase();
  const studentGradeNum = useMemo(() => parseStudentGrade(user?.grade), [user?.grade]);

  const availableGrades = useMemo(() => {
    const counts = new Map<number, number>();
    for (const note of notesState.items) {
      if (typeof note.grade === 'number' && note.grade >= 5 && note.grade <= 11) {
        counts.set(note.grade, (counts.get(note.grade) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([grade, count]) => ({ grade, count }))
      .sort((a, b) => a.grade - b.grade);
  }, [notesState.items]);

  useEffect(() => {
    if (
      sidebarGrade !== 'all' &&
      !availableGrades.some((item) => String(item.grade) === sidebarGrade)
    ) {
      setSidebarGrade('all');
    }
  }, [sidebarGrade, availableGrades]);

  // Default sidebar grade filter to student's grade in multi-grade catalogs (unless opening a lesson from another grade)
  useEffect(() => {
    if (userTouchedGradeRef.current) return;
    if (studentGradeNum === null || availableGrades.length <= 1) return;
    if (!availableGrades.some((item) => item.grade === studentGradeNum)) return;
    if (route.view === 'note') {
      const current = notesState.items.find((n) => n.id === route.id);
      if (current && current.grade !== studentGradeNum) return;
    }
    setSidebarGrade(String(studentGradeNum));
    userTouchedGradeRef.current = true;
  }, [studentGradeNum, availableGrades, route, notesState.items]);

  const gradeScopedGroups = useMemo(() => {
    if (sidebarGrade === 'all') return allNoteGroups;
    const target = Number(sidebarGrade);
    const matching = notesState.items.filter((note) => note.grade === target);
    return groupNotesByTopic(matching);
  }, [sidebarGrade, allNoteGroups, notesState.items]);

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

  const filteredNoteGroups = useMemo(() => {
    if (!normalizedSidebarQuery) return gradeScopedGroups;
    return gradeScopedGroups
      .map((group) => {
        const topicMatches = group.topic.toLowerCase().includes(normalizedSidebarQuery);
        if (topicMatches) return group;
        const matchingNotes = group.notes.filter((note) => {
          const gradeText = typeof note.grade === 'number' ? `${note.grade} класс` : '';
          return (
            note.title.toLowerCase().includes(normalizedSidebarQuery) ||
            note.summary.toLowerCase().includes(normalizedSidebarQuery) ||
            (note.subject ?? '').toLowerCase().includes(normalizedSidebarQuery) ||
            gradeText.includes(normalizedSidebarQuery)
          );
        });
        return { ...group, notes: matchingNotes };
      })
      .filter((group) => group.notes.length > 0);
  }, [gradeScopedGroups, normalizedSidebarQuery]);

  const filteredNoteCount = useMemo(
    () => filteredNoteGroups.reduce((sum, group) => sum + group.notes.length, 0),
    [filteredNoteGroups],
  );

  const autoCollapseTopics = filteredNoteCount > 25;

  const isTopicExpanded = (group: NoteTopicGroup): boolean => {
    if (normalizedSidebarQuery !== '') return true;
    if (group.topic in topicOverrides) return topicOverrides[group.topic];
    if (!autoCollapseTopics) return true;
    return group.notes.some((note) => {
      const key = makeItemKey('note', note.id);
      return activeKey === key || (isSplitActive && splitKey === key);
    });
  };

  const toggleTopicFolder = (group: NoteTopicGroup) => {
    const currentlyExpanded = isTopicExpanded(group);
    setTopicOverrides((current) => ({
      ...current,
      [group.topic]: !currentlyExpanded,
    }));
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

  const handleItemLinkClick =
    (kind: ItemKind, id: string) => (event: MouseEvent<HTMLAnchorElement>) => {
      if (!isPlainLeftClick(event)) return;
      event.preventDefault();
      onOpenItem(kind, id);
    };

  const hasSidebarSearchEmpty =
    normalizedSidebarQuery !== '' &&
    filteredHomeworks.length === 0 &&
    filteredAssignments.length === 0 &&
    filteredNoteCount === 0;

  const isStaff = user?.role === 'teacher' || user?.role === 'admin';
  const userSubtitle = user
    ? user.grade
      ? `${ROLE_LABELS[user.role]} · ${user.grade}`
      : ROLE_LABELS[user.role]
    : '';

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
          <span>Математика</span>
        </a>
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

      {/* User account strip */}
      {authChecked ? (
        <div className="wb-user-strip">
          {user ? (
            <>
              <div className="wb-user-strip__top">
                <a
                  href="/profile"
                  className="wb-user-strip__meta wb-user-strip__profile-link"
                  data-active={route.view === 'profile' || undefined}
                  aria-current={route.view === 'profile' ? 'page' : undefined}
                  title="Открыть профиль и настройки"
                  onClick={handleNavLinkClick('/profile')}
                >
                  <span className="wb-user-strip__name">{user.fullName}</span>
                  <span className="wb-user-strip__role">{userSubtitle}</span>
                </a>
                <div className="wb-user-strip__controls">
                  <NotificationsPopover
                    unreadCount={unreadNotifications}
                    onUnreadChange={onUnreadChange}
                    onNavigate={onNavigate}
                  />
                  <button
                    type="button"
                    className="wb-icon-btn"
                    aria-label="Выйти из аккаунта"
                    title="Выйти"
                    disabled={loggingOut}
                    onClick={() => void onLogout()}
                  >
                    <LogOut size={16} aria-hidden="true" />
                  </button>
                </div>
              </div>
              {isStaff ? (
                <a
                  href="/teacher"
                  className="wb-user-strip__teacher"
                  onClick={handleNavLinkClick('/teacher')}
                >
                  <GraduationCap size={15} aria-hidden="true" />
                  <span>Кабинет преподавателя</span>
                </a>
              ) : null}
            </>
          ) : (
            <a
              href="/login"
              className="wb-user-strip__login"
              onClick={handleNavLinkClick('/login')}
            >
              <LogIn size={16} aria-hidden="true" />
              <span>Войти в личный кабинет</span>
            </a>
          )}
        </div>
      ) : null}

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
            placeholder="Поиск по урокам и темам"
            aria-label="Поиск по урокам и темам"
            value={sidebarQuery}
            onChange={(event) => setSidebarQuery(event.target.value)}
            onKeyDown={handleSidebarSearchKeyDown}
          />
          {sidebarQuery ? (
            <button
              type="button"
              className="wb-sidebar__search-clear"
              aria-label="Очистить поиск"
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
            {user ? (
              <>
                <a
                  href="/plan"
                  className="wb-nav-link"
                  data-active={route.view === 'plan' || undefined}
                  aria-current={route.view === 'plan' ? 'page' : undefined}
                  onClick={handleNavLinkClick('/plan')}
                >
                  <CalendarCheck2 size={16} className="wb-nav-icon" aria-hidden="true" />
                  <span className="wb-nav-label">Мой план</span>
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
              </>
            ) : null}
            <a
              href="/profile"
              className="wb-nav-link"
              data-active={route.view === 'profile' || undefined}
              aria-current={route.view === 'profile' ? 'page' : undefined}
              onClick={handleNavLinkClick('/profile')}
            >
              <UserRound size={16} className="wb-nav-icon" aria-hidden="true" />
              <span className="wb-nav-label">Профиль</span>
            </a>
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
                                  aria-label={`Открыть «${asgn.title}» рядом`}
                                  title="Открыть рядом"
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
                        <div className="wb-grade-filter">
                          <select
                            className="wb-grade-select"
                            aria-label="Фильтр уроков по классу"
                            value={sidebarGrade}
                            onChange={(event) => {
                              userTouchedGradeRef.current = true;
                              setSidebarGrade(event.target.value);
                              setTopicOverrides({});
                            }}
                          >
                            <option value="all">Все классы ({notesState.items.length})</option>
                            {availableGrades.map(({ grade, count }) => (
                              <option key={grade} value={String(grade)}>
                                {formatGradeLabel(grade)}
                                {studentGradeNum === grade ? ' · ваш' : ''} ({count})
                              </option>
                            ))}
                          </select>
                        </div>
                      ) : null}

                      {filteredNoteGroups.length === 0 ? (
                        <p className="wb-sidebar__hint meta">
                          {normalizedSidebarQuery || sidebarGrade !== 'all'
                            ? 'Нет совпадений'
                            : 'Пока нет уроков'}
                        </p>
                      ) : (
                        <div className="wb-topic-tree">
                          {filteredNoteGroups.map((group) => {
                            const isExpanded = isTopicExpanded(group);
                            return (
                              <div key={group.topic} className="wb-folder">
                                <button
                                  type="button"
                                  className="wb-folder__toggle"
                                  aria-expanded={isExpanded}
                                  onClick={() => toggleTopicFolder(group)}
                                >
                                  <ChevronRight
                                    size={14}
                                    className="wb-folder__chevron"
                                    data-expanded={isExpanded || undefined}
                                    aria-hidden="true"
                                  />
                                  <span className="wb-folder__name">{group.topic}</span>
                                  <span className="wb-folder__count num">{group.notes.length}</span>
                                </button>

                                {isExpanded ? (
                                  <ul className="wb-nav-list wb-nav-list--nested">
                                    {group.notes.map((note) => {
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
                                          >
                                            <FileText
                                              size={15}
                                              className="wb-nav-icon"
                                              aria-hidden="true"
                                            />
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
                                              aria-label={`Открыть «${note.title}» рядом`}
                                              title="Открыть рядом"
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
                                aria-label={`Открыть «${hw.title}» рядом`}
                                title="Открыть рядом"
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
    </aside>
  );
}
