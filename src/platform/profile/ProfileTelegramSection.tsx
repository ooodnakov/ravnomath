import { useEffect, useState } from 'react';
import { Check, Copy, RefreshCw } from 'lucide-react';
import { ApiError } from '../../api';
import {
  fetchMyProfile,
  fetchTelegramAuthConfig,
  requestTelegramLinkCode,
  sendTelegramTestMessage,
  startTelegramAuth,
  unlinkTelegram,
} from '../studentApi';
import type { TelegramLinkCodeResponse } from '../studentApi';
import type { PlatformUser } from '../studentTypes';
import {
  TelegramBotCapabilitiesNote,
  TelegramIcon,
  isSyntheticTelegramEmail,
} from '../telegramUi';
import type { CopyToClipboardFn, ProfileNotice } from './profileShared';

export interface ProfileTelegramSectionProps {
  user: PlatformUser;
  copiedKey: string | null;
  copyToClipboard: CopyToClipboardFn;
  onProfileNotice: (notice: ProfileNotice | null) => void;
  onUserUpdated: (user: PlatformUser) => void;
  onEmailVerifyEnabledChange: (enabled: boolean) => void;
}

export function ProfileTelegramSection({
  user,
  copiedKey,
  copyToClipboard,
  onProfileNotice,
  onUserUpdated,
  onEmailVerifyEnabledChange,
}: ProfileTelegramSectionProps) {
  const [tgConfig, setTgConfig] = useState({ enabled: false, botNotificationsEnabled: false });
  const [tgBusy, setTgBusy] = useState<'link' | 'bot-code' | 'check' | 'unlink' | 'test' | null>(
    null,
  );
  const [tgLinkCode, setTgLinkCode] = useState<TelegramLinkCodeResponse | null>(null);
  const [tgLinkNotice, setTgLinkNotice] = useState<ProfileNotice | null>(null);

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
    setTgLinkCode(null);
    setTgLinkNotice(null);
  }, [user.id]);

  useEffect(() => {
    if (user.telegramId) {
      setTgLinkCode(null);
      setTgLinkNotice(null);
    }
  }, [user.telegramId]);

  const handleLinkTelegram = async () => {
    if (tgBusy) return;
    setTgBusy('link');
    onProfileNotice(null);
    setTgLinkNotice(null);
    try {
      const res = await startTelegramAuth({ purpose: 'link' });
      window.location.assign(res.authorizeUrl);
    } catch (err: unknown) {
      setTgBusy(null);
      onProfileNotice({
        tone: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Не получилось открыть привязку Telegram. Попробуйте ещё раз.',
      });
    }
  };

  const handleRequestTelegramLinkCode = async () => {
    if (tgBusy) return;
    setTgBusy('bot-code');
    onProfileNotice(null);
    setTgLinkNotice(null);
    try {
      const res = await requestTelegramLinkCode();
      setTgLinkCode(res);
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 409) {
        try {
          const refreshed = await fetchMyProfile();
          onEmailVerifyEnabledChange(Boolean(refreshed.emailVerificationEnabled));
          onUserUpdated(refreshed.user);
          if (refreshed.user.telegramId) {
            setTgLinkCode(null);
            onProfileNotice({
              tone: 'ok',
              text: 'Telegram уже привязан к вашему аккаунту.',
            });
            return;
          }
        } catch {
          // Fall through to showing the server error message.
        }
      }
      onProfileNotice({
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
    if (tgBusy) return;
    setTgBusy('check');
    onProfileNotice(null);
    setTgLinkNotice(null);
    try {
      const res = await fetchMyProfile();
      onEmailVerifyEnabledChange(Boolean(res.emailVerificationEnabled));
      onUserUpdated(res.user);
      if (res.user.telegramId) {
        setTgLinkCode(null);
        setTgLinkNotice(null);
        onProfileNotice({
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
    if (tgBusy) return;
    setTgBusy('unlink');
    onProfileNotice(null);
    try {
      const res = await unlinkTelegram();
      onUserUpdated(res.user);
      onProfileNotice({ tone: 'ok', text: 'Telegram отвязан от аккаунта.' });
    } catch (err: unknown) {
      onProfileNotice({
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

  const handleTestTelegram = async () => {
    if (tgBusy) return;
    setTgBusy('test');
    onProfileNotice(null);
    try {
      await sendTelegramTestMessage();
      onProfileNotice({ tone: 'ok', text: 'Тестовое уведомление отправлено в Telegram.' });
    } catch (err: unknown) {
      onProfileNotice({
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

  if (!tgConfig.enabled && !tgConfig.botNotificationsEnabled && !user.telegramId) {
    return null;
  }

  const safeDeepLink =
    tgLinkCode?.deepLink && /^https:\/\//i.test(tgLinkCode.deepLink)
      ? tgLinkCode.deepLink
      : '';
  const startCommand = tgLinkCode ? `/start link_${tgLinkCode.code}` : '';

  return (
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

      {!user.telegramId && tgLinkCode ? (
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
              <span>{tgBusy === 'check' ? 'Проверяем…' : 'Проверить привязку'}</span>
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
                  {copiedKey === 'tg-link-cmd' ? 'Скопировано' : 'Скопировать команду'}
                </span>
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
