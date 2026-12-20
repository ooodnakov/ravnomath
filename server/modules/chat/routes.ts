import type { Hono } from 'hono';
import {
  deleteStorageKeys,
  isUploadedFile,
  readJsonBody,
  type UploadedFileLike,
} from '../../shared/http.ts';
import { extractClientIp, rateLimit } from '../../shared/rate-limit.ts';
import type { AppDeps, AppEnv } from '../../types.ts';
import { verifyMediaSignature } from '../media.ts';
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  parseChatCursor,
  parseLimit,
  storeValidatedChatUploads,
  validateAndStoreChatUploads,
  validateChatUploads,
} from './cursor.ts';
import {
  listComposerEntities,
  listMentionCandidates,
  searchChatMessages,
} from './entities.ts';
import {
  CHAT_REACTION_SET,
  editChatMessageTx,
  emitChatReactionToParticipants,
  getUnreadTotal,
  hydrateMessages,
  listGroupThreads,
  listMessagesPage,
  listThreads,
  markChatReadService,
  MAX_BODY_LENGTH,
  MESSAGE_NOT_FOUND_ERROR,
  resolveChatPair,
  resolveGroupChatAccess,
  resolveMessageAccess,
  sanitizeChatContextRef,
  sendChatMessageService,
  softDeleteChatMessageTx,
  toggleChatReactionTx,
} from './service.ts';
import { getChatHubForSql } from './ws.ts';

