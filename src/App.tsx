import { Suspense, lazy, useEffect, useState } from 'react';
import { decodeRouteSegment, navigate, parseStudentRoute } from './navigation';
import { isLandingRoute } from './platform/hosts';

const LazyLandingPage = lazy(() =>
  import('./landing/LandingPage').then((module) => ({ default: module.LandingPage })),
);

const LazyStudyWorkbench = lazy(() =>
  import('./workspace/StudyWorkbench').then((module) => ({ default: module.StudyWorkbench })),
);

const LazyAuthView = lazy(() =>
  import('./platform/AuthView').then((module) => ({ default: module.AuthView })),
);

const LazyQrUploadPage = lazy(() =>
  import('./platform/QrUploadPage').then((module) => ({ default: module.QrUploadPage })),
);

const LazyTeacherApp = lazy(() =>
  import('./teacher/TeacherApp').then((module) => ({ default: module.TeacherApp })),
);

const LazyAdminApp = lazy(() =>
  import('./admin/AdminApp').then((module) => ({ default: module.AdminApp })),
);

function RouteLoading({ label }: { label: string }) {
  return (
    <div className="page">
      <div className="wrap">
        <p className="notice" role="status" aria-live="polite">
          {label}
        </p>
      </div>
    </div>
  );
}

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
      <Suspense fallback={<RouteLoading label="Загружаем страницу…" />}>
        <LazyLandingPage />
      </Suspense>
    );
  }

  const uploadMatch = /^\/upload\/([^/]+)\/?$/.exec(pathname);
  if (uploadMatch) {
    return (
      <Suspense fallback={<RouteLoading label="Загружаем страницу загрузки…" />}>
        <LazyQrUploadPage token={decodeRouteSegment(uploadMatch[1])} />
      </Suspense>
    );
  }

  if (pathname === '/login' || pathname === '/login/') {
    return (
      <Suspense fallback={<RouteLoading label="Загружаем страницу входа…" />}>
        <LazyAuthView initialMode="login" />
      </Suspense>
    );
  }

  if (pathname === '/register' || pathname === '/register/') {
    return (
      <Suspense fallback={<RouteLoading label="Загружаем регистрацию…" />}>
        <LazyAuthView initialMode="register" />
      </Suspense>
    );
  }

  if (pathname === '/forgot-password' || pathname === '/forgot-password/') {
    return (
      <Suspense fallback={<RouteLoading label="Загружаем восстановление пароля…" />}>
        <LazyAuthView initialMode="forgot" />
      </Suspense>
    );
  }

  if (pathname === '/reset-password' || pathname === '/reset-password/') {
    const params = new URLSearchParams(search);
    return (
      <Suspense fallback={<RouteLoading label="Загружаем сброс пароля…" />}>
        <LazyAuthView initialMode="reset" initialResetToken={params.get('token') ?? ''} />
      </Suspense>
    );
  }

  const inviteMatch = /^\/invite\/([^/]+)\/?$/.exec(pathname);
  if (inviteMatch) {
    return (
      <Suspense fallback={<RouteLoading label="Загружаем регистрацию…" />}>
        <LazyAuthView
          initialMode="register"
          initialInviteCode={decodeRouteSegment(inviteMatch[1])}
        />
      </Suspense>
    );
  }

  if (pathname === '/teacher' || pathname.startsWith('/teacher/')) {
    return (
      <Suspense fallback={<RouteLoading label="Загружаем кабинет преподавателя…" />}>
        <LazyTeacherApp onNavigate={(to) => navigate(to)} />
      </Suspense>
    );
  }

  if (pathname === '/admin' || pathname.startsWith('/admin/')) {
    return (
      <Suspense fallback={<RouteLoading label="Загружаем панель администратора…" />}>
        <LazyAdminApp />
      </Suspense>
    );
  }

  return (
    <Suspense fallback={<RouteLoading label="Загружаем рабочее пространство…" />}>
      <LazyStudyWorkbench route={parseStudentRoute(pathname)} search={loc.search} />
    </Suspense>
  );
}
