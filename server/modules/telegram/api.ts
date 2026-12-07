import { InlineKeyboard as GrammyInlineKeyboard } from 'grammy';
import type { AppLogger, FetchLike } from '../../types.ts';

export interface InlineKeyboardButton {
  text: string;
  callback_data?: string;
  url?: string;
}

export type InlineKeyboard = InlineKeyboardButton[][];

export interface TelegramReplyMarkup {
  inline_keyboard: InlineKeyboard;
}

export interface TelegramBotCommand {
  command: string;
  description: string;
}

export interface TelegramPhotoSize {
  file_id?: unknown;
  file_size?: unknown;
  width?: unknown;
  height?: unknown;
}

export interface TelegramDocument {
  file_id?: unknown;
  file_size?: unknown;
  file_name?: unknown;
  mime_type?: unknown;
}

export interface TelegramUser {
  id?: string | number | null;
  is_bot?: boolean;
  username?: unknown;
  first_name?: unknown;
  last_name?: unknown;
}

export interface TelegramChat {
  id?: string | number | null;
  type?: string;
}

export interface TelegramMessage {
  message_id?: number;
  chat?: TelegramChat;
  from?: TelegramUser;
  text?: unknown;
  photo?: TelegramPhotoSize[];
  document?: TelegramDocument;
}

export interface TelegramCallbackQuery {
  id?: string;
  from?: TelegramUser;
  message?: TelegramMessage;
  data?: unknown;
}

export interface TelegramUpdate {
  update_id?: unknown;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

export interface TelegramFileInfo {
  file_path: string;
  file_size?: number;
}

export type BoundedDownloadResult =
  | { tooLarge: true; buffer?: undefined }
  | { tooLarge?: false; buffer: Buffer };

export interface SanitizedTelegramApiResponse {
  ok: boolean;
  result?: boolean;
  description?: string;
  error_code?: number;
}

export interface SanitizedWebhookInfo {
  url: string;
  hasCustomCertificate: boolean;
  pendingUpdateCount: number;
  lastErrorDate: number | null;
  lastErrorMessage: string | null;
  maxConnections: number | null;
  allowedUpdates: string[];
}

export interface TelegramApiClientOptions {
  botToken: string;
  fetchImpl: FetchLike;
  logger?: AppLogger | null;
  secrets?: string[];
}

export interface TelegramApiClient {
  sendMessage(chatId: string, text: string, keyboard?: InlineKeyboard): Promise<boolean>;
  editMessageText(
    chatId: string,
    messageId: number | null | undefined,
    text: string,
    keyboard?: InlineKeyboard,
  ): Promise<boolean>;
  answerCallbackQuery(callbackQueryId: string, text?: string): Promise<boolean>;
  setMyCommands(commands: TelegramBotCommand[]): Promise<SanitizedTelegramApiResponse>;
  setWebhook(
    url: string,
    secretToken: string,
    allowedUpdates: string[],
  ): Promise<{ status: number; response: SanitizedTelegramApiResponse }>;
  getWebhookInfo(): Promise<{ ok: boolean; webhookInfo: SanitizedWebhookInfo | null }>;
  getFile(fileId: string): Promise<TelegramFileInfo>;
  downloadFileBounded(filePath: string, maxBytes: number): Promise<BoundedDownloadResult>;
}

/**
 * Escapes HTML special characters for Telegram `parse_mode: 'HTML'`.
 */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Builds an inline URL button ONLY for `https://` URLs (Telegram Bot API rejects `http://localhost`).
 */
export function buildSafeUrlButton(label: string, url: string): InlineKeyboardButton | null {
  const clean = typeof url === 'string' ? url.trim() : '';
  if (!clean.startsWith('https://')) return null;
  return { text: label, url: clean };
}

export function scrubSecretText(value: unknown, secrets: string[]): string {
  let out = String(value ?? '');
  for (const secret of secrets) {
    if (secret && secret.length >= 6) {
      out = out.split(secret).join('[redacted]');
    }
  }
  return out;
}

export function sanitizeTelegramApiResponse(
  data: unknown,
  secrets: string[],
): SanitizedTelegramApiResponse {
  if (!data || typeof data !== 'object') {
    return { ok: false };
  }
  const record = data as Record<string, unknown>;
  const result: SanitizedTelegramApiResponse = {
    ok: Boolean(record.ok),
  };
  if (typeof record.result === 'boolean') {
    result.result = record.result;
  }
  if (typeof record.description === 'string') {
    result.description = scrubSecretText(record.description, secrets);
  }
  if (typeof record.error_code === 'number') {
    result.error_code = record.error_code;
  }
  return result;
}

export function sanitizeTelegramWebhookInfo(
  data: unknown,
  secrets: string[],
): SanitizedWebhookInfo | null {
  if (!data || typeof data !== 'object') return null;
  const record = data as Record<string, unknown>;
  const rawResult =
    record.result && typeof record.result === 'object'
      ? (record.result as Record<string, unknown>)
      : record;
  if (typeof rawResult.url !== 'string' && typeof rawResult.pending_update_count !== 'number') {
    return null;
  }
  return {
    url: typeof rawResult.url === 'string' ? scrubSecretText(rawResult.url, secrets) : '',
    hasCustomCertificate: Boolean(rawResult.has_custom_certificate),
    pendingUpdateCount:
      typeof rawResult.pending_update_count === 'number' && Number.isFinite(rawResult.pending_update_count)
        ? Math.max(0, Math.trunc(rawResult.pending_update_count))
        : 0,
    lastErrorDate:
      typeof rawResult.last_error_date === 'number' && Number.isFinite(rawResult.last_error_date)
        ? Math.trunc(rawResult.last_error_date)
        : null,
    lastErrorMessage:
      typeof rawResult.last_error_message === 'string'
        ? scrubSecretText(rawResult.last_error_message, secrets)
        : null,
    maxConnections:
      typeof rawResult.max_connections === 'number' && Number.isFinite(rawResult.max_connections)
        ? Math.trunc(rawResult.max_connections)
        : null,
    allowedUpdates: Array.isArray(rawResult.allowed_updates)
      ? rawResult.allowed_updates.filter((item): item is string => typeof item === 'string')
      : [],
  };
}

export function sanitizeTelegramFilePath(rawPath: unknown): string {
  if (typeof rawPath !== 'string') return '';
  const cleaned = rawPath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!cleaned || cleaned.includes('\0')) return '';
  const segments = cleaned.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) return '';
  return segments.map((seg) => encodeURIComponent(seg)).join('/');
}

