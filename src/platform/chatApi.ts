import {
  ApiError,
  asArray,
  asNullableNumber,
  asNullableString,
  asNumber,
  asRecord,
  asString,
  httpFormData,
  httpJson,
  normalizeUserRole,
} from '../http';
import type { UserRole } from './sharedTypes';

export { ApiError };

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

export type ChatContextRefType = ChatContextRef['type'];

export interface ChatMention {
  userId: string;
  fullName: string;
}

export interface ChatGroupMember {
  id: string;
  fullName: string;
  role: UserRole;
  grade: string;
}

export interface ChatGroupInfo {
  id: string;
  name: string;
  teacherId: string;
  teacherName: string;
  members: ChatGroupMember[];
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
  groupId: string | null;
  senderId: string;
  senderName: string;
  senderRole: UserRole;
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

export interface ChatThreadsResponse {
  threads: ChatThread[];
  groupThreads: ChatGroupThread[];
  unreadTotal: number;
}

export interface ChatUnreadResponse {
  unreadTotal: number;
}

export interface ChatMessagesResponse {
  peer: ChatPeer | null;
  group: ChatGroupInfo | null;
  teacherId: string;
  studentId: string;
  messages: ChatMessage[];
  hasMore: boolean;
  nextCursor: string | null;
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

export interface SendGroupBroadcastResponse {
  ok: true;
  sentCount: number;
  groupId: string;
  messages: ChatMessage[];
}

export interface ChatComposerEntity {
  type: ChatContextRefType;
  id: string;
  title: string;
  subtitle: string;
  url: string;
  contextRef: ChatContextRef;
}

export interface ChatMentionCandidate {
  id: string;
  fullName: string;
  role: UserRole;
  grade: string;
  inCurrentChat: boolean;
}

export interface ChatSearchResponse {
  messages: ChatMessage[];
}

export interface SendChatMessagePayload {
  peerId?: string | null;
  groupId?: string | null;
  body: string;
  files?: File[];
  replyToId?: string | null;
  contextRef?: ChatContextRef | null;
  mentions?: ChatMention[];
}

const CHAT_STATUS_MESSAGES: Readonly<Record<number, string>> = {
  403: 'Нет доступа к этому диалогу.',
  404: 'Диалог не найден.',
  413: 'Размер файла превышает 15 МБ.',
};

function chatJson<T>(
  path: string,
  options: { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  return httpJson<T>(path, {
    ...options,
    statusMessages: CHAT_STATUS_MESSAGES,
  });
}

function asOptionalFiniteInt(value: unknown): number | undefined {
  const num = asNullableNumber(value);
  if (num === null || !Number.isFinite(num)) return undefined;
  return Math.trunc(num);
}

export function normalizeContextRef(raw: unknown): ChatContextRef | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const type = asString(r.type);
  const id = asString(r.id);
  const title = asString(r.title);
  const url = asString(r.url);
  if (!id || !title || !url) return null;

  switch (type) {
    case 'assignment': {
      const homeworkId = asString(r.homeworkId ?? r.homework_id);
      const questionIndex = asOptionalFiniteInt(r.questionIndex ?? r.question_index);
      const questionLabel = asString(r.questionLabel ?? r.question_label);
      return {
        type: 'assignment',
        id,
        ...(homeworkId ? { homeworkId } : {}),
        title,
        ...(questionIndex !== undefined ? { questionIndex } : {}),
        ...(questionLabel ? { questionLabel } : {}),
        url,
      };
    }
    case 'submission': {
      const assignmentId = asString(r.assignmentId ?? r.assignment_id);
      const status = asString(r.status);
      const score = r.score === undefined ? undefined : asNullableNumber(r.score);
      const maxScore =
        r.maxScore === undefined && r.max_score === undefined
          ? undefined
          : asNullableNumber(r.maxScore ?? r.max_score);
      return {
        type: 'submission',
        id,
        ...(assignmentId ? { assignmentId } : {}),
        title,
        ...(status ? { status } : {}),
        ...(score !== undefined ? { score } : {}),
        ...(maxScore !== undefined ? { maxScore } : {}),
        url,
      };
    }
    case 'lesson': {
      const slug = asString(r.slug, id);
      const topic = asString(r.topic);
      return {
        type: 'lesson',
        id,
        slug,
        title,
        ...(topic ? { topic } : {}),
        url,
      };
    }
    case 'exam_variant': {
      const examType = asString(r.examType ?? r.exam_type);
      const taskNumber = asOptionalFiniteInt(r.taskNumber ?? r.task_number);
      return {
        type: 'exam_variant',
        id,
        ...(examType ? { examType } : {}),
        title,
        ...(taskNumber !== undefined ? { taskNumber } : {}),
        url,
      };
    }
    case 'whiteboard':
      return {
        type: 'whiteboard',
        id,
        title,
        url,
      };
    default:
      return null;
  }
}

export function normalizeMentions(raw: unknown): ChatMention[] {
  const items = asArray(raw);
  const out: ChatMention[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const r = asRecord(item);
    const userId = asString(r.userId ?? r.user_id ?? r.id);
    const fullName = asString(r.fullName ?? r.full_name ?? r.name);
    if (!userId || !fullName || seen.has(userId)) continue;
    seen.add(userId);
    out.push({ userId, fullName });
  }
  return out;
}

function normalizeGroupMember(raw: unknown): ChatGroupMember {
  const r = asRecord(raw);
  return {
    id: asString(r.id ?? r.userId ?? r.user_id),
    fullName: asString(r.fullName ?? r.full_name, 'Пользователь'),
    role: normalizeUserRole(r.role),
    grade: asString(r.grade, ''),
  };
}

function normalizeGroupInfo(raw: unknown): ChatGroupInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = asString(r.id ?? r.groupId ?? r.group_id);
  if (!id) return null;
  const members = asArray(r.members).map(normalizeGroupMember).filter((m) => Boolean(m.id));
  return {
    id,
    name: asString(r.name ?? r.groupName ?? r.group_name, 'Группа'),
    teacherId: asString(r.teacherId ?? r.teacher_id),
    teacherName: asString(r.teacherName ?? r.teacher_name, ''),
    members,
  };
}

function normalizeGroupThread(raw: unknown): ChatGroupThread {
  const r = asRecord(raw);
  const members = asArray(r.members).map(normalizeGroupMember).filter((m) => Boolean(m.id));
  const memberCountRaw = asNumber(r.memberCount ?? r.member_count, members.length);
  return {
    groupId: asString(r.groupId ?? r.group_id ?? r.id),
    groupName: asString(r.groupName ?? r.group_name ?? r.name, 'Группа'),
    teacherId: asString(r.teacherId ?? r.teacher_id),
    teacherName: asString(r.teacherName ?? r.teacher_name, ''),
    memberCount: Math.max(0, Math.floor(memberCountRaw)),
    members,
    lastMessageId: asNullableString(r.lastMessageId ?? r.last_message_id),
    lastMessageBody: asNullableString(r.lastMessageBody ?? r.last_message_body),
    lastMessageSenderId: asNullableString(r.lastMessageSenderId ?? r.last_message_sender_id),
    lastMessageSenderName: asNullableString(
      r.lastMessageSenderName ?? r.last_message_sender_name,
    ),
    lastMessageAt: asNullableString(r.lastMessageAt ?? r.last_message_at),
    lastMessageAttachmentCount: Math.max(
      0,
      Math.floor(asNumber(r.lastMessageAttachmentCount ?? r.last_message_attachment_count, 0)),
    ),
    unreadCount: Math.max(0, Math.floor(asNumber(r.unreadCount ?? r.unread_count, 0))),
  };
}

function normalizeThread(raw: unknown): ChatThread {
  const r = asRecord(raw);
  return {
    peerId: asString(r.peerId ?? r.peer_id),
    teacherId: asString(r.teacherId ?? r.teacher_id),
    studentId: asString(r.studentId ?? r.student_id),
    peerName: asString(r.peerName ?? r.peer_name, 'Пользователь'),
    peerRole: normalizeUserRole(r.peerRole ?? r.peer_role),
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

function normalizePeer(raw: unknown): ChatPeer | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = asString(r.id);
  if (!id) return null;
  return {
    id,
    fullName: asString(r.fullName ?? r.full_name, 'Пользователь'),
    role: normalizeUserRole(r.role),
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

export function normalizeReactions(raw: unknown): ChatReactionSummary[] {
  const items = asArray(raw);
  const out: ChatReactionSummary[] = [];
  for (const item of items) {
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

export function normalizeMessage(raw: unknown): ChatMessage {
  const r = asRecord(raw);
  const rawAtts = asArray(r.attachments);
  return {
    id: asString(r.id),
    teacherId: asString(r.teacherId ?? r.teacher_id),
    studentId: asString(r.studentId ?? r.student_id),
    groupId: asNullableString(r.groupId ?? r.group_id),
    senderId: asString(r.senderId ?? r.sender_id),
    senderName: asString(r.senderName ?? r.sender_name, ''),
    senderRole: normalizeUserRole(r.senderRole ?? r.sender_role),
    body: asString(r.body),
    replyToId: asNullableString(r.replyToId ?? r.reply_to_id),
    replyTo: normalizeReply(r.replyTo ?? r.reply_to),
    contextRef: normalizeContextRef(r.contextRef ?? r.context_ref),
    mentions: normalizeMentions(r.mentions),
    editedAt: asNullableString(r.editedAt ?? r.edited_at),
    deletedAt: asNullableString(r.deletedAt ?? r.deleted_at),
    readAt: asNullableString(r.readAt ?? r.read_at),
    createdAt: asString(r.createdAt ?? r.created_at),
    attachments: rawAtts.map(normalizeAttachment),
    reactions: normalizeReactions(r.reactions),
  };
}

function normalizeComposerEntity(raw: unknown): ChatComposerEntity | null {
  const r = asRecord(raw);
  const contextRef = normalizeContextRef(r.contextRef ?? r.context_ref ?? r);
  if (!contextRef) return null;
  const subtitle = asString(
    r.subtitle ??
      r.meta ??
      (contextRef.type === 'lesson'
        ? contextRef.topic
        : contextRef.type === 'exam_variant'
          ? contextRef.examType
          : contextRef.type === 'submission'
            ? contextRef.status
            : ''),
    '',
  );
  return {
    type: contextRef.type,
    id: contextRef.id,
    title: contextRef.title,
    subtitle,
    url: contextRef.url,
    contextRef,
  };
}

function normalizeMentionCandidate(raw: unknown): ChatMentionCandidate | null {
  const r = asRecord(raw);
  const id = asString(r.id ?? r.userId ?? r.user_id);
  const fullName = asString(r.fullName ?? r.full_name ?? r.name);
  if (!id || !fullName) return null;
  return {
    id,
    fullName,
    role: normalizeUserRole(r.role),
    grade: asString(r.grade, ''),
    inCurrentChat: Boolean(r.inCurrentChat ?? r.in_current_chat ?? true),
  };
}

export function normalizeMentionCandidatesResponse(data: unknown): ChatMentionCandidate[] {
  if (Array.isArray(data)) {
    return data
      .map(normalizeMentionCandidate)
      .filter((item): item is ChatMentionCandidate => item !== null);
  }
  const r = asRecord(data);
  const raw = asArray(r.people ?? r.candidates ?? r.items ?? r.users);
  return raw
    .map(normalizeMentionCandidate)
    .filter((item): item is ChatMentionCandidate => item !== null);
}

export async function fetchChatThreads(signal?: AbortSignal): Promise<ChatThreadsResponse> {
  const data = await chatJson<{
    threads?: unknown[];
    groupThreads?: unknown[];
    group_threads?: unknown[];
    unreadTotal?: unknown;
  }>('/api/chat/threads', { signal });
  const rawThreads = asArray(data.threads);
  const rawGroupThreads = asArray(data.groupThreads ?? data.group_threads);
  return {
    threads: rawThreads.map(normalizeThread),
    groupThreads: rawGroupThreads.map(normalizeGroupThread).filter((g) => Boolean(g.groupId)),
    unreadTotal: Math.max(0, Math.floor(asNumber(data.unreadTotal, 0))),
  };
}

export async function fetchChatUnread(signal?: AbortSignal): Promise<ChatUnreadResponse> {
  const data = await chatJson<{ unreadTotal?: unknown }>('/api/chat/unread', { signal });
  return {
    unreadTotal: Math.max(0, Math.floor(asNumber(data.unreadTotal, 0))),
  };
}

export async function fetchChatMessages(
  params: { peerId?: string; groupId?: string; before?: string; limit?: number },
  signal?: AbortSignal,
): Promise<ChatMessagesResponse> {
  const search = new URLSearchParams();
  if (params.groupId) {
    search.set('groupId', params.groupId);
  } else if (params.peerId) {
    search.set('peerId', params.peerId);
  }
  if (params.before) search.set('before', params.before);
  if (params.limit !== undefined) search.set('limit', String(params.limit));

  const data = await chatJson<{
    peer?: unknown;
    group?: unknown;
    teacherId?: unknown;
    studentId?: unknown;
    messages?: unknown[];
    hasMore?: unknown;
    nextCursor?: unknown;
    next_cursor?: unknown;
  }>(`/api/chat/messages?${search.toString()}`, { signal });

  const rawMessages = asArray(data.messages);
  return {
    peer: normalizePeer(data.peer),
    group: normalizeGroupInfo(data.group),
    teacherId: asString(data.teacherId),
    studentId: asString(data.studentId),
    messages: rawMessages.map(normalizeMessage),
    hasMore: Boolean(data.hasMore),
    nextCursor: asNullableString(data.nextCursor ?? data.next_cursor),
  };
}

export async function sendChatMessage(
  payload: SendChatMessagePayload,
): Promise<ChatMessageMutationResponse>;
export async function sendChatMessage(
  peerId: string,
  body: string,
  options?: {
    files?: File[];
    replyToId?: string | null;
    contextRef?: ChatContextRef | null;
    mentions?: ChatMention[];
  },
): Promise<ChatMessageMutationResponse>;
export async function sendChatMessage(
  peerIdOrPayload: string | SendChatMessagePayload,
  bodyArg?: string,
  optionsArg?: {
    files?: File[];
    replyToId?: string | null;
    contextRef?: ChatContextRef | null;
    mentions?: ChatMention[];
  },
): Promise<ChatMessageMutationResponse> {
  const payload: SendChatMessagePayload =
    typeof peerIdOrPayload === 'string'
      ? {
          peerId: peerIdOrPayload,
          body: bodyArg ?? '',
          files: optionsArg?.files,
          replyToId: optionsArg?.replyToId,
          contextRef: optionsArg?.contextRef,
          mentions: optionsArg?.mentions,
        }
      : peerIdOrPayload;

  const files = payload.files ?? [];
  const replyToId = payload.replyToId ?? null;
  const contextRef = payload.contextRef ?? null;
  const mentions = payload.mentions ?? [];

  let data: { ok?: unknown; message?: unknown };
  if (files.length > 0) {
    const formData = new FormData();
    if (payload.groupId) {
      formData.set('groupId', payload.groupId);
    } else if (payload.peerId) {
      formData.set('peerId', payload.peerId);
    }
    formData.set('body', payload.body);
    if (replyToId) formData.set('replyToId', replyToId);
    if (contextRef) formData.set('contextRef', JSON.stringify(contextRef));
    if (mentions.length > 0) formData.set('mentions', JSON.stringify(mentions));
    for (const file of files) {
      formData.append('files', file, file.name);
    }
    data = await httpFormData<{ ok?: unknown; message?: unknown }>('/api/chat/messages', formData, {
      statusMessages: CHAT_STATUS_MESSAGES,
    });
  } else {
    const jsonBody: Record<string, unknown> = { body: payload.body };
    if (payload.groupId) {
      jsonBody.groupId = payload.groupId;
    } else if (payload.peerId) {
      jsonBody.peerId = payload.peerId;
    }
    if (replyToId) jsonBody.replyToId = replyToId;
    if (contextRef) jsonBody.contextRef = contextRef;
    if (mentions.length > 0) jsonBody.mentions = mentions;

    data = await chatJson<{ ok?: unknown; message?: unknown }>('/api/chat/messages', {
      method: 'POST',
      body: jsonBody,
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
  const data = await chatJson<{ ok?: unknown; message?: unknown }>(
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
  const data = await chatJson<{ ok?: unknown; message?: unknown }>(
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
  const data = await chatJson<{ ok?: unknown; messageId?: unknown; reactions?: unknown }>(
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

export async function markChatRead(
  target: string | { peerId?: string; groupId?: string },
): Promise<MarkChatReadResponse> {
  const body =
    typeof target === 'string'
      ? { peerId: target }
      : target.groupId
        ? { groupId: target.groupId }
        : { peerId: target.peerId };

  const data = await chatJson<{
    ok?: unknown;
    markedCount?: unknown;
    unreadTotal?: unknown;
  }>('/api/chat/read', {
    method: 'POST',
    body,
  });
  return {
    ok: true,
    markedCount: Math.max(0, Math.floor(asNumber(data.markedCount, 0))),
    unreadTotal: Math.max(0, Math.floor(asNumber(data.unreadTotal, 0))),
  };
}

export async function sendGroupBroadcast(
  groupId: string,
  payload: { body: string; files?: File[]; contextRef?: ChatContextRef | null },
): Promise<SendGroupBroadcastResponse> {
  const files = payload.files ?? [];
  const contextRef = payload.contextRef ?? null;
  const path = `/api/chat/groups/${encodeURIComponent(groupId)}/broadcast`;

  let data: {
    ok?: unknown;
    sentCount?: unknown;
    sent_count?: unknown;
    count?: unknown;
    groupId?: unknown;
    messages?: unknown[];
  };

  if (files.length > 0) {
    const formData = new FormData();
    formData.set('body', payload.body);
    if (contextRef) formData.set('contextRef', JSON.stringify(contextRef));
    for (const file of files) {
      formData.append('files', file, file.name);
    }
    data = await httpFormData(path, formData, { statusMessages: CHAT_STATUS_MESSAGES });
  } else {
    const jsonBody: Record<string, unknown> = { body: payload.body };
    if (contextRef) jsonBody.contextRef = contextRef;
    data = await chatJson(path, {
      method: 'POST',
      body: jsonBody,
    });
  }

  const messages = asArray(data.messages).map(normalizeMessage);
  return {
    ok: true,
    sentCount: Math.max(
      0,
      Math.floor(asNumber(data.sentCount ?? data.sent_count ?? data.count, messages.length)),
    ),
    groupId: asString(data.groupId, groupId),
    messages,
  };
}

export async function fetchComposerEntities(
  params: { q?: string; type?: string; peerId?: string; groupId?: string; limit?: number },
  signal?: AbortSignal,
): Promise<ChatComposerEntity[]> {
  const search = new URLSearchParams();
  if (params.q) search.set('q', params.q);
  if (params.type && params.type !== 'all') search.set('type', params.type);
  if (params.groupId) {
    search.set('groupId', params.groupId);
  } else if (params.peerId) {
    search.set('peerId', params.peerId);
  }
  if (params.limit !== undefined) search.set('limit', String(params.limit));

  const query = search.toString();
  const data = await chatJson<{ items?: unknown[]; entities?: unknown[] }>(
    `/api/chat/composer-entities${query ? `?${query}` : ''}`,
    { signal },
  );
  const raw = asArray(data.items ?? data.entities);
  return raw
    .map(normalizeComposerEntity)
    .filter((item): item is ChatComposerEntity => item !== null);
}

export async function fetchMentionCandidates(
  params: { q?: string; peerId?: string; groupId?: string },
  signal?: AbortSignal,
): Promise<ChatMentionCandidate[]> {
  const search = new URLSearchParams();
  if (params.q) search.set('q', params.q);
  if (params.groupId) {
    search.set('groupId', params.groupId);
  } else if (params.peerId) {
    search.set('peerId', params.peerId);
  }

  const query = search.toString();
  const data = await chatJson<{
    people?: unknown[];
    candidates?: unknown[];
    items?: unknown[];
    users?: unknown[];
  }>(`/api/chat/mention-candidates${query ? `?${query}` : ''}`, { signal });
  return normalizeMentionCandidatesResponse(data);
}

export async function searchChatMessages(
  params: { q: string; peerId?: string; groupId?: string; limit?: number },
  signal?: AbortSignal,
): Promise<ChatSearchResponse> {
  const search = new URLSearchParams();
  search.set('q', params.q);
  if (params.groupId) {
    search.set('groupId', params.groupId);
  } else if (params.peerId) {
    search.set('peerId', params.peerId);
  }
  if (params.limit !== undefined) search.set('limit', String(params.limit));

  const data = await chatJson<{ messages?: unknown[]; results?: unknown[]; items?: unknown[] }>(
    `/api/chat/search?${search.toString()}`,
    { signal },
  );
  const raw = asArray(data.messages ?? data.results ?? data.items);
  return {
    messages: raw.map(normalizeMessage),
  };
}
