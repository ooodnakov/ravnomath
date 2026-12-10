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
import { deleteStorageKeys, runInTx } from './shared/http.ts';
import type { McpToolContext } from './mcp.ts';
import type { AuthUser } from './types.ts';

const MAX_BODY_LENGTH = 4000;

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
        'Отправляет сообщение в личный чат с собеседником. Поддерживает формулы KaTeX в $...$ и ответ на существующее сообщение (reply_to_id).',
      inputSchema: {
        peer_id: z.string().min(1).describe('ID собеседника'),
        body: z.string().min(1).max(MAX_BODY_LENGTH).describe('Текст сообщения'),
        reply_to_id: z.string().optional().describe('ID сообщения для ответа'),
      },
      annotations: annotations.write,
    },
    async ({ peer_id, body, reply_to_id }) => {
      const user = await resolveMcpChatUser(ctx);
      if (!user) return errResult('Пользователь чата не найден.');

      const trimmedBody = body.trim();
      if (trimmedBody.length < 1 || trimmedBody.length > MAX_BODY_LENGTH) {
        return errResult('Текст сообщения должен содержать от 1 до 4000 символов.');
      }

      const pair = await resolveChatPair(sql, user, peer_id.trim());
      if (!pair.ok) return errResult(pair.error);

      const cleanReply = reply_to_id?.trim() || null;
      if (cleanReply) {
        const target = await sql`
          SELECT id FROM chat_messages
          WHERE id = ${cleanReply}
            AND teacher_id = ${pair.teacherId}
            AND student_id = ${pair.studentId}
          LIMIT 1
        `;
        if (!target.length) {
          return errResult('Сообщение для ответа не найдено в этом диалоге.');
        }
      }

      const id = generateMessageId();
      const inserted = await sql`
        INSERT INTO chat_messages (id, teacher_id, student_id, sender_id, body, reply_to_id)
        VALUES (${id}, ${pair.teacherId}, ${pair.studentId}, ${user.id}, ${trimmedBody}, ${cleanReply})
        RETURNING
          id, teacher_id, student_id, sender_id, body, reply_to_id, edited_at, deleted_at, read_at, created_at
      `;
      const [message] = await hydrateMessages(
        sql,
        [{ ...inserted[0], sender_name: user.full_name, sender_role: user.role }],
        user.id,
      );
      return okResult(`Сообщение отправлено (id: ${message.id}).`, { message });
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
