import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { FormEvent, MouseEvent } from 'react';
import { ArrowLeft, Check, Eye, EyeOff, LogOut, ShieldCheck } from 'lucide-react';
import { ApiError } from '../api';
import { isPlainLeftClick, navigate } from '../navigation';
import {
  clearOAuthReturnUrl,
  fetchOAuthAuthorizeInfo,
  saveOAuthReturnUrl,
  submitOAuthDecision,
  type OAuthAuthorizeInfo,
} from './oauthApi';
import {
  fetchTelegramAuthConfig,
  loginUser,
  logoutUser,
  startTelegramAuth,
} from './studentApi';
import type { PlatformUser } from './studentTypes';
import { TelegramIcon, isSyntheticTelegramEmail } from './telegramUi';
import './platform.css';

const ROLE_LABELS: Record<PlatformUser['role'], string> = {
  student: 'Ученик',
  teacher: 'Преподаватель',
  admin: 'Администратор',
};

function defaultHomeForRole(role: PlatformUser['role']): string {
  return role === 'teacher' || role === 'admin' ? '/teacher' : '/plan';
}

export interface OAuthConsentViewProps {
  search: string;
}

export function OAuthConsentView({ search }: OAuthConsentViewProps) {
  const uid = useId();
  const params = useMemo(() => {
    const sp = new URLSearchParams(search);
    return {
      client_id: (sp.get('client_id') || '').trim(),
      redirect_uri: (sp.get('redirect_uri') || '').trim(),
      response_type: (sp.get('response_type') || '').trim(),
      state: sp.get('state') || '',
      code_challenge: (sp.get('code_challenge') || '').trim(),
      code_challenge_method: (sp.get('code_challenge_method') || '').trim(),
      scope: (sp.get('scope') || '').trim(),
      resource: (sp.get('resource') || '').trim(),
    };
  }, [search]);

  const hasCoreParams = Boolean(params.client_id && params.redirect_uri && params.code_challenge);

  const [checkingAuth, setCheckingAuth] = useState(true);
  const [user, setUser] = useState<PlatformUser | null>(null);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loggingIn, setLoggingIn] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [tgEnabled, setTgEnabled] = useState(false);
  const [tgStarting, setTgStarting] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  const [infoStatus, setInfoStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [info, setInfo] = useState<OAuthAuthorizeInfo | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);

  const [submittingDecision, setSubmittingDecision] = useState<'approve' | 'deny' | null>(null);
  const [decisionError, setDecisionError] = useState<string | null>(null);

  const emailRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    document.title = 'Доступ к аккаунту — Математика';
    return () => {
      document.title = 'Математика';
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/auth/me', {
      credentials: 'same-origin',
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as { user?: PlatformUser | null };
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        setUser(data?.user ?? null);
      })
      .catch(() => {
        // Keep user null so inline login form remains available.
      })
      .finally(() => {
        if (!controller.signal.aborted) setCheckingAuth(false);
      });

    fetchTelegramAuthConfig(controller.signal)
      .then((cfg) => {
        if (!controller.signal.aborted) setTgEnabled(cfg.enabled);
      })
      .catch(() => {
        // Hide Telegram option if config is unavailable.
      });

    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!user) {
      setInfo(null);
      setInfoStatus('idle');
      setInfoError(null);
      return;
    }

    clearOAuthReturnUrl();
    const controller = new AbortController();
    setInfoStatus('loading');
    setInfoError(null);
    setDecisionError(null);

    fetchOAuthAuthorizeInfo(search, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setInfo(data);
        setInfoStatus('ready');
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setInfo(null);
        setInfoStatus('error');
        setInfoError(
          err instanceof ApiError
            ? err.message
            : 'Не удалось проверить параметры запроса авторизации.',
        );
      });

    return () => controller.abort();
  }, [user, search]);

  const handleLinkClick = (event: MouseEvent<HTMLAnchorElement>, to: string) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    navigate(to);
  };

  const handleLoginSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (loggingIn) return;

    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setLoginError('Укажите электронную почту.');
      emailRef.current?.focus();
      return;
    }
    if (password.length < 6) {
      setLoginError('Пароль должен содержать не меньше 6 символов.');
      return;
    }

    setLoginError(null);
    setLoggingIn(true);
    try {
      const response = await loginUser(cleanEmail, password);
      clearOAuthReturnUrl();
      setPassword('');
      setUser(response.user);
    } catch (err: unknown) {
      setLoginError(
        err instanceof ApiError
          ? err.message
          : 'Не получилось выполнить вход. Попробуйте ещё раз.',
      );
    } finally {
      setLoggingIn(false);
    }
  };

  const handleTelegramLogin = async () => {
    if (tgStarting || loggingIn) return;
    setLoginError(null);
    setTgStarting(true);
    try {
      if (typeof window !== 'undefined') {
        saveOAuthReturnUrl(`${window.location.pathname}${window.location.search}`);
      }
      const { authorizeUrl } = await startTelegramAuth({ purpose: 'login' });
      window.location.assign(authorizeUrl);
    } catch (err: unknown) {
      clearOAuthReturnUrl();
      setLoginError(
        err instanceof ApiError
          ? err.message
          : 'Не получилось запустить вход через Telegram. Попробуйте ещё раз.',
      );
      setTgStarting(false);
    }
  };

  const handleSwitchAccount = async () => {
    if (loggingOut || submittingDecision) return;
    setLoggingOut(true);
    try {
      await logoutUser();
      setUser(null);
      setInfo(null);
      setInfoStatus('idle');
      setDecisionError(null);
    } catch {
      setDecisionError('Не удалось выйти из аккаунта. Попробуйте ещё раз.');
    } finally {
      setLoggingOut(false);
    }
  };

  const handleDecision = async (decision: 'approve' | 'deny') => {
    if (submittingDecision || !info) return;
    setDecisionError(null);
    setSubmittingDecision(decision);
    try {
      const { redirectUrl } = await submitOAuthDecision({
        decision,
        client_id: params.client_id,
        redirect_uri: params.redirect_uri,
        ...(params.state ? { state: params.state } : {}),
        code_challenge: params.code_challenge,
        code_challenge_method: params.code_challenge_method,
        ...(params.scope ? { scope: params.scope } : {}),
        ...(params.resource ? { resource: params.resource } : {}),
      });
      window.location.assign(redirectUrl);
    } catch (err: unknown) {
      setDecisionError(
        err instanceof ApiError
          ? err.message
          : 'Не получилось завершить авторизацию. Попробуйте ещё раз.',
      );
      setSubmittingDecision(null);
    }
  };

  const homeHref = user ? defaultHomeForRole(user.role) : '/';

  return (
    <div className="auth-page">
      <a className="skip-link" href="#main-content">
        Перейти к содержанию
      </a>
      <div className="auth-shell oauth-shell">
        <div className="auth-top">
          <a
            href={homeHref}
            className="btn btn--quiet auth-back"
            onClick={(e) => handleLinkClick(e, homeHref)}
          >
            <ArrowLeft size={16} aria-hidden="true" />
            <span>На главную</span>
          </a>
          <span className="wordmark">Математика</span>
        </div>

        <main id="main-content" className="sheet auth-card oauth-card">
          {checkingAuth ? (
            <p className="notice" role="status" aria-live="polite">
              Проверяем сессию…
            </p>
          ) : !user ? (
            !hasCoreParams ? (
              <div className="oauth-error-state">
                <div className="auth-head">
                  <h1 className="auth-title">Некорректный запрос доступа</h1>
                  <p className="auth-subtitle">
                    В ссылке авторизации не хватает обязательных параметров OAuth. Запустите
                    подключение заново из приложения.
                  </p>
                </div>
                <div className="oauth-actions">
                  <a
                    href="/"
                    className="btn btn--secondary"
                    onClick={(e) => handleLinkClick(e, '/')}
                  >
                    Вернуться в кабинет
                  </a>
                </div>
              </div>
            ) : (
              <>
                <div className="auth-head">
                  <h1 className="auth-title">Вход для подключения приложения</h1>
                  <p className="auth-subtitle">
                    Войдите в аккаунт «Математика», чтобы проверить запрашиваемые права и
                    подтвердить доступ по протоколу MCP.
                  </p>
                </div>

                {loginError ? (
                  <p className="notice notice--error" role="alert">
                    {loginError}
                  </p>
                ) : null}

                <form className="auth-form" onSubmit={handleLoginSubmit} noValidate>
                  <div className="field">
                    <label className="field__label" htmlFor={`${uid}-email`}>
                      Электронная почта
                    </label>
                    <input
                      ref={emailRef}
                      id={`${uid}-email`}
                      type="email"
                      autoComplete="email"
                      inputMode="email"
                      className="input"
                      placeholder="name@example.com"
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
                        type={showPassword ? 'text' : 'password'}
                        autoComplete="current-password"
                        className="input auth-password-input"
                        placeholder="Введите пароль"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required
                      />
                      <button
                        type="button"
                        className="auth-password-toggle"
                        aria-label={showPassword ? 'Скрыть пароль' : 'Показать пароль'}
                        aria-pressed={showPassword}
                        onClick={() => setShowPassword((prev) => !prev)}
                      >
                        {showPassword ? (
                          <EyeOff size={18} aria-hidden="true" />
                        ) : (
                          <Eye size={18} aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>

                  <button type="submit" className="btn" disabled={loggingIn || tgStarting}>
                    {loggingIn ? 'Входим…' : 'Войти и продолжить'}
                  </button>
                </form>

                {tgEnabled ? (
                  <div className="auth-oauth">
                    <div className="auth-divider" aria-hidden="true">
                      <span>или</span>
                    </div>
                    <button
                      type="button"
                      className="btn btn--secondary auth-telegram-btn"
                      disabled={tgStarting || loggingIn}
                      onClick={() => void handleTelegramLogin()}
                    >
                      <TelegramIcon size={17} />
                      <span>{tgStarting ? 'Переходим в Telegram…' : 'Войти через Telegram'}</span>
                    </button>
                  </div>
                ) : null}
              </>
            )
          ) : infoStatus === 'loading' || infoStatus === 'idle' ? (
            <p className="notice" role="status" aria-live="polite">
              Проверяем параметры подключения…
            </p>
          ) : infoStatus === 'error' || !info ? (
            <div className="oauth-error-state">
              <div className="auth-head">
                <h1 className="auth-title">Подключение недоступно</h1>
                <p className="auth-subtitle">
                  {infoError || 'Не удалось подтвердить параметры OAuth-запроса.'}
                </p>
              </div>
              <div className="oauth-actions">
                <a
                  href={homeHref}
                  className="btn btn--secondary"
                  onClick={(e) => handleLinkClick(e, homeHref)}
                >
                  Вернуться в кабинет
                </a>
              </div>
            </div>
          ) : (
            <>
              <div className="auth-head">
                <div className="oauth-badge-row">
                  <span className="status-pill status-pill--accent">
                    <ShieldCheck size={14} aria-hidden="true" />
                    <span>Подключение MCP</span>
                  </span>
                  <span className="status-pill status-pill--neutral">
                    {ROLE_LABELS[info.user.role]}
                  </span>
                </div>
                <h1 className="auth-title">Подключить «{info.client.clientName}»</h1>
                <p className="auth-subtitle">
                  Приложение запрашивает доступ к вашему аккаунту «Математика» через MCP-сервер.
                </p>
              </div>

              <div className="oauth-meta-card">
                <div className="oauth-meta-row">
                  <span className="oauth-meta-term">Приложение</span>
                  <span className="oauth-meta-val">{info.client.clientName}</span>
                </div>
                <div className="oauth-meta-row">
                  <span className="oauth-meta-term">Адрес возврата</span>
                  <span className="oauth-meta-val">
                    <code className="oauth-code" translate="no">
                      {info.client.redirectHost}
                    </code>
                  </span>
                </div>
                <div className="oauth-meta-row oauth-meta-row--account">
                  <div className="oauth-meta-account__who">
                    <span className="oauth-meta-term">Аккаунт</span>
                    <div className="oauth-meta-account__identity">
                      <span className="oauth-meta-account__name">{info.user.fullName}</span>
                      {info.user.email && !isSyntheticTelegramEmail(info.user.email) ? (
                        <span className="oauth-meta-account__email" translate="no">
                          {info.user.email}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn--quiet oauth-switch-btn"
                    disabled={loggingOut || submittingDecision !== null}
                    onClick={() => void handleSwitchAccount()}
                  >
                    <LogOut size={15} aria-hidden="true" />
                    <span>{loggingOut ? 'Выходим…' : 'Сменить'}</span>
                  </button>
                </div>
              </div>

              <div className="oauth-perms">
                <h2 className="oauth-perms__title">Какие права получит приложение</h2>
                <ul className="oauth-perms__list">
                  {info.permissions.map((perm) => (
                    <li key={perm} className="oauth-perms__item">
                      <span className="oauth-perms__mark" aria-hidden="true">
                        <Check size={14} />
                      </span>
                      <span>{perm}</span>
                    </li>
                  ))}
                </ul>
                <p className="meta">
                  Вы сможете отключить это приложение в любой момент на странице «Профиль».
                </p>
              </div>

              {decisionError ? (
                <p className="notice notice--error" role="alert">
                  {decisionError}
                </p>
              ) : null}

              <div className="oauth-actions">
                <button
                  type="button"
                  className="btn oauth-actions__btn"
                  disabled={submittingDecision !== null || loggingOut}
                  onClick={() => void handleDecision('approve')}
                >
                  {submittingDecision === 'approve' ? 'Перенаправляем…' : 'Разрешить доступ'}
                </button>
                <button
                  type="button"
                  className="btn btn--secondary oauth-actions__btn"
                  disabled={submittingDecision !== null || loggingOut}
                  onClick={() => void handleDecision('deny')}
                >
                  {submittingDecision === 'deny' ? 'Отклоняем…' : 'Отклонить'}
                </button>
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
