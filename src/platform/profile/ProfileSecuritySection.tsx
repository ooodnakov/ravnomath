import { useState } from 'react';
import type { FormEvent } from 'react';
import { Eye, EyeOff, Shield } from 'lucide-react';
import { ApiError } from '../../api';
import { changePassword } from '../studentApi';
import type { ProfileNotice } from './profileShared';

export interface ProfileSecuritySectionProps {
  uid: string;
}

export function ProfileSecuritySection({ uid }: ProfileSecuritySectionProps) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [passwordNotice, setPasswordNotice] = useState<ProfileNotice | null>(null);

  const handleChangePassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (savingPassword) return;

    if (!currentPassword) {
      setPasswordNotice({ tone: 'error', text: 'Введите текущий пароль.' });
      return;
    }
    if (newPassword.length < 6) {
      setPasswordNotice({
        tone: 'error',
        text: 'Новый пароль должен содержать не меньше 6 символов.',
      });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordNotice({ tone: 'error', text: 'Новый пароль и подтверждение не совпадают.' });
      return;
    }

    setSavingPassword(true);
    setPasswordNotice(null);
    try {
      await changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordNotice({
        tone: 'ok',
        text: 'Пароль обновлён. Остальные активные сессии завершены.',
      });
    } catch (err: unknown) {
      setPasswordNotice({
        tone: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Не получилось сменить пароль. Проверьте текущий пароль и попробуйте снова.',
      });
    } finally {
      setSavingPassword(false);
    }
  };

  return (
    <section
      id="profile-section-security"
      tabIndex={-1}
      className="sheet profile-card"
      aria-labelledby={`${uid}-security-heading`}
    >
      <div className="profile-card__head">
        <div>
          <h2 id={`${uid}-security-heading`} className="profile-card__title">
            Безопасность
          </h2>
          <p className="profile-card__lead">
            Смена пароля завершит вход на остальных устройствах, сохранив текущую сессию.
          </p>
        </div>
        <Shield size={18} className="muted" aria-hidden="true" />
      </div>

      {passwordNotice ? (
        <p
          className={`notice${passwordNotice.tone === 'error' ? ' notice--error' : ''}`}
          role={passwordNotice.tone === 'error' ? 'alert' : 'status'}
          aria-live="polite"
        >
          {passwordNotice.text}
        </p>
      ) : null}

      <form className="profile-form" onSubmit={handleChangePassword} noValidate>
        <div className="field">
          <label className="field__label" htmlFor={`${uid}-cur-pass`}>
            Текущий пароль
          </label>
          <div className="auth-password-wrap">
            <input
              id={`${uid}-cur-pass`}
              type={showCurrentPassword ? 'text' : 'password'}
              autoComplete="current-password"
              className="input auth-password-input"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              required
            />
            <button
              type="button"
              className="auth-password-toggle"
              aria-label={showCurrentPassword ? 'Скрыть текущий пароль' : 'Показать текущий пароль'}
              onClick={() => setShowCurrentPassword((v) => !v)}
            >
              {showCurrentPassword ? (
                <EyeOff size={18} aria-hidden="true" />
              ) : (
                <Eye size={18} aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        <div className="profile-grid">
          <div className="field">
            <label className="field__label" htmlFor={`${uid}-new-pass`}>
              Новый пароль
            </label>
            <div className="auth-password-wrap">
              <input
                id={`${uid}-new-pass`}
                type={showNewPassword ? 'text' : 'password'}
                autoComplete="new-password"
                className="input auth-password-input"
                placeholder="Не меньше 6 символов"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                required
              />
              <button
                type="button"
                className="auth-password-toggle"
                aria-label={showNewPassword ? 'Скрыть новый пароль' : 'Показать новый пароль'}
                onClick={() => setShowNewPassword((v) => !v)}
              >
                {showNewPassword ? (
                  <EyeOff size={18} aria-hidden="true" />
                ) : (
                  <Eye size={18} aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          <div className="field">
            <label className="field__label" htmlFor={`${uid}-confirm-pass`}>
              Повторите новый пароль
            </label>
            <input
              id={`${uid}-confirm-pass`}
              type={showNewPassword ? 'text' : 'password'}
              autoComplete="new-password"
              className="input"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              required
            />
          </div>
        </div>

        <div className="profile-actions">
          <button type="submit" className="btn btn--secondary" disabled={savingPassword}>
            {savingPassword ? 'Обновляем пароль…' : 'Сменить пароль'}
          </button>
        </div>
      </form>
    </section>
  );
}
