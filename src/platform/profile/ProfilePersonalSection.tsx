import { useEffect, useState } from 'react';
import type { FormEvent, MouseEvent } from 'react';
import { ChevronDown, LogIn, UserPlus } from 'lucide-react';
import { ApiError } from '../../api';
import { selfCheckLabels } from '../../format';
import type { GrammaticalGender } from '../../types';
import { setGuestGender } from '../genderPref';
import { updateMyProfile } from '../studentApi';
import type { PlatformUser } from '../studentTypes';
import { isSyntheticTelegramEmail } from '../telegramUi';
import { ProfileTelegramSection } from './ProfileTelegramSection';
import { ROLE_LABELS } from './profileShared';
import type { CopyToClipboardFn, ProfileNotice } from './profileShared';

const GENDER_OPTIONS: ReadonlyArray<{ value: GrammaticalGender; label: string }> = [
  { value: 'female', label: 'Женский' },
  { value: 'male', label: 'Мужской' },
  { value: 'neutral', label: 'Нейтральный' },
];

const GRADE_SUGGESTIONS = [
  '5 класс',
  '6 класс',
  '7 класс',
  '8 класс',
  '9 класс',
  '10 класс',
  '11 класс',
  'ОГЭ',
  'ЕГЭ',
];

const TIMEZONE_SUGGESTIONS = [
  'Europe/Kaliningrad',
  'Europe/Moscow',
  'Europe/Samara',
  'Asia/Yekaterinburg',
  'Asia/Omsk',
  'Asia/Krasnoyarsk',
  'Asia/Novosibirsk',
  'Asia/Irkutsk',
  'Asia/Vladivostok',
  'UTC',
];

