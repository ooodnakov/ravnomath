import { splitMath } from '../../../shared/math/parse';
import type {
  ChatAttachment,
  ChatContextRef,
  ChatGroupThread,
  ChatMention,
  ChatMessage,
  ChatReactionKey,
  ChatThread,
} from '../chatApi';
import type { PlatformUser, UserRole } from '../studentTypes';

export const MOBILE_CHAT_QUERY = '(max-width: 760px)';
export const POLL_INTERVAL_MS = 8000;
export const WS_RECONCILE_INTERVAL_MS = 45000;
export const MESSAGES_PAGE_LIMIT = 50;
export const MAX_PENDING_FILES = 6;
export const MAX_FILE_BYTES = 15 * 1024 * 1024;
export const MAX_TOTAL_FILE_BYTES = 20 * 1024 * 1024;
export const CHAT_DRAFTS_STORAGE_KEY = 'anymath:chat-drafts:v1';
export const MAX_STORED_DRAFTS = 30;

export const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
]);

const MIME_EXTENSIONS: Record<string, readonly string[]> = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'application/pdf': ['pdf'],
};

const ROLE_LABELS: Record<UserRole, string> = {
  student: 'Ученик',
  teacher: 'Преподаватель',
  admin: 'Администратор',
};

export const REACTION_LABELS: Record<ChatReactionKey, string> = {
  like: 'Понятно',
  check: 'Верно',
  heart: 'Спасибо',
  lightbulb: 'Идея',
  question: 'Есть вопрос',
  star: 'Важно',
};

const MONTHS = [
  'января',
  'февраля',
  'марта',
  'апреля',
  'мая',
  'июня',
  'июля',
  'августа',
  'сентября',
  'октября',
  'ноября',
  'декабря',
];

const SHORT_MONTHS = [
  'янв',
  'фев',
  'мар',
  'апр',
  'мая',
  'июн',
  'июл',
  'авг',
  'сен',
  'окт',
  'ноя',
  'дек',
];

export type ChatScope = 'dm' | 'group';

export type ChatTarget =
  | { scope: 'dm'; id: string }
  | { scope: 'group'; id: string };

export interface PendingFileItem {
  id: string;
  file: File;
  previewUrl: string | null;
}

export interface LightboxState {
  images: ChatAttachment[];
  index: number;
}

export type ChatCurrentUser = Pick<PlatformUser, 'id' | 'fullName' | 'role'> & {
  grade?: string;
};

