import { asNullableString, asNumber, asRecord, asString } from '../../http';
import { normalizeMessage, normalizeReactions } from '../chatApi';
import type { ChatMessage, ChatReactionSummary } from '../chatApi';
import type { ChatScope } from './chatFormat';

export type ChatWsEvent =
  | { type: 'chat:message'; message: ChatMessage }
  | { type: 'chat:edited'; message: ChatMessage }
  | { type: 'chat:deleted'; message: ChatMessage }
  | {
      type: 'chat:reaction';
      messageId: string;
      reactions: ChatReactionSummary[];
      groupId: string | null;
      peerId: string | null;
    }
  | {
      type: 'chat:read';
      scope: ChatScope;
      id: string;
      readerId: string;
      readAt: string;
      unreadTotal: number | null;
    }
  | {
      type: 'chat:typing';
      scope: ChatScope;
      id: string;
      userId: string;
      fullName: string;
    }
  | {
      type: 'chat:unread';
      unreadTotal: number;
    };

export function parseChatWsEvent(raw: unknown): ChatWsEvent | null {
  const r = asRecord(raw);
  const type = asString(r.type);
  const payload = r.payload && typeof r.payload === 'object' ? asRecord(r.payload) : r;

  switch (type) {
    case 'chat:message':
    case 'chat:edited':
    case 'chat:deleted': {
      const msgRaw = payload.message ?? r.message ?? payload;
      const message = normalizeMessage(msgRaw);
      if (!message.id) return null;
      return { type, message };
    }
    case 'chat:reaction': {
      const messageId = asString(payload.messageId ?? payload.message_id ?? r.messageId);
      if (!messageId) return null;
      return {
        type: 'chat:reaction',
        messageId,
        reactions: normalizeReactions(payload.reactions ?? r.reactions),
        groupId: asNullableString(payload.groupId ?? payload.group_id ?? r.groupId),
        peerId: asNullableString(payload.peerId ?? payload.peer_id ?? r.peerId),
      };
    }
    case 'chat:read': {
      const rawScope = asString(payload.scope ?? r.scope);
      const groupId = asNullableString(payload.groupId ?? payload.group_id ?? r.groupId);
      const scope: ChatScope = rawScope === 'group' || groupId ? 'group' : 'dm';
      const id = asString(
        groupId ??
          payload.id ??
          payload.peerId ??
          payload.peer_id ??
          r.id ??
          r.peerId,
      );
      const readerId = asString(
        payload.readerId ?? payload.reader_id ?? payload.userId ?? r.readerId,
      );
      const readAt = asString(
        payload.readAt ?? payload.read_at ?? r.readAt,
        new Date().toISOString(),
      );
      const unreadRaw = payload.unreadTotal ?? payload.unread_total ?? r.unreadTotal;
      const unreadTotal =
        unreadRaw !== undefined && unreadRaw !== null
          ? Math.max(0, Math.floor(asNumber(unreadRaw, 0)))
          : null;
      return { type: 'chat:read', scope, id, readerId, readAt, unreadTotal };
    }
    case 'chat:typing': {
      const rawScope = asString(payload.scope ?? r.scope);
      const groupId = asNullableString(payload.groupId ?? payload.group_id ?? r.groupId);
      const scope: ChatScope = rawScope === 'group' || groupId ? 'group' : 'dm';
      const id = asString(
        groupId ??
          payload.id ??
          payload.peerId ??
          payload.peer_id ??
          r.id ??
          r.peerId,
      );
      const userId = asString(payload.userId ?? payload.user_id ?? r.userId);
      const fullName = asString(
        payload.fullName ?? payload.full_name ?? payload.userName ?? r.fullName,
        'Собеседник',
      );
      if (!userId) return null;
      return { type: 'chat:typing', scope, id, userId, fullName };
    }
    case 'chat:unread': {
      const unreadTotal = Math.max(
        0,
        Math.floor(asNumber(payload.unreadTotal ?? payload.unread_total ?? r.unreadTotal, 0)),
      );
      return { type: 'chat:unread', unreadTotal };
    }
    default:
      return null;
  }
}
