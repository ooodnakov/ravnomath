import { randomUUID } from 'node:crypto';
import type { AppLogger, AuthRole, AuthUser, SqlClient } from '../../types.ts';
import { resolveUserFromCookieHeader } from '../auth.ts';

export type ChatConversationScope = 'dm' | 'group';

export interface ChatSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface ChatWsUser {
  id: string;
  fullName: string;
  role: AuthRole;
}

export interface ChatFocusState {
  scope: ChatConversationScope;
  id: string;
}

export interface ChatConnectionMeta {
  clientId: string;
  user: ChatWsUser;
}

interface ActiveChatConnection {
  clientId: string;
  user: ChatWsUser;
  socket: ChatSocket;
  focus: ChatFocusState | null;
}

export interface ChatHub {
  join(user: ChatWsUser, socket: ChatSocket): ChatConnectionMeta;
  handleMessage(meta: ChatConnectionMeta, raw: string | Uint8Array): void;
  leave(meta: ChatConnectionMeta): void;
  isUserViewingConversation(userId: string, scope: ChatConversationScope, id: string): boolean;
  emitToUsers(userIds: ReadonlyArray<string>, event: Record<string, unknown>): void;
  getConnectedUserCount(): number;
  closeAll(): Promise<void>;
}

export interface CreateChatHubOptions {
  sql?: SqlClient | null;
  logger?: AppLogger | null;
  typingThrottleMs?: number;
}

const MAX_CHAT_WS_PAYLOAD_BYTES = 16 * 1024;
const MAX_ID_LENGTH = 128;

const chatHubBySql = new WeakMap<SqlClient, ChatHub>();

export function setChatHubForSql(sql: SqlClient | null | undefined, hub: ChatHub): void {
  if (sql && typeof sql === 'function') {
    chatHubBySql.set(sql, hub);
  }
}

export function getChatHubForSql(sql: SqlClient | null | undefined): ChatHub | null {
  if (!sql || typeof sql !== 'function') return null;
  return chatHubBySql.get(sql) ?? null;
}

export function matchChatWsPath(pathname: string): boolean {
  return pathname === '/api/chat/ws';
}

export async function authorizeChatWsRequest(
  sql: SqlClient,
  cookieHeader: string | null | undefined,
): Promise<
  | { ok: false; status: 401; error: string }
  | { ok: true; user: AuthUser }
> {
  const user = await resolveUserFromCookieHeader(sql, cookieHeader);
  if (!user) {
    return { ok: false, status: 401, error: 'Требуется вход в систему' };
  }
  return { ok: true, user };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseScope(raw: unknown): ChatConversationScope | null {
  if (raw === 'dm' || raw === 'group') return raw;
  return null;
}

function parseTargetId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_ID_LENGTH) return null;
  return trimmed;
}

function safeSend(socket: ChatSocket, payload: Record<string, unknown>): void {
  try {
    socket.send(JSON.stringify(payload));
  } catch {
    // Socket may already be closing; leave() will clean up.
  }
}

async function resolveTypingRecipients(
  sql: SqlClient,
  user: ChatWsUser,
  scope: ChatConversationScope,
  targetId: string,
): Promise<string[]> {
  if (scope === 'dm') {
    if (targetId === user.id) return [];
    const peerRows = await sql<{ id: string; role: AuthRole; active: boolean }>`
      SELECT id, role, active
      FROM users
      WHERE id = ${targetId}
      LIMIT 1
    `;
    if (!peerRows.length) return [];
    const peer = peerRows[0];
    const peerActive = peer.active !== false;

    if (user.role === 'student') {
      if (peer.role !== 'teacher' && peer.role !== 'admin') return [];
      const link = await sql`
        SELECT 1 FROM teacher_students
        WHERE teacher_id = ${peer.id} AND student_id = ${user.id}
        LIMIT 1
      `;
      if (link.length > 0) return [peer.id];
      if (peer.role === 'admin' && peerActive) {
        const existing = await sql`
          SELECT 1 FROM chat_messages
          WHERE teacher_id = ${peer.id} AND student_id = ${user.id} AND group_id IS NULL
          LIMIT 1
        `;
        if (existing.length > 0) return [peer.id];
      }
      return [];
    }

    if (user.role === 'teacher') {
      if (peer.role !== 'student') return [];
      const link = await sql`
        SELECT 1 FROM teacher_students
        WHERE teacher_id = ${user.id} AND student_id = ${peer.id}
        LIMIT 1
      `;
      return link.length > 0 ? [peer.id] : [];
    }

    if (user.role === 'admin') {
      if (peer.role !== 'student') return [];
      if (peerActive) return [peer.id];
      const link = await sql`
        SELECT 1 FROM teacher_students
        WHERE teacher_id = ${user.id} AND student_id = ${peer.id}
        LIMIT 1
      `;
      return link.length > 0 ? [peer.id] : [];
    }
    return [];
  }

  // Group scope
  const groupRows = await sql<{ id: string; teacher_id: string }>`
    SELECT id, teacher_id
    FROM student_groups
    WHERE id = ${targetId}
    LIMIT 1
  `;
  if (!groupRows.length) return [];
  const teacherId = String(groupRows[0].teacher_id);

  if (user.role === 'teacher' && teacherId !== user.id) {
    return [];
  }
  if (user.role === 'student') {
    const memberCheck = await sql`
      SELECT 1 FROM student_group_members
      WHERE group_id = ${targetId} AND student_id = ${user.id}
      LIMIT 1
    `;
    if (!memberCheck.length) return [];
  } else if (user.role !== 'teacher' && user.role !== 'admin') {
    return [];
  }

  const memberRows = await sql<{ student_id: string }>`
    SELECT student_id
    FROM student_group_members
    WHERE group_id = ${targetId}
  `;
  const recipients = new Set<string>();
  if (teacherId !== user.id) recipients.add(teacherId);
  for (const row of memberRows) {
    const sid = String(row.student_id);
    if (sid !== user.id) recipients.add(sid);
  }
  return Array.from(recipients);
}

