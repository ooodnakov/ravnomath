import { useEffect, useId, useMemo, useState } from 'react';
import type { MouseEvent } from 'react';
import { BookOpen, ClipboardList, GraduationCap, LogOut, TrendingUp } from 'lucide-react';
import { isPlainLeftClick } from '../navigation';
import type { GrammaticalGender, Note } from '../types';
import { PushSettingsCard } from './PushSettingsCard';
import { fetchMyProfile } from './studentApi';
import type { PlatformUser } from './studentTypes';
import { isSyntheticTelegramEmail, telegramErrorMessage } from './telegramUi';
import { ProfileEmailSection } from './profile/ProfileEmailSection';
import { ProfileLessonNotesSection } from './profile/ProfileLessonNotesSection';
import { ProfileMcpTokensSection } from './profile/ProfileMcpTokensSection';
import { ProfilePersonalSection } from './profile/ProfilePersonalSection';
import { ProfileSectionNav } from './profile/ProfileSectionNav';
import { ProfileSecuritySection } from './profile/ProfileSecuritySection';
import { useCopyFeedback } from './profile/profileShared';
import type { ProfileNotice } from './profile/profileShared';
import { PROFILE_NAV_ITEMS, useSectionScrollSpy } from './profile/useSectionScrollSpy';
import './platform.css';
import './profile.css';

export interface ProfileViewProps {
  user: PlatformUser | null;
  guestGender: GrammaticalGender;
  notes: Note[];
  onUserUpdated: (user: PlatformUser) => void;
  onGuestGenderChange: (gender: GrammaticalGender) => void;
  onLogout: () => Promise<void> | void;
  onOpenNote: (noteId: string) => void;
  onNavigate: (to: string) => void;
}

