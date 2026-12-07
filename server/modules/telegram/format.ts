import {
  escapeHtml,
  type InlineKeyboard,
  type InlineKeyboardButton,
} from './api.ts';

export const DEFAULT_APP_URL = 'http://localhost:8095';

export interface ParsedTelegramCommand {
  command: string;
  args: string;
}

export interface TelegramScreen {
  text: string;
  keyboard: InlineKeyboard;
}

export function normalizeAppUrl(appUrl: unknown): string {
  const clean = String(appUrl || process.env.APP_URL || DEFAULT_APP_URL)
    .trim()
    .replace(/\/+$/, '');
  return clean || DEFAULT_APP_URL;
}

export function parseCommand(text: unknown): ParsedTelegramCommand | null {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return null;
  const match = /^\/([a-zA-Z0-9_]+)(?:@[a-zA-Z0-9_]+)?(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!match) return null;
  return {
    command: match[1].toLowerCase(),
    args: (match[2] || '').trim(),
  };
}

export function pluralRu(count: unknown, one: string, few: string, many: string): string {
  const n = Math.abs(Math.trunc(Number(count) || 0)) % 100;
  const mod10 = n % 10;
  if (n >= 11 && n <= 19) return many;
  if (mod10 === 1) return one;
  if (mod10 >= 2 && mod10 <= 4) return few;
  return many;
}

export function formatRuDateTime(
  value: string | number | Date | null | undefined,
  timeZone = 'Europe/Moscow',
): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const opts: Intl.DateTimeFormatOptions = {
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  };
  try {
    return new Intl.DateTimeFormat('ru-RU', {
      ...opts,
      timeZone: timeZone || 'Europe/Moscow',
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat('ru-RU', {
      ...opts,
      timeZone: 'Europe/Moscow',
    }).format(date);
  }
}

export function truncateText(value: unknown, maxLen: number): string {
  const clean = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean || maxLen <= 1 || clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * Formats an HTML link for `https://` URLs and falls back to plain URL text for non-HTTPS (e.g. `http://localhost`).
 */
export function formatInlineUrl(label: string, url: string): string {
  const clean = url.trim();
  if (clean.startsWith('https://')) {
    return `<a href="${escapeHtml(clean)}">${escapeHtml(label)}</a>`;
  }
  return `${escapeHtml(label)}: ${escapeHtml(clean)}`;
}

export function buildActionRow(
  ...buttons: Array<InlineKeyboardButton | null | undefined>
): InlineKeyboardButton[] {
  return buttons.filter((btn): btn is InlineKeyboardButton => Boolean(btn));
}

export function menuFooterRow(label = 'Главное меню'): InlineKeyboardButton[] {
  return [{ text: label, callback_data: 'cb:menu' }];
}

export function screenWithMenu(
  text: string,
  rows: InlineKeyboard = [],
  footerLabel = 'Главное меню',
): TelegramScreen {
  const cleanRows = rows.filter((row) => row.length > 0);
  const hasMenu = cleanRows.some((row) => row.some((btn) => btn.callback_data === 'cb:menu'));
  if (!hasMenu) {
    cleanRows.push(menuFooterRow(footerLabel));
  }
  return { text, keyboard: cleanRows };
}

export function safeCallbackData(prefix: string, id: string): string | null {
  const data = `${prefix}${id}`;
  return Buffer.byteLength(data, 'utf8') <= 64 ? data : null;
}

export function formatSubmissionStatusRu(status: unknown): string {
  if (status === 'reviewed') return 'Проверено';
  if (status === 'needs_revision') return 'На доработке';
  if (status === 'in_review') return 'Проверяется';
  if (status === 'submitted') return 'На проверке';
  return 'Отправлено';
}
