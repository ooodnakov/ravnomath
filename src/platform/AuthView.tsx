import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, MouseEvent } from 'react';
import { ArrowLeft, Eye, EyeOff, LogOut } from 'lucide-react';
import { ApiError } from '../api';
import { selfCheckLabels } from '../format';
import { isPlainLeftClick, navigate } from '../navigation';
import type { GrammaticalGender } from '../types';
import { getGuestGender, setGuestGender } from './genderPref';
import { isLocalHostname } from './hosts';
import {
  confirmPasswordReset,
  fetchTelegramAuthConfig,
  loginUser,
  logoutUser,
  registerUser,
  requestPasswordReset,
  startTelegramAuth,
} from './studentApi';
import type { PlatformUser } from './studentTypes';
import {
  TelegramIcon,
  isSyntheticTelegramEmail,
  telegramErrorMessage,
} from './telegramUi';
import './platform.css';

const GENDER_OPTIONS: ReadonlyArray<{ value: GrammaticalGender; label: string }> = [
  { value: 'female', label: 'Женский' },
  { value: 'male', label: 'Мужской' },
  { value: 'neutral', label: 'Нейтральный' },
];

export type AuthMode = 'login' | 'register' | 'forgot' | 'reset';

export interface AuthViewProps {
  initialMode: AuthMode;
  initialInviteCode?: string;
  initialResetToken?: string;
  onAuthChange?: (user: PlatformUser | null) => void;
}

const ROLE_LABELS: Record<PlatformUser['role'], string> = {
  student: 'Ученик',
  teacher: 'Преподаватель',
  admin: 'Администратор',
};

const DEV_ACCOUNTS = [
  { label: 'Ученик', email: 'student@math.local', note: 'Софья Орлова' },
  { label: 'Преподаватель', email: 'teacher@math.local', note: 'Мария Петровна' },
  { label: 'Администратор', email: 'admin@math.local', note: 'Полный доступ' },
] as const;

function isLocalhost(): boolean {
  if (typeof window === 'undefined') return false;
  return isLocalHostname(window.location.hostname);
}

function safeNextTarget(): string | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const next = params.get('next');
    if (next && next.startsWith('/') && !next.startsWith('//')) {
      return next;
    }
  } catch {
    // Ignore malformed search params.
  }
  return null;
}

function defaultHomeForRole(role: PlatformUser['role']): string {
  return role === 'teacher' || role === 'admin' ? '/teacher' : '/plan';
}

