import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent, MouseEvent as ReactMouseEvent } from 'react';
import { Tabs } from '@base-ui/react/tabs';
import { Toast } from '@base-ui/react/toast';
import { RefreshCw, X } from 'lucide-react';
import { ApiError } from '../api';
import {
  decodeRouteSegment,
  isPlainLeftClick,
  navigate as defaultNavigate,
} from '../navigation';
import { CoursesBankView } from './CoursesBankView';
import { ReviewQueueView } from './ReviewQueueView';
import { SplitReviewWorkbench } from './SplitReviewWorkbench';
import { StudentDetailView } from './StudentDetailView';
import { StudentsView } from './StudentsView';
import {
  TeacherAuthHeader,
  TeacherLoginView,
  TeacherStudentOnlyView,
} from './TeacherAuthGate';
import { UsersAdminView } from './UsersAdminView';
import {
  fetchAuthMe,
  fetchCourses,
  fetchReviewQueue,
  fetchTeacherStudents,
  loginWithPassword,
  logoutSession,
} from './teacherApi';
import type {
  Course,
  PlatformUser,
  ReviewQueueItem,
  StudentSummary,
  TeacherSubmissionDetail,
} from './teacherTypes';
import './teacher.css';

export interface TeacherAppProps {
  onNavigate?: (to: string) => void;
}

type TeacherTab = 'queue' | 'students' | 'courses' | 'invites' | 'users';

interface ParsedTeacherRoute {
  tab: TeacherTab;
  submissionId: string | null;
  studentId: string | null;
}

function parseTeacherPath(pathname: string, isAdmin: boolean): ParsedTeacherRoute {
  const subMatch = /^\/teacher\/submissions\/([^/]+)\/?$/.exec(pathname);
  if (subMatch) {
    return { tab: 'queue', submissionId: decodeRouteSegment(subMatch[1]), studentId: null };
  }

  const studentMatch = /^\/teacher\/students\/([^/]+)\/?$/.exec(pathname);
  if (studentMatch) {
    return { tab: 'students', submissionId: null, studentId: decodeRouteSegment(studentMatch[1]) };
  }

  if (pathname === '/teacher/students' || pathname === '/teacher/students/') {
    return { tab: 'students', submissionId: null, studentId: null };
  }
  if (
    pathname === '/teacher/courses' ||
    pathname === '/teacher/courses/' ||
    pathname === '/teacher/bank' ||
    pathname === '/teacher/bank/'
  ) {
    return { tab: 'courses', submissionId: null, studentId: null };
  }
  if (
    pathname === '/teacher/invites' ||
    pathname === '/teacher/invites/' ||
    pathname === '/teacher/mcp' ||
    pathname === '/teacher/mcp/'
  ) {
    return { tab: 'invites', submissionId: null, studentId: null };
  }
  if ((pathname === '/teacher/users' || pathname === '/teacher/users/') && isAdmin) {
    return { tab: 'users', submissionId: null, studentId: null };
  }

  return { tab: 'queue', submissionId: null, studentId: null };
}

export function TeacherApp({ onNavigate }: TeacherAppProps) {
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<PlatformUser | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [signingIn, setSigningIn] = useState(false);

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
    const controller = new AbortController();
    void fetchAuthMe(controller.signal)
      .then((res) => {
        setUser(res.user);
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setAuthError(err instanceof ApiError ? err.message : 'Не получилось проверить сессию.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setBooting(false);
      });
    return () => controller.abort();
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
        <TeacherAuthHeader onAnchor={handleAnchor} />
        <main className="wrap page teacher-auth-page">
          <section className="sheet teacher-auth-card" role="status">
            <p className="muted">Проверяем доступ…</p>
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
    return (
      <TeacherStudentOnlyView
        user={user}
        onAnchor={handleAnchor}
        onLogout={() => void handleLogout()}
      />
    );
  }

  return (
    <Toast.Provider>
      <TeacherWorkspace
        user={user}
        onNavigate={go}
        onAnchor={handleAnchor}
        onLogout={() => void handleLogout()}
      />
    </Toast.Provider>
  );
}

