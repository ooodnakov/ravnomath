import type { Hono } from 'hono';
import {
  deleteStorageKeys,
  isUploadedFile,
  readJsonBody,
  type UploadedFileLike,
} from '../../shared/http.ts';
import { extractClientIp, rateLimit } from '../../shared/rate-limit.ts';
import type { AppDeps, AppEnv, DbRow } from '../../types.ts';
import { verifyMediaSignature } from '../media.ts';
import { createNotification } from '../notifications.ts';
import {
  generateMessageId,
  MAX_ATTACHMENTS_PER_MESSAGE,
  parseChatCursor,
  parseLimit,
  validateAndStoreChatUploads,
} from './cursor.ts';
import {
  buildNotificationBody,
  CHAT_REACTION_SET,
  editChatMessageTx,
  getUnreadTotal,
  hydrateMessages,
  insertChatMessageWithAttachments,
  listMessagesPage,
  listThreads,
  MAX_BODY_LENGTH,
  MESSAGE_NOT_FOUND_ERROR,
  resolveChatPair,
  resolveMessageAccess,
  softDeleteChatMessageTx,
  toggleChatReactionTx,
} from './service.ts';

export function registerChatRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, storage, auth, jobs, mailer, appUrl, logger } = deps;
  const { requireUser } = auth;

  const sendMessageLimiter = rateLimit({
    windowMs: 60_000,
    max: 60,
    keyGenerator: (c) => `chat-send:${c.get('user')?.id || extractClientIp(c)}`,
    message: 'Слишком много сообщений. Подождите немного.',
  });

  const reactionLimiter = rateLimit({
    windowMs: 60_000,
    max: 120,
    keyGenerator: (c) => `chat-react:${c.get('user')?.id || extractClientIp(c)}`,
    message: 'Слишком частые реакции. Подождите немного.',
  });

  const deleteMessageLimiter = rateLimit({
    windowMs: 60_000,
    max: 60,
    keyGenerator: (c) => `chat-delete:${c.get('user')?.id || extractClientIp(c)}`,
    message: 'Слишком много запросов на удаление. Подождите немного.',
  });

  const attachmentDownloadLimiter = rateLimit({
    windowMs: 60_000,
    max: 120,
    keyGenerator: (c) => `chat-file:${c.get('user')?.id || extractClientIp(c)}`,
    message: 'Слишком много запросов на скачивание файлов. Подождите немного.',
  });

  const markReadLimiter = rateLimit({
    windowMs: 60_000,
    max: 60,
    keyGenerator: (c) => `chat-read:${c.get('user')?.id || extractClientIp(c)}`,
    message: 'Слишком много запросов. Подождите немного.',
  });

  // GET /api/chat/threads
  app.get('/api/chat/threads', requireUser, async (c) => {
    const user = c.get('user')!;
    const threads = await listThreads(sql, user);
    const unreadTotal = threads.reduce((sum, thread) => sum + thread.unreadCount, 0);
    return c.json({ threads, unreadTotal }, 200);
  });

  // GET /api/chat/unread
  app.get('/api/chat/unread', requireUser, async (c) => {
    const user = c.get('user')!;
    const unreadTotal = await getUnreadTotal(sql, user);
    return c.json({ unreadTotal }, 200);
  });

  // GET /api/chat/messages?peerId=<id>&before=<iso>&limit=<1..100>
  app.get('/api/chat/messages', requireUser, async (c) => {
    const user = c.get('user')!;
    const peerId = (c.req.query('peerId') || '').trim();
    if (!peerId) {
      return c.json({ error: 'Укажите собеседника' }, 400);
    }

    const pair = await resolveChatPair(sql, user, peerId);
    if (!pair.ok) {
      return c.json({ error: pair.error }, pair.status);
    }

    const limit = parseLimit(c.req.query('limit'));
    const cursor = parseChatCursor(c.req.query('before'), c.req.query('beforeId'));
    const { messages, hasMore, nextCursor } = await listMessagesPage({
      sql,
      teacherId: pair.teacherId,
      studentId: pair.studentId,
      currentUserId: user.id,
      limit,
      cursor,
    });

    return c.json(
      {
        peer: pair.peer,
        teacherId: pair.teacherId,
        studentId: pair.studentId,
        messages,
        hasMore,
        nextCursor,
      },
      200,
    );
  });

  // POST /api/chat/messages (supports JSON and multipart/form-data with files)
  app.post('/api/chat/messages', requireUser, sendMessageLimiter, async (c) => {
    const user = c.get('user')!;
    const contentType = (c.req.header('content-type') || '').trim().toLowerCase();

    let peerId = '';
    let trimmedBody = '';
    let replyToId: string | null = null;
    const uploadedFiles: UploadedFileLike[] = [];

    if (/^multipart\/form-data(?:\s*;|$)/.test(contentType)) {
      let form: FormData;
      try {
        form = await c.req.formData();
      } catch {
        return c.json({ error: 'Некорректные данные формы' }, 400);
      }

      const rawPeer = form.get('peerId');
      const rawText = form.get('body');
      const rawReply = form.get('replyToId');
      peerId = typeof rawPeer === 'string' ? rawPeer.trim() : '';
      trimmedBody = typeof rawText === 'string' ? rawText.trim() : '';
      replyToId = typeof rawReply === 'string' && rawReply.trim() ? rawReply.trim() : null;

      for (const fieldName of ['files', 'file'] as const) {
        for (const entry of form.getAll(fieldName)) {
          if (isUploadedFile(entry)) {
            uploadedFiles.push(entry);
          }
        }
      }
    } else {
      const rawBody = await readJsonBody(c);
      if (!rawBody) {
        return c.json({ error: 'Некорректные данные' }, 400);
      }
      peerId = typeof rawBody.peerId === 'string' ? rawBody.peerId.trim() : '';
      trimmedBody = typeof rawBody.body === 'string' ? rawBody.body.trim() : '';
      replyToId =
        typeof rawBody.replyToId === 'string' && rawBody.replyToId.trim()
          ? rawBody.replyToId.trim()
          : null;
    }

    if (!peerId) {
      return c.json({ error: 'Укажите собеседника' }, 400);
    }

    if (uploadedFiles.length > MAX_ATTACHMENTS_PER_MESSAGE) {
      return c.json(
        { error: `К одному сообщению можно прикрепить не более ${MAX_ATTACHMENTS_PER_MESSAGE} файлов` },
        400,
      );
    }

    if (trimmedBody.length > MAX_BODY_LENGTH) {
      return c.json({ error: 'Текст сообщения должен содержать от 1 до 4000 символов' }, 400);
    }

    if (uploadedFiles.length === 0 && trimmedBody.length < 1) {
      return c.json({ error: 'Текст сообщения должен содержать от 1 до 4000 символов' }, 400);
    }

    const pair = await resolveChatPair(sql, user, peerId);
    if (!pair.ok) {
      return c.json({ error: pair.error }, pair.status);
    }

    if (replyToId) {
      const targetRows = await sql`
        SELECT id
        FROM chat_messages
        WHERE id = ${replyToId}
          AND teacher_id = ${pair.teacherId}
          AND student_id = ${pair.studentId}
        LIMIT 1
      `;
      if (!targetRows.length) {
        return c.json({ error: 'Сообщение для ответа не найдено в этом диалоге' }, 400);
      }
    }

    const stored = await validateAndStoreChatUploads({
      storage,
      uploadedFiles,
      teacherId: pair.teacherId,
      studentId: pair.studentId,
    });
    if (!stored.ok) {
      return c.json({ error: stored.error }, stored.status);
    }

    const id = generateMessageId();
    let insertedRows: DbRow[];
    try {
      insertedRows = await insertChatMessageWithAttachments({
        sql,
        id,
        teacherId: pair.teacherId,
        studentId: pair.studentId,
        senderId: user.id,
        body: trimmedBody,
        replyToId,
        attachments: stored.files,
      });
    } catch (err) {
      await deleteStorageKeys(storage, stored.uploadedKeys);
      throw err;
    }

    const baseRow = {
      ...insertedRows[0],
      sender_name: String(user.full_name ?? ''),
      sender_role: user.role,
    };
    const [message] = await hydrateMessages(sql, [baseRow], user.id);

    const recipientLink =
      pair.peer.role === 'student'
        ? `/messages?peer=${encodeURIComponent(user.id)}`
        : `/teacher/messages?peer=${encodeURIComponent(user.id)}`;

    await createNotification({
      sql,
      jobs,
      mailer,
      appUrl,
      logger,
      userId: pair.peer.id,
      kind: 'chat_message',
      title: 'Новое сообщение',
      body: buildNotificationBody(user.full_name, trimmedBody, stored.files),
      link: recipientLink,
      payload: {
        messageId: message.id,
        peerId: user.id,
        teacherId: pair.teacherId,
        studentId: pair.studentId,
        senderId: user.id,
        senderName: user.full_name,
      },
      enqueueTelegram: true,
    });

    return c.json({ ok: true as const, message }, 201);
  });

  // PATCH /api/chat/messages/:id
  app.patch('/api/chat/messages/:id', requireUser, sendMessageLimiter, async (c) => {
    const user = c.get('user')!;
    const id = (c.req.param('id') || '').trim();
    if (!id) {
      return c.json({ error: MESSAGE_NOT_FOUND_ERROR }, 404);
    }

    const rawBody = await readJsonBody(c);
    if (!rawBody || typeof rawBody.body !== 'string') {
      return c.json({ error: 'Некорректные данные' }, 400);
    }

    const access = await resolveMessageAccess(sql, user, id);
    if (!access.ok) {
      return c.json({ error: access.error }, access.status);
    }

    if (String(access.row.sender_id) !== user.id) {
      return c.json({ error: 'Можно редактировать только свои сообщения' }, 403);
    }

    if (access.row.deleted_at) {
      return c.json({ error: 'Нельзя редактировать удалённое сообщение' }, 400);
    }

    const trimmedBody = rawBody.body.trim();
    if (trimmedBody.length > MAX_BODY_LENGTH) {
      return c.json({ error: 'Текст сообщения должен содержать не более 4000 символов' }, 400);
    }

    const txResult = await editChatMessageTx({ sql, id, senderId: user.id, trimmedBody });
    if (!txResult.ok) {
      return c.json({ error: txResult.error }, 400);
    }

    const [message] = await hydrateMessages(
      sql,
      [{ ...txResult.row, sender_name: access.row.sender_name, sender_role: access.row.sender_role }],
      user.id,
    );

    return c.json({ ok: true as const, message }, 200);
  });

  // DELETE /api/chat/messages/:id
  app.delete('/api/chat/messages/:id', requireUser, deleteMessageLimiter, async (c) => {
    const user = c.get('user')!;
    const id = (c.req.param('id') || '').trim();
    if (!id) {
      return c.json({ error: MESSAGE_NOT_FOUND_ERROR }, 404);
    }

    const access = await resolveMessageAccess(sql, user, id);
    if (!access.ok) {
      return c.json({ error: access.error }, access.status);
    }

    if (String(access.row.sender_id) !== user.id) {
      return c.json({ error: 'Можно удалять только свои сообщения' }, 403);
    }

    if (access.row.deleted_at) {
      const [message] = await hydrateMessages(sql, [access.row], user.id);
      return c.json({ ok: true as const, message }, 200);
    }

    const txResult = await softDeleteChatMessageTx({ sql, id, senderId: user.id });
    if (txResult.missing) {
      return c.json({ error: MESSAGE_NOT_FOUND_ERROR }, 404);
    }

    await deleteStorageKeys(storage, txResult.storageKeys);

    const [message] = await hydrateMessages(
      sql,
      [{ ...txResult.row, sender_name: access.row.sender_name, sender_role: access.row.sender_role }],
      user.id,
    );

    return c.json({ ok: true as const, message }, 200);
  });

  // POST /api/chat/messages/:id/reactions
  app.post('/api/chat/messages/:id/reactions', requireUser, reactionLimiter, async (c) => {
    const user = c.get('user')!;
    const id = (c.req.param('id') || '').trim();
    if (!id) {
      return c.json({ error: MESSAGE_NOT_FOUND_ERROR }, 404);
    }

    const rawBody = await readJsonBody(c);
    const reaction = typeof rawBody?.reaction === 'string' ? rawBody.reaction.trim() : '';
    if (!CHAT_REACTION_SET.has(reaction)) {
      return c.json({ error: 'Неподдерживаемая реакция' }, 400);
    }

    const access = await resolveMessageAccess(sql, user, id);
    if (!access.ok) {
      return c.json({ error: access.error }, access.status);
    }

    if (access.row.deleted_at) {
      return c.json({ error: 'Нельзя поставить реакцию на удалённое сообщение' }, 400);
    }

    const txResult = await toggleChatReactionTx({ sql, id, userId: user.id, reaction });
    if (!txResult.ok) {
      return c.json({ error: txResult.error }, txResult.status);
    }

    return c.json({ ok: true as const, messageId: id, reactions: txResult.reactions }, 200);
  });

  // GET /api/chat/attachments/:id/file
  app.get('/api/chat/attachments/:id/file', attachmentDownloadLimiter, async (c) => {
    const id = (c.req.param('id') || '').trim();
    if (!id) {
      return c.json({ error: 'Файл не найден' }, 404);
    }

    const exp = c.req.query('exp');
    const sig = c.req.query('sig');
    const hasValidSig = Boolean(exp && sig && verifyMediaSignature(storage, id, exp, sig));

    const user = c.get('user');
    if (!hasValidSig && !user) {
      return c.json({ error: 'Требуется вход в систему' }, 401);
    }

    const rows = await sql`
      SELECT
        ca.id,
        ca.storage_key,
        ca.mime_type,
        ca.original_name,
        cm.teacher_id,
        cm.student_id,
        cm.deleted_at
      FROM chat_attachments ca
      JOIN chat_messages cm ON cm.id = ca.message_id
      WHERE ca.id = ${id}
      LIMIT 1
    `;
    if (!rows.length || rows[0].deleted_at) {
      return c.json({ error: 'Файл не найден' }, 404);
    }

    if (!hasValidSig) {
      if (!user) {
        return c.json({ error: 'Требуется вход в систему' }, 401);
      }
      const row = rows[0];
      const teacherId = String(row.teacher_id);
      const studentId = String(row.student_id);
      if (user.id !== teacherId && user.id !== studentId) {
        return c.json({ error: 'Нет доступа к файлу' }, 403);
      }

      const peerId = user.id === teacherId ? studentId : teacherId;
      const pair = await resolveChatPair(sql, user, peerId);
      if (!pair.ok) {
        return c.json({ error: 'Нет доступа к файлу' }, 403);
      }
    }

    const row = rows[0];
    const fileObj = await storage.get(String(row.storage_key));
    if (!fileObj || !fileObj.buffer) {
      return c.json({ error: 'Файл не найден в хранилище' }, 404);
    }

    const mimeType = String(row.mime_type);
    c.header('Content-Type', mimeType);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Disposition', 'inline');
    if (mimeType === 'application/pdf') {
      c.header('Content-Security-Policy', "default-src 'none'; sandbox");
    }
    c.header('Cache-Control', 'private, max-age=300');
    return c.body(new Uint8Array(fileObj.buffer), 200);
  });

  // POST /api/chat/read
  app.post('/api/chat/read', requireUser, markReadLimiter, async (c) => {
    const user = c.get('user')!;
    const rawBody = await readJsonBody(c);
    if (!rawBody) {
      return c.json({ error: 'Некорректные данные' }, 400);
    }

    const peerId = typeof rawBody.peerId === 'string' ? rawBody.peerId.trim() : '';
    if (!peerId) {
      return c.json({ error: 'Укажите собеседника' }, 400);
    }

    const pair = await resolveChatPair(sql, user, peerId);
    if (!pair.ok) {
      return c.json({ error: pair.error }, pair.status);
    }

    const updatedRows = await sql`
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

    return c.json(
      {
        ok: true as const,
        markedCount: updatedRows.length,
        unreadTotal,
      },
      200,
    );
  });
}
