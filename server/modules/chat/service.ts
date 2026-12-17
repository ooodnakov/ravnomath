import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { toIso, toIsoOrNull } from '../../../shared/contracts/common.ts';
import { runInTx } from '../../shared/http.ts';
import type { AuthRole, AuthUser, DbRow, SqlClient } from '../../types.ts';
import {
  encodeChatCursor,
  type ChatPaginationCursor,
  type PreparedChatAttachment,
} from './cursor.ts';

export const FORBIDDEN_ERROR = 'Нет доступа к этому диалогу';
export const PEER_NOT_FOUND_ERROR = 'Собеседник не найден';
export const MESSAGE_NOT_FOUND_ERROR = 'Сообщение не найдено';
export const MAX_BODY_LENGTH = 4000;
const MAX_NOTIFICATION_BODY_LENGTH = 140;

export const CHAT_REACTION_KEYS = [
  'like',
  'check',
  'heart',
  'lightbulb',
  'question',
  'star',
] as const;

export type ChatReactionKey = (typeof CHAT_REACTION_KEYS)[number];
export const CHAT_REACTION_SET = new Set<string>(CHAT_REACTION_KEYS);

export interface ChatPeer {
  id: string;
  fullName: string;
  role: AuthRole;
  grade: string;
}

export interface ChatThread {
  peerId: string;
  teacherId: string;
  studentId: string;
  peerName: string;
  peerRole: AuthRole;
  peerGrade: string;
  lastMessageId: string | null;
  lastMessageBody: string | null;
  lastMessageSenderId: string | null;
  lastMessageAt: string | null;
  lastMessageAttachmentCount: number;
  unreadCount: number;
}

export interface ChatAttachment {
  id: string;
  messageId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  sortOrder: number;
  url: string;
  createdAt: string;
}

export interface ChatReactionSummary {
  reaction: ChatReactionKey;
  count: number;
  reactedByMe: boolean;
}

export interface ChatReplyPreview {
  id: string;
  senderId: string;
  senderName: string;
  body: string;
  deletedAt: string | null;
  attachmentCount: number;
}

export interface ChatMessage {
  id: string;
  teacherId: string;
  studentId: string;
  senderId: string;
  senderName: string;
  senderRole: AuthRole;
  body: string;
  replyToId: string | null;
  replyTo: ChatReplyPreview | null;
  editedAt: string | null;
  deletedAt: string | null;
  readAt: string | null;
  createdAt: string;
  attachments: ChatAttachment[];
  reactions: ChatReactionSummary[];
}

export type PairResolution =
  | {
      ok: true;
      teacherId: string;
      studentId: string;
      peer: ChatPeer;
    }
  | {
      ok: false;
      status: ContentfulStatusCode;
      error: string;
    };

function describeAttachmentsSummary(attachments: ReadonlyArray<{ mimeType: string }>): string {
  if (attachments.length === 0) return '';
  const allImages = attachments.every((a) => a.mimeType.startsWith('image/'));
  if (allImages) {
    return attachments.length === 1 ? 'Фото' : `Фото (${attachments.length})`;
  }
  return attachments.length === 1 ? 'Файл' : `Файлы (${attachments.length})`;
}

export function buildNotificationBody(
  senderName: string,
  body: string,
  attachments: ReadonlyArray<{ mimeType: string }> = [],
): string {
  const cleanName = senderName.trim();
  const singleLine = body.replace(/\s+/g, ' ').trim();
  const attSummary = describeAttachmentsSummary(attachments);
  const content =
    singleLine && attSummary
      ? `${attSummary} · ${singleLine}`
      : singleLine || attSummary || 'Новое сообщение';
  const combined = cleanName ? `${cleanName}: ${content}` : content;
  if (combined.length <= MAX_NOTIFICATION_BODY_LENGTH) return combined;
  return `${combined.slice(0, MAX_NOTIFICATION_BODY_LENGTH - 1).trimEnd()}…`;
}

