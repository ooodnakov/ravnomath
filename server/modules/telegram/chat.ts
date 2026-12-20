import path from 'node:path';
import { deleteStorageKeys, type UploadedFileLike } from '../../shared/http.ts';
import type {
  AppDeps,
  AuthUser,
  DbRow,
  SqlClient,
} from '../../types.ts';
import {
  getUnreadTotal,
  listGroupThreads,
  listMessagesPage,
  listThreads,
  markChatReadService,
  resolveChatPair,
  resolveGroupChatAccess,
  sendChatMessageService,
  type ChatContextRef,
  type ChatMessage,
  type SendChatMessageDeps,
} from '../chat.ts';
import { validateAndStoreChatUploads } from '../chat/cursor.ts';
import {
  buildSafeUrlButton,
  escapeHtml,
  sanitizeTelegramFilePath,
  type InlineKeyboard,
  type InlineKeyboardButton,
  type TelegramApiClient,
  type TelegramDocument,
  type TelegramPhotoSize,
} from './api.ts';
import {
  buildActionRow,
  formatInlineUrl,
  formatRuDateTime,
  menuFooterRow,
  pluralRu,
  safeCallbackData,
  screenWithMenu,
  truncateText,
  type TelegramScreen,
} from './format.ts';
import { truncateTelegramHtml } from './markdown.ts';
import { MAX_TELEGRAM_UPLOAD_BYTES } from './media.ts';

export const CHAT_REPLY_STATE_TTL_MS = 30 * 60 * 1000;
const CHAT_REPLY_STATE_KEY_PREFIX = 'telegram_chat_reply:';
const CHAT_HISTORY_LIMIT = 6;
const MAX_MENU_DM_THREADS = 8;
const MAX_MENU_GROUP_THREADS = 6;

export interface TelegramChatReplyState {
  mode: 'chat_reply';
  scope: 'dm' | 'group';
  peerId: string | null;
  groupId: string | null;
  replyToId: string | null;
  targetName: string;
  expiresAt: string;
}

export interface TelegramChatMessageLink {
  telegramChatId: string;
  telegramMessageId: number;
  userId: string;
  peerId: string | null;
  groupId: string | null;
  chatMessageId: string | null;
}

export interface TelegramInboundChatMessage {
  message_id?: number;
  text?: unknown;
  caption?: unknown;
  photo?: TelegramPhotoSize[];
  document?: TelegramDocument;
  reply_to_message?: {
    message_id?: number;
  };
}

export interface TelegramChatScreenCtx {
  sql: SqlClient;
  baseUrl: string;
  user: DbRow;
  chatHub?: AppDeps['chatHub'] | null;
}

export interface StartChatReplyInput {
  sql: SqlClient;
  user: DbRow;
  chatId: string;
  sourceMessageId?: number | null;
  peerId?: string | null;
  groupId?: string | null;
}

export type StartChatReplyResult =
  | {
      ok: true;
      state: TelegramChatReplyState;
      promptScreen: TelegramScreen;
      toast: string;
    }
  | {
      ok: false;
      error: string;
    };

export function toTelegramChatAuthUser(user: DbRow): AuthUser {
  const role = user.role === 'admin' || user.role === 'teacher' ? user.role : 'student';
  return {
    id: String(user.id),
    email: typeof user.email === 'string' ? user.email : '',
    full_name: typeof user.full_name === 'string' ? user.full_name : '',
    role,
    active: user.active !== false,
    timezone: typeof user.timezone === 'string' ? user.timezone : undefined,
    telegram_id: user.telegram_id ? String(user.telegram_id) : null,
    telegram_username: user.telegram_username ? String(user.telegram_username) : null,
  };
}

function isStaffUser(user: DbRow): boolean {
  return user.role === 'teacher' || user.role === 'admin';
}

function chatReplyStateKey(userId: string): string {
  return `${CHAT_REPLY_STATE_KEY_PREFIX}${userId}`;
}

function isAllowedChatDocumentMime(mimeType: unknown): boolean {
  if (typeof mimeType !== 'string') return false;
  const clean = mimeType.trim().toLowerCase();
  return clean === 'application/pdf' || clean.startsWith('image/');
}

function parsePendingStateJson(raw: unknown): TelegramChatReplyState | null {
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const rec = obj as Record<string, unknown>;
  if (rec.mode !== 'chat_reply') return null;
  const scope = rec.scope === 'group' ? 'group' : rec.scope === 'dm' ? 'dm' : null;
  if (!scope) return null;
  const peerId = typeof rec.peerId === 'string' && rec.peerId.trim() ? rec.peerId.trim() : null;
  const groupId = typeof rec.groupId === 'string' && rec.groupId.trim() ? rec.groupId.trim() : null;
  if (scope === 'dm' && !peerId) return null;
  if (scope === 'group' && !groupId) return null;
  const replyToId =
    typeof rec.replyToId === 'string' && rec.replyToId.trim() ? rec.replyToId.trim() : null;
  const targetName = typeof rec.targetName === 'string' ? rec.targetName.trim() : '';
  const expiresAt = typeof rec.expiresAt === 'string' ? rec.expiresAt.trim() : '';
  const expiresMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresMs)) return null;

  return {
    mode: 'chat_reply',
    scope,
    peerId: scope === 'dm' ? peerId : null,
    groupId: scope === 'group' ? groupId : null,
    replyToId,
    targetName,
    expiresAt,
  };
}

