import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { toIso, toIsoOrNull } from '../../shared/contracts/common.ts';
import { deleteStorageKeys, readJsonBody, runInTx } from '../shared/http.ts';
import { extractClientIp, rateLimit } from '../shared/rate-limit.ts';
import type { AppDeps, AppEnv, AuthRole, AuthUser, DbRow, SqlClient } from '../types.ts';
import { detectAllowedMedia, MAX_UPLOAD_BYTES, verifyMediaSignature, type UploadedFileLike } from './media.ts';
import { createNotification } from './notifications.ts';

const FORBIDDEN_ERROR = 'Нет доступа к этому диалогу';
const PEER_NOT_FOUND_ERROR = 'Собеседник не найден';
const MESSAGE_NOT_FOUND_ERROR = 'Сообщение не найдено';
const DEFAULT_LIMIT = 50;
const MIN_LIMIT = 1;
const MAX_LIMIT = 100;
const MAX_BODY_LENGTH = 4000;
const MAX_NOTIFICATION_BODY_LENGTH = 140;
const MAX_ATTACHMENTS_PER_MESSAGE = 6;
export const MAX_CHAT_TOTAL_UPLOAD_BYTES = 20 * 1024 * 1024;

export const CHAT_REACTION_KEYS = [
  'like',
  'check',
  'heart',
  'lightbulb',
  'question',
  'star',
] as const;

export type ChatReactionKey = (typeof CHAT_REACTION_KEYS)[number];
const CHAT_REACTION_SET = new Set<string>(CHAT_REACTION_KEYS);

const ISO_TS_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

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

type PairResolution =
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

let lastUuidMs = 0;
let lastUuidSeq = 0;

/**
 * Generates a lexicographically sortable RFC 9562 UUIDv7 so messages created
 * within the same millisecond break ties deterministically in chronological order.
 */
export function generateMessageId(): string {
  const nowMs = Date.now();
  if (nowMs > lastUuidMs) {
    lastUuidMs = nowMs;
    lastUuidSeq = 0;
  } else {
    lastUuidSeq = (lastUuidSeq + 1) & 0x0fff;
    if (lastUuidSeq === 0) {
      lastUuidMs += 1;
    }
  }

  const bytes = randomBytes(16);
  const ms = BigInt(lastUuidMs);
  bytes[0] = Number((ms >> 40n) & 0xffn);
  bytes[1] = Number((ms >> 32n) & 0xffn);
  bytes[2] = Number((ms >> 24n) & 0xffn);
  bytes[3] = Number((ms >> 16n) & 0xffn);
  bytes[4] = Number((ms >> 8n) & 0xffn);
  bytes[5] = Number(ms & 0xffn);
  bytes[6] = 0x70 | ((lastUuidSeq >> 8) & 0x0f);
  bytes[7] = lastUuidSeq & 0xff;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function parseLimit(raw: string | undefined): number {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return DEFAULT_LIMIT;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(MIN_LIMIT, parsed));
}

export function parseIsoTimestamp(raw: string | undefined): string | null {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return null;
  const match = ISO_TS_RE.exec(trimmed);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  const checkDate = new Date(Date.UTC(year, month - 1, day));
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() + 1 !== month ||
    checkDate.getUTCDate() !== day
  ) {
    return null;
  }

  if (match[4] !== undefined) {
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = match[6] !== undefined ? Number(match[6]) : 0;
    if (hour > 23 || minute > 59 || second > 59) return null;
  }

  if (match[8] && match[8] !== 'Z') {
    const tzDigits = match[8].slice(1).replace(':', '');
    const tzHour = Number(tzDigits.slice(0, 2));
    const tzMin = Number(tzDigits.slice(2, 4));
    if (tzHour > 14 || tzMin > 59) return null;
  }

  if (!Number.isFinite(Date.parse(trimmed))) return null;
  return trimmed;
}

export interface ChatPaginationCursor {
  createdAt: string;
  id: string | null;
}

/**
 * Encodes a `(createdAt, id)` keyset cursor for `GET /api/chat/messages?before=...`.
 */
