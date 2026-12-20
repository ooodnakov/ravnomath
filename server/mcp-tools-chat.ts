import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  CHAT_REACTION_KEYS,
  editChatMessageTx,
  emitChatReactionToParticipants,
  getChatHubForSql,
  hydrateMessages,
  listGroupThreads,
  listMessagesPage,
  listThreads,
  markChatReadService,
  parseChatCursor,
  resolveChatPair,
  resolveGroupChatAccess,
  resolveMessageAccess,
  searchChatMessages,
  sendChatMessageService,
  softDeleteChatMessageTx,
  toggleChatReactionTx,
  type PreparedChatAttachment,
} from './modules/chat.ts';
import { detectAllowedMedia } from './modules/media.ts';
import { deleteStorageKeys } from './shared/http.ts';
import type { McpToolContext } from './mcp.ts';
import type { AuthUser } from './types.ts';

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
  const { sql, storage, jobs, okResult, errResult, annotations } = ctx;

  server.registerTool(
    'list_chat_threads',
    {
      title: 'Диалоги в чате',
      description:
        'Возвращает список доступных личных и групповых диалогов, количество непрочитанных и последнее сообщение.',
      annotations: annotations.read,
    },
    async () => {
      const user = await resolveMcpChatUser(ctx);
      if (!user) return errResult('Пользователь чата не найден.');
      const [threads, groupThreads] = await Promise.all([
        listThreads(sql, user),
        listGroupThreads(sql, user),
      ]);
      const unreadTotal =
        threads.reduce((sum, t) => sum + t.unreadCount, 0) +
        groupThreads.reduce((sum, g) => sum + g.unreadCount, 0);
      return okResult(
        `Диалогов: ${threads.length}, групп: ${groupThreads.length}, непрочитанных сообщений: ${unreadTotal}.`,
        { threads, groupThreads, unreadTotal },
      );
    },
  );

  server.registerTool(
    'get_chat_messages',
    {
      title: 'Сообщения диалога',
      description:
        'Читает историю сообщений с выбранным собеседником (peer_id) или в групповом чате (group_id), включая вложения, ответы, ссылки на материалы, упоминания, пометки редактирования и реакции.',
      inputSchema: {
        peer_id: z.string().min(1).optional().describe('ID собеседника (для личного диалога)'),
        group_id: z.string().min(1).optional().describe('ID группы (для группового чата)'),
        before: z
          .string()
          .optional()
          .describe('Курсор nextCursor или ISO-время для подгрузки более ранних сообщений'),
        limit: z.number().int().min(1).max(100).optional().describe('Количество сообщений (1–100)'),
      },
      annotations: annotations.read,
    },
    async ({ peer_id, group_id, before, limit }) => {
      const user = await resolveMcpChatUser(ctx);
      if (!user) return errResult('Пользователь чата не найден.');

      const peerId = peer_id?.trim() || '';
      const groupId = group_id?.trim() || '';
      if ((!peerId && !groupId) || (peerId && groupId)) {
        return errResult('Укажите либо peer_id, либо group_id.');
      }

      const pageLimit = Math.min(100, Math.max(1, limit ?? 50));
      const cursor = parseChatCursor(before);

      if (groupId) {
        const access = await resolveGroupChatAccess(sql, user, groupId);
        if (!access.ok) return errResult(access.error);

        const { messages, hasMore, nextCursor } = await listMessagesPage({
          sql,
          groupId: access.group.id,
          currentUserId: user.id,
          limit: pageLimit,
          cursor,
        });
        return okResult(`Загружено сообщений: ${messages.length}.`, {
          peer: null,
          group: access.group,
          messages,
          hasMore,
          nextCursor,
        });
      }

      const pair = await resolveChatPair(sql, user, peerId);
      if (!pair.ok) return errResult(pair.error);

      const { messages, hasMore, nextCursor } = await listMessagesPage({
        sql,
        teacherId: pair.teacherId,
        studentId: pair.studentId,
        currentUserId: user.id,
        limit: pageLimit,
        cursor,
      });
      return okResult(`Загружено сообщений: ${messages.length}.`, {
        peer: pair.peer,
        group: null,
        messages,
        hasMore,
        nextCursor,
      });
    },
  );

  server.registerTool(
    'send_chat_message',
    {
      title: 'Отправить сообщение в чат',
      description:
        'Отправляет сообщение в личный (peer_id) или групповой (group_id) чат. Поддерживает формулы KaTeX в $...$, ответ на существующее сообщение (reply_to_id) и вложения: до четырёх фотографий JPEG, PNG или WebP либо PDF, каждое до 8 МБ в base64, всего до 16 МБ. Допускается отправка одних вложений без текста.',
      inputSchema: {
        peer_id: z.string().min(1).optional().describe('ID собеседника (для личного диалога)'),
        group_id: z.string().min(1).optional().describe('ID группы (для группового чата)'),
        body: z.string().max(MAX_BODY_LENGTH).optional().describe('Текст сообщения (можно опустить, если есть вложения)'),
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
    async ({ peer_id, group_id, body, reply_to_id, photos }) => {
      const user = await resolveMcpChatUser(ctx);
      if (!user) return errResult('Пользователь чата не найден.');

      const peerId = peer_id?.trim() || '';
      const groupId = group_id?.trim() || '';
      if ((!peerId && !groupId) || (peerId && groupId)) {
        return errResult('Укажите либо peer_id, либо group_id.');
      }

      const trimmedBody = typeof body === 'string' ? body.trim() : '';
      const photoInputs = photos ?? [];

      if (trimmedBody.length > MAX_BODY_LENGTH) {
        return errResult('Текст сообщения должен содержать от 1 до 4000 символов.');
      }
      if (photoInputs.length === 0 && trimmedBody.length < 1) {
        return errResult('Текст сообщения должен содержать от 1 до 4000 символов.');
      }

      let scopeSegment = '';
      if (groupId) {
        const access = await resolveGroupChatAccess(sql, user, groupId);
        if (!access.ok) return errResult(access.error);
        scopeSegment = `group_${access.group.id}`;
      } else {
        const pair = await resolveChatPair(sql, user, peerId);
        if (!pair.ok) return errResult(pair.error);
        scopeSegment = `${pair.teacherId}_${pair.studentId}`;
      }

      const preparedAttachments: PreparedChatAttachment[] = [];
      const uploadedKeys: string[] = [];

      if (photoInputs.length > 0) {
        if (!storage) return errResult('Хранилище файлов недоступно');
        if (photoInputs.length > MAX_PHOTOS_PER_MESSAGE) {
          return errResult(`К одному сообщению можно прикрепить не более ${MAX_PHOTOS_PER_MESSAGE} файлов.`);
        }

        const safeSeg = scopeSegment.replace(/[^a-zA-Z0-9_-]/g, '_');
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
            const storageKey = `chat/${safeSeg}/${attId}.${detected.ext}`;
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

      try {
        const result = await sendChatMessageService(
          {
            sql,
            storage,
            jobs,
            chatHub: getChatHubForSql(sql),
          },
          {
            user,
            peerId: peerId || null,
            groupId: groupId || null,
            body: trimmedBody,
            replyToId: reply_to_id?.trim() || null,
            attachments: preparedAttachments,
            uploadedKeysToCleanupOnError: uploadedKeys,
            source: 'mcp',
          },
        );
        if (!result.ok) {
          await deleteStorageKeys(storage, uploadedKeys);
          return errResult(result.error);
        }
        return okResult(`Сообщение отправлено (id: ${result.message.id}).`, {
          message: result.message,
        });
      } catch {
        await deleteStorageKeys(storage, uploadedKeys);
        return errResult('Не удалось сохранить сообщение.');
      }
    },
  );

  server.registerTool(
    'get_chat_attachment',
    {
      title: 'Вложение из чата',
      description:
        'Возвращает вложение сообщения чата по id: изображения JPEG, PNG или WebP до 8 МБ передаются как image-блок, PDF и слишком большие файлы доступны по ссылке. Доступно участникам личного или группового диалога.',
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
          cm.group_id,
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
      let allowed = false;
      if (row.group_id) {
        const groupAccess = await resolveGroupChatAccess(sql, user, String(row.group_id));
        allowed = groupAccess.ok;
      } else {
        const teacherId = String(row.teacher_id);
        const studentId = String(row.student_id);
        const senderId = String(row.sender_id);
        allowed = user.id === senderId || user.id === teacherId || user.id === studentId;
        if (allowed && (user.id === teacherId || user.id === studentId)) {
          const peerId = user.id === teacherId ? studentId : teacherId;
          const pair = await resolveChatPair(sql, user, peerId);
          if (!pair.ok) allowed = false;
        }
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

      const trimmedBody = body.trim();
      if (trimmedBody.length > MAX_BODY_LENGTH) {
        return errResult('Текст сообщения должен содержать не более 4000 символов.');
      }

      const txResult = await editChatMessageTx({ sql, id, senderId: user.id, trimmedBody });
      if (!txResult.ok) return errResult(txResult.error);

      const [message] = await hydrateMessages(
        sql,
        [{ ...txResult.row, sender_name: access.row.sender_name, sender_role: access.row.sender_role }],
        user.id,
      );

      getChatHubForSql(sql)?.emitToUsers(access.participantIds, {
        type: 'chat:edited',
        scope: message.groupId ? 'group' : 'dm',
        groupId: message.groupId,
        teacherId: message.teacherId,
        studentId: message.studentId,
        message,
      });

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

      const txResult = await softDeleteChatMessageTx({ sql, id, senderId: user.id });
      if (txResult.missing) {
        return errResult('Сообщение не найдено.');
      }

      await deleteStorageKeys(storage, txResult.storageKeys);

      const [message] = await hydrateMessages(
        sql,
        [{ ...txResult.row, sender_name: access.row.sender_name, sender_role: access.row.sender_role }],
        user.id,
      );

      getChatHubForSql(sql)?.emitToUsers(access.participantIds, {
        type: 'chat:deleted',
        scope: message.groupId ? 'group' : 'dm',
        groupId: message.groupId,
        teacherId: message.teacherId,
        studentId: message.studentId,
        messageId: message.id,
        message,
      });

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

      const txResult = await toggleChatReactionTx({ sql, id, userId: user.id, reaction });
      if (!txResult.ok) return errResult(txResult.error);

      emitChatReactionToParticipants(getChatHubForSql(sql), {
        messageId: id,
        groupId: access.groupId,
        teacherId: access.row.teacher_id ? String(access.row.teacher_id) : null,
        studentId: access.row.student_id ? String(access.row.student_id) : null,
        actorUserId: user.id,
        participantIds: access.participantIds,
        reactionRows: txResult.reactionRows,
      });

      return okResult(txResult.removed ? 'Реакция снята.' : 'Реакция добавлена.', {
        messageId: id,
        reactions: txResult.reactions,
      });
    },
  );

  server.registerTool(
    'mark_chat_read',
    {
      title: 'Отметить диалог прочитанным',
      description: 'Помечает все входящие непрочитанные сообщения от собеседника или в группе как прочитанные.',
      inputSchema: {
        peer_id: z.string().min(1).optional().describe('ID собеседника (для личного диалога)'),
        group_id: z.string().min(1).optional().describe('ID группы (для группового чата)'),
      },
      annotations: annotations.write,
    },
    async ({ peer_id, group_id }) => {
      const user = await resolveMcpChatUser(ctx);
      if (!user) return errResult('Пользователь чата не найден.');

      const result = await markChatReadService({
        sql,
        user,
        peerId: peer_id?.trim() || null,
        groupId: group_id?.trim() || null,
        chatHub: getChatHubForSql(sql),
      });
      if (!result.ok) return errResult(result.error);

      return okResult(
        `Отмечено прочитанными: ${result.markedCount}, осталось непрочитанных: ${result.unreadTotal}.`,
        { markedCount: result.markedCount, unreadTotal: result.unreadTotal },
      );
    },
  );

  server.registerTool(
    'search_chat_messages',
    {
      title: 'Поиск сообщений в чате',
      description:
        'Ищет сообщения по тексту или заголовку прикреплённого материала в доступных личных и групповых диалогах.',
      inputSchema: {
        query: z.string().min(1).max(200).describe('Поисковый запрос'),
        peer_id: z.string().min(1).optional().describe('Ограничить поиск личным диалогом'),
        group_id: z.string().min(1).optional().describe('Ограничить поиск групповым чатом'),
        limit: z.number().int().min(1).max(50).optional().describe('Максимум результатов (1–50)'),
      },
      annotations: annotations.read,
    },
    async ({ query, peer_id, group_id, limit }) => {
      const user = await resolveMcpChatUser(ctx);
      if (!user) return errResult('Пользователь чата не найден.');

      const result = await searchChatMessages(sql, user, {
        q: query,
        peerId: peer_id,
        groupId: group_id,
        limit,
      });
      if (!result.ok) return errResult(result.error);

      return okResult(`Найдено сообщений: ${result.messages.length}.`, {
        messages: result.messages,
        count: result.messages.length,
      });
    },
  );
}