/**
 * Persists a user's pending Telegram chat reply state in `app_settings` (with TTL)
 * without clobbering their saved homework upload target in `telegram_bot_sessions`.
 */
export async function setPendingChatReplyState(
  sql: SqlClient,
  userId: string,
  input: {
    scope: 'dm' | 'group';
    peerId: string | null;
    groupId: string | null;
    replyToId?: string | null;
    targetName: string;
    ttlMs?: number;
  },
): Promise<TelegramChatReplyState> {
  const ttlMs =
    typeof input.ttlMs === 'number' && Number.isFinite(input.ttlMs) && input.ttlMs > 0
      ? input.ttlMs
      : CHAT_REPLY_STATE_TTL_MS;
  const state: TelegramChatReplyState = {
    mode: 'chat_reply',
    scope: input.scope,
    peerId: input.scope === 'dm' ? input.peerId : null,
    groupId: input.scope === 'group' ? input.groupId : null,
    replyToId: input.replyToId?.trim() || null,
    targetName: input.targetName.trim(),
    expiresAt: new Date(Date.now() + ttlMs).toISOString(),
  };
  const key = chatReplyStateKey(userId);
  await sql`
    INSERT INTO app_settings (key, value_json, updated_at)
    VALUES (${key}, ${JSON.stringify(state)}::jsonb, now())
    ON CONFLICT (key) DO UPDATE
    SET value_json = EXCLUDED.value_json,
        updated_at = now()
  `;
  return state;
}

export async function getPendingChatReplyState(
  sql: SqlClient,
  userId: string,
): Promise<TelegramChatReplyState | null> {
  const key = chatReplyStateKey(userId);
  const rows = await sql<{ value_json: unknown }>`
    SELECT value_json
    FROM app_settings
    WHERE key = ${key}
    LIMIT 1
  `;
  if (!rows.length) return null;

  const parsed = parsePendingStateJson(rows[0].value_json);
  if (!parsed || Date.parse(parsed.expiresAt) <= Date.now()) {
    await sql`DELETE FROM app_settings WHERE key = ${key}`.catch(() => {});
    return null;
  }
  return parsed;
}

export async function clearPendingChatReplyState(
  sql: SqlClient,
  userId: string,
): Promise<boolean> {
  const key = chatReplyStateKey(userId);
  const deleted = await sql<{ key: string }>`
    DELETE FROM app_settings
    WHERE key = ${key}
    RETURNING key
  `;
  return deleted.length > 0;
}

export async function findTelegramChatMessageLink(
  sql: SqlClient,
  {
    telegramChatId,
    telegramMessageId,
    userId,
  }: {
    telegramChatId: string;
    telegramMessageId: number;
    userId: string;
  },
): Promise<TelegramChatMessageLink | null> {
  if (!telegramChatId || !Number.isInteger(telegramMessageId) || telegramMessageId <= 0 || !userId) {
    return null;
  }
  const rows = await sql<{
    telegram_chat_id: string;
    telegram_message_id: string | number;
    user_id: string;
    peer_id: string | null;
    group_id: string | null;
    chat_message_id: string | null;
  }>`
    SELECT telegram_chat_id, telegram_message_id, user_id, peer_id, group_id, chat_message_id
    FROM telegram_chat_message_links
    WHERE telegram_chat_id = ${telegramChatId}
      AND telegram_message_id = ${telegramMessageId}
      AND user_id = ${userId}
    LIMIT 1
  `;
  if (!rows.length) return null;
  const row = rows[0];
  return {
    telegramChatId: String(row.telegram_chat_id),
    telegramMessageId: Number(row.telegram_message_id),
    userId: String(row.user_id),
    peerId: row.peer_id ? String(row.peer_id) : null,
    groupId: row.group_id ? String(row.group_id) : null,
    chatMessageId: row.chat_message_id ? String(row.chat_message_id) : null,
  };
}

async function resolveValidReplyToId(
  sql: SqlClient,
  candidateId: string | null,
  scope: { groupId: string } | { teacherId: string; studentId: string },
): Promise<string | null> {
  if (!candidateId) return null;
  if ('groupId' in scope) {
    const rows = await sql<{ id: string }>`
      SELECT id
      FROM chat_messages
      WHERE id = ${candidateId}
        AND group_id = ${scope.groupId}
      LIMIT 1
    `;
    return rows.length > 0 ? String(rows[0].id) : null;
  }
  const rows = await sql<{ id: string }>`
    SELECT id
    FROM chat_messages
    WHERE id = ${candidateId}
      AND group_id IS NULL
      AND teacher_id = ${scope.teacherId}
      AND student_id = ${scope.studentId}
    LIMIT 1
  `;
  return rows.length > 0 ? String(rows[0].id) : null;
}