export function encodeChatCursor(createdAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ createdAt, id }), 'utf8').toString('base64url');
}

/**
 * Parses either a composite keyset cursor (base64url JSON or `<iso>|<id>` or
 * ISO timestamp + `beforeId`) or a legacy timestamp-only ISO string.
 */
export function parseChatCursor(
  rawBefore: string | undefined,
  rawBeforeId?: string | undefined,
): ChatPaginationCursor | null {
  const trimmed = typeof rawBefore === 'string' ? rawBefore.trim() : '';
  if (!trimmed) return null;

  const trimmedId = typeof rawBeforeId === 'string' ? rawBeforeId.trim() : '';
  const directIso = parseIsoTimestamp(trimmed);
  if (directIso) {
    return { createdAt: directIso, id: trimmedId || null };
  }

  const pipeIdx = trimmed.indexOf('|');
  if (pipeIdx > 0) {
    const leftIso = parseIsoTimestamp(trimmed.slice(0, pipeIdx));
    const rightId = trimmed.slice(pipeIdx + 1).trim();
    if (leftIso && rightId) {
      return { createdAt: leftIso, id: rightId };
    }
    return null;
  }

  if (!/^[A-Za-z0-9_-]+$/.test(trimmed)) return null;
  try {
    const decoded = Buffer.from(trimmed, 'base64url').toString('utf8');
    const parsed = JSON.parse(decoded) as { createdAt?: unknown; id?: unknown };
    if (!parsed || typeof parsed !== 'object') return null;
    const createdAt = typeof parsed.createdAt === 'string' ? parseIsoTimestamp(parsed.createdAt) : null;
    const id = typeof parsed.id === 'string' ? parsed.id.trim() : '';
    if (!createdAt || !id) return null;
    return { createdAt, id };
  } catch {
    return null;
  }
}

function isUploadedFile(value: unknown): value is UploadedFileLike {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    typeof (value as UploadedFileLike).arrayBuffer === 'function'
  );
}

