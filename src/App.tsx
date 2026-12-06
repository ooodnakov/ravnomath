import { Suspense, lazy, useEffect, useState } from 'react';
import { decodeRouteSegment, navigate, parseStudentRoute } from './navigation';
import { AuthView } from './platform/AuthView';
import { isLandingRoute } from './platform/hosts';
import { QrUploadPage } from './platform/QrUploadPage';
import { StudyWorkbench } from './workspace/StudyWorkbench';

const LazyLandingPage = lazy(() =>
  import('./landing/LandingPage').then((module) => ({ default: module.LandingPage })),
);

const LazyTeacherApp = lazy(() =>
  import('./teacher/TeacherApp').then((module) => ({ default: module.TeacherApp })),
);

const LazyAdminApp = lazy(() =>
  import('./admin/AdminApp').then((module) => ({ default: module.AdminApp })),
);

function currentLocation(): { pathname: string; search: string } {
  return {
    pathname: window.location.pathname,
    search: window.location.search,
  };
}

export function App() {
  const [loc, setLoc] = useState(currentLocation);

  useEffect(() => {
    const onPopState = () => setLoc(currentLocation());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const { pathname, search } = loc;

  if (isLandingRoute(pathname, search)) {
    return (
      <Suspense
        fallback={
          <div className="page">
            <div className="wrap">
              <p className="notice" role="status" aria-live="polite">
                Загружаем страницу…
              </p>
            </div>
          </div>
        }
      >
        <LazyLandingPage />
      </Suspense>
    );
  }

  const uploadMatch = /^\/upload\/([^/]+)\/?$/.exec(pathname);
  if (uploadMatch) {
    return <QrUploadPage token={decodeRouteSegment(uploadMatch[1])} />;
  }

  if (pathname === '/login' || pathname === '/login/') {
    return <AuthView initialMode="login" />;
  }

  if (pathname === '/register' || pathname === '/register/') {
    return <AuthView initialMode="register" />;
  }

  const inviteMatch = /^\/invite\/([^/]+)\/?$/.exec(pathname);
  if (inviteMatch) {
    return (
      <AuthView
        initialMode="register"
        initialInviteCode={decodeRouteSegment(inviteMatch[1])}
      />
    );
  }

  if (pathname === '/teacher' || pathname.startsWith('/teacher/')) {
    return (
      <Suspense
        fallback={
          <div className="page">
            <div className="wrap">
              <p className="notice" role="status" aria-live="polite">
                Загружаем кабинет преподавателя…
              </p>
            </div>
          </div>
        }
      >
        <LazyTeacherApp onNavigate={(to) => navigate(to)} />
      </Suspense>
    );
  }

  if (pathname === '/admin' || pathname.startsWith('/admin/')) {
    return (
      <Suspense
        fallback={
          <div className="page">
            <div className="wrap">
              <p className="notice" role="status" aria-live="polite">
                Загружаем панель администратора…
              </p>
            </div>
          </div>
        }
      >
        <LazyAdminApp />
      </Suspense>
    );
  }

  return <StudyWorkbench route={parseStudentRoute(pathname)} search={loc.search} />;
}
