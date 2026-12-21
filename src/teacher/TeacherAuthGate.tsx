import type { FormEvent, MouseEvent as ReactMouseEvent } from 'react';
import { Field } from '@base-ui/react/field';
import { isLocalHostname } from '../platform/hosts';
import type { PlatformUser } from './teacherTypes';

export function TeacherAuthHeader({
  onAnchor,
}: {
  onAnchor: (to: string) => (event: ReactMouseEvent<HTMLAnchorElement>) => void;
}) {
  return (
    <header className="app-header">
      <div className="wrap wrap--wide app-header__inner teacher-header-inner">
        <a className="wordmark" href="/" onClick={onAnchor('/')}>
          <span className="wordmark__mark" aria-hidden="true" />
          <span>RavnoMath</span>
          <span className="teacher-wordmark-sep" aria-hidden="true">
            ·
          </span>
          <span className="teacher-wordmark-sub">Преподаватель</span>
        </a>
        <nav className="app-header__nav" aria-label="Навигация">
          <a className="btn btn--quiet" href="/" onClick={onAnchor('/')}>
            На сайт
          </a>
        </nav>
      </div>
    </header>
  );
}

export interface TeacherLoginViewProps {
  email: string;
  password: string;
  authError: string | null;
  signingIn: boolean;
  onEmailChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onQuickFill: (email: string, password: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onAnchor: (to: string) => (event: ReactMouseEvent<HTMLAnchorElement>) => void;
}

export function TeacherLoginView({
  email,
  password,
  authError,
  signingIn,
  onEmailChange,
  onPasswordChange,
  onQuickFill,
  onSubmit,
  onAnchor,
}: TeacherLoginViewProps) {
  const showDevHint = typeof window !== 'undefined' && isLocalHostname(window.location.hostname);

  return (
    <>
      <a className="skip-link" href="#main-content">
        Перейти к содержанию
      </a>
      <TeacherAuthHeader onAnchor={onAnchor} />
      <main id="main-content" className="wrap page teacher-auth-page">
        <section className="sheet teacher-auth-card page-enter" aria-live="polite">
          <div className="teacher-auth-card__intro">
            <h1>Кабинет преподавателя</h1>
            <p className="teacher-auth-card__value">
              Проверяйте рукописные решения, назначайте задания и следите за прогрессом учеников.
            </p>
            <p className="muted">Введите почту и пароль аккаунта преподавателя или администратора.</p>
          </div>

          <form className="teacher-auth-form" onSubmit={onSubmit} aria-busy={signingIn}>
            <Field.Root className="field">
              <Field.Label className="field__label" htmlFor="teacher-login-email">
                Электронная почта
              </Field.Label>
              <input
                id="teacher-login-email"
                name="email"
                type="email"
                autoComplete="email"
                spellCheck={false}
                className="input"
                value={email}
                placeholder="teacher@math.local…"
                onChange={(event) => onEmailChange(event.target.value)}
              />
            </Field.Root>

            <Field.Root className="field">
              <Field.Label className="field__label" htmlFor="teacher-login-password">
                Пароль
              </Field.Label>
              <input
                id="teacher-login-password"
                name="password"
                type="password"
                autoComplete="current-password"
                className="input"
                value={password}
                onChange={(event) => onPasswordChange(event.target.value)}
              />
            </Field.Root>

            {authError ? (
              <p
                className="notice notice--error teacher-auth-error"
                id="teacher-login-error"
                role="alert"
              >
                {authError}
              </p>
            ) : null}

            <button
              className="btn btn--block"
              type="submit"
              disabled={signingIn}
              aria-busy={signingIn}
            >
              {signingIn ? 'Проверяем данные…' : 'Войти в кабинет'}
            </button>
          </form>
          <p className="teacher-auth-card__back">
            Ищете учебные материалы?{' '}
            <a className="btn btn--quiet teacher-auth-back-link" href="/" onClick={onAnchor('/')}>На сайт</a>
          </p>

          {showDevHint ? (
            <div className="teacher-dev-hint">
              <p className="meta">
                Локальная разработка: <code>teacher@math.local</code> или{' '}
                <code>admin@math.local</code>, пароль <code>demo1234</code>.
              </p>
              <div className="teacher-dev-hint__actions">
                <button
                  type="button"
                  className="btn btn--quiet teacher-btn-sm"
                  onClick={() => onQuickFill('teacher@math.local', 'demo1234')}
                >
                  Подставить преподавателя
                </button>
                <button
                  type="button"
                  className="btn btn--quiet teacher-btn-sm"
                  onClick={() => onQuickFill('admin@math.local', 'demo1234')}
                >
                  Подставить администратора
                </button>
              </div>
            </div>
          ) : null}
        </section>
      </main>
    </>
  );
}

export function TeacherStudentOnlyView({
  user,
  onAnchor,
  onLogout,
}: {
  user: PlatformUser;
  onAnchor: (to: string) => (event: ReactMouseEvent<HTMLAnchorElement>) => void;
  onLogout: () => void;
}) {
  return (
    <>
      <a className="skip-link" href="#main-content">
        Перейти к содержанию
      </a>
      <TeacherAuthHeader onAnchor={onAnchor} />
      <main id="main-content" className="wrap page teacher-auth-page">
        <section className="sheet teacher-auth-card page-enter">
          <div className="teacher-auth-card__intro">
            <h1>Доступ только для преподавателей</h1>
            <p className="muted">
              Вы вошли как ученик ({user.fullName}). Перейдите в учебный кабинет или выйдите, чтобы
              зайти под учётной записью преподавателя.
            </p>
          </div>
          <div className="teacher-state-card__actions">
            <a className="btn" href="/" onClick={onAnchor('/')}>
              На сайт
            </a>
            <button type="button" className="btn btn--secondary" onClick={onLogout}>
              Выйти
            </button>
          </div>
        </section>
      </main>
    </>
  );
}
