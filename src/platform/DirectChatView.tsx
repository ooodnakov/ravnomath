import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent, MouseEvent } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCheck,
  MessageSquare,
  Search,
  SendHorizontal,
  X,
} from 'lucide-react';
import { ApiError } from '../api';
import { MathText } from '../math/MathText';
import { isPlainLeftClick } from '../navigation';
import { useMediaQuery } from '../workspace/workbenchState';
import {
  fetchChatMessages,
  fetchChatThreads,
  markChatRead,
  sendChatMessage,
} from './chatApi';
import type { ChatMessage, ChatPeer, ChatThread } from './chatApi';
import type { PlatformUser, UserRole } from './studentTypes';
import './chat.css';

const MOBILE_CHAT_QUERY = '(max-width: 760px)';
const POLL_INTERVAL_MS = 8000;
const MESSAGES_PAGE_LIMIT = 50;

const ROLE_LABELS: Record<UserRole, string> = {
  student: 'Ученик',
  teacher: 'Преподаватель',
  admin: 'Администратор',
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

function collapseSnippet(body: string): string {
  return body.replace(/\s+/g, ' ').trim();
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
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [reloadThreadsToken, setReloadThreadsToken] = useState(0);
  const [reloadMessagesToken, setReloadMessagesToken] = useState(0);

  const timelineRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const onUnreadChangeRef = useRef(onUnreadChange);
  onUnreadChangeRef.current = onUnreadChange;

  const selectedPeerIdRef = useRef(selectedPeerId);
  selectedPeerIdRef.current = selectedPeerId;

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

  // Sync external initialPeerId changes (e.g. clicking "Написать" on another student).
  useEffect(() => {
    if (!cleanInitialPeerId) return;
    if (selectedPeerIdRef.current !== cleanInitialPeerId) {
      if (selectedPeerIdRef.current) {
        draftsByPeerRef.current[selectedPeerIdRef.current] = draft;
      }
      setSelectedPeerId(cleanInitialPeerId);
      setDraft(draftsByPeerRef.current[cleanInitialPeerId] ?? '');
      setSendError('');
    }
    setMobilePane('thread');
  }, [cleanInitialPeerId]);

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

  // Initial thread load when user is signed in.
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

  // Auto-select first thread on desktop resize if nothing is selected yet.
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
          (msg) => msg.senderId !== currentUser.id && !msg.readAt,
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

  // Also mark read when entering a thread that has unread badge count (e.g. re-opening on mobile).
  useEffect(() => {
    if (!currentUser || !selectedPeerId) return;
    if (isMobile && mobilePane !== 'thread') return;
    const thread = threads.find((item) => item.peerId === selectedPeerId);
    if (thread && thread.unreadCount > 0) {
      void markPeerReadSafe(selectedPeerId);
    }
  }, [currentUser, selectedPeerId, isMobile, mobilePane, threads, markPeerReadSafe]);

  // Poll threads and active conversation every 8s while document is visible.
  useEffect(() => {
    if (!currentUser) return;
    let disposed = false;
    let inFlight = false;

    const pollOnce = async () => {
      if (disposed || inFlight) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      inFlight = true;

      try {
        const peerId = selectedPeerIdRef.current;
        const shouldPollMessages =
          Boolean(peerId) && (!isMobileRef.current || mobilePaneRef.current === 'thread');

        const threadsPromise = fetchChatThreads();
        const messagesPromise =
          shouldPollMessages && peerId
            ? fetchChatMessages({ peerId, limit: MESSAGES_PAGE_LIMIT })
            : Promise.resolve(null);

        const [threadsRes, messagesRes] = await Promise.allSettled([
          threadsPromise,
          messagesPromise,
        ]);

        if (disposed) return;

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
            (msg) => msg.senderId !== currentUser.id && !msg.readAt,
          );
          if (hasUnreadPeerMsg || threadUnreadCount > 0) {
            void markPeerReadSafe(peerId);
          }
        }
      } finally {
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
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [currentUser?.id, markPeerReadSafe]);

  // Apply scroll preservation or scroll-to-bottom after DOM updates.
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

  // Auto-grow composer textarea.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = '0px';
    const nextHeight = Math.min(Math.max(el.scrollHeight, 44), 144);
    el.style.height = `${nextHeight}px`;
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
      if (msg.senderId === currentUser.id && msg.readAt) {
        return msg.id;
      }
    }
    return null;
  }, [messages, currentUser]);

  const handleSelectThread = (peerId: string) => {
    if (selectedPeerId && selectedPeerId !== peerId) {
      draftsByPeerRef.current[selectedPeerId] = draft;
    }
    if (selectedPeerId !== peerId) {
      setSelectedPeerId(peerId);
      setDraft(draftsByPeerRef.current[peerId] ?? '');
      setSendError('');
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
      setMessagesError(
        err instanceof ApiError
          ? err.message
          : 'Не получилось загрузить ранние сообщения. Попробуйте ещё раз.',
      );
    } finally {
      setLoadingOlder(false);
    }
  };

  const handleSend = async () => {
    if (!currentUser || !selectedPeerId || sending) return;
    const body = draft.trim();
    if (!body) return;

    const targetPeerId = selectedPeerId;
    setSending(true);
    setSendError('');

    try {
      const res = await sendChatMessage(targetPeerId, body);
      const sent = res.message;

      if (selectedPeerIdRef.current === targetPeerId) {
        pendingScrollActionRef.current = { kind: 'bottom' };
        setMessages((prev) => mergeMessages(prev, [sent]));
        setDraft('');
        draftsByPeerRef.current[targetPeerId] = '';
      } else {
        draftsByPeerRef.current[targetPeerId] = '';
      }

      setThreads((prev) => {
        const exists = prev.some((item) => item.peerId === targetPeerId);
        if (!exists) {
          void fetchChatThreads()
            .then((fresh) => {
              setThreads(fresh.threads);
              setUnreadTotal(fresh.unreadTotal);
              onUnreadChangeRef.current?.(fresh.unreadTotal);
            })
            .catch(() => {
              // Ignore background thread refresh error.
            });
          return prev;
        }
        const updated = prev.map((item) =>
          item.peerId === targetPeerId
            ? {
                ...item,
                lastMessageId: sent.id,
                lastMessageBody: sent.body,
                lastMessageSenderId: sent.senderId,
                lastMessageAt: sent.createdAt,
              }
            : item,
        );
        return sortThreads(updated);
      });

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

  // Guest prompt
  if (!currentUser) {
    return (
      <div className={`chat-page chat-page--${mode} page-enter`}>
        <div className="chat-standalone">
          <section className="sheet chat-standalone__card" aria-label="Сообщения">
            <h1 className="chat-standalone__title">Сообщения</h1>
            <p className="chat-standalone__text">
              Войдите в аккаунт, чтобы переписываться с преподавателем, задавать вопросы по заданиям
              и отправлять формулы прямо в чате.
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

  // Empty state when user has no linked peers and no initialPeerId was passed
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

  return (
    <div className={`chat-page chat-page--${mode} page-enter`}>
      <section
        className="sheet chat-shell"
        aria-label="Личные сообщения"
        data-mobile-pane={effectiveMobilePane}
      >
        {/* Left pane: threads */}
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
                  const snippet = thread.lastMessageBody
                    ? collapseSnippet(thread.lastMessageBody)
                    : '';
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

        {/* Right pane: active conversation */}
        <div className="chat-stage" aria-label="Переписка">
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
                          Здесь можно обсудить урок, уточнить условие задачи или разобрать решение.
                          Формулы поддерживаются в $...$.
                        </p>
                      </div>
                    ) : (
                      messages.map((msg, index) => {
                        const isOwn = msg.senderId === currentUser.id;
                        const prevMsg = index > 0 ? messages[index - 1] : null;
                        const currDate = new Date(msg.createdAt);
                        const prevDate = prevMsg ? new Date(prevMsg.createdAt) : null;
                        const showDateSep =
                          !Number.isNaN(currDate.getTime()) &&
                          (!prevDate ||
                            Number.isNaN(prevDate.getTime()) ||
                            localDayKey(currDate) !== localDayKey(prevDate));
                        const isLatestReadOwn = isOwn && msg.id === latestReadOwnMessageId;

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
                              className={`chat-msg ${isOwn ? 'chat-msg--own' : 'chat-msg--peer'}`}
                            >
                              <div className="chat-bubble">
                                <div className="chat-bubble__body">
                                  <MathText text={msg.body} />
                                </div>
                                <div className="chat-bubble__meta">
                                  <time className="num" dateTime={msg.createdAt}>
                                    {formatShortTime(msg.createdAt)}
                                  </time>
                                  {isOwn ? (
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

                <div className="chat-composer__row">
                  <label className="sr-only" htmlFor="chat-composer-textarea">
                    Текст сообщения
                  </label>
                  <textarea
                    id="chat-composer-textarea"
                    ref={textareaRef}
                    rows={1}
                    className="chat-composer__input"
                    placeholder="Написать сообщение…"
                    value={draft}
                    readOnly={sending}
                    onChange={(event) => {
                      const nextVal = event.target.value;
                      setDraft(nextVal);
                      if (selectedPeerId) {
                        draftsByPeerRef.current[selectedPeerId] = nextVal;
                      }
                      if (sendError) setSendError('');
                    }}
                    onKeyDown={handleComposerKeyDown}
                  />
                  <button
                    type="submit"
                    className="btn chat-composer__send"
                    disabled={sending || !draft.trim()}
                    aria-label="Отправить сообщение"
                  >
                    <SendHorizontal size={16} aria-hidden="true" />
                    <span className="chat-composer__send-label">
                      {sending ? 'Отправляем…' : 'Отправить'}
                    </span>
                  </button>
                </div>

                <p className="chat-composer__hint">
                  Поддерживаются формулы в <code>$...$</code>
                  <span className="chat-composer__hint-keys">
                    {' '}
                    · Enter — отправить, Shift+Enter — перенос строки
                  </span>
                </p>
              </form>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