export async function startPendingChatReply({
  sql,
  user,
  chatId,
  sourceMessageId = null,
  peerId = null,
  groupId = null,
}: StartChatReplyInput): Promise<StartChatReplyResult> {
  const authUser = toTelegramChatAuthUser(user);
  const cleanPeerId = typeof peerId === 'string' ? peerId.trim() : '';
  const cleanGroupId = typeof groupId === 'string' ? groupId.trim() : '';

  if ((!cleanPeerId && !cleanGroupId) || (cleanPeerId && cleanGroupId)) {
    return { ok: false, error: 'Некорректный диалог для ответа' };
  }

  let linkReplyToId: string | null = null;
  if (typeof sourceMessageId === 'number' && Number.isInteger(sourceMessageId) && sourceMessageId > 0) {
    const link = await findTelegramChatMessageLink(sql, {
      telegramChatId: chatId,
      telegramMessageId: sourceMessageId,
      userId: authUser.id,
    });
    if (link && link.chatMessageId) {
      if (cleanGroupId && link.groupId === cleanGroupId) {
        linkReplyToId = link.chatMessageId;
      } else if (cleanPeerId && !link.groupId && link.peerId === cleanPeerId) {
        linkReplyToId = link.chatMessageId;
      }
    }
  }

  if (cleanGroupId) {
    const access = await resolveGroupChatAccess(sql, authUser, cleanGroupId);
    if (!access.ok) {
      return { ok: false, error: access.error };
    }
    const validReplyToId = await resolveValidReplyToId(sql, linkReplyToId, {
      groupId: access.group.id,
    });
    const state = await setPendingChatReplyState(sql, authUser.id, {
      scope: 'group',
      peerId: null,
      groupId: access.group.id,
      replyToId: validReplyToId,
      targetName: access.group.name,
    });
    return {
      ok: true,
      state,
      toast: 'Введите ответ для группы',
      promptScreen: {
        text: [
          `Ответ в группу <b>«${escapeHtml(truncateText(access.group.name, 70))}»</b>.`,
          'Отправьте текст, фото или PDF. Для отмены нажмите кнопку ниже или введите /cancel.',
        ].join('\n'),
        keyboard: [[{ text: 'Отмена', callback_data: 'chat:cancel' }]],
      },
    };
  }

  const pair = await resolveChatPair(sql, authUser, cleanPeerId);
  if (!pair.ok) {
    return { ok: false, error: pair.error };
  }
  const validReplyToId = await resolveValidReplyToId(sql, linkReplyToId, {
    teacherId: pair.teacherId,
    studentId: pair.studentId,
  });
  const peerName = pair.peer.fullName || 'Собеседник';
  const state = await setPendingChatReplyState(sql, authUser.id, {
    scope: 'dm',
    peerId: pair.peer.id,
    groupId: null,
    replyToId: validReplyToId,
    targetName: peerName,
  });
  return {
    ok: true,
    state,
    toast: 'Введите ответ',
    promptScreen: {
      text: [
        `Ответ для <b>${escapeHtml(truncateText(peerName, 70))}</b>.`,
        'Отправьте текст, фото или PDF. Для отмены нажмите кнопку ниже или введите /cancel.',
      ].join('\n'),
      keyboard: [[{ text: 'Отмена', callback_data: 'chat:cancel' }]],
    },
  };
}

function formatMessageBodyHtml(rawBody: string, maxLen = 400): string {
  const trimmed = rawBody.trim();
  if (!trimmed) return '';
  if (trimmed.length <= maxLen) return escapeHtml(trimmed);
  return escapeHtml(`${trimmed.slice(0, maxLen - 1).trimEnd()}…`);
}

function formatContextRefSummary(ref: ChatContextRef): string {
  const title = truncateText(ref.title || 'Материал', 70);
  if (ref.type === 'assignment') {
    return ref.questionLabel ? `Задание: ${title} (${truncateText(ref.questionLabel, 30)})` : `Задание: ${title}`;
  }
  if (ref.type === 'submission') {
    return `Работа: ${title}`;
  }
  if (ref.type === 'lesson') {
    return `Урок: ${title}`;
  }
  if (ref.type === 'exam_variant') {
    return ref.taskNumber !== undefined ? `Вариант: ${title}, задача ${ref.taskNumber}` : `Вариант: ${title}`;
  }
  return `Доска: ${title}`;
}

function resolveContextRefPathForViewer(ref: ChatContextRef, isStaff: boolean): string {
  if (ref.type === 'whiteboard') {
    return isStaff
      ? `/teacher/boards/${encodeURIComponent(ref.id)}`
      : `/boards/${encodeURIComponent(ref.id)}`;
  }
  if (ref.type === 'submission') {
    return isStaff
      ? `/teacher/submissions/${encodeURIComponent(ref.id)}`
      : `/submission/${encodeURIComponent(ref.id)}`;
  }
  if (!isStaff && ref.url.startsWith('/teacher/')) {
    if (ref.type === 'lesson') {
      return `/notes/${encodeURIComponent(ref.slug || ref.id)}`;
    }
    if (ref.type === 'assignment') {
      return `/assignment/${encodeURIComponent(ref.id)}`;
    }
  }
  return ref.url;
}

