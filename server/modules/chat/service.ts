import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { toIso, toIsoOrNull } from '../../../shared/contracts/common.ts';
import { deleteStorageKeys, runInTx } from '../../shared/http.ts';
import type {
  AppLogger,
  AuthRole,
  AuthUser,
  DbRow,
  JobQueue,
  Mailer,
  SqlClient,
  StorageProvider,
} from '../../types.ts';
import { createNotification } from '../notifications.ts';
import {
  encodeChatCursor,
  generateMessageId,
  type ChatPaginationCursor,
  type PreparedChatAttachment,
} from './cursor.ts';
import { getChatHubForSql, type ChatHub } from './ws.ts';

export const FORBIDDEN_ERROR = 'Нет доступа к этому диалогу';
export const GROUP_FORBIDDEN_ERROR = 'Нет доступа к чату группы';
export const GROUP_NOT_FOUND_ERROR = 'Группа не найдена';
export const PEER_NOT_FOUND_ERROR = 'Собеседник не найден';
export const MESSAGE_NOT_FOUND_ERROR = 'Сообщение не найдено';
export const MAX_BODY_LENGTH = 4000;
const MAX_NOTIFICATION_BODY_LENGTH = 140;
const MAX_MENTIONS_PER_MESSAGE = 20;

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

export type ChatContextRef =
  | {
      type: 'assignment';
      id: string;
      homeworkId?: string;
      title: string;
      questionIndex?: number;
      questionLabel?: string;
      url: string;
    }
  | {
      type: 'submission';
      id: string;
      assignmentId?: string;
      title: string;
      status?: string;
      score?: number | null;
      maxScore?: number | null;
      url: string;
    }
  | {
      type: 'lesson';
      id: string;
      slug: string;
      title: string;
      topic?: string;
      url: string;
    }
  | {
      type: 'exam_variant';
      id: string;
      examType?: string;
      title: string;
      taskNumber?: number;
      url: string;
    }
  | {
      type: 'whiteboard';
      id: string;
      title: string;
      url: string;
    };

export interface ChatMention {
  userId: string;
  fullName: string;
}

export interface ChatPeer {
  id: string;
  fullName: string;
  role: AuthRole;
  grade: string;
}

export interface ChatGroupMember {
  id: string;
  fullName: string;
  role: AuthRole;
  grade: string;
}

export interface ChatGroupInfo {
  id: string;
  name: string;
  teacherId: string;
  teacherName: string;
  members: ChatGroupMember[];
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

export interface ChatGroupThread {
  groupId: string;
  groupName: string;
  teacherId: string;
  teacherName: string;
  memberCount: number;
  members: ChatGroupMember[];
  lastMessageId: string | null;
  lastMessageBody: string | null;
  lastMessageSenderId: string | null;
  lastMessageSenderName: string | null;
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
  teacherId: string | null;
  studentId: string | null;
  groupId: string | null;
  senderId: string;
  senderName: string;
  senderRole: AuthRole;
  body: string;
  replyToId: string | null;
  replyTo: ChatReplyPreview | null;
  contextRef: ChatContextRef | null;
  mentions: ChatMention[];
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

export type GroupAccessResolution =
  | {
      ok: true;
      group: ChatGroupInfo;
      participantIds: string[];
    }
  | {
      ok: false;
      status: ContentfulStatusCode;
      error: string;
    };

export type MessageAccessResolution =
  | {
      ok: true;
      row: DbRow;
      peerId: string | null;
      groupId: string | null;
      participantIds: string[];
    }
  | {
      ok: false;
      status: ContentfulStatusCode;
      error: string;
    };

export interface SendChatMessageDeps {
  sql: SqlClient;
  storage?: StorageProvider | null;
  jobs?: JobQueue | null;
  mailer?: Mailer | null;
  appUrl?: string;
  logger?: AppLogger | null;
  chatHub?: ChatHub | null;
  telegramChatNotifyDelaySec?: number;
}

export interface SendChatMessageInput {
  user: AuthUser;
  peerId?: string | null;
  groupId?: string | null;
  body?: string;
  replyToId?: string | null;
  contextRef?: unknown;
  mentions?: unknown;
  mentionUserIds?: ReadonlyArray<string>;
  attachments?: ReadonlyArray<PreparedChatAttachment>;
  uploadedKeysToCleanupOnError?: ReadonlyArray<string>;
  notificationKind?: 'chat_message' | 'group_chat_message' | 'group_broadcast';
  source?: 'http' | 'mcp' | 'telegram' | 'review' | 'broadcast';
}

export type SendChatMessageResult =
  | {
      ok: true;
      message: ChatMessage;
      scope: 'dm' | 'group';
      peer: ChatPeer | null;
      group: ChatGroupInfo | null;
    }
  | {
      ok: false;
      status: ContentfulStatusCode;
      error: string;
    };

export function isSafeRelativeUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500) return false;
  if (!trimmed.startsWith('/')) return false;
  if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return false;
  if (/[\u0000-\u001f\u007f\\]/.test(trimmed)) return false;
  return true;
}

