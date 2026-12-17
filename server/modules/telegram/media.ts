import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { AppLogger, DbRow, SqlClient, StorageProvider } from '../../types.ts';
import { writeAuditLog } from '../auth.ts';
import { detectAllowedMedia, type DetectedMedia } from '../media.ts';
import {
  buildSafeUrlButton,
  escapeHtml,
  sanitizeTelegramFilePath,
  type InlineKeyboard,
  type TelegramApiClient,
  type TelegramMessage,
} from './api.ts';
import {
  buildActionRow,
  formatInlineUrl,
  menuFooterRow,
  pluralRu,
  safeCallbackData,
  truncateText,
} from './format.ts';

export const MAX_TELEGRAM_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_DRAFT_ATTACHMENTS_PER_WORK = 20;

export type TelegramUploadTarget =
  | {
      kind: 'assignment';
      id: string;
      assignmentId: string;
      homeworkId: null;
      title: string;
      url: string;
    }
  | {
      kind: 'homework';
      id: string;
      assignmentId: null;
      homeworkId: string;
      title: string;
      url: string;
    };

export interface DraftAttachmentSummary {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  uploaderId: string | null;
}

export type DeleteDraftAttachmentResult =
  | { ok: true; originalName: string }
  | { ok: false; reason: 'not_found' | 'forbidden' | 'already_submitted' };

function isAllowedDocumentMime(mimeType: unknown): boolean {
  if (typeof mimeType !== 'string') return false;
  const clean = mimeType.trim().toLowerCase();
  return clean === 'application/pdf' || clean.startsWith('image/');
}