function formatMessageBlock(
  msg: ChatMessage,
  currentUserId: string,
  isStaff: boolean,
  baseUrl: string,
  timeZone?: string,
): string {
  const senderLabel = msg.senderId === currentUserId ? 'Вы' : msg.senderName || 'Пользователь';
  const timeLabel = formatRuDateTime(msg.createdAt, timeZone);
  const parts: string[] = [
    `<b>${escapeHtml(truncateText(senderLabel, 48))}</b>${timeLabel ? ` <i>(${escapeHtml(timeLabel)})</i>` : ''}`,
  ];

  if (msg.deletedAt) {
    parts.push('<i>Сообщение удалено</i>');
    return parts.join('\n');
  }

  if (msg.replyTo) {
    const replySnippet = msg.replyTo.deletedAt
      ? 'Сообщение удалено'
      : msg.replyTo.body
        ? truncateText(msg.replyTo.body, 60)
        : msg.replyTo.attachmentCount > 0
          ? 'Вложение'
          : 'Сообщение';
    const replyAuthor = truncateText(msg.replyTo.senderName || 'сообщение', 36);
    parts.push(`<i>Ответ на ${escapeHtml(replyAuthor)}: ${escapeHtml(replySnippet)}</i>`);
  }

  if (msg.body) {
    parts.push(formatMessageBodyHtml(msg.body, 380));
  }

  if (msg.contextRef) {
    const label = formatContextRefSummary(msg.contextRef);
    const fullUrl = `${baseUrl}${resolveContextRefPathForViewer(msg.contextRef, isStaff)}`;
    parts.push(`Материал: ${formatInlineUrl(label, fullUrl)}`);
  }

  if (msg.attachments.length > 0) {
    const names = msg.attachments
      .slice(0, 3)
      .map((att) => truncateText(att.originalName || (att.mimeType.startsWith('image/') ? 'фото' : 'файл'), 40));
    const extra = msg.attachments.length > 3 ? ` и ещё ${msg.attachments.length - 3}` : '';
    const label = msg.attachments.length === 1 ? 'Вложение' : 'Вложения';
    parts.push(`<i>${label}: ${escapeHtml(names.join(', '))}${escapeHtml(extra)}</i>`);
  }

  if (parts.length === 1) {
    parts.push('<i>Пустое сообщение</i>');
  }

  return parts.join('\n');
}

export async function buildTelegramChatMenuScreen({
  sql,
  baseUrl,
  user,
}: TelegramChatScreenCtx): Promise<TelegramScreen> {
  const authUser = toTelegramChatAuthUser(user);
  const [threads, groupThreads] = await Promise.all([
    listThreads(sql, authUser),
    listGroupThreads(sql, authUser),
  ]);

  const unreadTotal =
    threads.reduce((sum, t) => sum + t.unreadCount, 0) +
    groupThreads.reduce((sum, g) => sum + g.unreadCount, 0);
  const messagesWebPath = isStaffUser(user) ? '/teacher/messages' : '/messages';
  const messagesWebUrl = `${baseUrl}${messagesWebPath}`;

  if (!threads.length && !groupThreads.length) {
    return screenWithMenu(
      [
        '<b>Сообщения</b>',
        '',
        'Доступных диалогов пока нет.',
        '',
        formatInlineUrl('Открыть сообщения на сайте', messagesWebUrl),
      ].join('\n'),
      [
        buildActionRow(
          { text: 'Обновить', callback_data: 'chat:menu' },
          buildSafeUrlButton('Открыть на сайте', messagesWebUrl),
        ),
      ],
      'Главное меню',
    );
  }

  const lines: string[] = [
    unreadTotal > 0 ? `<b>Сообщения</b> (непрочитанных: <b>${unreadTotal}</b>)` : '<b>Сообщения</b>',
  ];
  const threadButtons: InlineKeyboardButton[] = [];

  if (threads.length > 0) {
    lines.push('', '<b>Личные диалоги:</b>');
    for (const thread of threads.slice(0, MAX_MENU_DM_THREADS)) {
      const name = truncateText(thread.peerName || 'Собеседник', 48);
      const unreadBadge = thread.unreadCount > 0 ? ` — непрочитано: <b>${thread.unreadCount}</b>` : '';
      let preview = 'Сообщений пока нет';
      if (thread.lastMessageBody && thread.lastMessageBody.trim()) {
        preview = truncateText(thread.lastMessageBody, 64);
      } else if (thread.lastMessageAttachmentCount > 0) {
        preview = `Вложений: ${thread.lastMessageAttachmentCount}`;
      } else if (thread.lastMessageAt) {
        preview = 'Сообщение';
      }
      lines.push(`• <b>${escapeHtml(name)}</b>${unreadBadge}\n  ${escapeHtml(preview)}`);

      const cb = safeCallbackData('chat:open:', thread.peerId);
      if (cb) {
        const btnLabel =
          thread.unreadCount > 0
            ? `${truncateText(thread.peerName || 'Диалог', 20)} (${thread.unreadCount})`
            : truncateText(thread.peerName || 'Диалог', 26);
        threadButtons.push({ text: btnLabel, callback_data: cb });
      }
    }
    if (threads.length > MAX_MENU_DM_THREADS) {
      const rest = threads.length - MAX_MENU_DM_THREADS;
      lines.push(`И ещё ${rest} ${pluralRu(rest, 'диалог', 'диалога', 'диалогов')} на сайте.`);
    }
  }

  if (groupThreads.length > 0) {
    lines.push('', '<b>Групповые чаты:</b>');
    for (const group of groupThreads.slice(0, MAX_MENU_GROUP_THREADS)) {
      const name = truncateText(group.groupName || 'Группа', 48);
      const unreadBadge = group.unreadCount > 0 ? ` — непрочитано: <b>${group.unreadCount}</b>` : '';
      let preview = 'Сообщений пока нет';
      if (group.lastMessageBody && group.lastMessageBody.trim()) {
        const prefix = group.lastMessageSenderName
          ? `${truncateText(group.lastMessageSenderName, 20)}: `
          : '';
        preview = `${prefix}${truncateText(group.lastMessageBody, 56)}`;
      } else if (group.lastMessageAttachmentCount > 0) {
        preview = `Вложений: ${group.lastMessageAttachmentCount}`;
      } else if (group.lastMessageAt) {
        preview = 'Сообщение';
      }
      lines.push(`• <b>${escapeHtml(name)}</b>${unreadBadge}\n  ${escapeHtml(preview)}`);

      const cb = safeCallbackData('chat:openg:', group.groupId);
      if (cb) {
        const btnLabel =
          group.unreadCount > 0
            ? `Группа: ${truncateText(group.groupName || 'Чат', 16)} (${group.unreadCount})`
            : `Группа: ${truncateText(group.groupName || 'Чат', 20)}`;
        threadButtons.push({ text: btnLabel, callback_data: cb });
      }
    }
    if (groupThreads.length > MAX_MENU_GROUP_THREADS) {
      const rest = groupThreads.length - MAX_MENU_GROUP_THREADS;
      lines.push(`И ещё ${rest} ${pluralRu(rest, 'группа', 'группы', 'групп')} на сайте.`);
    }
  }

  lines.push('', formatInlineUrl('Открыть сообщения на сайте', messagesWebUrl));

  const keyboard: InlineKeyboard = [];
  for (let i = 0; i < threadButtons.length; i += 2) {
    keyboard.push(threadButtons.slice(i, i + 2));
  }
  const actionsRow = buildActionRow(
    { text: 'Обновить', callback_data: 'chat:menu' },
    buildSafeUrlButton('Открыть на сайте', messagesWebUrl),
  );
  if (actionsRow.length > 0) {
    keyboard.push(actionsRow);
  }

  return screenWithMenu(truncateTelegramHtml(lines.join('\n'), 3900), keyboard, 'Главное меню');
}

