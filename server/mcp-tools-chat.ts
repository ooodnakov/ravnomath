import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  aggregateReactions,
  CHAT_REACTION_KEYS,
  generateMessageId,
  getUnreadTotal,
  hydrateMessages,
  listThreads,
  parseIsoTimestamp,
  resolveChatPair,
  resolveMessageAccess,
} from './modules/chat.ts';
import { detectAllowedMedia } from './modules/media.ts';
import { deleteStorageKeys, runInTx } from './shared/http.ts';
import type { McpToolContext } from './mcp.ts';
import type { AuthUser, DbRow } from './types.ts';

const MAX_BODY_LENGTH = 4000;
const MAX_PHOTOS_PER_MESSAGE = 4;
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const MAX_PHOTOS_TOTAL_BYTES = 16 * 1024 * 1024;
const CHAT_ATTACHMENT_URL_BASE = '/api/chat/attachments';
const IMAGE_MIME_TYPES: Record<string, true> = {
  'image/jpeg': true,
  'image/png': true,
  'image/webp': true,
};

function sanitizeAttachmentFilename(rawName: unknown, ext: string): string {
  const base =
    typeof rawName === 'string'
      ? path
          .basename(rawName)
          .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '')
          .trim()
      : '';
  if (!base) return `attachment.${ext}`;
  return base.slice(0, 200);
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 Б';
  if (bytes < 1024) return `${Math.round(bytes)} Б`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`;
  return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} МБ`;
}

async function resolveMcpChatUser(ctx: McpToolContext): Promise<AuthUser | null> {
  const { sql, actorUserId, isAdminActor } = ctx;
  if (actorUserId) {
    const rows = await sql`
      SELECT id, email, role, full_name, active
      FROM users
      WHERE id = ${actorUserId} AND active = true
      LIMIT 1
    `;
    if (!rows.length) return null;
    const r = rows[0];
    return {
      id: String(r.id),
      email: String(r.email ?? ''),
      role: r.role as AuthUser['role'],
      full_name: String(r.full_name ?? ''),
      active: r.active !== false,
    };
  }
  if (isAdminActor) {
    const rows = await sql`
      SELECT id, email, role, full_name, active
      FROM users
      WHERE role = 'admin' AND active = true
      ORDER BY created_at ASC, id ASC
      LIMIT 1
    `;
    if (!rows.length) return null;
    const r = rows[0];
    return {
      id: String(r.id),
      email: String(r.email ?? ''),
      role: r.role as AuthUser['role'],
      full_name: String(r.full_name ?? ''),
      active: r.active !== false,
    };
  }
  return null;
}