function formatThread(row: DbRow): ChatThread {
  return {
    peerId: String(row.peer_id),
    teacherId: String(row.teacher_id),
    studentId: String(row.student_id),
    peerName: String(row.peer_name ?? ''),
    peerRole: row.peer_role as AuthRole,
    peerGrade: typeof row.peer_grade === 'string' ? row.peer_grade : '',
    lastMessageId: row.last_message_id ? String(row.last_message_id) : null,
    lastMessageBody: typeof row.last_message_body === 'string' ? row.last_message_body : null,
    lastMessageSenderId: row.last_message_sender_id ? String(row.last_message_sender_id) : null,
    lastMessageAt: toIsoOrNull(row.last_message_at),
    lastMessageAttachmentCount: Number(row.last_message_attachment_count || 0),
    unreadCount: Number(row.unread_count || 0),
  };
}

function formatAttachmentRow(row: DbRow): ChatAttachment {
  const id = String(row.id);
  return {
    id,
    messageId: String(row.message_id),
    originalName: String(row.original_name ?? ''),
    mimeType: String(row.mime_type ?? ''),
    sizeBytes: Number(row.size_bytes || 0),
    sortOrder: Number(row.sort_order || 0),
    url: `/api/chat/attachments/${encodeURIComponent(id)}/file`,
    createdAt: toIso(row.created_at),
  };
}

export function aggregateReactions(
  rows: ReadonlyArray<DbRow>,
  currentUserId: string,
): Map<string, ChatReactionSummary[]> {
  const byMessage = new Map<string, Map<ChatReactionKey, { count: number; reactedByMe: boolean }>>();
  for (const row of rows) {
    const msgId = String(row.message_id);
    const key = String(row.reaction);
    if (!CHAT_REACTION_SET.has(key)) continue;
    const reaction = key as ChatReactionKey;
    const userId = String(row.user_id);

    let msgMap = byMessage.get(msgId);
    if (!msgMap) {
      msgMap = new Map();
      byMessage.set(msgId, msgMap);
    }
    const existing = msgMap.get(reaction);
    if (existing) {
      existing.count += 1;
      if (userId === currentUserId) existing.reactedByMe = true;
    } else {
      msgMap.set(reaction, { count: 1, reactedByMe: userId === currentUserId });
    }
  }

  const out = new Map<string, ChatReactionSummary[]>();
  for (const [msgId, msgMap] of byMessage.entries()) {
    const ordered: ChatReactionSummary[] = [];
    for (const key of CHAT_REACTION_KEYS) {
      const entry = msgMap.get(key);
      if (entry && entry.count > 0) {
        ordered.push({ reaction: key, count: entry.count, reactedByMe: entry.reactedByMe });
      }
    }
    out.set(msgId, ordered);
  }
  return out;
}