export async function buildTelegramChatOpenScreen({
  sql,
  baseUrl,
  user,
  peerId = null,
  groupId = null,
  chatHub = null,
}: TelegramChatScreenCtx & {
  peerId?: string | null;
  groupId?: string | null;
}): Promise<{ screen: TelegramScreen; notice?: string }> {
  const authUser = toTelegramChatAuthUser(user);
  const cleanPeerId = typeof peerId === 'string' ? peerId.trim() : '';
  const cleanGroupId = typeof groupId === 'string' ? groupId.trim() : '';
  const messagesWebPath = isStaffUser(user) ? '/teacher/messages' : '/messages';

  if (cleanGroupId) {
    const access = await resolveGroupChatAccess(sql, authUser, cleanGroupId);
    if (!access.ok) {
      return {
        notice: access.error,
        screen: screenWithMenu(
          `<b>Чат недоступен</b>\n${escapeHtml(access.error)}`,
          [[{ text: 'Назад к диалогам', callback_data: 'chat:menu' }]],
          'Главное меню',
        ),
      };
    }

    await markChatReadService({
      sql,
      user: authUser,
      groupId: access.group.id,
      chatHub: chatHub ?? null,
    });

    const { messages, hasMore } = await listMessagesPage({
      sql,
      groupId: access.group.id,
      currentUserId: authUser.id,
      limit: CHAT_HISTORY_LIMIT,
      cursor: null,
    });

    const groupWebUrl = `${baseUrl}${messagesWebPath}?group=${encodeURIComponent(access.group.id)}`;
    const memberTotal = new Set([access.group.teacherId, ...access.group.members.map((m) => m.id)]).size;
    const memberLabel = pluralRu(memberTotal, 'участник', 'участника', 'участников');
    const lines: string[] = [
      `<b>Группа «${escapeHtml(truncateText(access.group.name, 70))}»</b> (${memberTotal} ${memberLabel})`,
    ];

    if (messages.length === 0) {
      lines.push('', '<i>Сообщений пока нет.</i>');
    } else {
      if (hasMore) {
        lines.push(`<i>Показаны последние ${messages.length} сообщений.</i>`);
      }
      for (const msg of messages) {
        lines.push('', formatMessageBlock(msg, authUser.id, isStaffUser(user), baseUrl, authUser.timezone));
      }
    }
    lines.push('', formatInlineUrl('Открыть диалог на сайте', groupWebUrl));

    const replyCb = safeCallbackData('chat:replyg:', access.group.id);
    const refreshCb = safeCallbackData('chat:openg:', access.group.id);
    const keyboard: InlineKeyboard = [
      buildActionRow(
        replyCb ? { text: 'Ответить', callback_data: replyCb } : null,
        refreshCb ? { text: 'Обновить', callback_data: refreshCb } : null,
      ),
      buildActionRow(
        { text: 'Назад к диалогам', callback_data: 'chat:menu' },
        buildSafeUrlButton('Открыть на сайте', groupWebUrl),
      ),
    ].filter((row) => row.length > 0);

    return {
      screen: screenWithMenu(truncateTelegramHtml(lines.join('\n'), 3900), keyboard, 'Главное меню'),
    };
  }

  if (!cleanPeerId) {
    return {
      screen: await buildTelegramChatMenuScreen({ sql, baseUrl, user, chatHub }),
    };
  }

  const pair = await resolveChatPair(sql, authUser, cleanPeerId);
  if (!pair.ok) {
    return {
      notice: pair.error,
      screen: screenWithMenu(
        `<b>Диалог недоступен</b>\n${escapeHtml(pair.error)}`,
        [[{ text: 'Назад к диалогам', callback_data: 'chat:menu' }]],
        'Главное меню',
      ),
    };
  }

  await markChatReadService({
    sql,
    user: authUser,
    peerId: pair.peer.id,
    chatHub: chatHub ?? null,
  });

  const { messages, hasMore } = await listMessagesPage({
    sql,
    teacherId: pair.teacherId,
    studentId: pair.studentId,
    currentUserId: authUser.id,
    limit: CHAT_HISTORY_LIMIT,
    cursor: null,
  });

  const peerName = pair.peer.fullName || 'Собеседник';
  const dmWebUrl = `${baseUrl}${messagesWebPath}?peer=${encodeURIComponent(pair.peer.id)}`;
  const lines: string[] = [`<b>Диалог: ${escapeHtml(truncateText(peerName, 70))}</b>`];

  if (messages.length === 0) {
    lines.push('', '<i>Сообщений пока нет.</i>');
  } else {
    if (hasMore) {
      lines.push(`<i>Показаны последние ${messages.length} сообщений.</i>`);
    }
    for (const msg of messages) {
      lines.push('', formatMessageBlock(msg, authUser.id, isStaffUser(user), baseUrl, authUser.timezone));
    }
  }
  lines.push('', formatInlineUrl('Открыть диалог на сайте', dmWebUrl));

  const replyCb = safeCallbackData('chat:reply:', pair.peer.id);
  const refreshCb = safeCallbackData('chat:open:', pair.peer.id);
  const keyboard: InlineKeyboard = [
    buildActionRow(
      replyCb ? { text: 'Ответить', callback_data: replyCb } : null,
      refreshCb ? { text: 'Обновить', callback_data: refreshCb } : null,
    ),
    buildActionRow(
      { text: 'Назад к диалогам', callback_data: 'chat:menu' },
      buildSafeUrlButton('Открыть на сайте', dmWebUrl),
    ),
  ].filter((row) => row.length > 0);

  return {
    screen: screenWithMenu(truncateTelegramHtml(lines.join('\n'), 3900), keyboard, 'Главное меню'),
  };
}

