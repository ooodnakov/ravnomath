import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { autoRetry } from '@grammyjs/auto-retry';
import { Bot, GrammyError, type Api, type BotConfig, type Context } from 'grammy';
import type { BotCommand, Update } from 'grammy/types';
import type { Hono } from 'hono';
import type {
  AppDeps,
  AppEnv,
  AppLogger,
  DbRow,
  FetchLike,
  TelegramBotController,
  TelegramBotMode,
} from '../types.ts';
import { sha256Hex } from '../shared/crypto.ts';
import { readJsonBody, runInTx } from '../shared/http.ts';
import { rateLimit } from '../shared/rate-limit.ts';
import { writeAuditLog } from './auth.ts';
import {
  buildSafeUrlButton,
  createTelegramApiClient,
  escapeHtml,
  sanitizeTelegramWebhookInfo,
  scrubSecretText,
  toGrammyInlineKeyboard,
  type InlineKeyboard,
  type TelegramApiClient,
  type TelegramMessage,
} from './telegram/api.ts';
import {
  buildChatCancelScreen,
  buildTelegramChatMenuScreen,
  buildTelegramChatOpenScreen,
  clearPendingChatReplyState,
  startPendingChatReply,
  tryHandleTelegramChatInboundMessage,
  type TelegramInboundChatMessage,
} from './telegram/chat.ts';
import {
  buildActionRow,
  formatInlineUrl,
  menuFooterRow,
  normalizeAppUrl,
  parseCommand,
  truncateText,
  type TelegramScreen,
} from './telegram/format.ts';
import {
  deleteDraftAttachmentFromBot,
  handleMediaUpload,
  validateAndSelectUploadTarget,
} from './telegram/media.ts';
import {
  buildStudentDueScreen,
  buildStudentGradesScreen,
  buildStudentLessonReaderScreen,
  buildStudentLessonsByTopicScreen,
  buildStudentLessonsTopicsScreen,
  buildStudentMenuScreen,
  buildStudentPlanScreen,
  buildStudentPracticeScreen,
  buildStudentSettingsScreen,
  buildStudentUploadScreen,
  toggleStudentReminders,
} from './telegram/student.ts';
import {
  isAiTutorConfigured,
  streamOpenAiChat,
  streamTelegramText,
} from './telegram/stream.ts';
import {
  buildTeacherMenuScreen,
  buildTeacherOcrScreen,
  buildTeacherQueueScreen,
  buildTeacherStudentsScreen,
} from './telegram/teacher.ts';

export const DEFAULT_BOT_COMMANDS: BotCommand[] = [
  { command: 'start', description: 'Главное меню' },
  { command: 'plan', description: 'План и задания' },
  { command: 'due', description: 'Темы для повторения' },
  { command: 'practice', description: 'Тренировка FSRS' },
  { command: 'upload', description: 'Выбрать работу для фото' },
  { command: 'grades', description: 'Оценки и проверка' },
  { command: 'lessons', description: 'Каталог уроков' },
  { command: 'messages', description: 'Сообщения и диалоги' },
  { command: 'ask', description: 'Вопрос по математике' },
  { command: 'settings', description: 'Настройки и напоминания' },
  { command: 'help', description: 'Справка по командам' },
];

const ALLOWED_UPDATES = ['message', 'callback_query'] as const;

type LinkBindResult =
  | { ok: true; user: DbRow }
  | { ok: false; message: string };

export function resolveTelegramBotMode(raw: unknown): TelegramBotMode {
  return typeof raw === 'string' && raw.trim().toLowerCase() === 'webhook'
    ? 'webhook'
    : 'polling';
}

export function computeTelegramWebhookSecret(
  botToken = '',
  explicitSecret: string | undefined = process.env.TELEGRAM_WEBHOOK_SECRET,
): string {
  const rawSecret = typeof explicitSecret === 'string' ? explicitSecret.trim() : '';
  const rawToken =
    typeof botToken === 'string' && botToken.trim()
      ? botToken.trim()
      : String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const source = rawSecret || rawToken;
  if (!source) return '';
  return createHmac('sha256', source).update('anymath:telegram:webhook:v1', 'utf8').digest('hex');
}

function verifyWebhookSecret(headerValue: unknown, expectedSecret: unknown): boolean {
  if (typeof headerValue !== 'string' || typeof expectedSecret !== 'string') return false;
  if (!headerValue || !expectedSecret) return false;
  const actual = Buffer.from(headerValue, 'utf8');
  const expected = Buffer.from(expectedSecret, 'utf8');
  if (actual.length !== expected.length) {
    timingSafeEqual(expected, expected);
    return false;
  }
  return timingSafeEqual(actual, expected);
}

function isStaffRole(role: unknown): boolean {
  return role === 'teacher' || role === 'admin';
}

function cleanTelegramUsername(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/^@+/, '').trim().slice(0, 64);
}

function buildSyntheticBotInfo(botHandle: string): NonNullable<BotConfig<Context>['botInfo']> {
  return {
    id: 0,
    is_bot: true,
    first_name: 'Математика',
    username: botHandle || 'anymath_bot',
    can_join_groups: false,
    can_read_all_group_messages: false,
    supports_guest_queries: false,
    supports_inline_queries: false,
    needs_inline_query_location: false,
    can_connect_to_business: false,
    has_main_web_app: false,
    has_topics_enabled: false,
    allows_users_to_create_topics: false,
    has_topic_sidebar: false,
    can_manage_bots: false,
    supports_join_request_queries: false,
  };
}

function createGrammyFetchAdapter(fetchImpl: FetchLike): typeof fetch {
  return ((input: string | URL | Request, init?: RequestInit) => {
    const urlStr =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    return fetchImpl(urlStr, {
      method: init?.method,
      headers: init?.headers,
      body: init?.body,
      signal: init?.signal ?? undefined,
    });
  }) as typeof fetch;
}

