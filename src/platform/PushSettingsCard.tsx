import { useCallback, useEffect, useId, useState } from 'react';
import { Bell, BellOff, Send } from 'lucide-react';
import { ApiError } from '../api';
import type { PlatformUser } from './studentTypes';
import {
  DEFAULT_NOTIFICATION_PREFS,
  fetchMyPushSubscriptions,
  fetchVapidPublicKey,
  sendMyTestPush,
  subscribeMyPush,
  unsubscribeMyPushByEndpoint,
  updateMyNotificationPrefs,
  urlBase64ToUint8Array,
} from './pushApi';
import type { NotificationPrefKey, NotificationPrefs } from './pushApi';

export interface PushSettingsCardProps {
  user: Pick<PlatformUser, 'id' | 'role'>;
}

interface CategoryItem {
  key: NotificationPrefKey;
  title: string;
  description: string;
  staffOnly?: boolean;
}

const NOTIFICATION_CATEGORIES: ReadonlyArray<CategoryItem> = [
  {
    key: 'review',
    title: 'Проверка и доработка работ',
    description: 'Когда преподаватель проверил работу или вернул её с замечаниями.',
  },
  {
    key: 'assignments',
    title: 'Новые задания и учебный план',
    description: 'Назначение новых работ и добавление пунктов в учебный план.',
  },
  {
    key: 'reminders',
    title: 'Напоминания о сроках и повторении',
    description: 'За 24 часа до срока сдачи задания и еженедельное повторение тем.',
  },
  {
    key: 'messages',
    title: 'Сообщения',
    description: 'Новые сообщения в личных диалогах и группах.',
  },
  {
    key: 'submissions',
    title: 'Сданные работы учеников',
    description: 'Когда ученик отправил работу на проверку или повторную проверку.',
    staffOnly: true,
  },
  {
    key: 'students',
    title: 'Новые ученики по приглашению',
    description: 'Когда ученик зарегистрировался по вашей ссылке-приглашению.',
    staffOnly: true,
  },
];

function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

function readPermission(): NotificationPermission | 'unsupported' {
  if (!isPushSupported()) return 'unsupported';
  return Notification.permission;
}

function deviceAccusativeLabel(count: number): string {
  const abs = Math.abs(Math.trunc(count)) % 100;
  const mod10 = abs % 10;
  if (abs >= 11 && abs <= 19) return `${count} устройств`;
  if (mod10 === 1) return `${count} устройство`;
  if (mod10 >= 2 && mod10 <= 4) return `${count} устройства`;
  return `${count} устройств`;
}