interface ExtractedTelegramMedia {
  fileId: string;
  declaredSize: number | null;
  rawFileName: string;
}

function extractTelegramMediaFromMessage(
  message: TelegramInboundChatMessage,
):
  | { kind: 'none' }
  | { kind: 'media'; media: ExtractedTelegramMedia }
  | { kind: 'error'; error: string } {
  if (Array.isArray(message.photo) && message.photo.length > 0) {
    const best = message.photo[message.photo.length - 1];
    const fileId = typeof best?.file_id === 'string' ? best.file_id.trim() : '';
    const declaredSize = typeof best?.file_size === 'number' ? best.file_size : null;
    if (!fileId) {
      return {
        kind: 'error',
        error: 'Не удалось прочитать фото из сообщения. Попробуйте отправить его ещё раз.',
      };
    }
    return {
      kind: 'media',
      media: { fileId, declaredSize, rawFileName: 'telegram-photo.jpg' },
    };
  }

  if (message.document && typeof message.document === 'object') {
    const doc = message.document;
    if (!isAllowedChatDocumentMime(doc.mime_type)) {
      return {
        kind: 'error',
        error: 'В чат можно отправить только изображения JPEG, PNG, WebP и документы PDF.',
      };
    }
    const fileId = typeof doc.file_id === 'string' ? doc.file_id.trim() : '';
    const declaredSize = typeof doc.file_size === 'number' ? doc.file_size : null;
    const rawFileName = typeof doc.file_name === 'string' ? doc.file_name : '';
    if (!fileId) {
      return {
        kind: 'error',
        error: 'Не удалось прочитать документ из сообщения. Попробуйте отправить его ещё раз.',
      };
    }
    return {
      kind: 'media',
      media: { fileId, declaredSize, rawFileName },
    };
  }

  return { kind: 'none' };
}

async function downloadTelegramMediaForChat({
  media,
  api,
  deps,
  teacherId,
  studentId,
  groupId,
}: {
  media: ExtractedTelegramMedia;
  api: TelegramApiClient;
  deps: AppDeps;
  teacherId: string | null;
  studentId: string | null;
  groupId: string | null;
}): Promise<
  | {
      ok: true;
      files: NonNullable<Parameters<typeof sendChatMessageService>[1]['attachments']>;
      uploadedKeys: string[];
    }
  | { ok: false; error: string }