function cleanOptionalShortString(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

function cleanOptionalNonNegInt(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  const n = Math.trunc(raw);
  if (n < 0 || n > 10_000) return undefined;
  return n;
}

function cleanOptionalNullableNumber(raw: unknown): number | null | undefined {
  if (raw === null) return null;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  return raw;
}

export function sanitizeChatContextRef(
  raw: unknown,
): { ok: true; value: ChatContextRef | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined || raw === '') {
    return { ok: true, value: null };
  }

  let obj: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return { ok: true, value: null };
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return { ok: false, error: 'Некорректный формат прикреплённой ссылки' };
    }
  }

  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, error: 'Некорректные данные прикреплённого материала' };
  }

  const rec = obj as Record<string, unknown>;
  const type = rec.type;
  const id = cleanOptionalShortString(rec.id, 128);
  const title = cleanOptionalShortString(rec.title, 200);
  const url = isSafeRelativeUrl(rec.url) ? rec.url.trim() : null;

  if (!id || !title || !url) {
    return { ok: false, error: 'Прикреплённый материал должен содержать корректные id, название и ссылку' };
  }

  if (type === 'assignment') {
    const homeworkId = cleanOptionalShortString(rec.homeworkId, 128);
    const questionIndex = cleanOptionalNonNegInt(rec.questionIndex);
    const questionLabel = cleanOptionalShortString(rec.questionLabel, 80);
    return {
      ok: true,
      value: {
        type: 'assignment',
        id,
        ...(homeworkId ? { homeworkId } : {}),
        title,
        ...(questionIndex !== undefined ? { questionIndex } : {}),
        ...(questionLabel ? { questionLabel } : {}),
        url,
      },
    };
  }

  if (type === 'submission') {
    const assignmentId = cleanOptionalShortString(rec.assignmentId, 128);
    const status = cleanOptionalShortString(rec.status, 60);
    const score = cleanOptionalNullableNumber(rec.score);
    const maxScore = cleanOptionalNullableNumber(rec.maxScore);
    return {
      ok: true,
      value: {
        type: 'submission',
        id,
        ...(assignmentId ? { assignmentId } : {}),
        title,
        ...(status ? { status } : {}),
        ...(score !== undefined ? { score } : {}),
        ...(maxScore !== undefined ? { maxScore } : {}),
        url,
      },
    };
  }

  if (type === 'lesson') {
    const slug = cleanOptionalShortString(rec.slug, 128) || id;
    const topic = cleanOptionalShortString(rec.topic, 140);
    return {
      ok: true,
      value: {
        type: 'lesson',
        id,
        slug,
        title,
        ...(topic ? { topic } : {}),
        url,
      },
    };
  }

  if (type === 'exam_variant') {
    const examType = cleanOptionalShortString(rec.examType, 60);
    const taskNumber = cleanOptionalNonNegInt(rec.taskNumber);
    return {
      ok: true,
      value: {
        type: 'exam_variant',
        id,
        ...(examType ? { examType } : {}),
        title,
        ...(taskNumber !== undefined ? { taskNumber } : {}),
        url,
      },
    };
  }

  if (type === 'whiteboard') {
    return {
      ok: true,
      value: {
        type: 'whiteboard',
        id,
        title,
        url,
      },
    };
  }

  return { ok: false, error: 'Неподдерживаемый тип прикреплённого материала' };
}

export function parseStoredContextRef(raw: unknown): ChatContextRef | null {
  if (!raw) return null;
  const res = sanitizeChatContextRef(raw);
  return res.ok ? res.value : null;
}

export function parseStoredMentions(raw: unknown): ChatMention[] {
  let list: unknown = raw;
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const out: ChatMention[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (out.length >= MAX_MENTIONS_PER_MESSAGE) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const userId = typeof rec.userId === 'string' ? rec.userId.trim() : '';
    const fullName = typeof rec.fullName === 'string' ? rec.fullName.trim() : '';
    if (!userId || !fullName || seen.has(userId)) continue;
    seen.add(userId);
    out.push({ userId, fullName });
  }
  return out;
}

export function extractMentionUserIds(rawMentions: unknown, explicitIds?: ReadonlyArray<string>): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const addId = (val: unknown): void => {
    if (typeof val !== 'string') return;
    const trimmed = val.trim();
    if (!trimmed || trimmed.length > 128 || seen.has(trimmed)) return;
    if (ids.length >= MAX_MENTIONS_PER_MESSAGE) return;
    seen.add(trimmed);
    ids.push(trimmed);
  };

  if (Array.isArray(explicitIds)) {
    for (const id of explicitIds) addId(id);
  }

  let parsed: unknown = rawMentions;
  if (typeof rawMentions === 'string') {
    const trimmed = rawMentions.trim();
    if (trimmed) {
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        parsed = null;
      }
    } else {
      parsed = null;
    }
  }

  if (Array.isArray(parsed)) {
    for (const entry of parsed) {
      if (typeof entry === 'string') {
        addId(entry);
      } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const rec = entry as Record<string, unknown>;
        addId(rec.userId ?? rec.id);
      }
    }
  }

  return ids;
}