interface TeacherWorkspaceProps {
  user: PlatformUser;
  onNavigate: (to: string) => void;
  onAnchor: (to: string) => (event: ReactMouseEvent<HTMLAnchorElement>) => void;
  onLogout: () => void;
}

function TeacherWorkspace({ user, onNavigate, onAnchor, onLogout }: TeacherWorkspaceProps) {
  const toast = Toast.useToastManager();
  const isAdmin = user.role === 'admin';

  const [pathname, setPathname] = useState(() => window.location.pathname);

  useEffect(() => {
    const onPop = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const route = useMemo(() => parseTeacherPath(pathname, isAdmin), [pathname, isAdmin]);

  const [queueItems, setQueueItems] = useState<ReviewQueueItem[]>([]);
  const [students, setStudents] = useState<StudentSummary[]>([]);
  const [courses, setCourses] = useState<Course[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const navigateLocal = useCallback(
    (to: string) => {
      onNavigate(to);
      setPathname(to);
    },
    [onNavigate],
  );

  const loadCoreData = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(null);
    try {
      const [queueRes, studentsRes, coursesRes] = await Promise.all([
        fetchReviewQueue(undefined, signal),
        fetchTeacherStudents(signal),
        fetchCourses(signal).catch(() => [] as Course[]),
      ]);
      setQueueItems(queueRes);
      setStudents(studentsRes);
      setCourses(coursesRes);
      return true;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return false;
      setLoadError(err instanceof ApiError ? err.message : 'Не получилось загрузить данные.');
      return false;
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadCoreData(controller.signal);
    return () => controller.abort();
  }, [loadCoreData]);

  const pendingCount = useMemo(
    () =>
      queueItems.filter((item) => item.status === 'submitted' || item.status === 'in_review')
        .length,
    [queueItems],
  );

  const handleRefresh = async () => {
    const ok = await loadCoreData();
    if (ok) {
      toast.add({ title: 'Данные обновлены', type: 'success', timeout: 3000 });
    }
  };

  const handleTabChange = (nextTab: TeacherTab) => {
    switch (nextTab) {
      case 'queue':
        navigateLocal('/teacher');
        break;
      case 'students':
        navigateLocal('/teacher/students');
        break;
      case 'courses':
        navigateLocal('/teacher/courses');
        break;
      case 'invites':
        navigateLocal('/teacher/invites');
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
      void loadCoreData();
    },
    [loadCoreData],
  );

  const handleStudentDeleted = useCallback(
    (deletedStudentId: string) => {
      setStudents((prev) => prev.filter((student) => student.id !== deletedStudentId));
      setQueueItems((prev) => prev.filter((item) => item.studentId !== deletedStudentId));
      void loadCoreData();
    },
    [loadCoreData],
  );

  return (
    <>
      <a className="skip-link" href="#teacher-main">
        Перейти к основному содержимому
      </a>

      <header className="app-header">
        <div className="teacher-wrap app-header__inner teacher-header-inner">
          <a className="wordmark" href="/teacher" onClick={onAnchor('/teacher')}>
            <span className="wordmark__mark" aria-hidden="true" />
            <span>Математика</span>
            <span className="teacher-wordmark-sep" aria-hidden="true">
              ·
            </span>
            <span className="teacher-wordmark-sub">Преподаватель</span>
          </a>

          <nav className="app-header__nav teacher-header-actions" aria-label="Действия">
            <button
              type="button"
              className="teacher-user-badge"
              title="Открыть профиль и настройки"
              aria-label="Открыть профиль и настройки"
              onClick={() => onNavigate('/profile')}
            >
              <span className="teacher-user-badge__name">{user.fullName}</span>
              <span className="teacher-user-badge__role meta">
                {isAdmin ? 'Администратор' : 'Преподаватель'}
              </span>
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

      <main id="teacher-main" className="teacher-wrap teacher-page page-enter">
        <Tabs.Root
          value={route.tab}
          onValueChange={(val) => handleTabChange(val as TeacherTab)}
          className="teacher-tabs"
        >
          <div className="teacher-tabbar">
            <Tabs.List className="teacher-tablist" aria-label="Разделы кабинета преподавателя">
              <Tabs.Tab className="teacher-tab" value="queue">
                <span>Проверка</span>
                {pendingCount > 0 ? (
                  <span className="teacher-tab__badge num">{pendingCount}</span>
                ) : null}
              </Tabs.Tab>
              <Tabs.Tab className="teacher-tab" value="students">
                <span>Ученики</span>
              </Tabs.Tab>
              <Tabs.Tab className="teacher-tab" value="courses">
                <span>Курсы и банк</span>
              </Tabs.Tab>
              <Tabs.Tab className="teacher-tab" value="invites">
                <span>Инвайты и MCP</span>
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

          <Tabs.Panel className="teacher-panel" value="queue">
            {route.submissionId ? (
              <SplitReviewWorkbench
                submissionId={route.submissionId}
                onBack={() => navigateLocal('/teacher')}
                onSelectSubmission={(id) =>
                  navigateLocal(`/teacher/submissions/${encodeURIComponent(id)}`)
                }
                onFinalized={handleSubmissionFinalized}
              />
            ) : (
              <ReviewQueueView
                items={queueItems}
                students={students}
                loading={loading}
                error={loadError}
                onRetry={() => void loadCoreData()}
                onOpenSubmission={(id) =>
                  navigateLocal(`/teacher/submissions/${encodeURIComponent(id)}`)
                }
              />
            )}
          </Tabs.Panel>

          <Tabs.Panel className="teacher-panel" value="students">
            {route.studentId ? (
              <StudentDetailView
                studentId={route.studentId}
                onBack={() => navigateLocal('/teacher/students')}
                onOpenSubmission={(id) =>
                  navigateLocal(`/teacher/submissions/${encodeURIComponent(id)}`)
                }
                onDataMutated={() => void loadCoreData()}
                onDeleted={() => {
                  if (route.studentId) handleStudentDeleted(route.studentId);
                  navigateLocal('/teacher/students');
                }}
              />
            ) : (
              <StudentsView
                students={students}
                queueItems={queueItems}
                loading={loading}
                error={loadError}
                onRetry={() => void loadCoreData()}
                onSelectStudent={(id) =>
                  navigateLocal(`/teacher/students/${encodeURIComponent(id)}`)
                }
                onGoToInvites={() => navigateLocal('/teacher/invites')}
                onStudentDeleted={handleStudentDeleted}
              />
            )}
          </Tabs.Panel>

          <Tabs.Panel className="teacher-panel" value="courses">
            <CoursesBankView
              courses={courses}
              onCoursesChange={setCourses}
              onReloadCourses={async () => {
                const fresh = await fetchCourses();
                setCourses(fresh);
              }}
            />
          </Tabs.Panel>

          <Tabs.Panel className="teacher-panel" value="invites">
            <UsersAdminView mode="invites" currentUser={user} courses={courses} />
          </Tabs.Panel>

          {isAdmin ? (
            <Tabs.Panel className="teacher-panel" value="users">
              <UsersAdminView
                mode="users"
                currentUser={user}
                courses={courses}
                onUsersMutated={() => void loadCoreData()}
              />
            </Tabs.Panel>
          ) : null}
        </Tabs.Root>
      </main>

      <Toast.Portal>
        <Toast.Viewport className="teacher-toast-viewport" aria-label="Уведомления">
          <TeacherToastList />
        </Toast.Viewport>
      </Toast.Portal>
    </>
  );
}

function TeacherToastList() {
  const { toasts } = Toast.useToastManager();

  return (
    <>
      {toasts.map((toast) => (
        <Toast.Root className="teacher-toast" key={toast.id} toast={toast}>
          <Toast.Content className="teacher-toast__content">
            <Toast.Title className="teacher-toast__title" />
            <Toast.Description className="teacher-toast__description" />
          </Toast.Content>
          <Toast.Close className="teacher-toast__close" aria-label="Закрыть">
            <X size={16} aria-hidden="true" />
          </Toast.Close>
        </Toast.Root>
      ))}
    </>
  );
}