export async function hydrateMessages(
  sql: SqlClient,
  rows: ReadonlyArray<DbRow>,
  currentUserId: string,
): Promise<ChatMessage[]> {
  if (rows.length === 0) return [];

  const messageIds = rows.map((row) => String(row.id));
  const replyIds = Array.from(
    new Set(
      rows
        .map((row) => (row.reply_to_id ? String(row.reply_to_id) : null))
        .filter((id): id is string => Boolean(id)),
    ),
  );

  const [attachmentRows, reactionRows, replyRows] = await Promise.all([
    sql`
      SELECT id, message_id, original_name, mime_type, size_bytes, sort_order, created_at
      FROM chat_attachments
      WHERE message_id = ANY(${messageIds}::text[])
      ORDER BY sort_order ASC, created_at ASC, id ASC
    `,
    sql`
      SELECT message_id, user_id, reaction
      FROM chat_reactions
      WHERE message_id = ANY(${messageIds}::text[])
    `,
    replyIds.length > 0
      ? sql`
          SELECT
            cm.id,
            cm.sender_id,
            u.full_name AS sender_name,
            cm.body,
            cm.deleted_at,
            (SELECT COUNT(*)::int FROM chat_attachments ca WHERE ca.message_id = cm.id) AS attachment_count
          FROM chat_messages cm
          JOIN users u ON u.id = cm.sender_id
          WHERE cm.id = ANY(${replyIds}::text[])
        `
      : Promise.resolve([] as DbRow[]),
  ]);

  const attachmentsByMessage = new Map<string, ChatAttachment[]>();
  for (const row of attachmentRows) {
    const att = formatAttachmentRow(row);
    const list = attachmentsByMessage.get(att.messageId);
    if (list) list.push(att);
    else attachmentsByMessage.set(att.messageId, [att]);
  }

  const reactionsByMessage = aggregateReactions(reactionRows, currentUserId);

  const replyMap = new Map<string, ChatReplyPreview>();
  for (const r of replyRows) {
    const deletedAt = toIsoOrNull(r.deleted_at);
    replyMap.set(String(r.id), {
      id: String(r.id),
      senderId: String(r.sender_id),
      senderName: String(r.sender_name ?? ''),
      body: deletedAt ? '' : String(r.body ?? ''),
      deletedAt,
      attachmentCount: deletedAt ? 0 : Number(r.attachment_count || 0),
    });
  }

  return rows.map((row) => {
    const id = String(row.id);
    const deletedAt = toIsoOrNull(row.deleted_at);
    const replyToId = row.reply_to_id ? String(row.reply_to_id) : null;
    return {
      id,
      teacherId: String(row.teacher_id),
      studentId: String(row.student_id),
      senderId: String(row.sender_id),
      senderName: String(row.sender_name ?? ''),
      senderRole: row.sender_role as AuthRole,
      body: deletedAt ? '' : String(row.body ?? ''),
      replyToId,
      replyTo: replyToId ? replyMap.get(replyToId) ?? null : null,
      editedAt: deletedAt ? null : toIsoOrNull(row.edited_at),
      deletedAt,
      readAt: toIsoOrNull(row.read_at),
      createdAt: toIso(row.created_at),
      attachments: deletedAt ? [] : attachmentsByMessage.get(id) ?? [],
      reactions: deletedAt ? [] : reactionsByMessage.get(id) ?? [],
    };
  });
}

export async function resolveChatPair(
  sql: SqlClient,
  user: AuthUser,
  peerId: string,
): Promise<PairResolution> {
  const peerRows = await sql`
    SELECT id, full_name, role, grade, active
    FROM users
    WHERE id = ${peerId}
    LIMIT 1
  `;
  if (!peerRows.length) {
    return { ok: false, status: 404, error: PEER_NOT_FOUND_ERROR };
  }

  const row = peerRows[0];
  const peer: ChatPeer = {
    id: String(row.id),
    fullName: String(row.full_name ?? ''),
    role: row.role as AuthRole,
    grade: typeof row.grade === 'string' ? row.grade : '',
  };
  const peerActive = row.active !== false;

  if (peer.id === user.id) {
    return { ok: false, status: 403, error: FORBIDDEN_ERROR };
  }

  if (user.role === 'student') {
    if (peer.role !== 'teacher' && peer.role !== 'admin') {
      return { ok: false, status: 403, error: FORBIDDEN_ERROR };
    }
    const linkRows = await sql`
      SELECT 1
      FROM teacher_students
      WHERE teacher_id = ${peer.id} AND student_id = ${user.id}
      LIMIT 1
    `;
    if (linkRows.length > 0) {
      return { ok: true, teacherId: peer.id, studentId: user.id, peer };
    }
    // Allow a student to read and reply when an active admin initiated a direct thread
    if (peer.role === 'admin' && peerActive) {
      const existingRows = await sql`
        SELECT 1
        FROM chat_messages
        WHERE teacher_id = ${peer.id} AND student_id = ${user.id}
        LIMIT 1
      `;
      if (existingRows.length > 0) {
        return { ok: true, teacherId: peer.id, studentId: user.id, peer };
      }
    }
    return { ok: false, status: 403, error: FORBIDDEN_ERROR };
  }

  if (user.role === 'teacher') {
    if (peer.role !== 'student') {
      return { ok: false, status: 403, error: FORBIDDEN_ERROR };
    }
    const linkRows = await sql`
      SELECT 1
      FROM teacher_students
      WHERE teacher_id = ${user.id} AND student_id = ${peer.id}
      LIMIT 1
    `;
    if (!linkRows.length) {
      return { ok: false, status: 403, error: FORBIDDEN_ERROR };
    }
    return { ok: true, teacherId: user.id, studentId: peer.id, peer };
  }

  if (user.role === 'admin') {
    if (peer.role !== 'student') {
      return { ok: false, status: 403, error: FORBIDDEN_ERROR };
    }
    if (!peerActive) {
      const linkRows = await sql`
        SELECT 1
        FROM teacher_students
        WHERE teacher_id = ${user.id} AND student_id = ${peer.id}
        LIMIT 1
      `;
      if (!linkRows.length) {
        return { ok: false, status: 403, error: FORBIDDEN_ERROR };
      }
    }
    return { ok: true, teacherId: user.id, studentId: peer.id, peer };
  }

  return { ok: false, status: 403, error: FORBIDDEN_ERROR };
}