export async function readResponseBounded(
  response: Response,
  maxBytes: number,
): Promise<BoundedDownloadResult> {
  const lenHeader = response.headers?.get?.('content-length');
  if (lenHeader) {
    const parsed = Number(lenHeader);
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      return { tooLarge: true };
    }
  }
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { tooLarge: true };
      }
      chunks.push(Buffer.from(value));
    }
    return { buffer: Buffer.concat(chunks) };
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > maxBytes) return { tooLarge: true };
  return { buffer };
}

function normalizeKeyboard(keyboard?: InlineKeyboard): InlineKeyboard | undefined {
  if (!Array.isArray(keyboard) || keyboard.length === 0) return undefined;
  const rows = keyboard.filter((row) => Array.isArray(row) && row.length > 0);
  return rows.length > 0 ? rows : undefined;
}

/**
 * Converts internal button rows into a grammY `InlineKeyboard`, enforcing HTTPS-only `url` buttons.
 */
export function toGrammyInlineKeyboard(keyboard?: InlineKeyboard): GrammyInlineKeyboard | undefined {
  const rows = normalizeKeyboard(keyboard);
  if (!rows) return undefined;
  const builder = new GrammyInlineKeyboard();
  let hasButtons = false;
  for (const row of rows) {
    const valid = row.filter((btn) => {
      if (!btn || !btn.text) return false;
      if (btn.url !== undefined) return btn.url.trim().startsWith('https://');
      return typeof btn.callback_data === 'string' && btn.callback_data.length > 0;
    });
    if (valid.length === 0) continue;
    if (hasButtons) builder.row();
    for (const btn of valid) {
      if (btn.url !== undefined) {
        builder.url(btn.text, btn.url.trim());
      } else if (btn.callback_data) {
        builder.text(btn.text, btn.callback_data);
      }
    }
    hasButtons = true;
  }
  return hasButtons ? builder : undefined;
}