async function resolveMentionsForSender(
  sql: SqlClient,
  sender: AuthUser,
  candidateIds: ReadonlyArray<string>,
  allowedParticipantIds: ReadonlySet<string>,
): Promise<ChatMention[]> {
  if (!candidateIds.length) return [];

  let filteredIds = Array.from(new Set(candidateIds)).slice(0, MAX_MENTIONS_PER_MESSAGE);

  if (sender.role === 'student') {
    const allowedRows = await sql<{ id: string }>`
      SELECT u.id
      FROM users u
      WHERE u.id = ANY(${filteredIds}::text[])
        AND u.active = true
        AND (
          u.id = ANY(${Array.from(allowedParticipantIds)}::text[])
          OR EXISTS (
            SELECT 1 FROM teacher_students ts
            WHERE ts.teacher_id = u.id AND ts.student_id = ${sender.id}
          )
          OR EXISTS (
            SELECT 1
            FROM student_group_members m1
            JOIN student_group_members m2 ON m2.group_id = m1.group_id
            WHERE m1.student_id = ${sender.id} AND m2.student_id = u.id
          )
          OR EXISTS (
            SELECT 1
            FROM student_group_members m1
            JOIN student_groups g ON g.id = m1.group_id
            WHERE m1.student_id = ${sender.id} AND g.teacher_id = u.id
          )
        )
    `;
    const allowedSet = new Set(allowedRows.map((r) => String(r.id)));
    filteredIds = filteredIds.filter((id) => allowedSet.has(id));
  } else if (sender.role === 'teacher') {
    const allowedRows = await sql<{ id: string }>`
      SELECT u.id
      FROM users u
      WHERE u.id = ANY(${filteredIds}::text[])
        AND u.active = true
        AND (
          u.id = ${sender.id}
          OR u.id = ANY(${Array.from(allowedParticipantIds)}::text[])
          OR EXISTS (
            SELECT 1 FROM teacher_students ts
            WHERE ts.teacher_id = ${sender.id} AND ts.student_id = u.id
          )
          OR EXISTS (
            SELECT 1
            FROM student_groups g
            JOIN student_group_members sgm ON sgm.group_id = g.id
            WHERE g.teacher_id = ${sender.id} AND sgm.student_id = u.id
          )
        )
    `;
    const allowedSet = new Set(allowedRows.map((r) => String(r.id)));
    filteredIds = filteredIds.filter((id) => allowedSet.has(id));
  }

  if (!filteredIds.length) return [];

  const rows = await sql<{ id: string; full_name: string }>`
    SELECT id, full_name
    FROM users
    WHERE id = ANY(${filteredIds}::text[])
      AND active = true
  `;
  const byId = new Map<string, string>();
  for (const r of rows) {
    byId.set(String(r.id), String(r.full_name ?? ''));
  }

  const out: ChatMention[] = [];
  for (const id of filteredIds) {
    const fullName = byId.get(id);
    if (fullName !== undefined) {
      out.push({ userId: id, fullName });
    }
  }
  return out;
}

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
  contextRef: ChatContextRef | null = null,
): string {
  const cleanName = senderName.trim();
  const singleLine = body.replace(/\s+/g, ' ').trim();
  const attSummary = describeAttachmentsSummary(attachments);
  const contextSummary = contextRef?.title ? contextRef.title.trim() : '';
  const content =
    singleLine && attSummary
      ? `${attSummary} · ${singleLine}`
      : singleLine || attSummary || contextSummary || 'Новое сообщение';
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
      teacherId: row.teacher_id ? String(row.teacher_id) : null,
      studentId: row.student_id ? String(row.student_id) : null,
      groupId: row.group_id ? String(row.group_id) : null,
      senderId: String(row.sender_id),
      senderName: String(row.sender_name ?? ''),
      senderRole: row.sender_role as AuthRole,
      body: deletedAt ? '' : String(row.body ?? ''),
      replyToId,
      replyTo: replyToId ? replyMap.get(replyToId) ?? null : null,
      contextRef: deletedAt ? null : parseStoredContextRef(row.context_ref),
      mentions: deletedAt ? [] : parseStoredMentions(row.mentions),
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
        WHERE teacher_id = ${peer.id}
          AND student_id = ${user.id}
          AND group_id IS NULL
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

export async function resolveGroupChatAccess(
  sql: SqlClient,
  user: AuthUser,
  groupId: string,
): Promise<GroupAccessResolution> {
  const cleanGroupId = groupId.trim();
  if (!cleanGroupId) {
    return { ok: false, status: 404, error: GROUP_NOT_FOUND_ERROR };
  }

  const groupRows = await sql`
    SELECT
      g.id,
      g.title,
      g.teacher_id,
      u.full_name AS teacher_name
    FROM student_groups g
    JOIN users u ON u.id = g.teacher_id
    WHERE g.id = ${cleanGroupId}
    LIMIT 1
  `;
  if (!groupRows.length) {
    return { ok: false, status: 404, error: GROUP_NOT_FOUND_ERROR };
  }

  const row = groupRows[0];
  const teacherId = String(row.teacher_id);

  if (user.role === 'teacher') {
    if (teacherId !== user.id) {
      return { ok: false, status: 403, error: GROUP_FORBIDDEN_ERROR };
    }
  } else if (user.role === 'student') {
    const memberCheck = await sql`
      SELECT 1
      FROM student_group_members
      WHERE group_id = ${cleanGroupId} AND student_id = ${user.id}
      LIMIT 1
    `;
    if (!memberCheck.length) {
      return { ok: false, status: 403, error: GROUP_FORBIDDEN_ERROR };
    }
  } else if (user.role !== 'admin') {
    return { ok: false, status: 403, error: GROUP_FORBIDDEN_ERROR };
  }

  const memberRows = await sql`
    SELECT u.id, u.full_name, u.role, u.grade
    FROM student_group_members sgm
    JOIN users u ON u.id = sgm.student_id
    WHERE sgm.group_id = ${cleanGroupId}
    ORDER BY u.full_name ASC, u.id ASC
  `;

  const members: ChatGroupMember[] = memberRows.map((m) => ({
    id: String(m.id),
    fullName: String(m.full_name ?? ''),
    role: m.role as AuthRole,
    grade: typeof m.grade === 'string' ? m.grade : '',
  }));

  const participantSet = new Set<string>([teacherId]);
  for (const m of members) participantSet.add(m.id);
  if (user.role === 'admin') participantSet.add(user.id);

  return {
    ok: true,
    group: {
      id: String(row.id),
      name: String(row.title ?? ''),
      teacherId,
      teacherName: String(row.teacher_name ?? ''),
      members,
    },
    participantIds: Array.from(participantSet),
  };
}

async function getGroupUnreadTotal(sql: SqlClient, user: AuthUser): Promise<number> {
  if (user.role === 'student') {
    const rows = await sql`
      SELECT COUNT(*)::int AS cnt
      FROM chat_messages cm
      JOIN student_group_members sgm
        ON sgm.group_id = cm.group_id AND sgm.student_id = ${user.id}
      LEFT JOIN chat_group_reads cgr
        ON cgr.group_id = cm.group_id AND cgr.user_id = ${user.id}
      WHERE cm.group_id IS NOT NULL
        AND cm.sender_id <> ${user.id}
        AND cm.deleted_at IS NULL
        AND cm.created_at > COALESCE(cgr.last_read_at, '1970-01-01'::timestamptz)
    `;
    return Number(rows[0]?.cnt || 0);
  }

  if (user.role === 'teacher') {
    const rows = await sql`
      SELECT COUNT(*)::int AS cnt
      FROM chat_messages cm
      JOIN student_groups g
        ON g.id = cm.group_id AND g.teacher_id = ${user.id}
      LEFT JOIN chat_group_reads cgr
        ON cgr.group_id = cm.group_id AND cgr.user_id = ${user.id}
      WHERE cm.group_id IS NOT NULL
        AND cm.sender_id <> ${user.id}
        AND cm.deleted_at IS NULL
        AND cm.created_at > COALESCE(cgr.last_read_at, '1970-01-01'::timestamptz)
    `;
    return Number(rows[0]?.cnt || 0);
  }

  if (user.role === 'admin') {
    const rows = await sql`
      SELECT COUNT(*)::int AS cnt
      FROM chat_messages cm
      JOIN student_groups g ON g.id = cm.group_id
      LEFT JOIN chat_group_reads cgr
        ON cgr.group_id = cm.group_id AND cgr.user_id = ${user.id}
      WHERE cm.group_id IS NOT NULL
        AND cm.sender_id <> ${user.id}
        AND cm.deleted_at IS NULL
        AND cm.created_at > COALESCE(cgr.last_read_at, '1970-01-01'::timestamptz)
    `;
    return Number(rows[0]?.cnt || 0);
  }

  return 0;
}

export async function getUnreadTotal(sql: SqlClient, user: AuthUser): Promise<number> {
  let dmUnread = 0;

  if (user.role === 'student') {
    const rows = await sql`
      SELECT COUNT(*)::int AS cnt
      FROM chat_messages cm
      JOIN users peer ON peer.id = cm.teacher_id
      WHERE cm.group_id IS NULL
        AND cm.student_id = ${user.id}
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
    dmUnread = Number(rows[0]?.cnt || 0);
  } else if (user.role === 'teacher') {
    const rows = await sql`
      SELECT COUNT(*)::int AS cnt
      FROM chat_messages cm
      JOIN users peer ON peer.id = cm.student_id
      JOIN teacher_students ts
        ON ts.teacher_id = ${user.id} AND ts.student_id = cm.student_id
      WHERE cm.group_id IS NULL
        AND cm.teacher_id = ${user.id}
        AND cm.sender_id <> ${user.id}
        AND cm.read_at IS NULL
        AND cm.deleted_at IS NULL
        AND peer.role = 'student'
    `;
    dmUnread = Number(rows[0]?.cnt || 0);
  } else if (user.role === 'admin') {
    const rows = await sql`
      SELECT COUNT(*)::int AS cnt
      FROM chat_messages cm
      JOIN users peer ON peer.id = cm.student_id
      WHERE cm.group_id IS NULL
        AND cm.teacher_id = ${user.id}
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
    dmUnread = Number(rows[0]?.cnt || 0);
  } else {
    return 0;
  }

  const groupUnread = await getGroupUnreadTotal(sql, user);
  return dmUnread + groupUnread;
}

async function getUnreadTotalForUserId(sql: SqlClient, userId: string): Promise<number | null> {
  const rows = await sql<{ id: string; email: string; full_name: string; role: AuthRole; active: boolean }>`
    SELECT id, email, full_name, role, active
    FROM users
    WHERE id = ${userId}
    LIMIT 1
  `;
  if (!rows.length || rows[0].active === false) return null;
  const r = rows[0];
  return getUnreadTotal(sql, {
    id: String(r.id),
    email: String(r.email ?? ''),
    full_name: String(r.full_name ?? ''),
    role: r.role,
    active: r.active !== false,
  });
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
        WHERE cm.group_id IS NULL
          AND cm.teacher_id = u.id
          AND cm.student_id = ${user.id}
          AND cm.deleted_at IS NULL
        ORDER BY cm.created_at DESC, cm.id DESC
        LIMIT 1
      ) lm ON true
      LEFT JOIN LATERAL (
        SELECT COUNT(*)::int AS unread_count
        FROM chat_messages cm
        WHERE cm.group_id IS NULL
          AND cm.teacher_id = u.id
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
          WHERE cm.group_id IS NULL
            AND cm.teacher_id = u.id
            AND cm.student_id = ${user.id}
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
        WHERE cm.group_id IS NULL
          AND cm.teacher_id = ${user.id}
          AND cm.student_id = u.id
          AND cm.deleted_at IS NULL
        ORDER BY cm.created_at DESC, cm.id DESC
        LIMIT 1
      ) lm ON true
      LEFT JOIN LATERAL (
        SELECT COUNT(*)::int AS unread_count
        FROM chat_messages cm
        WHERE cm.group_id IS NULL
          AND cm.teacher_id = ${user.id}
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
        WHERE cm.group_id IS NULL
          AND cm.teacher_id = ${user.id}
          AND cm.student_id = u.id
          AND cm.deleted_at IS NULL
        ORDER BY cm.created_at DESC, cm.id DESC
        LIMIT 1
      ) lm ON true
      LEFT JOIN LATERAL (
        SELECT COUNT(*)::int AS unread_count
        FROM chat_messages cm
        WHERE cm.group_id IS NULL
          AND cm.teacher_id = ${user.id}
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

export async function listGroupThreads(sql: SqlClient, user: AuthUser): Promise<ChatGroupThread[]> {
  let rows: DbRow[] = [];

  if (user.role === 'student') {
    rows = await sql`
      SELECT
        g.id AS group_id,
        g.title AS group_name,
        g.teacher_id,
        tu.full_name AS teacher_name,
        lm.id AS last_message_id,
        lm.body AS last_message_body,
        lm.sender_id AS last_message_sender_id,
        lm.sender_name AS last_message_sender_name,
        lm.created_at AS last_message_at,
        COALESCE(lm.attachment_count, 0)::int AS last_message_attachment_count,
        COALESCE(uc.unread_count, 0)::int AS unread_count
      FROM student_group_members sgm
      JOIN student_groups g ON g.id = sgm.group_id
      JOIN users tu ON tu.id = g.teacher_id
      LEFT JOIN chat_group_reads cgr
        ON cgr.group_id = g.id AND cgr.user_id = ${user.id}
      LEFT JOIN LATERAL (
        SELECT
          cm.id,
          cm.body,
          cm.sender_id,
          su.full_name AS sender_name,
          cm.created_at,
          (SELECT COUNT(*)::int FROM chat_attachments ca WHERE ca.message_id = cm.id) AS attachment_count
        FROM chat_messages cm
        JOIN users su ON su.id = cm.sender_id
        WHERE cm.group_id = g.id
          AND cm.deleted_at IS NULL
        ORDER BY cm.created_at DESC, cm.id DESC
        LIMIT 1
      ) lm ON true
      LEFT JOIN LATERAL (
        SELECT COUNT(*)::int AS unread_count
        FROM chat_messages cm
        WHERE cm.group_id = g.id
          AND cm.sender_id <> ${user.id}
          AND cm.deleted_at IS NULL
          AND cm.created_at > COALESCE(cgr.last_read_at, '1970-01-01'::timestamptz)
      ) uc ON true
      WHERE sgm.student_id = ${user.id}
      ORDER BY lm.created_at DESC NULLS LAST, g.title ASC, g.id ASC
    `;
  } else if (user.role === 'teacher') {
    rows = await sql`
      SELECT
        g.id AS group_id,
        g.title AS group_name,
        g.teacher_id,
        tu.full_name AS teacher_name,
        lm.id AS last_message_id,
        lm.body AS last_message_body,
        lm.sender_id AS last_message_sender_id,
        lm.sender_name AS last_message_sender_name,
        lm.created_at AS last_message_at,
        COALESCE(lm.attachment_count, 0)::int AS last_message_attachment_count,
        COALESCE(uc.unread_count, 0)::int AS unread_count
      FROM student_groups g
      JOIN users tu ON tu.id = g.teacher_id
      LEFT JOIN chat_group_reads cgr
        ON cgr.group_id = g.id AND cgr.user_id = ${user.id}
      LEFT JOIN LATERAL (
        SELECT
          cm.id,
          cm.body,
          cm.sender_id,
          su.full_name AS sender_name,
          cm.created_at,
          (SELECT COUNT(*)::int FROM chat_attachments ca WHERE ca.message_id = cm.id) AS attachment_count
        FROM chat_messages cm
        JOIN users su ON su.id = cm.sender_id
        WHERE cm.group_id = g.id
          AND cm.deleted_at IS NULL
        ORDER BY cm.created_at DESC, cm.id DESC
        LIMIT 1
      ) lm ON true
      LEFT JOIN LATERAL (
        SELECT COUNT(*)::int AS unread_count
        FROM chat_messages cm
        WHERE cm.group_id = g.id
          AND cm.sender_id <> ${user.id}
          AND cm.deleted_at IS NULL
          AND cm.created_at > COALESCE(cgr.last_read_at, '1970-01-01'::timestamptz)
      ) uc ON true
      WHERE g.teacher_id = ${user.id}
      ORDER BY lm.created_at DESC NULLS LAST, g.title ASC, g.id ASC
    `;
  } else if (user.role === 'admin') {
    rows = await sql`
      SELECT
        g.id AS group_id,
        g.title AS group_name,
        g.teacher_id,
        tu.full_name AS teacher_name,
        lm.id AS last_message_id,
        lm.body AS last_message_body,
        lm.sender_id AS last_message_sender_id,
        lm.sender_name AS last_message_sender_name,
        lm.created_at AS last_message_at,
        COALESCE(lm.attachment_count, 0)::int AS last_message_attachment_count,
        COALESCE(uc.unread_count, 0)::int AS unread_count
      FROM student_groups g
      JOIN users tu ON tu.id = g.teacher_id
      LEFT JOIN chat_group_reads cgr
        ON cgr.group_id = g.id AND cgr.user_id = ${user.id}
      LEFT JOIN LATERAL (
        SELECT
          cm.id,
          cm.body,
          cm.sender_id,
          su.full_name AS sender_name,
          cm.created_at,
          (SELECT COUNT(*)::int FROM chat_attachments ca WHERE ca.message_id = cm.id) AS attachment_count
        FROM chat_messages cm
        JOIN users su ON su.id = cm.sender_id
        WHERE cm.group_id = g.id
          AND cm.deleted_at IS NULL
        ORDER BY cm.created_at DESC, cm.id DESC
        LIMIT 1
      ) lm ON true
      LEFT JOIN LATERAL (
        SELECT COUNT(*)::int AS unread_count
        FROM chat_messages cm
        WHERE cm.group_id = g.id
          AND cm.sender_id <> ${user.id}
          AND cm.deleted_at IS NULL
          AND cm.created_at > COALESCE(cgr.last_read_at, '1970-01-01'::timestamptz)
      ) uc ON true
      ORDER BY lm.created_at DESC NULLS LAST, g.title ASC, g.id ASC
    `;
  } else {
    return [];
  }

  if (rows.length === 0) return [];

  const groupIds = rows.map((r) => String(r.group_id));
  const memberRows = await sql`
    SELECT
      sgm.group_id,
      u.id,
      u.full_name,
      u.role,
      u.grade
    FROM student_group_members sgm
    JOIN users u ON u.id = sgm.student_id
    WHERE sgm.group_id = ANY(${groupIds}::text[])
    ORDER BY u.full_name ASC, u.id ASC
  `;

  const membersByGroup = new Map<string, ChatGroupMember[]>();
  for (const m of memberRows) {
    const gId = String(m.group_id);
    const list = membersByGroup.get(gId) ?? [];
    list.push({
      id: String(m.id),
      fullName: String(m.full_name ?? ''),
      role: m.role as AuthRole,
      grade: typeof m.grade === 'string' ? m.grade : '',
    });
    membersByGroup.set(gId, list);
  }

  return rows.map((row) => {
    const groupId = String(row.group_id);
    const members = membersByGroup.get(groupId) ?? [];
    return {
      groupId,
      groupName: String(row.group_name ?? ''),
      teacherId: String(row.teacher_id),
      teacherName: String(row.teacher_name ?? ''),
      memberCount: members.length,
      members,
      lastMessageId: row.last_message_id ? String(row.last_message_id) : null,
      lastMessageBody: typeof row.last_message_body === 'string' ? row.last_message_body : null,
      lastMessageSenderId: row.last_message_sender_id ? String(row.last_message_sender_id) : null,
      lastMessageSenderName:
        typeof row.last_message_sender_name === 'string' ? row.last_message_sender_name : null,
      lastMessageAt: toIsoOrNull(row.last_message_at),
      lastMessageAttachmentCount: Number(row.last_message_attachment_count || 0),
      unreadCount: Number(row.unread_count || 0),
    };
  });
}

export async function resolveMessageAccess(
  sql: SqlClient,
  user: AuthUser,
  messageId: string,
): Promise<MessageAccessResolution> {
  const rows = await sql`
    SELECT
      cm.id,
      cm.teacher_id,
      cm.student_id,
      cm.group_id,
      cm.sender_id,
      u.full_name AS sender_name,
      u.role AS sender_role,
      cm.body,
      cm.reply_to_id,
      cm.context_ref,
      cm.mentions,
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
  if (row.group_id) {
    const groupId = String(row.group_id);
    const groupAccess = await resolveGroupChatAccess(sql, user, groupId);
    if (!groupAccess.ok) {
      return { ok: false, status: groupAccess.status, error: groupAccess.error };
    }
    return {
      ok: true,
      row,
      peerId: null,
      groupId,
      participantIds: groupAccess.participantIds,
    };
  }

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

  return {
    ok: true,
    row,
    peerId,
    groupId: null,
    participantIds: [teacherId, studentId],
  };
}

export async function listMessagesPage({
  sql,
  teacherId = null,
  studentId = null,
  groupId = null,
  currentUserId,
  limit,
  cursor,
}: {
  sql: SqlClient;
  teacherId?: string | null;
  studentId?: string | null;
  groupId?: string | null;
  currentUserId: string;
  limit: number;
  cursor: ChatPaginationCursor | null;
}): Promise<{ messages: ChatMessage[]; hasMore: boolean; nextCursor: string | null }> {
  const fetchLimit = limit + 1;
  let rows: DbRow[];

  if (groupId) {
    rows = cursor
      ? cursor.id !== null
        ? await sql`
            SELECT
              cm.id,
              cm.teacher_id,
              cm.student_id,
              cm.group_id,
              cm.sender_id,
              u.full_name AS sender_name,
              u.role AS sender_role,
              cm.body,
              cm.reply_to_id,
              cm.context_ref,
              cm.mentions,
              cm.edited_at,
              cm.deleted_at,
              cm.read_at,
              cm.created_at,
              to_char(cm.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor
            FROM chat_messages cm
            JOIN users u ON u.id = cm.sender_id
            WHERE cm.group_id = ${groupId}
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
              cm.group_id,
              cm.sender_id,
              u.full_name AS sender_name,
              u.role AS sender_role,
              cm.body,
              cm.reply_to_id,
              cm.context_ref,
              cm.mentions,
              cm.edited_at,
              cm.deleted_at,
              cm.read_at,
              cm.created_at,
              to_char(cm.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor
            FROM chat_messages cm
            JOIN users u ON u.id = cm.sender_id
            WHERE cm.group_id = ${groupId}
              AND cm.created_at < ${cursor.createdAt}::timestamptz
            ORDER BY cm.created_at DESC, cm.id DESC
            LIMIT ${fetchLimit}
          `
      : await sql`
          SELECT
            cm.id,
            cm.teacher_id,
            cm.student_id,
            cm.group_id,
            cm.sender_id,
            u.full_name AS sender_name,
            u.role AS sender_role,
            cm.body,
            cm.reply_to_id,
            cm.context_ref,
            cm.mentions,
            cm.edited_at,
            cm.deleted_at,
            cm.read_at,
            cm.created_at,
            to_char(cm.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor
          FROM chat_messages cm
          JOIN users u ON u.id = cm.sender_id
          WHERE cm.group_id = ${groupId}
          ORDER BY cm.created_at DESC, cm.id DESC
          LIMIT ${fetchLimit}
        `;
  } else {
    rows = cursor
      ? cursor.id !== null
        ? await sql`
            SELECT
              cm.id,
              cm.teacher_id,
              cm.student_id,
              cm.group_id,
              cm.sender_id,
              u.full_name AS sender_name,
              u.role AS sender_role,
              cm.body,
              cm.reply_to_id,
              cm.context_ref,
              cm.mentions,
              cm.edited_at,
              cm.deleted_at,
              cm.read_at,
              cm.created_at,
              to_char(cm.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor
            FROM chat_messages cm
            JOIN users u ON u.id = cm.sender_id
            WHERE cm.group_id IS NULL
              AND cm.teacher_id = ${teacherId}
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
              cm.group_id,
              cm.sender_id,
              u.full_name AS sender_name,
              u.role AS sender_role,
              cm.body,
              cm.reply_to_id,
              cm.context_ref,
              cm.mentions,
              cm.edited_at,
              cm.deleted_at,
              cm.read_at,
              cm.created_at,
              to_char(cm.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor
            FROM chat_messages cm
            JOIN users u ON u.id = cm.sender_id
            WHERE cm.group_id IS NULL
              AND cm.teacher_id = ${teacherId}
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
            cm.group_id,
            cm.sender_id,
            u.full_name AS sender_name,
            u.role AS sender_role,
            cm.body,
            cm.reply_to_id,
            cm.context_ref,
            cm.mentions,
            cm.edited_at,
            cm.deleted_at,
            cm.read_at,
            cm.created_at,
            to_char(cm.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor
          FROM chat_messages cm
          JOIN users u ON u.id = cm.sender_id
          WHERE cm.group_id IS NULL
            AND cm.teacher_id = ${teacherId}
            AND cm.student_id = ${studentId}
          ORDER BY cm.created_at DESC, cm.id DESC
          LIMIT ${fetchLimit}
        `;
  }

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
  groupId = null,
  senderId,
  body,
  replyToId,
  contextRef = null,
  mentions = [],
  attachments,
}: {
  sql: SqlClient;
  id: string;
  teacherId: string | null;
  studentId: string | null;
  groupId?: string | null;
  senderId: string;
  body: string;
  replyToId: string | null;
  contextRef?: ChatContextRef | null;
  mentions?: ReadonlyArray<ChatMention>;
  attachments: ReadonlyArray<PreparedChatAttachment>;
}): Promise<DbRow[]> {
  const contextRefJson = contextRef ? JSON.stringify(contextRef) : null;
  const mentionsJson = JSON.stringify(mentions);

  return runInTx(sql, async (txSql) => {
    const rows = await txSql`
      INSERT INTO chat_messages (
        id,
        teacher_id,
        student_id,
        group_id,
        sender_id,
        body,
        reply_to_id,
        context_ref,
        mentions
      )
      VALUES (
        ${id},
        ${teacherId},
        ${studentId},
        ${groupId},
        ${senderId},
        ${body},
        ${replyToId},
        ${contextRefJson}::jsonb,
        ${mentionsJson}::jsonb
      )
      RETURNING
        id,
        teacher_id,
        student_id,
        group_id,
        sender_id,
        body,
        reply_to_id,
        context_ref,
        mentions,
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

function resolveTelegramChatDelaySec(explicit?: number): number {
  if (typeof explicit === 'number' && Number.isFinite(explicit)) {
    return Math.max(0, explicit);
  }
  const envRaw = process.env.TELEGRAM_CHAT_NOTIFY_DELAY_SEC;
  if (envRaw !== undefined && envRaw.trim() !== '') {
    const parsed = Number(envRaw);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  if (process.env.NODE_ENV === 'test') return 0;
  return 25;
}

export async function sendChatMessageService(
  deps: SendChatMessageDeps,
  input: SendChatMessageInput,
): Promise<SendChatMessageResult> {
  const { sql, storage = null, jobs = null, mailer = null, appUrl = '', logger = null } = deps;
  const hub = deps.chatHub ?? getChatHubForSql(sql);
  const { user } = input;

  const peerId = typeof input.peerId === 'string' ? input.peerId.trim() : '';
  const groupId = typeof input.groupId === 'string' ? input.groupId.trim() : '';
  if ((!peerId && !groupId) || (peerId && groupId)) {
    return {
      ok: false,
      status: 400,
      error: groupId && peerId ? 'Укажите либо собеседника, либо группу' : 'Укажите собеседника или группу',
    };
  }

  const trimmedBody = typeof input.body === 'string' ? input.body.trim() : '';
  const attachments = input.attachments ?? [];
  const replyToId =
    typeof input.replyToId === 'string' && input.replyToId.trim() ? input.replyToId.trim() : null;

  const parsedContext = sanitizeChatContextRef(input.contextRef);
  if (!parsedContext.ok) {
    return { ok: false, status: 400, error: parsedContext.error };
  }
  const contextRef = parsedContext.value;

  if (trimmedBody.length > MAX_BODY_LENGTH) {
    return { ok: false, status: 400, error: 'Текст сообщения должен содержать от 1 до 4000 символов' };
  }

  if (attachments.length === 0 && !contextRef && trimmedBody.length < 1) {
    return { ok: false, status: 400, error: 'Текст сообщения должен содержать от 1 до 4000 символов' };
  }

  let scope: 'dm' | 'group' = 'dm';
  let teacherId: string | null = null;
  let studentId: string | null = null;
  let resolvedGroupId: string | null = null;
  let peer: ChatPeer | null = null;
  let group: ChatGroupInfo | null = null;
  let participantIds: string[] = [];
  let recipients: Array<{ id: string; role: AuthRole }> = [];

  if (groupId) {
    const access = await resolveGroupChatAccess(sql, user, groupId);
    if (!access.ok) {
      return { ok: false, status: access.status, error: access.error };
    }
    scope = 'group';
    group = access.group;
    resolvedGroupId = group.id;
    teacherId = group.teacherId;
    studentId = null;
    participantIds = access.participantIds;

    const recipientMap = new Map<string, AuthRole>();
    if (group.teacherId !== user.id) {
      recipientMap.set(group.teacherId, 'teacher');
    }
    for (const m of group.members) {
      if (m.id !== user.id) {
        recipientMap.set(m.id, m.role);
      }
    }
    recipients = Array.from(recipientMap.entries(), ([id, role]) => ({ id, role }));

    if (replyToId) {
      const targetRows = await sql`
        SELECT id
        FROM chat_messages
        WHERE id = ${replyToId} AND group_id = ${group.id}
        LIMIT 1
      `;
      if (!targetRows.length) {
        return { ok: false, status: 400, error: 'Сообщение для ответа не найдено в этом диалоге' };
      }
    }
  } else {
    const pair = await resolveChatPair(sql, user, peerId);
    if (!pair.ok) {
      return { ok: false, status: pair.status, error: pair.error };
    }
    scope = 'dm';
    peer = pair.peer;
    teacherId = pair.teacherId;
    studentId = pair.studentId;
    participantIds = [pair.teacherId, pair.studentId];
    recipients = [{ id: pair.peer.id, role: pair.peer.role }];

    if (replyToId) {
      const targetRows = await sql`
        SELECT id
        FROM chat_messages
        WHERE id = ${replyToId}
          AND group_id IS NULL
          AND teacher_id = ${pair.teacherId}
          AND student_id = ${pair.studentId}
        LIMIT 1
      `;
      if (!targetRows.length) {
        return { ok: false, status: 400, error: 'Сообщение для ответа не найдено в этом диалоге' };
      }
    }
  }

  const rawMentionIds = extractMentionUserIds(input.mentions, input.mentionUserIds);
  const mentions = await resolveMentionsForSender(
    sql,
    user,
    rawMentionIds,
    new Set(participantIds),
  );

  const id = generateMessageId();
  let insertedRows: DbRow[];
  try {
    insertedRows = await insertChatMessageWithAttachments({
      sql,
      id,
      teacherId,
      studentId,
      groupId: resolvedGroupId,
      senderId: user.id,
      body: trimmedBody,
      replyToId,
      contextRef,
      mentions,
      attachments,
    });
  } catch (err) {
    if (storage && input.uploadedKeysToCleanupOnError?.length) {
      await deleteStorageKeys(storage, input.uploadedKeysToCleanupOnError);
    }
    throw err;
  }

  const baseRow = {
    ...insertedRows[0],
    sender_name: String(user.full_name ?? ''),
    sender_role: user.role,
  };
  const [message] = await hydrateMessages(sql, [baseRow], user.id);

  // Emit real-time WS message event to all participants
  if (hub) {
    hub.emitToUsers(participantIds, {
      type: 'chat:message',
      scope,
      groupId: resolvedGroupId,
      teacherId,
      studentId,
      message,
    });
  }

  const notifBody = buildNotificationBody(user.full_name, trimmedBody, attachments, contextRef);
  const telegramDelaySec = resolveTelegramChatDelaySec(deps.telegramChatNotifyDelaySec);
  const effectiveKind =
    scope === 'group'
      ? 'group_chat_message'
      : input.notificationKind === 'group_broadcast'
        ? 'group_broadcast'
        : 'chat_message';

  for (const recipient of recipients) {
    const recipientLink =
      scope === 'group' && group
        ? recipient.role === 'student'
          ? `/messages?group=${encodeURIComponent(group.id)}`
          : `/teacher/messages?group=${encodeURIComponent(group.id)}`
        : recipient.role === 'student'
          ? `/messages?peer=${encodeURIComponent(user.id)}`
          : `/teacher/messages?peer=${encodeURIComponent(user.id)}`;

    const webPushTag =
      scope === 'group' && group ? `chat:group:${group.id}` : `chat:${user.id}`;

    const isViewing = Boolean(
      hub?.isUserViewingConversation(
        recipient.id,
        scope,
        scope === 'group' && group ? group.id : user.id,
      ),
    );

    const notifTitle =
      scope === 'group' && group
        ? group.name
        : effectiveKind === 'group_broadcast'
          ? 'Рассылка группы'
          : 'Новое сообщение';

    const notifPayload: Record<string, unknown> =
      scope === 'group' && group
        ? {
            messageId: message.id,
            groupId: group.id,
            groupName: group.name,
            teacherId: group.teacherId,
            senderId: user.id,
            senderName: user.full_name,
          }
        : {
            messageId: message.id,
            peerId: user.id,
            teacherId,
            studentId,
            senderId: user.id,
            senderName: user.full_name,
          };

    await createNotification({
      sql,
      jobs,
      mailer,
      appUrl,
      logger,
      chatHub: hub,
      userId: recipient.id,
      kind: effectiveKind,
      title: notifTitle,
      body: notifBody,
      link: recipientLink,
      payload: notifPayload,
      enqueueTelegram: !isViewing,
      skipPushAndTelegram: isViewing,
      webPushTag,
      telegramDelaySec,
    });

    if (hub) {
      const nextUnread = await getUnreadTotalForUserId(sql, recipient.id);
      if (nextUnread !== null) {
        hub.emitToUsers([recipient.id], {
          type: 'chat:unread',
          unreadTotal: nextUnread,
        });
      }
    }
  }

  return {
    ok: true,
    message,
    scope,
    peer,
    group,
  };
}

export async function markChatReadService({
  sql,
  user,
  peerId,
  groupId,
  chatHub = null,
}: {
  sql: SqlClient;
  user: AuthUser;
  peerId?: string | null;
  groupId?: string | null;
  chatHub?: ChatHub | null;
}): Promise<
  | { ok: true; markedCount: number; unreadTotal: number }
  | { ok: false; status: ContentfulStatusCode; error: string }
> {
  const cleanPeerId = typeof peerId === 'string' ? peerId.trim() : '';
  const cleanGroupId = typeof groupId === 'string' ? groupId.trim() : '';
  if ((!cleanPeerId && !cleanGroupId) || (cleanPeerId && cleanGroupId)) {
    return {
      ok: false,
      status: 400,
      error: cleanPeerId && cleanGroupId ? 'Укажите либо собеседника, либо группу' : 'Укажите собеседника или группу',
    };
  }

  const hub = chatHub ?? getChatHubForSql(sql);
  const readAtIso = new Date().toISOString();

  if (cleanGroupId) {
    const access = await resolveGroupChatAccess(sql, user, cleanGroupId);
    if (!access.ok) {
      return { ok: false, status: access.status, error: access.error };
    }

    const unreadRows = await sql<{ cnt: number }>`
      SELECT COUNT(*)::int AS cnt
      FROM chat_messages cm
      LEFT JOIN chat_group_reads cgr
        ON cgr.group_id = cm.group_id AND cgr.user_id = ${user.id}
      WHERE cm.group_id = ${access.group.id}
        AND cm.sender_id <> ${user.id}
        AND cm.deleted_at IS NULL
        AND cm.created_at > COALESCE(cgr.last_read_at, '1970-01-01'::timestamptz)
    `;
    const markedCount = Number(unreadRows[0]?.cnt || 0);

    await sql`
      INSERT INTO chat_group_reads (group_id, user_id, last_read_at)
      VALUES (${access.group.id}, ${user.id}, now())
      ON CONFLICT (group_id, user_id)
      DO UPDATE SET last_read_at = now()
    `;

    await sql`
      UPDATE notifications
      SET read_at = now()
      WHERE user_id = ${user.id}
        AND read_at IS NULL
        AND kind IN ('chat_message', 'group_chat_message', 'group_broadcast')
        AND payload->>'groupId' = ${access.group.id}
    `;

    const unreadTotal = await getUnreadTotal(sql, user);

    if (hub) {
      hub.emitToUsers(access.participantIds, {
        type: 'chat:read',
        scope: 'group',
        readerId: user.id,
        peerId: null,
        groupId: access.group.id,
        teacherId: access.group.teacherId,
        studentId: null,
        readAt: readAtIso,
      });
      hub.emitToUsers([user.id], {
        type: 'chat:unread',
        unreadTotal,
      });
    }

    return { ok: true, markedCount, unreadTotal };
  }

  const pair = await resolveChatPair(sql, user, cleanPeerId);
  if (!pair.ok) {
    return { ok: false, status: pair.status, error: pair.error };
  }

  const updatedRows = await sql<{ id: string }>`
    UPDATE chat_messages
    SET read_at = now()
    WHERE group_id IS NULL
      AND teacher_id = ${pair.teacherId}
      AND student_id = ${pair.studentId}
      AND sender_id <> ${user.id}
      AND read_at IS NULL
      AND deleted_at IS NULL
    RETURNING id
  `;

  await sql`
    UPDATE notifications
    SET read_at = now()
    WHERE user_id = ${user.id}
      AND read_at IS NULL
      AND kind IN ('chat_message', 'group_chat_message', 'group_broadcast')
      AND payload->>'peerId' = ${pair.peer.id}
  `;

  const unreadTotal = await getUnreadTotal(sql, user);

  if (hub) {
    hub.emitToUsers([pair.teacherId, pair.studentId], {
      type: 'chat:read',
      scope: 'dm',
      readerId: user.id,
      peerId: pair.peer.id,
      groupId: null,
      teacherId: pair.teacherId,
      studentId: pair.studentId,
      readAt: readAtIso,
      messageIds: updatedRows.map((r) => String(r.id)),
    });
    hub.emitToUsers([user.id], {
      type: 'chat:unread',
      unreadTotal,
    });
  }

  return {
    ok: true,
    markedCount: updatedRows.length,
    unreadTotal,
  };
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
      SELECT id, deleted_at, context_ref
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
    const hasContext = locked[0].context_ref !== null && locked[0].context_ref !== undefined;
    if (attCount === 0 && !hasContext && trimmedBody.length < 1) {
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
        group_id,
        sender_id,
        body,
        reply_to_id,
        context_ref,
        mentions,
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
        group_id,
        sender_id,
        body,
        reply_to_id,
        context_ref,
        mentions,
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
      SET body = '', context_ref = NULL, mentions = '[]'::jsonb, deleted_at = now(), edited_at = NULL
      WHERE id = ${id}
        AND sender_id = ${senderId}
        AND deleted_at IS NULL
      RETURNING
        id,
        teacher_id,
        student_id,
        group_id,
        sender_id,
        body,
        reply_to_id,
        context_ref,
        mentions,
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
  | { ok: true; removed: boolean; reactions: ChatReactionSummary[]; reactionRows: DbRow[] }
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
    return { ok: true as const, removed: removed.length > 0, reactionRows };
  });

  if (!txResult.ok) return txResult;
  return {
    ok: true,
    removed: txResult.removed,
    reactions: aggregateReactions(txResult.reactionRows, userId).get(id) ?? [],
    reactionRows: txResult.reactionRows,
  };
}

export async function emitChatEditedToParticipants(
  sql: SqlClient,
  hub: ChatHub | null | undefined,
  {
    message,
    participantIds,
  }: {
    message: ChatMessage;
    participantIds: ReadonlyArray<string>;
  },
): Promise<void> {
  if (!hub || participantIds.length === 0) return;
  const scope = message.groupId ? 'group' : 'dm';
  const uniqueUsers = Array.from(new Set(participantIds));
  if (message.reactions.length === 0) {
    hub.emitToUsers(uniqueUsers, {
      type: 'chat:edited',
      scope,
      groupId: message.groupId,
      teacherId: message.teacherId,
      studentId: message.studentId,
      message,
    });
    return;
  }
  const reactionRows = await sql`
    SELECT message_id, user_id, reaction
    FROM chat_reactions
    WHERE message_id = ${message.id}
  `;
  for (const uid of uniqueUsers) {
    hub.emitToUsers([uid], {
      type: 'chat:edited',
      scope,
      groupId: message.groupId,
      teacherId: message.teacherId,
      studentId: message.studentId,
      message: {
        ...message,
        reactions: aggregateReactions(reactionRows, uid).get(message.id) ?? [],
      },
    });
  }
}

export function emitChatReactionToParticipants(
  hub: ChatHub | null | undefined,
  {
    messageId,
    groupId,
    teacherId,
    studentId,
    actorUserId,
    participantIds,
    reactionRows,
  }: {
    messageId: string;
    groupId: string | null;
    teacherId: string | null;
    studentId: string | null;
    actorUserId: string;
    participantIds: ReadonlyArray<string>;
    reactionRows: ReadonlyArray<DbRow>;
  },
): void {
  if (!hub) return;
  const scope = groupId ? 'group' : 'dm';
  const uniqueUsers = new Set(participantIds);
  for (const uid of uniqueUsers) {
    hub.emitToUsers([uid], {
      type: 'chat:reaction',
      scope,
      messageId,
      groupId,
      teacherId,
      studentId,
      actorUserId,
      reactions: aggregateReactions(reactionRows, uid).get(messageId) ?? [],
    });
  }
}