export async function getUnreadTotal(sql: SqlClient, user: AuthUser): Promise<number> {
  if (user.role === 'student') {
    const rows = await sql`
      SELECT COUNT(*)::int AS cnt
      FROM chat_messages cm
      JOIN users peer ON peer.id = cm.teacher_id
      WHERE cm.student_id = ${user.id}
        AND cm.sender_id <> ${user.id}
        AND cm.read_at IS NULL
        AND cm.deleted_at IS NULL
        AND (
          (peer.role IN ('teacher', 'admin') AND EXISTS (
            SELECT 1 FROM teacher_students ts
            WHERE ts.teacher_id = cm.teacher_id AND ts.student_id = ${user.id}
          ))
          OR (peer.role = 'admin' AND peer.active = true)
        )
    `;
    return Number(rows[0]?.cnt || 0);
  }

  if (user.role === 'teacher') {
    const rows = await sql`
      SELECT COUNT(*)::int AS cnt
      FROM chat_messages cm
      JOIN users peer ON peer.id = cm.student_id
      JOIN teacher_students ts
        ON ts.teacher_id = ${user.id} AND ts.student_id = cm.student_id
      WHERE cm.teacher_id = ${user.id}
        AND cm.sender_id <> ${user.id}
        AND cm.read_at IS NULL
        AND cm.deleted_at IS NULL
        AND peer.role = 'student'
    `;
    return Number(rows[0]?.cnt || 0);
  }

  if (user.role === 'admin') {
    const rows = await sql`
      SELECT COUNT(*)::int AS cnt
      FROM chat_messages cm
      JOIN users peer ON peer.id = cm.student_id
      WHERE cm.teacher_id = ${user.id}
        AND cm.sender_id <> ${user.id}
        AND cm.read_at IS NULL
        AND cm.deleted_at IS NULL
        AND peer.role = 'student'
        AND (
          peer.active = true
          OR EXISTS (
            SELECT 1 FROM teacher_students ts
            WHERE ts.teacher_id = ${user.id} AND ts.student_id = cm.student_id
          )
        )
    `;
    return Number(rows[0]?.cnt || 0);
  }

  return 0;
}