> {
  if (media.declaredSize !== null && media.declaredSize > MAX_TELEGRAM_UPLOAD_BYTES) {
    return { ok: false, error: 'Файл слишком большой. Максимальный размер — 10 МБ.' };
  }

  let tgFileInfo;
  try {
    tgFileInfo = await api.getFile(media.fileId);
  } catch (error) {
    deps.logger?.warn?.('telegram_chat_get_file_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      ok: false,
      error: 'Не получилось загрузить файл из Telegram. Попробуйте отправить его ещё раз.',
    };
  }

  if (
    typeof tgFileInfo.file_size === 'number' &&
    tgFileInfo.file_size > MAX_TELEGRAM_UPLOAD_BYTES
  ) {
    return { ok: false, error: 'Файл слишком большой. Максимальный размер — 10 МБ.' };
  }

  const safePath = sanitizeTelegramFilePath(tgFileInfo.file_path);
  if (!safePath) {
    return {
      ok: false,
      error: 'Некорректный путь к файлу в Telegram. Попробуйте отправить файл ещё раз.',
    };
  }

  let downloaded;
  try {
    downloaded = await api.downloadFileBounded(tgFileInfo.file_path, MAX_TELEGRAM_UPLOAD_BYTES);
  } catch (error) {
    deps.logger?.warn?.('telegram_chat_file_download_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      ok: false,
      error: 'Не получилось скачать файл из Telegram. Попробуйте позже.',
    };
  }

  if (downloaded.tooLarge) {
    return { ok: false, error: 'Файл слишком большой. Максимальный размер — 10 МБ.' };
  }

  const buffer = downloaded.buffer;
  if (!buffer || buffer.length === 0) {
    return { ok: false, error: 'Получен пустой файл.' };
  }

  const uploadedFile: UploadedFileLike = {
    name: media.rawFileName || path.basename(tgFileInfo.file_path),
    size: buffer.length,
    arrayBuffer: async () =>
      buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer,
  };

  const stored = await validateAndStoreChatUploads({
    storage: deps.storage,
    uploadedFiles: [uploadedFile],
    teacherId,
    studentId,
    groupId,
  });
  if (!stored.ok) {
    return { ok: false, error: stored.error };
  }

  return {
    ok: true,
    files: stored.files,
    uploadedKeys: stored.uploadedKeys,
  };
}

/**
 * Attempts to route an inbound Telegram message (text, photo, or PDF) to AnyMath chat.
 * Precedence:
 * 1) Native Telegram `reply_to_message` matching a row in `telegram_chat_message_links` for this user.
 * 2) Active persisted `chat_reply` pending state in `app_settings` for this user.
 *
 * Returns `true` if handled as a chat reply (including validation/auth feedback), or `false` so
 * normal homework media upload / fallback handlers continue untouched.
 */
