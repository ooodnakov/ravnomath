import { splitMath } from '../../math/parse';
import type { ChatAttachment, ChatMessage, ChatReactionKey, ChatThread } from '../chatApi';
import type { PlatformUser, UserRole } from '../studentTypes';

export const MOBILE_CHAT_QUERY = '(max-width: 760px)';
export const POLL_INTERVAL_MS = 8000;
export const MESSAGES_PAGE_LIMIT = 50;
export const MAX_PENDING_FILES = 6;
export const MAX_FILE_BYTES = 15 * 1024 * 1024;
export const MAX_TOTAL_FILE_BYTES = 20 * 1024 * 1024;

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

export function threadSnippetText(thread: ChatThread): string {
  const text = thread.lastMessageBody ? collapseSnippet(thread.lastMessageBody) : '';
  const attCount = thread.lastMessageAttachmentCount || 0;
  if (text && attCount > 0) {
    return attCount === 1 ? `Вложение · ${text}` : `Вложения (${attCount}) · ${text}`;
  }
  if (text) return text;
  if (attCount > 0) {
    return attCount === 1 ? 'Вложение' : `Вложения (${attCount})`;
  }
  return '';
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

function sortThreads(list: ChatThread[]): ChatThread[] {
  return [...list].sort((a, b) => {
    const ta = a.lastMessageAt ? Date.parse(a.lastMessageAt) : 0;
    const tb = b.lastMessageAt ? Date.parse(b.lastMessageAt) : 0;
    if (ta !== tb) return tb - ta;
    return a.peerName.localeCompare(b.peerName, 'ru');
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