export async function listThreads(sql: SqlClient, user: AuthUser): Promise<ChatThread[]> {
  if (user.role === 'student') {
    const rows = await sql`
      SELECT
        u.id AS peer_id,
        u.id AS teacher_id,
        ${user.id}::text AS student_id,
        u.full_name AS peer_name,
        u.role AS peer_role,
        u.grade AS peer_grade,
        lm.id AS last_message_id,
        lm.body AS last_message_body,
        lm.sender_id AS last_message_sender_id,
        lm.created_at AS last_message_at,
        COALESCE(lm.attachment_count, 0)::int AS last_message_attachment_count,
        COALESCE(uc.unread_count, 0)::int AS unread_count
      FROM users u
      LEFT JOIN LATERAL (
        SELECT
          cm.id,
          cm.body,
          cm.sender_id,
          cm.created_at,
          (SELECT COUNT(*)::int FROM chat_attachments ca WHERE ca.message_id = cm.id) AS attachment_count
        FROM chat_messages cm
        WHERE cm.teacher_id = u.id
          AND cm.student_id = ${user.id}
          AND cm.deleted_at IS NULL
        ORDER BY cm.created_at DESC, cm.id DESC
        LIMIT 1
      ) lm ON true
      LEFT JOIN LATERAL (
        SELECT COUNT(*)::int AS unread_count
        FROM chat_messages cm
        WHERE cm.teacher_id = u.id
          AND cm.student_id = ${user.id}
          AND cm.sender_id <> ${user.id}
          AND cm.read_at IS NULL
          AND cm.deleted_at IS NULL
      ) uc ON true
      WHERE (
        u.role IN ('teacher', 'admin')
        AND EXISTS (
          SELECT 1 FROM teacher_students ts
          WHERE ts.teacher_id = u.id AND ts.student_id = ${user.id}
        )
      ) OR (
        u.role = 'admin'
        AND u.active = true
        AND EXISTS (
          SELECT 1 FROM chat_messages cm
          WHERE cm.teacher_id = u.id AND cm.student_id = ${user.id}
        )
      )
      ORDER BY lm.created_at DESC NULLS LAST, u.full_name ASC, u.id ASC
    `;
    return rows.map(formatThread);
  }

  if (user.role === 'teacher') {
    const rows = await sql`
      SELECT
        u.id AS peer_id,
        ${user.id}::text AS teacher_id,
        u.id AS student_id,
        u.full_name AS peer_name,
        u.role AS peer_role,
        u.grade AS peer_grade,
        lm.id AS last_message_id,
        lm.body AS last_message_body,
        lm.sender_id AS last_message_sender_id,
        lm.created_at AS last_message_at,
        COALESCE(lm.attachment_count, 0)::int AS last_message_attachment_count,
        COALESCE(uc.unread_count, 0)::int AS unread_count
      FROM teacher_students ts
      JOIN users u ON u.id = ts.student_id
      LEFT JOIN LATERAL (
        SELECT
          cm.id,
          cm.body,
          cm.sender_id,
          cm.created_at,
          (SELECT COUNT(*)::int FROM chat_attachments ca WHERE ca.message_id = cm.id) AS attachment_count
        FROM chat_messages cm
        WHERE cm.teacher_id = ${user.id}
          AND cm.student_id = u.id
          AND cm.deleted_at IS NULL
        ORDER BY cm.created_at DESC, cm.id DESC
        LIMIT 1
      ) lm ON true
      LEFT JOIN LATERAL (
        SELECT COUNT(*)::int AS unread_count
        FROM chat_messages cm
        WHERE cm.teacher_id = ${user.id}
          AND cm.student_id = u.id
          AND cm.sender_id <> ${user.id}
          AND cm.read_at IS NULL
          AND cm.deleted_at IS NULL
      ) uc ON true
      WHERE ts.teacher_id = ${user.id}
        AND u.role = 'student'
      ORDER BY lm.created_at DESC NULLS LAST, u.full_name ASC, u.id ASC
    `;
    return rows.map(formatThread);
  }

  if (user.role === 'admin') {
    const rows = await sql`
      SELECT
        u.id AS peer_id,
        ${user.id}::text AS teacher_id,
        u.id AS student_id,
        u.full_name AS peer_name,
        u.role AS peer_role,
        u.grade AS peer_grade,
        lm.id AS last_message_id,
        lm.body AS last_message_body,
        lm.sender_id AS last_message_sender_id,
        lm.created_at AS last_message_at,
        COALESCE(lm.attachment_count, 0)::int AS last_message_attachment_count,
        COALESCE(uc.unread_count, 0)::int AS unread_count
      FROM users u
      LEFT JOIN LATERAL (
        SELECT
          cm.id,
          cm.body,
          cm.sender_id,
          cm.created_at,
          (SELECT COUNT(*)::int FROM chat_attachments ca WHERE ca.message_id = cm.id) AS attachment_count
        FROM chat_messages cm
        WHERE cm.teacher_id = ${user.id}
          AND cm.student_id = u.id
          AND cm.deleted_at IS NULL
        ORDER BY cm.created_at DESC, cm.id DESC
        LIMIT 1
      ) lm ON true
      LEFT JOIN LATERAL (
        SELECT COUNT(*)::int AS unread_count
        FROM chat_messages cm
        WHERE cm.teacher_id = ${user.id}
          AND cm.student_id = u.id
          AND cm.sender_id <> ${user.id}
          AND cm.read_at IS NULL
          AND cm.deleted_at IS NULL
      ) uc ON true
      WHERE u.role = 'student'
        AND (
          u.active = true
          OR EXISTS (
            SELECT 1 FROM teacher_students ts
            WHERE ts.teacher_id = ${user.id} AND ts.student_id = u.id
          )
        )
      ORDER BY lm.created_at DESC NULLS LAST, u.full_name ASC, u.id ASC
    `;
    return rows.map(formatThread);
  }

  return [];
}

