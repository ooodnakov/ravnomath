import { randomBytes } from 'node:crypto';
import type { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { toIso, toIsoOrNull } from '../../shared/contracts/common.ts';
import { readJsonBody } from '../shared/http.ts';
import { extractClientIp, rateLimit } from '../shared/rate-limit.ts';
import type { AppDeps, AppEnv, AuthRole, AuthUser, DbRow, SqlClient } from '../types.ts';
import { createNotification } from './notifications.ts';

const FORBIDDEN_ERROR = 'Нет доступа к этому диалогу';
const PEER_NOT_FOUND_ERROR = 'Собеседник не найден';
const DEFAULT_LIMIT = 50;
const MIN_LIMIT = 1;
const MAX_LIMIT = 100;
const MAX_BODY_LENGTH = 4000;
const MAX_NOTIFICATION_BODY_LENGTH = 140;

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
  unreadCount: number;
}

export interface ChatMessage {
  id: string;
  teacherId: string;
  studentId: string;
  senderId: string;
  senderName: string;
  senderRole: AuthRole;
  body: string;
  readAt: string | null;
  createdAt: string;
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
function generateMessageId(): string {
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

function parseIsoTimestamp(raw: string | undefined): string | null {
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

function buildNotificationBody(senderName: string, body: string): string {
  const cleanName = senderName.trim();
  const singleLine = body.replace(/\s+/g, ' ').trim();
  const combined = cleanName ? `${cleanName}: ${singleLine}` : singleLine;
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
    unreadCount: Number(row.unread_count || 0),
  };
}

function formatMessage(row: DbRow): ChatMessage {
  return {
    id: String(row.id),
    teacherId: String(row.teacher_id),
    studentId: String(row.student_id),
    senderId: String(row.sender_id),
    senderName: String(row.sender_name ?? ''),
    senderRole: row.sender_role as AuthRole,
    body: String(row.body ?? ''),
    readAt: toIsoOrNull(row.read_at),
    createdAt: toIso(row.created_at),
  };
}

async function resolveChatPair(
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

async function getUnreadTotal(sql: SqlClient, user: AuthUser): Promise<number> {
  if (user.role === 'student') {
    const rows = await sql`
      SELECT COUNT(*)::int AS cnt
      FROM chat_messages cm
      JOIN users peer ON peer.id = cm.teacher_id
      WHERE cm.student_id = ${user.id}
        AND cm.sender_id <> ${user.id}
        AND cm.read_at IS NULL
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

async function listThreads(sql: SqlClient, user: AuthUser): Promise<ChatThread[]> {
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
        COALESCE(uc.unread_count, 0)::int AS unread_count
      FROM users u
      LEFT JOIN LATERAL (
        SELECT cm.id, cm.body, cm.sender_id, cm.created_at
        FROM chat_messages cm
        WHERE cm.teacher_id = u.id AND cm.student_id = ${user.id}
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
        COALESCE(uc.unread_count, 0)::int AS unread_count
      FROM teacher_students ts
      JOIN users u ON u.id = ts.student_id
      LEFT JOIN LATERAL (
        SELECT cm.id, cm.body, cm.sender_id, cm.created_at
        FROM chat_messages cm
        WHERE cm.teacher_id = ${user.id} AND cm.student_id = u.id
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
        COALESCE(uc.unread_count, 0)::int AS unread_count
      FROM users u
      LEFT JOIN LATERAL (
        SELECT cm.id, cm.body, cm.sender_id, cm.created_at
        FROM chat_messages cm
        WHERE cm.teacher_id = ${user.id} AND cm.student_id = u.id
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

export function registerChatRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { sql, auth, jobs, mailer, appUrl, logger } = deps;
  const { requireUser } = auth;

  const sendMessageLimiter = rateLimit({
    windowMs: 60_000,
    max: 60,
    keyGenerator: (c) => `chat-send:${c.get('user')?.id || extractClientIp(c)}`,
    message: 'Слишком много сообщений. Подождите немного.',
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
    const beforeIso = parseIsoTimestamp(c.req.query('before'));
    const fetchLimit = limit + 1;

    const rows = beforeIso
      ? await sql`
          SELECT
            cm.id,
            cm.teacher_id,
            cm.student_id,
            cm.sender_id,
            u.full_name AS sender_name,
            u.role AS sender_role,
            cm.body,
            cm.read_at,
            cm.created_at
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
            cm.id,
            cm.teacher_id,
            cm.student_id,
            cm.sender_id,
            u.full_name AS sender_name,
            u.role AS sender_role,
            cm.body,
            cm.read_at,
            cm.created_at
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

    return c.json(
      {
        peer: pair.peer,
        teacherId: pair.teacherId,
        studentId: pair.studentId,
        messages: pageRows.map(formatMessage),
        hasMore,
      },
      200,
    );
  });

  // POST /api/chat/messages
  app.post('/api/chat/messages', requireUser, sendMessageLimiter, async (c) => {
    const user = c.get('user')!;
    const rawBody = await readJsonBody(c);
    if (!rawBody) {
      return c.json({ error: 'Некорректные данные' }, 400);
    }

    const peerId = typeof rawBody.peerId === 'string' ? rawBody.peerId.trim() : '';
    if (!peerId) {
      return c.json({ error: 'Укажите собеседника' }, 400);
    }

    const trimmedBody = typeof rawBody.body === 'string' ? rawBody.body.trim() : '';
    if (trimmedBody.length < 1 || trimmedBody.length > MAX_BODY_LENGTH) {
      return c.json({ error: 'Текст сообщения должен содержать от 1 до 4000 символов' }, 400);
    }

    const pair = await resolveChatPair(sql, user, peerId);
    if (!pair.ok) {
      return c.json({ error: pair.error }, pair.status);
    }

    const id = generateMessageId();
    const inserted = await sql`
      INSERT INTO chat_messages (id, teacher_id, student_id, sender_id, body)
      VALUES (${id}, ${pair.teacherId}, ${pair.studentId}, ${user.id}, ${trimmedBody})
      RETURNING id, teacher_id, student_id, sender_id, body, read_at, created_at
    `;

    const row = inserted[0];
    const message: ChatMessage = {
      id: String(row.id),
      teacherId: String(row.teacher_id),
      studentId: String(row.student_id),
      senderId: String(row.sender_id),
      senderName: String(user.full_name ?? ''),
      senderRole: user.role,
      body: String(row.body),
      readAt: toIsoOrNull(row.read_at),
      createdAt: toIso(row.created_at),
    };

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
      body: buildNotificationBody(user.full_name, trimmedBody),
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

  // POST /api/chat/read
  app.post('/api/chat/read', requireUser, async (c) => {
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
