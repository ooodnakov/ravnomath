import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { FormEvent, MouseEvent } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Copy,
  Eye,
  EyeOff,
  GraduationCap,
  KeyRound,
  LogIn,
  LogOut,
  Mail,
  NotebookPen,
  RefreshCw,
  Shield,
  Trash2,
  TrendingUp,
  UserPlus,
  UserRound,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { ApiError } from '../api';
import { formatDate, formatDateTime, lessonNoteCountLabel, selfCheckLabels } from '../format';
import { MathText } from '../math/MathText';
import { isPlainLeftClick } from '../navigation';
import {
  GUEST_LESSON_NOTES_EVENT,
  listAllGuestLessonNotes,
} from '../notes/lessonNotesStorage';
import type { GrammaticalGender, Note } from '../types';
import { setGuestGender } from './genderPref';
import { getConfiguredSupportEmail, getDefaultMcpEndpoint } from './hosts';
import { OAuthConnectionsPanel } from './OAuthConnectionsPanel';
import { PushSettingsCard } from './PushSettingsCard';
import {
  changePassword,
  createMyMcpToken,
  deleteMyMcpToken,
  fetchMyLessonNotes,
  fetchMyMcpTokens,
  fetchMyProfile,
  fetchTelegramAuthConfig,
  requestTelegramLinkCode,
  resendVerificationEmail,
  sendTelegramTestMessage,
  startTelegramAuth,
  unlinkTelegram,
  updateMyEmail,
  updateMyProfile,
} from './studentApi';
import type { TelegramLinkCodeResponse } from './studentApi';
import type { LessonNote, PersonalMcpToken, PlatformUser } from './studentTypes';
import {
  TelegramBotCapabilitiesNote,
  TelegramIcon,
  isSyntheticTelegramEmail,
  telegramErrorMessage,
} from './telegramUi';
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

const ROLE_LABELS: Record<PlatformUser['role'], string> = {
  student: 'Ученик',
  teacher: 'Преподаватель',
  admin: 'Администратор',
};

const MCP_SCOPE_DESCRIPTIONS: Record<PlatformUser['role'], string> = {
  student:
    'Подключите ИИ-помощника к вашему личному кабинету. Ключ открывает только ваши данные: учебный план, назначенные задания без ответов и критериев, историю проверок, освоение тем, уроки и личные заметки.',
  teacher:
    'Подключите ИИ-помощника к вашему кабинету преподавателя. Ключ открывает доступ только к вашим ученикам, очереди проверки, учебным планам, работам и банку заданий.',
  admin:
    'Подключите ИИ-помощника с правами администратора. Ключ открывает полный доступ к материалам, работам, ученикам и учебным планам платформы.',
};

function buildMcpConfigSnippet(endpoint: string, token: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        anymath: {
          url: endpoint,
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      },
    },
    null,
    2,
  );
}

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

type ProfileSectionKey = 'personal' | 'email' | 'mcp' | 'security' | 'notes' | 'nav';

type ProfileNavGroupId = 'account' | 'tools' | 'study';

interface ProfileNavItem {
  key: ProfileSectionKey;
  label: string;
  group: ProfileNavGroupId;
  icon: LucideIcon;
}

const PROFILE_NAV_GROUPS: ReadonlyArray<{ id: ProfileNavGroupId; label: string }> = [
  { id: 'account', label: 'Аккаунт' },
  { id: 'tools', label: 'Инструменты' },
  { id: 'study', label: 'Учёба' },
];

const PROFILE_NAV_ITEMS: ReadonlyArray<ProfileNavItem> = [
  { key: 'personal', label: 'Личные данные', group: 'account', icon: UserRound },
  { key: 'email', label: 'Почта и уведомления', group: 'account', icon: Mail },
  { key: 'security', label: 'Безопасность', group: 'account', icon: Shield },
  { key: 'mcp', label: 'Ключи доступа MCP', group: 'tools', icon: KeyRound },
  { key: 'notes', label: 'Заметки по урокам', group: 'study', icon: NotebookPen },
  { key: 'nav', label: 'Быстрые переходы', group: 'study', icon: ArrowUpRight },
];

