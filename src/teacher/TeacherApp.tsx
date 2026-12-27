import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, MouseEvent as ReactMouseEvent } from 'react';
import { Tabs } from '@base-ui/react/tabs';
import { CircleHelp, RefreshCw, UserRound } from 'lucide-react';
import { ApiError, fetchTeacherHomeworks, fetchTeacherNotes } from '../api';
import { isAbortError } from '../http';
import { AppSelect } from '../components/AppSelect';
import type { AppSelectOption } from '../components/AppSelect';
import { showToast } from '../components/AppToaster';
import { shouldAutoOpenOnboarding } from '../components/onboardingStorage';
import { decodeRouteSegment, isPlainLeftClick, navigate as defaultNavigate } from '../navigation';
import { fetchChatUnread } from '../platform/chatApi';
import { parseChatSearchParams } from '../platform/chat/chatFormat';
import { openWhiteboardForChat } from '../whiteboard/whiteboardApi';
import { flattenQuestions } from '../questions';
import type { AdminHomeworkRow, Note } from '../types';
import { ReviewQueueView } from './ReviewQueueView';
import { TeacherAuthHeader, TeacherLoginView, TeacherStudentOnlyView } from './TeacherAuthGate';
import {
  fetchAuthMe,
  fetchCourses,
  fetchOcrStatus,
  fetchReviewQueue,
  fetchTeacherStudents,
  loginWithPassword,
  logoutSession,
} from './teacherApi';
import type {
  Course,
  OcrDashboardStatus,
  PlatformUser,
  ReviewQueueItem,
  StudentSummary,
  TeacherSubmissionDetail,
} from './teacherTypes';
import './teacher.css';

const HomeworksManager = lazy(() => import('../admin/HomeworksManager').then((m) => ({ default: m.HomeworksManager })));
const NotesManager = lazy(() => import('../admin/NotesManager').then((m) => ({ default: m.NotesManager })));
const DirectChatView = lazy(() => import('../platform/DirectChatView').then((m) => ({ default: m.DirectChatView })));
const CoursesBankView = lazy(() => import('./CoursesBankView').then((m) => ({ default: m.CoursesBankView })));
const OcrMonitorView = lazy(() => import('./OcrMonitorView').then((m) => ({ default: m.OcrMonitorView })));
const SplitReviewWorkbench = lazy(() =>
  import('./SplitReviewWorkbench').then((m) => ({ default: m.SplitReviewWorkbench })),
);
const StudentDetailView = lazy(() => import('./StudentDetailView').then((m) => ({ default: m.StudentDetailView })));
const StudentsView = lazy(() => import('./StudentsView').then((m) => ({ default: m.StudentsView })));
const TeacherDashboardView = lazy(() =>
  import('./TeacherDashboardView').then((m) => ({ default: m.TeacherDashboardView })),
);
const UsersAdminView = lazy(() => import('./UsersAdminView').then((m) => ({ default: m.UsersAdminView })));
const LazyOnboardingGuide = lazy(() =>
  import('../components/OnboardingGuide').then((m) => ({ default: m.OnboardingGuide })),
);
const WhiteboardsCatalog = lazy(() =>
  import('../whiteboard/WhiteboardsCatalog').then((m) => ({ default: m.WhiteboardsCatalog })),
);
const WhiteboardCanvas = lazy(() =>
  import('../whiteboard/WhiteboardCanvas').then((m) => ({ default: m.WhiteboardCanvas })),
);

const SECTION_FALLBACK = (
  <p className="muted teacher-status-note" role="status" aria-live="polite">
    Загружаем раздел…
  </p>
);

type CoreLoadKey = 'queue' | 'students' | 'courses' | 'homeworks' | 'notes' | 'ocr' | 'unread';

type CoreLoadErrors = Partial<Record<CoreLoadKey, string>>;

const CORE_LOAD_ERROR_MESSAGES: Record<CoreLoadKey, string> = {
  queue: 'Не получилось загрузить очередь проверки.',
  students: 'Не получилось загрузить список учеников.',
  courses: 'Не получилось загрузить курсы.',
  homeworks: 'Не получилось загрузить задания.',
  notes: 'Не получилось загрузить уроки.',
  ocr: 'Не получилось загрузить статус OCR.',
  unread: 'Не получилось загрузить число непрочитанных сообщений.',
};

function coreLoadErrorMessage(key: CoreLoadKey, reason: unknown): string {
  const base = CORE_LOAD_ERROR_MESSAGES[key];
  const detail = reason instanceof ApiError ? reason.message.trim() : '';
  if (!detail || detail === base) return base;
  return `${base.slice(0, -1)}: ${detail}`;
}

interface CoreLoadFailureNoticeProps {
  message: string;
  onRetry: () => void;
}

function CoreLoadFailureNotice({ message, onRetry }: CoreLoadFailureNoticeProps) {
  return (
    <div className="notice notice--error teacher-error-box" role="alert">
      <p>{message}</p>
      <button type="button" className="btn btn--secondary" onClick={onRetry}>
        Повторить
      </button>
    </div>
  );
}

export interface TeacherAppProps {
  onNavigate?: (to: string) => void;
}

type TeacherTab =
  | 'overview'
  | 'queue'
  | 'students'
  | 'messages'
  | 'boards'
  | 'homeworks'
  | 'lessons'
  | 'courses'
  | 'invites'
  | 'ocr'
  | 'users';