export interface ChatHeaderPeer {
  name: string;
  role: UserRole;
  grade: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type SlashCategory =
  | 'all'
  | 'lesson'
  | 'assignment'
  | 'exam_variant'
  | 'whiteboard'
  | 'template';

export type ComposerTrigger =
  | {
      kind: 'mention';
      query: string;
      start: number;
      end: number;
    }
  | {
      kind: 'slash';
      query: string;
      categoryFilter: SlashCategory | null;
      searchQuery: string;
      start: number;
      end: number;
    };

export interface MathSnippetSpec {
  id: string;
  label: string;
  title: string;
  /** LaTeX code (without outer `$`, except for `inline` which inserts `$...$`). */
  latex: string;
  /** Cursor offset from start of inserted text when nothing is selected. */
  cursorOffset: number;
  /** Whether to wrap with `$...$` automatically when outside math mode. */
  wrapDollars: boolean;
}

export const CHAT_MATH_SNIPPETS: readonly MathSnippetSpec[] = [
  {
    id: 'inline',
    label: '$…$',
    title: 'Вставить формулу $...$',
    latex: '$$',
    cursorOffset: 1,
    wrapDollars: false,
  },
  {
    id: 'frac',
    label: 'a/b',
    title: 'Дробь \\frac{a}{b}',
    latex: '\\frac{a}{b}',
    cursorOffset: 6,
    wrapDollars: true,
  },
  {
    id: 'sqrt',
    label: '√x',
    title: 'Корень \\sqrt{x}',
    latex: '\\sqrt{x}',
    cursorOffset: 6,
    wrapDollars: true,
  },
  {
    id: 'pow',
    label: 'x²',
    title: 'Степень x^{2}',
    latex: 'x^{2}',
    cursorOffset: 3,
    wrapDollars: true,
  },
  {
    id: 'cases',
    label: 'Система',
    title: 'Система уравнений',
    latex: '\\begin{cases} x + y = 0 \\\\ x - y = 0 \\end{cases}',
    cursorOffset: 14,
    wrapDollars: true,
  },
  {
    id: 'le',
    label: '≤',
    title: 'Меньше или равно \\le',
    latex: '\\le ',
    cursorOffset: 4,
    wrapDollars: true,
  },
  {
    id: 'ge',
    label: '≥',
    title: 'Больше или равно \\ge',
    latex: '\\ge ',
    cursorOffset: 4,
    wrapDollars: true,
  },
  {
    id: 'ne',
    label: '≠',
    title: 'Не равно \\ne',
    latex: '\\ne ',
    cursorOffset: 4,
    wrapDollars: true,
  },
  {
    id: 'infty',
    label: '∞',
    title: 'Бесконечность \\infty',
    latex: '\\infty',
    cursorOffset: 6,
    wrapDollars: true,
  },
];

export interface ChatQuickTemplate {
  id: string;
  title: string;
  text: string;
  teacherOnly?: boolean;
}

export const CHAT_QUICK_TEMPLATES: readonly ChatQuickTemplate[] = [
  {
    id: 'check-signs',
    title: 'Проверь знаки в решении',
    text: 'Проверь знаки в решении — в этом шаге легко ошибиться при переносе.',
    teacherOnly: true,
  },
  {
    id: 'odz-detail',
    title: 'Распиши ОДЗ подробнее',
    text: 'Распиши ОДЗ подробнее и проверь, все ли корни подходят под ограничения.',
    teacherOnly: true,
  },
  {
    id: 'great-solution',
    title: 'Отличное решение',
    text: 'Отличное решение, всё аккуратно и логично разобрано.',
    teacherOnly: true,
  },
  {
    id: 'board-link',
    title: 'Ссылка на доску',
    text: 'Заходи на интерактивную доску, разберём задачу по шагам.',
  },
  {
    id: 'discuss-step',
    title: 'Давай разберём этот шаг',
    text: 'Давай разберём этот шаг подробнее — подскажи, как ты к нему пришёл.',
  },
  {
    id: 'review-lesson',
    title: 'Посмотри теорию в уроке',
    text: 'Посмотри разбор этого правила в конспекте урока и попробуй решить ещё раз.',
    teacherOnly: true,
  },
];

export type UnifiedThreadItem =
  | { kind: 'dm'; key: string; sortTime: number; name: string; thread: ChatThread }
  | { kind: 'group'; key: string; sortTime: number; name: string; group: ChatGroupThread };

export function chatTargetKey(target: ChatTarget): string {
  return `${target.scope}:${target.id}`;
}

export function sameChatTarget(a: ChatTarget | null, b: ChatTarget | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.scope === b.scope && a.id === b.id;
}

export function getInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'П';
  if (parts.length === 1) return parts[0].slice(0, 1).toUpperCase();
  return `${parts[0].slice(0, 1)}${parts[1].slice(0, 1)}`.toUpperCase();
}

export function formatPeerSubtitle(role: UserRole, grade: string): string {
  const cleanGrade = grade.trim();
  if (cleanGrade) {
    return `${ROLE_LABELS[role]} · ${cleanGrade}`;
  }
  return ROLE_LABELS[role];
}

export function formatStudentCount(count: number): string {
  const n = Math.max(0, Math.floor(count));
  const abs = n % 100;
  const mod10 = abs % 10;
  if (abs >= 11 && abs <= 19) return `${n} учеников`;
  if (mod10 === 1) return `${n} ученик`;
  if (mod10 >= 2 && mod10 <= 4) return `${n} ученика`;
  return `${n} учеников`;
}