export function registerChatRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, storage, auth } = deps;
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

  const broadcastLimiter = rateLimit({
    windowMs: 60_000,
    max: 15,
    keyGenerator: (c) => `chat-broadcast:${c.get('user')?.id || extractClientIp(c)}`,
    message: 'Слишком много рассылок. Подождите немного.',
  });

  // GET /api/chat/threads
  app.get('/api/chat/threads', requireUser, async (c) => {
    const user = c.get('user')!;
    const [threads, groupThreads] = await Promise.all([
      listThreads(sql, user),
      listGroupThreads(sql, user),
    ]);
    const unreadTotal =
      threads.reduce((sum, thread) => sum + thread.unreadCount, 0) +
      groupThreads.reduce((sum, group) => sum + group.unreadCount, 0);
    return c.json({ threads, groupThreads, unreadTotal }, 200);
  });

  // GET /api/chat/unread
  app.get('/api/chat/unread', requireUser, async (c) => {
    const user = c.get('user')!;
    const unreadTotal = await getUnreadTotal(sql, user);
    return c.json({ unreadTotal }, 200);
  });

  // GET /api/chat/messages?peerId=<id>&before=<cursor>&limit=<1..100>
  // or  /api/chat/messages?groupId=<id>&before=<cursor>&limit=<1..100>
  app.get('/api/chat/messages', requireUser, async (c) => {
    const user = c.get('user')!;
    const peerId = (c.req.query('peerId') || '').trim();
    const groupId = (c.req.query('groupId') || '').trim();

    if ((!peerId && !groupId) || (peerId && groupId)) {
      return c.json(
        { error: peerId && groupId ? 'Укажите либо собеседника, либо группу' : 'Укажите собеседника' },
        400,
      );
    }

    const limit = parseLimit(c.req.query('limit'));
    const cursor = parseChatCursor(c.req.query('before'), c.req.query('beforeId'));

    if (groupId) {
      const access = await resolveGroupChatAccess(sql, user, groupId);
      if (!access.ok) {
        return c.json({ error: access.error }, access.status);
      }

      const { messages, hasMore, nextCursor } = await listMessagesPage({
        sql,
        groupId: access.group.id,
        currentUserId: user.id,
        limit,
        cursor,
      });

      return c.json(
        {
          peer: null,
          teacherId: access.group.teacherId,
          studentId: null,
          group: access.group,
          messages,
          hasMore,
          nextCursor,
        },
        200,
      );
    }

    const pair = await resolveChatPair(sql, user, peerId);
    if (!pair.ok) {
      return c.json({ error: pair.error }, pair.status);
    }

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
        group: null,
        messages,
        hasMore,
        nextCursor,
      },
      200,
    );
  });

  // POST /api/chat/messages (supports JSON and multipart/form-data with files, DM or group)
  app.post('/api/chat/messages', requireUser, sendMessageLimiter, async (c) => {
    const user = c.get('user')!;
    const contentType = (c.req.header('content-type') || '').trim().toLowerCase();

    let peerId = '';
    let groupId = '';
    let trimmedBody = '';
    let replyToId: string | null = null;
    let rawContextRef: unknown = null;
    let rawMentions: unknown = null;
    let rawMentionUserIds: string[] | undefined = undefined;
    const uploadedFiles: UploadedFileLike[] = [];

    if (/^multipart\/form-data(?:\s*;|$)/.test(contentType)) {
      let form: FormData;
      try {
        form = await c.req.formData();
      } catch {
        return c.json({ error: 'Некорректные данные формы' }, 400);
      }

      const rawPeer = form.get('peerId');
      const rawGroup = form.get('groupId');
      const rawText = form.get('body');
      const rawReply = form.get('replyToId');
      const formContextRef = form.get('contextRef');
      const formMentions = form.get('mentions');
      const formMentionIds = form.get('mentionUserIds');

      peerId = typeof rawPeer === 'string' ? rawPeer.trim() : '';
      groupId = typeof rawGroup === 'string' ? rawGroup.trim() : '';
      trimmedBody = typeof rawText === 'string' ? rawText.trim() : '';
      replyToId = typeof rawReply === 'string' && rawReply.trim() ? rawReply.trim() : null;
      rawContextRef = typeof formContextRef === 'string' ? formContextRef : null;
      rawMentions = typeof formMentions === 'string' ? formMentions : null;
      if (typeof formMentionIds === 'string' && formMentionIds.trim()) {
        try {
          const parsedIds = JSON.parse(formMentionIds);
          if (Array.isArray(parsedIds)) {
            rawMentionUserIds = parsedIds.filter((x): x is string => typeof x === 'string');
          }
        } catch {
          // ignore malformed mentionUserIds string
        }
      }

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
      groupId = typeof rawBody.groupId === 'string' ? rawBody.groupId.trim() : '';
      trimmedBody = typeof rawBody.body === 'string' ? rawBody.body.trim() : '';
      replyToId =
        typeof rawBody.replyToId === 'string' && rawBody.replyToId.trim()
          ? rawBody.replyToId.trim()
          : null;
      rawContextRef = rawBody.contextRef ?? null;
      rawMentions = rawBody.mentions ?? null;
      if (Array.isArray(rawBody.mentionUserIds)) {
        rawMentionUserIds = rawBody.mentionUserIds.filter((x: unknown): x is string => typeof x === 'string');
      }
    }

    if ((!peerId && !groupId) || (peerId && groupId)) {
      return c.json(
        { error: peerId && groupId ? 'Укажите либо собеседника, либо группу' : 'Укажите собеседника' },
        400,
      );
    }

    if (uploadedFiles.length > MAX_ATTACHMENTS_PER_MESSAGE) {
      return c.json(
        { error: `К одному сообщению можно прикрепить не более ${MAX_ATTACHMENTS_PER_MESSAGE} файлов` },
        400,
      );
    }

    const parsedContext = sanitizeChatContextRef(rawContextRef);
    if (!parsedContext.ok) {
      return c.json({ error: parsedContext.error }, 400);
    }

    if (trimmedBody.length > MAX_BODY_LENGTH) {
      return c.json({ error: 'Текст сообщения должен содержать от 1 до 4000 символов' }, 400);
    }

    if (uploadedFiles.length === 0 && !parsedContext.value && trimmedBody.length < 1) {
      return c.json({ error: 'Текст сообщения должен содержать от 1 до 4000 символов' }, 400);
    }

    // Authorize BEFORE writing uploaded files to storage
    let storageTeacherId: string | null = null;
    let storageStudentId: string | null = null;
    let storageGroupId: string | null = null;

    if (groupId) {
      const access = await resolveGroupChatAccess(sql, user, groupId);
      if (!access.ok) {
        return c.json({ error: access.error }, access.status);
      }
      storageGroupId = access.group.id;
    } else {
      const pair = await resolveChatPair(sql, user, peerId);
      if (!pair.ok) {
        return c.json({ error: pair.error }, pair.status);
      }
      storageTeacherId = pair.teacherId;
      storageStudentId = pair.studentId;
    }

    const stored = await validateAndStoreChatUploads({
      storage,
      uploadedFiles,
      teacherId: storageTeacherId,
      studentId: storageStudentId,
      groupId: storageGroupId,
    });
    if (!stored.ok) {
      return c.json({ error: stored.error }, stored.status);
    }

    const result = await sendChatMessageService(deps, {
      user,
      peerId: peerId || null,
      groupId: groupId || null,
      body: trimmedBody,
      replyToId,
      contextRef: parsedContext.value,
      mentions: rawMentions,
      mentionUserIds: rawMentionUserIds,
      attachments: stored.files,
      uploadedKeysToCleanupOnError: stored.uploadedKeys,
      source: 'http',
    });

    if (!result.ok) {
      await deleteStorageKeys(storage, stored.uploadedKeys);
      return c.json({ error: result.error }, result.status);
    }

    return c.json({ ok: true as const, message: result.message }, 201);
  });

  // POST /api/chat/groups/:groupId/broadcast
  app.post('/api/chat/groups/:groupId/broadcast', requireUser, broadcastLimiter, async (c) => {
    const user = c.get('user')!;
    if (user.role !== 'teacher' && user.role !== 'admin') {
      return c.json({ error: 'Рассылка доступна только преподавателю или администратору' }, 403);
    }

    const groupId = (c.req.param('groupId') || '').trim();
    const access = await resolveGroupChatAccess(sql, user, groupId);
    if (!access.ok) {
      return c.json({ error: access.error }, access.status);
    }

    const contentType = (c.req.header('content-type') || '').trim().toLowerCase();
    let trimmedBody = '';
    let rawContextRef: unknown = null;
    const uploadedFiles: UploadedFileLike[] = [];

    if (/^multipart\/form-data(?:\s*;|$)/.test(contentType)) {
      let form: FormData;
      try {
        form = await c.req.formData();
      } catch {
        return c.json({ error: 'Некорректные данные формы' }, 400);
      }

      const rawText = form.get('body');
      const formContextRef = form.get('contextRef');
      trimmedBody = typeof rawText === 'string' ? rawText.trim() : '';
      rawContextRef = typeof formContextRef === 'string' ? formContextRef : null;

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
      trimmedBody = typeof rawBody.body === 'string' ? rawBody.body.trim() : '';
      rawContextRef = rawBody.contextRef ?? null;
    }

    if (uploadedFiles.length > MAX_ATTACHMENTS_PER_MESSAGE) {
      return c.json(
        { error: `К одному сообщению можно прикрепить не более ${MAX_ATTACHMENTS_PER_MESSAGE} файлов` },
        400,
      );
    }

    const parsedContext = sanitizeChatContextRef(rawContextRef);
    if (!parsedContext.ok) {
      return c.json({ error: parsedContext.error }, 400);
    }

    if (trimmedBody.length > MAX_BODY_LENGTH) {
      return c.json({ error: 'Текст сообщения должен содержать от 1 до 4000 символов' }, 400);
    }

    if (uploadedFiles.length === 0 && !parsedContext.value && trimmedBody.length < 1) {
      return c.json({ error: 'Текст сообщения должен содержать от 1 до 4000 символов' }, 400);
    }

    const validatedUploads = await validateChatUploads(uploadedFiles);
    if (!validatedUploads.ok) {
      return c.json({ error: validatedUploads.error }, validatedUploads.status);
    }

    const studentMembers = access.group.members.filter((m) => m.role === 'student');
    const messageIds: string[] = [];

    for (const member of studentMembers) {
      const pair = await resolveChatPair(sql, user, member.id);
      if (!pair.ok) continue;

      let attachments: Parameters<typeof sendChatMessageService>[1]['attachments'] = [];
      let uploadedKeys: string[] = [];
      if (validatedUploads.files.length > 0) {
        const storedForMember = await storeValidatedChatUploads({
          storage,
          validatedFiles: validatedUploads.files,
          scopeSegment: `${pair.teacherId}_${pair.studentId}`,
        });
        if (!storedForMember.ok) {
          return c.json({ error: storedForMember.error }, storedForMember.status);
        }
        attachments = storedForMember.files;
        uploadedKeys = storedForMember.uploadedKeys;
      }

      const sent = await sendChatMessageService(deps, {
        user,
        peerId: member.id,
        body: trimmedBody,
        contextRef: parsedContext.value,
        attachments,
        uploadedKeysToCleanupOnError: uploadedKeys,
        notificationKind: 'group_broadcast',
        source: 'broadcast',
      });

      if (sent.ok) {
        messageIds.push(sent.message.id);
      } else {
        await deleteStorageKeys(storage, uploadedKeys);
      }
    }

    return c.json(
      {
        ok: true as const,
        groupId: access.group.id,
        sentCount: messageIds.length,
        messageIds,
      },
      201,
    );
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

    const hub = deps.chatHub ?? getChatHubForSql(sql);
    hub?.emitToUsers(access.participantIds, {
      type: 'chat:edited',
      scope: message.groupId ? 'group' : 'dm',
      groupId: message.groupId,
      teacherId: message.teacherId,
      studentId: message.studentId,
      message,
    });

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

    const hub = deps.chatHub ?? getChatHubForSql(sql);
    hub?.emitToUsers(access.participantIds, {
      type: 'chat:deleted',
      scope: message.groupId ? 'group' : 'dm',
      groupId: message.groupId,
      teacherId: message.teacherId,
      studentId: message.studentId,
      messageId: message.id,
      message,
    });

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

    const hub = deps.chatHub ?? getChatHubForSql(sql);
    emitChatReactionToParticipants(hub, {
      messageId: id,
      groupId: access.groupId,
      teacherId: access.row.teacher_id ? String(access.row.teacher_id) : null,
      studentId: access.row.student_id ? String(access.row.student_id) : null,
      actorUserId: user.id,
      participantIds: access.participantIds,
      reactionRows: txResult.reactionRows,
    });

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
        cm.group_id,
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
      if (row.group_id) {
        const groupAccess = await resolveGroupChatAccess(sql, user, String(row.group_id));
        if (!groupAccess.ok) {
          return c.json({ error: 'Нет доступа к файлу' }, 403);
        }
      } else {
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
    const groupId = typeof rawBody.groupId === 'string' ? rawBody.groupId.trim() : '';

    const result = await markChatReadService({
      sql,
      user,
      peerId: peerId || null,
      groupId: groupId || null,
      chatHub: deps.chatHub ?? null,
    });
    if (!result.ok) {
      return c.json({ error: result.error }, result.status);
    }

    return c.json(
      {
        ok: true as const,
        markedCount: result.markedCount,
        unreadTotal: result.unreadTotal,
      },
      200,
    );
  });

  // GET /api/chat/composer-entities
  app.get('/api/chat/composer-entities', requireUser, async (c) => {
    const user = c.get('user')!;
    const result = await listComposerEntities(sql, user, {
      q: c.req.query('q'),
      type: c.req.query('type'),
      peerId: c.req.query('peerId'),
      groupId: c.req.query('groupId'),
      limit: c.req.query('limit'),
    });
    return c.json(result, 200);
  });

  // GET /api/chat/mention-candidates
  app.get('/api/chat/mention-candidates', requireUser, async (c) => {
    const user = c.get('user')!;
    const result = await listMentionCandidates(sql, user, {
      q: c.req.query('q'),
      peerId: c.req.query('peerId'),
      groupId: c.req.query('groupId'),
    });
    return c.json(result, 200);
  });

  // GET /api/chat/search
  app.get('/api/chat/search', requireUser, async (c) => {
    const user = c.get('user')!;
    const result = await searchChatMessages(sql, user, {
      q: c.req.query('q'),
      peerId: c.req.query('peerId'),
      groupId: c.req.query('groupId'),
      limit: c.req.query('limit'),
    });
    if (!result.ok) {
      return c.json({ error: result.error }, result.status);
    }
    return c.json({ messages: result.messages }, 200);
  });
}