interface ParsedTeacherRoute {
  tab: TeacherTab;
  submissionId: string | null;
  studentId: string | null;
  boardId: string | null;
}

function parseTeacherPath(pathname: string, isAdmin: boolean): ParsedTeacherRoute {
  const subMatch = /^\/teacher\/submissions\/([^/]+)\/?$/.exec(pathname);
  if (subMatch) {
    return { tab: 'queue', submissionId: decodeRouteSegment(subMatch[1]), studentId: null, boardId: null };
  }

  const studentMatch = /^\/teacher\/students\/([^/]+)\/?$/.exec(pathname);
  if (studentMatch) {
    return { tab: 'students', submissionId: null, studentId: decodeRouteSegment(studentMatch[1]), boardId: null };
  }

  const boardMatch = /^\/teacher\/boards\/([^/]+)\/?$/.exec(pathname);
  if (boardMatch) {
    return { tab: 'boards', submissionId: null, studentId: null, boardId: decodeRouteSegment(boardMatch[1]) };
  }

  if (pathname === '/teacher/overview' || pathname === '/teacher/overview/') {
    return { tab: 'overview', submissionId: null, studentId: null, boardId: null };
  }
  if (pathname === '/teacher/queue' || pathname === '/teacher/queue/') {
    return { tab: 'queue', submissionId: null, studentId: null, boardId: null };
  }
  if (pathname === '/teacher/students' || pathname === '/teacher/students/') {
    return { tab: 'students', submissionId: null, studentId: null, boardId: null };
  }
  if (pathname === '/teacher/messages' || pathname === '/teacher/messages/') {
    return { tab: 'messages', submissionId: null, studentId: null, boardId: null };
  }
  if (pathname === '/teacher/boards' || pathname === '/teacher/boards/') {
    return { tab: 'boards', submissionId: null, studentId: null, boardId: null };
  }
  if (pathname === '/teacher/homeworks' || pathname === '/teacher/homeworks/') {
    return { tab: 'homeworks', submissionId: null, studentId: null, boardId: null };
  }
  if (
    pathname === '/teacher/lessons' ||
    pathname === '/teacher/lessons/' ||
    pathname === '/teacher/notes' ||
    pathname === '/teacher/notes/'
  ) {
    return { tab: 'lessons', submissionId: null, studentId: null, boardId: null };
  }
  if (
    pathname === '/teacher/courses' ||
    pathname === '/teacher/courses/' ||
    pathname === '/teacher/bank' ||
    pathname === '/teacher/bank/'
  ) {
    return { tab: 'courses', submissionId: null, studentId: null, boardId: null };
  }
  if (
    pathname === '/teacher/invites' ||
    pathname === '/teacher/invites/' ||
    pathname === '/teacher/mcp' ||
    pathname === '/teacher/mcp/'
  ) {
    return { tab: 'invites', submissionId: null, studentId: null, boardId: null };
  }
  if (pathname === '/teacher/ocr' || pathname === '/teacher/ocr/') {
    return { tab: 'ocr', submissionId: null, studentId: null, boardId: null };
  }
  if ((pathname === '/teacher/users' || pathname === '/teacher/users/') && isAdmin) {
    return { tab: 'users', submissionId: null, studentId: null, boardId: null };
  }

  return { tab: isAdmin ? 'overview' : 'queue', submissionId: null, studentId: null, boardId: null };
}

