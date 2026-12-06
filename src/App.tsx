import { Suspense, lazy, useEffect, useState } from 'react';
import { AdminApp } from './admin/AdminApp';
import { decodeRouteSegment, navigate, parseStudentRoute } from './navigation';
import { AuthView } from './platform/AuthView';
import { QrUploadPage } from './platform/QrUploadPage';
import { StudyWorkbench } from './workspace/StudyWorkbench';

const LazyTeacherApp = lazy(() =>
  import('./teacher/TeacherApp').then((module) => ({ default: module.TeacherApp })),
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

  const { pathname } = loc;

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
    return <AdminApp />;
  }

  return <StudyWorkbench route={parseStudentRoute(pathname)} search={loc.search} />;
}