export async function resolveMessageAccess(
  sql: SqlClient,
  user: AuthUser,
  messageId: string,
): Promise<
  | { ok: true; row: DbRow; peerId: string }
  | { ok: false; status: ContentfulStatusCode; error: string }
> {
  const rows = await sql`
    SELECT
      cm.id,
      cm.teacher_id,
      cm.student_id,
      cm.sender_id,
      u.full_name AS sender_name,
      u.role AS sender_role,
      cm.body,
      cm.reply_to_id,
      cm.edited_at,
      cm.deleted_at,
      cm.read_at,
      cm.created_at
    FROM chat_messages cm
    JOIN users u ON u.id = cm.sender_id
    WHERE cm.id = ${messageId}
    LIMIT 1
  `;
  if (!rows.length) {
    return { ok: false, status: 404, error: MESSAGE_NOT_FOUND_ERROR };
  }

  const row = rows[0];
  const teacherId = String(row.teacher_id);
  const studentId = String(row.student_id);
  if (user.id !== teacherId && user.id !== studentId) {
    return { ok: false, status: 403, error: FORBIDDEN_ERROR };
  }

  const peerId = user.id === teacherId ? studentId : teacherId;
  const pair = await resolveChatPair(sql, user, peerId);
  if (!pair.ok) {
    return { ok: false, status: pair.status, error: pair.error };
  }

  return { ok: true, row, peerId };
}

export async function listMessagesPage({
  sql,
  teacherId,
  studentId,
  currentUserId,
  limit,
  cursor,
}: {
  sql: SqlClient;
  teacherId: string;
  studentId: string;
  currentUserId: string;
  limit: number;
  cursor: ChatPaginationCursor | null;
}): Promise<{ messages: ChatMessage[]; hasMore: boolean; nextCursor: string | null }> {
  const fetchLimit = limit + 1;
  const rows = cursor
    ? cursor.id !== null
      ? await sql`
          SELECT
            cm.id,
            cm.teacher_id,
            cm.student_id,
            cm.sender_id,
            u.full_name AS sender_name,
            u.role AS sender_role,
            cm.body,
            cm.reply_to_id,
            cm.edited_at,
            cm.deleted_at,
            cm.read_at,
            cm.created_at,
            to_char(cm.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor
          FROM chat_messages cm
          JOIN users u ON u.id = cm.sender_id
          WHERE cm.teacher_id = ${teacherId}
            AND cm.student_id = ${studentId}
            AND cm.created_at <= ${cursor.createdAt}::timestamptz
            AND (cm.created_at < ${cursor.createdAt}::timestamptz OR cm.id < ${cursor.id})
          ORDER BY cm.created_at DESC, cm.id DESC
          LIMIT ${fetchLimit}
        `
      : await sql`
          SELECT
            cm.id,
            cm.teacher_id,
            cm.student_id,
            cm.sender_id,
            u.full_name AS sender_name,
            u.role AS sender_role,
            cm.body,
            cm.reply_to_id,
            cm.edited_at,
            cm.deleted_at,
            cm.read_at,
            cm.created_at,
            to_char(cm.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor
          FROM chat_messages cm
          JOIN users u ON u.id = cm.sender_id
          WHERE cm.teacher_id = ${teacherId}
            AND cm.student_id = ${studentId}
            AND cm.created_at < ${cursor.createdAt}::timestamptz
          ORDER BY cm.created_at DESC, cm.id DESC
          LIMIT ${fetchLimit}
        `
    : await sql`
        SELECT
          cm.id,
          cm.teacher_id,
          cm.student_id,
          cm.sender_id,
          u.full_name AS sender_name,
          u.role AS sender_role,
          cm.body,
          cm.reply_to_id,
          cm.edited_at,
          cm.deleted_at,
          cm.read_at,
          cm.created_at,
          to_char(cm.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor
        FROM chat_messages cm
        JOIN users u ON u.id = cm.sender_id
        WHERE cm.teacher_id = ${teacherId}
          AND cm.student_id = ${studentId}
        ORDER BY cm.created_at DESC, cm.id DESC
        LIMIT ${fetchLimit}
      `;

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  pageRows.reverse();

  const nextCursor =
    hasMore && pageRows.length > 0
      ? encodeChatCursor(
          typeof pageRows[0].created_at_cursor === 'string'
            ? pageRows[0].created_at_cursor
            : toIso(pageRows[0].created_at),
          String(pageRows[0].id),
        )
      : null;

  const messages = await hydrateMessages(sql, pageRows, currentUserId);
  return { messages, hasMore, nextCursor };
}