function createGrammyTelegramApiAdapter(
  grammyApi: Api,
  {
    botToken,
    fetchImpl,
    logger,
    secrets,
  }: {
    botToken: string;
    fetchImpl: FetchLike;
    logger?: AppLogger | null;
    secrets: string[];
  },
): TelegramApiClient {
  const fallbackClient = createTelegramApiClient({
    botToken,
    fetchImpl,
    logger,
    secrets,
  });

  async function sendMessage(
    chatId: string,
    text: string,
    keyboard?: InlineKeyboard,
  ): Promise<boolean> {
    const replyMarkup = toGrammyInlineKeyboard(keyboard);
    try {
      await grammyApi.sendMessage(chatId, text, {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      });
      return true;
    } catch (error) {
      logger?.warn?.('telegram_bot_send_error', {
        error: scrubSecretText(error instanceof Error ? error.message : String(error), secrets),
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
    const replyMarkup = toGrammyInlineKeyboard(keyboard);
    try {
      await grammyApi.editMessageText(chatId, messageId, text, {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      });
      return true;
    } catch (error) {
      if (error instanceof GrammyError) {
        if (error.error_code === 400 && /message is not modified/i.test(error.description)) {
          return true;
        }
        logger?.warn?.('telegram_bot_edit_fallback', {
          status: error.error_code,
          description: scrubSecretText(error.description, secrets),
        });
      } else {
        logger?.warn?.('telegram_bot_edit_error', {
          error: scrubSecretText(error instanceof Error ? error.message : String(error), secrets),
        });
      }
    }
    return sendMessage(chatId, text, keyboard);
  }

  async function answerCallbackQuery(callbackQueryId: string, text?: string): Promise<boolean> {
    if (!callbackQueryId) return false;
    try {
      const cleanText = typeof text === 'string' && text.trim() ? text.trim().slice(0, 200) : '';
      await grammyApi.answerCallbackQuery(callbackQueryId, cleanText ? { text: cleanText } : undefined);
      return true;
    } catch (error) {
      logger?.warn?.('telegram_bot_answer_cb_error', {
        error: scrubSecretText(error instanceof Error ? error.message : String(error), secrets),
      });
      return false;
    }
  }

  return {
    sendMessage,
    editMessageText,
    answerCallbackQuery,
    setMyCommands: fallbackClient.setMyCommands,
    setWebhook: fallbackClient.setWebhook,
    getWebhookInfo: fallbackClient.getWebhookInfo,
    getFile: async (fileId: string) => {
      const file = await grammyApi.getFile(fileId);
      if (!file.file_path) {
        throw new Error('Telegram getFile returned no file_path');
      }
      return {
        file_path: file.file_path,
        ...(typeof file.file_size === 'number' ? { file_size: file.file_size } : {}),
      };
    },
    downloadFileBounded: fallbackClient.downloadFileBounded,
  };
}

function matchPrivateCommand(commands: string | string[]) {
  const set = new Set(Array.isArray(commands) ? commands : [commands]);
  return (ctx: Context): boolean => {
    const parsed = parseCommand(ctx.message?.text);
    if (!parsed || !set.has(parsed.command)) return false;
    ctx.match = parsed.args;
    return true;
  };
}

function matchStartPrefix(prefixes: string | string[]) {
  const list = Array.isArray(prefixes) ? prefixes : [prefixes];
  return (ctx: Context): boolean => {
    const parsed = parseCommand(ctx.message?.text);
    if (!parsed || parsed.command !== 'start') return false;
    if (!list.some((prefix) => parsed.args.startsWith(prefix))) return false;
    ctx.match = parsed.args;
    return true;
  };
}

export interface CreateTelegramBotOptions {
  botToken: string;
  botHandle?: string;
  webhookSecret?: string;
  baseUrl: string;
  deps: AppDeps;
  updateDedupeState?: WeakMap<object, { duplicate: boolean }>;
}

const AI_TUTOR_SYSTEM_PROMPT = [
  'Ты терпеливый и точный репетитор по математике для платформы «Математика».',
  'Отвечай строго на русском языке, кратко, ясно и по шагам.',
  'Используй формулы в LaTeX ($...$ и $$...$$) и аккуратное форматирование Markdown.',
  'Помогай понять метод решения и давай наводящие шаги; никогда не выдумывай и не раскрывай готовые ключи ответов к непроверенным домашним заданиям.',
  'Пиши спокойно: без восклицательных знаков и без эмодзи.',
].join('\n');

export function createTelegramBot({
  botToken,
  botHandle = '',
  webhookSecret = '',
  baseUrl,
  deps,
  updateDedupeState = new WeakMap<object, { duplicate: boolean }>(),
}: CreateTelegramBotOptions): Bot {
  const { sql, storage, checkAccess, logger, starterBankPath, fetchImpl } = deps;
  const aiBaseUrl = (deps.telegramAiBaseUrl ?? process.env.TELEGRAM_AI_BASE_URL ?? '').trim();
  const aiApiKey = (deps.telegramAiApiKey ?? process.env.TELEGRAM_AI_API_KEY ?? '').trim();
  const aiModel = (deps.telegramAiModel ?? process.env.TELEGRAM_AI_MODEL ?? '').trim();
  const allSecrets = [botToken, webhookSecret, aiApiKey].filter(Boolean);
  const linkedUserByUpdate = new WeakMap<object, DbRow>();
  const inFlightUpdateIds = new Set<number>();

  const bot = new Bot(botToken, {
    client: {
      fetch: createGrammyFetchAdapter(fetchImpl),
      timeoutSeconds: 60,
    },
    botInfo: buildSyntheticBotInfo(botHandle),
  });

  bot.api.config.use(
    autoRetry({
      maxRetryAttempts: 2,
      maxDelaySeconds: 5,
      rethrowHttpErrors: true,
    }),
  );

  bot.catch((err) => {
    const updateId = err.ctx?.update?.update_id;
    const rawMsg = err.error instanceof Error ? err.error.message : String(err.error);
    logger?.error?.('telegram_bot_error', {
      ...(updateId !== undefined ? { updateId } : {}),
      error: scrubSecretText(rawMsg, allSecrets),
    });
  });

  function unlinkedMessageScreen(): TelegramScreen {
    const profileUrl = `${baseUrl}/profile`;
    const btnRow = buildActionRow(buildSafeUrlButton('Открыть профиль', profileUrl));
    return {
      text: [
        'Ваш Telegram пока не привязан к аккаунту на платформе «Математика».',
        formatInlineUrl('Привяжите его в профиле', profileUrl),
      ].join('\n'),
      keyboard: btnRow.length ? [btnRow] : [],
    };
  }

  async function buildRoleMenuScreen(user: DbRow, notice = ''): Promise<TelegramScreen> {
    if (isStaffRole(user.role)) {
      const screen = await buildTeacherMenuScreen({ sql, baseUrl, user });
      if (!notice) return screen;
      return {
        text: `${escapeHtml(notice)}\n\n${screen.text}`,
        keyboard: screen.keyboard,
      };
    }
    return buildStudentMenuScreen({ sql, baseUrl, user, notice });
  }

  async function findLinkedUser(telegramId: string): Promise<DbRow | null> {
    const rows = await sql`
      SELECT id, email, full_name, role, active, telegram_id, telegram_username,
             telegram_reminders, timezone, grammatical_gender
      FROM users
      WHERE telegram_id = ${telegramId}
        AND active = true
      LIMIT 1
    `;
    return rows[0] || null;
  }

  async function bindTelegramByLinkCode({
    code,
    telegramId,
    telegramUsername,
  }: {
    code: string;
    telegramId: string;
    telegramUsername: string;
  }): Promise<LinkBindResult> {
    const cleanCode = code.trim();
    if (!cleanCode || cleanCode.length > 128) {
      return {
        ok: false,
        message: 'Ссылка для привязки недействительна. Получите новую ссылку в профиле.',
      };
    }

    const tokenHash = sha256Hex(cleanCode);

    try {
      return await runInTx<LinkBindResult>(sql, async (txSql) => {
        const tokenRows = await txSql<{
          token_hash: string;
          user_id: string;
          expires_at: string | Date;
          used_at: string | Date | null;
        }>`
          SELECT token_hash, user_id, expires_at, used_at
          FROM telegram_link_tokens
          WHERE token_hash = ${tokenHash}
          FOR UPDATE
        `;
        if (!tokenRows.length) {
          return {
            ok: false,
            message: 'Ссылка для привязки не найдена. Создайте новую ссылку в профиле.',
          };
        }
        const tokenRow = tokenRows[0];
        if (tokenRow.used_at !== null) {
          return {
            ok: false,
            message: 'Эта ссылка для привязки уже использована. Создайте новую ссылку в профиле.',
          };
        }
        if (new Date(tokenRow.expires_at).getTime() <= Date.now()) {
          return {
            ok: false,
            message: 'Срок действия ссылки истёк. Создайте новую ссылку в профиле.',
          };
        }

        const userRows = await txSql`
          SELECT id, full_name, role, active, telegram_id, telegram_username,
                 telegram_reminders, timezone, grammatical_gender
          FROM users
          WHERE id = ${tokenRow.user_id}
            AND active = true
          LIMIT 1
        `;
        if (!userRows.length) {
          return {
            ok: false,
            message: 'Учётная запись для этой ссылки не найдена или отключена.',
          };
        }
        const targetUser = userRows[0];

        if (targetUser.telegram_id && String(targetUser.telegram_id) !== telegramId) {
          return {
            ok: false,
            message:
              'К этому аккаунту уже привязан другой Telegram. Сначала отвяжите его в профиле.',
          };
        }

        const conflictRows = await txSql<{ id: string }>`
          SELECT id
          FROM users
          WHERE telegram_id = ${telegramId}
            AND id <> ${targetUser.id}
          LIMIT 1
        `;
        if (conflictRows.length) {
          return {
            ok: false,
            message: 'Этот Telegram уже привязан к другому аккаунту на платформе.',
          };
        }

        const claimed = await txSql<{ user_id: string }>`
          UPDATE telegram_link_tokens
          SET used_at = now()
          WHERE token_hash = ${tokenHash}
            AND used_at IS NULL
            AND expires_at > now()
          RETURNING user_id
        `;
        if (!claimed.length) {
          return {
            ok: false,
            message: 'Ссылка для привязки недействительна или уже использована.',
          };
        }

        const updatedRows = await txSql`
          UPDATE users
          SET telegram_id = ${telegramId},
              telegram_username = CASE
                WHEN ${telegramUsername} <> '' THEN ${telegramUsername}
                ELSE telegram_username
              END
          WHERE id = ${targetUser.id}
          RETURNING id, full_name, role, active, telegram_id, telegram_username,
                    telegram_reminders, timezone, grammatical_gender
        `;
        return { ok: true, user: updatedRows[0] || targetUser };
      });
    } catch (err: unknown) {
      if (
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        (err as { code?: unknown }).code === '23505'
      ) {
        return {
          ok: false,
          message: 'Этот Telegram уже привязан к другому аккаунту на платформе.',
        };
      }
      throw err;
    }
  }

  function apiFor(ctx: Context): TelegramApiClient {
    return createGrammyTelegramApiAdapter(ctx.api, {
      botToken,
      fetchImpl,
      logger,
      secrets: allSecrets,
    });
  }

  async function sendScreen(ctx: Context, chatId: string, screen: TelegramScreen): Promise<boolean> {
    return apiFor(ctx).sendMessage(chatId, screen.text, screen.keyboard);
  }

  async function runCallbackAction(
    ctx: Context,
    handler: (user: DbRow) => Promise<{ screen: TelegramScreen; notice?: string }>,
  ): Promise<void> {
    const cbId = ctx.callbackQuery?.id ? String(ctx.callbackQuery.id).trim() : '';
    const chatId = String(ctx.chat!.id).trim();
    const telegramId = String(ctx.from!.id).trim();
    const messageId =
      typeof ctx.callbackQuery?.message?.message_id === 'number'
        ? ctx.callbackQuery.message.message_id
        : null;
    const api = apiFor(ctx);
    let answered = false;

    try {
      const user = await findLinkedUser(telegramId);
      if (!user) {
        if (cbId) {
          await api.answerCallbackQuery(cbId, 'Аккаунт не привязан');
          answered = true;
        }
        await api.editMessageText(
          chatId,
          messageId,
          unlinkedMessageScreen().text,
          unlinkedMessageScreen().keyboard,
        );
        return;
      }

      const { screen, notice = '' } = await handler(user);
      if (cbId) {
        await api.answerCallbackQuery(cbId, notice);
        answered = true;
      }
      await api.editMessageText(chatId, messageId, screen.text, screen.keyboard);
    } finally {
      if (cbId && !answered) {
        await api.answerCallbackQuery(cbId);
      }
    }
  }

  // 1. Update ID deduplication middleware (first middleware before auth/routing).
  // Persist completion only after downstream processing succeeds so transient
  // errors never drop Telegram retries.
  bot.use(async (ctx, next) => {
    const rawUpdateId = ctx.update?.update_id;
    if (
      typeof rawUpdateId === 'number' &&
      Number.isInteger(rawUpdateId) &&
      Number.isSafeInteger(rawUpdateId)
    ) {
      if (inFlightUpdateIds.has(rawUpdateId)) {
        const state = updateDedupeState.get(ctx.update);
        if (state) state.duplicate = true;
        return;
      }
      inFlightUpdateIds.add(rawUpdateId);
      try {
        const existing = await sql<{ update_id: string | number }>`
          SELECT update_id
          FROM telegram_processed_updates
          WHERE update_id = ${rawUpdateId}
          LIMIT 1
        `;
        if (existing.length) {
          const state = updateDedupeState.get(ctx.update);
          if (state) state.duplicate = true;
          return;
        }
        await next();
        await sql`
          INSERT INTO telegram_processed_updates (update_id)
          VALUES (${rawUpdateId})
          ON CONFLICT (update_id) DO NOTHING
        `;
        if (Math.abs(rawUpdateId) % 50 === 0) {
          void sql`
            DELETE FROM telegram_processed_updates
            WHERE created_at < now() - interval '24 hours'
          `.catch(() => {});
        }
      } finally {
        inFlightUpdateIds.delete(rawUpdateId);
      }
      return;
    }
    await next();
  });

  // 2. Private-chat & non-bot sender guard
  bot.use(async (ctx, next) => {
    const chatType = ctx.chat?.type;
    const rawChatId = ctx.chat?.id;
    const rawFromId = ctx.from?.id;

    if (
      chatType !== 'private' ||
      rawChatId === undefined ||
      rawChatId === null ||
      rawFromId === undefined ||
      rawFromId === null ||
      ctx.from?.is_bot === true
    ) {
      if (ctx.callbackQuery?.id) {
        await apiFor(ctx).answerCallbackQuery(String(ctx.callbackQuery.id).trim());
      }
      return;
    }

    const chatId = String(rawChatId).trim();
    const telegramId = String(rawFromId).trim();
    if (!chatId || !telegramId) {
      if (ctx.callbackQuery?.id) {
        await apiFor(ctx).answerCallbackQuery(String(ctx.callbackQuery.id).trim());
      }
      return;
    }

    await next();
  });

  // 3. Callback query handlers (`cb:*`)
  bot.callbackQuery('cb:menu', (ctx) =>
    runCallbackAction(ctx, async (user) => ({ screen: await buildRoleMenuScreen(user) })),
  );
  bot.callbackQuery('cb:plan', (ctx) =>
    runCallbackAction(ctx, async (user) => ({
      screen: await buildStudentPlanScreen({ sql, baseUrl, user }),
    })),
  );
  bot.callbackQuery('cb:due', (ctx) =>
    runCallbackAction(ctx, async (user) => ({
      screen: await buildStudentDueScreen({ sql, baseUrl, user }),
    })),
  );
  bot.callbackQuery('cb:practice', (ctx) =>
    runCallbackAction(ctx, async (user) => ({
      screen: await buildStudentPracticeScreen({ sql, baseUrl, user, starterBankPath }),
    })),
  );
  bot.callbackQuery('cb:grades', (ctx) =>
    runCallbackAction(ctx, async (user) => ({
      screen: await buildStudentGradesScreen({ sql, baseUrl, user }),
    })),
  );
  bot.callbackQuery('cb:lessons', (ctx) =>
    runCallbackAction(ctx, async (user) => ({
      screen: await buildStudentLessonsTopicsScreen({ sql, baseUrl, user, checkAccess }),
    })),
  );
  bot.callbackQuery(/^cb:ltopic:(-?\d+)$/, (ctx) =>
    runCallbackAction(ctx, async (user) => {
      const idx = Number.parseInt(String(ctx.match?.[1] ?? '0'), 10);
      return {
        screen: await buildStudentLessonsByTopicScreen({
          sql,
          baseUrl,
          user,
          checkAccess,
          topicIndex: idx,
        }),
      };
    }),
  );
  bot.callbackQuery(/^cb:l(?:read|r):(.+):(-?\d+)$/, (ctx) =>
    runCallbackAction(ctx, async (user) => {
      const noteId = String(ctx.match?.[1] ?? '');
      const page = Number.parseInt(String(ctx.match?.[2] ?? '0'), 10);
      return {
        screen: await buildStudentLessonReaderScreen({
          sql,
          baseUrl,
          user,
          checkAccess,
          noteId,
          page,
        }),
      };
    }),
  );
  bot.callbackQuery('cb:noop', async (ctx) => {
    const cbId = ctx.callbackQuery?.id ? String(ctx.callbackQuery.id).trim() : '';
    if (cbId) {
      await apiFor(ctx).answerCallbackQuery(cbId);
    }
  });
  bot.callbackQuery('cb:upload', (ctx) =>
    runCallbackAction(ctx, async (user) => ({
      screen: await buildStudentUploadScreen({ sql, baseUrl, user }),
    })),
  );
  bot.callbackQuery(/^cb:pick:(a|h):(.+)$/, (ctx) =>
    runCallbackAction(ctx, async (user) => {
      const isAssignment = ctx.match?.[1] === 'a';
      const targetId = String(ctx.match?.[2] ?? '');
      const selected = await validateAndSelectUploadTarget(
        sql,
        String(user.id),
        isAssignment ? 'assignment' : 'homework',
        targetId,
        baseUrl,
      );
      if (selected) {
        return {
          notice: 'Работа выбрана',
          screen: await buildStudentUploadScreen({
            sql,
            baseUrl,
            user,
            notice: `Выбрана работа «${truncateText(selected.title, 60)}».`,
          }),
        };
      }
      return {
        notice: 'Работа недоступна',
        screen: await buildStudentUploadScreen({
          sql,
          baseUrl,
          user,
          notice: 'Выбранная работа недоступна для загрузки вложений.',
        }),
      };
    }),
  );
  bot.callbackQuery(/^cb:delatt:(.+)$/, (ctx) =>
    runCallbackAction(ctx, async (user) => {
      const attId = String(ctx.match?.[1] ?? '');
      const delRes = await deleteDraftAttachmentFromBot(
        sql,
        storage,
        String(user.id),
        attId,
      );
      if (delRes.ok) {
        return {
          notice: 'Файл удалён',
          screen: await buildStudentUploadScreen({
            sql,
            baseUrl,
            user,
            notice: 'Файл удалён из черновика.',
          }),
        };
      }
      if (delRes.reason === 'already_submitted') {
        return {
          notice: 'Работа уже отправлена',
          screen: await buildStudentUploadScreen({
            sql,
            baseUrl,
            user,
            notice: 'Нельзя удалить файл из уже отправленной работы.',
          }),
        };
      }
      if (delRes.reason === 'forbidden') {
        return {
          notice: 'Нельзя удалить чужой файл',
          screen: await buildStudentUploadScreen({
            sql,
            baseUrl,
            user,
            notice: 'Удалить можно только собственные черновые вложения.',
          }),
        };
      }
      return {
        notice: 'Файл не найден',
        screen: await buildStudentUploadScreen({
          sql,
          baseUrl,
          user,
          notice: 'Файл не найден или уже удалён.',
        }),
      };
    }),
  );
  bot.callbackQuery('cb:settings', (ctx) =>
    runCallbackAction(ctx, async (user) => ({
      screen: await buildStudentSettingsScreen({ sql, baseUrl, user }),
    })),
  );
  bot.callbackQuery('cb:toggle_rem', (ctx) =>
    runCallbackAction(ctx, async (user) => {
      const nextOn = await toggleStudentReminders(sql, String(user.id));
      return {
        notice: nextOn ? 'Напоминания включены' : 'Напоминания выключены',
        screen: await buildStudentSettingsScreen({
          sql,
          baseUrl,
          user,
          notice: nextOn ? 'Напоминания включены.' : 'Напоминания выключены.',
        }),
      };
    }),
  );
  bot.callbackQuery(['cb:t_queue', 'cb:t_students', 'cb:t_ocr'], (ctx) =>
    runCallbackAction(ctx, async (user) => {
      if (!isStaffRole(user.role)) {
        return {
          notice: 'Недостаточно прав',
          screen: await buildStudentMenuScreen({
            sql,
            baseUrl,
            user,
            notice: 'Этот раздел доступен только преподавателям и администраторам.',
          }),
        };
      }
      const data = ctx.callbackQuery?.data;
      if (data === 'cb:t_queue') {
        return { screen: await buildTeacherQueueScreen({ sql, baseUrl, user }) };
      }
      if (data === 'cb:t_students') {
        return { screen: await buildTeacherStudentsScreen({ sql, baseUrl, user }) };
      }
      return { screen: await buildTeacherOcrScreen({ sql, baseUrl, user }) };
    }),
  );
  async function runChatReplyCallback(
    ctx: Context,
    target: { peerId?: string; groupId?: string },
  ): Promise<void> {
    const cbId = ctx.callbackQuery?.id ? String(ctx.callbackQuery.id).trim() : '';
    const chatId = String(ctx.chat!.id).trim();
    const telegramId = String(ctx.from!.id).trim();
    const sourceMessageId =
      typeof ctx.callbackQuery?.message?.message_id === 'number'
        ? ctx.callbackQuery.message.message_id
        : null;
    const api = apiFor(ctx);
    let answered = false;

    try {
      const user = await findLinkedUser(telegramId);
      if (!user) {
        if (cbId) {
          await api.answerCallbackQuery(cbId, 'Аккаунт не привязан');
          answered = true;
        }
        await sendScreen(ctx, chatId, unlinkedMessageScreen());
        return;
      }

      const started = await startPendingChatReply({
        sql,
        user,
        chatId,
        sourceMessageId,
        peerId: target.peerId ?? null,
        groupId: target.groupId ?? null,
      });
      if (!started.ok) {
        if (cbId) {
          await api.answerCallbackQuery(cbId, started.error);
          answered = true;
        }
        await api.sendMessage(chatId, escapeHtml(started.error), [
          [{ text: 'Сообщения', callback_data: 'chat:menu' }],
          menuFooterRow('Главное меню'),
        ]);
        return;
      }

      if (cbId) {
        await api.answerCallbackQuery(cbId, started.toast);
        answered = true;
      }
      await sendScreen(ctx, chatId, started.promptScreen);
    } finally {
      if (cbId && !answered) {
        await api.answerCallbackQuery(cbId);
      }
    }
  }

  bot.callbackQuery('chat:menu', (ctx) =>
    runCallbackAction(ctx, async (user) => ({
      screen: await buildTelegramChatMenuScreen({
        sql,
        baseUrl,
        user,
        chatHub: deps.chatHub ?? null,
      }),
    })),
  );
  bot.callbackQuery(/^chat:open:(.+)$/, (ctx) =>
    runCallbackAction(ctx, async (user) =>
      buildTelegramChatOpenScreen({
        sql,
        baseUrl,
        user,
        peerId: String(ctx.match?.[1] ?? ''),
        chatHub: deps.chatHub ?? null,
      }),
    ),
  );
  bot.callbackQuery(/^chat:openg:(.+)$/, (ctx) =>
    runCallbackAction(ctx, async (user) =>
      buildTelegramChatOpenScreen({
        sql,
        baseUrl,
        user,
        groupId: String(ctx.match?.[1] ?? ''),
        chatHub: deps.chatHub ?? null,
      }),
    ),
  );
  bot.callbackQuery(/^chat:reply:(.+)$/, (ctx) =>
    runChatReplyCallback(ctx, { peerId: String(ctx.match?.[1] ?? '') }),
  );
  bot.callbackQuery(/^chat:replyg:(.+)$/, (ctx) =>
    runChatReplyCallback(ctx, { groupId: String(ctx.match?.[1] ?? '') }),
  );
  bot.callbackQuery('chat:cancel', (ctx) =>
    runCallbackAction(ctx, async (user) => {
      const cleared = await clearPendingChatReplyState(sql, String(user.id));
      return {
        notice: cleared ? 'Ответ отменён' : 'Нет активного ответа',
        screen: buildChatCancelScreen(cleared),
      };
    }),
  );
  bot.on('callback_query', (ctx) =>
    runCallbackAction(ctx, async (user) => ({ screen: await buildRoleMenuScreen(user) })),
  );

  // 4. Deep-link 1-click binding MUST run before requiring an already-linked user
  bot.filter(matchStartPrefix('link_'), async (ctx) => {
    const chatId = String(ctx.chat!.id).trim();
    const telegramId = String(ctx.from!.id).trim();
    const telegramUsername = cleanTelegramUsername(ctx.from?.username);
    const args = typeof ctx.match === 'string' ? ctx.match : '';
    const code = args.slice('link_'.length);

    const bindResult = await bindTelegramByLinkCode({
      code,
      telegramId,
      telegramUsername,
    });
    if (!bindResult.ok) {
      const profileUrl = `${baseUrl}/profile`;
      const btnRow = buildActionRow(buildSafeUrlButton('Открыть профиль', profileUrl));
      await apiFor(ctx).sendMessage(
        chatId,
        `${escapeHtml(bindResult.message)}\n${formatInlineUrl('Профиль', profileUrl)}`,
        btnRow.length ? [btnRow] : [],
      );
      return;
    }

    await writeAuditLog(sql, {
      actorId: String(bindResult.user.id),
      action: 'telegram.bot_linked',
      entityType: 'user',
      entityId: String(bindResult.user.id),
      meta: { telegramId, telegramUsername },
    });

    const welcomeScreen = await buildRoleMenuScreen(
      bindResult.user,
      'Аккаунт успешно привязан к Telegram.',
    );
    await sendScreen(ctx, chatId, welcomeScreen);
  });

  // 5. All other message updates require an active linked user
  bot.on('message', async (ctx, next) => {
    const chatId = String(ctx.chat!.id).trim();
    const telegramId = String(ctx.from!.id).trim();
    const user = await findLinkedUser(telegramId);
    if (!user) {
      await sendScreen(ctx, chatId, unlinkedMessageScreen());
      return;
    }
    linkedUserByUpdate.set(ctx.update, user);
    await next();
  });

  // 6. Deep-link upload target selection (/start upload_a_<id> | upload_h_<id>)
  bot.filter(matchStartPrefix(['upload_a_', 'upload_h_']), async (ctx) => {
    const user = linkedUserByUpdate.get(ctx.update)!;
    const chatId = String(ctx.chat!.id).trim();
    const args = typeof ctx.match === 'string' ? ctx.match : '';
    const isAssignment = args.startsWith('upload_a_');
    const targetId = args.slice(isAssignment ? 'upload_a_'.length : 'upload_h_'.length);

    const selected = await validateAndSelectUploadTarget(
      sql,
      String(user.id),
      isAssignment ? 'assignment' : 'homework',
      targetId,
      baseUrl,
    );
    const screen = await buildStudentUploadScreen({
      sql,
      baseUrl,
      user,
      notice: selected
        ? `Выбрана работа «${truncateText(selected.title, 60)}».`
        : 'Работа не найдена или недоступна для загрузки вложений.',
    });
    await sendScreen(ctx, chatId, screen);
  });

  // 7. Commands (must run before chat-reply text routing so /cancel, /messages, /menu always work)
  bot.filter(matchPrivateCommand(['start', 'menu', 'help']), async (ctx) => {
    const user = linkedUserByUpdate.get(ctx.update)!;
    await sendScreen(ctx, String(ctx.chat!.id).trim(), await buildRoleMenuScreen(user));
  });
  bot.filter(matchPrivateCommand('messages'), async (ctx) => {
    const user = linkedUserByUpdate.get(ctx.update)!;
    await sendScreen(
      ctx,
      String(ctx.chat!.id).trim(),
      await buildTelegramChatMenuScreen({
        sql,
        baseUrl,
        user,
        chatHub: deps.chatHub ?? null,
      }),
    );
  });
  bot.filter(matchPrivateCommand('cancel'), async (ctx) => {
    const user = linkedUserByUpdate.get(ctx.update)!;
    const cleared = await clearPendingChatReplyState(sql, String(user.id));
    await sendScreen(ctx, String(ctx.chat!.id).trim(), buildChatCancelScreen(cleared));
  });
  bot.filter(matchPrivateCommand('plan'), async (ctx) => {
    const user = linkedUserByUpdate.get(ctx.update)!;
    await sendScreen(
      ctx,
      String(ctx.chat!.id).trim(),
      await buildStudentPlanScreen({ sql, baseUrl, user }),
    );
  });
  bot.filter(matchPrivateCommand('due'), async (ctx) => {
    const user = linkedUserByUpdate.get(ctx.update)!;
    await sendScreen(
      ctx,
      String(ctx.chat!.id).trim(),
      await buildStudentDueScreen({ sql, baseUrl, user }),
    );
  });
  bot.filter(matchPrivateCommand('practice'), async (ctx) => {
    const user = linkedUserByUpdate.get(ctx.update)!;
    await sendScreen(
      ctx,
      String(ctx.chat!.id).trim(),
      await buildStudentPracticeScreen({ sql, baseUrl, user, starterBankPath }),
    );
  });
  bot.filter(matchPrivateCommand('grades'), async (ctx) => {
    const user = linkedUserByUpdate.get(ctx.update)!;
    await sendScreen(
      ctx,
      String(ctx.chat!.id).trim(),
      await buildStudentGradesScreen({ sql, baseUrl, user }),
    );
  });
  bot.filter(matchPrivateCommand('lessons'), async (ctx) => {
    const user = linkedUserByUpdate.get(ctx.update)!;
    await sendScreen(
      ctx,
      String(ctx.chat!.id).trim(),
      await buildStudentLessonsTopicsScreen({ sql, baseUrl, user, checkAccess }),
    );
  });
  bot.filter(matchPrivateCommand('ask'), async (ctx) => {
    const chatId = String(ctx.chat!.id).trim();
    const aiEnv = {
      TELEGRAM_AI_BASE_URL: aiBaseUrl,
      TELEGRAM_AI_API_KEY: aiApiKey,
      TELEGRAM_AI_MODEL: aiModel,
    };
    if (!isAiTutorConfigured(aiEnv)) {
      await apiFor(ctx).sendMessage(
        chatId,
        'ИИ-помощник сейчас не подключён. Посмотрите конспекты в /lessons или задайте вопрос преподавателю.',
        [menuFooterRow('Главное меню')],
      );
      return;
    }

    const question = (typeof ctx.match === 'string' ? ctx.match : '').trim().slice(0, 1500);
    if (!question) {
      await apiFor(ctx).sendMessage(
        chatId,
        'Напишите вопрос после команды, например: /ask Как решать квадратные уравнения.',
        [menuFooterRow('Главное меню')],
      );
      return;
    }

    try {
      const chunks = streamOpenAiChat({
        baseUrl: aiBaseUrl,
        apiKey: aiApiKey || undefined,
        model: aiModel,
        systemPrompt: AI_TUTOR_SYSTEM_PROMPT,
        userPrompt: question,
        fetchImpl,
      });
      const result = await streamTelegramText(chunks, {
        botToken,
        chatId,
        fetchImpl,
        replyMarkup: { inline_keyboard: [menuFooterRow('Главное меню')] },
      });
      if (!result.ok) {
        await apiFor(ctx).sendMessage(
          chatId,
          'Не удалось получить ответ от помощника. Попробуйте задать вопрос чуть позже.',
          [menuFooterRow('Главное меню')],
        );
      }
    } catch (error) {
      logger?.warn?.('telegram_ask_ai_error', {
        error: scrubSecretText(error instanceof Error ? error.message : String(error), allSecrets),
      });
      await apiFor(ctx).sendMessage(
        chatId,
        'Не удалось получить ответ от помощника. Попробуйте задать вопрос чуть позже.',
        [menuFooterRow('Главное меню')],
      );
    }
  });
  bot.filter(matchPrivateCommand('upload'), async (ctx) => {
    const user = linkedUserByUpdate.get(ctx.update)!;
    await sendScreen(
      ctx,
      String(ctx.chat!.id).trim(),
      await buildStudentUploadScreen({ sql, baseUrl, user }),
    );
  });
  bot.filter(matchPrivateCommand('settings'), async (ctx) => {
    const user = linkedUserByUpdate.get(ctx.update)!;
    await sendScreen(
      ctx,
      String(ctx.chat!.id).trim(),
      await buildStudentSettingsScreen({ sql, baseUrl, user }),
    );
  });
  bot.filter(matchPrivateCommand('queue'), async (ctx) => {
    const user = linkedUserByUpdate.get(ctx.update)!;
    const screen = isStaffRole(user.role)
      ? await buildTeacherQueueScreen({ sql, baseUrl, user })
      : await buildStudentMenuScreen({
          sql,
          baseUrl,
          user,
          notice: 'Команда /queue доступна только преподавателям и администраторам.',
        });
    await sendScreen(ctx, String(ctx.chat!.id).trim(), screen);
  });
  bot.filter(matchPrivateCommand('students'), async (ctx) => {
    const user = linkedUserByUpdate.get(ctx.update)!;
    const screen = isStaffRole(user.role)
      ? await buildTeacherStudentsScreen({ sql, baseUrl, user })
      : await buildStudentMenuScreen({
          sql,
          baseUrl,
          user,
          notice: 'Команда /students доступна только преподавателям и администраторам.',
        });
    await sendScreen(ctx, String(ctx.chat!.id).trim(), screen);
  });
  bot.filter(matchPrivateCommand('ocr'), async (ctx) => {
    const user = linkedUserByUpdate.get(ctx.update)!;
    const screen = isStaffRole(user.role)
      ? await buildTeacherOcrScreen({ sql, baseUrl, user })
      : await buildStudentMenuScreen({
          sql,
          baseUrl,
          user,
          notice: 'Команда /ocr доступна только преподавателям и администраторам.',
        });
    await sendScreen(ctx, String(ctx.chat!.id).trim(), screen);
  });

  // 8. Chat reply routing (native reply_to_message lookup first, then active chat_reply state)
  bot.on('message', async (ctx, next) => {
    const user = linkedUserByUpdate.get(ctx.update)!;
    const chatId = String(ctx.chat!.id).trim();
    const handled = await tryHandleTelegramChatInboundMessage({
      deps,
      api: apiFor(ctx),
      baseUrl,
      chatId,
      user,
      message: ctx.message as unknown as TelegramInboundChatMessage,
    });
    if (handled) return;
    await next();
  });

  // 9. Photo & PDF media upload to active homework/assignment draft
  bot.on(['message:photo', 'message:document'], async (ctx) => {
    const user = linkedUserByUpdate.get(ctx.update)!;
    const chatId = String(ctx.chat!.id).trim();
    await handleMediaUpload({
      sql,
      storage,
      logger,
      api: apiFor(ctx),
      baseUrl,
      chatId,
      user,
      message: ctx.message as unknown as TelegramMessage,
    });
  });

  // 10. Fallback for any other private message
  bot.on('message', async (ctx) => {
    const user = linkedUserByUpdate.get(ctx.update)!;
    const hintCommands = isStaffRole(user.role)
      ? '/queue, /students, /ocr, /lessons, /messages, /settings'
      : '/plan, /due, /practice, /upload, /grades, /lessons, /messages, /ask, /settings';
    await apiFor(ctx).sendMessage(
      String(ctx.chat!.id).trim(),
      `Используйте команды ${hintCommands}, либо отправьте фото или PDF тетради — файл прикрепится к выбранной работе. Справка: /help`,
      [menuFooterRow('Главное меню')],
    );
  });

  return bot;
}

export function registerTelegramBotRoutes(
  app: Hono<AppEnv>,
  ctx: AppDeps,
): TelegramBotController {
  const {
    sql,
    auth,
    logger,
    telegramBotToken,
    telegramBotHandle,
    telegramBotMode,
    telegramWebhookSecret,
    appUrl = process.env.APP_URL || '',
  } = ctx;

  const baseUrl = normalizeAppUrl(appUrl);
  const webhookLimiter = rateLimit({ windowMs: 60_000, max: 300 });
  const linkCodeLimiter = rateLimit({ windowMs: 10 * 60_000, max: 20 });
  const updateDedupeState = new WeakMap<object, { duplicate: boolean }>();

  let currentMode: TelegramBotMode = resolveTelegramBotMode(
    telegramBotMode !== undefined ? telegramBotMode : process.env.TELEGRAM_BOT_MODE,
  );
  let cachedBotToken = '';
  let cachedBot: Bot | null = null;
  let pollingRunPromise: Promise<void> | null = null;
  let startingPromise: Promise<{ commandsOk: boolean }> | null = null;

  function resolveBotToken(): string {
    const raw =
      telegramBotToken !== undefined ? telegramBotToken : process.env.TELEGRAM_BOT_TOKEN || '';
    return String(raw || '').trim();
  }

  function resolveBotHandle(): string {
    const raw =
      telegramBotHandle !== undefined ? telegramBotHandle : process.env.TELEGRAM_BOT_HANDLE || '';
    return String(raw || '').trim().replace(/^@+/, '');
  }

  function resolveWebhookSecret(botToken: string): string {
    const explicit =
      telegramWebhookSecret !== undefined
        ? telegramWebhookSecret
        : process.env.TELEGRAM_WEBHOOK_SECRET;
    return computeTelegramWebhookSecret(botToken, explicit);
  }

  function getOrCreateBot(botToken: string): Bot {
    if (cachedBot && cachedBotToken === botToken) {
      return cachedBot;
    }
    cachedBotToken = botToken;
    cachedBot = createTelegramBot({
      botToken,
      botHandle: resolveBotHandle(),
      webhookSecret: resolveWebhookSecret(botToken),
      baseUrl,
      deps: ctx,
      updateDedupeState,
    });
    return cachedBot;
  }

  function isPolling(): boolean {
    return Boolean(cachedBot?.isRunning());
  }

  async function startPollingInternal({ force = false }: { force?: boolean } = {}): Promise<{
    commandsOk: boolean;
  }> {
    const botToken = resolveBotToken();
    if (!botToken) {
      return { commandsOk: false };
    }
    if (!force && currentMode !== 'polling') {
      return { commandsOk: false };
    }

    const bot = getOrCreateBot(botToken);
    if (bot.isRunning()) {
      currentMode = 'polling';
      return { commandsOk: true };
    }
    if (startingPromise) {
      return startingPromise;
    }

    const secrets = [botToken, resolveWebhookSecret(botToken)].filter(Boolean);

    startingPromise = (async () => {
      // Clear any active webhook without dropping queued updates so polling drains them immediately
      try {
        await bot.api.deleteWebhook({ drop_pending_updates: false });
      } catch (err) {
        const safeErr = scrubSecretText(
          err instanceof Error ? err.message : String(err),
          secrets,
        );
        logger?.warn?.('telegram_delete_webhook_failed', { error: safeErr });
        if (force) {
          throw err;
        }
      }

      let commandsOk = true;
      try {
        await bot.api.setMyCommands(DEFAULT_BOT_COMMANDS);
      } catch (err) {
        commandsOk = false;
        logger?.warn?.('telegram_set_my_commands_error', {
          error: scrubSecretText(err instanceof Error ? err.message : String(err), secrets),
        });
      }

      currentMode = 'polling';

      let resolveStarted!: () => void;
      let rejectStarted!: (err: unknown) => void;
      const startedSignal = new Promise<void>((res, rej) => {
        resolveStarted = res;
        rejectStarted = rej;
      });
      let settledStart = false;

      const runPromise = bot
        .start({
          allowed_updates: [...ALLOWED_UPDATES],
          drop_pending_updates: false,
          onStart: (botInfo) => {
            logger?.info?.('telegram_polling_started', {
              username: botInfo.username || resolveBotHandle(),
            });
            if (!settledStart) {
              settledStart = true;
              resolveStarted();
            }
          },
        })
        .catch((err) => {
          const safeErr = scrubSecretText(
            err instanceof Error ? err.message : String(err),
            secrets,
          );
          logger?.error?.('telegram_polling_failed', { error: safeErr });
          if (!settledStart) {
            settledStart = true;
            rejectStarted(err);
          }
        })
        .finally(() => {
          if (pollingRunPromise === runPromise) {
            pollingRunPromise = null;
          }
        });

      pollingRunPromise = runPromise;

      try {
        await startedSignal;
      } catch (err) {
        if (force) throw err;
      }

      return { commandsOk };
    })().finally(() => {
      startingPromise = null;
    });

    return startingPromise;
  }

  async function stopPolling(): Promise<void> {
    if (startingPromise) {
      await startingPromise.catch(() => {});
    }
    const bot = cachedBot;
    if (!bot) return;
    if (bot.isRunning()) {
      try {
        await bot.stop();
      } catch (err) {
        const botToken = resolveBotToken();
        const secrets = [botToken, resolveWebhookSecret(botToken)].filter(Boolean);
        logger?.warn?.('telegram_polling_stop_error', {
          error: scrubSecretText(err instanceof Error ? err.message : String(err), secrets),
        });
      }
    }
    if (pollingRunPromise) {
      await pollingRunPromise.catch(() => {});
    }
  }

  // POST /api/auth/telegram/link-code
  app.post('/api/auth/telegram/link-code', auth.requireUser, linkCodeLimiter, async (c) => {
    const user = c.get('user');
    if (!user) {
      return c.json({ error: 'Требуется вход в систему' }, 401);
    }

    const botToken = resolveBotToken();
    if (!botToken) {
      return c.json({ error: 'Telegram бот не настроен на сервере' }, 503);
    }

    const rows = await sql<{ id: string; telegram_id: string | null }>`
      SELECT id, telegram_id
      FROM users
      WHERE id = ${user.id}
      LIMIT 1
    `;
    if (!rows.length) {
      return c.json({ error: 'Пользователь не найден' }, 404);
    }
    if (rows[0].telegram_id) {
      return c.json({ error: 'Telegram уже привязан к вашему аккаунту' }, 409);
    }

    const code = randomBytes(16).toString('hex');
    const tokenHash = sha256Hex(code);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    await sql`
      DELETE FROM telegram_link_tokens
      WHERE user_id = ${user.id}
        AND (expires_at < now() OR used_at IS NOT NULL)
    `;
    await sql`
      INSERT INTO telegram_link_tokens (token_hash, user_id, expires_at)
      VALUES (${tokenHash}, ${user.id}, ${expiresAt}::timestamptz)
    `;

    const botHandle = resolveBotHandle();
    const deepLink = botHandle ? `https://t.me/${botHandle}?start=link_${code}` : '';

    return c.json(
      {
        ok: true,
        code,
        botHandle,
        deepLink,
        expiresAt,
      },
      201,
    );
  });

  // POST /api/telegram/webhook
  app.post('/api/telegram/webhook', webhookLimiter, async (c) => {
    const botToken = resolveBotToken();
    if (!botToken) {
      return c.json({ error: 'Telegram бот не настроен на сервере' }, 503);
    }

    const expectedSecret = resolveWebhookSecret(botToken);
    const headerSecret = c.req.header('x-telegram-bot-api-secret-token') || '';
    if (!verifyWebhookSecret(headerSecret, expectedSecret)) {
      return c.json({ error: 'Некорректный секрет вебхука' }, 401);
    }

    const update = (await readJsonBody(c)) as Update | null;
    if (!update || typeof update !== 'object') {
      return c.json({ error: 'Некорректный JSON' }, 400);
    }

    const state = { duplicate: false };
    updateDedupeState.set(update, state);

    const bot = getOrCreateBot(botToken);
    try {
      await bot.handleUpdate(update);
    } catch (error) {
      const secrets = [botToken, expectedSecret].filter(Boolean);
      logger?.error?.('telegram_webhook_handle_error', {
        updateId: update.update_id,
        error: scrubSecretText(error instanceof Error ? error.message : String(error), secrets),
      });
      return c.json({ error: 'Ошибка обработки обновления Telegram' }, 500);
    } finally {
      updateDedupeState.delete(update);
    }

    if (state.duplicate) {
      return c.json({ ok: true, duplicate: true });
    }
    return c.json({ ok: true });
  });

  // POST /api/admin/telegram/set-webhook
  const requireAdmin = auth.requireRole('admin');
  app.post('/api/admin/telegram/set-webhook', requireAdmin, async (c) => {
    const botToken = resolveBotToken();
    if (!botToken) {
      return c.json({ error: 'Telegram бот не настроен на сервере' }, 503);
    }

    const webhookUrl = `${baseUrl}/api/telegram/webhook`;
    const secretToken = resolveWebhookSecret(botToken);
    const secrets = [botToken, secretToken].filter(Boolean);
    const bot = getOrCreateBot(botToken);

    try {
      const [webhookOk, commandsOk] = await Promise.all([
        bot.api.setWebhook(webhookUrl, {
          secret_token: secretToken,
          allowed_updates: [...ALLOWED_UPDATES],
        }),
        bot.api
          .setMyCommands(DEFAULT_BOT_COMMANDS)
          .then(() => true)
          .catch((cmdErr) => {
            logger?.warn?.('telegram_set_my_commands_error', {
              error: scrubSecretText(
                cmdErr instanceof Error ? cmdErr.message : String(cmdErr),
                secrets,
              ),
            });
            return false;
          }),
      ]);

      if (webhookOk) {
        currentMode = 'webhook';
        await stopPolling();
      }

      await writeAuditLog(sql, {
        actorId: c.get('user')?.id || null,
        action: 'telegram.set_webhook',
        entityType: 'telegram_bot',
        entityId: 'webhook',
        meta: {
          webhookUrl,
          ok: Boolean(webhookOk),
          commandsOk,
          mode: currentMode,
        },
      });

      return c.json(
        {
          ok: Boolean(webhookOk),
          result: Boolean(webhookOk),
          commandsOk,
          mode: currentMode,
          pollingActive: isPolling(),
        },
        webhookOk ? 200 : 502,
      );
    } catch (error) {
      logger?.warn?.('telegram_set_webhook_failed', {
        error: scrubSecretText(error instanceof Error ? error.message : String(error), secrets),
      });
      return c.json({ ok: false, error: 'Не удалось связаться с Telegram API' }, 502);
    }
  });

  // POST /api/admin/telegram/start-polling
  app.post('/api/admin/telegram/start-polling', requireAdmin, async (c) => {
    const botToken = resolveBotToken();
    if (!botToken) {
      return c.json({ error: 'Telegram бот не настроен на сервере' }, 503);
    }

    const secretToken = resolveWebhookSecret(botToken);
    const secrets = [botToken, secretToken].filter(Boolean);

    try {
      const { commandsOk } = await startPollingInternal({ force: true });

      await writeAuditLog(sql, {
        actorId: c.get('user')?.id || null,
        action: 'telegram.start_polling',
        entityType: 'telegram_bot',
        entityId: 'polling',
        meta: {
          mode: currentMode,
          pollingActive: isPolling(),
          commandsOk,
        },
      });

      return c.json({
        ok: true,
        configured: true,
        mode: currentMode,
        pollingActive: isPolling(),
        botHandle: resolveBotHandle(),
        commandsOk,
      });
    } catch (error) {
      logger?.warn?.('telegram_start_polling_failed', {
        error: scrubSecretText(error instanceof Error ? error.message : String(error), secrets),
      });
      return c.json({ ok: false, error: 'Не удалось связаться с Telegram API' }, 502);
    }
  });

  // GET /api/admin/telegram/status
  app.get('/api/admin/telegram/status', requireAdmin, async (c) => {
    const botToken = resolveBotToken();
    const botHandle = resolveBotHandle();
    if (!botToken) {
      return c.json({
        configured: false,
        mode: currentMode,
        pollingActive: false,
        botHandle,
        webhookInfo: null,
      });
    }

    const secretToken = resolveWebhookSecret(botToken);
    const secrets = [botToken, secretToken].filter(Boolean);
    const bot = getOrCreateBot(botToken);

    let webhookInfo = null;
    try {
      const rawInfo = await bot.api.getWebhookInfo();
      webhookInfo = sanitizeTelegramWebhookInfo(rawInfo, secrets);
    } catch (error) {
      logger?.warn?.('telegram_get_webhook_info_error', {
        error: scrubSecretText(error instanceof Error ? error.message : String(error), secrets),
      });
    }

    return c.json({
      configured: true,
      mode: currentMode,
      pollingActive: isPolling(),
      botHandle,
      webhookInfo,
    });
  });

  return {
    get mode() {
      return currentMode;
    },
    startPolling: async () => {
      await startPollingInternal({ force: false });
    },
    stopPolling,
    isPolling,
  };
}
