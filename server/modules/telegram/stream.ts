import type { FetchLike } from '../../types.ts';
import { renderMarkdownToTelegramHtml, truncateTelegramHtml } from './markdown.ts';

export interface TelegramStreamOptions {
  botToken: string;
  chatId: string;
  fetchImpl?: FetchLike;
  draftId?: number;
  throttleMs?: number;
  maxChars?: number;
  replyMarkup?: unknown;
  formatChunk?: (accumulatedRaw: string) => string;
}

export interface TelegramStreamResult {
  ok: boolean;
  mode: 'draft' | 'edit' | 'single';
  messageId?: number;
  text: string;
  draftsSent: number;
}

export interface OpenAiChatStreamInput {
  baseUrl: string;
  apiKey?: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  fetchImpl?: FetchLike;
  signal?: AbortSignal;
}

interface TelegramApiCallResult {
  ok: boolean;
  status: number;
  messageId?: number;
  errorCode?: number;
  description?: string;
}

function scrubSecret(value: unknown, secret: string | undefined): string {
  const text = String(value ?? '');
  if (!secret || secret.length < 4) return text;
  return text.split(secret).join('[redacted]');
}

function extractMessageId(body: unknown): number | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const record = body as Record<string, unknown>;
  const result = record.result;
  if (!result || typeof result !== 'object') return undefined;
  const id = (result as Record<string, unknown>).message_id;
  if (typeof id === 'number' && Number.isInteger(id) && id > 0) {
    return id;
  }
  return undefined;
}

