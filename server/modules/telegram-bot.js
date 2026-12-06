import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { readJsonBody } from '../shared/http.js';
import { rateLimit } from '../shared/rate-limit.js';
import { writeAuditLog } from './auth.js';
import { detectAllowedMedia } from './media.js';
import { formatMasteryRow } from './mastery.js';

const DEFAULT_APP_URL = 'https://app.example.com';
const MAX_TELEGRAM_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_DRAFT_ATTACHMENTS_PER_WORK = 20;

export function computeTelegramWebhookSecret(
  botToken = '',
  explicitSecret = process.env.TELEGRAM_WEBHOOK_SECRET,
) {
  const rawSecret = typeof explicitSecret === 'string' ? explicitSecret.trim() : '';
  const rawToken =
    typeof botToken === 'string' && botToken.trim()
      ? botToken.trim()
      : String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const source = rawSecret || rawToken;
  if (!source) return '';
  return createHmac('sha256', source).update('anymath:telegram:webhook:v1', 'utf8').digest('hex');
}

function verifyWebhookSecret(headerValue, expectedSecret) {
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

function normalizeAppUrl(appUrl) {
  const clean = String(appUrl || process.env.APP_URL || DEFAULT_APP_URL)
    .trim()
    .replace(/\/+$/, '');
  return clean || DEFAULT_APP_URL;
}

function parseCommand(text) {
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

function pluralRu(count, one, few, many) {
  const n = Math.abs(Math.trunc(Number(count) || 0)) % 100;
  const mod10 = n % 10;
  if (n >= 11 && n <= 19) return many;
  if (mod10 === 1) return one;
  if (mod10 >= 2 && mod10 <= 4) return few;
  return many;
}

function formatRuDateTime(value, timeZone = 'Europe/Moscow') {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const opts = {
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

function sanitizeOriginalName(rawName, ext) {
  const base =
    typeof rawName === 'string'
      ? path
          .basename(rawName)
          .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '')
          .trim()
      : '';
  if (!base) return `telegram-solution.${ext}`;
  return base.slice(0, 200);
}

function sanitizeTelegramFilePath(rawPath) {
  if (typeof rawPath !== 'string') return '';
  const cleaned = rawPath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!cleaned || cleaned.includes('\0')) return '';
  const segments = cleaned.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) return '';
  return segments.map((seg) => encodeURIComponent(seg)).join('/');
}

function isAllowedDocumentMime(mimeType) {
  if (typeof mimeType !== 'string') return false;
  const clean = mimeType.trim().toLowerCase();
  return clean === 'application/pdf' || clean.startsWith('image/');
}

async function readResponseBounded(response, maxBytes) {
  const lenHeader = response.headers?.get?.('content-length');
  if (lenHeader) {
    const parsed = Number(lenHeader);
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      return { tooLarge: true };
    }
  }
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks = [];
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

function scrubSecretText(value, secrets) {
  let out = String(value || '');
  for (const secret of secrets) {
    if (secret && secret.length >= 6) {
      out = out.split(secret).join('[redacted]');
    }
  }
  return out;
}

function sanitizeTelegramApiResponse(data, secrets) {
  if (!data || typeof data !== 'object') {
    return { ok: false };
  }
  const result = {
    ok: Boolean(data.ok),
  };
  if (typeof data.result === 'boolean') {
    result.result = data.result;
  }
  if (typeof data.description === 'string') {
    result.description = scrubSecretText(data.description, secrets);
  }
  if (typeof data.error_code === 'number') {
    result.error_code = data.error_code;
  }
  return result;
}

export function registerTelegramBotRoutes(app, ctx) {
  const {
    sql,
    storage,
    auth,
    logger,
    telegramBotToken,
    telegramWebhookSecret,
    appUrl = process.env.APP_URL || DEFAULT_APP_URL,
    fetchImpl = globalThis.fetch,
  } = ctx;

  const baseUrl = normalizeAppUrl(appUrl);
  const webhookLimiter = rateLimit({ windowMs: 60_000, max: 300 });

  function resolveBotToken() {
    const raw =
      telegramBotToken !== undefined ? telegramBotToken : process.env.TELEGRAM_BOT_TOKEN || '';
    return String(raw || '').trim();
  }

  function resolveWebhookSecret(botToken) {
    const explicit =
      telegramWebhookSecret !== undefined
        ? telegramWebhookSecret
        : process.env.TELEGRAM_WEBHOOK_SECRET;
    return computeTelegramWebhookSecret(botToken, explicit);
  }

  async function sendTelegramMessage(botToken, chatId, text) {
    try {
      const response = await fetchImpl(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          disable_web_page_preview: true,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        logger?.warn?.('telegram_bot_send_failed', { status: response.status });
      }
      return response.ok;
    } catch (error) {
      logger?.warn?.('telegram_bot_send_error', {
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  async function buildPlanMessage(user) {
    const [assignments, planItems] = await Promise.all([
      sql`
        SELECT a.id, a.title_override, a.due_at, a.status, h.title AS homework_title
        FROM assignments a
        JOIN homework h ON h.id = a.homework_id
        WHERE a.student_id = ${user.id}
          AND a.status IN ('todo', 'in_progress', 'needs_revision')
        ORDER BY
          CASE WHEN a.due_at IS NULL THEN 1 ELSE 0 END ASC,
          a.due_at ASC,
          a.created_at DESC
        LIMIT 8
      `,
      sql`
        SELECT pi.id, pi.kind, pi.lesson_id, pi.assignment_id, pi.title, pi.due_at, pi.status
        FROM plan_items pi
        JOIN study_plans sp ON sp.id = pi.plan_id
        WHERE sp.student_id = ${user.id}
          AND sp.active = true
          AND pi.status NOT IN ('done', 'submitted')
        ORDER BY pi.sort_order ASC, pi.created_at ASC
        LIMIT 8
      `,
    ]);

    const listedAssignmentIds = new Set(assignments.map((a) => a.id));
    const extraPlanItems = planItems.filter(
      (item) => !item.assignment_id || !listedAssignmentIds.has(item.assignment_id),
    );

    if (!assignments.length && !extraPlanItems.length) {
      return `Сейчас нет открытых заданий и незавершённых пунктов плана.\n\nУчебный план: ${baseUrl}/plan`;
    }

    const lines = [];
    if (assignments.length) {
      lines.push('Открытые задания:');
      for (const row of assignments) {
        const title = row.title_override || row.homework_title || 'Задание';
        const statusSuffix = row.status === 'needs_revision' ? ' (на доработке)' : '';
        const dueStr = row.due_at ? `, срок до ${formatRuDateTime(row.due_at, user.timezone)}` : '';
        lines.push(`- ${title}${statusSuffix}${dueStr}\n  ${baseUrl}/assignment/${row.id}`);
      }
    }

    if (extraPlanItems.length) {
      if (lines.length) lines.push('');
      lines.push('Пункты учебного плана:');
      for (const item of extraPlanItems) {
        const dueStr = item.due_at ? ` (до ${formatRuDateTime(item.due_at, user.timezone)})` : '';
        let itemUrl = '';
        if (item.kind === 'lesson' && item.lesson_id) {
          itemUrl = `${baseUrl}/notes/${item.lesson_id}`;
        } else if (item.assignment_id) {
          itemUrl = `${baseUrl}/assignment/${item.assignment_id}`;
        }
        lines.push(itemUrl ? `- ${item.title}${dueStr}\n  ${itemUrl}` : `- ${item.title}${dueStr}`);
      }
    }

    lines.push('', `Весь план: ${baseUrl}/plan`);
    return lines.join('\n');
  }

  async function buildDueMessage(user) {
    const rows = await sql`
      SELECT *
      FROM topic_mastery
      WHERE user_id = ${user.id}
      ORDER BY mastery_score ASC, topic ASC
    `;

    if (!rows.length) {
      return `Пока нет статистики по темам. После первых выполненных заданий здесь появятся темы для повторения.\n\nПрогресс по темам: ${baseUrl}/mastery`;
    }

    const nowMs = Date.now();
    const formatted = rows.map((row) => formatMasteryRow(row, nowMs));
    const due = formatted
      .filter((item) => item.dueForReview)
      .sort((a, b) => a.retrievability - b.retrievability || a.masteryScore - b.masteryScore);

    if (!due.length) {
      return `Все изученные темы сейчас в хорошем состоянии, срочного повторения не требуется.\n\nПрогресс по темам: ${baseUrl}/mastery`;
    }

    const lines = [
      `Темы для повторения (${due.length} ${pluralRu(due.length, 'тема', 'темы', 'тем')}):`,
    ];
    for (const item of due.slice(0, 10)) {
      const masteryPct = Math.round(item.masteryScore);
      const memoryPct = Math.round(item.retrievability * 100);
      lines.push(`- ${item.topic} — освоение ${masteryPct}%, память ${memoryPct}%`);
    }
    if (due.length > 10) {
      const rest = due.length - 10;
      lines.push(`И ещё ${rest} ${pluralRu(rest, 'тема', 'темы', 'тем')} в кабинете.`);
    }
    lines.push('', `Повторить темы: ${baseUrl}/mastery`);
    return lines.join('\n');
  }

  async function resolveUploadTarget(userId) {
    const draftRows = await sql`
      SELECT a.id, a.title_override, h.title AS homework_title
      FROM drafts d
      JOIN assignments a ON a.id = d.assignment_id
      JOIN homework h ON h.id = a.homework_id
      WHERE d.student_id = ${userId}
        AND a.student_id = ${userId}
        AND a.status IN ('todo', 'in_progress', 'needs_revision')
        AND h.allow_attachments IS DISTINCT FROM false
      ORDER BY d.updated_at DESC
      LIMIT 1
    `;
    if (draftRows.length) {
      const row = draftRows[0];
      return {
        kind: 'assignment',
        id: row.id,
        assignmentId: row.id,
        homeworkId: null,
        title: row.title_override || row.homework_title || 'Задание',
        url: `${baseUrl}/assignment/${row.id}`,
      };
    }

    const assignmentRows = await sql`
      SELECT a.id, a.title_override, h.title AS homework_title
      FROM assignments a
      JOIN homework h ON h.id = a.homework_id
      WHERE a.student_id = ${userId}
        AND a.status IN ('todo', 'in_progress', 'needs_revision')
        AND h.allow_attachments IS DISTINCT FROM false
      ORDER BY a.created_at DESC
      LIMIT 1
    `;
    if (assignmentRows.length) {
      const row = assignmentRows[0];
      return {
        kind: 'assignment',
        id: row.id,
        assignmentId: row.id,
        homeworkId: null,
        title: row.title_override || row.homework_title || 'Задание',
        url: `${baseUrl}/assignment/${row.id}`,
      };
    }

    const hwRows = await sql`
      SELECT id, title
      FROM homework
      WHERE allow_attachments IS DISTINCT FROM false
        AND id NOT LIKE 'prac-%'
      ORDER BY created_at DESC, id DESC
      LIMIT 1
    `;
    if (hwRows.length) {
      const row = hwRows[0];
      return {
        kind: 'homework',
        id: row.id,
        assignmentId: null,
        homeworkId: row.id,
        title: row.title || 'Домашняя работа',
        url: `${baseUrl}/homework/${row.id}`,
      };
    }

    return null;
  }

  async function handleMediaUpload(botToken, chatId, user, message) {
    let fileId = '';
    let declaredSize = null;
    let rawFileName = '';

    if (Array.isArray(message.photo) && message.photo.length > 0) {
      const best = message.photo[message.photo.length - 1];
      fileId = typeof best?.file_id === 'string' ? best.file_id.trim() : '';
      declaredSize = typeof best?.file_size === 'number' ? best.file_size : null;
      rawFileName = 'telegram-photo.jpg';
    } else if (message.document && typeof message.document === 'object') {
      const doc = message.document;
      if (!isAllowedDocumentMime(doc.mime_type)) {
        await sendTelegramMessage(
          botToken,
          chatId,
          'Поддерживаются только изображения JPEG, PNG, WebP и документы PDF.',
        );
        return;
      }
      fileId = typeof doc.file_id === 'string' ? doc.file_id.trim() : '';
      declaredSize = typeof doc.file_size === 'number' ? doc.file_size : null;
      rawFileName = typeof doc.file_name === 'string' ? doc.file_name : '';
    }

    if (!fileId) {
      await sendTelegramMessage(
        botToken,
        chatId,
        'Не удалось прочитать файл из сообщения. Попробуйте отправить фото или PDF ещё раз.',
      );
      return;
    }

    if (declaredSize !== null && declaredSize > MAX_TELEGRAM_UPLOAD_BYTES) {
      await sendTelegramMessage(
        botToken,
        chatId,
        'Файл слишком большой. Максимальный размер — 10 МБ.',
      );
      return;
    }

    const target = await resolveUploadTarget(user.id);
    if (!target) {
      await sendTelegramMessage(
        botToken,
        chatId,
        `Нет открытого задания для прикрепления файла. Сначала откройте работу в кабинете: ${baseUrl}/plan`,
      );
      return;
    }

    const [totalRows, orderRows] =
      target.kind === 'assignment'
        ? await Promise.all([
            sql`
              SELECT COUNT(*)::int AS cnt
              FROM submission_attachments
              WHERE assignment_id = ${target.assignmentId}
                AND submission_id IS NULL
            `,
            sql`
              SELECT COALESCE(MAX(page_order), -1)::int AS max_order
              FROM submission_attachments
              WHERE assignment_id = ${target.assignmentId}
                AND question_id = ''
                AND submission_id IS NULL
            `,
          ])
        : await Promise.all([
            sql`
              SELECT COUNT(*)::int AS cnt
              FROM submission_attachments
              WHERE homework_id = ${target.homeworkId}
                AND assignment_id IS NULL
                AND uploader_id = ${user.id}
                AND submission_id IS NULL
            `,
            sql`
              SELECT COALESCE(MAX(page_order), -1)::int AS max_order
              FROM submission_attachments
              WHERE homework_id = ${target.homeworkId}
                AND assignment_id IS NULL
                AND uploader_id = ${user.id}
                AND question_id = ''
                AND submission_id IS NULL
            `,
          ]);

    const currentCount = Number(totalRows[0]?.cnt || 0);
    if (currentCount >= MAX_DRAFT_ATTACHMENTS_PER_WORK) {
      await sendTelegramMessage(
        botToken,
        chatId,
        `К работе «${target.title}» уже прикреплено максимум файлов (${MAX_DRAFT_ATTACHMENTS_PER_WORK}). Удалите лишние вложения в кабинете: ${target.url}`,
      );
      return;
    }

    let tgFileInfo;
    try {
      const getFileRes = await fetchImpl(`https://api.telegram.org/bot${botToken}/getFile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file_id: fileId }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!getFileRes.ok) {
        throw new Error(`getFile HTTP ${getFileRes.status}`);
      }
      const data = await getFileRes.json();
      if (!data?.ok || !data?.result?.file_path) {
        throw new Error('Telegram getFile returned no file_path');
      }
      tgFileInfo = data.result;
    } catch (error) {
      logger?.warn?.('telegram_bot_get_file_failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      await sendTelegramMessage(
        botToken,
        chatId,
        'Не получилось загрузить файл из Telegram. Попробуйте отправить его ещё раз.',
      );
      return;
    }

    if (typeof tgFileInfo.file_size === 'number' && tgFileInfo.file_size > MAX_TELEGRAM_UPLOAD_BYTES) {
      await sendTelegramMessage(
        botToken,
        chatId,
        'Файл слишком большой. Максимальный размер — 10 МБ.',
      );
      return;
    }

    const safePath = sanitizeTelegramFilePath(tgFileInfo.file_path);
    if (!safePath) {
      await sendTelegramMessage(
        botToken,
        chatId,
        'Некорректный путь к файлу в Telegram. Попробуйте отправить файл ещё раз.',
      );
      return;
    }

    let downloaded;
    try {
      const dlRes = await fetchImpl(`https://api.telegram.org/file/bot${botToken}/${safePath}`, {
        method: 'GET',
        signal: AbortSignal.timeout(15_000),
      });
      if (!dlRes.ok) {
        throw new Error(`download HTTP ${dlRes.status}`);
      }
      downloaded = await readResponseBounded(dlRes, MAX_TELEGRAM_UPLOAD_BYTES);
    } catch (error) {
      logger?.warn?.('telegram_bot_file_download_failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      await sendTelegramMessage(
        botToken,
        chatId,
        'Не получилось скачать файл из Telegram. Попробуйте позже.',
      );
      return;
    }

    if (downloaded.tooLarge) {
      await sendTelegramMessage(
        botToken,
        chatId,
        'Файл слишком большой. Максимальный размер — 10 МБ.',
      );
      return;
    }

    const buffer = downloaded.buffer;
    if (!buffer || buffer.length === 0) {
      await sendTelegramMessage(botToken, chatId, 'Получен пустой файл.');
      return;
    }

    const detected = detectAllowedMedia(buffer);
    if (!detected) {
      await sendTelegramMessage(
        botToken,
        chatId,
        'Поддерживаются только изображения JPEG, PNG, WebP и документы PDF.',
      );
      return;
    }

    const id = randomUUID();
    const storageKey = `submissions/${id}.${detected.ext}`;
    const originalName = sanitizeOriginalName(
      rawFileName || path.basename(tgFileInfo.file_path),
      detected.ext,
    );
    const pageOrder = Number(orderRows[0]?.max_order ?? -1) + 1;

    await storage.put(storageKey, buffer, { contentType: detected.mimeType });
    try {
      await sql`
        INSERT INTO submission_attachments (
          id, submission_id, assignment_id, homework_id, question_id, uploader_id,
          storage_key, original_name, mime_type, size_bytes, page_order
        )
        VALUES (
          ${id},
          NULL,
          ${target.assignmentId},
          ${target.homeworkId},
          '',
          ${user.id},
          ${storageKey},
          ${originalName},
          ${detected.mimeType},
          ${buffer.length},
          ${pageOrder}
        )
      `;
    } catch (error) {
      await storage.delete(storageKey).catch(() => {});
      throw error;
    }

    await writeAuditLog(sql, {
      actorId: user.id,
      action: 'media.telegram_upload',
      entityType: 'submission_attachment',
      entityId: id,
      meta: {
        assignmentId: target.assignmentId,
        homeworkId: target.homeworkId,
        mimeType: detected.mimeType,
        sizeBytes: buffer.length,
      },
    });

    const nextCount = currentCount + 1;
    const filesLabel = pluralRu(nextCount, 'файл', 'файла', 'файлов');
    await sendTelegramMessage(
      botToken,
      chatId,
      `Файл прикреплён к работе «${target.title}».\nВсего в черновике: ${nextCount} ${filesLabel}.\nОткрыть работу: ${target.url}`,
    );
  }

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

    const update = await readJsonBody(c);
    if (!update) {
      return c.json({ error: 'Некорректный JSON' }, 400);
    }

    const message = update.message && typeof update.message === 'object' ? update.message : null;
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

    const userRows = await sql`
      SELECT id, full_name, role, telegram_id, timezone, grammatical_gender
      FROM users
      WHERE telegram_id = ${telegramId}
        AND active = true
      LIMIT 1
    `;
    const user = userRows[0] || null;
    if (!user) {
      await sendTelegramMessage(
        botToken,
        chatId,
        `Ваш Telegram пока не привязан к аккаунту на платформе «Математика».\nПривяжите его в профиле: ${baseUrl}/profile`,
      );
      return c.json({ ok: true });
    }

    if ((Array.isArray(message.photo) && message.photo.length > 0) || message.document) {
      await handleMediaUpload(botToken, chatId, user, message);
      return c.json({ ok: true });
    }

    const parsed = parseCommand(message.text);
    if (parsed) {
      if (parsed.command === 'start' || parsed.command === 'help') {
        const greeting = user.full_name ? `Здравствуйте, ${user.full_name}.` : 'Здравствуйте.';
        await sendTelegramMessage(
          botToken,
          chatId,
          [
            greeting,
            '',
            'Доступные команды:',
            '/plan — активные задания, сроки и учебный план',
            '/due — темы, которые пора повторить',
            '',
            'Также можно просто отправить фото или PDF тетради сюда — файл прикрепится к текущей работе.',
            '',
            `Кабинет: ${baseUrl}/plan`,
          ].join('\n'),
        );
        return c.json({ ok: true });
      }

      if (parsed.command === 'plan') {
        const text = await buildPlanMessage(user);
        await sendTelegramMessage(botToken, chatId, text);
        return c.json({ ok: true });
      }

      if (parsed.command === 'due') {
        const text = await buildDueMessage(user);
        await sendTelegramMessage(botToken, chatId, text);
        return c.json({ ok: true });
      }
    }

    await sendTelegramMessage(
      botToken,
      chatId,
      'Используйте команды /plan или /due, либо отправьте фото или PDF тетради — файл прикрепится к текущей работе. Справка: /help',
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

    try {
      const response = await fetchImpl(`https://api.telegram.org/bot${botToken}/setWebhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: webhookUrl,
          secret_token: secretToken,
          allowed_updates: ['message'],
        }),
        signal: AbortSignal.timeout(10_000),
      });

      const rawJson = await response.json().catch(() => null);
      const sanitized = sanitizeTelegramApiResponse(rawJson, [botToken, secretToken]);

      await writeAuditLog(sql, {
        actorId: c.get('user')?.id || null,
        action: 'telegram.set_webhook',
        entityType: 'telegram_bot',
        entityId: 'webhook',
        meta: {
          webhookUrl,
          ok: sanitized.ok,
          status: response.status,
        },
      });

      return c.json(sanitized, response.ok && sanitized.ok ? 200 : 502);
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
}