export function AuthView({
  initialMode,
  initialInviteCode = '',
  initialResetToken = '',
  onAuthChange,
}: AuthViewProps) {
  const uid = useId();
  const [mode, setMode] = useState<AuthMode>(
    initialInviteCode ? 'register' : initialMode,
  );
  const [currentUser, setCurrentUser] = useState<PlatformUser | null>(null);
  const [hasUsers, setHasUsers] = useState(true);
  const [publicSignupEnabled, setPublicSignupEnabled] = useState(true);
  const [checking, setChecking] = useState(true);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [grammaticalGender, setGrammaticalGender] = useState<GrammaticalGender>(() =>
    getGuestGender(),
  );
  const [inviteCode, setInviteCode] = useState(initialInviteCode);
  const [resetToken, setResetToken] = useState(initialResetToken);
  const [showPassword, setShowPassword] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [forgotSent, setForgotSent] = useState(false);
  const [resetDone, setResetDone] = useState(false);
  const [tgEnabled, setTgEnabled] = useState(false);
  const [tgStarting, setTgStarting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

  const emailRef = useRef<HTMLInputElement | null>(null);
  const showDevHint = isLocalhost();

  useEffect(() => {
    const nextMode: AuthMode = initialInviteCode ? 'register' : initialMode;
    setMode(nextMode);
    if (initialInviteCode) setInviteCode(initialInviteCode);
    setResetToken(initialResetToken);
    setError(null);
    if (nextMode !== 'forgot') setForgotSent(false);
    if (nextMode !== 'reset') setResetDone(false);
  }, [initialMode, initialInviteCode, initialResetToken]);

  useEffect(() => {
    const titles: Record<AuthMode, string> = {
      login: 'Вход — Математика',
      register: 'Регистрация — Математика',
      forgot: 'Восстановление пароля — Математика',
      reset: 'Новый пароль — Математика',
    };
    document.title = titles[mode];
    return () => {
      document.title = 'Математика';
    };
  }, [mode]);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/auth/me', {
      credentials: 'same-origin',
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) return null;
        return (await response.json()) as {
          user?: PlatformUser | null;
          hasUsers?: boolean;
          publicSignupEnabled?: boolean;
        };
      })
      .then((res) => {
        if (!res || controller.signal.aborted) return;
        setCurrentUser(res.user ?? null);
        const nextHasUsers = Boolean(res.hasUsers);
        setHasUsers(nextHasUsers);
        setPublicSignupEnabled(res.publicSignupEnabled !== false);
        if (!nextHasUsers && !initialInviteCode && initialMode === 'login') {
          setMode('register');
        }
      })
      .catch(() => {
        // Allow login form even if /me transiently failed.
      })
      .finally(() => {
        if (!controller.signal.aborted) setChecking(false);
      });
    return () => controller.abort();
  }, [initialInviteCode, initialMode]);

  useEffect(() => {
    const controller = new AbortController();
    fetchTelegramAuthConfig(controller.signal)
      .then((cfg) => {
        if (!controller.signal.aborted) setTgEnabled(cfg.enabled);
      })
      .catch(() => {
        // Hide Telegram button silently if config unavailable.
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const params = new URLSearchParams(window.location.search);
      const tgErr = params.get('tg_error');
      const emailVerified = params.get('email_verified');
      const emailErr = params.get('email_error');
      let changed = false;
      if (tgErr) {
        setError(telegramErrorMessage(tgErr));
        params.delete('tg_error');
        changed = true;
      }
      if (emailVerified === '1') {
        setNotice('Почта подтверждена. Теперь вы можете войти в аккаунт.');
        params.delete('email_verified');
        changed = true;
      } else if (emailErr) {
        setError('Ссылка подтверждения почты устарела или уже использована. Войдите и запросите новое письмо в профиле.');
        params.delete('email_error');
        changed = true;
      }
      if (changed) {
        const nextQuery = params.toString();
        const cleanUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash}`;
        window.history.replaceState(null, '', cleanUrl);
      }
    } catch {
      // Ignore malformed search params.
    }
  }, []);

  const handleModeSwitch = (nextMode: AuthMode) => {
    setMode(nextMode);
    setError(null);
    setNotice(null);
    setForgotSent(false);
    setResetDone(false);
    const search = typeof window !== 'undefined' ? window.location.search : '';
    if (nextMode === 'login') {
      navigate(search && (mode === 'login' || mode === 'register') ? `/login${search}` : '/login', {
        replace: true,
      });
    } else if (nextMode === 'register' && !initialInviteCode) {
      navigate(search && (mode === 'login' || mode === 'register') ? `/register${search}` : '/register', {
        replace: true,
      });
    } else if (nextMode === 'forgot') {
      navigate('/forgot-password', { replace: true });
    }
  };

  const handleForgotSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;

    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setError('Укажите электронную почту.');
      emailRef.current?.focus();
      return;
    }

    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      await requestPasswordReset(cleanEmail);
      setForgotSent(true);
      setNotice(
        'Если аккаунт с этой почтой существует, мы отправили письмо со ссылкой для сброса пароля. Проверьте входящие и папку «Спам».',
      );
    } catch (err: unknown) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Не получилось отправить запрос. Попробуйте ещё раз.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;

    const cleanToken = resetToken.trim();
    if (!cleanToken) {
      setError('Ссылка для сброса пароля неполная или устарела. Запросите новую ссылку.');
      return;
    }
    if (password.length < 8 || password.length > 128) {
      setError('Пароль должен содержать от 8 до 128 символов.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Пароли не совпадают.');
      return;
    }

    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      await confirmPasswordReset(cleanToken, password);
      setPassword('');
      setConfirmPassword('');
      setResetDone(true);
      setCurrentUser(null);
      onAuthChange?.(null);
      setNotice('Пароль обновлён. Все прежние сессии завершены. Войдите с новым паролем.');
    } catch (err: unknown) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Не получилось обновить пароль. Попробуйте запросить новую ссылку.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;

    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setError('Укажите электронную почту.');
      emailRef.current?.focus();
      return;
    }
    if (password.length < 6) {
      setError('Пароль должен содержать не меньше 6 символов.');
      return;
    }
    if (mode === 'register') {
      if (!fullName.trim()) {
        setError('Укажите имя.');
        return;
      }
      if (hasUsers && !publicSignupEnabled && !inviteCode.trim()) {
        setError('Для регистрации нужен код приглашения от преподавателя.');
        return;
      }
    }

    setError(null);
    setSubmitting(true);
    try {
      const response =
        mode === 'login'
          ? await loginUser(cleanEmail, password)
          : await registerUser({
              email: cleanEmail,
              password,
              fullName: fullName.trim(),
              inviteCode: inviteCode.trim() || undefined,
              grammaticalGender,
            });
      if (mode === 'register') {
        setGuestGender(grammaticalGender);
      }
      onAuthChange?.(response.user);
      const next = safeNextTarget();
      navigate(next ?? defaultHomeForRole(response.user.role));
    } catch (err: unknown) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Не получилось выполнить вход. Попробуйте ещё раз.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleTelegramStart = async () => {
    if (tgStarting || submitting) return;
    if (mode === 'register' && hasUsers && !inviteCode.trim()) {
      setError('Для регистрации через Telegram нужен код приглашения от преподавателя.');
      return;
    }
    setError(null);
    setTgStarting(true);
    try {
      if (mode === 'register') {
        setGuestGender(grammaticalGender);
      }
      const next = safeNextTarget();
      const res = await startTelegramAuth({
        purpose: mode === 'register' ? 'register' : 'login',
        inviteCode: mode === 'register' ? inviteCode.trim() : undefined,
        grammaticalGender: mode === 'register' ? grammaticalGender : undefined,
        next: next ?? undefined,
      });
      window.location.assign(res.authorizeUrl);
    } catch (err: unknown) {
      setTgStarting(false);
      setError(
        err instanceof ApiError
          ? err.message
          : 'Не получилось открыть вход через Telegram. Попробуйте ещё раз.',
      );
    }
  };

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await logoutUser();
      setCurrentUser(null);
      onAuthChange?.(null);
    } catch {
      setError('Не получилось выйти из аккаунта. Попробуйте ещё раз.');
    } finally {
      setLoggingOut(false);
    }
  };

  const handleNavClick = (to: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    navigate(to);
  };

  const applyDevAccount = (devEmail: string) => {
    setMode('login');
    setEmail(devEmail);
    setPassword('demo1234');
    setError(null);
  };

  return (
    <div className="auth-page">
      <a className="skip-link" href="#main-content">
        Перейти к содержанию
      </a>
      <div className="auth-shell page-enter">
        <div className="auth-top">
          <a href="/" className="wordmark" onClick={handleNavClick('/')}>
            <span className="wordmark__mark" aria-hidden="true" />
            <span>Математика</span>
          </a>
          <a href="/" className="btn btn--quiet auth-back" onClick={handleNavClick('/')}>
            <ArrowLeft size={16} aria-hidden="true" />
            <span>К материалам</span>
          </a>
        </div>

        <main id="main-content" className="sheet auth-card">
          {checking && mode !== 'reset' ? (
            <p className="meta" role="status" aria-live="polite">
              Проверяем сессию…
            </p>
          ) : mode === 'forgot' ? (
            <>
              <header className="auth-head">
                <h1 className="auth-title">Восстановление пароля</h1>
                <p className="auth-subtitle">
                  Укажите почту аккаунта. Если к ней привязан профиль, мы отправим ссылку для
                  смены пароля.
                </p>
              </header>

              {notice ? (
                <p className="notice" role="status" aria-live="polite">
                  {notice}
                </p>
              ) : null}

              {error ? (
                <p className="notice notice--error" role="alert" aria-live="polite">
                  {error}
                </p>
              ) : null}

              {!forgotSent ? (
                <form className="auth-form" onSubmit={handleForgotSubmit} noValidate>
                  <div className="field">
                    <label className="field__label" htmlFor={`${uid}-forgot-email`}>
                      Электронная почта
                    </label>
                    <input
                      ref={emailRef}
                      id={`${uid}-forgot-email`}
                      name="email"
                      type="email"
                      inputMode="email"
                      autoComplete="email"
                      spellCheck={false}
                      className="input"
                      placeholder="name@example.ru…"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      required
                    />
                  </div>

                  <button type="submit" className="btn btn--block" disabled={submitting}>
                    {submitting ? 'Отправляем ссылку…' : 'Отправить ссылку'}
                  </button>
                </form>
              ) : null}

              <a
                href="/login"
                className="btn btn--quiet btn--block"
                onClick={(event) => {
                  if (!isPlainLeftClick(event)) return;
                  event.preventDefault();
                  handleModeSwitch('login');
                }}
              >
                Вернуться ко входу
              </a>
            </>
          ) : mode === 'reset' ? (
            <>
              <header className="auth-head">
                <h1 className="auth-title">Новый пароль</h1>
                <p className="auth-subtitle">
                  Придумайте пароль не короче 8 символов. После смены все прежние сессии будут
                  завершены.
                </p>
              </header>

              {notice ? (
                <p className="notice" role="status" aria-live="polite">
                  {notice}
                </p>
              ) : null}

              {error ? (
                <p className="notice notice--error" role="alert" aria-live="polite">
                  {error}
                </p>
              ) : null}

              {resetDone ? (
                <a
                  href="/login"
                  className="btn btn--block"
                  onClick={(event) => {
                    if (!isPlainLeftClick(event)) return;
                    event.preventDefault();
                    handleModeSwitch('login');
                  }}
                >
                  Войти с новым паролем
                </a>
              ) : !resetToken.trim() ? (
                <div className="auth-form">
                  <p className="notice notice--error" role="alert">
                    Ссылка для сброса пароля неполная или устарела. Запросите новую ссылку.
                  </p>
                  <a
                    href="/forgot-password"
                    className="btn btn--block"
                    onClick={(event) => {
                      if (!isPlainLeftClick(event)) return;
                      event.preventDefault();
                      handleModeSwitch('forgot');
                    }}
                  >
                    Запросить новую ссылку
                  </a>
                  <a
                    href="/login"
                    className="btn btn--quiet btn--block"
                    onClick={(event) => {
                      if (!isPlainLeftClick(event)) return;
                      event.preventDefault();
                      handleModeSwitch('login');
                    }}
                  >
                    Вернуться ко входу
                  </a>
                </div>
              ) : (
                <>
                  <form className="auth-form" onSubmit={handleResetSubmit} noValidate>
                    <div className="field">
                      <label className="field__label" htmlFor={`${uid}-reset-password`}>
                        Новый пароль
                      </label>
                      <div className="auth-password-wrap">
                        <input
                          id={`${uid}-reset-password`}
                          name="password"
                          type={showPassword ? 'text' : 'password'}
                          autoComplete="new-password"
                          className="input auth-password-input"
                          placeholder="Не меньше 8 символов…"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          required
                        />
                        <button
                          type="button"
                          className="auth-password-toggle"
                          aria-label={showPassword ? 'Скрыть пароль' : 'Показать пароль'}
                          onClick={() => setShowPassword((v) => !v)}
                        >
                          {showPassword ? (
                            <EyeOff size={18} aria-hidden="true" />
                          ) : (
                            <Eye size={18} aria-hidden="true" />
                          )}
                        </button>
                      </div>
                    </div>

                    <div className="field">
                      <label className="field__label" htmlFor={`${uid}-reset-confirm`}>
                        Повторите новый пароль
                      </label>
                      <input
                        id={`${uid}-reset-confirm`}
                        name="confirmPassword"
                        type={showPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        className="input"
                        placeholder="Введите пароль ещё раз…"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        required
                      />
                    </div>

                    <button type="submit" className="btn btn--block" disabled={submitting}>
                      {submitting ? 'Сохраняем пароль…' : 'Сохранить новый пароль'}
                    </button>
                  </form>

                  <a
                    href="/login"
                    className="btn btn--quiet btn--block"
                    onClick={(event) => {
                      if (!isPlainLeftClick(event)) return;
                      event.preventDefault();
                      handleModeSwitch('login');
                    }}
                  >
                    Вернуться ко входу
                  </a>
                </>
              )}
            </>
          ) : currentUser ? (
            <div className="auth-signed">
              <h1 className="auth-title">Вы уже вошли</h1>
              <p className="auth-subtitle">
                {(() => {
                  const roleLabel = ROLE_LABELS[currentUser.role];
                  const trimmedName = currentUser.fullName.trim();
                  const identity =
                    trimmedName && trimmedName.toLowerCase() !== roleLabel.toLowerCase()
                      ? `${trimmedName} · ${roleLabel}`
                      : trimmedName || roleLabel;
                  const contact = isSyntheticTelegramEmail(currentUser.email)
                    ? currentUser.telegramUsername
                      ? `@${currentUser.telegramUsername}`
                      : 'Telegram'
                    : currentUser.email;
                  return `${identity} (${contact})`;
                })()}
              </p>
              <div className="auth-signed__actions">
                <a
                  href={defaultHomeForRole(currentUser.role)}
                  className="btn"
                  onClick={handleNavClick(defaultHomeForRole(currentUser.role))}
                >
                  {currentUser.role === 'student' ? 'Открыть мой план' : 'Кабинет преподавателя'}
                </a>
                <button
                  type="button"
                  className="btn btn--secondary"
                  disabled={loggingOut}
                  onClick={() => void handleLogout()}
                >
                  <LogOut size={16} aria-hidden="true" />
                  <span>{loggingOut ? 'Выходим…' : 'Выйти'}</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="auth-tabs" role="tablist" aria-label="Вход или регистрация">
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'login'}
                  className={`auth-tab${mode === 'login' ? ' auth-tab--active' : ''}`}
                  onClick={() => handleModeSwitch('login')}
                >
                  Вход
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'register'}
                  className={`auth-tab${mode === 'register' ? ' auth-tab--active' : ''}`}
                  onClick={() => handleModeSwitch('register')}
                >
                  Регистрация
                </button>
              </div>

              <header className="auth-head">
                <h1 className="auth-title">
                  {mode === 'login' ? 'Вход в кабинет' : 'Создание аккаунта'}
                </h1>
                <p className="auth-subtitle">
                  {mode === 'login'
                    ? 'Чтобы видеть учебный план, отправлять решения и получать комментарии преподавателя.'
                    : !hasUsers
                      ? 'Первый зарегистрированный аккаунт получит права администратора.'
                      : initialInviteCode
                        ? 'Завершите регистрацию по приглашению преподавателя.'
                        : publicSignupEnabled
                          ? 'Создайте аккаунт ученика бесплатно. Если преподаватель прислал код приглашения, его можно указать ниже.'
                          : 'Введите данные и код приглашения от преподавателя.'}
                </p>
              </header>

              {notice ? (
                <p className="notice" role="status" aria-live="polite">
                  {notice}
                </p>
              ) : null}

              {error ? (
                <p className="notice notice--error" role="alert" aria-live="polite">
                  {error}
                </p>
              ) : null}

              <form className="auth-form" onSubmit={handleSubmit} noValidate>
                {mode === 'register' ? (
                  <div className="field">
                    <label className="field__label" htmlFor={`${uid}-name`}>
                      Имя и фамилия
                    </label>
                    <input
                      id={`${uid}-name`}
                      name="fullName"
                      type="text"
                      autoComplete="name"
                      className="input"
                      placeholder="Софья Орлова…"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      required
                    />
                  </div>
                ) : null}

                <div className="field">
                  <label className="field__label" htmlFor={`${uid}-email`}>
                    Электронная почта
                  </label>
                  <input
                    ref={emailRef}
                    id={`${uid}-email`}
                    name="email"
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    spellCheck={false}
                    className="input"
                    placeholder="name@example.ru…"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                </div>

                <div className="field">
                  <label className="field__label" htmlFor={`${uid}-password`}>
                    Пароль
                  </label>
                  <div className="auth-password-wrap">
                    <input
                      id={`${uid}-password`}
                      name="password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                      className="input auth-password-input"
                      placeholder="Не меньше 6 символов…"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      required
                    />
                    <button
                      type="button"
                      className="auth-password-toggle"
                      aria-label={showPassword ? 'Скрыть пароль' : 'Показать пароль'}
                      onClick={() => setShowPassword((v) => !v)}
                    >
                      {showPassword ? (
                        <EyeOff size={18} aria-hidden="true" />
                      ) : (
                        <Eye size={18} aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                {mode === 'register' ? (
                  <div className="field">
                    <span className="field__label" id={`${uid}-gender`}>
                      Формы слов
                    </span>
                    <div
                      className="auth-gender-picker"
                      role="radiogroup"
                      aria-labelledby={`${uid}-gender`}
                    >
                      {GENDER_OPTIONS.map((opt) => {
                        const active = grammaticalGender === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            className={`auth-tab${active ? ' auth-tab--active' : ''}`}
                            onClick={() => setGrammaticalGender(opt.value)}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                    <p className="meta">
                      В заданиях: «{selfCheckLabels(grammaticalGender).alone}» · «
                      {selfCheckLabels(grammaticalGender).stuck}»
                    </p>
                  </div>
                ) : null}

                {mode === 'register' && hasUsers ? (
                  <div className="field">
                    <label className="field__label" htmlFor={`${uid}-invite`}>
                      {publicSignupEnabled && !initialInviteCode
                        ? 'Код приглашения от преподавателя — необязательно'
                        : 'Код приглашения'}
                    </label>
                    <input
                      id={`${uid}-invite`}
                      name="inviteCode"
                      type="text"
                      autoComplete="off"
                      spellCheck={false}
                      className="input"
                      placeholder={
                        publicSignupEnabled && !initialInviteCode
                          ? 'Код приглашения (если есть)'
                          : 'Код из ссылки'
                      }
                      value={inviteCode}
                      onChange={(e) => setInviteCode(e.target.value)}
                      required={!publicSignupEnabled}
                    />
                  </div>
                ) : null}

                <button type="submit" className="btn btn--block" disabled={submitting || tgStarting}>
                  {submitting
                    ? mode === 'login'
                      ? 'Входим…'
                      : 'Создаём аккаунт…'
                    : mode === 'login'
                      ? 'Войти'
                      : 'Зарегистрироваться'}
                </button>

                {mode === 'login' ? (
                  <a
                    href="/forgot-password"
                    className="btn btn--quiet auth-forgot-link"
                    onClick={(event) => {
                      if (!isPlainLeftClick(event)) return;
                      event.preventDefault();
                      handleModeSwitch('forgot');
                    }}
                  >
                    Забыли пароль?
                  </a>
                ) : null}
              </form>

              {tgEnabled ? (
                <div className="auth-oauth">
                  <div className="auth-divider" aria-hidden="true">
                    <span>или</span>
                  </div>
                  <button
                    type="button"
                    className="btn btn--secondary btn--block auth-telegram-btn"
                    disabled={tgStarting || submitting}
                    onClick={() => void handleTelegramStart()}
                  >
                    <TelegramIcon size={17} />
                    <span>
                      {tgStarting
                        ? 'Переходим в Telegram…'
                        : mode === 'login'
                          ? 'Войти через Telegram'
                          : 'Зарегистрироваться через Telegram'}
                    </span>
                  </button>
                </div>
              ) : null}

              {showDevHint ? (
                <div className="auth-dev">
                  <div className="auth-dev__head">
                    <p className="auth-dev__title">Тестовые аккаунты</p>
                    <span className="auth-dev__pass" translate="no">
                      пароль <code>demo1234</code>
                    </span>
                  </div>
                  <div className="auth-dev__list">
                    {DEV_ACCOUNTS.map((acc) => (
                      <button
                        key={acc.email}
                        type="button"
                        className="auth-dev__btn"
                        onClick={() => applyDevAccount(acc.email)}
                      >
                        <span className="auth-dev__role">{acc.label}</span>
                        <span className="meta" translate="no">
                          {acc.email}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