export function TeacherApp({ onNavigate }: TeacherAppProps) {
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<PlatformUser | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [signingIn, setSigningIn] = useState(false);
  const authCheckRef = useRef<Promise<{ user: PlatformUser | null }> | null>(null);

  const go = useCallback(
    (to: string) => {
      if (onNavigate) {
        onNavigate(to);
      } else {
        defaultNavigate(to);
      }
    },
    [onNavigate],
  );

  const handleAnchor = useCallback(
    (to: string) => (event: ReactMouseEvent<HTMLAnchorElement>) => {
      if (!isPlainLeftClick(event)) return;
      event.preventDefault();
      go(to);
    },
    [go],
  );

  useEffect(() => {
    let active = true;
    const req = authCheckRef.current ?? fetchAuthMe();
    authCheckRef.current = req;
    void req
      .then((res) => {
        if (!active) return;
        setUser(res.user);
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setAuthError(err instanceof ApiError ? err.message : 'Не получилось проверить сессию.');
      })
      .finally(() => {
        if (authCheckRef.current === req) {
          authCheckRef.current = null;
        }
        if (active) setBooting(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleLogin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleanEmail = email.trim();
    if (!cleanEmail || !password) {
      setAuthError('Укажите email и пароль.');
      return;
    }

    setSigningIn(true);
    setAuthError(null);
    try {
      const res = await loginWithPassword(cleanEmail, password);
      setUser(res.user);
      setPassword('');
    } catch (err) {
      setAuthError(err instanceof ApiError ? err.message : 'Неверный email или пароль.');
    } finally {
      setSigningIn(false);
    }
  };

  const handleLogout = async () => {
    try {
      await logoutSession();
    } catch {
      // clear local state regardless
    }
    setUser(null);
    setAuthError(null);
  };

  if (booting) {
    return (
      <>
        <a className="skip-link" href="#main-content">
          Перейти к содержанию
        </a>
        <TeacherAuthHeader onAnchor={handleAnchor} />
        <main id="main-content" className="wrap page teacher-auth-page">
          <h1 className="sr-only">Кабинет преподавателя</h1>
          <section className="sheet teacher-auth-card" role="status">
            <p className="teacher-auth-status" role="status" aria-live="polite">
              Проверяем доступ к кабинету…
            </p>
          </section>
        </main>
      </>
    );
  }

  if (!user) {
    return (
      <TeacherLoginView
        email={email}
        password={password}
        authError={authError}
        signingIn={signingIn}
        onEmailChange={setEmail}
        onPasswordChange={setPassword}
        onQuickFill={(nextEmail, nextPass) => {
          setEmail(nextEmail);
          setPassword(nextPass);
          setAuthError(null);
        }}
        onSubmit={handleLogin}
        onAnchor={handleAnchor}
      />
    );
  }

  if (user.role === 'student') {
    return <TeacherStudentOnlyView user={user} onAnchor={handleAnchor} onLogout={() => void handleLogout()} />;
  }

  return <TeacherWorkspace user={user} onNavigate={go} onAnchor={handleAnchor} onLogout={() => void handleLogout()} />;
}

interface TeacherWorkspaceProps {
  user: PlatformUser;
  onNavigate: (to: string) => void;
  onAnchor: (to: string) => (event: ReactMouseEvent<HTMLAnchorElement>) => void;
  onLogout: () => void;
}

function TeacherWorkspace({ user, onNavigate, onAnchor, onLogout }: TeacherWorkspaceProps) {
  const isAdmin = user.role === 'admin';

  const [loc, setLoc] = useState(() => ({
    pathname: window.location.pathname,
    search: window.location.search,
  }));

  useEffect(() => {
    const onPop = () =>
      setLoc({
        pathname: window.location.pathname,
        search: window.location.search,
      });
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const route = useMemo(() => parseTeacherPath(loc.pathname, isAdmin), [loc.pathname, isAdmin]);
  const [guideOpen, setGuideOpen] = useState(false);
  const guideAutoCheckedRef = useRef<string | null>(null);

  useEffect(() => {
    if (route.submissionId) return;
    if (guideAutoCheckedRef.current === user.id) return;
    if (!shouldAutoOpenOnboarding('teacher', user.id)) {
      guideAutoCheckedRef.current = user.id;
      return;
    }

    const timer = window.setTimeout(() => {
      guideAutoCheckedRef.current = user.id;
      setGuideOpen(true);
    }, 420);
    return () => window.clearTimeout(timer);
  }, [user.id, route.submissionId]);

  useEffect(() => {
    if (!isAdmin && (loc.pathname === '/teacher/users' || loc.pathname === '/teacher/users/')) {
      window.history.replaceState(null, '', '/teacher');
      setLoc({ pathname: '/teacher', search: '' });
    }
  }, [isAdmin, loc.pathname]);
  const chatSearchParams = useMemo(() => parseChatSearchParams(loc.search), [loc.search]);

  const boardStudentIdFilter = useMemo(() => {
    if (!loc.search) return undefined;
    try {
      const value = new URLSearchParams(loc.search).get('studentId');
      return value && value.trim() ? value.trim() : undefined;
    } catch {
      return undefined;
    }
  }, [loc.search]);

  const [queueItems, setQueueItems] = useState<ReviewQueueItem[]>([]);
  const [students, setStudents] = useState<StudentSummary[]>([]);
  const [courses, setCourses] = useState<Course[]>([]);
  const [homeworks, setHomeworks] = useState<AdminHomeworkRow[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [ocrStatus, setOcrStatus] = useState<OcrDashboardStatus | null>(null);
  const [unreadMessages, setUnreadMessages] = useState(0);
  const [contentReady, setContentReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadErrors, setLoadErrors] = useState<CoreLoadErrors>({});
  const [ocrAccessDenied, setOcrAccessDenied] = useState(false);
  const [dashboardRefreshToken, setDashboardRefreshToken] = useState(0);
  const tabListRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const coreLoadInFlightRef = useRef<Promise<boolean> | null>(null);
  const loadRequestSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const listEl = tabListRef.current;
    if (!listEl) return;
    const scrollActiveTab = () => {
      const activeTab =
        listEl.querySelector<HTMLElement>('[aria-selected="true"]') ??
        listEl.querySelector<HTMLElement>('[data-active]');
      activeTab?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    scrollActiveTab();
    const rafId = window.requestAnimationFrame(scrollActiveTab);
    window.addEventListener('resize', scrollActiveTab);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', scrollActiveTab);
    };
  }, [route.tab, isAdmin]);

  const navigateLocal = useCallback(
    (to: string) => {
      onNavigate(to);
      try {
        const parsed = new URL(to, window.location.origin);
        setLoc({ pathname: parsed.pathname, search: parsed.search });
      } catch {
        setLoc({ pathname: to, search: '' });
      }
    },
    [onNavigate],
  );

  const handleOpenWhiteboardFromChat = useCallback(
    async (target: { peerId?: string; groupId?: string; title?: string }) => {
      try {
        const { board } = await openWhiteboardForChat(target);
        if (board) {
          navigateLocal(`/teacher/boards/${encodeURIComponent(board.id)}`);
          return;
        }
        if (target.peerId) {
          navigateLocal(`/teacher/boards?studentId=${encodeURIComponent(target.peerId)}`);
        } else {
          navigateLocal('/teacher/boards');
        }
      } catch (err) {
        showToast({
          title: err instanceof ApiError ? err.message : 'Не получилось открыть доску.',
          type: 'error',
        });
      }
    },
    [navigateLocal],
  );

  const clearCoreLoadError = useCallback((key: CoreLoadKey) => {
    setLoadErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  const handleOcrStatusUpdated = useCallback(
    (next: OcrDashboardStatus) => {
      setOcrStatus(next);
      setOcrAccessDenied(false);
      clearCoreLoadError('ocr');
    },
    [clearCoreLoadError],
  );

  const handleUnreadChange = useCallback(
    (count: number) => {
      setUnreadMessages(count);
      clearCoreLoadError('unread');
    },
    [clearCoreLoadError],
  );

  const loadCoreData = useCallback(async (force = false) => {
    if (!force && coreLoadInFlightRef.current) {
      return coreLoadInFlightRef.current;
    }
    const requestId = loadRequestSeqRef.current + 1;
    loadRequestSeqRef.current = requestId;
    if (mountedRef.current) {
      setLoading(true);
    }

    let request: Promise<boolean> | null = null;
    request = (async (): Promise<boolean> => {
      try {
        const [queueRes, studentsRes, coursesRes, homeworksRes, notesRes, ocrRes, chatUnreadRes] =
          await Promise.allSettled([
            fetchReviewQueue(),
            fetchTeacherStudents(),
            fetchCourses(),
            fetchTeacherHomeworks(),
            fetchTeacherNotes(),
            fetchOcrStatus(),
            fetchChatUnread(),
          ]);

        if (!mountedRef.current || requestId !== loadRequestSeqRef.current) {
          return false;
        }

        const errorUpdates: Partial<Record<CoreLoadKey, string | null>> = {};
        let allOk = true;
        let ocrAccessDeniedUpdate: boolean | null = null;

        const markSuccess = (key: CoreLoadKey) => {
          errorUpdates[key] = null;
          if (key === 'ocr') ocrAccessDeniedUpdate = false;
        };

        const markFailure = (key: CoreLoadKey, reason: unknown) => {
          if (isAbortError(reason)) {
            allOk = false;
            return;
          }
          if (reason instanceof ApiError && reason.status === 403) {
            errorUpdates[key] = null;
            if (key === 'ocr') ocrAccessDeniedUpdate = true;
            return;
          }
          allOk = false;
          errorUpdates[key] = coreLoadErrorMessage(key, reason);
          if (key === 'ocr') ocrAccessDeniedUpdate = false;
        };

        if (queueRes.status === 'fulfilled') {
          setQueueItems(queueRes.value);
          markSuccess('queue');
        } else {
          markFailure('queue', queueRes.reason);
        }

        if (studentsRes.status === 'fulfilled') {
          setStudents(studentsRes.value);
          markSuccess('students');
        } else {
          markFailure('students', studentsRes.reason);
        }

        if (coursesRes.status === 'fulfilled') {
          setCourses(coursesRes.value);
          markSuccess('courses');
        } else {
          markFailure('courses', coursesRes.reason);
        }

        if (homeworksRes.status === 'fulfilled') {
          setHomeworks(homeworksRes.value.homeworks);
          markSuccess('homeworks');
        } else {
          markFailure('homeworks', homeworksRes.reason);
        }

        if (notesRes.status === 'fulfilled') {
          setNotes(notesRes.value.notes);
          markSuccess('notes');
        } else {
          markFailure('notes', notesRes.reason);
        }

        if (ocrRes.status === 'fulfilled') {
          setOcrStatus(ocrRes.value);
          markSuccess('ocr');
        } else {
          markFailure('ocr', ocrRes.reason);
        }

        if (chatUnreadRes.status === 'fulfilled') {
          setUnreadMessages(chatUnreadRes.value.unreadTotal);
          markSuccess('unread');
        } else {
          markFailure('unread', chatUnreadRes.reason);
        }

        setLoadErrors((prev) => {
          const next = { ...prev };
          for (const key of Object.keys(errorUpdates) as CoreLoadKey[]) {
            const value = errorUpdates[key];
            if (value === null) delete next[key];
            else if (value !== undefined) next[key] = value;
          }
          return next;
        });
        if (ocrAccessDeniedUpdate !== null) {
          setOcrAccessDenied(ocrAccessDeniedUpdate);
        }
        setContentReady(true);
        return allOk;
      } finally {
        if (coreLoadInFlightRef.current === request) {
          coreLoadInFlightRef.current = null;
        }
        if (mountedRef.current && requestId === loadRequestSeqRef.current) {
          setLoading(false);
        }
      }
    })();

    coreLoadInFlightRef.current = request;
    return request;
  }, []);

  useEffect(() => {
    void loadCoreData();
  }, [loadCoreData]);

  useEffect(() => {
    let disposed = false;
    const refreshUnread = () => {
      if (disposed) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      void fetchChatUnread()
        .then((res) => {
          if (!disposed) {
            setUnreadMessages(res.unreadTotal);
            clearCoreLoadError('unread');
          }
        })
        .catch(() => {
          // Ignore transient chat unread polling failures.
        });
    };

    const intervalId = window.setInterval(refreshUnread, 20000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refreshUnread();
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      disposed = true;
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [clearCoreLoadError]);

  const pendingCount = useMemo(
    () => queueItems.filter((item) => item.status === 'submitted' || item.status === 'in_review').length,
    [queueItems],
  );

  const topics = useMemo(() => {
    const set = new Set<string>();
    for (const course of courses) {
      for (const mod of course.modules) {
        const topic = mod.topic.trim();
        if (topic) set.add(topic);
      }
    }
    for (const hw of homeworks) {
      for (const question of flattenQuestions(hw.data.questions)) {
        const topic = question.topic?.trim();
        if (topic) set.add(topic);
      }
    }
    for (const note of notes) {
      const topic = note.topic.trim();
      if (topic) set.add(topic);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'ru'));
  }, [courses, homeworks, notes]);

  const handleRefresh = async () => {
    setDashboardRefreshToken((t) => t + 1);
    const ok = await loadCoreData(true);
    if (ok) {
      showToast({ title: 'Данные обновлены', type: 'success', timeout: 3000 });
    }
  };

  const handleTabChange = (nextTab: TeacherTab) => {
    switch (nextTab) {
      case 'overview':
        navigateLocal(isAdmin ? '/teacher' : '/teacher/overview');
        break;
      case 'queue':
        navigateLocal(isAdmin ? '/teacher/queue' : '/teacher');
        break;
      case 'students':
        navigateLocal('/teacher/students');
        break;
      case 'messages':
        navigateLocal('/teacher/messages');
        break;
      case 'boards':
        navigateLocal('/teacher/boards');
        break;
      case 'homeworks':
        navigateLocal('/teacher/homeworks');
        break;
      case 'lessons':
        navigateLocal('/teacher/lessons');
        break;
      case 'courses':
        navigateLocal('/teacher/courses');
        break;
      case 'invites':
        navigateLocal('/teacher/invites');
        break;
      case 'ocr':
        navigateLocal('/teacher/ocr');
        break;
      case 'users':
        navigateLocal('/teacher/users');
        break;
    }
  };

  const handleSubmissionFinalized = useCallback(
    (updated: TeacherSubmissionDetail) => {
      setQueueItems((prev) =>
        prev.map((item) =>
          item.id === updated.id
            ? {
                ...item,
                status: updated.status,
                manualScore: updated.manualScore,
                maxScore: updated.maxScore,
                reviewedAt: updated.reviewedAt,
              }
            : item,
        ),
      );
      void loadCoreData(true);
    },
    [loadCoreData],
  );

  const handleSubmissionDeleted = useCallback(
    (deletedSubmissionId: string) => {
      setQueueItems((prev) => prev.filter((item) => item.id !== deletedSubmissionId));
      void loadCoreData(true);
    },
    [loadCoreData],
  );

  const handleStudentDeleted = useCallback(
    (deletedStudentId: string) => {
      setStudents((prev) => prev.filter((student) => student.id !== deletedStudentId));
      setQueueItems((prev) => prev.filter((item) => item.studentId !== deletedStudentId));
      void loadCoreData(true);
    },
    [loadCoreData],
  );

  const roleLabel = isAdmin ? 'Администратор' : 'Преподаватель';
  const showRoleInBadge = user.fullName.trim().toLowerCase() !== roleLabel.toLowerCase();
  const pageTitleMap: Record<TeacherTab, string> = {
    overview: isAdmin ? 'Обзор платформы' : 'Обзор преподавателя',
    queue: route.submissionId ? 'Проверка работы' : 'Очередь проверки',
    students: route.studentId ? 'Профиль ученика' : 'Ученики и группы',
    messages: 'Сообщения',
    boards: route.boardId ? 'Интерактивная доска' : 'Интерактивные доски',
    homeworks: 'Задания',
    lessons: 'Уроки',
    courses: 'Курсы и банк задач',
    invites: 'Инвайты и MCP',
    ocr: 'Мониторинг OCR',
    users: 'Пользователи',
  };

  return (
    <>
      <a className="skip-link" href="#teacher-main">
        Перейти к основному содержимому
      </a>

      <header className="app-header">
        <div
          className={`teacher-wrap app-header__inner teacher-header-inner${route.submissionId ? ' teacher-wrap--review' : ''}`}
        >
          <a className="wordmark" href="/teacher" onClick={onAnchor('/teacher')}>
            <span className="wordmark__mark" aria-hidden="true" />
            <span>RavnoMath</span>
            <span className="teacher-wordmark-sep" aria-hidden="true">
              ·
            </span>
            <span className="teacher-wordmark-sub">{roleLabel}</span>
          </a>

          <nav className="app-header__nav teacher-header-actions" aria-label="Действия">
            <a
              href="/profile"
              className="teacher-user-badge"
              style={{ textDecoration: 'none' }}
              title="Открыть профиль и настройки"
              aria-label="Открыть профиль и настройки"
              onClick={onAnchor('/profile')}
            >
              <UserRound size={17} className="teacher-user-badge__icon" aria-hidden="true" />
              <span className="teacher-user-badge__name">{user.fullName}</span>
              {showRoleInBadge ? <span className="teacher-user-badge__role meta">{roleLabel}</span> : null}
            </a>
            <button
              type="button"
              className="icon-btn"
              aria-label="Гид по кабинету"
              title="Гид по кабинету"
              onClick={() => setGuideOpen(true)}
            >
              <CircleHelp size={18} aria-hidden="true" />
            </button>
            <a className="btn btn--quiet" href="/" onClick={onAnchor('/')}>
              На сайт
            </a>
            <button className="btn btn--quiet" type="button" onClick={onLogout}>
              Выйти
            </button>
          </nav>
        </div>
      </header>

      <main
        id="teacher-main"
        className={`teacher-wrap teacher-page page-enter${route.submissionId ? ' teacher-wrap--review' : ''}`}
      >
        <h1 className="sr-only">Кабинет — {pageTitleMap[route.tab]}</h1>
        <Tabs.Root
          value={route.tab}
          onValueChange={(val) => handleTabChange(val as TeacherTab)}
          className="teacher-tabs"
        >
          <div className="teacher-tabbar">
            <div className="teacher-mobile-nav">
              <label className="sr-only" htmlFor="teacher-mobile-section">
                Раздел кабинета
              </label>
              <AppSelect
                id="teacher-mobile-section"
                className="teacher-select"
                ariaLabel="Раздел кабинета"
                value={route.tab}
                onValueChange={(nextValue) => handleTabChange(nextValue as TeacherTab)}
                options={
                  [
                    { value: 'overview', label: 'Обзор' },
                    {
                      value: 'queue',
                      label: pendingCount > 0 ? `Проверка (${pendingCount})` : 'Проверка',
                    },
                    { value: 'students', label: 'Ученики' },
                    {
                      value: 'messages',
                      label: unreadMessages > 0 ? `Сообщения (${unreadMessages})` : 'Сообщения',
                    },
                    { value: 'boards', label: 'Доски' },
                    { value: 'homeworks', label: 'Задания' },
                    { value: 'lessons', label: 'Уроки' },
                    { value: 'courses', label: 'Курсы и банк' },
                    { value: 'invites', label: 'Инвайты и MCP' },
                    {
                      value: 'ocr',
                      label:
                        ocrStatus && ocrStatus.onlineWorkersCount > 0 ? `OCR (${ocrStatus.onlineWorkersCount})` : 'OCR',
                    },
                    ...(isAdmin ? [{ value: 'users', label: 'Пользователи' }] : []),
                  ] satisfies AppSelectOption[]
                }
              />
            </div>

            <Tabs.List ref={tabListRef} className="teacher-tablist" aria-label="Разделы кабинета преподавателя">
              <Tabs.Tab className="teacher-tab" value="overview">
                <span>Обзор</span>
              </Tabs.Tab>
              <Tabs.Tab className="teacher-tab" value="queue">
                <span>Проверка</span>
                {pendingCount > 0 ? <span className="teacher-tab__badge num">{pendingCount}</span> : null}
              </Tabs.Tab>
              <Tabs.Tab className="teacher-tab" value="students">
                <span>Ученики</span>
              </Tabs.Tab>
              <Tabs.Tab className="teacher-tab" value="messages">
                <span>Сообщения</span>
                {unreadMessages > 0 ? (
                  <span className="teacher-tab__badge num">{unreadMessages > 99 ? '99+' : unreadMessages}</span>
                ) : null}
              </Tabs.Tab>
              <Tabs.Tab className="teacher-tab" value="boards">
                <span>Доски</span>
              </Tabs.Tab>
              <Tabs.Tab className="teacher-tab" value="homeworks">
                <span>Задания</span>
              </Tabs.Tab>
              <Tabs.Tab className="teacher-tab" value="lessons">
                <span>Уроки</span>
              </Tabs.Tab>
              <Tabs.Tab className="teacher-tab" value="courses">
                <span>Курсы и банк</span>
              </Tabs.Tab>
              <Tabs.Tab className="teacher-tab" value="invites">
                <span>Инвайты и MCP</span>
              </Tabs.Tab>
              <Tabs.Tab className="teacher-tab" value="ocr">
                <span>OCR</span>
                {ocrStatus ? (
                  ocrStatus.onlineWorkersCount > 0 ? (
                    <span className="teacher-tab__badge num" title={`Воркеров онлайн: ${ocrStatus.onlineWorkersCount}`}>
                      {ocrStatus.onlineWorkersCount}
                    </span>
                  ) : (
                    <span className="teacher-tab__dot teacher-tab__dot--off" aria-label="Воркеры офлайн" />
                  )
                ) : null}
              </Tabs.Tab>
              {isAdmin ? (
                <Tabs.Tab className="teacher-tab" value="users">
                  <span>Пользователи</span>
                </Tabs.Tab>
              ) : null}
              <Tabs.Indicator className="teacher-tabindicator" />
            </Tabs.List>

            <button
              className="btn btn--secondary teacher-refresh"
              type="button"
              disabled={loading}
              aria-label="Обновить данные"
              onClick={() => void handleRefresh()}
            >
              <RefreshCw size={16} aria-hidden="true" />
              <span className="teacher-refresh__label">Обновить</span>
            </button>
          </div>

          <Tabs.Panel className="teacher-panel" value="overview">
            <Suspense fallback={SECTION_FALLBACK}>
              <TeacherDashboardView
                isAdmin={isAdmin}
                refreshToken={dashboardRefreshToken}
                onOpenQueue={() => navigateLocal(isAdmin ? '/teacher/queue' : '/teacher')}
                onOpenMessages={(peerId) =>
                  navigateLocal(peerId ? `/teacher/messages?peer=${encodeURIComponent(peerId)}` : '/teacher/messages')
                }
                onOpenStudent={(studentId) => navigateLocal(`/teacher/students/${encodeURIComponent(studentId)}`)}
                onOpenCourses={() => navigateLocal('/teacher/courses')}
              />
            </Suspense>
          </Tabs.Panel>

          <Tabs.Panel className="teacher-panel" value="queue">
            {route.submissionId ? (
              <Suspense fallback={SECTION_FALLBACK}>
                <SplitReviewWorkbench
                  submissionId={route.submissionId}
                  onBack={() => navigateLocal(isAdmin ? '/teacher/queue' : '/teacher')}
                  onSelectSubmission={(id) => navigateLocal(`/teacher/submissions/${encodeURIComponent(id)}`)}
                  onFinalized={handleSubmissionFinalized}
                  onDeleted={(deletedId) => {
                    handleSubmissionDeleted(deletedId);
                    navigateLocal(isAdmin ? '/teacher/queue' : '/teacher');
                  }}
                />
              </Suspense>
            ) : (
              <div className="teacher-section">
                {loadErrors.queue && queueItems.length > 0 ? (
                  <CoreLoadFailureNotice message={loadErrors.queue} onRetry={() => void loadCoreData(true)} />
                ) : null}
                <ReviewQueueView
                  items={queueItems}
                  students={students}
                  loading={loading}
                  error={loadErrors.queue ?? null}
                  onRetry={() => void loadCoreData(true)}
                  onOpenSubmission={(id) => navigateLocal(`/teacher/submissions/${encodeURIComponent(id)}`)}
                  onSubmissionDeleted={handleSubmissionDeleted}
                />
              </div>
            )}
          </Tabs.Panel>

          <Tabs.Panel className="teacher-panel" value="students">
            <Suspense fallback={SECTION_FALLBACK}>
              {route.studentId ? (
                <StudentDetailView
                  studentId={route.studentId}
                  onBack={() => navigateLocal('/teacher/students')}
                  onOpenSubmission={(id) => navigateLocal(`/teacher/submissions/${encodeURIComponent(id)}`)}
                  onOpenChat={(studentId) => navigateLocal(`/teacher/messages?peer=${encodeURIComponent(studentId)}`)}
                  onOpenBoards={(studentId) =>
                    navigateLocal(`/teacher/boards?studentId=${encodeURIComponent(studentId)}`)
                  }
                  onDataMutated={() => void loadCoreData(true)}
                  onSubmissionDeleted={handleSubmissionDeleted}
                  onDeleted={() => {
                    if (route.studentId) handleStudentDeleted(route.studentId);
                    navigateLocal('/teacher/students');
                  }}
                />
              ) : (
                <div className="teacher-section">
                  {loadErrors.students && students.length > 0 ? (
                    <CoreLoadFailureNotice message={loadErrors.students} onRetry={() => void loadCoreData(true)} />
                  ) : null}
                  <StudentsView
                    students={students}
                    queueItems={queueItems}
                    loading={loading}
                    error={loadErrors.students ?? null}
                    onRetry={() => void loadCoreData(true)}
                    onSelectStudent={(id) => navigateLocal(`/teacher/students/${encodeURIComponent(id)}`)}
                    onGoToInvites={() => navigateLocal('/teacher/invites')}
                    onStudentDeleted={handleStudentDeleted}
                  />
                </div>
              )}
            </Suspense>
          </Tabs.Panel>

          <Tabs.Panel className="teacher-panel" value="messages">
            <div className="teacher-section">
              {loadErrors.unread ? (
                <CoreLoadFailureNotice message={loadErrors.unread} onRetry={() => void loadCoreData(true)} />
              ) : null}
              <Suspense fallback={SECTION_FALLBACK}>
                <DirectChatView
                  currentUser={user}
                  initialPeerId={chatSearchParams.peerId}
                  initialGroupId={chatSearchParams.groupId}
                  initialContextRef={chatSearchParams.contextRef}
                  mode="teacher"
                  onUnreadChange={handleUnreadChange}
                  onNavigate={navigateLocal}
                  onOpenWhiteboard={handleOpenWhiteboardFromChat}
                />
              </Suspense>
            </div>
          </Tabs.Panel>

          <Tabs.Panel className="teacher-panel" value="boards">
            <Suspense fallback={SECTION_FALLBACK}>
              {route.boardId ? (
                <WhiteboardCanvas
                  key={`teacher-board-${route.boardId}`}
                  boardId={route.boardId}
                  standalone
                  currentUser={user}
                  mode="teacher"
                  onBack={() => navigateLocal('/teacher/boards')}
                  onNavigate={navigateLocal}
                  onUnreadChange={handleUnreadChange}
                  onDeleted={() => navigateLocal('/teacher/boards')}
                />
              ) : (
                <WhiteboardsCatalog
                  mode="teacher"
                  studentIdFilter={boardStudentIdFilter}
                  students={students.map((s) => ({ id: s.id, fullName: s.fullName }))}
                  onOpenBoard={(board) => navigateLocal(`/teacher/boards/${encodeURIComponent(board.id)}`)}
                />
              )}
            </Suspense>
          </Tabs.Panel>

          <Tabs.Panel className="teacher-panel" value="homeworks">
            {!contentReady && loading ? (
              <p className="muted teacher-status-note" role="status">
                Загружаем задания…
              </p>
            ) : loadErrors.homeworks && homeworks.length === 0 ? (
              <CoreLoadFailureNotice message={loadErrors.homeworks} onRetry={() => void loadCoreData(true)} />
            ) : (
              <div className="teacher-section">
                {loadErrors.homeworks ? (
                  <CoreLoadFailureNotice message={loadErrors.homeworks} onRetry={() => void loadCoreData(true)} />
                ) : null}
                <Suspense fallback={SECTION_FALLBACK}>
                  <HomeworksManager
                    secret=""
                    apiMode="teacher"
                    homeworks={homeworks}
                    topics={topics}
                    canManageHomework={(hw) => isAdmin || hw.created_by === user.id}
                    onHomeworkSaved={(saved) => {
                      if (saved) {
                        setHomeworks((prev) => {
                          const exists = prev.some((item) => item.id === saved.id);
                          return exists ? prev.map((item) => (item.id === saved.id ? saved : item)) : [saved, ...prev];
                        });
                      }
                      void loadCoreData(true);
                    }}
                    onHomeworkDeleted={(id) => {
                      setHomeworks((prev) => prev.filter((item) => item.id !== id));
                      void loadCoreData(true);
                    }}
                  />
                </Suspense>
              </div>
            )}
          </Tabs.Panel>

          <Tabs.Panel className="teacher-panel" value="lessons">
            {!contentReady && loading ? (
              <p className="muted teacher-status-note" role="status">
                Загружаем уроки…
              </p>
            ) : loadErrors.notes && notes.length === 0 ? (
              <CoreLoadFailureNotice message={loadErrors.notes} onRetry={() => void loadCoreData(true)} />
            ) : (
              <div className="teacher-section">
                {loadErrors.notes ? (
                  <CoreLoadFailureNotice message={loadErrors.notes} onRetry={() => void loadCoreData(true)} />
                ) : null}
                <Suspense fallback={SECTION_FALLBACK}>
                  <NotesManager
                    secret=""
                    apiMode="teacher"
                    notes={notes}
                    topics={topics}
                    canManageNote={(note) => isAdmin || note.createdBy === user.id}
                    onNoteSaved={(saved) => {
                      setNotes((prev) => {
                        const rest = prev.filter((item) => item.id !== saved.id);
                        return [saved, ...rest];
                      });
                      void loadCoreData(true);
                    }}
                    onNoteDeleted={(id) => {
                      setNotes((prev) => prev.filter((item) => item.id !== id));
                      void loadCoreData(true);
                    }}
                  />
                </Suspense>
              </div>
            )}
          </Tabs.Panel>

          <Tabs.Panel className="teacher-panel" value="courses">
            {!contentReady && loading ? (
              <p className="muted teacher-status-note" role="status">
                Загружаем курсы…
              </p>
            ) : loadErrors.courses && courses.length === 0 ? (
              <CoreLoadFailureNotice message={loadErrors.courses} onRetry={() => void loadCoreData(true)} />
            ) : (
              <div className="teacher-section">
                {loadErrors.courses ? (
                  <CoreLoadFailureNotice message={loadErrors.courses} onRetry={() => void loadCoreData(true)} />
                ) : null}
                <Suspense fallback={SECTION_FALLBACK}>
                  <CoursesBankView
                    courses={courses}
                    onCoursesChange={setCourses}
                    onReloadCourses={async () => {
                      await loadCoreData(true);
                    }}
                    onHomeworkCreated={() => void loadCoreData(true)}
                  />
                </Suspense>
              </div>
            )}
          </Tabs.Panel>

          <Tabs.Panel className="teacher-panel" value="invites">
            <Suspense fallback={SECTION_FALLBACK}>
              <UsersAdminView mode="invites" currentUser={user} courses={courses} />
            </Suspense>
          </Tabs.Panel>

          <Tabs.Panel className="teacher-panel" value="ocr">
            {!contentReady && loading ? (
              <p className="muted teacher-status-note" role="status">
                Загружаем статус OCR…
              </p>
            ) : loadErrors.ocr && !ocrStatus ? (
              <CoreLoadFailureNotice message={loadErrors.ocr} onRetry={() => void loadCoreData(true)} />
            ) : ocrAccessDenied && !ocrStatus ? (
              <p className="muted teacher-status-note" role="status">
                Мониторинг OCR недоступен для этого аккаунта.
              </p>
            ) : (
              <div className="teacher-section">
                {loadErrors.ocr ? (
                  <CoreLoadFailureNotice message={loadErrors.ocr} onRetry={() => void loadCoreData(true)} />
                ) : null}
                <Suspense fallback={SECTION_FALLBACK}>
                  <OcrMonitorView
                    initialStatus={ocrStatus}
                    onStatusUpdated={handleOcrStatusUpdated}
                    onOpenSubmission={(id) => navigateLocal(`/teacher/submissions/${encodeURIComponent(id)}`)}
                  />
                </Suspense>
              </div>
            )}
          </Tabs.Panel>

          {isAdmin ? (
            <Tabs.Panel className="teacher-panel" value="users">
              <Suspense fallback={SECTION_FALLBACK}>
                <UsersAdminView
                  mode="users"
                  currentUser={user}
                  courses={courses}
                  onUsersMutated={() => void loadCoreData(true)}
                />
              </Suspense>
            </Tabs.Panel>
          ) : null}
        </Tabs.Root>
      </main>

      {guideOpen ? (
        <Suspense fallback={null}>
          <LazyOnboardingGuide
            open={guideOpen}
            scope="teacher"
            accountId={user.id}
            onOpenChange={setGuideOpen}
            onNavigate={onNavigate}
          />
        </Suspense>
      ) : null}
    </>
  );
}