async function readFileBounded(
  file: UploadedFileLike,
  maxBytes: number,
): Promise<{ tooLarge: true; buffer?: undefined } | { tooLarge?: undefined; buffer: Buffer }> {
  if (typeof file.stream === 'function') {
    const reader = file.stream().getReader();
    const chunks: Buffer[] = [];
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
  const buffer = Buffer.from(await file.arrayBuffer());
  if (buffer.length > maxBytes) return { tooLarge: true };
  return { buffer };
}

function sanitizeChatFilename(rawName: unknown, ext: string): string {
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

function describeAttachmentsSummary(attachments: ReadonlyArray<{ mimeType: string }>): string {
  if (attachments.length === 0) return '';
  const allImages = attachments.every((a) => a.mimeType.startsWith('image/'));
  if (allImages) {
    return attachments.length === 1 ? 'Фото' : `Фото (${attachments.length})`;
  }
  return attachments.length === 1 ? 'Файл' : `Файлы (${attachments.length})`;
}

function buildNotificationBody(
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
            WHERE cm.teacher_id = ${pair.teacherId}
              AND cm.student_id = ${pair.studentId}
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
            WHERE cm.teacher_id = ${pair.teacherId}
              AND cm.student_id = ${pair.studentId}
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
          WHERE cm.teacher_id = ${pair.teacherId}
            AND cm.student_id = ${pair.studentId}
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

    const messages = await hydrateMessages(sql, pageRows, user.id);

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

    interface PreparedAttachment {
      id: string;
      storageKey: string;
      originalName: string;
      mimeType: string;
      sizeBytes: number;
      sortOrder: number;
    }

    let declaredTotalBytes = 0;
    for (const file of uploadedFiles) {
      if (typeof file.size === 'number') {
        if (file.size > MAX_UPLOAD_BYTES) {
          return c.json({ error: 'Размер файла не должен превышать 15 МБ' }, 413);
        }
        declaredTotalBytes += file.size;
        if (declaredTotalBytes > MAX_CHAT_TOTAL_UPLOAD_BYTES) {
          return c.json({ error: 'Общий размер вложений не должен превышать 20 МБ' }, 413);
        }
      }
    }

    const preparedFiles: PreparedAttachment[] = [];
    const uploadedKeys: string[] = [];
    const safePairSeg = `${pair.teacherId}_${pair.studentId}`.replace(/[^a-zA-Z0-9_-]/g, '_');
    let totalAttachmentBytes = 0;

    try {
      for (let i = 0; i < uploadedFiles.length; i += 1) {
        const file = uploadedFiles[i];
        const remainingBudget = MAX_CHAT_TOTAL_UPLOAD_BYTES - totalAttachmentBytes;
        if (remainingBudget <= 0) {
          await deleteStorageKeys(storage, uploadedKeys);
          return c.json({ error: 'Общий размер вложений не должен превышать 20 МБ' }, 413);
        }
        const perFileCap = Math.min(MAX_UPLOAD_BYTES, remainingBudget);
        const read = await readFileBounded(file, perFileCap);
        if (read.tooLarge) {
          await deleteStorageKeys(storage, uploadedKeys);
          const hitTotalLimit = remainingBudget < MAX_UPLOAD_BYTES;
          return c.json(
            {
              error: hitTotalLimit
                ? 'Общий размер вложений не должен превышать 20 МБ'
                : 'Размер файла не должен превышать 15 МБ',
            },
            413,
          );
        }
        const buffer = read.buffer;
        if (buffer.length === 0) {
          await deleteStorageKeys(storage, uploadedKeys);
          return c.json({ error: 'Файл пустой' }, 400);
        }
        totalAttachmentBytes += buffer.length;
        const detected = detectAllowedMedia(buffer);
        if (!detected) {
          await deleteStorageKeys(storage, uploadedKeys);
          return c.json({ error: 'Допускаются только файлы JPEG, PNG, WebP или PDF' }, 400);
        }
        const attId = randomUUID();
        const storageKey = `chat/${safePairSeg}/${attId}.${detected.ext}`;
        await storage.put(storageKey, buffer, { contentType: detected.mimeType });
        uploadedKeys.push(storageKey);
        preparedFiles.push({
          id: attId,
          storageKey,
          originalName: sanitizeChatFilename(file.name, detected.ext),
          mimeType: detected.mimeType,
          sizeBytes: buffer.length,
          sortOrder: i,
        });
      }
    } catch (err) {
      await deleteStorageKeys(storage, uploadedKeys);
      throw err;
    }

    const id = generateMessageId();
    let insertedRows: DbRow[];
    try {
      insertedRows = await runInTx(sql, async (txSql) => {
        const rows = await txSql`
          INSERT INTO chat_messages (id, teacher_id, student_id, sender_id, body, reply_to_id)
          VALUES (${id}, ${pair.teacherId}, ${pair.studentId}, ${user.id}, ${trimmedBody}, ${replyToId})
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

        for (const file of preparedFiles) {
          await txSql`
            INSERT INTO chat_attachments (
              id, message_id, uploader_id, storage_key, original_name, mime_type, size_bytes, sort_order
            )
            VALUES (
              ${file.id},
              ${id},
              ${user.id},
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
    } catch (err) {
      await deleteStorageKeys(storage, uploadedKeys);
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
      body: buildNotificationBody(user.full_name, trimmedBody, preparedFiles),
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

    const txResult = await runInTx(sql, async (txSql) => {
      const locked = await txSql`
        SELECT id, deleted_at
        FROM chat_messages
        WHERE id = ${id} AND sender_id = ${user.id}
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
          AND sender_id = ${user.id}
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

    const txResult = await runInTx(sql, async (txSql) => {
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
        WHERE id = ${id} AND sender_id = ${user.id}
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
          AND sender_id = ${user.id}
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

      const reactionRows = await txSql`
        SELECT message_id, user_id, reaction
        FROM chat_reactions
        WHERE message_id = ${id}
      `;
      return { ok: true as const, reactionRows };
    });

    if (!txResult.ok) {
      return c.json({ error: txResult.error }, txResult.status);
    }

    const reactions = aggregateReactions(txResult.reactionRows, user.id).get(id) ?? [];

    return c.json({ ok: true as const, messageId: id, reactions }, 200);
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