export function registerChatMcpTools(server: McpServer, ctx: McpToolContext): void {
  const { sql, storage, okResult, errResult, annotations } = ctx;

  server.registerTool(
    'list_chat_threads',
    {
      title: 'Диалоги в чате',
      description:
        'Возвращает список доступных личных диалогов между учеником и преподавателем, количество непрочитанных и последнее сообщение.',
      annotations: annotations.read,
    },
    async () => {
      const user = await resolveMcpChatUser(ctx);
      if (!user) return errResult('Пользователь чата не найден.');
      const threads = await listThreads(sql, user);
      const unreadTotal = threads.reduce((sum, t) => sum + t.unreadCount, 0);
      return okResult(
        `Диалогов: ${threads.length}, непрочитанных сообщений: ${unreadTotal}.`,
        { threads, unreadTotal },
      );
    },
  );

  server.registerTool(
    'get_chat_messages',
    {
      title: 'Сообщения диалога',
      description:
        'Читает историю сообщений с выбранным собеседником (включая вложения, ответы, пометки редактирования и реакции).',
      inputSchema: {
        peer_id: z.string().min(1).describe('ID собеседника'),
        before: z.string().optional().describe('ISO-время для подгрузки более ранних сообщений'),
        limit: z.number().int().min(1).max(100).optional().describe('Количество сообщений (1–100)'),
      },
      annotations: annotations.read,
    },
    async ({ peer_id, before, limit }) => {
      const user = await resolveMcpChatUser(ctx);
      if (!user) return errResult('Пользователь чата не найден.');

      const pair = await resolveChatPair(sql, user, peer_id.trim());
      if (!pair.ok) return errResult(pair.error);

      const pageLimit = Math.min(100, Math.max(1, limit ?? 50));
      const fetchLimit = pageLimit + 1;
      const beforeIso = parseIsoTimestamp(before);

      const rows = beforeIso
        ? await sql`
            SELECT
              cm.id, cm.teacher_id, cm.student_id, cm.sender_id,
              u.full_name AS sender_name, u.role AS sender_role,
              cm.body, cm.reply_to_id, cm.edited_at, cm.deleted_at, cm.read_at, cm.created_at
            FROM chat_messages cm
            JOIN users u ON u.id = cm.sender_id
            WHERE cm.teacher_id = ${pair.teacherId}
              AND cm.student_id = ${pair.studentId}
              AND cm.created_at < ${beforeIso}::timestamptz
            ORDER BY cm.created_at DESC, cm.id DESC
            LIMIT ${fetchLimit}
          `
        : await sql`
            SELECT
              cm.id, cm.teacher_id, cm.student_id, cm.sender_id,
              u.full_name AS sender_name, u.role AS sender_role,
              cm.body, cm.reply_to_id, cm.edited_at, cm.deleted_at, cm.read_at, cm.created_at
            FROM chat_messages cm
            JOIN users u ON u.id = cm.sender_id
            WHERE cm.teacher_id = ${pair.teacherId}
              AND cm.student_id = ${pair.studentId}
            ORDER BY cm.created_at DESC, cm.id DESC
            LIMIT ${fetchLimit}
          `;

      const hasMore = rows.length > pageLimit;
      const pageRows = hasMore ? rows.slice(0, pageLimit) : rows;
      pageRows.reverse();

      const messages = await hydrateMessages(sql, pageRows, user.id);
      return okResult(`Загружено сообщений: ${messages.length}.`, {
        peer: pair.peer,
        messages,
        hasMore,
      });
    },
  );

  server.registerTool(
    'send_chat_message',
    {
      title: 'Отправить сообщение в чат',
      description:
        'Отправляет сообщение в личный чат с собеседником. Поддерживает формулы KaTeX в $...$, ответ на существующее сообщение (reply_to_id) и вложения: до четырёх фотографий JPEG, PNG или WebP либо PDF, каждое до 8 МБ в base64, всего до 16 МБ. Формат вложения проверяется по байтам файла.',
      inputSchema: {
        peer_id: z.string().min(1).describe('ID собеседника'),
        body: z.string().min(1).max(MAX_BODY_LENGTH).describe('Текст сообщения'),
        reply_to_id: z.string().optional().describe('ID сообщения для ответа'),
        photos: z
          .array(
            z.object({
              data_base64: z.string().min(1).describe('Содержимое файла в base64'),
              name: z.string().optional().describe('Имя файла'),
              mime_type: z
                .string()
                .optional()
                .describe('Заявленный MIME-тип; фактический формат проверяется по байтам'),
            }),
          )
          .max(MAX_PHOTOS_PER_MESSAGE)
          .optional()
          .describe('Вложения сообщения: до 4 файлов JPEG, PNG, WebP или PDF, каждое ≤8 МБ, всего ≤16 МБ, тело запроса ≤24 МБ'),
      },
      annotations: annotations.write,
    },
    async ({ peer_id, body, reply_to_id, photos }) => {
      const user = await resolveMcpChatUser(ctx);
      if (!user) return errResult('Пользователь чата не найден.');

      const trimmedBody = body.trim();
      if (trimmedBody.length < 1 || trimmedBody.length > MAX_BODY_LENGTH) {
        return errResult('Текст сообщения должен содержать от 1 до 4000 символов.');
      }

      const pair = await resolveChatPair(sql, user, peer_id.trim());
      if (!pair.ok) return errResult(pair.error);
      const teacherId = pair.teacherId;
      const studentId = pair.studentId;

      const cleanReply = reply_to_id?.trim() || null;
      if (cleanReply) {
        const target = await sql`
          SELECT id FROM chat_messages
          WHERE id = ${cleanReply}
            AND teacher_id = ${teacherId}
            AND student_id = ${studentId}
          LIMIT 1
        `;
        if (!target.length) {
          return errResult('Сообщение для ответа не найдено в этом диалоге.');
        }
      }

      const photoInputs = photos ?? [];
      interface PreparedChatAttachment {
        id: string;
        storageKey: string;
        originalName: string;
        mimeType: string;
        sizeBytes: number;
        sortOrder: number;
      }
      const preparedAttachments: PreparedChatAttachment[] = [];
      const uploadedKeys: string[] = [];

      if (photoInputs.length > 0) {
        if (!storage) return errResult('Хранилище файлов недоступно');
        if (photoInputs.length > MAX_PHOTOS_PER_MESSAGE) {
          return errResult(`К одному сообщению можно прикрепить не более ${MAX_PHOTOS_PER_MESSAGE} файлов.`);
        }

        const safePairSeg = `${teacherId}_${studentId}`.replace(/[^a-zA-Z0-9_-]/g, '_');
        let uploadError: string | null = null;
        let totalBytes = 0;
        try {
          for (let i = 0; i < photoInputs.length; i += 1) {
            const photo = photoInputs[i];
            const rawBase64 = typeof photo.data_base64 === 'string' ? photo.data_base64.trim() : '';
            const buffer = Buffer.from(rawBase64, 'base64');
            if (buffer.length === 0) {
              uploadError = 'Файл пустой.';
              break;
            }
            if (buffer.length > MAX_PHOTO_BYTES) {
              uploadError = 'Размер файла не должен превышать 8 МБ.';
              break;
            }
            totalBytes += buffer.length;
            if (totalBytes > MAX_PHOTOS_TOTAL_BYTES) {
              uploadError = 'Общий размер фото не должен превышать 16 МБ';
              break;
            }
            const detected = detectAllowedMedia(buffer);
            if (!detected) {
              uploadError = 'Допускаются только файлы JPEG, PNG, WebP или PDF.';
              break;
            }
            const attId = randomUUID();
            const storageKey = `chat/${safePairSeg}/${attId}.${detected.ext}`;
            uploadedKeys.push(storageKey);
            await storage.put(storageKey, buffer, { contentType: detected.mimeType });
            preparedAttachments.push({
              id: attId,
              storageKey,
              originalName: sanitizeAttachmentFilename(photo.name, detected.ext),
              mimeType: detected.mimeType,
              sizeBytes: buffer.length,
              sortOrder: i,
            });
          }
        } catch {
          uploadError = 'Не удалось сохранить вложение.';
        }

        if (uploadError) {
          await deleteStorageKeys(storage, uploadedKeys);
          return errResult(uploadError);
        }
      }

      const id = generateMessageId();
      let insertedRows: DbRow[];
      try {
        insertedRows = await runInTx(sql, async (txSql) => {
          const rows = await txSql`
            INSERT INTO chat_messages (id, teacher_id, student_id, sender_id, body, reply_to_id)
            VALUES (${id}, ${teacherId}, ${studentId}, ${user.id}, ${trimmedBody}, ${cleanReply})
            RETURNING
              id, teacher_id, student_id, sender_id, body, reply_to_id, edited_at, deleted_at, read_at, created_at
          `;
          for (const att of preparedAttachments) {
            await txSql`
              INSERT INTO chat_attachments (
                id, message_id, uploader_id, storage_key, original_name, mime_type, size_bytes, sort_order
              )
              VALUES (
                ${att.id},
                ${id},
                ${user.id},
                ${att.storageKey},
                ${att.originalName},
                ${att.mimeType},
                ${att.sizeBytes},
                ${att.sortOrder}
              )
            `;
          }
          return rows;
        });
      } catch {
        await deleteStorageKeys(storage, uploadedKeys);
        return errResult('Не удалось сохранить сообщение.');
      }

      if (!insertedRows.length) {
        await deleteStorageKeys(storage, uploadedKeys);
        return errResult('Не удалось сохранить сообщение.');
      }

      const [message] = await hydrateMessages(
        sql,
        [{ ...insertedRows[0], sender_name: user.full_name, sender_role: user.role }],
        user.id,
      );
      return okResult(`Сообщение отправлено (id: ${message.id}).`, { message });
    },
  );

  server.registerTool(
    'get_chat_attachment',
    {
      title: 'Вложение из чата',
      description:
        'Возвращает вложение сообщения чата по id: изображения JPEG, PNG или WebP до 8 МБ передаются как image-блок, PDF и слишком большие файлы доступны по ссылке. Доступно участникам диалога.',
      inputSchema: {
        attachment_id: z.string().min(1).describe('ID вложения из message.attachments'),
      },
      outputSchema: {
        attachmentId: z.string(),
        messageId: z.string(),
        originalName: z.string(),
        mimeType: z.string(),
        sizeBytes: z.number(),
        url: z.string(),
        imageIncluded: z.boolean(),
      },
      annotations: annotations.read,
    },
    async ({ attachment_id }) => {
      const user = await resolveMcpChatUser(ctx);
      if (!user) return errResult('Пользователь чата не найден.');

      if (!storage) return errResult('Хранилище файлов недоступно');

      const attId = attachment_id.trim();
      if (!attId) return errResult('Файл не найден.');

      const rows = await sql`
        SELECT
          ca.id,
          ca.message_id,
          ca.storage_key,
          ca.original_name,
          ca.mime_type,
          ca.size_bytes,
          cm.teacher_id,
          cm.student_id,
          cm.sender_id,
          cm.deleted_at
        FROM chat_attachments ca
        JOIN chat_messages cm ON cm.id = ca.message_id
        WHERE ca.id = ${attId}
        LIMIT 1
      `;
      if (!rows.length || rows[0].deleted_at) {
        return errResult('Файл не найден.');
      }

      const row = rows[0];
      const teacherId = String(row.teacher_id);
      const studentId = String(row.student_id);
      const senderId = String(row.sender_id);

      let allowed = user.id === senderId || user.id === teacherId || user.id === studentId;
      if (allowed && (user.id === teacherId || user.id === studentId)) {
        const peerId = user.id === teacherId ? studentId : teacherId;
        const pair = await resolveChatPair(sql, user, peerId);
        if (!pair.ok) allowed = false;
      }
      if (!allowed) return errResult('Нет доступа к файлу.');

      const id = String(row.id);
      const messageId = String(row.message_id);
      const storageKey = String(row.storage_key || '');
      const originalName = String(row.original_name || '');
      const mimeType = String(row.mime_type || '');
      const sizeBytes = Number(row.size_bytes || 0);
      const url =
        typeof storage.signDownloadUrl === 'function'
          ? storage.signDownloadUrl(id, { basePath: CHAT_ATTACHMENT_URL_BASE })
          : `/api/chat/attachments/${encodeURIComponent(id)}/file`;

      let imageIncluded = false;
      let content: Array<
        | { type: 'text'; text: string }
        | { type: 'image'; data: string; mimeType: string }
      >;

      if (IMAGE_MIME_TYPES[mimeType] && sizeBytes <= MAX_PHOTO_BYTES) {
        let file: { buffer: Buffer } | null = null;
        try {
          file = storageKey ? await storage.get(storageKey) : null;
        } catch {
          file = null;
        }
        if (!file || !file.buffer || file.buffer.length === 0) {
          return errResult('Файл не найден в хранилище.');
        }
        if (file.buffer.length > MAX_PHOTO_BYTES) {
          content = [
            {
              type: 'text',
              text: `Файл «${originalName || 'без имени'}» (${mimeType}, ${formatSize(sizeBytes)}) доступен по ссылке: ${url}`,
            },
          ];
        } else {
          const imageData = file.buffer.toString('base64');
          content = [
            {
              type: 'text',
              text: `Файл «${originalName || 'без имени'}» (${mimeType}, ${formatSize(sizeBytes)}) передан изображением.`,
            },
            { type: 'image', data: imageData, mimeType },
          ];
          imageIncluded = true;
        }
      } else {
        const reason = mimeType === 'application/pdf' ? 'PDF' : 'Файл';
        content = [
          {
            type: 'text',
            text: `${reason} «${originalName || 'без имени'}» (${mimeType || 'неизвестный формат'}, ${formatSize(sizeBytes)}) доступен по ссылке: ${url}`,
          },
        ];
      }

      return {
        content,
        structuredContent: {
          attachmentId: id,
          messageId,
          originalName,
          mimeType,
          sizeBytes,
          url,
          imageIncluded,
        },
      };
    },
  );

  server.registerTool(
    'edit_chat_message',
    {
      title: 'Редактировать сообщение в чате',
      description: 'Изменяет текст собственного неудалённого сообщения в чате.',
      inputSchema: {
        message_id: z.string().min(1).describe('ID сообщения'),
        body: z.string().max(MAX_BODY_LENGTH).describe('Новый текст сообщения'),
      },
      annotations: annotations.write,
    },
    async ({ message_id, body }) => {
      const user = await resolveMcpChatUser(ctx);
      if (!user) return errResult('Пользователь чата не найден.');

      const id = message_id.trim();
      const access = await resolveMessageAccess(sql, user, id);
      if (!access.ok) return errResult(access.error);
      if (String(access.row.sender_id) !== user.id) {
        return errResult('Можно редактировать только свои сообщения.');
      }
      if (access.row.deleted_at) {
        return errResult('Нельзя редактировать удалённое сообщение.');
      }

      const trimmed = body.trim();
      const txResult = await runInTx(sql, async (txSql) => {
        const locked = await txSql`
          SELECT id, deleted_at
          FROM chat_messages
          WHERE id = ${id} AND sender_id = ${user.id}
          FOR UPDATE
        `;
        if (!locked.length || locked[0].deleted_at) {
          return { ok: false as const, error: 'Нельзя редактировать удалённое сообщение.' };
        }
        const attRows = await txSql`
          SELECT COUNT(*)::int AS cnt FROM chat_attachments WHERE message_id = ${id}
        `;
        if (Number(attRows[0]?.cnt || 0) === 0 && trimmed.length < 1) {
          return { ok: false as const, error: 'Текст сообщения не может быть пустым.' };
        }
        const updated = await txSql`
          UPDATE chat_messages
          SET body = ${trimmed}, edited_at = now()
          WHERE id = ${id}
            AND sender_id = ${user.id}
            AND deleted_at IS NULL
          RETURNING
            id, teacher_id, student_id, sender_id, body, reply_to_id, edited_at, deleted_at, read_at, created_at
        `;
        if (!updated.length) {
          return { ok: false as const, error: 'Нельзя редактировать удалённое сообщение.' };
        }
        return { ok: true as const, row: updated[0] };
      });
      if (!txResult.ok) return errResult(txResult.error);

      const [message] = await hydrateMessages(
        sql,
        [{ ...txResult.row, sender_name: access.row.sender_name, sender_role: access.row.sender_role }],
        user.id,
      );
      return okResult('Сообщение отредактировано.', { message });
    },
  );

  server.registerTool(
    'delete_chat_message',
    {
      title: 'Удалить сообщение в чате',
      description: 'Удаляет собственное сообщение в чате вместе с прикреплёнными файлами и реакциями.',
      inputSchema: {
        message_id: z.string().min(1).describe('ID сообщения'),
      },
      annotations: annotations.del,
    },
    async ({ message_id }) => {
      const user = await resolveMcpChatUser(ctx);
      if (!user) return errResult('Пользователь чата не найден.');

      const id = message_id.trim();
      const access = await resolveMessageAccess(sql, user, id);
      if (!access.ok) return errResult(access.error);
      if (String(access.row.sender_id) !== user.id) {
        return errResult('Можно удалять только свои сообщения.');
      }
      if (access.row.deleted_at) {
        const [message] = await hydrateMessages(sql, [access.row], user.id);
        return okResult('Сообщение удалено.', { message });
      }

      const txResult = await runInTx(sql, async (txSql) => {
        const locked = await txSql`
          SELECT
            id, teacher_id, student_id, sender_id, body, reply_to_id, edited_at, deleted_at, read_at, created_at
          FROM chat_messages
          WHERE id = ${id} AND sender_id = ${user.id}
          FOR UPDATE
        `;
        if (!locked.length) {
          return { missing: true as const };
        }
        if (locked[0].deleted_at) {
          return { missing: false as const, row: locked[0], storageKeys: [] as string[] };
        }

        const atts = await txSql<{ storage_key: string }>`
          SELECT storage_key FROM chat_attachments WHERE message_id = ${id}
        `;
        await txSql`DELETE FROM chat_attachments WHERE message_id = ${id}`;
        await txSql`DELETE FROM chat_reactions WHERE message_id = ${id}`;
        const updated = await txSql`
          UPDATE chat_messages
          SET body = '', deleted_at = now(), edited_at = NULL
          WHERE id = ${id}
            AND sender_id = ${user.id}
            AND deleted_at IS NULL
          RETURNING
            id, teacher_id, student_id, sender_id, body, reply_to_id, edited_at, deleted_at, read_at, created_at
        `;
        return {
          missing: false as const,
          row: updated[0] ?? locked[0],
          storageKeys: atts.map((att) => String(att.storage_key || '')).filter(Boolean),
        };
      });

      if (txResult.missing) {
        return errResult('Сообщение не найдено.');
      }

      await deleteStorageKeys(storage, txResult.storageKeys);

      const [message] = await hydrateMessages(
        sql,
        [{ ...txResult.row, sender_name: access.row.sender_name, sender_role: access.row.sender_role }],
        user.id,
      );
      return okResult('Сообщение удалено.', { message });
    },
  );

  server.registerTool(
    'toggle_chat_reaction',
    {
      title: 'Поставить или снять реакцию в чате',
      description: `Переключает реакцию (${CHAT_REACTION_KEYS.join(', ')}) на сообщении в доступном диалоге.`,
      inputSchema: {
        message_id: z.string().min(1).describe('ID сообщения'),
        reaction: z.enum(CHAT_REACTION_KEYS).describe('Тип реакции'),
      },
      annotations: annotations.write,
    },
    async ({ message_id, reaction }) => {
      const user = await resolveMcpChatUser(ctx);
      if (!user) return errResult('Пользователь чата не найден.');

      const id = message_id.trim();
      const access = await resolveMessageAccess(sql, user, id);
      if (!access.ok) return errResult(access.error);
      if (access.row.deleted_at) {
        return errResult('Нельзя поставить реакцию на удалённое сообщение.');
      }

      const txResult = await runInTx(sql, async (txSql) => {
        const locked = await txSql`
          SELECT id, deleted_at
          FROM chat_messages
          WHERE id = ${id}
          FOR UPDATE
        `;
        if (!locked.length) {
          return { ok: false as const, error: 'Сообщение не найдено.' };
        }
        if (locked[0].deleted_at) {
          return { ok: false as const, error: 'Нельзя поставить реакцию на удалённое сообщение.' };
        }

        const removed = await txSql`
          DELETE FROM chat_reactions
          WHERE message_id = ${id} AND user_id = ${user.id} AND reaction = ${reaction}
          RETURNING reaction
        `;
        if (removed.length === 0) {
          await txSql`
            INSERT INTO chat_reactions (message_id, user_id, reaction)
            SELECT cm.id, ${user.id}::text, ${reaction}::text
            FROM chat_messages cm
            WHERE cm.id = ${id} AND cm.deleted_at IS NULL
            ON CONFLICT (message_id, user_id, reaction) DO NOTHING
          `;
        }

        const rows = await txSql`
          SELECT message_id, user_id, reaction FROM chat_reactions WHERE message_id = ${id}
        `;
        return { ok: true as const, removed: removed.length > 0, rows };
      });
      if (!txResult.ok) return errResult(txResult.error);

      const reactions = aggregateReactions(txResult.rows, user.id).get(id) ?? [];
      return okResult(txResult.removed ? 'Реакция снята.' : 'Реакция добавлена.', {
        messageId: id,
        reactions,
      });
    },
  );

  server.registerTool(
    'mark_chat_read',
    {
      title: 'Отметить диалог прочитанным',
      description: 'Помечает все входящие непрочитанные сообщения от собеседника как прочитанные.',
      inputSchema: {
        peer_id: z.string().min(1).describe('ID собеседника'),
      },
      annotations: annotations.write,
    },
    async ({ peer_id }) => {
      const user = await resolveMcpChatUser(ctx);
      if (!user) return errResult('Пользователь чата не найден.');

      const pair = await resolveChatPair(sql, user, peer_id.trim());
      if (!pair.ok) return errResult(pair.error);

      const updated = await sql`
        UPDATE chat_messages
        SET read_at = now()
        WHERE teacher_id = ${pair.teacherId}
          AND student_id = ${pair.studentId}
          AND sender_id <> ${user.id}
          AND read_at IS NULL
          AND deleted_at IS NULL
        RETURNING id
      `;
      const unreadTotal = await getUnreadTotal(sql, user);
      return okResult(
        `Отмечено прочитанными: ${updated.length}, осталось непрочитанных: ${unreadTotal}.`,
        { markedCount: updated.length, unreadTotal },
      );
    },
  );
}