export async function insertChatMessageWithAttachments({
  sql,
  id,
  teacherId,
  studentId,
  senderId,
  body,
  replyToId,
  attachments,
}: {
  sql: SqlClient;
  id: string;
  teacherId: string;
  studentId: string;
  senderId: string;
  body: string;
  replyToId: string | null;
  attachments: ReadonlyArray<PreparedChatAttachment>;
}): Promise<DbRow[]> {
  return runInTx(sql, async (txSql) => {
    const rows = await txSql`
      INSERT INTO chat_messages (id, teacher_id, student_id, sender_id, body, reply_to_id)
      VALUES (${id}, ${teacherId}, ${studentId}, ${senderId}, ${body}, ${replyToId})
      RETURNING
        id,
        teacher_id,
        student_id,
        sender_id,
        body,
        reply_to_id,
        edited_at,
        deleted_at,
        read_at,
        created_at
    `;

    for (const file of attachments) {
      await txSql`
        INSERT INTO chat_attachments (
          id, message_id, uploader_id, storage_key, original_name, mime_type, size_bytes, sort_order
        )
        VALUES (
          ${file.id},
          ${id},
          ${senderId},
          ${file.storageKey},
          ${file.originalName},
          ${file.mimeType},
          ${file.sizeBytes},
          ${file.sortOrder}
        )
      `;
    }

    return rows;
  });
}

export async function editChatMessageTx({
  sql,
  id,
  senderId,
  trimmedBody,
}: {
  sql: SqlClient;
  id: string;
  senderId: string;
  trimmedBody: string;
}): Promise<{ ok: false; error: string } | { ok: true; row: DbRow }> {
  return runInTx(sql, async (txSql) => {
    const locked = await txSql`
      SELECT id, deleted_at
      FROM chat_messages
      WHERE id = ${id} AND sender_id = ${senderId}
      FOR UPDATE
    `;
    if (!locked.length || locked[0].deleted_at) {
      return { ok: false as const, error: 'Нельзя редактировать удалённое сообщение' };
    }

    const attCountRows = await txSql`
      SELECT COUNT(*)::int AS cnt FROM chat_attachments WHERE message_id = ${id}
    `;
    const attCount = Number(attCountRows[0]?.cnt || 0);
    if (attCount === 0 && trimmedBody.length < 1) {
      return { ok: false as const, error: 'Текст сообщения не может быть пустым' };
    }

    const updated = await txSql`
      UPDATE chat_messages
      SET body = ${trimmedBody}, edited_at = now()
      WHERE id = ${id}
        AND sender_id = ${senderId}
        AND deleted_at IS NULL
      RETURNING
        id,
        teacher_id,
        student_id,
        sender_id,
        body,
        reply_to_id,
        edited_at,
        deleted_at,
        read_at,
        created_at
    `;
    if (!updated.length) {
      return { ok: false as const, error: 'Нельзя редактировать удалённое сообщение' };
    }
    return { ok: true as const, row: updated[0] };
  });
}

