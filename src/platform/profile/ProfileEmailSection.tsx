import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Mail } from 'lucide-react';
import { ApiError } from '../../api';
import { getConfiguredSupportEmail } from '../hosts';
import { resendVerificationEmail, updateMyEmail, updateMyProfile } from '../studentApi';
import type { PlatformUser } from '../studentTypes';
import { isSyntheticTelegramEmail } from '../telegramUi';
import type { ProfileNotice } from './profileShared';

export interface ProfileEmailSectionProps {
  uid: string;
  user: PlatformUser;
  emailVerifyEnabled: boolean;
  onUserUpdated: (user: PlatformUser) => void;
}

export function ProfileEmailSection({
  uid,
  user,
  emailVerifyEnabled,
  onUserUpdated,
}: ProfileEmailSectionProps) {
  const [resendingEmail, setResendingEmail] = useState(false);
  const [newEmail, setNewEmail] = useState('');
  const [savingEmail, setSavingEmail] = useState(false);
  const [emailNotifications, setEmailNotifications] = useState<boolean>(
    user.emailNotifications !== false,
  );
  const [savingEmailPref, setSavingEmailPref] = useState(false);
  const [emailNotice, setEmailNotice] = useState<ProfileNotice | null>(null);

  useEffect(() => {
    setEmailNotifications(user.emailNotifications !== false);
  }, [user]);

  const handleResendVerificationEmail = async () => {
    if (resendingEmail) return;
    setResendingEmail(true);
    setEmailNotice(null);
    try {
      await resendVerificationEmail();
      setEmailNotice({
        tone: 'ok',
        text: `Письмо подтверждения отправлено на ${user.email}. Проверьте входящие и папку «Спам».`,
      });
    } catch (err: unknown) {
      setEmailNotice({
        tone: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Не получилось отправить письмо подтверждения. Попробуйте позже.',
      });
    } finally {
      setResendingEmail(false);
    }
  };

  const handleSaveEmail = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (savingEmail) return;
    const cleanEmail = newEmail.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setEmailNotice({ tone: 'error', text: 'Укажите корректный адрес электронной почты.' });
      return;
    }
    if (cleanEmail.endsWith('@telegram.local')) {
      setEmailNotice({ tone: 'error', text: 'Укажите настоящий адрес электронной почты.' });
      return;
    }

    setSavingEmail(true);
    setEmailNotice(null);
    try {
      const res = await updateMyEmail(cleanEmail);
      onUserUpdated(res.user);
      setNewEmail('');
      setEmailNotice({
        tone: 'ok',
        text: res.verificationEmailSent
          ? `Адрес обновлён на ${res.user.email}. Мы отправили письмо подтверждения — перейдите по ссылке из письма.`
          : `Адрес обновлён на ${res.user.email}.`,
      });
    } catch (err: unknown) {
      setEmailNotice({
        tone: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Не получилось обновить электронную почту. Попробуйте ещё раз.',
      });
    } finally {
      setSavingEmail(false);
    }
  };

  const handleToggleEmailNotifications = async (nextValue: boolean) => {
    if (savingEmailPref) return;
    const prevValue = emailNotifications;
    setEmailNotifications(nextValue);
    setSavingEmailPref(true);
    setEmailNotice(null);
    try {
      const res = await updateMyProfile({ emailNotifications: nextValue });
      onUserUpdated(res.user);
      setEmailNotifications(res.user.emailNotifications !== false);
      setEmailNotice({
        tone: 'ok',
        text: nextValue
          ? 'Уведомления на почту включены.'
          : 'Уведомления на почту отключены.',
      });
    } catch (err: unknown) {
      setEmailNotifications(prevValue);
      setEmailNotice({
        tone: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Не получилось обновить настройку уведомлений.',
      });
    } finally {
      setSavingEmailPref(false);
    }
  };

  const syntheticEmail = isSyntheticTelegramEmail(user.email);

  return (
    <section
      id="profile-section-email"
      tabIndex={-1}
      className="sheet profile-card"
      aria-labelledby={`${uid}-email-heading`}
    >
      <div className="profile-card__head">
        <div>
          <h2 id={`${uid}-email-heading`} className="profile-card__title">
            Почта и уведомления
          </h2>
          <p className="profile-card__lead">
            {syntheticEmail
              ? 'Привяжите электронную почту, чтобы получать письма о заданиях и проверках и при необходимости восстанавливать пароль.'
              : 'Управление адресом электронной почты и почтовыми уведомлениями.'}
          </p>
        </div>
        {syntheticEmail ? (
          <span className="status-pill status-pill--warn">Почта не привязана</span>
        ) : user.emailVerified ? (
          <span className="status-pill status-pill--success">Подтверждена</span>
        ) : (
          <span className="status-pill status-pill--warn">Не подтверждена</span>
        )}
      </div>

      {emailNotice ? (
        <p
          className={`notice${emailNotice.tone === 'error' ? ' notice--error' : ''}`}
          role={emailNotice.tone === 'error' ? 'alert' : 'status'}
          aria-live="polite"
        >
          {emailNotice.text}
        </p>
      ) : null}

      {!syntheticEmail && !user.emailVerified && emailVerifyEnabled ? (
        <div className="profile-telegram-box">
          <div className="profile-telegram-box__info">
            <div className="profile-telegram-box__title-row">
              <Mail size={16} aria-hidden="true" />
              <span className="profile-telegram-box__title">Подтверждение почты</span>
            </div>
            <p className="meta">
              Мы отправили ссылку на <span translate="no">{user.email}</span>
              {getConfiguredSupportEmail() ? (
                <>
                  {' '}
                  с адреса <span translate="no">{getConfiguredSupportEmail()}</span>
                </>
              ) : null}
              .
            </p>
          </div>
          <div className="profile-telegram-box__actions">
            <button
              type="button"
              className="btn btn--secondary profile-tg-btn"
              disabled={resendingEmail}
              onClick={() => void handleResendVerificationEmail()}
            >
              {resendingEmail ? 'Отправляем…' : 'Отправить письмо ещё раз'}
            </button>
          </div>
        </div>
      ) : null}

      <form className="profile-form" onSubmit={handleSaveEmail} noValidate>
        <div className="profile-inline-form">
          <div className="field profile-inline-form__field">
            <label className="field__label" htmlFor={`${uid}-new-email`}>
              {syntheticEmail ? 'Электронная почта' : 'Новый адрес электронной почты'}
            </label>
            <input
              id={`${uid}-new-email`}
              type="email"
              inputMode="email"
              autoComplete="email"
              spellCheck={false}
              maxLength={160}
              className="input"
              placeholder={syntheticEmail ? 'name@example.ru…' : user.email}
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              required
            />
          </div>
          <button
            type="submit"
            className="btn btn--secondary profile-inline-form__btn"
            disabled={savingEmail || !newEmail.trim()}
          >
            <Mail size={16} aria-hidden="true" />
            <span>
              {savingEmail
                ? 'Сохраняем…'
                : syntheticEmail
                  ? 'Привязать почту'
                  : 'Сменить почту'}
            </span>
          </button>
        </div>
        <p className="profile-field-hint">
          После сохранения на указанный адрес придёт письмо со ссылкой для подтверждения.
        </p>
      </form>

      <div className="profile-toggle-row">
        <label className="profile-toggle-label" htmlFor={`${uid}-email-notif`}>
          <input
            id={`${uid}-email-notif`}
            type="checkbox"
            className="profile-toggle-checkbox"
            checked={emailNotifications}
            disabled={savingEmailPref}
            onChange={(e) => void handleToggleEmailNotifications(e.target.checked)}
          />
          <span className="profile-toggle-text">
            <span className="profile-toggle-title">Получать уведомления на почту</span>
            <span className="meta">
              {syntheticEmail
                ? 'Письма начнут приходить после привязки и подтверждения почты.'
                : !user.emailVerified
                  ? 'Письма о заданиях и проверках начнут приходить после подтверждения почты.'
                  : 'Письма о новых заданиях, проверке работы и возврате на доработку.'}
            </span>
          </span>
        </label>
      </div>
    </section>
  );
}