function findScrollContainer(element: HTMLElement | null): HTMLElement | null {
  if (!element) return null;
  let node: HTMLElement | null = element.parentElement;
  while (node) {
    const { overflowY } = window.getComputedStyle(node);
    if (
      (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
      node.scrollHeight > node.clientHeight + 1
    ) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

function ProfileSectionNav({
  items,
  activeKey,
  variant,
  onSelect,
}: {
  items: ReadonlyArray<ProfileNavItem>;
  activeKey: ProfileSectionKey;
  variant: 'rail' | 'chips';
  onSelect: (key: ProfileSectionKey) => void;
}) {
  if (items.length === 0) return null;

  if (variant === 'chips') {
    return (
      <nav className="profile-chips" aria-label="Разделы настроек">
        {items.map((item) => {
          const Icon = item.icon;
          const active = item.key === activeKey;
          return (
            <button
              key={item.key}
              type="button"
              className={`profile-chip${active ? ' profile-chip--active' : ''}`}
              aria-current={active ? 'true' : undefined}
              onClick={() => onSelect(item.key)}
            >
              <Icon size={15} aria-hidden="true" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>
    );
  }

  return (
    <nav className="profile-rail" aria-label="Разделы настроек">
      <p className="profile-rail__title">Настройки</p>
      {PROFILE_NAV_GROUPS.map((group) => {
        const groupItems = items.filter((item) => item.group === group.id);
        if (groupItems.length === 0) return null;
        return (
          <div key={group.id} className="profile-rail__group">
            <p className="profile-rail__group-label">{group.label}</p>
            <ul className="profile-rail__list">
              {groupItems.map((item) => {
                const Icon = item.icon;
                const active = item.key === activeKey;
                return (
                  <li key={item.key}>
                    <button
                      type="button"
                      className={`profile-rail__item${active ? ' profile-rail__item--active' : ''}`}
                      aria-current={active ? 'true' : undefined}
                      onClick={() => onSelect(item.key)}
                    >
                      <Icon size={16} aria-hidden="true" />
                      <span>{item.label}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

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
  const [activeSection, setActiveSection] = useState<ProfileSectionKey>('personal');
  const navLockRef = useRef(0);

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

  const handleSectionSelect = useCallback((key: ProfileSectionKey) => {
    setActiveSection(key);
    navLockRef.current = Date.now() + 700;
    if (typeof window === 'undefined') return;
    const target = document.getElementById(`profile-section-${key}`);
    if (!target) return;
    const reduceMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    window.requestAnimationFrame(() => target.focus({ preventScroll: true }));
  }, []);

  useEffect(() => {
    if (navItems.length === 0) return;

    type SectionEntry = { key: ProfileSectionKey; element: HTMLElement };
    const collect = (): SectionEntry[] => {
      const result: SectionEntry[] = [];
      for (const item of navItems) {
        const element = document.getElementById(`profile-section-${item.key}`);
        if (element) result.push({ key: item.key, element });
      }
      return result;
    };

    let entries = collect();
    if (entries.length === 0) return;
    let scroller = findScrollContainer(entries[0].element);
    let rafId: number | null = null;

    const update = () => {
      if (Date.now() < navLockRef.current) return;
      if (entries.length === 0 || !entries[0].element.isConnected) {
        entries = collect();
        if (entries.length === 0) return;
        scroller = findScrollContainer(entries[0].element);
      } else if (scroller && !scroller.isConnected) {
        scroller = findScrollContainer(entries[0].element);
      }

      const threshold = (scroller ? scroller.getBoundingClientRect().top : 0) + 80;

      let next = entries[0].key;
      let bestTop = Number.NEGATIVE_INFINITY;
      for (const { key, element } of entries) {
        const top = element.getBoundingClientRect().top;
        if (top - threshold <= 0 && top > bestTop) {
          bestTop = top;
          next = key;
        }
      }

      const atBottom = scroller
        ? scroller.scrollHeight > scroller.clientHeight + 8 &&
          scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4
        : document.documentElement.scrollHeight > window.innerHeight + 8 &&
          window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 4;
      if (atBottom) next = entries[entries.length - 1].key;

      setActiveSection((current) => (current === next ? current : next));
    };

    const scheduleUpdate = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        update();
      });
    };

    update();
    document.addEventListener('scroll', scheduleUpdate, { capture: true, passive: true });
    window.addEventListener('resize', scheduleUpdate);
    return () => {
      document.removeEventListener('scroll', scheduleUpdate, true);
      window.removeEventListener('resize', scheduleUpdate);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };
  }, [navItems]);

  // Profile form state (authenticated)
  const [fullName, setFullName] = useState(user?.fullName ?? '');
  const [grade, setGrade] = useState(user?.grade ?? '');
  const [gender, setGender] = useState<GrammaticalGender>(
    user?.grammaticalGender ?? guestGender,
  );
  const [telegramContact, setTelegramContact] = useState(user?.telegramContact ?? '');
  const [timezone, setTimezone] = useState(user?.timezone ?? 'Europe/Moscow');

  const [savingProfile, setSavingProfile] = useState(false);
  const [profileNotice, setProfileNotice] = useState<{
    tone: 'ok' | 'error';
    text: string;
  } | null>(null);
  const [tgConfig, setTgConfig] = useState({ enabled: false, botNotificationsEnabled: false });
  const [tgBusy, setTgBusy] = useState<'link' | 'bot-code' | 'check' | 'unlink' | 'test' | null>(
    null,
  );
  const [tgLinkCode, setTgLinkCode] = useState<TelegramLinkCodeResponse | null>(null);
  const [tgLinkNotice, setTgLinkNotice] = useState<{
    tone: 'ok' | 'error';
    text: string;
  } | null>(null);
  const [emailVerifyEnabled, setEmailVerifyEnabled] = useState(false);
  const [resendingEmail, setResendingEmail] = useState(false);

  // Email change/binding & notification preference state
  const [newEmail, setNewEmail] = useState('');
  const [savingEmail, setSavingEmail] = useState(false);
  const [emailNotifications, setEmailNotifications] = useState<boolean>(
    user?.emailNotifications !== false,
  );
  const [savingEmailPref, setSavingEmailPref] = useState(false);
  const [emailNotice, setEmailNotice] = useState<{
    tone: 'ok' | 'error';
    text: string;
  } | null>(null);

  // Personal MCP keys state (all roles)
  const [mcpTokens, setMcpTokens] = useState<PersonalMcpToken[]>([]);
  const [mcpEndpoint, setMcpEndpoint] = useState(() => getDefaultMcpEndpoint());
  const [mcpStatus, setMcpStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [mcpError, setMcpError] = useState('');
  const [mcpReloadToken, setMcpReloadToken] = useState(0);
  const [mcpLabel, setMcpLabel] = useState('');
  const [creatingMcpToken, setCreatingMcpToken] = useState(false);
  const [deletingMcpId, setDeletingMcpId] = useState<string | null>(null);
  const [confirmDeleteMcpId, setConfirmDeleteMcpId] = useState<string | null>(null);
  const [freshMcpToken, setFreshMcpToken] = useState<{
    label: string;
    token: string;
    endpoint: string;
  } | null>(null);
  const [mcpNotice, setMcpNotice] = useState<{
    tone: 'ok' | 'error';
    text: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    };
  }, []);

  const copyToClipboard = useCallback(
    async (key: string, value: string, onError?: (message: string) => void) => {
      try {
        await navigator.clipboard.writeText(value);
        setCopiedKey(key);
        if (copiedTimerRef.current !== null) {
          window.clearTimeout(copiedTimerRef.current);
        }
        copiedTimerRef.current = window.setTimeout(() => {
          copiedTimerRef.current = null;
          setCopiedKey((cur) => (cur === key ? null : cur));
        }, 2200);
      } catch {
        const message = 'Не получилось скопировать в буфер обмена. Выделите текст вручную.';
        if (onError) {
          onError(message);
        } else {
          setMcpNotice({
            tone: 'error',
            text: message,
          });
        }
      }
    },
    [],
  );

  // Password form state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [passwordNotice, setPasswordNotice] = useState<{
    tone: 'ok' | 'error';
    text: string;
  } | null>(null);

  // Personal lesson notes state
  const [lessonNotes, setLessonNotes] = useState<LessonNote[]>([]);
  const [lessonNotesStatus, setLessonNotesStatus] = useState<'loading' | 'ready' | 'error'>(
    'loading',
  );
  const [lessonNotesError, setLessonNotesError] = useState('');
  const [notesReloadToken, setNotesReloadToken] = useState(0);
  const [loggingOut, setLoggingOut] = useState(false);

  const lessonMetaById = useMemo(() => {
    const map = new Map<string, { title: string; topic: string }>();
    for (const note of notes) {
      map.set(note.id, { title: note.title, topic: note.topic });
    }
    return map;
  }, [notes]);

  // Sync form state with prop changes
  useEffect(() => {
    if (user) {
      setFullName(user.fullName);
      setGrade(user.grade ?? '');
      setGender(user.grammaticalGender ?? 'neutral');
      setTelegramContact(user.telegramContact ?? '');
      setTimezone(user.timezone || 'Europe/Moscow');
      setEmailNotifications(user.emailNotifications !== false);
      if (user.telegramId) {
        setTgLinkCode(null);
        setTgLinkNotice(null);
      }
    } else {
      setGender(guestGender);
      setTgLinkCode(null);
      setTgLinkNotice(null);
    }
  }, [user, guestGender]);

  // Refresh profile from server when signed in
  useEffect(() => {
    setTgLinkCode(null);
    setTgLinkNotice(null);
    if (!user) return;
    const controller = new AbortController();
    fetchMyProfile(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setFullName(res.user.fullName);
        setGrade(res.user.grade ?? '');
        setGender(res.user.grammaticalGender ?? 'neutral');
        setTelegramContact(res.user.telegramContact ?? '');
        setTimezone(res.user.timezone || 'Europe/Moscow');
        setEmailNotifications(res.user.emailNotifications !== false);
        setEmailVerifyEnabled(Boolean(res.emailVerificationEnabled));
        onUserUpdated(res.user);
      })
      .catch(() => {
        // Keep existing user prop if /api/me/profile is temporarily unavailable.
      });
    return () => controller.abort();
  }, [user?.id]);

  // Load personal MCP tokens for any signed-in user
  useEffect(() => {
    if (!user) {
      setMcpTokens([]);
      setMcpStatus('ready');
      setMcpError('');
      setFreshMcpToken(null);
      return;
    }
    const controller = new AbortController();
    setMcpStatus('loading');
    setMcpError('');
    fetchMyMcpTokens(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setMcpTokens(res.tokens);
        if (res.endpoint) setMcpEndpoint(res.endpoint);
        setMcpStatus('ready');
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setMcpError(
          err instanceof ApiError
            ? err.message
            : 'Не получилось загрузить ключи доступа MCP.',
        );
        setMcpStatus('error');
      });
    return () => controller.abort();
  }, [user?.id, mcpReloadToken]);

  // Load Telegram OIDC/bot availability & parse callback query notices
  useEffect(() => {
    const controller = new AbortController();
    fetchTelegramAuthConfig(controller.signal)
      .then((cfg) => {
        if (!controller.signal.aborted) setTgConfig(cfg);
      })
      .catch(() => {
        // Ignore non-critical config fetch errors.
      });
    return () => controller.abort();
  }, []);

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

  // Load personal lesson notes from localStorage for guests
  useEffect(() => {
    if (user) return;
    const refreshLocal = () => {
      setLessonNotes(listAllGuestLessonNotes(lessonMetaById));
      setLessonNotesStatus('ready');
      setLessonNotesError('');
    };
    refreshLocal();
    const onLocalChange = () => refreshLocal();
    const onStorage = (event: StorageEvent) => {
      if (!event.key || event.key.startsWith('anymath-lesson-notes:')) {
        refreshLocal();
      }
    };
    window.addEventListener(GUEST_LESSON_NOTES_EVENT, onLocalChange);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(GUEST_LESSON_NOTES_EVENT, onLocalChange);
      window.removeEventListener('storage', onStorage);
    };
  }, [user?.id, lessonMetaById]);

  // Load personal lesson notes from API for signed-in users (independent of lessonMetaById)
  useEffect(() => {
    if (!user) return;

    const controller = new AbortController();
    setLessonNotesStatus('loading');
    setLessonNotesError('');

    fetchMyLessonNotes(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setLessonNotes(res.notes);
        setLessonNotesStatus('ready');
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setLessonNotesError(
          err instanceof ApiError
            ? err.message
            : 'Не получилось загрузить личные заметки по урокам.',
        );
        setLessonNotesStatus('error');
      });

    return () => controller.abort();
  }, [user?.id, notesReloadToken]);

  const handleGuestGenderSelect = (next: GrammaticalGender) => {
    setGender(next);
    setGuestGender(next);
    onGuestGenderChange(next);
    setProfileNotice({ tone: 'ok', text: 'Настройка форм слов сохранена в этом браузере.' });
  };

  const handleSaveProfile = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!user || savingProfile) return;

    const cleanName = fullName.trim();
    if (!cleanName) {
      setProfileNotice({ tone: 'error', text: 'Укажите имя и фамилию.' });
      return;
    }

    setSavingProfile(true);
    setProfileNotice(null);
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
      setProfileNotice({ tone: 'ok', text: 'Профиль сохранён.' });
    } catch (err: unknown) {
      setProfileNotice({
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

  const handleLinkTelegram = async () => {
    if (!user || tgBusy) return;
    setTgBusy('link');
    setProfileNotice(null);
    setTgLinkNotice(null);
    try {
      const res = await startTelegramAuth({ purpose: 'link' });
      window.location.assign(res.authorizeUrl);
    } catch (err: unknown) {
      setTgBusy(null);
      setProfileNotice({
        tone: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Не получилось открыть привязку Telegram. Попробуйте ещё раз.',
      });
    }
  };

  const handleRequestTelegramLinkCode = async () => {
    if (!user || tgBusy) return;
    setTgBusy('bot-code');
    setProfileNotice(null);
    setTgLinkNotice(null);
    try {
      const res = await requestTelegramLinkCode();
      setTgLinkCode(res);
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 409) {
        try {
          const refreshed = await fetchMyProfile();
          setEmailVerifyEnabled(Boolean(refreshed.emailVerificationEnabled));
          onUserUpdated(refreshed.user);
          if (refreshed.user.telegramId) {
            setTgLinkCode(null);
            setProfileNotice({
              tone: 'ok',
              text: 'Telegram уже привязан к вашему аккаунту.',
            });
            return;
          }
        } catch {
          // Fall through to showing the server error message.
        }
      }
      setProfileNotice({
        tone: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Не получилось создать ссылку для привязки бота. Попробуйте ещё раз.',
      });
    } finally {
      setTgBusy(null);
    }
  };

  const handleCheckTelegramLink = async () => {
    if (!user || tgBusy) return;
    setTgBusy('check');
    setProfileNotice(null);
    setTgLinkNotice(null);
    try {
      const res = await fetchMyProfile();
      setEmailVerifyEnabled(Boolean(res.emailVerificationEnabled));
      onUserUpdated(res.user);
      if (res.user.telegramId) {
        setTgLinkCode(null);
        setTgLinkNotice(null);
        setProfileNotice({
          tone: 'ok',
          text: tgConfig.enabled
            ? 'Telegram подключён. Теперь можно входить через Telegram, получать уведомления и работать с ботом.'
            : 'Telegram привязан к аккаунту. Теперь доступны уведомления и команды бота.',
        });
      } else {
        setTgLinkNotice({
          tone: 'error',
          text: 'Привязка пока не завершена. Нажмите «Запустить» в Telegram или отправьте команду боту, затем проверьте снова.',
        });
      }
    } catch (err: unknown) {
      setTgLinkNotice({
        tone: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Не получилось проверить статус привязки. Попробуйте ещё раз.',
      });
    } finally {
      setTgBusy(null);
    }
  };

  const handleUnlinkTelegram = async () => {
    if (!user || tgBusy) return;
    setTgBusy('unlink');
    setProfileNotice(null);
    try {
      const res = await unlinkTelegram();
      onUserUpdated(res.user);
      setProfileNotice({ tone: 'ok', text: 'Telegram отвязан от аккаунта.' });
    } catch (err: unknown) {
      setProfileNotice({
        tone: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Не получилось отвязать Telegram. Попробуйте ещё раз.',
      });
    } finally {
      setTgBusy(null);
    }
  };

  const handleResendVerificationEmail = async () => {
    if (!user || resendingEmail) return;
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
    if (!user || savingEmail) return;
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
    if (!user || savingEmailPref) return;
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

  const handleCreateMcpToken = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!user || creatingMcpToken) return;
    const cleanLabel = mcpLabel.trim();
    if (!cleanLabel) {
      setMcpNotice({ tone: 'error', text: 'Укажите название ключа.' });
      return;
    }

    setCreatingMcpToken(true);
    setMcpNotice(null);
    try {
      const res = await createMyMcpToken(cleanLabel);
      const endpoint = res.endpoint || mcpEndpoint;
      setMcpEndpoint(endpoint);
      setMcpTokens((prev) => [res.item, ...prev]);
      setFreshMcpToken({
        label: res.item.label,
        token: res.token,
        endpoint,
      });
      setMcpLabel('');
      setMcpNotice({ tone: 'ok', text: `Ключ «${res.item.label}» создан.` });
    } catch (err: unknown) {
      setMcpNotice({
        tone: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Не получилось выпустить ключ доступа MCP.',
      });
    } finally {
      setCreatingMcpToken(false);
    }
  };

  const handleDeleteMcpToken = async (id: string) => {
    if (!user || deletingMcpId) return;
    setDeletingMcpId(id);
    setMcpNotice(null);
    try {
      await deleteMyMcpToken(id);
      setMcpTokens((prev) => prev.filter((item) => item.id !== id));
      setConfirmDeleteMcpId(null);
      setMcpNotice({ tone: 'ok', text: 'Ключ доступа MCP удалён.' });
    } catch (err: unknown) {
      setMcpNotice({
        tone: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Не получилось удалить ключ доступа MCP.',
      });
    } finally {
      setDeletingMcpId(null);
    }
  };

  const handleTestTelegram = async () => {
    if (!user || tgBusy) return;
    setTgBusy('test');
    setProfileNotice(null);
    try {
      await sendTelegramTestMessage();
      setProfileNotice({ tone: 'ok', text: 'Тестовое уведомление отправлено в Telegram.' });
    } catch (err: unknown) {
      setProfileNotice({
        tone: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Не получилось отправить тестовое сообщение в Telegram.',
      });
    } finally {
      setTgBusy(null);
    }
  };

  const handleChangePassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!user || savingPassword) return;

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

  const handleNavClick = (to: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    onNavigate(to);
  };

  const handleOpenNoteClick =
    (noteId: string) => (event: MouseEvent<HTMLAnchorElement>) => {
      if (!isPlainLeftClick(event)) return;
      event.preventDefault();
      onOpenNote(noteId);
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

  const activeGender = user ? gender : guestGender;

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
            {/* Section 1: Personal info & grammatical gender */}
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
                  <span className="status-pill status-pill--accent">
                    {ROLE_LABELS[user.role]}
                  </span>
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

                    {tgConfig.enabled || tgConfig.botNotificationsEnabled || user.telegramId ? (
                      <div className="profile-telegram-stack">
                        <div className="profile-telegram-box">
                          <div className="profile-telegram-box__info">
                            <div className="profile-telegram-box__title-row">
                              <TelegramIcon size={16} />
                              <span className="profile-telegram-box__title">Telegram</span>
                              {user.telegramId ? (
                                <span className="status-pill status-pill--success">Подключён</span>
                              ) : (
                                <span className="status-pill status-pill--neutral">Не подключён</span>
                              )}
                            </div>
                            <p className="meta">
                              {user.telegramId
                                ? user.telegramUsername
                                  ? `@${user.telegramUsername} · ID ${user.telegramId}`
                                  : `ID ${user.telegramId} — привязка Telegram и уведомления активны`
                                : tgConfig.enabled && tgConfig.botNotificationsEnabled
                                  ? 'Подключите через вход Telegram или привяжите через бота, чтобы получать уведомления о заданиях и отправлять фото в чате.'
                                  : tgConfig.enabled
                                    ? 'Подключите в один клик, чтобы входить без пароля и получать уведомления о заданиях и проверках.'
                                    : 'Привяжите через бота, чтобы получать уведомления о заданиях, открывать план и отправлять фото тетради прямо в чате.'}
                            </p>
                            {user.telegramId ? <TelegramBotCapabilitiesNote /> : null}
                          </div>
                          <div className="profile-telegram-box__actions">
                            {user.telegramId ? (
                              <>
                                {tgConfig.botNotificationsEnabled ? (
                                  <button
                                    type="button"
                                    className="btn btn--secondary profile-tg-btn"
                                    disabled={tgBusy !== null}
                                    onClick={() => void handleTestTelegram()}
                                  >
                                    {tgBusy === 'test' ? 'Отправляем…' : 'Тестовое сообщение'}
                                  </button>
                                ) : null}
                                {!isSyntheticTelegramEmail(user.email) ? (
                                  <button
                                    type="button"
                                    className="btn btn--quiet profile-tg-btn"
                                    disabled={tgBusy !== null}
                                    onClick={() => void handleUnlinkTelegram()}
                                  >
                                    {tgBusy === 'unlink' ? 'Отвязываем…' : 'Отвязать'}
                                  </button>
                                ) : null}
                              </>
                            ) : (
                              <>
                                {tgConfig.enabled ? (
                                  <button
                                    type="button"
                                    className="btn btn--secondary profile-tg-btn"
                                    disabled={tgBusy !== null}
                                    onClick={() => void handleLinkTelegram()}
                                  >
                                    <TelegramIcon size={16} />
                                    <span>
                                      {tgBusy === 'link' ? 'Переходим в Telegram…' : 'Подключить Telegram'}
                                    </span>
                                  </button>
                                ) : null}
                                {tgConfig.botNotificationsEnabled ? (
                                  <button
                                    type="button"
                                    className="btn btn--secondary profile-tg-btn"
                                    disabled={tgBusy !== null}
                                    onClick={() => void handleRequestTelegramLinkCode()}
                                  >
                                    <TelegramIcon size={16} />
                                    <span>
                                      {tgBusy === 'bot-code'
                                        ? 'Готовим ссылку…'
                                        : tgLinkCode
                                          ? 'Обновить код'
                                          : 'Привязать через бота'}
                                    </span>
                                  </button>
                                ) : null}
                              </>
                            )}
                          </div>
                        </div>

                        {!user.telegramId && tgLinkCode
                          ? (() => {
                              const safeDeepLink =
                                tgLinkCode.deepLink && /^https:\/\//i.test(tgLinkCode.deepLink)
                                  ? tgLinkCode.deepLink
                                  : '';
                              const startCommand = `/start link_${tgLinkCode.code}`;
                              return (
                                <div
                                  className="profile-tg-link-card"
                                  role="region"
                                  aria-label="Привязка аккаунта через Telegram-бота"
                                >
                                  <div className="profile-tg-link-card__head">
                                    <div>
                                      <strong className="profile-tg-link-card__title">
                                        Привязка через Telegram-бота
                                      </strong>
                                      <p className="meta">
                                        {safeDeepLink
                                          ? 'Ссылка действует 10 минут. Откройте бота, нажмите «Запустить» в Telegram и затем нажмите «Проверить привязку».'
                                          : 'Команда действует 10 минут. Скопируйте её, отправьте боту в Telegram и затем нажмите «Проверить привязку».'}
                                      </p>
                                    </div>
                                    <button
                                      type="button"
                                      className="btn btn--quiet profile-tg-btn"
                                      onClick={() => {
                                        setTgLinkCode(null);
                                        setTgLinkNotice(null);
                                      }}
                                    >
                                      Скрыть
                                    </button>
                                  </div>

                                  {tgLinkNotice ? (
                                    <p
                                      className={`notice${tgLinkNotice.tone === 'error' ? ' notice--error' : ''}`}
                                      role={tgLinkNotice.tone === 'error' ? 'alert' : 'status'}
                                      aria-live="polite"
                                    >
                                      {tgLinkNotice.text}
                                    </p>
                                  ) : null}

                                  <div className="profile-tg-link-card__actions">
                                    {safeDeepLink ? (
                                      <a
                                        href={safeDeepLink}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="btn profile-tg-btn"
                                      >
                                        <TelegramIcon size={16} />
                                        <span>Открыть бота в Telegram</span>
                                      </a>
                                    ) : null}
                                    <button
                                      type="button"
                                      className={`btn${safeDeepLink ? ' btn--secondary' : ''} profile-tg-btn`}
                                      disabled={tgBusy !== null}
                                      onClick={() => void handleCheckTelegramLink()}
                                    >
                                      <RefreshCw size={15} aria-hidden="true" />
                                      <span>
                                        {tgBusy === 'check' ? 'Проверяем…' : 'Проверить привязку'}
                                      </span>
                                    </button>
                                  </div>

                                  <div className="profile-tg-link-card__command">
                                    <span className="meta">
                                      {safeDeepLink
                                        ? 'Если ссылка не открылась, отправьте боту команду вручную'
                                        : 'Команда для отправки боту'}
                                    </span>
                                    <div className="profile-tg-link-card__code-row">
                                      <code className="profile-mcp-code profile-mcp-code--box" translate="no">
                                        {startCommand}
                                      </code>
                                      <button
                                        type="button"
                                        className="btn btn--secondary profile-mcp-copy"
                                        onClick={() =>
                                          void copyToClipboard('tg-link-cmd', startCommand, (msg) =>
                                            setTgLinkNotice({ tone: 'error', text: msg }),
                                          )
                                        }
                                      >
                                        {copiedKey === 'tg-link-cmd' ? (
                                          <Check size={15} aria-hidden="true" />
                                        ) : (
                                          <Copy size={15} aria-hidden="true" />
                                        )}
                                        <span>
                                          {copiedKey === 'tg-link-cmd'
                                            ? 'Скопировано'
                                            : 'Скопировать команду'}
                                        </span>
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              );
                            })()
                          : null}
                      </div>
                    ) : null}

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
                          Контакт для связи и отображения в профиле; для входа и уведомлений
                          подключите Telegram выше.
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
                        onClick={handleNavClick('/login')}
                      >
                        <LogIn size={16} aria-hidden="true" />
                        <span>Войти</span>
                      </a>
                      <a
                        href="/register"
                        className="btn btn--secondary profile-quick-link"
                        onClick={handleNavClick('/register')}
                      >
                        <UserPlus size={16} aria-hidden="true" />
                        <span>Зарегистрироваться</span>
                      </a>
                    </div>
                  </div>
                </>
              )}
            </section>

            {/* Section 2: Email binding & notification preferences (signed-in users) */}
            {user ? (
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
                      {isSyntheticTelegramEmail(user.email)
                        ? 'Привяжите электронную почту, чтобы получать письма о заданиях и проверках и при необходимости восстанавливать пароль.'
                        : 'Управление адресом электронной почты и почтовыми уведомлениями.'}
                    </p>
                  </div>
                  {isSyntheticTelegramEmail(user.email) ? (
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

                {!isSyntheticTelegramEmail(user.email) && !user.emailVerified && emailVerifyEnabled ? (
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
                        {isSyntheticTelegramEmail(user.email)
                          ? 'Электронная почта'
                          : 'Новый адрес электронной почты'}
                      </label>
                      <input
                        id={`${uid}-new-email`}
                        type="email"
                        inputMode="email"
                        autoComplete="email"
                        spellCheck={false}
                        maxLength={160}
                        className="input"
                        placeholder={
                          isSyntheticTelegramEmail(user.email)
                            ? 'name@example.ru…'
                            : user.email
                        }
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
                          : isSyntheticTelegramEmail(user.email)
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
                        {isSyntheticTelegramEmail(user.email)
                          ? 'Письма начнут приходить после привязки и подтверждения почты.'
                          : !user.emailVerified
                            ? 'Письма о заданиях и проверках начнут приходить после подтверждения почты.'
                            : 'Письма о новых заданиях, проверке работы и возврате на доработку.'}
                      </span>
                    </span>
                  </label>
                </div>
              </section>
            ) : null}

            {/* Section 2b: Browser/PWA Web Push & notification categories */}
            {user ? <PushSettingsCard user={user} /> : null}

            {/* Section 3: Personal MCP keys for all signed-in roles */}
            {user ? (
              <section
                id="profile-section-mcp"
                tabIndex={-1}
                className="sheet profile-card"
                aria-labelledby={`${uid}-mcp-heading`}
              >
                <div className="profile-card__head">
                  <div>
                    <h2 id={`${uid}-mcp-heading`} className="profile-card__title">
                      Ключи доступа MCP
                    </h2>
                    <p className="profile-card__lead">{MCP_SCOPE_DESCRIPTIONS[user.role]}</p>
                  </div>
                  <span className="status-pill status-pill--accent">{ROLE_LABELS[user.role]}</span>
                </div>

                <div className="profile-mcp-endpoint">
                  <div className="profile-mcp-endpoint__info">
                    <span className="meta">Адрес MCP-сервера</span>
                    <code className="profile-mcp-code" translate="no">
                      {mcpEndpoint}
                    </code>
                  </div>
                  <button
                    type="button"
                    className="btn btn--secondary profile-mcp-copy"
                    onClick={() => void copyToClipboard('mcp-endpoint', mcpEndpoint)}
                  >
                    {copiedKey === 'mcp-endpoint' ? (
                      <Check size={15} aria-hidden="true" />
                    ) : (
                      <Copy size={15} aria-hidden="true" />
                    )}
                    <span>
                      {copiedKey === 'mcp-endpoint' ? 'Скопировано' : 'Скопировать адрес'}
                    </span>
                  </button>
                </div>

                {mcpNotice ? (
                  <p
                    className={`notice${mcpNotice.tone === 'error' ? ' notice--error' : ''}`}
                    role={mcpNotice.tone === 'error' ? 'alert' : 'status'}
                    aria-live="polite"
                  >
                    {mcpNotice.text}
                  </p>
                ) : null}

                <form className="profile-inline-form" onSubmit={handleCreateMcpToken} noValidate>
                  <div className="field profile-inline-form__field">
                    <label className="field__label" htmlFor={`${uid}-mcp-label`}>
                      Название нового ключа
                    </label>
                    <input
                      id={`${uid}-mcp-label`}
                      type="text"
                      autoComplete="off"
                      maxLength={100}
                      className="input"
                      placeholder="Например, Claude Desktop или ChatGPT…"
                      value={mcpLabel}
                      onChange={(e) => setMcpLabel(e.target.value)}
                      required
                    />
                  </div>
                  <button
                    type="submit"
                    className="btn profile-inline-form__btn"
                    disabled={creatingMcpToken || !mcpLabel.trim()}
                  >
                    <KeyRound size={16} aria-hidden="true" />
                    <span>{creatingMcpToken ? 'Создаём…' : 'Выпустить ключ'}</span>
                  </button>
                </form>

                {freshMcpToken ? (
                  <div className="profile-mcp-secret" role="status" aria-live="polite">
                    <div className="profile-mcp-secret__head">
                      <div>
                        <strong className="profile-mcp-secret__title">
                          Ключ «{freshMcpToken.label}» создан
                        </strong>
                        <p className="meta">
                          Скопируйте секрет сейчас — после обновления страницы показать его снова
                          нельзя.
                        </p>
                      </div>
                      <button
                        type="button"
                        className="btn btn--quiet"
                        onClick={() => setFreshMcpToken(null)}
                      >
                        Скрыть
                      </button>
                    </div>

                    <div className="profile-mcp-secret__block">
                      <span className="meta">Секретный ключ</span>
                      <div className="profile-mcp-secret__row">
                        <code className="profile-mcp-code profile-mcp-code--box" translate="no">
                          {freshMcpToken.token}
                        </code>
                        <button
                          type="button"
                          className="btn btn--secondary profile-mcp-copy"
                          onClick={() => void copyToClipboard('mcp-token', freshMcpToken.token)}
                        >
                          {copiedKey === 'mcp-token' ? (
                            <Check size={15} aria-hidden="true" />
                          ) : (
                            <Copy size={15} aria-hidden="true" />
                          )}
                          <span>
                            {copiedKey === 'mcp-token' ? 'Скопировано' : 'Скопировать ключ'}
                          </span>
                        </button>
                      </div>
                    </div>

                    <div className="profile-mcp-secret__block">
                      <div className="profile-mcp-secret__snippet-head">
                        <span className="meta">Конфигурация MCP (JSON)</span>
                        <button
                          type="button"
                          className="btn btn--secondary profile-mcp-copy"
                          onClick={() =>
                            void copyToClipboard(
                              'mcp-json',
                              buildMcpConfigSnippet(freshMcpToken.endpoint, freshMcpToken.token),
                            )
                          }
                        >
                          {copiedKey === 'mcp-json' ? (
                            <Check size={15} aria-hidden="true" />
                          ) : (
                            <Copy size={15} aria-hidden="true" />
                          )}
                          <span>
                            {copiedKey === 'mcp-json' ? 'Скопировано' : 'Скопировать JSON'}
                          </span>
                        </button>
                      </div>
                      <pre className="profile-mcp-pre" translate="no">
                        <code>
                          {buildMcpConfigSnippet(freshMcpToken.endpoint, freshMcpToken.token)}
                        </code>
                      </pre>
                    </div>
                  </div>
                ) : null}

                {mcpStatus === 'loading' ? (
                  <p className="meta" role="status" aria-live="polite">
                    Загружаем ключи доступа…
                  </p>
                ) : mcpStatus === 'error' ? (
                  <div className="notice notice--error student-error" role="alert">
                    <span>{mcpError}</span>
                    <button
                      type="button"
                      className="btn btn--quiet student-error__action"
                      onClick={() => setMcpReloadToken((t) => t + 1)}
                    >
                      <RefreshCw size={15} aria-hidden="true" />
                      <span>Повторить</span>
                    </button>
                  </div>
                ) : mcpTokens.length === 0 ? (
                  <p className="meta">Персональных ключей доступа пока нет.</p>
                ) : (
                  <div className="profile-mcp-list">
                    {mcpTokens.map((tok) => {
                      const isConfirming = confirmDeleteMcpId === tok.id;
                      const isDeleting = deletingMcpId === tok.id;
                      return (
                        <div key={tok.id} className="profile-mcp-item">
                          <div className="profile-mcp-item__info">
                            <span className="profile-mcp-item__label">{tok.label}</span>
                            <span className="meta num">
                              Создан {formatDate(tok.createdAt)} ·{' '}
                              {tok.lastUsedAt
                                ? `Последнее использование: ${formatDateTime(tok.lastUsedAt)}`
                                : 'Ещё не использовался'}
                            </span>
                          </div>
                          <div className="profile-mcp-item__actions">
                            {isConfirming ? (
                              <>
                                <button
                                  type="button"
                                  className="btn btn--secondary"
                                  disabled={isDeleting}
                                  onClick={() => setConfirmDeleteMcpId(null)}
                                >
                                  Отмена
                                </button>
                                <button
                                  type="button"
                                  className="btn profile-danger-btn"
                                  disabled={isDeleting}
                                  onClick={() => void handleDeleteMcpToken(tok.id)}
                                >
                                  {isDeleting ? 'Удаляем…' : 'Подтвердить'}
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                className="btn btn--quiet profile-danger-link"
                                disabled={deletingMcpId !== null}
                                onClick={() => setConfirmDeleteMcpId(tok.id)}
                              >
                                <Trash2 size={15} aria-hidden="true" />
                                <span>Удалить</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <OAuthConnectionsPanel endpoint={mcpEndpoint} />
              </section>
            ) : null}

            {/* Section 4: Security (signed-in users only) */}
            {user ? (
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
                    <button
                      type="submit"
                      className="btn btn--secondary"
                      disabled={savingPassword}
                    >
                      {savingPassword ? 'Обновляем пароль…' : 'Сменить пароль'}
                    </button>
                  </div>
                </form>
              </section>
            ) : null}

            {/* Section 3: Personal lesson notes */}
            <section
              id="profile-section-notes"
              tabIndex={-1}
              className="sheet profile-card"
              aria-labelledby={`${uid}-notes-heading`}
            >
              <div className="profile-card__head">
                <div>
                  <h2 id={`${uid}-notes-heading`} className="profile-card__title">
                    Мои заметки по урокам
                  </h2>
                  <p className="profile-card__lead">
                    {user
                      ? 'Все личные заметки, которые вы оставили во время чтения уроков.'
                      : 'Локальные заметки по урокам, сохранённые в этом браузере.'}
                  </p>
                </div>
                {lessonNotesStatus === 'ready' ? (
                  <span className="status-pill status-pill--neutral num">
                    {lessonNoteCountLabel(lessonNotes.length)}
                  </span>
                ) : null}
              </div>

              {lessonNotesStatus === 'loading' ? (
                <p className="meta" role="status" aria-live="polite">
                  Загружаем заметки…
                </p>
              ) : lessonNotesStatus === 'error' ? (
                <div className="notice notice--error student-error" role="alert">
                  <span>{lessonNotesError}</span>
                  <button
                    type="button"
                    className="btn btn--quiet student-error__action"
                    onClick={() => setNotesReloadToken((t) => t + 1)}
                  >
                    <RefreshCw size={15} aria-hidden="true" />
                    <span>Повторить</span>
                  </button>
                </div>
              ) : lessonNotes.length === 0 ? (
                <div className="profile-guest-cta">
                  <p className="profile-identity__name">Заметок пока нет</p>
                  <p className="meta">
                    Откройте любой урок и выделите фрагмент текста, чтобы оставить к нему заметку.
                  </p>
                  <div className="profile-guest-cta__actions">
                    <a
                      href="/notes"
                      className="btn btn--secondary profile-quick-link"
                      onClick={handleNavClick('/notes')}
                    >
                      <BookOpen size={16} aria-hidden="true" />
                      <span>Открыть уроки</span>
                    </a>
                  </div>
                </div>
              ) : (
                <div className="profile-notes-list">
                  {lessonNotes.map((entry) => {
                    const fallbackMeta = lessonMetaById.get(entry.noteId);
                    const lessonTitle = entry.lessonTitle || fallbackMeta?.title || 'Урок';
                    const lessonTopic = entry.lessonTopic || fallbackMeta?.topic || '';
                    const stamp = formatDateTime(entry.updatedAt || entry.createdAt);

                    return (
                      <a
                        key={entry.id}
                        href={`/notes/${encodeURIComponent(entry.noteId)}`}
                        className="profile-note-item"
                        onClick={handleOpenNoteClick(entry.noteId)}
                      >
                        <div className="profile-note-item__head">
                          <span className="profile-note-item__lesson">
                            <NotebookPen size={15} aria-hidden="true" />
                            <span>{lessonTitle}</span>
                          </span>
                          {lessonTopic ? (
                            <span className="status-pill status-pill--neutral">{lessonTopic}</span>
                          ) : null}
                        </div>
                        {entry.quote ? (
                          <blockquote className="profile-note-item__quote">
                            «{entry.quote}»
                          </blockquote>
                        ) : null}
                        <div className="profile-note-item__content">
                          <MathText text={entry.content} />
                        </div>
                        <div className="profile-note-item__foot">
                          <span className="num">{stamp}</span>
                          <span className="profile-note-item__jump">
                            <span>К уроку</span>
                            <ChevronRight size={15} aria-hidden="true" />
                          </span>
                        </div>
                      </a>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Section 4: Quick links & logout */}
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