export function formatGroupSubtitle(memberCount: number): string {
  return `Группа · ${formatStudentCount(memberCount)}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

export function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

export function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDateSeparator(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';

  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);

  const key = localDayKey(date);
  if (key === localDayKey(now)) return 'Сегодня';
  if (key === localDayKey(yesterday)) return 'Вчера';

  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getDate()} ${MONTHS[date.getMonth()]}`;
  }
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

export function formatThreadTime(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';

  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);

  const key = localDayKey(date);
  if (key === localDayKey(now)) {
    return formatShortTime(iso);
  }
  if (key === localDayKey(yesterday)) {
    return 'Вчера';
  }
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getDate()} ${SHORT_MONTHS[date.getMonth()]}`;
  }
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const yy = String(date.getFullYear()).slice(-2);
  return `${dd}.${mm}.${yy}`;
}

export function normalizeDownloadFilename(
  originalName: string | undefined,
  mimeType: string | undefined,
): string {
  const allowedExts = mimeType ? MIME_EXTENSIONS[mimeType.toLowerCase()] : undefined;
  const defaultExt = allowedExts?.[0];
  const raw = (originalName || '').trim().replace(/[\\/\0<>:"|?*]+/g, '_');
  const baseName = raw || (defaultExt ? `attachment.${defaultExt}` : 'attachment');
  if (!defaultExt || !allowedExts) return baseName;

  const dotIdx = baseName.lastIndexOf('.');
  if (dotIdx > 0 && dotIdx < baseName.length - 1) {
    const currentExt = baseName.slice(dotIdx + 1).toLowerCase();
    if (allowedExts.includes(currentExt)) {
      return baseName;
    }
    const stem = baseName.slice(0, dotIdx).replace(/^\.+|\.+$/g, '') || 'attachment';
    return `${stem}.${defaultExt}`;
  }
  const stem = baseName.replace(/^\.+|\.+$/g, '') || 'attachment';
  return `${stem}.${defaultExt}`;
}

export function collapseSnippet(body: string): string {
  return splitMath(body)
    .map((part) => {
      if (part.type === 'math') {
        let inner = part.value.replace(/\s+/g, ' ').trim();
        if (!inner) return '';
        if (part.display) {
          inner = inner.replace(/(^|[^\\])\$/g, (_match, prefix: string) => `${prefix}\\$`);
        }
        return `$${inner}$`;
      }
      return part.value.replace(/\$/g, () => '\\$').replace(/\s+/g, ' ');
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatSnippetFromMeta(
  body: string | null,
  attachmentCount: number,
): string {
  const text = body ? collapseSnippet(body) : '';
  const attCount = attachmentCount || 0;
  if (text && attCount > 0) {
    return attCount === 1 ? `Вложение · ${text}` : `Вложения (${attCount}) · ${text}`;
  }
  if (text) return text;
  if (attCount > 0) {
    return attCount === 1 ? 'Вложение' : `Вложения (${attCount})`;
  }
  return '';
}

export function threadSnippetText(thread: ChatThread): string {
  return formatSnippetFromMeta(thread.lastMessageBody, thread.lastMessageAttachmentCount);
}

export function groupThreadSnippetText(group: ChatGroupThread): string {
  return formatSnippetFromMeta(group.lastMessageBody, group.lastMessageAttachmentCount);
}

export function hasMathFormula(text: string): boolean {
  return /\$[^$\n]+\$/.test(text) || /\$\$[\s\S]+?\$\$/.test(text);
}

export function compareMessagesAsc(a: ChatMessage, b: ChatMessage): number {
  const ta = Date.parse(a.createdAt);
  const tb = Date.parse(b.createdAt);
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
    return ta - tb;
  }
  return a.id.localeCompare(b.id);
}

export function mergeMessages(existing: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const map = new Map<string, ChatMessage>();
  for (const item of existing) {
    map.set(item.id, item);
  }
  for (const item of incoming) {
    map.set(item.id, item);
  }
  return Array.from(map.values()).sort(compareMessagesAsc);
}

export function resolvePaginationCursor(
  nextCursor: string | null | undefined,
  messages: readonly ChatMessage[],
): string | undefined {
  if (nextCursor && nextCursor.trim()) return nextCursor.trim();
  const oldest = messages[0];
  return oldest?.createdAt || undefined;
}

export function sortThreads(list: ChatThread[]): ChatThread[] {
  return [...list].sort((a, b) => {
    const ta = a.lastMessageAt ? Date.parse(a.lastMessageAt) : 0;
    const tb = b.lastMessageAt ? Date.parse(b.lastMessageAt) : 0;
    if (ta !== tb) return tb - ta;
    return a.peerName.localeCompare(b.peerName, 'ru');
  });
}

export function sortGroupThreads(list: ChatGroupThread[]): ChatGroupThread[] {
  return [...list].sort((a, b) => {
    const ta = a.lastMessageAt ? Date.parse(a.lastMessageAt) : 0;
    const tb = b.lastMessageAt ? Date.parse(b.lastMessageAt) : 0;
    if (ta !== tb) return tb - ta;
    return a.groupName.localeCompare(b.groupName, 'ru');
  });
}

export function buildUnifiedThreads(
  threads: readonly ChatThread[],
  groupThreads: readonly ChatGroupThread[],
): UnifiedThreadItem[] {
  const items: UnifiedThreadItem[] = [];
  for (const thread of threads) {
    items.push({
      kind: 'dm',
      key: `dm:${thread.peerId}`,
      sortTime: thread.lastMessageAt ? Date.parse(thread.lastMessageAt) || 0 : 0,
      name: thread.peerName,
      thread,
    });
  }
  for (const group of groupThreads) {
    items.push({
      kind: 'group',
      key: `group:${group.groupId}`,
      sortTime: group.lastMessageAt ? Date.parse(group.lastMessageAt) || 0 : 0,
      name: group.groupName,
      group,
    });
  }
  return items.sort((a, b) => {
    if (a.sortTime !== b.sortTime) return b.sortTime - a.sortTime;
    return a.name.localeCompare(b.name, 'ru');
  });
}

export function applyOptimisticReaction(
  messages: ChatMessage[],
  messageId: string,
  reaction: ChatReactionKey,
): ChatMessage[] {
  return messages.map((msg) => {
    if (msg.id !== messageId) return msg;
    const existing = msg.reactions.find((r) => r.reaction === reaction);
    let nextReactions = msg.reactions;
    if (existing) {
      if (existing.reactedByMe) {
        nextReactions =
          existing.count <= 1
            ? msg.reactions.filter((r) => r.reaction !== reaction)
            : msg.reactions.map((r) =>
                r.reaction === reaction
                  ? { ...r, count: r.count - 1, reactedByMe: false }
                  : r,
              );
      } else {
        nextReactions = msg.reactions.map((r) =>
          r.reaction === reaction ? { ...r, count: r.count + 1, reactedByMe: true } : r,
        );
      }
    } else {
      nextReactions = [...msg.reactions, { reaction, count: 1, reactedByMe: true }];
    }
    return { ...msg, reactions: nextReactions };
  });
}

export function updateThreadsAfterSend(
  threads: ChatThread[],
  targetPeerId: string,
  sent: ChatMessage,
): ChatThread[] {
  if (!threads.some((item) => item.peerId === targetPeerId)) return threads;
  const updated = threads.map((item) =>
    item.peerId === targetPeerId
      ? {
          ...item,
          lastMessageId: sent.id,
          lastMessageBody: sent.body,
          lastMessageSenderId: sent.senderId,
          lastMessageAt: sent.createdAt,
          lastMessageAttachmentCount: sent.attachments.length,
        }
      : item,
  );
  return sortThreads(updated);
}

export function updateGroupThreadsAfterSend(
  groupThreads: ChatGroupThread[],
  targetGroupId: string,
  sent: ChatMessage,
): ChatGroupThread[] {
  if (!groupThreads.some((item) => item.groupId === targetGroupId)) return groupThreads;
  const updated = groupThreads.map((item) =>
    item.groupId === targetGroupId
      ? {
          ...item,
          lastMessageId: sent.id,
          lastMessageBody: sent.body,
          lastMessageSenderId: sent.senderId,
          lastMessageSenderName: sent.senderName || item.lastMessageSenderName,
          lastMessageAt: sent.createdAt,
          lastMessageAttachmentCount: sent.attachments.length,
        }
      : item,
  );
  return sortGroupThreads(updated);
}

/* localStorage Drafts */

function getBrowserStorage(storage?: StorageLike): StorageLike | null {
  if (storage) return storage;
  try {
    const candidate = (globalThis as { localStorage?: StorageLike }).localStorage;
    return candidate && typeof candidate.getItem === 'function' ? candidate : null;
  } catch {
    return null;
  }
}

export function loadChatDrafts(storage?: StorageLike): Record<string, string> {
  const store = getBrowserStorage(storage);
  if (!store) return {};
  try {
    const raw = store.getItem(CHAT_DRAFTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const entries = Object.entries(parsed as Record<string, unknown>).filter(
      ([k, v]) => typeof k === 'string' && k.length > 0 && typeof v === 'string' && v.length > 0,
    );
    const trimmed = entries.slice(-MAX_STORED_DRAFTS);
    const out: Record<string, string> = {};
    for (const [k, v] of trimmed) {
      out[k] = v as string;
    }
    return out;
  } catch {
    return {};
  }
}

export function saveChatDraft(
  key: string,
  value: string,
  storage?: StorageLike,
): Record<string, string> {
  const drafts = loadChatDrafts(storage);
  if (!key) return drafts;
  delete drafts[key];
  if (value.length > 0) {
    drafts[key] = value;
  }
  const keys = Object.keys(drafts);
  if (keys.length > MAX_STORED_DRAFTS) {
    const overflow = keys.length - MAX_STORED_DRAFTS;
    for (let i = 0; i < overflow; i += 1) {
      delete drafts[keys[i]];
    }
  }
  const store = getBrowserStorage(storage);
  if (store) {
    try {
      store.setItem(CHAT_DRAFTS_STORAGE_KEY, JSON.stringify(drafts));
    } catch {
      // Ignore quota / private-mode storage errors.
    }
  }
  return drafts;
}

/* URL Link & Search Params Helpers */

export interface BuildChatLinkOptions {
  basePath: string;
  peerId?: string | null;
  groupId?: string | null;
  contextRef?: ChatContextRef | null;
}

export function resolveContextRefUrl(
  contextRef: ChatContextRef,
  mode?: 'student' | 'teacher',
): string {
  if (!mode) return contextRef.url;
  const encodedId = encodeURIComponent(contextRef.id);
  if (contextRef.type === 'whiteboard') {
    return mode === 'teacher' ? `/teacher/boards/${encodedId}` : `/boards/${encodedId}`;
  }
  if (contextRef.type === 'submission') {
    return mode === 'teacher'
      ? `/teacher/submissions/${encodedId}`
      : `/submission/${encodedId}`;
  }
  return contextRef.url;
}

export function buildChatLink({
  basePath,
  peerId,
  groupId,
  contextRef,
}: BuildChatLinkOptions): string {
  const params = new URLSearchParams();
  if (groupId && groupId.trim()) {
    params.set('group', groupId.trim());
  } else if (peerId && peerId.trim()) {
    params.set('peer', peerId.trim());
  }

  if (contextRef) {
    params.set('ctxType', contextRef.type);
    params.set('ctxId', contextRef.id);
    params.set('ctxTitle', contextRef.title);
    params.set('ctxUrl', contextRef.url);
    if (contextRef.type === 'lesson') {
      if (contextRef.slug) params.set('ctxSlug', contextRef.slug);
      if (contextRef.topic) params.set('ctxTopic', contextRef.topic);
    } else if (contextRef.type === 'assignment') {
      if (contextRef.homeworkId) params.set('ctxHomeworkId', contextRef.homeworkId);
      if (contextRef.questionIndex !== undefined) {
        params.set('ctxQuestion', String(contextRef.questionIndex));
      }
      if (contextRef.questionLabel) params.set('ctxQuestionLabel', contextRef.questionLabel);
    } else if (contextRef.type === 'submission') {
      if (contextRef.assignmentId) params.set('ctxAssignmentId', contextRef.assignmentId);
      if (contextRef.status) params.set('ctxStatus', contextRef.status);
      if (contextRef.score !== undefined && contextRef.score !== null) {
        params.set('ctxScore', String(contextRef.score));
      }
      if (contextRef.maxScore !== undefined && contextRef.maxScore !== null) {
        params.set('ctxMaxScore', String(contextRef.maxScore));
      }
    } else if (contextRef.type === 'exam_variant') {
      if (contextRef.examType) params.set('ctxExamType', contextRef.examType);
      if (contextRef.taskNumber !== undefined) {
        params.set('ctxTaskNumber', String(contextRef.taskNumber));
      }
    }
  }

  const query = params.toString();
  if (!query) return basePath;
  const separator = basePath.includes('?') ? '&' : '?';
  return `${basePath}${separator}${query}`;
}

export interface ParsedChatSearchParams {
  peerId: string | null;
  groupId: string | null;
  contextRef: ChatContextRef | null;
}

export function parseChatSearchParams(search: string): ParsedChatSearchParams {
  if (!search) {
    return { peerId: null, groupId: null, contextRef: null };
  }
  try {
    const params = new URLSearchParams(search);
    const rawPeer = params.get('peer')?.trim() || null;
    const rawGroup = params.get('group')?.trim() || null;

    const ctxType = params.get('ctxType')?.trim() || '';
    const ctxId = params.get('ctxId')?.trim() || '';
    const ctxTitle = params.get('ctxTitle')?.trim() || '';
    const ctxUrl = params.get('ctxUrl')?.trim() || '';

    let contextRef: ChatContextRef | null = null;
    if (ctxType && ctxId && ctxTitle && ctxUrl) {
      if (ctxType === 'lesson') {
        const slug = params.get('ctxSlug')?.trim() || ctxId;
        const topic = params.get('ctxTopic')?.trim() || undefined;
        contextRef = {
          type: 'lesson',
          id: ctxId,
          slug,
          title: ctxTitle,
          ...(topic ? { topic } : {}),
          url: ctxUrl,
        };
      } else if (ctxType === 'assignment') {
        const homeworkId = params.get('ctxHomeworkId')?.trim() || undefined;
        const rawQ = params.get('ctxQuestion')?.trim();
        const qNum = rawQ !== undefined && rawQ !== '' ? Number(rawQ) : NaN;
        const questionLabel = params.get('ctxQuestionLabel')?.trim() || undefined;
        contextRef = {
          type: 'assignment',
          id: ctxId,
          ...(homeworkId ? { homeworkId } : {}),
          title: ctxTitle,
          ...(Number.isFinite(qNum) ? { questionIndex: Math.trunc(qNum) } : {}),
          ...(questionLabel ? { questionLabel } : {}),
          url: ctxUrl,
        };
      } else if (ctxType === 'submission') {
        const assignmentId = params.get('ctxAssignmentId')?.trim() || undefined;
        const status = params.get('ctxStatus')?.trim() || undefined;
        const rawScore = params.get('ctxScore')?.trim();
        const rawMax = params.get('ctxMaxScore')?.trim();
        const score = rawScore !== undefined && rawScore !== '' ? Number(rawScore) : NaN;
        const maxScore = rawMax !== undefined && rawMax !== '' ? Number(rawMax) : NaN;
        contextRef = {
          type: 'submission',
          id: ctxId,
          ...(assignmentId ? { assignmentId } : {}),
          title: ctxTitle,
          ...(status ? { status } : {}),
          ...(Number.isFinite(score) ? { score } : {}),
          ...(Number.isFinite(maxScore) ? { maxScore } : {}),
          url: ctxUrl,
        };
      } else if (ctxType === 'exam_variant') {
        const examType = params.get('ctxExamType')?.trim() || undefined;
        const rawTask = params.get('ctxTaskNumber')?.trim();
        const taskNum = rawTask !== undefined && rawTask !== '' ? Number(rawTask) : NaN;
        contextRef = {
          type: 'exam_variant',
          id: ctxId,
          ...(examType ? { examType } : {}),
          title: ctxTitle,
          ...(Number.isFinite(taskNum) ? { taskNumber: Math.trunc(taskNum) } : {}),
          url: ctxUrl,
        };
      } else if (ctxType === 'whiteboard') {
        contextRef = {
          type: 'whiteboard',
          id: ctxId,
          title: ctxTitle,
          url: ctxUrl,
        };
      }
    }

    return {
      peerId: rawGroup ? null : rawPeer,
      groupId: rawGroup,
      contextRef,
    };
  } catch {
    return { peerId: null, groupId: null, contextRef: null };
  }
}

/* Composer `@` Mention & `/` Slash Trigger Helpers */

const SLASH_SHORTCUT_MAP: Readonly<Record<string, SlashCategory>> = {
  урок: 'lesson',
  уроки: 'lesson',
  lesson: 'lesson',
  дз: 'assignment',
  задание: 'assignment',
  задания: 'assignment',
  hw: 'assignment',
  доска: 'whiteboard',
  доски: 'whiteboard',
  board: 'whiteboard',
  вариант: 'exam_variant',
  варианты: 'exam_variant',
  exam: 'exam_variant',
  шаблон: 'template',
  шаблоны: 'template',
  template: 'template',
};

export function detectComposerTrigger(text: string, cursor: number): ComposerTrigger | null {
  const safeCursor = Math.max(0, Math.min(cursor, text.length));
  const before = text.slice(0, safeCursor);

  // Find the nearest trigger (`@` or `/`) on the current line.
  const lineStart = before.lastIndexOf('\n') + 1;
  const lineText = before.slice(lineStart);

  for (let i = lineText.length - 1; i >= 0; i -= 1) {
    const ch = lineText[i];
    if (ch !== '@' && ch !== '/') continue;
    const prev = i > 0 ? lineText[i - 1] : '';
    if (prev && !/\s/.test(prev)) continue;

    const rawQuery = lineText.slice(i + 1);
    const absStart = lineStart + i;

    if (ch === '@') {
      // Allow up to two words for "@Имя Фамилия", disallow leading whitespace or trailing double spaces.
      if (rawQuery.length > 48) return null;
      if (/^\s/.test(rawQuery)) return null;
      if (/\s{2,}/.test(rawQuery)) return null;
      const wordCount = rawQuery.trim() ? rawQuery.trim().split(/\s+/).length : 0;
      if (wordCount > 2) return null;
      return {
        kind: 'mention',
        query: rawQuery,
        start: absStart,
        end: safeCursor,
      };
    }

    // Slash trigger
    if (rawQuery.length > 64) return null;
    if (/^\s/.test(rawQuery)) return null;

    const spaceIdx = rawQuery.indexOf(' ');
    if (spaceIdx > 0) {
      const cmd = rawQuery.slice(0, spaceIdx).toLowerCase();
      const mappedCategory = SLASH_SHORTCUT_MAP[cmd] ?? null;
      if (mappedCategory) {
        return {
          kind: 'slash',
          query: rawQuery,
          categoryFilter: mappedCategory,
          searchQuery: rawQuery.slice(spaceIdx + 1).trim(),
          start: absStart,
          end: safeCursor,
        };
      }
      // Also allow multi-word search across all categories if user typed `/квадратные уравнения`
      return {
        kind: 'slash',
        query: rawQuery,
        categoryFilter: null,
        searchQuery: rawQuery.trim(),
        start: absStart,
        end: safeCursor,
      };
    }

    const singleLower = rawQuery.toLowerCase();
    const exactCat = SLASH_SHORTCUT_MAP[singleLower] ?? null;
    return {
      kind: 'slash',
      query: rawQuery,
      categoryFilter: exactCat,
      searchQuery: exactCat ? '' : rawQuery,
      start: absStart,
      end: safeCursor,
    };
  }

  return null;
}

export function applyTriggerReplacement(
  text: string,
  trigger: { start: number; end: number },
  replacement: string,
): { text: string; cursor: number } {
  const before = text.slice(0, trigger.start);
  const after = text.slice(trigger.end);
  const nextText = `${before}${replacement}${after}`;
  const cursor = before.length + replacement.length;
  return { text: nextText, cursor };
}

function isInsideInlineMath(text: string, cursor: number): boolean {
  const before = text.slice(0, cursor);
  let unescapedDollars = 0;
  for (let i = 0; i < before.length; i += 1) {
    if (before[i] === '$' && (i === 0 || before[i - 1] !== '\\')) {
      unescapedDollars += 1;
    }
  }
  return unescapedDollars % 2 === 1;
}

export function insertMathSnippet(
  text: string,
  start: number,
  end: number,
  snippet: MathSnippetSpec,
): { text: string; cursor: number } {
  const safeStart = Math.max(0, Math.min(start, text.length));
  const safeEnd = Math.max(safeStart, Math.min(end, text.length));
  const selected = text.slice(safeStart, safeEnd);

  if (snippet.id === 'inline') {
    const wrapped = selected ? `$${selected}$` : '$$';
    const next = `${text.slice(0, safeStart)}${wrapped}${text.slice(safeEnd)}`;
    const cursor = selected ? safeStart + wrapped.length : safeStart + 1;
    return { text: next, cursor };
  }

  const inMath = isInsideInlineMath(text, safeStart);
  const needsWrap = snippet.wrapDollars && !inMath;
  const inserted = needsWrap ? `$${snippet.latex}$` : snippet.latex;
  const next = `${text.slice(0, safeStart)}${inserted}${text.slice(safeEnd)}`;
  const cursor = safeStart + (needsWrap ? 1 : 0) + snippet.cursorOffset;
  return { text: next, cursor };
}

/* Mention Highlighting & Filtering */

export interface MentionSegment {
  type: 'text' | 'mention';
  value: string;
  userId?: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function filterActiveMentions(
  body: string,
  pendingMentions: readonly ChatMention[],
): ChatMention[] {
  if (pendingMentions.length === 0 || !body) return [];
  const lowerBody = body.toLowerCase();
  const seen = new Set<string>();
  const out: ChatMention[] = [];
  for (const mention of pendingMentions) {
    if (!mention.userId || !mention.fullName || seen.has(mention.userId)) continue;
    const token = `@${mention.fullName}`.toLowerCase();
    if (lowerBody.includes(token)) {
      seen.add(mention.userId);
      out.push(mention);
    }
  }
  return out;
}

export function splitTextWithMentions(
  text: string,
  mentions: readonly ChatMention[],
): MentionSegment[] {
  if (!text || mentions.length === 0) {
    return text ? [{ type: 'text', value: text }] : [];
  }

  const sorted = [...mentions]
    .filter((m) => Boolean(m.fullName.trim()))
    .sort((a, b) => b.fullName.length - a.fullName.length);

  if (sorted.length === 0) {
    return [{ type: 'text', value: text }];
  }

  const nameToUser = new Map<string, string>();
  const patterns: string[] = [];
  for (const m of sorted) {
    const clean = m.fullName.trim();
    const key = clean.toLowerCase();
    if (!nameToUser.has(key)) {
      nameToUser.set(key, m.userId);
      patterns.push(escapeRegExp(clean));
    }
  }

  const regex = new RegExp(`(^|[\\s([{"«])(@(?:${patterns.join('|')}))(?=$|[\\s.,!?:;)\\]}"»])`, 'gi');
  const segments: MentionSegment[] = [];
  let lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const prefix = match[1] ?? '';
    const mentionToken = match[2] ?? '';
    const tokenStart = match.index + prefix.length;

    if (tokenStart > lastIndex) {
      segments.push({ type: 'text', value: text.slice(lastIndex, tokenStart) });
    }
    const matchedName = mentionToken.slice(1).toLowerCase();
    segments.push({
      type: 'mention',
      value: mentionToken,
      userId: nameToUser.get(matchedName),
    });
    lastIndex = tokenStart + mentionToken.length;
  }

  if (lastIndex < text.length) {
    segments.push({ type: 'text', value: text.slice(lastIndex) });
  }

  return segments;
}