export function ProfileView({
  user,
  guestGender,
  notes,
  onUserUpdated,
  onGuestGenderChange,
  onLogout,
  onOpenNote,
  onNavigate,
}: ProfileViewProps) {
  const uid = useId();
  const [profileNotice, setProfileNotice] = useState<ProfileNotice | null>(null);
  const [emailVerifyEnabled, setEmailVerifyEnabled] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  const { copiedKey, copyToClipboard } = useCopyFeedback();

  const navItems = useMemo(
    () =>
      PROFILE_NAV_ITEMS.filter(
        (item) =>
          Boolean(user) ||
          item.key === 'personal' ||
          item.key === 'notes' ||
          item.key === 'nav',
      ),
    [user],
  );

  const { activeSection, handleSectionSelect } = useSectionScrollSpy(navItems);

  // Refresh profile from server when signed in
  useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    fetchMyProfile(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setEmailVerifyEnabled(Boolean(res.emailVerificationEnabled));
        onUserUpdated(res.user);
      })
      .catch(() => {
        // Keep existing user prop if /api/me/profile is temporarily unavailable.
      });
    return () => controller.abort();
  }, [user?.id]);

  // Parse Telegram / email verification callback query notices
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const params = new URLSearchParams(window.location.search);
      const linked = params.get('tg_linked');
      const tgErr = params.get('tg_error');
      const emailVerified = params.get('email_verified');
      const emailErr = params.get('email_error');
      if (linked === '1') {
        setProfileNotice({
          tone: 'ok',
          text: 'Telegram подключён. Теперь можно входить через Telegram и получать уведомления.',
        });
        params.delete('tg_linked');
      } else if (tgErr) {
        setProfileNotice({
          tone: 'error',
          text: telegramErrorMessage(tgErr) || 'Не получилось подключить Telegram.',
        });
        params.delete('tg_error');
      } else if (emailVerified === '1') {
        setProfileNotice({
          tone: 'ok',
          text: 'Электронная почта подтверждена.',
        });
        params.delete('email_verified');
      } else if (emailErr) {
        setProfileNotice({
          tone: 'error',
          text: 'Ссылка подтверждения почты устарела или уже использована. Запросите новое письмо ниже.',
        });
        params.delete('email_error');
      } else {
        return;
      }
      const nextQuery = params.toString();
      const cleanUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash}`;
      window.history.replaceState(null, '', cleanUrl);
    } catch {
      // Ignore malformed query params.
    }
  }, []);

  const handleNavClick = (to: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    onNavigate(to);
  };

  const handleLogoutClick = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await onLogout();
    } finally {
      setLoggingOut(false);
    }
  };

  return (
    <div className="page page-enter student-catalog--embedded">
      <div className="wrap">
        <header className="student-intro">
          <h1>Профиль и настройки</h1>
          <p className="student-lead">
            {user
              ? 'Личные данные, формы слов в заданиях, безопасность и ваши заметки по урокам.'
              : 'Выберите удобные формы слов для самооценки и просматривайте заметки по урокам.'}
          </p>
        </header>

        <ProfileSectionNav
          items={navItems}
          activeKey={activeSection}
          variant="chips"
          onSelect={handleSectionSelect}
        />

        <div className="profile-layout">
          <ProfileSectionNav
            items={navItems}
            activeKey={activeSection}
            variant="rail"
            onSelect={handleSectionSelect}
          />

          <div className="profile-sections">
            <ProfilePersonalSection
              uid={uid}
              user={user}
              guestGender={guestGender}
              profileNotice={profileNotice}
              copiedKey={copiedKey}
              copyToClipboard={copyToClipboard}
              onProfileNotice={setProfileNotice}
              onUserUpdated={onUserUpdated}
              onGuestGenderChange={onGuestGenderChange}
              onEmailVerifyEnabledChange={setEmailVerifyEnabled}
              onNavClick={handleNavClick}
            />

            {user ? (
              <ProfileEmailSection
                uid={uid}
                user={user}
                emailVerifyEnabled={emailVerifyEnabled}
                onUserUpdated={onUserUpdated}
              />
            ) : null}

            {user ? <PushSettingsCard user={user} /> : null}

            {user ? (
              <ProfileMcpTokensSection
                uid={uid}
                user={user}
                copiedKey={copiedKey}
                copyToClipboard={copyToClipboard}
              />
            ) : null}

            {user ? <ProfileSecuritySection uid={uid} /> : null}

            <ProfileLessonNotesSection
              uid={uid}
              user={user}
              notes={notes}
              onOpenNote={onOpenNote}
              onNavClick={handleNavClick}
            />

            <section
              id="profile-section-nav"
              tabIndex={-1}
              className="sheet profile-card"
              aria-labelledby={`${uid}-nav-heading`}
            >
              <h2 id={`${uid}-nav-heading`} className="profile-card__title">
                Быстрые переходы
              </h2>
              <div className="profile-quick-links">
                {user ? (
                  <>
                    <a
                      href="/plan"
                      className="btn btn--secondary profile-quick-link"
                      onClick={handleNavClick('/plan')}
                    >
                      <ClipboardList size={16} aria-hidden="true" />
                      <span>Мой план</span>
                    </a>
                    <a
                      href="/mastery"
                      className="btn btn--secondary profile-quick-link"
                      onClick={handleNavClick('/mastery')}
                    >
                      <TrendingUp size={16} aria-hidden="true" />
                      <span>Прогресс</span>
                    </a>
                  </>
                ) : null}
                <a
                  href="/"
                  className="btn btn--secondary profile-quick-link"
                  onClick={handleNavClick('/')}
                >
                  <ClipboardList size={16} aria-hidden="true" />
                  <span>Задания</span>
                </a>
                <a
                  href="/notes"
                  className="btn btn--secondary profile-quick-link"
                  onClick={handleNavClick('/notes')}
                >
                  <BookOpen size={16} aria-hidden="true" />
                  <span>Уроки</span>
                </a>
                {user && (user.role === 'teacher' || user.role === 'admin') ? (
                  <a
                    href="/teacher"
                    className="btn btn--secondary profile-quick-link"
                    onClick={handleNavClick('/teacher')}
                  >
                    <GraduationCap size={16} aria-hidden="true" />
                    <span>Кабинет преподавателя</span>
                  </a>
                ) : null}
              </div>

              {user ? (
                <div className="profile-logout-row">
                  <span className="meta">
                    Вы вошли как{' '}
                    {isSyntheticTelegramEmail(user.email)
                      ? user.telegramUsername
                        ? `@${user.telegramUsername} (Telegram)`
                        : 'Telegram'
                      : user.email}
                  </span>
                  <button
                    type="button"
                    className="btn btn--secondary"
                    disabled={loggingOut}
                    onClick={() => void handleLogoutClick()}
                  >
                    <LogOut size={16} aria-hidden="true" />
                    <span>{loggingOut ? 'Выходим…' : 'Выйти'}</span>
                  </button>
                </div>
              ) : null}
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