export async function softDeleteChatMessageTx({
  sql,
  id,
  senderId,
}: {
  sql: SqlClient;
  id: string;
  senderId: string;
}): Promise<{ missing: true } | { missing: false; row: DbRow; storageKeys: string[] }> {
  return runInTx(sql, async (txSql) => {
    const locked = await txSql`
      SELECT
        id,
        teacher_id,
        student_id,
        sender_id,
        body,
        reply_to_id,
        edited_at,
        deleted_at,
        read_at,
        created_at
      FROM chat_messages
      WHERE id = ${id} AND sender_id = ${senderId}
      FOR UPDATE
    `;
    if (!locked.length) {
      return { missing: true as const };
    }
    if (locked[0].deleted_at) {
      return { missing: false as const, row: locked[0], storageKeys: [] as string[] };
    }

    const attachments = await txSql<{ storage_key: string }>`
      SELECT storage_key FROM chat_attachments WHERE message_id = ${id}
    `;
    await txSql`DELETE FROM chat_attachments WHERE message_id = ${id}`;
    await txSql`DELETE FROM chat_reactions WHERE message_id = ${id}`;
    const updated = await txSql`
      UPDATE chat_messages
      SET body = '', deleted_at = now(), edited_at = NULL
      WHERE id = ${id}
        AND sender_id = ${senderId}
        AND deleted_at IS NULL
      RETURNING
        id,
        teacher_id,
        student_id,
        sender_id,
        body,
        reply_to_id,
        edited_at,
        deleted_at,
        read_at,
        created_at
    `;
    return {
      missing: false as const,
      row: updated[0] ?? locked[0],
      storageKeys: attachments.map((att) => String(att.storage_key || '')).filter(Boolean),
    };
  });
}

export async function toggleChatReactionTx({
  sql,
  id,
  userId,
  reaction,
}: {
  sql: SqlClient;
  id: string;
  userId: string;
  reaction: string;
}): Promise<
  | { ok: false; status: ContentfulStatusCode; error: string }
  | { ok: true; reactions: ChatReactionSummary[] }
> {
  const txResult = await runInTx(sql, async (txSql) => {
    const locked = await txSql`
      SELECT id, deleted_at
      FROM chat_messages
      WHERE id = ${id}
      FOR UPDATE
    `;
    if (!locked.length) {
      return {
        ok: false as const,
        status: 404 as ContentfulStatusCode,
        error: MESSAGE_NOT_FOUND_ERROR,
      };
    }
    if (locked[0].deleted_at) {
      return {
        ok: false as const,
        status: 400 as ContentfulStatusCode,
        error: 'Нельзя поставить реакцию на удалённое сообщение',
      };
    }

    const removed = await txSql`
      DELETE FROM chat_reactions
      WHERE message_id = ${id} AND user_id = ${userId} AND reaction = ${reaction}
      RETURNING reaction
    `;
    if (removed.length === 0) {
      await txSql`
        INSERT INTO chat_reactions (message_id, user_id, reaction)
        SELECT cm.id, ${userId}::text, ${reaction}::text
        FROM chat_messages cm
        WHERE cm.id = ${id} AND cm.deleted_at IS NULL
        ON CONFLICT (message_id, user_id, reaction) DO NOTHING
      `;
    }

    const reactionRows = await txSql`
      SELECT message_id, user_id, reaction
      FROM chat_reactions
      WHERE message_id = ${id}
    `;
    return { ok: true as const, reactionRows };
  });

  if (!txResult.ok) return txResult;
  return {
    ok: true,
    reactions: aggregateReactions(txResult.reactionRows, userId).get(id) ?? [],
  };
}
