import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Hono } from 'hono';
import type { AppDeps, AppEnv, DbRow } from '../types.ts';
import { sha256Hex } from '../shared/crypto.ts';
import { readJsonBody, runInTx } from '../shared/http.ts';
import { rateLimit } from '../shared/rate-limit.ts';
import { writeAuditLog } from './auth.ts';
import {
  buildSafeUrlButton,
  createTelegramApiClient,
  escapeHtml,
  scrubSecretText,
  type TelegramBotCommand,
  type TelegramCallbackQuery,
  type TelegramMessage,
  type TelegramUpdate,
} from './telegram/api.ts';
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
  buildTeacherMenuScreen,
  buildTeacherOcrScreen,
  buildTeacherQueueScreen,
  buildTeacherStudentsScreen,
} from './telegram/teacher.ts';

const DEFAULT_BOT_COMMANDS: TelegramBotCommand[] = [
  { command: 'start', description: 'Главное меню' },
  { command: 'plan', description: 'План и задания' },
  { command: 'due', description: 'Темы для повторения' },
  { command: 'practice', description: 'Тренировка FSRS' },
  { command: 'upload', description: 'Выбрать работу для фото' },
  { command: 'grades', description: 'Оценки и проверка' },
  { command: 'lessons', description: 'Каталог уроков' },
  { command: 'settings', description: 'Настройки и напоминания' },
  { command: 'help', description: 'Справка по командам' },
];

type LinkBindResult =
  | { ok: true; user: DbRow }
  | { ok: false; message: string };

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