export function PushSettingsCard({ user }: PushSettingsCardProps) {
  const uid = useId();
  const isStaff = user.role === 'teacher' || user.role === 'admin';
  const supported = isPushSupported();

  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>(() =>
    readPermission(),
  );
  const [isDeviceSubscribed, setIsDeviceSubscribed] = useState(false);
  const [checkingDevice, setCheckingDevice] = useState(supported);
  const [deviceCount, setDeviceCount] = useState(0);
  const [prefs, setPrefs] = useState<NotificationPrefs>({ ...DEFAULT_NOTIFICATION_PREFS });
  const [loadingServer, setLoadingServer] = useState(true);
  const [busyAction, setBusyAction] = useState<'enable' | 'disable' | 'test' | null>(null);
  const [savingCategory, setSavingCategory] = useState<NotificationPrefKey | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const refreshServerState = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetchMyPushSubscriptions(signal);
      if (signal?.aborted) return;
      setDeviceCount(res.count);
      setPrefs(res.notificationPrefs);
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (signal?.aborted) return;
      setNotice({
        tone: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Не получилось загрузить настройки push-уведомлений.',
      });
    } finally {
      if (!signal?.aborted) setLoadingServer(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoadingServer(true);
    void refreshServerState(controller.signal);
    return () => controller.abort();
  }, [user.id, refreshServerState]);

  useEffect(() => {
    if (!supported) {
      setCheckingDevice(false);
      setIsDeviceSubscribed(false);
      return;
    }

    let cancelled = false;
    setPermission(Notification.permission);
    setCheckingDevice(true);

    navigator.serviceWorker
      .getRegistration('/')
      .then((registration) => {
        if (registration) return registration.pushManager.getSubscription();
        return navigator.serviceWorker.getRegistration().then((fallback) => {
          return fallback ? fallback.pushManager.getSubscription() : null;
        });
      })
      .then((subscription) => {
        if (!cancelled) {
          setIsDeviceSubscribed(Boolean(subscription));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setIsDeviceSubscribed(false);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setCheckingDevice(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [supported, user.id]);

  const handleEnablePush = async () => {
    if (!supported || busyAction !== null) return;
    setNotice(null);

    if (Notification.permission === 'denied') {
      setPermission('denied');
      setNotice({
        tone: 'error',
        text: 'Уведомления заблокированы в настройках браузера. Разрешите их для этого сайта и попробуйте снова.',
      });
      return;
    }

    setBusyAction('enable');
    try {
      let nextPermission: NotificationPermission = Notification.permission;
      if (nextPermission !== 'granted') {
        nextPermission = await Notification.requestPermission();
        setPermission(nextPermission);
      }

      if (nextPermission !== 'granted') {
        setNotice({
          tone: 'error',
          text:
            nextPermission === 'denied'
              ? 'Доступ к уведомлениям запрещён в браузере. Его можно вернуть в настройках сайта.'
              : 'Разрешение на уведомления не выдано.',
        });
        return;
      }

      const vapid = await fetchVapidPublicKey();
      if (!vapid.enabled || !vapid.publicKey) {
        setNotice({
          tone: 'error',
          text: 'Push-уведомления временно недоступны на сервере.',
        });
        return;
      }

      await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      const registration = await navigator.serviceWorker.ready;

      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapid.publicKey),
        });
      }

      const serialized = subscription.toJSON();
      const saved = await subscribeMyPush(serialized);
      setIsDeviceSubscribed(true);
      setDeviceCount(saved.count);
      setNotice({
        tone: 'ok',
        text: 'Push-уведомления включены на этом устройстве.',
      });
    } catch (err: unknown) {
      setNotice({
        tone: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Не получилось включить push-уведомления на этом устройстве. Попробуйте ещё раз.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDisablePush = async () => {
    if (!supported || busyAction !== null) return;
    setBusyAction('disable');
    setNotice(null);

    try {
      const registration =
        (await navigator.serviceWorker.getRegistration('/')) ??
        (await navigator.serviceWorker.getRegistration());
      const subscription = registration ? await registration.pushManager.getSubscription() : null;

      if (subscription) {
        try {
          await unsubscribeMyPushByEndpoint(subscription.endpoint);
        } catch {
          // Proceed with browser unsubscribe even if the subscription was already removed server-side
        }
        await subscription.unsubscribe();
      }

      setIsDeviceSubscribed(false);
      await refreshServerState();
      setNotice({
        tone: 'ok',
        text: 'Push-уведомления отключены на этом устройстве.',
      });
    } catch (err: unknown) {
      setNotice({
        tone: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Не получилось отключить push-уведомления. Попробуйте ещё раз.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendTestPush = async () => {
    if (busyAction !== null) return;
    setBusyAction('test');
    setNotice(null);

    try {
      const res = await sendMyTestPush();
      if (res.pruned > 0) {
        await refreshServerState();
      }
      if (res.total === 0) {
        setNotice({
          tone: 'error',
          text: 'Нет подключённых устройств. Сначала включите push-уведомления.',
        });
      } else if (res.sent > 0) {
        const suffix =
          res.pruned > 0 ? ` (удалено устаревших подписок: ${res.pruned})` : '';
        setNotice({
          tone: 'ok',
          text: `Отправлено на ${deviceAccusativeLabel(res.sent)}${suffix}.`,
        });
      } else if (res.pruned > 0) {
        setIsDeviceSubscribed(false);
        setNotice({
          tone: 'error',
          text: 'Подписка на устройстве устарела и была удалена. Включите push-уведомления заново.',
        });
      } else {
        setNotice({
          tone: 'error',
          text: 'Не получилось доставить тестовое уведомление. Попробуйте позже.',
        });
      }
    } catch (err: unknown) {
      setNotice({
        tone: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Не получилось отправить тестовое уведомление.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleCategory = async (key: NotificationPrefKey, checked: boolean) => {
    if (savingCategory !== null) return;
    const prev = prefs;
    setPrefs({ ...prefs, [key]: checked });
    setSavingCategory(key);
    setNotice(null);

    try {
      const res = await updateMyNotificationPrefs({ [key]: checked });
      setPrefs(res.notificationPrefs);
      setNotice({
        tone: 'ok',
        text: 'Настройки категорий уведомлений сохранены.',
      });
    } catch (err: unknown) {
      setPrefs(prev);
      setNotice({
        tone: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Не получилось сохранить настройку категории уведомлений.',
      });
    } finally {
      setSavingCategory(null);
    }
  };

  const visibleCategories = NOTIFICATION_CATEGORIES.filter((item) => !item.staffOnly || isStaff);

  const statusPill = !supported ? (
    <span className="status-pill status-pill--neutral">Не поддерживается</span>
  ) : isDeviceSubscribed ? (
    <span className="status-pill status-pill--success">Включены</span>
  ) : permission === 'denied' ? (
    <span className="status-pill status-pill--warn">Заблокированы в браузере</span>
  ) : deviceCount > 0 ? (
    <span className="status-pill status-pill--accent">Активно на других устройствах</span>
  ) : (
    <span className="status-pill status-pill--neutral">Выключены</span>
  );

  return (
    <section className="sheet profile-card" aria-labelledby={`${uid}-push-heading`}>
      <div className="profile-card__head">
        <div>
          <h2 id={`${uid}-push-heading`} className="profile-card__title">
            Push-уведомления и категории
          </h2>
          <p className="profile-card__lead">
            Мгновенные уведомления в браузере и установленном приложении, а также выбор событий для
            оповещений.
          </p>
        </div>
        {statusPill}
      </div>

      {notice ? (
        <p
          className={`notice${notice.tone === 'error' ? ' notice--error' : ' notice--success'}`}
          role={notice.tone === 'error' ? 'alert' : 'status'}
          aria-live="polite"
        >
          {notice.text}
        </p>
      ) : null}

      <div className="profile-telegram-box">
        <div className="profile-telegram-box__info">
          <div className="profile-telegram-box__title-row">
            {isDeviceSubscribed ? (
              <Bell size={16} aria-hidden="true" />
            ) : (
              <BellOff size={16} aria-hidden="true" />
            )}
            <span className="profile-telegram-box__title">
              {!supported
                ? 'Этот браузер не поддерживает Web Push'
                : isDeviceSubscribed
                  ? 'Уведомления активны на этом устройстве'
                  : 'Push-уведомления на этом устройстве выключены'}
            </span>
          </div>
          <p className="meta">
            {loadingServer
              ? 'Проверяем подключённые устройства…'
              : `Подключено устройств: ${deviceCount}.`}
            {supported && permission === 'denied'
              ? ' Разрешение на уведомления отключено в настройках браузера.'
              : ''}
          </p>
        </div>

        <div className="profile-telegram-box__actions">
          {supported ? (
            isDeviceSubscribed ? (
              <button
                type="button"
                className="btn btn--secondary profile-tg-btn"
                disabled={busyAction !== null || checkingDevice}
                onClick={() => void handleDisablePush()}
              >
                <BellOff size={16} aria-hidden="true" />
                <span>
                  {busyAction === 'disable' ? 'Отключаем…' : 'Отключить на этом устройстве'}
                </span>
              </button>
            ) : (
              <button
                type="button"
                className="btn profile-tg-btn"
                disabled={busyAction !== null || checkingDevice || permission === 'denied'}
                onClick={() => void handleEnablePush()}
              >
                <Bell size={16} aria-hidden="true" />
                <span>
                  {busyAction === 'enable' ? 'Подключаем…' : 'Включить push-уведомления'}
                </span>
              </button>
            )
          ) : null}

          {deviceCount > 0 || isDeviceSubscribed ? (
            <button
              type="button"
              className="btn btn--secondary profile-tg-btn"
              disabled={busyAction !== null}
              onClick={() => void handleSendTestPush()}
            >
              <Send size={15} aria-hidden="true" />
              <span>
                {busyAction === 'test' ? 'Отправляем…' : 'Отправить тестовый пуш'}
              </span>
            </button>
          ) : null}
        </div>
      </div>

      <p className="profile-field-hint">
        На iPhone и iPad push-уведомления работают после установки приложения: откройте меню
        «Поделиться» в Safari и выберите «На экран «Домой»».
      </p>

      <div className="profile-toggle-row" role="group" aria-labelledby={`${uid}-categories-label`}>
        <p id={`${uid}-categories-label`} className="field__label" style={{ marginBottom: 8 }}>
          Какие уведомления получать
        </p>
        {visibleCategories.map((item) => (
          <label
            key={item.key}
            className="profile-toggle-label"
            htmlFor={`${uid}-pref-${item.key}`}
          >
            <input
              id={`${uid}-pref-${item.key}`}
              type="checkbox"
              className="profile-toggle-checkbox"
              checked={prefs[item.key]}
              disabled={loadingServer || savingCategory !== null}
              onChange={(e) => void handleToggleCategory(item.key, e.target.checked)}
            />
            <span className="profile-toggle-text">
              <span className="profile-toggle-title">{item.title}</span>
              <span className="meta">{item.description}</span>
            </span>
          </label>
        ))}
      </div>
    </section>
  );
}
