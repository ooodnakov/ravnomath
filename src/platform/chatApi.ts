import { ApiError } from '../api';
import type { UserRole } from './studentTypes';

const GENERIC_ERROR = 'Не получилось выполнить запрос. Попробуйте ещё раз.';
const NETWORK_ERROR = 'Нет соединения с сервером. Проверьте интернет.';

export interface ChatThread {
  peerId: string;
  teacherId: string;
  studentId: string;
  peerName: string;
  peerRole: UserRole;
  peerGrade: string;
  lastMessageId: string | null;
  lastMessageBody: string | null;
  lastMessageSenderId: string | null;
  lastMessageAt: string | null;
  unreadCount: number;
}

export interface ChatPeer {
  id: string;
  fullName: string;
  role: UserRole;
  grade: string;
}

export interface ChatMessage {
  id: string;
  teacherId: string;
  studentId: string;
  senderId: string;
  senderName: string;
  senderRole: UserRole;
  body: string;
  readAt: string | null;
  createdAt: string;
}

export interface ChatThreadsResponse {
  threads: ChatThread[];
  unreadTotal: number;
}

export interface ChatUnreadResponse {
  unreadTotal: number;
}

export interface ChatMessagesResponse {
  peer: ChatPeer;
  teacherId: string;
  studentId: string;
  messages: ChatMessage[];
  hasMore: boolean;
}

export interface SendChatMessageResponse {
  ok: true;
  message: ChatMessage;
}

export interface MarkChatReadResponse {
  ok: true;
  markedCount: number;
  unreadTotal: number;
}

interface RequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  signal?: AbortSignal;
}

function errorMessage(data: unknown, status: number): string {
  if (data && typeof data === 'object' && 'error' in data) {
    const value = (data as { error?: unknown }).error;
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  if (status === 401) return 'Требуется вход в систему.';
  if (status === 403) return 'Нет доступа к этому диалогу.';
  if (status === 404) return 'Диалог не найден.';
  if (status >= 500) return 'Сервер не ответил. Попробуйте ещё раз через минуту.';
  return GENERIC_ERROR;
}

async function chatRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  let body: BodyInit | undefined;

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method ?? 'GET',
      credentials: 'same-origin',
      headers,
      body,
      signal: options.signal,
    });
  } catch (error: unknown) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    throw new ApiError(NETWORK_ERROR, 0);
  }

  const raw = await response.text();
  let data: unknown = null;
  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch {
      data = null;
    }
  }

  if (!response.ok) {
    throw new ApiError(
      data === null && response.status >= 500
        ? 'Сервер не ответил. Попробуйте ещё раз через минуту.'
        : errorMessage(data, response.status),
      response.status,
    );
  }

  if (data === null) {
    throw new ApiError('Сервер вернул неожиданный ответ.', response.status);
  }

  return data as T;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function asNumber(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function asUserRole(value: unknown): UserRole {
  if (value === 'admin' || value === 'teacher') return value;
  return 'student';
}

function normalizeThread(raw: unknown): ChatThread {
  const r = asRecord(raw);
  return {
    peerId: asString(r.peerId ?? r.peer_id),
    teacherId: asString(r.teacherId ?? r.teacher_id),
    studentId: asString(r.studentId ?? r.student_id),
    peerName: asString(r.peerName ?? r.peer_name, 'Пользователь'),
    peerRole: asUserRole(r.peerRole ?? r.peer_role),
    peerGrade: asString(r.peerGrade ?? r.peer_grade, ''),
    lastMessageId: asNullableString(r.lastMessageId ?? r.last_message_id),
    lastMessageBody: asNullableString(r.lastMessageBody ?? r.last_message_body),
    lastMessageSenderId: asNullableString(r.lastMessageSenderId ?? r.last_message_sender_id),
    lastMessageAt: asNullableString(r.lastMessageAt ?? r.last_message_at),
    unreadCount: Math.max(0, Math.floor(asNumber(r.unreadCount ?? r.unread_count, 0))),
  };
}

function normalizePeer(raw: unknown): ChatPeer {
  const r = asRecord(raw);
  return {
    id: asString(r.id),
    fullName: asString(r.fullName ?? r.full_name, 'Пользователь'),
    role: asUserRole(r.role),
    grade: asString(r.grade, ''),
  };
}

function normalizeMessage(raw: unknown): ChatMessage {
  const r = asRecord(raw);
  return {
    id: asString(r.id),
    teacherId: asString(r.teacherId ?? r.teacher_id),
    studentId: asString(r.studentId ?? r.student_id),
    senderId: asString(r.senderId ?? r.sender_id),
    senderName: asString(r.senderName ?? r.sender_name, ''),
    senderRole: asUserRole(r.senderRole ?? r.sender_role),
    body: asString(r.body),
    readAt: asNullableString(r.readAt ?? r.read_at),
    createdAt: asString(r.createdAt ?? r.created_at),
  };
}

export async function fetchChatThreads(signal?: AbortSignal): Promise<ChatThreadsResponse> {
  const data = await chatRequest<{ threads?: unknown[]; unreadTotal?: unknown }>(
    '/api/chat/threads',
    { signal },
  );
  const rawThreads = Array.isArray(data.threads) ? data.threads : [];
  return {
    threads: rawThreads.map(normalizeThread),
    unreadTotal: Math.max(0, Math.floor(asNumber(data.unreadTotal, 0))),
  };
}

export async function fetchChatUnread(signal?: AbortSignal): Promise<ChatUnreadResponse> {
  const data = await chatRequest<{ unreadTotal?: unknown }>('/api/chat/unread', { signal });
  return {
    unreadTotal: Math.max(0, Math.floor(asNumber(data.unreadTotal, 0))),
  };
}

export async function fetchChatMessages(
  params: { peerId: string; before?: string; limit?: number },
  signal?: AbortSignal,
): Promise<ChatMessagesResponse> {
  const search = new URLSearchParams();
  search.set('peerId', params.peerId);
  if (params.before) search.set('before', params.before);
  if (params.limit !== undefined) search.set('limit', String(params.limit));

  const data = await chatRequest<{
    peer?: unknown;
    teacherId?: unknown;
    studentId?: unknown;
    messages?: unknown[];
    hasMore?: unknown;
  }>(`/api/chat/messages?${search.toString()}`, { signal });

  const rawMessages = Array.isArray(data.messages) ? data.messages : [];
  return {
    peer: normalizePeer(data.peer),
    teacherId: asString(data.teacherId),
    studentId: asString(data.studentId),
    messages: rawMessages.map(normalizeMessage),
    hasMore: Boolean(data.hasMore),
  };
}

export async function sendChatMessage(
  peerId: string,
  body: string,
): Promise<SendChatMessageResponse> {
  const data = await chatRequest<{ ok?: unknown; message?: unknown }>('/api/chat/messages', {
    method: 'POST',
    body: { peerId, body },
  });
  return {
    ok: true,
    message: normalizeMessage(data.message),
  };
}

export async function markChatRead(peerId: string): Promise<MarkChatReadResponse> {
  const data = await chatRequest<{
    ok?: unknown;
    markedCount?: unknown;
    unreadTotal?: unknown;
  }>('/api/chat/read', {
    method: 'POST',
    body: { peerId },
  });
  return {
    ok: true,
    markedCount: Math.max(0, Math.floor(asNumber(data.markedCount, 0))),
    unreadTotal: Math.max(0, Math.floor(asNumber(data.unreadTotal, 0))),
  };
}