export function registerTelegramBotRoutes(app: Hono<AppEnv>, ctx: AppDeps): void {
  const {
    sql,
    storage,
    auth,
    checkAccess,
    logger,
    telegramBotToken,
    telegramBotHandle,
    telegramWebhookSecret,
    starterBankPath,
    appUrl = process.env.APP_URL || '',
    fetchImpl = globalThis.fetch,
  } = ctx;

  const baseUrl = normalizeAppUrl(appUrl);
  const webhookLimiter = rateLimit({ windowMs: 60_000, max: 300 });
  const linkCodeLimiter = rateLimit({ windowMs: 10 * 60_000, max: 20 });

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
      SELECT id, full_name, role, active, telegram_id, telegram_username,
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

    const update = (await readJsonBody(c)) as TelegramUpdate | null;
    if (!update) {
      return c.json({ error: 'Некорректный JSON' }, 400);
    }

    const rawUpdateId = update.update_id;
    if (
      typeof rawUpdateId === 'number' &&
      Number.isInteger(rawUpdateId) &&
      Number.isSafeInteger(rawUpdateId)
    ) {
      const claimed = await sql<{ update_id: string | number }>`
        INSERT INTO telegram_processed_updates (update_id)
        VALUES (${rawUpdateId})
        ON CONFLICT (update_id) DO NOTHING
        RETURNING update_id
      `;
      if (!claimed.length) {
        return c.json({ ok: true, duplicate: true });
      }
      if (Math.abs(rawUpdateId) % 50 === 0) {
        void sql`
          DELETE FROM telegram_processed_updates
          WHERE created_at < now() - interval '24 hours'
        `.catch(() => {});
      }
    }

    const api = createTelegramApiClient({
      botToken,
      fetchImpl,
      logger,
      secrets: [botToken, expectedSecret],
    });

    // 1. Handle inline keyboard callback queries
    if (update.callback_query && typeof update.callback_query === 'object') {
      const cq = update.callback_query as TelegramCallbackQuery;
      const cbId = typeof cq.id === 'string' ? cq.id.trim() : '';
      const msg = cq.message;
      const chatType = msg?.chat?.type;
      const rawChatId = msg?.chat?.id;
      const rawFromId = cq.from?.id;

      if (
        chatType !== 'private' ||
        rawChatId === undefined ||
        rawChatId === null ||
        rawFromId === undefined ||
        rawFromId === null ||
        cq.from?.is_bot === true
      ) {
        if (cbId) await api.answerCallbackQuery(cbId);
        return c.json({ ok: true });
      }

      const chatId = String(rawChatId).trim();
      const telegramId = String(rawFromId).trim();
      const messageId = typeof msg?.message_id === 'number' ? msg.message_id : null;
      const data = typeof cq.data === 'string' ? cq.data.trim() : '';

      if (!chatId || !telegramId) {
        if (cbId) await api.answerCallbackQuery(cbId);
        return c.json({ ok: true });
      }

      let cbNotice = '';
      let answered = false;
      try {
        const user = await findLinkedUser(telegramId);
        if (!user) {
          if (cbId) {
            await api.answerCallbackQuery(cbId, 'Аккаунт не привязан');
            answered = true;
          }
          const unlinked = unlinkedMessageScreen();
          await api.editMessageText(chatId, messageId, unlinked.text, unlinked.keyboard);
          return c.json({ ok: true });
        }

        let screen: TelegramScreen;
        if (data === 'cb:menu') {
          screen = await buildRoleMenuScreen(user);
        } else if (data === 'cb:plan') {
          screen = await buildStudentPlanScreen({ sql, baseUrl, user });
        } else if (data === 'cb:due') {
          screen = await buildStudentDueScreen({ sql, baseUrl, user });
        } else if (data === 'cb:practice') {
          screen = await buildStudentPracticeScreen({ sql, baseUrl, user, starterBankPath });
        } else if (data === 'cb:grades') {
          screen = await buildStudentGradesScreen({ sql, baseUrl, user });
        } else if (data === 'cb:lessons') {
          screen = await buildStudentLessonsTopicsScreen({ sql, baseUrl, user, checkAccess });
        } else if (data.startsWith('cb:ltopic:')) {
          const idx = Number.parseInt(data.slice('cb:ltopic:'.length), 10);
          screen = await buildStudentLessonsByTopicScreen({
            sql,
            baseUrl,
            user,
            checkAccess,
            topicIndex: idx,
          });
        } else if (data === 'cb:upload') {
          screen = await buildStudentUploadScreen({ sql, baseUrl, user });
        } else if (data.startsWith('cb:pick:a:') || data.startsWith('cb:pick:h:')) {
          const isAssignment = data.startsWith('cb:pick:a:');
          const targetId = data.slice(isAssignment ? 'cb:pick:a:'.length : 'cb:pick:h:'.length);
          const selected = await validateAndSelectUploadTarget(
            sql,
            String(user.id),
            isAssignment ? 'assignment' : 'homework',
            targetId,
            baseUrl,
          );
          if (selected) {
            cbNotice = 'Работа выбрана';
            screen = await buildStudentUploadScreen({
              sql,
              baseUrl,
              user,
              notice: `Выбрана работа «${truncateText(selected.title, 60)}».`,
            });
          } else {
            cbNotice = 'Работа недоступна';
            screen = await buildStudentUploadScreen({
              sql,
              baseUrl,
              user,
              notice: 'Выбранная работа недоступна для загрузки вложений.',
            });
          }
        } else if (data.startsWith('cb:delatt:')) {
          const attId = data.slice('cb:delatt:'.length);
          const delRes = await deleteDraftAttachmentFromBot(
            sql,
            storage,
            String(user.id),
            attId,
          );
          if (delRes.ok) {
            cbNotice = 'Файл удалён';
            screen = await buildStudentUploadScreen({
              sql,
              baseUrl,
              user,
              notice: 'Файл удалён из черновика.',
            });
          } else if (delRes.reason === 'already_submitted') {
            cbNotice = 'Работа уже отправлена';
            screen = await buildStudentUploadScreen({
              sql,
              baseUrl,
              user,
              notice: 'Нельзя удалить файл из уже отправленной работы.',
            });
          } else if (delRes.reason === 'forbidden') {
            cbNotice = 'Нельзя удалить чужой файл';
            screen = await buildStudentUploadScreen({
              sql,
              baseUrl,
              user,
              notice: 'Удалить можно только собственные черновые вложения.',
            });
          } else {
            cbNotice = 'Файл не найден';
            screen = await buildStudentUploadScreen({
              sql,
              baseUrl,
              user,
              notice: 'Файл не найден или уже удалён.',
            });
          }
        } else if (data === 'cb:settings') {
          screen = await buildStudentSettingsScreen({ sql, baseUrl, user });
        } else if (data === 'cb:toggle_rem') {
          const nextOn = await toggleStudentReminders(sql, String(user.id));
          cbNotice = nextOn ? 'Напоминания включены' : 'Напоминания выключены';
          screen = await buildStudentSettingsScreen({
            sql,
            baseUrl,
            user,
            notice: nextOn ? 'Напоминания включены.' : 'Напоминания выключены.',
          });
        } else if (data === 'cb:t_queue' || data === 'cb:t_students' || data === 'cb:t_ocr') {
          if (!isStaffRole(user.role)) {
            cbNotice = 'Недостаточно прав';
            screen = await buildStudentMenuScreen({
              sql,
              baseUrl,
              user,
              notice: 'Этот раздел доступен только преподавателям и администраторам.',
            });
          } else if (data === 'cb:t_queue') {
            screen = await buildTeacherQueueScreen({ sql, baseUrl, user });
          } else if (data === 'cb:t_students') {
            screen = await buildTeacherStudentsScreen({ sql, baseUrl, user });
          } else {
            screen = await buildTeacherOcrScreen({ sql, baseUrl, user });
          }
        } else {
          screen = await buildRoleMenuScreen(user);
        }

        if (cbId) {
          await api.answerCallbackQuery(cbId, cbNotice);
          answered = true;
        }
        await api.editMessageText(chatId, messageId, screen.text, screen.keyboard);
        return c.json({ ok: true });
      } finally {
        if (cbId && !answered) {
          await api.answerCallbackQuery(cbId);
        }
      }
    }

    // 2. Handle standard private messages & media
    const message =
      update.message && typeof update.message === 'object'
        ? (update.message as TelegramMessage)
        : null;
    if (!message) {
      return c.json({ ok: true });
    }

    const chatType = message.chat?.type;
    const rawChatId = message.chat?.id;
    const rawFromId = message.from?.id;
    if (
      chatType !== 'private' ||
      rawChatId === undefined ||
      rawChatId === null ||
      rawFromId === undefined ||
      rawFromId === null ||
      message.from?.is_bot === true
    ) {
      return c.json({ ok: true });
    }

    const chatId = String(rawChatId).trim();
    const telegramId = String(rawFromId).trim();
    if (!chatId || !telegramId) {
      return c.json({ ok: true });
    }

    const parsed = parseCommand(message.text);
    const telegramUsername = cleanTelegramUsername(message.from?.username);

    // Deep-link 1-click binding MUST run before requiring an already-linked user
    if (parsed?.command === 'start' && parsed.args.startsWith('link_')) {
      const code = parsed.args.slice('link_'.length);
      const bindResult = await bindTelegramByLinkCode({
        code,
        telegramId,
        telegramUsername,
      });
      if (!bindResult.ok) {
        const profileUrl = `${baseUrl}/profile`;
        const btnRow = buildActionRow(buildSafeUrlButton('Открыть профиль', profileUrl));
        await api.sendMessage(
          chatId,
          `${escapeHtml(bindResult.message)}\n${formatInlineUrl('Профиль', profileUrl)}`,
          btnRow.length ? [btnRow] : [],
        );
        return c.json({ ok: true });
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
      await api.sendMessage(chatId, welcomeScreen.text, welcomeScreen.keyboard);
      return c.json({ ok: true });
    }

    const user = await findLinkedUser(telegramId);
    if (!user) {
      const unlinked = unlinkedMessageScreen();
      await api.sendMessage(chatId, unlinked.text, unlinked.keyboard);
      return c.json({ ok: true });
    }

    if (
      parsed?.command === 'start' &&
      (parsed.args.startsWith('upload_a_') || parsed.args.startsWith('upload_h_'))
    ) {
      const isAssignment = parsed.args.startsWith('upload_a_');
      const targetId = parsed.args.slice(
        isAssignment ? 'upload_a_'.length : 'upload_h_'.length,
      );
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
      await api.sendMessage(chatId, screen.text, screen.keyboard);
      return c.json({ ok: true });
    }

    if ((Array.isArray(message.photo) && message.photo.length > 0) || message.document) {
      await handleMediaUpload({
        sql,
        storage,
        logger,
        api,
        baseUrl,
        chatId,
        user,
        message,
      });
      return c.json({ ok: true });
    }

    if (parsed) {
      let screen: TelegramScreen | null = null;
      if (parsed.command === 'start' || parsed.command === 'menu' || parsed.command === 'help') {
        screen = await buildRoleMenuScreen(user);
      } else if (parsed.command === 'plan') {
        screen = await buildStudentPlanScreen({ sql, baseUrl, user });
      } else if (parsed.command === 'due') {
        screen = await buildStudentDueScreen({ sql, baseUrl, user });
      } else if (parsed.command === 'practice') {
        screen = await buildStudentPracticeScreen({ sql, baseUrl, user, starterBankPath });
      } else if (parsed.command === 'grades') {
        screen = await buildStudentGradesScreen({ sql, baseUrl, user });
      } else if (parsed.command === 'lessons') {
        screen = await buildStudentLessonsTopicsScreen({ sql, baseUrl, user, checkAccess });
      } else if (parsed.command === 'upload') {
        screen = await buildStudentUploadScreen({ sql, baseUrl, user });
      } else if (parsed.command === 'settings') {
        screen = await buildStudentSettingsScreen({ sql, baseUrl, user });
      } else if (parsed.command === 'queue') {
        screen = isStaffRole(user.role)
          ? await buildTeacherQueueScreen({ sql, baseUrl, user })
          : await buildStudentMenuScreen({
              sql,
              baseUrl,
              user,
              notice: 'Команда /queue доступна только преподавателям и администраторам.',
            });
      } else if (parsed.command === 'students') {
        screen = isStaffRole(user.role)
          ? await buildTeacherStudentsScreen({ sql, baseUrl, user })
          : await buildStudentMenuScreen({
              sql,
              baseUrl,
              user,
              notice: 'Команда /students доступна только преподавателям и администраторам.',
            });
      } else if (parsed.command === 'ocr') {
        screen = isStaffRole(user.role)
          ? await buildTeacherOcrScreen({ sql, baseUrl, user })
          : await buildStudentMenuScreen({
              sql,
              baseUrl,
              user,
              notice: 'Команда /ocr доступна только преподавателям и администраторам.',
            });
      }

      if (screen) {
        await api.sendMessage(chatId, screen.text, screen.keyboard);
        return c.json({ ok: true });
      }
    }

    const hintCommands = isStaffRole(user.role)
      ? '/queue, /students, /ocr, /lessons, /settings'
      : '/plan, /due, /practice, /upload, /grades, /lessons, /settings';
    await api.sendMessage(
      chatId,
      `Используйте команды ${hintCommands}, либо отправьте фото или PDF тетради — файл прикрепится к выбранной работе. Справка: /help`,
      [menuFooterRow('Главное меню')],
    );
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
    const api = createTelegramApiClient({
      botToken,
      fetchImpl,
      logger,
      secrets: [botToken, secretToken],
    });

    try {
      const [webhookResult, commandsResult] = await Promise.all([
        api.setWebhook(webhookUrl, secretToken, ['message', 'callback_query']),
        api.setMyCommands(DEFAULT_BOT_COMMANDS),
      ]);

      const okStatus =
        webhookResult.status >= 200 &&
        webhookResult.status < 300 &&
        webhookResult.response.ok;

      await writeAuditLog(sql, {
        actorId: c.get('user')?.id || null,
        action: 'telegram.set_webhook',
        entityType: 'telegram_bot',
        entityId: 'webhook',
        meta: {
          webhookUrl,
          ok: webhookResult.response.ok,
          commandsOk: commandsResult.ok,
          status: webhookResult.status,
        },
      });

      return c.json(
        {
          ...webhookResult.response,
          commandsOk: commandsResult.ok,
        },
        okStatus ? 200 : 502,
      );
    } catch (error) {
      logger?.warn?.('telegram_set_webhook_failed', {
        error: scrubSecretText(error instanceof Error ? error.message : String(error), [
          botToken,
          secretToken,
        ]),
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
        botHandle,
        webhookInfo: null,
      });
    }

    const secretToken = resolveWebhookSecret(botToken);
    const api = createTelegramApiClient({
      botToken,
      fetchImpl,
      logger,
      secrets: [botToken, secretToken],
    });
    const infoResult = await api.getWebhookInfo();

    return c.json({
      configured: true,
      botHandle,
      webhookInfo: infoResult.webhookInfo,
    });
  });
}
