import { Suspense, lazy, useEffect, useState } from 'react';
import { decodeRouteSegment, navigate, parseStudentRoute } from './navigation';
import { isLandingRoute } from './platform/hosts';
import { consumeOAuthReturnUrl, peekOAuthReturnUrl } from './platform/oauthApi';

const LazyLandingPage = lazy(() =>
  import('./landing/LandingPage').then((module) => ({ default: module.LandingPage })),
);

const LazyTrySandboxPage = lazy(() =>
  import('./landing/TrySandboxPage').then((module) => ({ default: module.TrySandboxPage })),
);

const LazyPrivacyPolicyPage = lazy(() =>
  import('./landing/LegalPages').then((module) => ({ default: module.PrivacyPolicyPage })),
);

const LazyTermsOfUsePage = lazy(() =>
  import('./landing/LegalPages').then((module) => ({ default: module.TermsOfUsePage })),
);

const LazyStudyWorkbench = lazy(() =>
  import('./workspace/StudyWorkbench').then((module) => ({ default: module.StudyWorkbench })),
);

const LazyAuthView = lazy(() =>
  import('./platform/AuthView').then((module) => ({ default: module.AuthView })),
);

const LazyOAuthConsentView = lazy(() =>
  import('./platform/OAuthConsentView').then((module) => ({ default: module.OAuthConsentView })),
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
    <div style={{ minHeight: '100dvh', background: 'var(--bg)' }}>
      <span className="sr-only" role="status" aria-live="polite">
        {label}
      </span>

      <div className="app-header" aria-hidden="true">
        <div className="wrap app-header__inner">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 22,
                height: 22,
                borderRadius: 6,
                background: 'var(--surface-2)',
                border: '1px solid var(--line)',
              }}
            />
            <div
              style={{
                width: 108,
                height: 15,
                borderRadius: 6,
                background: 'var(--surface-2)',
              }}
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div
              style={{
                width: 68,
                height: 28,
                borderRadius: 8,
                background: 'var(--surface-2)',
              }}
            />
            <div
              style={{
                width: 82,
                height: 28,
                borderRadius: 8,
                background: 'var(--surface-2)',
              }}
            />
          </div>
        </div>
      </div>

      <div className="page" aria-hidden="true">
        <div className="wrap" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 4 }}>
            <div
              style={{
                width: '46%',
                maxWidth: 260,
                height: 28,
                borderRadius: 8,
                background: 'var(--surface)',
                border: '1px solid var(--line)',
              }}
            />
            <div
              style={{
                width: '68%',
                maxWidth: 420,
                height: 14,
                borderRadius: 6,
                background: 'var(--surface-2)',
              }}
            />
          </div>

          <div
            className="sheet"
            style={{
              padding: 24,
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
            }}
          >
            <div
              style={{
                width: '36%',
                maxWidth: 210,
                height: 18,
                borderRadius: 6,
                background: 'var(--surface-2)',
              }}
            />
            <div
              style={{
                width: '92%',
                height: 13,
                borderRadius: 6,
                background: 'var(--surface-2)',
              }}
            />
            <div
              style={{
                width: '84%',
                height: 13,
                borderRadius: 6,
                background: 'var(--surface-2)',
              }}
            />
            <div
              style={{
                width: '62%',
                height: 13,
                borderRadius: 6,
                background: 'var(--surface-2)',
              }}
            />
          </div>

          <div
            className="sheet"
            style={{
              padding: 20,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div
              style={{
                width: '28%',
                maxWidth: 160,
                height: 16,
                borderRadius: 6,
                background: 'var(--surface-2)',
              }}
            />
            <div
              style={{
                width: '78%',
                height: 13,
                borderRadius: 6,
                background: 'var(--surface-2)',
              }}
            />
          </div>
        </div>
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

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (loc.pathname === '/oauth/authorize' || loc.pathname === '/oauth/authorize/') return;
    const pendingReturn = peekOAuthReturnUrl();
    if (!pendingReturn) return;

    const controller = new AbortController();
    fetch('/api/auth/me', {
      credentials: 'same-origin',
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) return null;
        return (await response.json()) as { user?: unknown };
      })
      .then((data) => {
        if (controller.signal.aborted || !data?.user) return;
        const target = consumeOAuthReturnUrl();
        if (target) {
          navigate(target, { replace: true });
        }
      })
      .catch(() => {
        // Keep stored return URL if auth check failed transiently.
      });
    return () => controller.abort();
  }, [loc.pathname]);

  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
    const host = window.location.hostname.toLowerCase();
    const isLocal =
      host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
    if (isLocal) {
      navigator.serviceWorker
        .getRegistrations()
        .then((registrations) => Promise.all(registrations.map((reg) => reg.unregister())))
        .catch(() => {
          // Ignore cleanup errors in restricted contexts.
        });
      return;
    }
    if (window.location.protocol !== 'https:') return;

    const registerSw = () => {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
        // Ignore service worker registration errors in restricted contexts.
      });
    };

    if (document.readyState === 'complete') {
      registerSw();
      return;
    }
    window.addEventListener('load', registerSw, { once: true });
    return () => window.removeEventListener('load', registerSw);
  }, []);

  const { pathname, search } = loc;

  if (pathname === '/try' || pathname === '/try/') {
    return (
      <Suspense fallback={<RouteLoading label="Загружаем пробный урок…" />}>
        <LazyTrySandboxPage geometry={new URLSearchParams(search).get('lesson') === 'geometry'} />
      </Suspense>
    );
  }

  if (pathname === '/privacy' || pathname === '/privacy/') {
    return (
      <Suspense fallback={<RouteLoading label="Загружаем политику конфиденциальности…" />}>
        <LazyPrivacyPolicyPage />
      </Suspense>
    );
  }

  if (pathname === '/terms' || pathname === '/terms/') {
    return (
      <Suspense fallback={<RouteLoading label="Загружаем условия использования…" />}>
        <LazyTermsOfUsePage />
      </Suspense>
    );
  }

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

  if (pathname === '/oauth/authorize' || pathname === '/oauth/authorize/') {
    return (
      <Suspense fallback={<RouteLoading label="Загружаем подтверждение доступа…" />}>
        <LazyOAuthConsentView search={search} />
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