function GenderPreview({ gender }: { gender: GrammaticalGender }) {
  const labels = selfCheckLabels(gender);
  return (
    <div className="profile-preview" aria-label="Пример кнопок самооценки">
      <span className="profile-preview__caption">
        Так будут выглядеть кнопки самооценки в карточках заданий
      </span>
      <div className="profile-preview__sheet">
        <div className="profile-preview__controls">
          <span className="profile-preview__hint-stub" aria-hidden="true">
            <span>Подсказка</span>
            <ChevronDown size={14} />
          </span>
          <div className="profile-preview__checks" aria-hidden="true">
            <span className="profile-preview__pill profile-preview__pill--active">
              {labels.alone}
            </span>
            <span className="profile-preview__pill">{labels.hint}</span>
            <span className="profile-preview__pill">{labels.stuck}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

export interface ProfilePersonalSectionProps {
  uid: string;
  user: PlatformUser | null;
  guestGender: GrammaticalGender;
  profileNotice: ProfileNotice | null;
  copiedKey: string | null;
  copyToClipboard: CopyToClipboardFn;
  onProfileNotice: (notice: ProfileNotice | null) => void;
  onUserUpdated: (user: PlatformUser) => void;
  onGuestGenderChange: (gender: GrammaticalGender) => void;
  onEmailVerifyEnabledChange: (enabled: boolean) => void;
  onNavClick: (to: string) => (event: MouseEvent<HTMLAnchorElement>) => void;
}

export function ProfilePersonalSection({
  uid,
  user,
  guestGender,
  profileNotice,
  copiedKey,
  copyToClipboard,
  onProfileNotice,
  onUserUpdated,
  onGuestGenderChange,
  onEmailVerifyEnabledChange,
  onNavClick,
}: ProfilePersonalSectionProps) {
  const [fullName, setFullName] = useState(user?.fullName ?? '');
  const [grade, setGrade] = useState(user?.grade ?? '');
  const [gender, setGender] = useState<GrammaticalGender>(
    user?.grammaticalGender ?? guestGender,
  );
  const [telegramContact, setTelegramContact] = useState(user?.telegramContact ?? '');
  const [timezone, setTimezone] = useState(user?.timezone ?? 'Europe/Moscow');
  const [savingProfile, setSavingProfile] = useState(false);

  useEffect(() => {
    if (user) {
      setFullName(user.fullName);
      setGrade(user.grade ?? '');
      setGender(user.grammaticalGender ?? 'neutral');
      setTelegramContact(user.telegramContact ?? '');
      setTimezone(user.timezone || 'Europe/Moscow');
    } else {
      setGender(guestGender);
    }
  }, [user, guestGender]);

  const handleGuestGenderSelect = (next: GrammaticalGender) => {
    setGender(next);
    setGuestGender(next);
    onGuestGenderChange(next);
    onProfileNotice({ tone: 'ok', text: 'Настройка форм слов сохранена в этом браузере.' });
  };

  const handleSaveProfile = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!user || savingProfile) return;

    const cleanName = fullName.trim();
    if (!cleanName) {
      onProfileNotice({ tone: 'error', text: 'Укажите имя и фамилию.' });
      return;
    }

    setSavingProfile(true);
    onProfileNotice(null);
    try {
      const cleanContact = telegramContact.trim();
      const cleanTz = timezone.trim() || 'Europe/Moscow';
      const response = await updateMyProfile({
        fullName: cleanName,
        grammaticalGender: gender,
        grade: grade.trim(),
        telegramContact: cleanContact,
        timezone: cleanTz,
      });
      onUserUpdated(response.user);
      onProfileNotice({ tone: 'ok', text: 'Профиль сохранён.' });
    } catch (err: unknown) {
      onProfileNotice({
        tone: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Не получилось сохранить профиль. Попробуйте ещё раз.',
      });
    } finally {
      setSavingProfile(false);
    }
  };

  const activeGender = user ? gender : guestGender;

  return (
    <section
      id="profile-section-personal"
      tabIndex={-1}
      className="sheet profile-card"
      aria-labelledby={`${uid}-personal-heading`}
    >
      <div className="profile-card__head">
        <div>
          <h2 id={`${uid}-personal-heading`} className="profile-card__title">
            Личные данные и формы слов
          </h2>
          <p className="profile-card__lead">
            {user
              ? 'Изменения применяются сразу во всех открытых вкладках с заданиями.'
              : 'Без входа настройка сохраняется в этом браузере.'}
          </p>
        </div>
        {user ? (
          <span className="status-pill status-pill--accent">{ROLE_LABELS[user.role]}</span>
        ) : (
          <span className="status-pill status-pill--neutral">Гостевой режим</span>
        )}
      </div>

      {user ? (
        <>
          <div className="profile-identity">
            <div className="profile-identity__info">
              <span className="profile-identity__name">{user.fullName}</span>
              <div className="profile-identity__meta meta">
                <span translate="no">
                  {isSyntheticTelegramEmail(user.email)
                    ? user.telegramUsername
                      ? `Telegram · @${user.telegramUsername}`
                      : 'Вход через Telegram'
                    : user.email}
                </span>
                {user.grade ? <span>· {user.grade}</span> : null}
                {!isSyntheticTelegramEmail(user.email) && user.emailVerified ? (
                  <span className="status-pill status-pill--success">Почта подтверждена</span>
                ) : null}
              </div>
            </div>
          </div>

          {profileNotice ? (
            <p
              className={`notice${profileNotice.tone === 'error' ? ' notice--error' : ''}`}
              role={profileNotice.tone === 'error' ? 'alert' : 'status'}
              aria-live="polite"
            >
              {profileNotice.text}
            </p>
          ) : null}

          <form className="profile-form" onSubmit={handleSaveProfile} noValidate>
            <div className="profile-grid">
              <div className="field">
                <label className="field__label" htmlFor={`${uid}-fullname`}>
                  Имя и фамилия
                </label>
                <input
                  id={`${uid}-fullname`}
                  type="text"
                  autoComplete="name"
                  className="input"
                  maxLength={120}
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  required
                />
              </div>

              <div className="field">
                <label className="field__label" htmlFor={`${uid}-grade`}>
                  Класс или экзамен
                </label>
                <input
                  id={`${uid}-grade`}
                  type="text"
                  list={`${uid}-grades`}
                  className="input"
                  maxLength={60}
                  placeholder="Например, 7 класс или ОГЭ"
                  value={grade}
                  onChange={(e) => setGrade(e.target.value)}
                />
                <datalist id={`${uid}-grades`}>
                  {GRADE_SUGGESTIONS.map((item) => (
                    <option key={item} value={item} />
                  ))}
                </datalist>
              </div>
            </div>

            <div className="field">
              <span className="field__label" id={`${uid}-gender-label`}>
                Формы слов в самооценке
              </span>
              <div
                className="gender-picker"
                role="radiogroup"
                aria-labelledby={`${uid}-gender-label`}
              >
                {GENDER_OPTIONS.map((opt) => {
                  const active = gender === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={`gender-picker__btn${active ? ' gender-picker__btn--active' : ''}`}
                      onClick={() => setGender(opt.value)}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <GenderPreview gender={gender} />

            <ProfileTelegramSection
              user={user}
              copiedKey={copiedKey}
              copyToClipboard={copyToClipboard}
              onProfileNotice={onProfileNotice}
              onUserUpdated={onUserUpdated}
              onEmailVerifyEnabledChange={onEmailVerifyEnabledChange}
            />

            <div className="profile-grid">
              <div className="field">
                <label className="field__label" htmlFor={`${uid}-telegram`}>
                  Контакт Telegram
                </label>
                <input
                  id={`${uid}-telegram`}
                  type="text"
                  className="input"
                  maxLength={64}
                  placeholder="Например, @username"
                  value={telegramContact}
                  onChange={(e) => setTelegramContact(e.target.value)}
                />
                <p className="field__hint">
                  Контакт для связи и отображения в профиле; для входа и уведомлений подключите
                  Telegram выше.
                </p>
              </div>

              <div className="field">
                <label className="field__label" htmlFor={`${uid}-timezone`}>
                  Часовой пояс
                </label>
                <input
                  id={`${uid}-timezone`}
                  type="text"
                  list={`${uid}-timezones`}
                  className="input"
                  maxLength={64}
                  placeholder="Europe/Moscow"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                />
                <datalist id={`${uid}-timezones`}>
                  {TIMEZONE_SUGGESTIONS.map((tz) => (
                    <option key={tz} value={tz} />
                  ))}
                </datalist>
              </div>
            </div>

            <div className="profile-actions">
              <button type="submit" className="btn" disabled={savingProfile}>
                {savingProfile ? 'Сохраняем…' : 'Сохранить'}
              </button>
            </div>
          </form>
        </>
      ) : (
        <>
          {profileNotice ? (
            <p className="notice" role="status" aria-live="polite">
              {profileNotice.text}
            </p>
          ) : null}

          <div className="field">
            <span className="field__label" id={`${uid}-guest-gender-label`}>
              Формы слов в самооценке
            </span>
            <div
              className="gender-picker"
              role="radiogroup"
              aria-labelledby={`${uid}-guest-gender-label`}
            >
              {GENDER_OPTIONS.map((opt) => {
                const active = activeGender === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={`gender-picker__btn${active ? ' gender-picker__btn--active' : ''}`}
                    onClick={() => handleGuestGenderSelect(opt.value)}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <GenderPreview gender={activeGender} />

          <div className="profile-guest-cta">
            <p className="profile-identity__name">Войдите, чтобы синхронизировать профиль</p>
            <p className="meta">
              С аккаунтом заметки по урокам, учебный план, прогресс по темам и настройки
              сохраняются на сервере и доступны с любого устройства.
            </p>
            <div className="profile-guest-cta__actions">
              <a
                href="/login"
                className="btn profile-quick-link"
                onClick={onNavClick('/login')}
              >
                <LogIn size={16} aria-hidden="true" />
                <span>Войти</span>
              </a>
              <a
                href="/register"
                className="btn btn--secondary profile-quick-link"
                onClick={onNavClick('/register')}
              >
                <UserPlus size={16} aria-hidden="true" />
                <span>Зарегистрироваться</span>
              </a>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