function sanitizeOriginalName(rawName: unknown, ext: string): string {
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

function buildAssignmentTarget(
  row: DbRow,
  baseUrl: string,
): TelegramUploadTarget {
  const id = String(row.id);
  return {
    kind: 'assignment',
    id,
    assignmentId: id,
    homeworkId: null,
    title: String(row.title_override || row.homework_title || 'Задание'),
    url: `${baseUrl}/assignment/${id}`,
  };
}

function buildHomeworkTarget(row: DbRow, baseUrl: string): TelegramUploadTarget {
  const id = String(row.id);
  return {
    kind: 'homework',
    id,
    assignmentId: null,
    homeworkId: id,
    title: String(row.title || 'Домашняя работа'),
    url: `${baseUrl}/homework/${id}`,
  };
}

export async function setSavedUploadTarget(
  sql: SqlClient,
  userId: string,
  kind: 'assignment' | 'homework',
  targetId: string,
): Promise<void> {
  await sql`
    INSERT INTO telegram_bot_sessions (user_id, target_kind, target_id, updated_at)
    VALUES (${userId}, ${kind}, ${targetId}, now())
    ON CONFLICT (user_id) DO UPDATE
    SET target_kind = EXCLUDED.target_kind,
        target_id = EXCLUDED.target_id,
        updated_at = now()
  `;
}

export async function validateAndSelectUploadTarget(
  sql: SqlClient,
  userId: string,
  kind: 'assignment' | 'homework',
  targetId: string,
  baseUrl: string,
): Promise<TelegramUploadTarget | null> {
  const cleanId = targetId.trim();
  if (!cleanId) return null;

  if (kind === 'assignment') {
    const rows = await sql`
      SELECT a.id, a.title_override, h.title AS homework_title
      FROM assignments a
      JOIN homework h ON h.id = a.homework_id
      WHERE a.id = ${cleanId}
        AND a.student_id = ${userId}
        AND a.archived_at IS NULL
        AND a.status IN ('todo', 'in_progress', 'needs_revision')
        AND h.allow_attachments IS DISTINCT FROM false
      LIMIT 1
    `;
    if (!rows.length) return null;
    await setSavedUploadTarget(sql, userId, 'assignment', cleanId);
    return buildAssignmentTarget(rows[0], baseUrl);
  }

  const hwRows = await sql`
    SELECT id, title
    FROM homework
    WHERE id = ${cleanId}
      AND is_public = true
      AND allow_attachments IS DISTINCT FROM false
      AND id NOT LIKE 'prac-%'
    LIMIT 1
  `;
  if (!hwRows.length) return null;
  await setSavedUploadTarget(sql, userId, 'homework', cleanId);
  return buildHomeworkTarget(hwRows[0], baseUrl);
}

export async function getSavedUploadTarget(
  sql: SqlClient,
  userId: string,
  baseUrl: string,
): Promise<TelegramUploadTarget | null> {
  const sessionRows = await sql<{ target_kind: string | null; target_id: string | null }>`
    SELECT target_kind, target_id
    FROM telegram_bot_sessions
    WHERE user_id = ${userId}
    LIMIT 1
  `;
  if (!sessionRows.length) return null;
  const { target_kind: kind, target_id: targetId } = sessionRows[0];
  if (!targetId || (kind !== 'assignment' && kind !== 'homework')) return null;

  if (kind === 'assignment') {
    const rows = await sql`
      SELECT a.id, a.title_override, h.title AS homework_title
      FROM assignments a
      JOIN homework h ON h.id = a.homework_id
      WHERE a.id = ${targetId}
        AND a.student_id = ${userId}
        AND a.archived_at IS NULL
        AND a.status IN ('todo', 'in_progress', 'needs_revision')
        AND h.allow_attachments IS DISTINCT FROM false
      LIMIT 1
    `;
    return rows.length ? buildAssignmentTarget(rows[0], baseUrl) : null;
  }

  const hwRows = await sql`
    SELECT id, title
    FROM homework
    WHERE id = ${targetId}
      AND is_public = true
      AND allow_attachments IS DISTINCT FROM false
      AND id NOT LIKE 'prac-%'
    LIMIT 1
  `;
  return hwRows.length ? buildHomeworkTarget(hwRows[0], baseUrl) : null;
}

/**
 * Resolves upload target in strict priority:
 * 1) Explicit saved target in `telegram_bot_sessions` (validated open & attachments allowed)
 * 2) Latest open `drafts`
 * 3) Latest open `assignments`
 * 4) Latest general `homework` (`id NOT LIKE 'prac-%'`)
 */
export async function resolveUploadTarget(
  sql: SqlClient,
  userId: string,
  baseUrl: string,
): Promise<TelegramUploadTarget | null> {
  const saved = await getSavedUploadTarget(sql, userId, baseUrl);
  if (saved) return saved;

  const draftRows = await sql`
    SELECT a.id, a.title_override, h.title AS homework_title
    FROM drafts d
    JOIN assignments a ON a.id = d.assignment_id
    JOIN homework h ON h.id = a.homework_id
    WHERE d.student_id = ${userId}
      AND a.student_id = ${userId}
      AND a.archived_at IS NULL
      AND a.status IN ('todo', 'in_progress', 'needs_revision')
      AND h.allow_attachments IS DISTINCT FROM false
    ORDER BY d.updated_at DESC
    LIMIT 1
  `;
  if (draftRows.length) {
    return buildAssignmentTarget(draftRows[0], baseUrl);
  }

  const assignmentRows = await sql`
    SELECT a.id, a.title_override, h.title AS homework_title
    FROM assignments a
    JOIN homework h ON h.id = a.homework_id
    WHERE a.student_id = ${userId}
      AND a.archived_at IS NULL
      AND a.status IN ('todo', 'in_progress', 'needs_revision')
      AND h.allow_attachments IS DISTINCT FROM false
    ORDER BY a.created_at DESC
    LIMIT 1
  `;
  if (assignmentRows.length) {
    return buildAssignmentTarget(assignmentRows[0], baseUrl);
  }

  const hwRows = await sql`
    SELECT id, title
    FROM homework
    WHERE is_public = true
      AND allow_attachments IS DISTINCT FROM false
      AND id NOT LIKE 'prac-%'
    ORDER BY created_at DESC, id DESC
    LIMIT 1
  `;
  if (hwRows.length) {
    return buildHomeworkTarget(hwRows[0], baseUrl);
  }

  return null;
}

export async function listUploadTargets(
  sql: SqlClient,
  userId: string,
  baseUrl: string,
): Promise<TelegramUploadTarget[]> {
  const [assignmentRows, hwRows] = await Promise.all([
    sql`
      SELECT a.id, a.title_override, h.title AS homework_title
      FROM assignments a
      JOIN homework h ON h.id = a.homework_id
      WHERE a.student_id = ${userId}
        AND a.archived_at IS NULL
        AND a.status IN ('todo', 'in_progress', 'needs_revision')
        AND h.allow_attachments IS DISTINCT FROM false
      ORDER BY
        CASE WHEN a.due_at IS NULL THEN 1 ELSE 0 END ASC,
        a.due_at ASC,
        a.created_at DESC
      LIMIT 6
    `,
    sql`
      SELECT id, title
      FROM homework
      WHERE is_public = true
        AND allow_attachments IS DISTINCT FROM false
        AND id NOT LIKE 'prac-%'
      ORDER BY created_at DESC, id DESC
      LIMIT 4
    `,
  ]);

  const combined: TelegramUploadTarget[] = [
    ...assignmentRows.map((row) => buildAssignmentTarget(row, baseUrl)),
    ...hwRows.map((row) => buildHomeworkTarget(row, baseUrl)),
  ];
  return combined.slice(0, 6);
}

export async function listDraftAttachmentsForTarget(
  sql: SqlClient,
  userId: string,
  target: TelegramUploadTarget,
): Promise<{ totalCount: number; items: DraftAttachmentSummary[] }> {
  const [countRows, rows] =
    target.kind === 'assignment'
      ? await Promise.all([
          sql<{ cnt: number | string }>`
            SELECT COUNT(*)::int AS cnt
            FROM submission_attachments
            WHERE assignment_id = ${target.assignmentId}
              AND submission_id IS NULL
          `,
          sql`
            SELECT id, original_name, mime_type, size_bytes, uploader_id
            FROM submission_attachments
            WHERE assignment_id = ${target.assignmentId}
              AND submission_id IS NULL
            ORDER BY page_order DESC, created_at DESC
            LIMIT 5
          `,
        ])
      : await Promise.all([
          sql<{ cnt: number | string }>`
            SELECT COUNT(*)::int AS cnt
            FROM submission_attachments
            WHERE homework_id = ${target.homeworkId}
              AND assignment_id IS NULL
              AND uploader_id = ${userId}
              AND submission_id IS NULL
          `,
          sql`
            SELECT id, original_name, mime_type, size_bytes, uploader_id
            FROM submission_attachments
            WHERE homework_id = ${target.homeworkId}
              AND assignment_id IS NULL
              AND uploader_id = ${userId}
              AND submission_id IS NULL
            ORDER BY page_order DESC, created_at DESC
            LIMIT 5
          `,
        ]);

  return {
    totalCount: Number(countRows[0]?.cnt || 0),
    items: rows.map((row) => ({
      id: String(row.id),
      originalName: String(row.original_name || ''),
      mimeType: String(row.mime_type || ''),
      sizeBytes: Number(row.size_bytes || 0),
      uploaderId: row.uploader_id ? String(row.uploader_id) : null,
    })),
  };
}

/**
 * Deletes a draft attachment uploaded by `userId`.
 * Verifies `uploader_id = userId`, `submission_id IS NULL`, and assignment ownership when `assignment_id` is set.
 */
export async function deleteDraftAttachmentFromBot(
  sql: SqlClient,
  storage: StorageProvider,
  userId: string,
  attachmentId: string,
): Promise<DeleteDraftAttachmentResult> {
  const cleanId = attachmentId.trim();
  if (!cleanId) return { ok: false, reason: 'not_found' };

  const rows = await sql<{
    id: string;
    storage_key: string;
    original_name: string;
    uploader_id: string | null;
    submission_id: string | null;
    assignment_id: string | null;
    homework_id: string | null;
    assignment_student_id: string | null;
  }>`
    SELECT sa.id, sa.storage_key, sa.original_name, sa.uploader_id,
           sa.submission_id, sa.assignment_id, sa.homework_id,
           a.student_id AS assignment_student_id
    FROM submission_attachments sa
    LEFT JOIN assignments a ON a.id = sa.assignment_id
    WHERE sa.id = ${cleanId}
    LIMIT 1
  `;

  if (!rows.length) return { ok: false, reason: 'not_found' };
  const row = rows[0];

  if (row.submission_id !== null) {
    return { ok: false, reason: 'already_submitted' };
  }
  if (row.uploader_id !== userId) {
    return { ok: false, reason: 'forbidden' };
  }
  if (row.assignment_id !== null && row.assignment_student_id !== userId) {
    return { ok: false, reason: 'forbidden' };
  }

  const deleted = await sql<{ id: string; storage_key: string }>`
    DELETE FROM submission_attachments
    WHERE id = ${cleanId}
      AND uploader_id = ${userId}
      AND submission_id IS NULL
    RETURNING id, storage_key
  `;
  if (!deleted.length) {
    return { ok: false, reason: 'not_found' };
  }

  await storage.delete(deleted[0].storage_key).catch(() => {});

  await writeAuditLog(sql, {
    actorId: userId,
    action: 'media.telegram_delete',
    entityType: 'submission_attachment',
    entityId: cleanId,
    meta: {
      assignmentId: row.assignment_id || null,
      homeworkId: row.homework_id || null,
    },
  });

  return { ok: true, originalName: String(row.original_name || '') };
}

export interface HandleMediaUploadInput {
  sql: SqlClient;
  storage: StorageProvider;
  logger?: AppLogger | null;
  api: TelegramApiClient;
  baseUrl: string;
  chatId: string;
  user: DbRow;
  message: TelegramMessage;
}

export async function handleMediaUpload({
  sql,
  storage,
  logger = null,
  api,
  baseUrl,
  chatId,
  user,
  message,
}: HandleMediaUploadInput): Promise<void> {
  let fileId = '';
  let declaredSize: number | null = null;
  let rawFileName = '';

  if (Array.isArray(message.photo) && message.photo.length > 0) {
    const best = message.photo[message.photo.length - 1];
    fileId = typeof best?.file_id === 'string' ? best.file_id.trim() : '';
    declaredSize = typeof best?.file_size === 'number' ? best.file_size : null;
    rawFileName = 'telegram-photo.jpg';
  } else if (message.document && typeof message.document === 'object') {
    const doc = message.document;
    if (!isAllowedDocumentMime(doc.mime_type)) {
      await api.sendMessage(
        chatId,
        'Поддерживаются только изображения JPEG, PNG, WebP и документы PDF.',
        [menuFooterRow()],
      );
      return;
    }
    fileId = typeof doc.file_id === 'string' ? doc.file_id.trim() : '';
    declaredSize = typeof doc.file_size === 'number' ? doc.file_size : null;
    rawFileName = typeof doc.file_name === 'string' ? doc.file_name : '';
  }

  if (!fileId) {
    await api.sendMessage(
      chatId,
      'Не удалось прочитать файл из сообщения. Попробуйте отправить фото или PDF ещё раз.',
      [menuFooterRow()],
    );
    return;
  }

  if (declaredSize !== null && declaredSize > MAX_TELEGRAM_UPLOAD_BYTES) {
    await api.sendMessage(chatId, 'Файл слишком большой. Максимальный размер — 10 МБ.', [
      menuFooterRow(),
    ]);
    return;
  }

  const userId = String(user.id);
  const target = await resolveUploadTarget(sql, userId, baseUrl);
  if (!target) {
    await api.sendMessage(
      chatId,
      `Нет открытого задания для прикрепления файла. ${formatInlineUrl('Открыть учебный план', `${baseUrl}/plan`)}`,
      [buildActionRow(buildSafeUrlButton('Открыть план', `${baseUrl}/plan`)), menuFooterRow()].filter(
        (r) => r.length > 0,
      ),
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
              AND uploader_id = ${userId}
              AND submission_id IS NULL
          `,
          sql`
            SELECT COALESCE(MAX(page_order), -1)::int AS max_order
            FROM submission_attachments
            WHERE homework_id = ${target.homeworkId}
              AND assignment_id IS NULL
              AND uploader_id = ${userId}
              AND question_id = ''
              AND submission_id IS NULL
          `,
        ]);

  const currentCount = Number(totalRows[0]?.cnt || 0);
  if (currentCount >= MAX_DRAFT_ATTACHMENTS_PER_WORK) {
    const keyboard: InlineKeyboard = [
      buildActionRow(
        buildSafeUrlButton('Открыть работу', target.url),
        { text: 'Сменить работу', callback_data: 'cb:upload' },
      ),
      menuFooterRow(),
    ].filter((r) => r.length > 0);
    await api.sendMessage(
      chatId,
      `К работе <b>«${escapeHtml(truncateText(target.title, 80))}»</b> уже прикреплено максимум файлов (${MAX_DRAFT_ATTACHMENTS_PER_WORK}). Удалите лишние вложения в кабинете.\n${formatInlineUrl('Открыть работу', target.url)}`,
      keyboard,
    );
    return;
  }

  let tgFileInfo;
  try {
    tgFileInfo = await api.getFile(fileId);
  } catch (error) {
    logger?.warn?.('telegram_bot_get_file_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    await api.sendMessage(
      chatId,
      'Не получилось загрузить файл из Telegram. Попробуйте отправить его ещё раз.',
    );
    return;
  }

  if (typeof tgFileInfo.file_size === 'number' && tgFileInfo.file_size > MAX_TELEGRAM_UPLOAD_BYTES) {
    await api.sendMessage(chatId, 'Файл слишком большой. Максимальный размер — 10 МБ.');
    return;
  }

  const safePath = sanitizeTelegramFilePath(tgFileInfo.file_path);
  if (!safePath) {
    await api.sendMessage(
      chatId,
      'Некорректный путь к файлу в Telegram. Попробуйте отправить файл ещё раз.',
    );
    return;
  }

  let downloaded;
  try {
    downloaded = await api.downloadFileBounded(tgFileInfo.file_path, MAX_TELEGRAM_UPLOAD_BYTES);
  } catch (error) {
    logger?.warn?.('telegram_bot_file_download_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    await api.sendMessage(chatId, 'Не получилось скачать файл из Telegram. Попробуйте позже.');
    return;
  }

  if (downloaded.tooLarge) {
    await api.sendMessage(chatId, 'Файл слишком большой. Максимальный размер — 10 МБ.');
    return;
  }

  const buffer = downloaded.buffer;
  if (!buffer || buffer.length === 0) {
    await api.sendMessage(chatId, 'Получен пустой файл.');
    return;
  }

  const detected: DetectedMedia | null = detectAllowedMedia(buffer);
  if (!detected) {
    await api.sendMessage(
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
        ${userId},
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
    actorId: userId,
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
  const delCb = safeCallbackData('cb:delatt:', id);
  const keyboard: InlineKeyboard = [
    buildActionRow(buildSafeUrlButton('Открыть работу', target.url), {
      text: 'Сменить работу',
      callback_data: 'cb:upload',
    }),
    buildActionRow(
      delCb ? { text: 'Удалить этот файл', callback_data: delCb } : null,
      { text: 'Главное меню', callback_data: 'cb:menu' },
    ),
  ].filter((row) => row.length > 0);

  await api.sendMessage(
    chatId,
    [
      `Файл прикреплён к работе <b>«${escapeHtml(truncateText(target.title, 80))}»</b>.`,
      `Всего в черновике: ${nextCount} ${filesLabel}.`,
      formatInlineUrl('Открыть работу', target.url),
    ].join('\n'),
    keyboard,
  );
}