export async function tryHandleTelegramChatInboundMessage({
  deps,
  api,
  baseUrl,
  chatId,
  user,
  message,
}: {
  deps: AppDeps;
  api: TelegramApiClient;
  baseUrl: string;
  chatId: string;
  user: DbRow;
  message: TelegramInboundChatMessage;
}): Promise<boolean> {
  const authUser = toTelegramChatAuthUser(user);
  const replyToTgMsgId =
    typeof message.reply_to_message?.message_id === 'number' &&
    Number.isInteger(message.reply_to_message.message_id) &&
    message.reply_to_message.message_id > 0
      ? message.reply_to_message.message_id
      : null;

  let routeSource: 'native_reply' | 'pending_state' | null = null;
  let targetScope: 'dm' | 'group' | null = null;
  let targetPeerId: string | null = null;
  let targetGroupId: string | null = null;
  let candidateReplyToId: string | null = null;

  if (replyToTgMsgId !== null) {
    const link = await findTelegramChatMessageLink(deps.sql, {
      telegramChatId: chatId,
      telegramMessageId: replyToTgMsgId,
      userId: authUser.id,
    });
    if (link && (link.groupId || link.peerId)) {
      routeSource = 'native_reply';
      if (link.groupId) {
        targetScope = 'group';
        targetGroupId = link.groupId;
      } else {
        targetScope = 'dm';
        targetPeerId = link.peerId;
      }
      candidateReplyToId = link.chatMessageId;
    }
  }

  let activePending: TelegramChatReplyState | null = null;
  if (!routeSource) {
    activePending = await getPendingChatReplyState(deps.sql, authUser.id);
    if (activePending) {
      routeSource = 'pending_state';
      targetScope = activePending.scope;
      targetPeerId = activePending.peerId;
      targetGroupId = activePending.groupId;
      candidateReplyToId = activePending.replyToId;
    }
  }

  if (!routeSource || !targetScope) {
    return false;
  }

  const cancelKeyboard: InlineKeyboard =
    routeSource === 'pending_state'
      ? [[{ text: 'Отмена', callback_data: 'chat:cancel' }]]
      : [menuFooterRow('Главное меню')];

  const extractedMedia = extractTelegramMediaFromMessage(message);
  if (extractedMedia.kind === 'error') {
    await api.sendMessage(chatId, escapeHtml(extractedMedia.error), cancelKeyboard);
    return true;
  }

  const rawText =
    extractedMedia.kind === 'media'
      ? typeof message.caption === 'string'
        ? message.caption
        : ''
      : typeof message.text === 'string'
        ? message.text
        : '';
  const body = rawText.trim();

  if (extractedMedia.kind === 'none' && !body) {
    await api.sendMessage(
      chatId,
      routeSource === 'pending_state'
        ? 'В чат можно отправить текст, фото или документ PDF. Для отмены нажмите кнопку ниже или введите /cancel.'
        : 'В ответ на сообщение можно отправить текст, фото или документ PDF.',
      cancelKeyboard,
    );
    return true;
  }

  // Authorize conversation BEFORE downloading or writing attachments to storage
  let storageTeacherId: string | null = null;
  let storageStudentId: string | null = null;
  let storageGroupId: string | null = null;
  let targetDisplayName = '';

  if (targetScope === 'group' && targetGroupId) {
    const access = await resolveGroupChatAccess(deps.sql, authUser, targetGroupId);
    if (!access.ok) {
      if (routeSource === 'pending_state') {
        await clearPendingChatReplyState(deps.sql, authUser.id);
      }
      await api.sendMessage(chatId, escapeHtml(access.error), [
        [{ text: 'Сообщения', callback_data: 'chat:menu' }],
        menuFooterRow('Главное меню'),
      ]);
      return true;
    }
    storageGroupId = access.group.id;
    targetDisplayName = access.group.name;
  } else if (targetScope === 'dm' && targetPeerId) {
    const pair = await resolveChatPair(deps.sql, authUser, targetPeerId);
    if (!pair.ok) {
      if (routeSource === 'pending_state') {
        await clearPendingChatReplyState(deps.sql, authUser.id);
      }
      await api.sendMessage(chatId, escapeHtml(pair.error), [
        [{ text: 'Сообщения', callback_data: 'chat:menu' }],
        menuFooterRow('Главное меню'),
      ]);
      return true;
    }
    storageTeacherId = pair.teacherId;
    storageStudentId = pair.studentId;
    targetDisplayName = pair.peer.fullName || 'Собеседник';
  } else {
    return false;
  }

  const validReplyToId = await resolveValidReplyToId(
    deps.sql,
    candidateReplyToId,
    storageGroupId
      ? { groupId: storageGroupId }
      : { teacherId: storageTeacherId!, studentId: storageStudentId! },
  );

  let attachments: NonNullable<Parameters<typeof sendChatMessageService>[1]['attachments']> = [];
  let uploadedKeys: string[] = [];

  if (extractedMedia.kind === 'media') {
    const downloaded = await downloadTelegramMediaForChat({
      media: extractedMedia.media,
      api,
      deps,
      teacherId: storageTeacherId,
      studentId: storageStudentId,
      groupId: storageGroupId,
    });
    if (!downloaded.ok) {
      await api.sendMessage(chatId, escapeHtml(downloaded.error), cancelKeyboard);
      return true;
    }
    attachments = downloaded.files;
    uploadedKeys = downloaded.uploadedKeys;
  }

  const sendDeps: SendChatMessageDeps = {
    sql: deps.sql,
    storage: deps.storage,
    jobs: deps.jobs,
    mailer: deps.mailer,
    appUrl: baseUrl,
    logger: deps.logger,
    chatHub: deps.chatHub ?? null,
  };

  const result = await sendChatMessageService(sendDeps, {
    user: authUser,
    peerId: storageGroupId ? null : targetPeerId,
    groupId: storageGroupId,
    body,
    replyToId: validReplyToId,
    attachments,
    uploadedKeysToCleanupOnError: uploadedKeys,
    source: 'telegram',
  });

  if (!result.ok) {
    if (uploadedKeys.length > 0) {
      await deleteStorageKeys(deps.storage, uploadedKeys);
    }
    if (routeSource === 'pending_state' && (result.status === 403 || result.status === 404)) {
      await clearPendingChatReplyState(deps.sql, authUser.id);
    }
    await api.sendMessage(chatId, escapeHtml(result.error), cancelKeyboard);
    return true;
  }

  if (routeSource === 'pending_state') {
    await clearPendingChatReplyState(deps.sql, authUser.id);
  }

  const confirmationText = storageGroupId
    ? `Отправлено в группу <b>«${escapeHtml(truncateText(targetDisplayName, 70))}»</b>.`
    : `Отправлено в чат с <b>${escapeHtml(truncateText(targetDisplayName, 70))}</b>.`;

  const replyAgainCb = storageGroupId
    ? safeCallbackData('chat:replyg:', storageGroupId)
    : safeCallbackData('chat:reply:', targetPeerId || '');
  const openCb = storageGroupId
    ? safeCallbackData('chat:openg:', storageGroupId)
    : safeCallbackData('chat:open:', targetPeerId || '');

  const keyboard: InlineKeyboard = [
    buildActionRow(
      replyAgainCb ? { text: 'Ответить ещё', callback_data: replyAgainCb } : null,
      openCb ? { text: 'Открыть диалог', callback_data: openCb } : null,
    ),
    [{ text: 'Сообщения', callback_data: 'chat:menu' }],
  ].filter((row) => row.length > 0);

  await api.sendMessage(chatId, confirmationText, keyboard);
  return true;
}

export function buildChatCancelScreen(hadPending: boolean): TelegramScreen {
  if (hadPending) {
    return {
      text: 'Режим ответа отменён.',
      keyboard: [
        [
          { text: 'Сообщения', callback_data: 'chat:menu' },
          { text: 'Главное меню', callback_data: 'cb:menu' },
        ],
      ],
    };
  }
  return {
    text: 'Активного режима ответа сейчас нет.',
    keyboard: [
      [
        { text: 'Сообщения', callback_data: 'chat:menu' },
        { text: 'Главное меню', callback_data: 'cb:menu' },
      ],
    ],
  };
}

export async function getTelegramUnreadChatCount(
  sql: SqlClient,
  user: DbRow,
): Promise<number> {
  return getUnreadTotal(sql, toTelegramChatAuthUser(user));
}
