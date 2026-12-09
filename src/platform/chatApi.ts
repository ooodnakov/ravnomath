import { ApiError } from '../api';
import type { UserRole } from './studentTypes';

const GENERIC_ERROR = 'Не получилось выполнить запрос. Попробуйте ещё раз.';
const NETWORK_ERROR = 'Нет соединения с сервером. Проверьте интернет.';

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
  lastMessageAttachmentCount: number;
  unreadCount: number;
}

export interface ChatPeer {
  id: string;
  fullName: string;
  role: UserRole;
  grade: string;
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
  senderRole: UserRole;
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

export interface ChatMessageMutationResponse {
  ok: true;
  message: ChatMessage;
}

export interface ToggleChatReactionResponse {
  ok: true;
  messageId: string;
  reactions: ChatReactionSummary[];
}

export interface MarkChatReadResponse {
  ok: true;
  markedCount: number;
  unreadTotal: number;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  formData?: FormData;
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
  if (status === 413) return 'Размер файла превышает 15 МБ.';
  if (status >= 500) return 'Сервер не ответил. Попробуйте ещё раз через минуту.';
  return GENERIC_ERROR;
}

async function chatRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  let body: BodyInit | undefined;

  if (options.formData) {
    body = options.formData;
  } else if (options.body !== undefined) {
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
    lastMessageAttachmentCount: Math.max(
      0,
      Math.floor(asNumber(r.lastMessageAttachmentCount ?? r.last_message_attachment_count, 0)),
    ),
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

function normalizeAttachment(raw: unknown): ChatAttachment {
  const r = asRecord(raw);
  const id = asString(r.id);
  return {
    id,
    messageId: asString(r.messageId ?? r.message_id),
    originalName: asString(r.originalName ?? r.original_name, 'Файл'),
    mimeType: asString(r.mimeType ?? r.mime_type, 'application/octet-stream'),
    sizeBytes: Math.max(0, Math.floor(asNumber(r.sizeBytes ?? r.size_bytes, 0))),
    sortOrder: Math.max(0, Math.floor(asNumber(r.sortOrder ?? r.sort_order, 0))),
    url: asString(r.url, `/api/chat/attachments/${encodeURIComponent(id)}/file`),
    createdAt: asString(r.createdAt ?? r.created_at),
  };
}

function normalizeReactions(raw: unknown): ChatReactionSummary[] {
  if (!Array.isArray(raw)) return [];
  const out: ChatReactionSummary[] = [];
  for (const item of raw) {
    const r = asRecord(item);
    const key = asString(r.reaction);
    if (!CHAT_REACTION_SET.has(key)) continue;
    const count = Math.max(0, Math.floor(asNumber(r.count, 0)));
    if (count <= 0) continue;
    out.push({
      reaction: key as ChatReactionKey,
      count,
      reactedByMe: Boolean(r.reactedByMe ?? r.reacted_by_me),
    });
  }
  return out;
}

function normalizeReply(raw: unknown): ChatReplyPreview | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = asString(r.id);
  if (!id) return null;
  return {
    id,
    senderId: asString(r.senderId ?? r.sender_id),
    senderName: asString(r.senderName ?? r.sender_name, ''),
    body: asString(r.body),
    deletedAt: asNullableString(r.deletedAt ?? r.deleted_at),
    attachmentCount: Math.max(0, Math.floor(asNumber(r.attachmentCount ?? r.attachment_count, 0))),
  };
}

function normalizeMessage(raw: unknown): ChatMessage {
  const r = asRecord(raw);
  const rawAtts = Array.isArray(r.attachments) ? r.attachments : [];
  return {
    id: asString(r.id),
    teacherId: asString(r.teacherId ?? r.teacher_id),
    studentId: asString(r.studentId ?? r.student_id),
    senderId: asString(r.senderId ?? r.sender_id),
    senderName: asString(r.senderName ?? r.sender_name, ''),
    senderRole: asUserRole(r.senderRole ?? r.sender_role),
    body: asString(r.body),
    replyToId: asNullableString(r.replyToId ?? r.reply_to_id),
    replyTo: normalizeReply(r.replyTo ?? r.reply_to),
    editedAt: asNullableString(r.editedAt ?? r.edited_at),
    deletedAt: asNullableString(r.deletedAt ?? r.deleted_at),
    readAt: asNullableString(r.readAt ?? r.read_at),
    createdAt: asString(r.createdAt ?? r.created_at),
    attachments: rawAtts.map(normalizeAttachment),
    reactions: normalizeReactions(r.reactions),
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
  options?: { files?: File[]; replyToId?: string | null },
): Promise<ChatMessageMutationResponse> {
  const files = options?.files ?? [];
  const replyToId = options?.replyToId ?? null;

  let data: { ok?: unknown; message?: unknown };
  if (files.length > 0) {
    const formData = new FormData();
    formData.set('peerId', peerId);
    formData.set('body', body);
    if (replyToId) formData.set('replyToId', replyToId);
    for (const file of files) {
      formData.append('files', file, file.name);
    }
    data = await chatRequest<{ ok?: unknown; message?: unknown }>('/api/chat/messages', {
      method: 'POST',
      formData,
    });
  } else {
    data = await chatRequest<{ ok?: unknown; message?: unknown }>('/api/chat/messages', {
      method: 'POST',
      body: replyToId ? { peerId, body, replyToId } : { peerId, body },
    });
  }

  return {
    ok: true,
    message: normalizeMessage(data.message),
  };
}

export async function editChatMessage(
  messageId: string,
  body: string,
): Promise<ChatMessageMutationResponse> {
  const data = await chatRequest<{ ok?: unknown; message?: unknown }>(
    `/api/chat/messages/${encodeURIComponent(messageId)}`,
    {
      method: 'PATCH',
      body: { body },
    },
  );
  return {
    ok: true,
    message: normalizeMessage(data.message),
  };
}

export async function deleteChatMessage(messageId: string): Promise<ChatMessageMutationResponse> {
  const data = await chatRequest<{ ok?: unknown; message?: unknown }>(
    `/api/chat/messages/${encodeURIComponent(messageId)}`,
    {
      method: 'DELETE',
    },
  );
  return {
    ok: true,
    message: normalizeMessage(data.message),
  };
}

export async function toggleChatReaction(
  messageId: string,
  reaction: ChatReactionKey,
): Promise<ToggleChatReactionResponse> {
  const data = await chatRequest<{ ok?: unknown; messageId?: unknown; reactions?: unknown }>(
    `/api/chat/messages/${encodeURIComponent(messageId)}/reactions`,
    {
      method: 'POST',
      body: { reaction },
    },
  );
  return {
    ok: true,
    messageId: asString(data.messageId, messageId),
    reactions: normalizeReactions(data.reactions),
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
