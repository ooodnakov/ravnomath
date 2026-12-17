import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, ClipboardEvent, DragEvent, FormEvent, KeyboardEvent, MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  Check,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  Copy,
  Download,
  FileText,
  Heart,
  HelpCircle,
  Lightbulb,
  MessageSquare,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Reply,
  Search,
  SendHorizontal,
  Sigma,
  SmilePlus,
  Star,
  ThumbsUp,
  Trash2,
  X,
} from 'lucide-react';
import { ApiError } from '../api';
import { MathText } from '../math/MathText';
import { splitMath } from '../math/parse';
import { isPlainLeftClick } from '../navigation';
import { useMediaQuery } from '../workspace/workbenchState';
import {
  CHAT_REACTION_KEYS,
  deleteChatMessage,
  editChatMessage,
  fetchChatMessages,
  fetchChatThreads,
  markChatRead,
  sendChatMessage,
  toggleChatReaction,
} from './chatApi';
import type {
  ChatAttachment,
  ChatMessage,
  ChatPeer,
  ChatReactionKey,
  ChatThread,
} from './chatApi';
import type { PlatformUser, UserRole } from './studentTypes';
import './chat.css';

const MOBILE_CHAT_QUERY = '(max-width: 760px)';
const POLL_INTERVAL_MS = 8000;
const MESSAGES_PAGE_LIMIT = 50;
const MAX_PENDING_FILES = 6;
const MAX_FILE_BYTES = 15 * 1024 * 1024;
const MAX_TOTAL_FILE_BYTES = 20 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set([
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

const REACTION_LABELS: Record<ChatReactionKey, string> = {
  like: 'Понятно',
  check: 'Верно',
  heart: 'Спасибо',
  lightbulb: 'Идея',
  question: 'Есть вопрос',
  star: 'Важно',
};

function renderReactionIcon(key: ChatReactionKey, size = 14) {
  switch (key) {
    case 'like':
      return <ThumbsUp size={size} aria-hidden="true" />;
    case 'check':
      return <CircleCheck size={size} aria-hidden="true" />;
    case 'heart':
      return <Heart size={size} aria-hidden="true" />;
    case 'lightbulb':
      return <Lightbulb size={size} aria-hidden="true" />;
    case 'question':
      return <HelpCircle size={size} aria-hidden="true" />;
    case 'star':
      return <Star size={size} aria-hidden="true" />;
  }
}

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

interface PendingFileItem {
  id: string;
  file: File;
  previewUrl: string | null;
}

interface LightboxState {
  images: ChatAttachment[];
  index: number;
}

export type ChatCurrentUser = Pick<PlatformUser, 'id' | 'fullName' | 'role'> & {
  grade?: string;
};

export interface DirectChatViewProps {
  currentUser: ChatCurrentUser | null;
  initialPeerId?: string | null;
  mode: 'student' | 'teacher';
  onUnreadChange?: (total: number) => void;
  onNavigate?: (to: string) => void;
}

function getInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'П';
  if (parts.length === 1) return parts[0].slice(0, 1).toUpperCase();
  return `${parts[0].slice(0, 1)}${parts[1].slice(0, 1)}`.toUpperCase();
}

function formatPeerSubtitle(role: UserRole, grade: string): string {
  const cleanGrade = grade.trim();
  if (cleanGrade) {
    return `${ROLE_LABELS[role]} · ${cleanGrade}`;
  }
  return ROLE_LABELS[role];
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatDateSeparator(iso: string): string {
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

function formatThreadTime(iso: string | null): string {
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

function normalizeDownloadFilename(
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

function collapseSnippet(body: string): string {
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

function threadSnippetText(thread: ChatThread): string {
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

function hasMathFormula(text: string): boolean {
  return /\$[^$\n]+\$/.test(text) || /\$\$[\s\S]+?\$\$/.test(text);
}

function compareMessagesAsc(a: ChatMessage, b: ChatMessage): number {
  const ta = Date.parse(a.createdAt);
  const tb = Date.parse(b.createdAt);
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
    return ta - tb;
  }
  return a.id.localeCompare(b.id);
}

function mergeMessages(existing: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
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

export function DirectChatView({
  currentUser,
  initialPeerId = null,
  mode,
  onUnreadChange,
  onNavigate,
}: DirectChatViewProps) {
  const isMobile = useMediaQuery(MOBILE_CHAT_QUERY);
  const cleanInitialPeerId = initialPeerId?.trim() || null;

  const [threadsStatus, setThreadsStatus] = useState<'loading' | 'error' | 'ready'>('loading');
  const [threads, setThreads] = useState<ChatThread[]>([]);
  const [threadsError, setThreadsError] = useState('');
  const [unreadTotal, setUnreadTotal] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');

  const [selectedPeerId, setSelectedPeerId] = useState<string | null>(cleanInitialPeerId);
  const [mobilePane, setMobilePane] = useState<'list' | 'thread'>(
    cleanInitialPeerId ? 'thread' : 'list',
  );

  const [messagesStatus, setMessagesStatus] = useState<'idle' | 'loading' | 'error' | 'ready'>(
    'idle',
  );
  const [messagesError, setMessagesError] = useState('');
  const [activePeer, setActivePeer] = useState<ChatPeer | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const [draft, setDraft] = useState('');
  const [pendingFiles, setPendingFiles] = useState<PendingFileItem[]>([]);
  const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
  const [editingMsg, setEditingMsg] = useState<ChatMessage | null>(null);
  const [reactionPickerMsgId, setReactionPickerMsgId] = useState<string | null>(null);
  const [confirmDeleteMsgId, setConfirmDeleteMsgId] = useState<string | null>(null);
  const [openActionsMsgId, setOpenActionsMsgId] = useState<string | null>(null);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [lightbox, setLightbox] = useState<LightboxState | null>(null);

  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [reloadThreadsToken, setReloadThreadsToken] = useState(0);
  const [reloadMessagesToken, setReloadMessagesToken] = useState(0);

  const timelineRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lightboxRef = useRef<HTMLDivElement | null>(null);
  const lightboxCloseBtnRef = useRef<HTMLButtonElement | null>(null);
  const lightboxTriggerRef = useRef<HTMLElement | null>(null);
  const messageElRefs = useRef<Record<string, HTMLElement | null>>({});
  const pendingFilesRef = useRef<PendingFileItem[]>([]);
  pendingFilesRef.current = pendingFiles;

  const onUnreadChangeRef = useRef(onUnreadChange);
  onUnreadChangeRef.current = onUnreadChange;

  const selectedPeerIdRef = useRef(selectedPeerId);
  selectedPeerIdRef.current = selectedPeerId;

  const draftRef = useRef(draft);
  draftRef.current = draft;

  const threadsRef = useRef(threads);
  threadsRef.current = threads;

  const lightboxStateRef = useRef(lightbox);
  lightboxStateRef.current = lightbox;

  const copiedTimeoutRef = useRef<number | null>(null);
  const highlightTimeoutRef = useRef<number | null>(null);
  const isMountedRef = useRef(true);

  const mobilePaneRef = useRef(mobilePane);
  mobilePaneRef.current = mobilePane;

  const isMobileRef = useRef(isMobile);
  isMobileRef.current = isMobile;

  const currentUserIdRef = useRef(currentUser?.id ?? null);
  currentUserIdRef.current = currentUser?.id ?? null;

  const draftsByPeerRef = useRef<Record<string, string>>({});
  const markingReadPeerRef = useRef<string | null>(null);
  const pendingScrollActionRef = useRef<
    | { kind: 'bottom' }
    | { kind: 'preserve'; prevScrollHeight: number; prevScrollTop: number }
    | null
  >(null);

  const clearPendingFiles = useCallback(() => {
    const current = pendingFilesRef.current;
    if (current.length === 0) return;
    pendingFilesRef.current = [];
    for (const item of current) {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    }
    setPendingFiles([]);
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copiedTimeoutRef.current !== null) {
        window.clearTimeout(copiedTimeoutRef.current);
        copiedTimeoutRef.current = null;
      }
      if (highlightTimeoutRef.current !== null) {
        window.clearTimeout(highlightTimeoutRef.current);
        highlightTimeoutRef.current = null;
      }
      for (const item of pendingFilesRef.current) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
    };
  }, []);

  const isLightboxOpen = lightbox !== null;

  // Lock body scroll and manage focus while lightbox is open.
  useEffect(() => {
    if (!isLightboxOpen) return;
    if (!lightboxTriggerRef.current && document.activeElement instanceof HTMLElement) {
      lightboxTriggerRef.current = document.activeElement;
    }
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    lightboxCloseBtnRef.current?.focus();

    return () => {
      document.body.style.overflow = prevOverflow;
      const trigger = lightboxTriggerRef.current;
      lightboxTriggerRef.current = null;
      if (trigger && trigger.isConnected) {
        trigger.focus();
      }
    };
  }, [isLightboxOpen]);

  // Close lightbox with Escape, navigate with arrow keys, and trap Tab focus.
  useEffect(() => {
    if (!isLightboxOpen) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const current = lightboxStateRef.current;
      if (!current) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        setLightbox(null);
      } else if (event.key === 'ArrowLeft' && current.images.length > 1) {
        event.preventDefault();
        setLightbox((prev) =>
          prev ? { ...prev, index: (prev.index - 1 + prev.images.length) % prev.images.length } : null,
        );
      } else if (event.key === 'ArrowRight' && current.images.length > 1) {
        event.preventDefault();
        setLightbox((prev) =>
          prev ? { ...prev, index: (prev.index + 1) % prev.images.length } : null,
        );
      } else if (event.key === 'Tab') {
        const container = lightboxRef.current;
        if (!container) return;
        const focusables = Array.from(
          container.querySelectorAll<HTMLElement>(
            'a[href], button:not(:disabled), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (focusables.length === 0) {
          event.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (event.shiftKey) {
          if (!active || active === first || !container.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !container.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isLightboxOpen]);

  // Dismiss action bar, reaction picker, and delete confirmation on Escape or outside pointerdown.
  useEffect(() => {
    if (!reactionPickerMsgId && !confirmDeleteMsgId && !openActionsMsgId) return;

    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape') return;
      event.preventDefault();
      setReactionPickerMsgId(null);
      setConfirmDeleteMsgId(null);
      setOpenActionsMsgId(null);
    };

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (reactionPickerMsgId) {
        const inPicker = target.closest('[data-chat-reaction-picker]');
        const triggerEl = target.closest('[data-chat-reaction-trigger]');
        const inSameTrigger =
          triggerEl?.getAttribute('data-chat-reaction-trigger') === reactionPickerMsgId;
        if (!inPicker && !inSameTrigger) {
          setReactionPickerMsgId(null);
        }
      }
      if (confirmDeleteMsgId) {
        const inConfirm = target.closest('[data-chat-delete-confirm]');
        if (!inConfirm) {
          setConfirmDeleteMsgId(null);
        }
      }
      if (openActionsMsgId) {
        const inActionsRow =
          target.closest('[data-chat-actions-row]')?.getAttribute('data-chat-actions-row') ===
          openActionsMsgId;
        const inActionsToggle =
          target
            .closest('[data-chat-actions-toggle]')
            ?.getAttribute('data-chat-actions-toggle') === openActionsMsgId;
        const inPicker = target.closest('[data-chat-reaction-picker]');
        if (!inActionsRow && !inActionsToggle && !inPicker) {
          setOpenActionsMsgId(null);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [reactionPickerMsgId, confirmDeleteMsgId, openActionsMsgId]);

  // Sync external initialPeerId changes.
  useEffect(() => {
    if (!cleanInitialPeerId) return;
    if (selectedPeerIdRef.current !== cleanInitialPeerId) {
      if (selectedPeerIdRef.current) {
        draftsByPeerRef.current[selectedPeerIdRef.current] = draftRef.current;
      }
      setSelectedPeerId(cleanInitialPeerId);
      setDraft(draftsByPeerRef.current[cleanInitialPeerId] ?? '');
      setSendError('');
      setReplyingTo(null);
      setEditingMsg(null);
      setReactionPickerMsgId(null);
      setConfirmDeleteMsgId(null);
      setOpenActionsMsgId(null);
      clearPendingFiles();
    }
    setMobilePane('thread');
  }, [cleanInitialPeerId, clearPendingFiles]);

  const markPeerReadSafe = useCallback(async (peerId: string) => {
    if (!currentUserIdRef.current || !peerId) return;
    if (markingReadPeerRef.current === peerId) return;
    markingReadPeerRef.current = peerId;
    try {
      const res = await markChatRead(peerId);
      const nowIso = new Date().toISOString();
      setThreads((prev) =>
        prev.map((item) => (item.peerId === peerId ? { ...item, unreadCount: 0 } : item)),
      );
      if (selectedPeerIdRef.current === peerId) {
        setMessages((prev) =>
          prev.map((msg) =>
            msg.senderId !== currentUserIdRef.current && !msg.readAt
              ? { ...msg, readAt: nowIso }
              : msg,
          ),
        );
      }
      setUnreadTotal(res.unreadTotal);
      onUnreadChangeRef.current?.(res.unreadTotal);
    } catch {
      // Transient failure; next poll or open will retry marking read.
    } finally {
      if (markingReadPeerRef.current === peerId) {
        markingReadPeerRef.current = null;
      }
    }
  }, []);

  // Initial thread load.
  useEffect(() => {
    if (!currentUser) {
      setThreads([]);
      setThreadsStatus('loading');
      setThreadsError('');
      setUnreadTotal(0);
      return;
    }

    const controller = new AbortController();
    setThreadsStatus('loading');
    setThreadsError('');

    fetchChatThreads(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setThreads(res.threads);
        setUnreadTotal(res.unreadTotal);
        setThreadsStatus('ready');
        onUnreadChangeRef.current?.(res.unreadTotal);

        if (!selectedPeerIdRef.current && res.threads.length > 0) {
          if (!isMobileRef.current) {
            setSelectedPeerId(res.threads[0].peerId);
          } else if (res.threads.length === 1) {
            setSelectedPeerId(res.threads[0].peerId);
            setMobilePane('thread');
          }
        }
      })
      .catch((err: unknown) => {
        if (
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          return;
        }
        setThreadsError(
          err instanceof ApiError
            ? err.message
            : 'Не получилось загрузить список диалогов. Попробуйте ещё раз.',
        );
        setThreadsStatus('error');
      });

    return () => controller.abort();
  }, [currentUser?.id, reloadThreadsToken]);

  useEffect(() => {
    if (!currentUser || threadsStatus !== 'ready' || threads.length === 0) return;
    if (selectedPeerId) return;
    if (!isMobile) {
      setSelectedPeerId(threads[0].peerId);
    } else if (threads.length === 1) {
      setSelectedPeerId(threads[0].peerId);
      setMobilePane('thread');
    }
  }, [currentUser, threadsStatus, threads, selectedPeerId, isMobile]);

  // Fetch messages when active peer changes.
  useEffect(() => {
    if (!currentUser || !selectedPeerId) {
      setMessages([]);
      setActivePeer(null);
      setHasMore(false);
      setMessagesStatus('idle');
      setMessagesError('');
      return;
    }

    const controller = new AbortController();
    const targetPeerId = selectedPeerId;
    setMessagesStatus('loading');
    setMessagesError('');
    setMessages([]);
    setHasMore(false);
    setActivePeer(null);

    fetchChatMessages({ peerId: targetPeerId, limit: MESSAGES_PAGE_LIMIT }, controller.signal)
      .then((res) => {
        if (controller.signal.aborted || selectedPeerIdRef.current !== targetPeerId) return;
        const sorted = [...res.messages].sort(compareMessagesAsc);
        pendingScrollActionRef.current = { kind: 'bottom' };
        setActivePeer(res.peer);
        setMessages(sorted);
        setHasMore(res.hasMore);
        setMessagesStatus('ready');

        const isThreadVisible = !isMobileRef.current || mobilePaneRef.current === 'thread';
        const hasUnreadFromPeer = sorted.some(
          (msg) => msg.senderId !== currentUser.id && !msg.readAt && !msg.deletedAt,
        );
        if (isThreadVisible && hasUnreadFromPeer) {
          void markPeerReadSafe(targetPeerId);
        }
      })
      .catch((err: unknown) => {
        if (
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          return;
        }
        setMessagesError(
          err instanceof ApiError
            ? err.message
            : 'Не получилось загрузить сообщения. Попробуйте ещё раз.',
        );
        setMessagesStatus('error');
      });

    return () => controller.abort();
  }, [currentUser?.id, selectedPeerId, reloadMessagesToken, markPeerReadSafe]);

  useEffect(() => {
    if (!currentUser || !selectedPeerId) return;
    if (isMobile && mobilePane !== 'thread') return;
    const thread = threads.find((item) => item.peerId === selectedPeerId);
    if (thread && thread.unreadCount > 0) {
      void markPeerReadSafe(selectedPeerId);
    }
  }, [currentUser, selectedPeerId, isMobile, mobilePane, threads, markPeerReadSafe]);

  // Poll threads and active conversation every 8s while visible.
  useEffect(() => {
    if (!currentUser) return;
    let disposed = false;
    let inFlight = false;
    let pollController: AbortController | null = null;

    const pollOnce = async () => {
      if (disposed || inFlight) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      inFlight = true;
      const controller = new AbortController();
      pollController = controller;

      try {
        const peerId = selectedPeerIdRef.current;
        const shouldPollMessages =
          Boolean(peerId) && (!isMobileRef.current || mobilePaneRef.current === 'thread');

        const threadsPromise = fetchChatThreads(controller.signal);
        const messagesPromise =
          shouldPollMessages && peerId
            ? fetchChatMessages({ peerId, limit: MESSAGES_PAGE_LIMIT }, controller.signal)
            : Promise.resolve(null);

        const [threadsRes, messagesRes] = await Promise.allSettled([
          threadsPromise,
          messagesPromise,
        ]);

        if (disposed || controller.signal.aborted) return;

        let threadUnreadCount = 0;
        if (threadsRes.status === 'fulfilled') {
          setThreads(threadsRes.value.threads);
          setUnreadTotal(threadsRes.value.unreadTotal);
          setThreadsStatus('ready');
          onUnreadChangeRef.current?.(threadsRes.value.unreadTotal);

          if (peerId) {
            const matched = threadsRes.value.threads.find((item) => item.peerId === peerId);
            threadUnreadCount = matched?.unreadCount ?? 0;
          }
        }

        if (
          messagesRes.status === 'fulfilled' &&
          messagesRes.value &&
          peerId &&
          selectedPeerIdRef.current === peerId
        ) {
          const payload = messagesRes.value;
          setActivePeer(payload.peer);
          setMessagesStatus('ready');

          const timelineEl = timelineRef.current;
          const isNearBottom = timelineEl
            ? timelineEl.scrollHeight - timelineEl.scrollTop - timelineEl.clientHeight < 120
            : true;

          setMessages((prev) => {
            const prevLastId = prev[prev.length - 1]?.id ?? null;
            const merged = mergeMessages(prev, payload.messages);
            const nextLastId = merged[merged.length - 1]?.id ?? null;
            if (nextLastId !== prevLastId && isNearBottom) {
              pendingScrollActionRef.current = { kind: 'bottom' };
            }
            return merged;
          });

          const hasUnreadPeerMsg = payload.messages.some(
            (msg) => msg.senderId !== currentUser.id && !msg.readAt && !msg.deletedAt,
          );
          if (hasUnreadPeerMsg || threadUnreadCount > 0) {
            void markPeerReadSafe(peerId);
          }
        }
      } finally {
        if (pollController === controller) {
          pollController = null;
        }
        inFlight = false;
      }
    };

    const intervalId = window.setInterval(() => {
      void pollOnce();
    }, POLL_INTERVAL_MS);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void pollOnce();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      disposed = true;
      pollController?.abort();
      pollController = null;
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [currentUser?.id, markPeerReadSafe]);

  useLayoutEffect(() => {
    const action = pendingScrollActionRef.current;
    if (!action) return;
    const el = timelineRef.current;
    if (!el) return;
    pendingScrollActionRef.current = null;

    if (action.kind === 'bottom') {
      el.scrollTop = el.scrollHeight;
    } else {
      el.scrollTop = el.scrollHeight - action.prevScrollHeight + action.prevScrollTop;
    }
  }, [messages, selectedPeerId, mobilePane]);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = '0px';
    const scrollHeight = el.scrollHeight;
    const nextHeight = Math.min(Math.max(scrollHeight, 44), 144);
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = scrollHeight > 144 ? 'auto' : 'hidden';
  }, [draft, selectedPeerId, mobilePane]);

  const selectedThread = useMemo(
    () => (selectedPeerId ? threads.find((item) => item.peerId === selectedPeerId) ?? null : null),
    [threads, selectedPeerId],
  );

  const headerPeer = useMemo(() => {
    if (activePeer && activePeer.id) {
      return {
        name: activePeer.fullName,
        role: activePeer.role,
        grade: activePeer.grade,
      };
    }
    if (selectedThread) {
      return {
        name: selectedThread.peerName,
        role: selectedThread.peerRole,
        grade: selectedThread.peerGrade,
      };
    }
    return null;
  }, [activePeer, selectedThread]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredThreads = useMemo(() => {
    if (!normalizedQuery) return threads;
    return threads.filter(
      (item) =>
        item.peerName.toLowerCase().includes(normalizedQuery) ||
        item.peerGrade.toLowerCase().includes(normalizedQuery) ||
        (item.lastMessageBody ?? '').toLowerCase().includes(normalizedQuery),
    );
  }, [threads, normalizedQuery]);

  const latestReadOwnMessageId = useMemo(() => {
    if (!currentUser) return null;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const msg = messages[i];
      if (msg.senderId === currentUser.id && msg.readAt && !msg.deletedAt) {
        return msg.id;
      }
    }
    return null;
  }, [messages, currentUser]);

  const addFilesToPending = useCallback((incoming: File[]) => {
    if (incoming.length === 0) return;
    const prev = pendingFilesRef.current;
    const added: PendingFileItem[] = [];
    let totalBytes = prev.reduce((sum, item) => sum + item.file.size, 0);
    let errorMsg = '';

    for (const file of incoming) {
      if (prev.length + added.length >= MAX_PENDING_FILES) {
        errorMsg = `К одному сообщению можно прикрепить не более ${MAX_PENDING_FILES} файлов.`;
        break;
      }
      if (file.size > MAX_FILE_BYTES) {
        errorMsg = `Файл «${file.name}» больше 15 МБ.`;
        continue;
      }
      if (totalBytes + file.size > MAX_TOTAL_FILE_BYTES) {
        errorMsg = 'Общий размер файлов в одном сообщении не должен превышать 20 МБ.';
        continue;
      }
      const mime = file.type.toLowerCase();
      if (mime && !ALLOWED_MIME_TYPES.has(mime)) {
        errorMsg = 'Допускаются только изображения JPEG, PNG, WebP или PDF.';
        continue;
      }
      const previewUrl = mime.startsWith('image/') ? URL.createObjectURL(file) : null;
      totalBytes += file.size;
      added.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        previewUrl,
      });
    }

    setSendError(errorMsg);
    if (added.length > 0) {
      const next = [...prev, ...added];
      pendingFilesRef.current = next;
      setPendingFiles(next);
    }
  }, []);

  const removePendingFile = (id: string) => {
    const prev = pendingFilesRef.current;
    const target = prev.find((item) => item.id === id);
    if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
    const next = prev.filter((item) => item.id !== id);
    pendingFilesRef.current = next;
    setPendingFiles(next);
  };

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = '';
    if (files.length > 0) {
      setEditingMsg(null);
      addFilesToPending(files);
    }
  };

  const handleComposerPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (editingMsg) return;
    const items = event.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (files.length > 0) {
      event.preventDefault();
      addFilesToPending(files);
    }
  };

  const handleStageDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (editingMsg || !selectedPeerId) return;
    if (Array.from(event.dataTransfer.types).includes('Files')) {
      event.preventDefault();
      if (!isDraggingFiles) setIsDraggingFiles(true);
    }
  };

  const handleStageDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setIsDraggingFiles(false);
    }
  };

  const handleStageDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDraggingFiles(false);
    if (editingMsg || !selectedPeerId) return;
    const files = Array.from(event.dataTransfer.files);
    if (files.length > 0) {
      addFilesToPending(files);
    }
  };

  const handleInsertFormula = () => {
    const el = textareaRef.current;
    if (!el) {
      setDraft((prev) => `${prev}$ $`);
      return;
    }
    const start = el.selectionStart ?? draft.length;
    const end = el.selectionEnd ?? draft.length;
    const selected = draft.slice(start, end);
    const wrapped = selected ? `$${selected}$` : '$$';
    const next = `${draft.slice(0, start)}${wrapped}${draft.slice(end)}`;
    setDraft(next);
    if (selectedPeerId && !editingMsg) {
      draftsByPeerRef.current[selectedPeerId] = next;
    }
    requestAnimationFrame(() => {
      el.focus();
      const cursorPos = selected ? start + wrapped.length : start + 1;
      el.setSelectionRange(cursorPos, cursorPos);
    });
  };

  const handleSelectThread = (peerId: string) => {
    if (selectedPeerId && selectedPeerId !== peerId && !editingMsg) {
      draftsByPeerRef.current[selectedPeerId] = draft;
    }
    if (selectedPeerId !== peerId) {
      setSelectedPeerId(peerId);
      setDraft(draftsByPeerRef.current[peerId] ?? '');
      setSendError('');
      setReplyingTo(null);
      setEditingMsg(null);
      setReactionPickerMsgId(null);
      setConfirmDeleteMsgId(null);
      setOpenActionsMsgId(null);
      clearPendingFiles();
    }
    setMobilePane('thread');
  };

  const handleLoadOlder = async () => {
    if (!selectedPeerId || loadingOlder || !hasMore || messages.length === 0) return;
    const oldest = messages[0];
    const targetPeerId = selectedPeerId;
    const timelineEl = timelineRef.current;
    const prevScrollHeight = timelineEl?.scrollHeight ?? 0;
    const prevScrollTop = timelineEl?.scrollTop ?? 0;

    setLoadingOlder(true);
    try {
      const res = await fetchChatMessages({
        peerId: targetPeerId,
        before: oldest.createdAt,
        limit: MESSAGES_PAGE_LIMIT,
      });
      if (selectedPeerIdRef.current !== targetPeerId) return;
      pendingScrollActionRef.current = {
        kind: 'preserve',
        prevScrollHeight,
        prevScrollTop,
      };
      setMessages((prev) => mergeMessages(prev, res.messages));
      setHasMore(res.hasMore);
    } catch (err: unknown) {
      if (selectedPeerIdRef.current !== targetPeerId) return;
      setMessagesError(
        err instanceof ApiError
          ? err.message
          : 'Не получилось загрузить ранние сообщения. Попробуйте ещё раз.',
      );
    } finally {
      setLoadingOlder(false);
    }
  };

  const startEditMessage = (msg: ChatMessage) => {
    if (msg.deletedAt) return;
    if (selectedPeerId && !editingMsg) {
      draftsByPeerRef.current[selectedPeerId] = draft;
    }
    setReplyingTo(null);
    setReactionPickerMsgId(null);
    setConfirmDeleteMsgId(null);
    setOpenActionsMsgId(null);
    clearPendingFiles();
    setEditingMsg(msg);
    setDraft(msg.body);
    setSendError('');
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(msg.body.length, msg.body.length);
      }
    });
  };

  const cancelEditOrReply = () => {
    if (editingMsg) {
      setEditingMsg(null);
      setDraft(selectedPeerId ? draftsByPeerRef.current[selectedPeerId] ?? '' : '');
    }
    setReplyingTo(null);
    setSendError('');
  };

  const handleToggleReaction = async (messageId: string, reaction: ChatReactionKey) => {
    setReactionPickerMsgId(null);
    setOpenActionsMsgId(null);
    // Optimistic update
    setMessages((prev) =>
      prev.map((msg) => {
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
      }),
    );

    try {
      const res = await toggleChatReaction(messageId, reaction);
      setMessages((prev) =>
        prev.map((msg) => (msg.id === messageId ? { ...msg, reactions: res.reactions } : msg)),
      );
    } catch {
      // Next poll or manual retry will reconcile.
    }
  };

  const handleDeleteMessage = async (msg: ChatMessage) => {
    setConfirmDeleteMsgId(null);
    setReactionPickerMsgId(null);
    setOpenActionsMsgId(null);
    try {
      const res = await deleteChatMessage(msg.id);
      setMessages((prev) => prev.map((item) => (item.id === msg.id ? res.message : item)));
      if (editingMsg?.id === msg.id) {
        cancelEditOrReply();
      }
      if (replyingTo?.id === msg.id) {
        setReplyingTo(null);
      }
      void fetchChatThreads()
        .then((fresh) => {
          setThreads(fresh.threads);
          setUnreadTotal(fresh.unreadTotal);
          onUnreadChangeRef.current?.(fresh.unreadTotal);
        })
        .catch(() => {});
    } catch (err: unknown) {
      setSendError(
        err instanceof ApiError ? err.message : 'Не получилось удалить сообщение.',
      );
    }
  };

  const handleCopyMessage = async (msg: ChatMessage) => {
    if (!msg.body) return;
    try {
      await navigator.clipboard.writeText(msg.body);
      setCopiedMsgId(msg.id);
      if (copiedTimeoutRef.current !== null) {
        window.clearTimeout(copiedTimeoutRef.current);
      }
      copiedTimeoutRef.current = window.setTimeout(() => {
        copiedTimeoutRef.current = null;
        setCopiedMsgId((prev) => (prev === msg.id ? null : prev));
      }, 1500);
    } catch {
      // Clipboard unavailable.
    }
  };

  const scrollToMessage = (messageId: string) => {
    const el = messageElRefs.current[messageId];
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightedMsgId(messageId);
    if (highlightTimeoutRef.current !== null) {
      window.clearTimeout(highlightTimeoutRef.current);
    }
    highlightTimeoutRef.current = window.setTimeout(() => {
      highlightTimeoutRef.current = null;
      setHighlightedMsgId((prev) => (prev === messageId ? null : prev));
    }, 1600);
  };

  const handleSend = async () => {
    if (!currentUser || !selectedPeerId || sending) return;
    const body = draft.trim();

    if (editingMsg) {
      if (!body && editingMsg.attachments.length === 0) {
        setSendError('Текст сообщения не может быть пустым.');
        return;
      }
      setSending(true);
      setSendError('');
      try {
        const res = await editChatMessage(editingMsg.id, body);
        setMessages((prev) =>
          prev.map((item) => (item.id === editingMsg.id ? res.message : item)),
        );
        setThreads((prev) =>
          prev.map((t) =>
            t.lastMessageId === res.message.id ? { ...t, lastMessageBody: res.message.body } : t,
          ),
        );
        setEditingMsg(null);
        setDraft(draftsByPeerRef.current[selectedPeerId] ?? '');
      } catch (err: unknown) {
        setSendError(
          err instanceof ApiError ? err.message : 'Не получилось сохранить изменения.',
        );
      } finally {
        setSending(false);
      }
      return;
    }

    if (!body && pendingFiles.length === 0) return;

    const targetPeerId = selectedPeerId;
    const filesToSend = pendingFiles.map((item) => item.file);
    const replyToId = replyingTo?.id ?? null;

    setSending(true);
    setSendError('');

    try {
      const res = await sendChatMessage(targetPeerId, body, {
        files: filesToSend,
        replyToId,
      });
      const sent = res.message;

      if (selectedPeerIdRef.current === targetPeerId) {
        pendingScrollActionRef.current = { kind: 'bottom' };
        setMessages((prev) => mergeMessages(prev, [sent]));
        setDraft('');
        draftsByPeerRef.current[targetPeerId] = '';
        setReplyingTo(null);
        clearPendingFiles();
      } else {
        draftsByPeerRef.current[targetPeerId] = '';
      }

      const threadExists = threadsRef.current.some((item) => item.peerId === targetPeerId);
      if (!threadExists) {
        void fetchChatThreads()
          .then((fresh) => {
            if (!isMountedRef.current) return;
            setThreads(fresh.threads);
            setUnreadTotal(fresh.unreadTotal);
            onUnreadChangeRef.current?.(fresh.unreadTotal);
          })
          .catch(() => {});
      } else {
        setThreads((prev) => {
          if (!prev.some((item) => item.peerId === targetPeerId)) return prev;
          const updated = prev.map((item) =>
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
        });
      }

      requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    } catch (err: unknown) {
      setSendError(
        err instanceof ApiError
          ? err.message
          : 'Не получилось отправить сообщение. Попробуйте ещё раз.',
      );
    } finally {
      setSending(false);
    }
  };

  const handleComposerSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void handleSend();
  };

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape' && (editingMsg || replyingTo)) {
      event.preventDefault();
      cancelEditOrReply();
      return;
    }

    if (
      event.key === 'ArrowUp' &&
      !draft &&
      !editingMsg &&
      pendingFiles.length === 0 &&
      currentUser
    ) {
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        const candidate = messages[i];
        if (candidate.senderId === currentUser.id && !candidate.deletedAt) {
          event.preventDefault();
          startEditMessage(candidate);
          return;
        }
      }
    }

    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      void handleSend();
    }
  };

  const handleAnchor = (to: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!onNavigate || !isPlainLeftClick(event)) return;
    event.preventDefault();
    onNavigate(to);
  };

  if (!currentUser) {
    return (
      <div className={`chat-page chat-page--${mode} page-enter`}>
        <div className="chat-standalone">
          <section className="sheet chat-standalone__card" aria-label="Сообщения">
            <h1 className="chat-standalone__title">Сообщения</h1>
            <p className="chat-standalone__text">
              Войдите в аккаунт, чтобы переписываться с преподавателем, отправлять фото решений и
              формулы прямо в чате.
            </p>
            <div className="chat-standalone__actions">
              <a href="/login" className="btn" onClick={handleAnchor('/login')}>
                Войти
              </a>
            </div>
          </section>
        </div>
      </div>
    );
  }

  if (threadsStatus === 'ready' && threads.length === 0 && !selectedPeerId) {
    return (
      <div className={`chat-page chat-page--${mode} page-enter`}>
        <div className="chat-standalone">
          <section className="sheet chat-standalone__card" aria-label="Сообщения">
            <h1 className="chat-standalone__title">Сообщения</h1>
            <p className="chat-standalone__text">
              {mode === 'student'
                ? 'Пока нет привязанного преподавателя. Когда преподаватель добавит вас в свой список или вы зарегистрируетесь по приглашению, здесь появится диалог.'
                : 'Пока нет привязанных учеников. Пригласите ученика по коду, чтобы обсуждать с ним уроки и домашние задания.'}
            </p>
            {mode === 'teacher' && onNavigate ? (
              <div className="chat-standalone__actions">
                <button
                  type="button"
                  className="btn btn--secondary"
                  onClick={() => onNavigate('/teacher/invites')}
                >
                  Перейти к инвайтам
                </button>
              </div>
            ) : null}
          </section>
        </div>
      </div>
    );
  }

  const showSearch = threads.length > 4;
  const effectiveMobilePane: 'list' | 'thread' =
    selectedPeerId && mobilePane === 'thread' ? 'thread' : 'list';
  const showMathPreview = hasMathFormula(draft);
  const canSubmit = editingMsg
    ? Boolean(draft.trim()) || editingMsg.attachments.length > 0
    : Boolean(draft.trim()) || pendingFiles.length > 0;

  return (
    <div className={`chat-page chat-page--${mode} page-enter`}>
      <section
        className="sheet chat-shell"
        aria-label="Личные сообщения"
        data-mobile-pane={effectiveMobilePane}
      >
        <aside className="chat-sidebar" aria-label="Список диалогов">
          <div className="chat-sidebar__head">
            <h2 className="chat-sidebar__title">Сообщения</h2>
            {unreadTotal > 0 ? (
              <span className="chat-sidebar__unread-summary num">
                Непрочитанных: {unreadTotal > 99 ? '99+' : unreadTotal}
              </span>
            ) : threadsStatus === 'ready' && threads.length > 0 ? (
              <span className="meta num">{threads.length}</span>
            ) : null}
          </div>

          {showSearch ? (
            <div className="chat-sidebar__search">
              <Search size={16} className="chat-sidebar__search-icon" aria-hidden="true" />
              <input
                ref={searchInputRef}
                type="search"
                className="chat-sidebar__search-input"
                placeholder="Поиск по диалогам…"
                aria-label="Поиск по диалогам"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
              />
              {searchQuery ? (
                <button
                  type="button"
                  className="chat-sidebar__search-clear"
                  aria-label="Очистить поиск"
                  onClick={() => {
                    setSearchQuery('');
                    searchInputRef.current?.focus();
                  }}
                >
                  <X size={15} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          ) : null}

          <div className="chat-sidebar__scroll">
            {threadsStatus === 'loading' ? (
              <div className="chat-sidebar__state" role="status">
                <p className="meta">Загружаем диалоги…</p>
              </div>
            ) : threadsStatus === 'error' ? (
              <div className="chat-sidebar__state">
                <div className="notice notice--error" role="alert">
                  {threadsError || 'Не получилось загрузить диалоги.'}
                </div>
                <button
                  type="button"
                  className="btn btn--secondary"
                  onClick={() => setReloadThreadsToken((token) => token + 1)}
                >
                  Повторить
                </button>
              </div>
            ) : filteredThreads.length === 0 ? (
              <div className="chat-sidebar__state" role="status">
                <p className="meta">
                  {normalizedQuery
                    ? 'По этому запросу диалоги не нашлись.'
                    : mode === 'student'
                      ? 'Пока нет привязанного преподавателя.'
                      : 'Пока нет диалогов.'}
                </p>
                {normalizedQuery ? (
                  <button
                    type="button"
                    className="btn btn--quiet"
                    onClick={() => {
                      setSearchQuery('');
                      searchInputRef.current?.focus();
                    }}
                  >
                    Сбросить поиск
                  </button>
                ) : null}
              </div>
            ) : (
              <ul className="chat-thread-list">
                {filteredThreads.map((thread) => {
                  const isActive = selectedPeerId === thread.peerId;
                  const snippet = threadSnippetText(thread);
                  const isOwnLast = thread.lastMessageSenderId === currentUser.id;
                  const subtitle = formatPeerSubtitle(thread.peerRole, thread.peerGrade);
                  const shortTime = formatThreadTime(thread.lastMessageAt);

                  return (
                    <li key={thread.peerId}>
                      <button
                        type="button"
                        className="chat-thread-item"
                        data-active={isActive || undefined}
                        aria-current={isActive ? 'true' : undefined}
                        onClick={() => handleSelectThread(thread.peerId)}
                      >
                        <span
                          className={`chat-avatar${isActive ? ' chat-avatar--active' : ''}`}
                          aria-hidden="true"
                        >
                          {getInitials(thread.peerName)}
                        </span>

                        <span className="chat-thread-item__body">
                          <span className="chat-thread-item__top">
                            <span className="chat-thread-item__name">{thread.peerName}</span>
                            {shortTime ? (
                              <span className="chat-thread-item__time num">{shortTime}</span>
                            ) : null}
                          </span>
                          <span className="chat-thread-item__sub">{subtitle}</span>
                          <span className="chat-thread-item__bottom">
                            <span
                              className={`chat-thread-item__snippet${
                                !snippet ? ' chat-thread-item__snippet--empty' : ''
                              }`}
                            >
                              {snippet ? (
                                <>
                                  {isOwnLast ? 'Вы: ' : ''}
                                  <MathText text={snippet} />
                                </>
                              ) : (
                                'Сообщений пока нет'
                              )}
                            </span>
                            {thread.unreadCount > 0 ? (
                              <span
                                className="chat-unread-badge num"
                                aria-label={`Непрочитанных: ${thread.unreadCount}`}
                              >
                                {thread.unreadCount > 99 ? '99+' : thread.unreadCount}
                              </span>
                            ) : null}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>

        <div
          className={`chat-stage${isDraggingFiles ? ' chat-stage--dragging' : ''}`}
          aria-label="Переписка"
          onDragOver={handleStageDragOver}
          onDragLeave={handleStageDragLeave}
          onDrop={handleStageDrop}
        >
          {!selectedPeerId ? (
            <div className="chat-timeline">
              <div className="chat-timeline__center">
                <span className="chat-timeline__empty-icon" aria-hidden="true">
                  <MessageSquare size={20} />
                </span>
                <p className="chat-timeline__empty-title">Выберите диалог</p>
                <p className="chat-timeline__empty-text">
                  Откройте переписку из списка слева, чтобы прочитать сообщения или написать новое.
                </p>
              </div>
            </div>
          ) : (
            <>
              <header className="chat-stage__head">
                <button
                  type="button"
                  className="icon-btn chat-stage__back"
                  aria-label="К списку диалогов"
                  title="К списку диалогов"
                  onClick={() => setMobilePane('list')}
                >
                  <ArrowLeft size={18} aria-hidden="true" />
                </button>

                <div className="chat-stage__peer">
                  <span className="chat-avatar chat-avatar--active" aria-hidden="true">
                    {headerPeer ? getInitials(headerPeer.name) : '…'}
                  </span>
                  <div className="chat-stage__peer-text">
                    <h2 className="chat-stage__title">
                      {headerPeer ? headerPeer.name : 'Загрузка…'}
                    </h2>
                    {headerPeer ? (
                      <span className="chat-stage__subtitle">
                        {formatPeerSubtitle(headerPeer.role, headerPeer.grade)}
                      </span>
                    ) : null}
                  </div>
                </div>
              </header>

              <div
                ref={timelineRef}
                className="chat-timeline"
                role="log"
                aria-live="polite"
                aria-label="История сообщений"
              >
                {messagesStatus === 'loading' ? (
                  <div className="chat-timeline__center" role="status">
                    <p className="meta">Загружаем сообщения…</p>
                  </div>
                ) : messagesStatus === 'error' && messages.length === 0 ? (
                  <div className="chat-timeline__center">
                    <div className="notice notice--error" role="alert">
                      {messagesError || 'Не получилось загрузить переписку.'}
                    </div>
                    <button
                      type="button"
                      className="btn btn--secondary"
                      onClick={() => setReloadMessagesToken((token) => token + 1)}
                    >
                      Повторить
                    </button>
                  </div>
                ) : (
                  <>
                    {hasMore ? (
                      <div className="chat-timeline__more">
                        <button
                          type="button"
                          className="btn btn--secondary chat-timeline__more-btn"
                          disabled={loadingOlder}
                          onClick={() => void handleLoadOlder()}
                        >
                          {loadingOlder ? 'Загружаем…' : 'Загрузить ранние сообщения'}
                        </button>
                      </div>
                    ) : null}

                    {messagesError && messages.length > 0 ? (
                      <div className="notice notice--error" role="alert">
                        {messagesError}
                      </div>
                    ) : null}

                    {messages.length === 0 ? (
                      <div className="chat-timeline__center">
                        <span className="chat-timeline__empty-icon" aria-hidden="true">
                          <MessageSquare size={20} />
                        </span>
                        <p className="chat-timeline__empty-title">Напишите первое сообщение</p>
                        <p className="chat-timeline__empty-text">
                          Здесь можно обсудить урок, прикрепить фото тетради или PDF и написать
                          формулы в $...$.
                        </p>
                      </div>
                    ) : (
                      messages.map((msg, index) => {
                        const isOwn = msg.senderId === currentUser.id;
                        const isDeleted = Boolean(msg.deletedAt);
                        const prevMsg = index > 0 ? messages[index - 1] : null;
                        const currDate = new Date(msg.createdAt);
                        const prevDate = prevMsg ? new Date(prevMsg.createdAt) : null;
                        const showDateSep =
                          !Number.isNaN(currDate.getTime()) &&
                          (!prevDate ||
                            Number.isNaN(prevDate.getTime()) ||
                            localDayKey(currDate) !== localDayKey(prevDate));
                        const isLatestReadOwn = isOwn && msg.id === latestReadOwnMessageId;
                        const imageAtts = msg.attachments.filter((a) =>
                          a.mimeType.startsWith('image/'),
                        );
                        const fileAtts = msg.attachments.filter(
                          (a) => !a.mimeType.startsWith('image/'),
                        );
                        const pickerOpen = reactionPickerMsgId === msg.id;
                        const deleteConfirmOpen = confirmDeleteMsgId === msg.id;
                        const actionsOpen =
                          openActionsMsgId === msg.id || pickerOpen || deleteConfirmOpen;
                        const isHighlighted = highlightedMsgId === msg.id;

                        return (
                          <Fragment key={msg.id}>
                            {showDateSep ? (
                              <div className="chat-date-sep" role="separator">
                                <span className="chat-date-sep__label">
                                  {formatDateSeparator(msg.createdAt)}
                                </span>
                              </div>
                            ) : null}
                            <article
                              ref={(el) => {
                                messageElRefs.current[msg.id] = el;
                              }}
                              className={`chat-msg ${isOwn ? 'chat-msg--own' : 'chat-msg--peer'}${
                                actionsOpen ? ' chat-msg--actions-open' : ''
                              }${isHighlighted ? ' chat-msg--highlight' : ''}`}
                            >
                              <div className="chat-msg__row">
                                <div
                                  className={`chat-bubble${isDeleted ? ' chat-bubble--deleted' : ''}`}
                                >
                                  {isDeleted ? (
                                    <p className="chat-bubble__deleted">Сообщение удалено</p>
                                  ) : (
                                    <>
                                      {msg.replyTo ? (
                                        <button
                                          type="button"
                                          className="chat-reply-quote"
                                          onClick={() => scrollToMessage(msg.replyTo!.id)}
                                        >
                                          <span className="chat-reply-quote__author">
                                            <Reply
                                              size={13}
                                              className="chat-reply-quote__icon"
                                              aria-hidden="true"
                                            />
                                            <span>{msg.replyTo.senderName || 'Сообщение'}</span>
                                          </span>
                                          <span className="chat-reply-quote__text">
                                            {msg.replyTo.deletedAt ? (
                                              'Сообщение удалено'
                                            ) : msg.replyTo.body ? (
                                              <MathText text={collapseSnippet(msg.replyTo.body)} />
                                            ) : msg.replyTo.attachmentCount > 0 ? (
                                              'Вложение'
                                            ) : (
                                              'Сообщение'
                                            )}
                                          </span>
                                        </button>
                                      ) : null}

                                      {imageAtts.length > 0 || fileAtts.length > 0 ? (
                                        <div
                                          className={`chat-attachments${
                                            !msg.body ? ' chat-attachments--only' : ''
                                          }`}
                                        >
                                          {imageAtts.length > 0 ? (
                                            <div
                                              className={`chat-img-grid${
                                                imageAtts.length > 1 ? ' chat-img-grid--multi' : ''
                                              }`}
                                            >
                                              {imageAtts.map((img, imgIdx) => (
                                                <button
                                                  key={img.id}
                                                  type="button"
                                                  className="chat-img-btn"
                                                  aria-label={`Открыть изображение ${img.originalName}`}
                                                  onClick={(event) => {
                                                    lightboxTriggerRef.current = event.currentTarget;
                                                    setReactionPickerMsgId(null);
                                                    setConfirmDeleteMsgId(null);
                                                    setOpenActionsMsgId(null);
                                                    setLightbox({ images: imageAtts, index: imgIdx });
                                                  }}
                                                >
                                                  <img
                                                    src={img.url}
                                                    alt={img.originalName}
                                                    width={imageAtts.length > 1 ? 170 : 340}
                                                    height={imageAtts.length > 1 ? 150 : 240}
                                                    style={
                                                      imageAtts.length === 1
                                                        ? { height: 'auto' }
                                                        : undefined
                                                    }
                                                    loading="lazy"
                                                    decoding="async"
                                                  />
                                                </button>
                                              ))}
                                            </div>
                                          ) : null}

                                          {fileAtts.map((file) => (
                                            <a
                                              key={file.id}
                                              href={file.url}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              className="chat-file-card"
                                            >
                                              <FileText
                                                size={18}
                                                className="chat-file-card__icon"
                                                aria-hidden="true"
                                              />
                                              <span className="chat-file-card__info">
                                                <span className="chat-file-card__name">
                                                  {file.originalName}
                                                </span>
                                                <span className="chat-file-card__size num">
                                                  {formatBytes(file.sizeBytes)}
                                                </span>
                                              </span>
                                            </a>
                                          ))}
                                        </div>
                                      ) : null}

                                      {msg.body ? (
                                        <div className="chat-bubble__body">
                                          <MathText text={msg.body} />
                                        </div>
                                      ) : null}
                                    </>
                                  )}

                                  <div className="chat-bubble__meta">
                                    {msg.editedAt && !isDeleted ? (
                                      <span
                                        className="chat-bubble__edited"
                                        title={`Изменено ${formatShortTime(msg.editedAt)}`}
                                      >
                                        изм.
                                      </span>
                                    ) : null}
                                    <time className="num" dateTime={msg.createdAt}>
                                      {formatShortTime(msg.createdAt)}
                                    </time>
                                    {isOwn && !isDeleted ? (
                                      msg.readAt ? (
                                        <span
                                          className="chat-bubble__status chat-bubble__status--read"
                                          title="Прочитано"
                                          aria-label={isLatestReadOwn ? undefined : 'Прочитано'}
                                        >
                                          <CheckCheck size={14} aria-hidden="true" />
                                          {isLatestReadOwn ? <span>Прочитано</span> : null}
                                        </span>
                                      ) : (
                                        <span
                                          className="chat-bubble__status"
                                          title="Отправлено"
                                          aria-label="Отправлено"
                                        >
                                          <Check size={14} aria-hidden="true" />
                                        </span>
                                      )
                                    ) : null}
                                  </div>
                                </div>

                                {!isDeleted ? (
                                  <>
                                    <button
                                      type="button"
                                      className="chat-action-btn chat-msg__actions-toggle"
                                      data-chat-actions-toggle={msg.id}
                                      aria-label="Действия с сообщением"
                                      aria-expanded={actionsOpen}
                                      title="Действия с сообщением"
                                      onClick={() => {
                                        if (actionsOpen) {
                                          setOpenActionsMsgId(null);
                                          setReactionPickerMsgId(null);
                                          setConfirmDeleteMsgId(null);
                                        } else {
                                          setReactionPickerMsgId(null);
                                          setConfirmDeleteMsgId(null);
                                          setOpenActionsMsgId(msg.id);
                                        }
                                      }}
                                    >
                                      <span className="chat-action-btn__visual">
                                        <MoreHorizontal size={15} aria-hidden="true" />
                                      </span>
                                    </button>
                                    <div
                                      className="chat-msg__actions"
                                      data-chat-actions-row={msg.id}
                                      aria-label="Действия с сообщением"
                                    >
                                      {isOwn && deleteConfirmOpen ? (
                                        <div
                                          className="chat-delete-confirm"
                                          data-chat-delete-confirm=""
                                          role="group"
                                          aria-label="Подтверждение удаления"
                                        >
                                          <button
                                            type="button"
                                            className="chat-action-btn chat-action-btn--text chat-action-btn--danger"
                                            onClick={() => void handleDeleteMessage(msg)}
                                          >
                                            <span className="chat-action-btn__visual">Удалить</span>
                                          </button>
                                          <button
                                            type="button"
                                            className="chat-action-btn chat-action-btn--text"
                                            onClick={() => {
                                              setConfirmDeleteMsgId(null);
                                              setOpenActionsMsgId(null);
                                            }}
                                          >
                                            <span className="chat-action-btn__visual">Отмена</span>
                                          </button>
                                        </div>
                                      ) : (
                                        <>
                                          <button
                                            type="button"
                                            className="chat-action-btn"
                                            data-chat-reaction-trigger={msg.id}
                                            title="Реакция"
                                            aria-label="Поставить реакцию"
                                            aria-expanded={pickerOpen}
                                            onClick={() => {
                                              setConfirmDeleteMsgId(null);
                                              setReactionPickerMsgId((prev) =>
                                                prev === msg.id ? null : msg.id,
                                              );
                                            }}
                                          >
                                            <span className="chat-action-btn__visual">
                                              <SmilePlus size={14} aria-hidden="true" />
                                            </span>
                                          </button>
                                          <button
                                            type="button"
                                            className="chat-action-btn"
                                            title="Ответить"
                                            aria-label="Ответить на сообщение"
                                            onClick={() => {
                                              setEditingMsg(null);
                                              setReactionPickerMsgId(null);
                                              setConfirmDeleteMsgId(null);
                                              setOpenActionsMsgId(null);
                                              setReplyingTo(msg);
                                              textareaRef.current?.focus();
                                            }}
                                          >
                                            <span className="chat-action-btn__visual">
                                              <Reply size={14} aria-hidden="true" />
                                            </span>
                                          </button>
                                          {msg.body ? (
                                            <button
                                              type="button"
                                              className="chat-action-btn"
                                              title={
                                                copiedMsgId === msg.id ? 'Скопировано' : 'Копировать'
                                              }
                                              aria-label={
                                                copiedMsgId === msg.id
                                                  ? 'Скопировано'
                                                  : 'Копировать текст'
                                              }
                                              onClick={() => {
                                                setOpenActionsMsgId(null);
                                                void handleCopyMessage(msg);
                                              }}
                                            >
                                              <span className="chat-action-btn__visual">
                                                {copiedMsgId === msg.id ? (
                                                  <Check size={14} aria-hidden="true" />
                                                ) : (
                                                  <Copy size={14} aria-hidden="true" />
                                                )}
                                              </span>
                                            </button>
                                          ) : null}
                                          {isOwn ? (
                                            <>
                                              <button
                                                type="button"
                                                className="chat-action-btn"
                                                title="Редактировать"
                                                aria-label="Редактировать сообщение"
                                                onClick={() => startEditMessage(msg)}
                                              >
                                                <span className="chat-action-btn__visual">
                                                  <Pencil size={14} aria-hidden="true" />
                                                </span>
                                              </button>
                                              <button
                                                type="button"
                                                className="chat-action-btn"
                                                title="Удалить"
                                                aria-label="Удалить сообщение"
                                                onClick={() => {
                                                  setReactionPickerMsgId(null);
                                                  setConfirmDeleteMsgId(msg.id);
                                                }}
                                              >
                                                <span className="chat-action-btn__visual">
                                                  <Trash2 size={14} aria-hidden="true" />
                                                </span>
                                              </button>
                                            </>
                                          ) : null}
                                        </>
                                      )}
                                    </div>
                                  </>
                                ) : null}
                              </div>

                              {pickerOpen && !isDeleted ? (
                                <div
                                  className="chat-reaction-picker"
                                  data-chat-reaction-picker=""
                                  role="toolbar"
                                  aria-label="Выбор реакции"
                                >
                                  {CHAT_REACTION_KEYS.map((key) => {
                                    const reacted = msg.reactions.some(
                                      (r) => r.reaction === key && r.reactedByMe,
                                    );
                                    return (
                                      <button
                                        key={key}
                                        type="button"
                                        className="chat-reaction-picker__btn"
                                        data-active={reacted || undefined}
                                        title={REACTION_LABELS[key]}
                                        aria-label={REACTION_LABELS[key]}
                                        aria-pressed={reacted}
                                        onClick={() => void handleToggleReaction(msg.id, key)}
                                      >
                                        <span className="chat-reaction-picker__visual">
                                          {renderReactionIcon(key, 15)}
                                        </span>
                                      </button>
                                    );
                                  })}
                                </div>
                              ) : null}

                              {msg.reactions.length > 0 && !isDeleted ? (
                                <div className="chat-reactions" aria-label="Реакции">
                                  {msg.reactions.map((item) => (
                                    <button
                                      key={item.reaction}
                                      type="button"
                                      className="chat-reaction-pill"
                                      data-active={item.reactedByMe || undefined}
                                      title={REACTION_LABELS[item.reaction]}
                                      aria-label={`${REACTION_LABELS[item.reaction]}: ${item.count}`}
                                      aria-pressed={item.reactedByMe}
                                      onClick={() => void handleToggleReaction(msg.id, item.reaction)}
                                    >
                                      <span className="chat-reaction-pill__visual">
                                        {renderReactionIcon(item.reaction, 13)}
                                        <span className="num">{item.count}</span>
                                      </span>
                                    </button>
                                  ))}
                                </div>
                              ) : null}
                            </article>
                          </Fragment>
                        );
                      })
                    )}
                  </>
                )}
              </div>

              <form className="chat-composer" onSubmit={handleComposerSubmit}>
                {sendError ? (
                  <div className="notice notice--error chat-composer__error" role="alert">
                    {sendError}
                  </div>
                ) : null}

                {editingMsg ? (
                  <div className="chat-composer__banner">
                    <div className="chat-composer__banner-body">
                      <span className="chat-composer__banner-title">
                        <Pencil
                          size={13}
                          className="chat-composer__banner-icon"
                          aria-hidden="true"
                        />
                        <span>Редактирование сообщения</span>
                      </span>
                      <span className="chat-composer__banner-text">
                        {editingMsg.body ? (
                          <MathText text={collapseSnippet(editingMsg.body)} />
                        ) : (
                          'Вложение'
                        )}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label="Отменить редактирование"
                      onClick={cancelEditOrReply}
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  </div>
                ) : replyingTo ? (
                  <div className="chat-composer__banner">
                    <div className="chat-composer__banner-body">
                      <span className="chat-composer__banner-title">
                        <Reply
                          size={13}
                          className="chat-composer__banner-icon"
                          aria-hidden="true"
                        />
                        <span>Ответ: {replyingTo.senderName || 'Сообщение'}</span>
                      </span>
                      <span className="chat-composer__banner-text">
                        {replyingTo.body ? (
                          <MathText text={collapseSnippet(replyingTo.body)} />
                        ) : replyingTo.attachments.length > 0 ? (
                          'Вложение'
                        ) : (
                          'Сообщение'
                        )}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label="Отменить ответ"
                      onClick={() => setReplyingTo(null)}
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  </div>
                ) : null}

                {pendingFiles.length > 0 ? (
                  <div className="chat-composer__pending" aria-label="Прикреплённые файлы">
                    {pendingFiles.map((item) => (
                      <div key={item.id} className="chat-pending-item">
                        {item.previewUrl ? (
                          <img
                            src={item.previewUrl}
                            alt={item.file.name}
                            width={40}
                            height={40}
                            className="chat-pending-item__thumb"
                          />
                        ) : (
                          <FileText size={22} className="chat-file-card__icon" aria-hidden="true" />
                        )}
                        <div className="chat-pending-item__meta">
                          <span className="chat-pending-item__name">{item.file.name}</span>
                          <span className="chat-pending-item__size num">
                            {formatBytes(item.file.size)}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="chat-pending-item__remove"
                          aria-label={`Убрать файл ${item.file.name}`}
                          onClick={() => removePendingFile(item.id)}
                        >
                          <span className="chat-pending-item__remove-visual">
                            <X size={14} aria-hidden="true" />
                          </span>
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}

                {showMathPreview ? (
                  <div className="chat-composer__math-preview" aria-live="polite">
                    <span className="chat-composer__math-preview-label">Предпросмотр формулы</span>
                    <MathText text={draft} />
                  </div>
                ) : null}

                <div className="chat-composer__row">
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept="image/jpeg,image/png,image/webp,application/pdf"
                    className="sr-only"
                    onChange={handleFileInputChange}
                  />
                  {!editingMsg ? (
                    <button
                      type="button"
                      className="chat-composer__tool-btn"
                      disabled={sending || pendingFiles.length >= MAX_PENDING_FILES}
                      title="Прикрепить фото или PDF"
                      aria-label="Прикрепить фото или PDF"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <Paperclip size={17} aria-hidden="true" />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="chat-composer__tool-btn"
                    disabled={sending}
                    title="Вставить формулу $...$"
                    aria-label="Вставить формулу"
                    onClick={handleInsertFormula}
                  >
                    <Sigma size={17} aria-hidden="true" />
                  </button>
                  <label className="sr-only" htmlFor="chat-composer-textarea">
                    Текст сообщения
                  </label>
                  <textarea
                    id="chat-composer-textarea"
                    ref={textareaRef}
                    rows={1}
                    className="chat-composer__input"
                    placeholder={
                      editingMsg
                        ? isMobile
                          ? 'Изменить…'
                          : 'Измените сообщение…'
                        : isMobile
                          ? 'Сообщение…'
                          : 'Напишите сообщение…'
                    }
                    value={draft}
                    readOnly={sending}
                    onChange={(event) => {
                      const nextVal = event.target.value;
                      setDraft(nextVal);
                      if (selectedPeerId && !editingMsg) {
                        draftsByPeerRef.current[selectedPeerId] = nextVal;
                      }
                      if (sendError) setSendError('');
                    }}
                    onPaste={handleComposerPaste}
                    onKeyDown={handleComposerKeyDown}
                  />
                  <button
                    type="submit"
                    className="btn chat-composer__send"
                    disabled={sending || !canSubmit}
                    aria-label={editingMsg ? 'Сохранить изменения' : 'Отправить сообщение'}
                  >
                    {editingMsg ? (
                      <Check size={16} aria-hidden="true" />
                    ) : (
                      <SendHorizontal size={16} aria-hidden="true" />
                    )}
                    <span className="chat-composer__send-label">
                      {sending
                        ? editingMsg
                          ? 'Сохраняем…'
                          : 'Отправляем…'
                        : editingMsg
                          ? 'Сохранить'
                          : 'Отправить'}
                    </span>
                  </button>
                </div>

                <p className="chat-composer__hint">
                  Формулы в <code>$...$</code> · фото JPEG/PNG/WebP и PDF (можно вставить Ctrl+V)
                  <span className="chat-composer__hint-keys">
                    {' '}
                    · Enter — отправить, ↑ — редактировать последнее
                  </span>
                </p>
              </form>
            </>
          )}
        </div>
      </section>

      {lightbox && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={lightboxRef}
              className="chat-lightbox"
              role="dialog"
              aria-modal="true"
              aria-label="Просмотр изображения"
              onClick={(event) => {
                if (event.target === event.currentTarget) setLightbox(null);
              }}
            >
              <div className="chat-lightbox__bar">
                <span className="chat-lightbox__title">
                  {lightbox.images[lightbox.index]?.originalName}
                  {lightbox.images.length > 1
                    ? ` (${lightbox.index + 1} / ${lightbox.images.length})`
                    : ''}
                </span>
                <div className="chat-lightbox__actions">
                  <a
                    href={lightbox.images[lightbox.index]?.url}
                    download={normalizeDownloadFilename(
                      lightbox.images[lightbox.index]?.originalName,
                      lightbox.images[lightbox.index]?.mimeType,
                    )}
                    className="chat-lightbox__btn"
                  >
                    <Download size={16} aria-hidden="true" />
                    <span>Скачать</span>
                  </a>
                  <button
                    ref={lightboxCloseBtnRef}
                    type="button"
                    className="chat-lightbox__btn"
                    aria-label="Закрыть просмотр"
                    onClick={() => setLightbox(null)}
                  >
                    <X size={18} aria-hidden="true" />
                  </button>
                </div>
              </div>

              {lightbox.images.length > 1 ? (
                <button
                  type="button"
                  className="chat-lightbox__btn chat-lightbox__nav chat-lightbox__nav--prev"
                  aria-label="Предыдущее изображение"
                  onClick={() =>
                    setLightbox((prev) =>
                      prev
                        ? {
                            ...prev,
                            index: (prev.index - 1 + prev.images.length) % prev.images.length,
                          }
                        : null,
                    )
                  }
                >
                  <ChevronLeft size={20} aria-hidden="true" />
                </button>
              ) : null}

              <img
                src={lightbox.images[lightbox.index]?.url}
                alt={lightbox.images[lightbox.index]?.originalName ?? ''}
                width={1120}
                height={840}
                style={{ width: 'auto', height: 'auto' }}
                className="chat-lightbox__img"
              />

              {lightbox.images.length > 1 ? (
                <button
                  type="button"
                  className="chat-lightbox__btn chat-lightbox__nav chat-lightbox__nav--next"
                  aria-label="Следующее изображение"
                  onClick={() =>
                    setLightbox((prev) =>
                      prev ? { ...prev, index: (prev.index + 1) % prev.images.length } : null,
                    )
                  }
                >
                  <ChevronRight size={20} aria-hidden="true" />
                </button>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