export function createChatHub({
  sql = null,
  logger = null,
  typingThrottleMs = 1500,
}: CreateChatHubOptions = {}): ChatHub {
  const byClientId = new Map<string, ActiveChatConnection>();
  const byUserId = new Map<string, Set<ActiveChatConnection>>();
  const lastTypingAt = new Map<string, number>();

  function join(user: ChatWsUser, socket: ChatSocket): ChatConnectionMeta {
    const clientId = randomUUID();
    const conn: ActiveChatConnection = {
      clientId,
      user: {
        id: user.id,
        fullName: user.fullName || '',
        role: user.role,
      },
      socket,
      focus: null,
    };

    byClientId.set(clientId, conn);
    let userSet = byUserId.get(user.id);
    if (!userSet) {
      userSet = new Set();
      byUserId.set(user.id, userSet);
    }
    userSet.add(conn);

    safeSend(socket, {
      type: 'chat:ready',
      clientId,
      userId: user.id,
    });

    return { clientId, user: conn.user };
  }

  function leave(meta: ChatConnectionMeta): void {
    const conn = byClientId.get(meta.clientId);
    if (!conn) return;
    byClientId.delete(meta.clientId);
    const userSet = byUserId.get(conn.user.id);
    if (userSet) {
      userSet.delete(conn);
      if (userSet.size === 0) {
        byUserId.delete(conn.user.id);
      }
    }
  }

  function isUserViewingConversation(
    userId: string,
    scope: ChatConversationScope,
    id: string,
  ): boolean {
    const cleanId = typeof id === 'string' ? id.trim() : '';
    if (!userId || !cleanId) return false;
    const userSet = byUserId.get(userId);
    if (!userSet || userSet.size === 0) return false;
    for (const conn of userSet) {
      if (conn.focus && conn.focus.scope === scope && conn.focus.id === cleanId) {
        return true;
      }
    }
    return false;
  }

  function emitToUsers(userIds: ReadonlyArray<string>, event: Record<string, unknown>): void {
    if (!userIds.length) return;
    const uniqueUsers = new Set<string>();
    for (const id of userIds) {
      if (id) uniqueUsers.add(id);
    }
    if (uniqueUsers.size === 0) return;

    const encoded = JSON.stringify(event);
    for (const userId of uniqueUsers) {
      const userSet = byUserId.get(userId);
      if (!userSet) continue;
      for (const conn of userSet) {
        try {
          conn.socket.send(encoded);
        } catch {
          // Broken sockets will be cleaned up on close.
        }
      }
    }
  }

  function handleMessage(meta: ChatConnectionMeta, raw: string | Uint8Array): void {
    const conn = byClientId.get(meta.clientId);
    if (!conn) return;

    const text = typeof raw === 'string' ? raw : new TextDecoder().decode(raw);
    if (Buffer.byteLength(text, 'utf8') > MAX_CHAT_WS_PAYLOAD_BYTES) {
      return;
    }

    let msg: unknown;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (!isPlainRecord(msg) || typeof msg.type !== 'string') return;

    if (msg.type === 'ping') {
      safeSend(conn.socket, { type: 'pong', ts: Date.now() });
      return;
    }

    if (msg.type === 'blur') {
      conn.focus = null;
      return;
    }

    if (msg.type === 'focus') {
      const scope = parseScope(msg.scope);
      const id = parseTargetId(msg.id);
      if (!scope || !id) {
        conn.focus = null;
        return;
      }
      conn.focus = { scope, id };
      return;
    }

    if (msg.type === 'typing') {
      const scope = parseScope(msg.scope);
      const id = parseTargetId(msg.id);
      if (!scope || !id) return;

      const throttleKey = `${conn.user.id}:${scope}:${id}`;
      const now = Date.now();
      const prev = lastTypingAt.get(throttleKey) ?? 0;
      if (now - prev < typingThrottleMs) return;
      lastTypingAt.set(throttleKey, now);
      if (lastTypingAt.size > 2000) {
        for (const [key, ts] of lastTypingAt) {
          if (now - ts > typingThrottleMs * 4) lastTypingAt.delete(key);
        }
      }

      const emitTyping = (recipients: string[]): void => {
        if (!recipients.length) return;
        emitToUsers(recipients, {
          type: 'chat:typing',
          scope,
          conversationId: scope === 'group' ? id : conn.user.id,
          peerId: scope === 'dm' ? conn.user.id : null,
          groupId: scope === 'group' ? id : null,
          userId: conn.user.id,
          fullName: conn.user.fullName,
        });
      };

      if (!sql) {
        if (scope === 'dm' && id !== conn.user.id) {
          emitTyping([id]);
        }
        return;
      }

      void resolveTypingRecipients(sql, conn.user, scope, id)
        .then(emitTyping)
        .catch((error: unknown) => {
          logger?.warn?.('chat_ws_typing_failed', {
            error: error instanceof Error ? error.message : String(error),
          });
        });
    }
  }

  function getConnectedUserCount(): number {
    return byUserId.size;
  }

  async function closeAll(): Promise<void> {
    for (const conn of byClientId.values()) {
      try {
        conn.socket.close(1001, 'server_shutdown');
      } catch {
        // Ignore close errors.
      }
    }
    byClientId.clear();
    byUserId.clear();
    lastTypingAt.clear();
  }

  return {
    join,
    handleMessage,
    leave,
    isUserViewingConversation,
    emitToUsers,
    getConnectedUserCount,
    closeAll,
  };
}
