import { getConfiguredTelegramBotHandle } from './hosts';

export function TelegramIcon({ size = 16 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21.5 4.5 2.8 11.7c-.8.3-.8 1.4.1 1.7l4.6 1.5 1.8 5.2c.2.7 1.1.8 1.6.3l2.6-2.7 4.7 3.4c.7.5 1.6.1 1.8-.7L22.9 5.9c.2-.9-.6-1.7-1.4-1.4Z" />
      <path d="M8.5 14.9 18.2 8.2" />
    </svg>
  );
}

const TG_ERROR_MESSAGES: Record<string, string> = {
  cancelled: 'Авторизация через Telegram отменена.',
  disabled: 'Вход через Telegram сейчас отключён на сервере.',
  state_invalid: 'Сессия входа через Telegram устарела. Попробуйте ещё раз.',
  exchange_failed: 'Не получилось подтвердить вход через Telegram. Попробуйте ещё раз.',
  token_invalid: 'Не удалось проверить подпись ответа Telegram. Попробуйте ещё раз.',
  not_linked:
    'Этот Telegram ещё не привязан к аккаунту. Войдите по почте и подключите Telegram в профиле, либо перейдите по приглашению от преподавателя.',
  inactive: 'Этот аккаунт отключён. Обратитесь к преподавателю или администратору.',
  already_linked: 'Этот аккаунт Telegram уже привязан к другому пользователю.',
  session_mismatch: 'Сессия изменилась во время привязки. Попробуйте подключить Telegram ещё раз.',
  invite_invalid: 'Приглашение недействительно или истекло.',
  invite_exhausted: 'Лимит использований приглашения исчерпан.',
  invite_expired: 'Срок действия приглашения истёк.',
};

export function telegramErrorMessage(code: string | null): string | null {
  if (!code) return null;
  return TG_ERROR_MESSAGES[code] || 'Не получилось войти через Telegram. Попробуйте ещё раз.';
}

export function isSyntheticTelegramEmail(email: string | undefined | null): boolean {
  return typeof email === 'string' && email.toLowerCase().endsWith('@telegram.local');
}

export function TelegramBotCapabilitiesNote({
  className = 'meta field__hint',
}: {
  className?: string;
}) {
  const botHandle = getConfiguredTelegramBotHandle();
  return (
    <p className={className}>
      {botHandle ? (
        <>
          Бот <span translate="no">{botHandle}</span> также принимает команды{' '}
        </>
      ) : (
        <>Подключённый Telegram-бот также принимает команды </>
      )}
      <code translate="no">/plan</code>, <code translate="no">/due</code> и фото тетради прямо в
      чате — файл прикрепится к текущей работе.
    </p>
  );
}