export function createTelegramApiClient({
  botToken,
  fetchImpl,
  logger = null,
  secrets = [botToken],
}: TelegramApiClientOptions): TelegramApiClient {
  const allSecrets = secrets.filter(Boolean);

  async function sendMessage(
    chatId: string,
    text: string,
    keyboard?: InlineKeyboard,
  ): Promise<boolean> {
    const cleanKeyboard = normalizeKeyboard(keyboard);
    try {
      const response = await fetchImpl(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
          ...(cleanKeyboard ? { reply_markup: { inline_keyboard: cleanKeyboard } } : {}),
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        logger?.warn?.('telegram_bot_send_failed', { status: response.status });
      }
      return response.ok;
    } catch (error) {
      logger?.warn?.('telegram_bot_send_error', {
        error: scrubSecretText(error instanceof Error ? error.message : String(error), allSecrets),
      });
      return false;
    }
  }

  async function editMessageText(
    chatId: string,
    messageId: number | null | undefined,
    text: string,
    keyboard?: InlineKeyboard,
  ): Promise<boolean> {
    if (!messageId || !Number.isInteger(messageId) || messageId <= 0) {
      return sendMessage(chatId, text, keyboard);
    }
    const cleanKeyboard = normalizeKeyboard(keyboard);
    try {
      const response = await fetchImpl(`https://api.telegram.org/bot${botToken}/editMessageText`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          message_id: messageId,
          text,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
          ...(cleanKeyboard ? { reply_markup: { inline_keyboard: cleanKeyboard } } : {}),
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) return true;

      const errJson = (await response.json().catch(() => null)) as { description?: unknown } | null;
      const desc = typeof errJson?.description === 'string' ? errJson.description : '';
      if (response.status === 400 && /message is not modified/i.test(desc)) {
        return true;
      }
      logger?.warn?.('telegram_bot_edit_fallback', {
        status: response.status,
        description: scrubSecretText(desc, allSecrets),
      });
    } catch (error) {
      logger?.warn?.('telegram_bot_edit_error', {
        error: scrubSecretText(error instanceof Error ? error.message : String(error), allSecrets),
      });
    }
    return sendMessage(chatId, text, keyboard);
  }

  async function answerCallbackQuery(callbackQueryId: string, text?: string): Promise<boolean> {
    if (!callbackQueryId) return false;
    try {
      const cleanText = typeof text === 'string' && text.trim() ? text.trim().slice(0, 200) : '';
      const response = await fetchImpl(
        `https://api.telegram.org/bot${botToken}/answerCallbackQuery`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            callback_query_id: callbackQueryId,
            ...(cleanText ? { text: cleanText } : {}),
          }),
          signal: AbortSignal.timeout(8_000),
        },
      );
      return response.ok;
    } catch (error) {
      logger?.warn?.('telegram_bot_answer_cb_error', {
        error: scrubSecretText(error instanceof Error ? error.message : String(error), allSecrets),
      });
      return false;
    }
  }

  async function setMyCommands(commands: TelegramBotCommand[]): Promise<SanitizedTelegramApiResponse> {
    try {
      const response = await fetchImpl(`https://api.telegram.org/bot${botToken}/setMyCommands`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ commands }),
        signal: AbortSignal.timeout(10_000),
      });
      const rawJson = await response.json().catch(() => null);
      const sanitized = sanitizeTelegramApiResponse(rawJson, allSecrets);
      if (!response.ok || !sanitized.ok) {
        return { ...sanitized, ok: false };
      }
      return sanitized;
    } catch (error) {
      logger?.warn?.('telegram_set_my_commands_error', {
        error: scrubSecretText(error instanceof Error ? error.message : String(error), allSecrets),
      });
      return { ok: false, description: 'Не удалось обновить меню команд' };
    }
  }

  async function setWebhook(
    url: string,
    secretToken: string,
    allowedUpdates: string[],
  ): Promise<{ status: number; response: SanitizedTelegramApiResponse }> {
    const response = await fetchImpl(`https://api.telegram.org/bot${botToken}/setWebhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url,
        secret_token: secretToken,
        allowed_updates: allowedUpdates,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const rawJson = await response.json().catch(() => null);
    return {
      status: response.status,
      response: sanitizeTelegramApiResponse(rawJson, allSecrets),
    };
  }

  async function getWebhookInfo(): Promise<{ ok: boolean; webhookInfo: SanitizedWebhookInfo | null }> {
    try {
      const response = await fetchImpl(`https://api.telegram.org/bot${botToken}/getWebhookInfo`, {
        method: 'GET',
        signal: AbortSignal.timeout(10_000),
      });
      const rawJson = (await response.json().catch(() => null)) as { ok?: unknown } | null;
      if (!response.ok || !rawJson?.ok) {
        return { ok: false, webhookInfo: null };
      }
      return {
        ok: true,
        webhookInfo: sanitizeTelegramWebhookInfo(rawJson, allSecrets),
      };
    } catch (error) {
      logger?.warn?.('telegram_get_webhook_info_error', {
        error: scrubSecretText(error instanceof Error ? error.message : String(error), allSecrets),
      });
      return { ok: false, webhookInfo: null };
    }
  }

  async function getFile(fileId: string): Promise<TelegramFileInfo> {
    const res = await fetchImpl(`https://api.telegram.org/bot${botToken}/getFile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ file_id: fileId }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`getFile HTTP ${res.status}`);
    }
    const data = (await res.json()) as { ok?: boolean; result?: TelegramFileInfo } | null;
    if (!data?.ok || !data?.result?.file_path) {
      throw new Error('Telegram getFile returned no file_path');
    }
    return data.result;
  }

  async function downloadFileBounded(
    filePath: string,
    maxBytes: number,
  ): Promise<BoundedDownloadResult> {
    const safePath = sanitizeTelegramFilePath(filePath);
    if (!safePath) {
      throw new Error('Invalid Telegram file path');
    }
    const dlRes = await fetchImpl(`https://api.telegram.org/file/bot${botToken}/${safePath}`, {
      method: 'GET',
      signal: AbortSignal.timeout(15_000),
    });
    if (!dlRes.ok) {
      throw new Error(`download HTTP ${dlRes.status}`);
    }
    return readResponseBounded(dlRes, maxBytes);
  }

  return {
    sendMessage,
    editMessageText,
    answerCallbackQuery,
    setMyCommands,
    setWebhook,
    getWebhookInfo,
    getFile,
    downloadFileBounded,
  };
}