async function callTelegramBotMethod(
  fetchImpl: FetchLike,
  botToken: string,
  method: string,
  payload: Record<string, unknown>,
): Promise<TelegramApiCallResult> {
  try {
    const response = await fetchImpl(`https://api.telegram.org/bot${botToken}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });

    const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    const description =
      typeof json?.description === 'string'
        ? scrubSecret(json.description, botToken)
        : undefined;
    const errorCode =
      typeof json?.error_code === 'number' && Number.isFinite(json.error_code)
        ? json.error_code
        : undefined;
    const apiOk = json ? json.ok !== false : response.ok;
    const ok = response.ok && apiOk;

    return {
      ok,
      status: response.status,
      messageId: extractMessageId(json),
      errorCode,
      description,
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      description: scrubSecret(error instanceof Error ? error.message : String(error), botToken),
    };
  }
}

function isMessageNotModified(res: TelegramApiCallResult): boolean {
  return (
    (res.status === 400 || res.errorCode === 400) &&
    typeof res.description === 'string' &&
    /message is not modified/i.test(res.description)
  );
}

function isDraftUnsupported(res: TelegramApiCallResult): boolean {
  return (
    res.status === 400 ||
    res.status === 404 ||
    res.errorCode === 400 ||
    res.errorCode === 404
  );
}

/**
 * Streams chunked text to a Telegram chat using native `sendMessageDraft` with throttling
 * and automatic fallback to `sendMessage` + `editMessageText`, finalizing with a permanent message.
 */
export async function streamTelegramText(
  chunks: AsyncIterable<string>,
  options: TelegramStreamOptions,
): Promise<TelegramStreamResult> {
  const botToken = String(options.botToken ?? '');
  const chatId = String(options.chatId ?? '');
  const fetchImpl: FetchLike = options.fetchImpl ?? fetch;
  const draftId =
    typeof options.draftId === 'number' && Number.isInteger(options.draftId) && options.draftId > 0
      ? options.draftId
      : Math.max(1, Math.floor(Date.now() % 2_000_000_000));
  const throttleMs = Math.max(0, options.throttleMs ?? 350);
  const maxChars = Math.min(4096, Math.max(64, Math.trunc(options.maxChars ?? 4000)));
  const formatChunk =
    options.formatChunk ?? ((accumulatedRaw: string) => renderMarkdownToTelegramHtml(accumulatedRaw));

  const formatBounded = (raw: string): string => {
    const formatted = formatChunk(raw);
    return truncateTelegramHtml(formatted, maxChars);
  };

  let rawAccumulated = '';
  let mode: 'draft' | 'edit' = 'draft';
  let messageId: number | undefined;
  let draftsSent = 0;
  let lastSentAt = 0;
  let lastSentText = '';

  for await (const chunk of chunks) {
    if (!chunk) continue;
    rawAccumulated += chunk;

    const now = Date.now();
    if (lastSentAt > 0 && now - lastSentAt < throttleMs) {
      continue;
    }

    const formatted = formatBounded(rawAccumulated);
    if (!formatted || formatted === lastSentText) {
      continue;
    }

    if (mode === 'draft') {
      const draftRes = await callTelegramBotMethod(fetchImpl, botToken, 'sendMessageDraft', {
        chat_id: chatId,
        draft_id: draftId,
        text: formatted,
        parse_mode: 'HTML',
      });

      if (draftRes.ok) {
        draftsSent += 1;
        lastSentAt = Date.now();
        lastSentText = formatted;
        continue;
      }

      if (isDraftUnsupported(draftRes)) {
        mode = 'edit';
        const fallbackSend = await callTelegramBotMethod(fetchImpl, botToken, 'sendMessage', {
          chat_id: chatId,
          text: formatted,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
        });
        lastSentAt = Date.now();
        if (fallbackSend.ok) {
          if (fallbackSend.messageId) {
            messageId = fallbackSend.messageId;
          }
          draftsSent += 1;
          lastSentText = formatted;
        }
        continue;
      }

      lastSentAt = Date.now();
      continue;
    }

    // Fallback edit mode
    if (!messageId) {
      const sendRes = await callTelegramBotMethod(fetchImpl, botToken, 'sendMessage', {
        chat_id: chatId,
        text: formatted,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      });
      lastSentAt = Date.now();
      if (sendRes.ok) {
        if (sendRes.messageId) {
          messageId = sendRes.messageId;
        }
        draftsSent += 1;
        lastSentText = formatted;
      }
    } else {
      const editRes = await callTelegramBotMethod(fetchImpl, botToken, 'editMessageText', {
        chat_id: chatId,
        message_id: messageId,
        text: formatted,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      });
      lastSentAt = Date.now();
      if (editRes.ok || isMessageNotModified(editRes)) {
        draftsSent += 1;
        lastSentText = formatted;
      }
    }
  }

  const finalText = formatBounded(rawAccumulated);
  if (!finalText) {
    if (mode === 'edit' && messageId) {
      return {
        ok: true,
        mode: 'edit',
        messageId,
        text: lastSentText,
        draftsSent,
      };
    }
    return {
      ok: false,
      mode: 'single',
      text: '',
      draftsSent,
    };
  }

  if (mode === 'draft') {
    const finalPayload: Record<string, unknown> = {
      chat_id: chatId,
      text: finalText,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    };
    if (options.replyMarkup !== undefined) {
      finalPayload.reply_markup = options.replyMarkup;
    }
    const finalRes = await callTelegramBotMethod(fetchImpl, botToken, 'sendMessage', finalPayload);
    return {
      ok: finalRes.ok,
      mode: draftsSent > 0 ? 'draft' : 'single',
      ...(finalRes.messageId ? { messageId: finalRes.messageId } : {}),
      text: finalText,
      draftsSent,
    };
  }

  // Fallback edit mode completion
  if (!messageId) {
    const finalPayload: Record<string, unknown> = {
      chat_id: chatId,
      text: finalText,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    };
    if (options.replyMarkup !== undefined) {
      finalPayload.reply_markup = options.replyMarkup;
    }
    const finalRes = await callTelegramBotMethod(fetchImpl, botToken, 'sendMessage', finalPayload);
    return {
      ok: finalRes.ok,
      mode: 'single',
      ...(finalRes.messageId ? { messageId: finalRes.messageId } : {}),
      text: finalText,
      draftsSent,
    };
  }

  if (finalText !== lastSentText || options.replyMarkup !== undefined) {
    const editPayload: Record<string, unknown> = {
      chat_id: chatId,
      message_id: messageId,
      text: finalText,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    };
    if (options.replyMarkup !== undefined) {
      editPayload.reply_markup = options.replyMarkup;
    }
    const editRes = await callTelegramBotMethod(fetchImpl, botToken, 'editMessageText', editPayload);
    return {
      ok: editRes.ok || isMessageNotModified(editRes),
      mode: 'edit',
      messageId,
      text: finalText,
      draftsSent,
    };
  }

  return {
    ok: true,
    mode: 'edit',
    messageId,
    text: finalText,
    draftsSent,
  };
}

/**
 * Returns true when an OpenAI-compatible AI tutor endpoint and model are configured.
 */
export function isAiTutorConfigured(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return Boolean(env.TELEGRAM_AI_BASE_URL?.trim() && env.TELEGRAM_AI_MODEL?.trim());
}

/**
 * Streams delta content chunks from an OpenAI-compatible `/chat/completions` SSE endpoint.
 */
export async function* streamOpenAiChat(
  input: OpenAiChatStreamInput,
): AsyncGenerator<string> {
  const fetchImpl: FetchLike = input.fetchImpl ?? fetch;
  const cleanBase = input.baseUrl.trim().replace(/\/+$/, '');
  const url = cleanBase.endsWith('/chat/completions')
    ? cleanBase
    : `${cleanBase}/chat/completions`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  const apiKey = input.apiKey?.trim();
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const response = await fetchImpl(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: input.model,
      stream: true,
      messages: [
        { role: 'system', content: input.systemPrompt },
        { role: 'user', content: input.userPrompt },
      ],
    }),
    signal: input.signal ?? AbortSignal.timeout(60_000),
  });

  if (!response.ok) {
    throw new Error(`OpenAI chat stream failed with status ${response.status}`);
  }

  const processLine = (rawLine: string): { done: boolean; delta?: string } => {
    const line = rawLine.replace(/\r$/, '').trim();
    if (!line || line.startsWith(':') || !line.startsWith('data:')) {
      return { done: false };
    }
    const payload = line.slice(5).trim();
    if (!payload) return { done: false };
    if (payload === '[DONE]') return { done: true };

    try {
      const parsed = JSON.parse(payload) as {
        choices?: Array<{ delta?: { content?: unknown } }>;
      };
      const content = parsed.choices?.[0]?.delta?.content;
      if (typeof content === 'string' && content.length > 0) {
        return { done: false, delta: content };
      }
    } catch {
      // Ignore partial or non-JSON keepalive SSE frames.
    }
    return { done: false };
  };

  if (!response.body || typeof response.body.getReader !== 'function') {
    const fullText = await response.text();
    for (const line of fullText.split('\n')) {
      const res = processLine(line);
      if (res.done) return;
      if (res.delta) yield res.delta;
    }
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        const res = processLine(line);
        if (res.done) return;
        if (res.delta) yield res.delta;
        newlineIdx = buffer.indexOf('\n');
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      const res = processLine(buffer);
      if (res.delta) yield res.delta;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
