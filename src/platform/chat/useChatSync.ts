import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from 'react';
import { ApiError } from '../../api';
import { fetchChatMessages, fetchChatThreads, markChatRead } from '../chatApi';
import type { ChatMessage, ChatPeer, ChatThread } from '../chatApi';
import {
  MESSAGES_PAGE_LIMIT,
  POLL_INTERVAL_MS,
  compareMessagesAsc,
  mergeMessages,
} from './chatFormat';
import type { ChatCurrentUser } from './chatFormat';

export type PendingScrollAction =
  | { kind: 'bottom' }
  | { kind: 'preserve'; prevScrollHeight: number; prevScrollTop: number }
  | null;

interface UseChatSyncOptions {
  currentUser: ChatCurrentUser | null;
  selectedPeerId: string | null;
  isMobile: boolean;
  mobilePane: 'list' | 'thread';
  threads: ChatThread[];
  threadsStatus: 'loading' | 'error' | 'ready';
  messages: ChatMessage[];
  reloadThreadsToken: number;
  reloadMessagesToken: number;
  timelineRef: RefObject<HTMLDivElement | null>;
  selectedPeerIdRef: MutableRefObject<string | null>;
  currentUserIdRef: MutableRefObject<string | null>;
  isMobileRef: MutableRefObject<boolean>;
  mobilePaneRef: MutableRefObject<'list' | 'thread'>;
  onUnreadChangeRef: MutableRefObject<((total: number) => void) | undefined>;
  pendingScrollActionRef: MutableRefObject<PendingScrollAction>;
  setThreads: Dispatch<SetStateAction<ChatThread[]>>;
  setThreadsStatus: Dispatch<SetStateAction<'loading' | 'error' | 'ready'>>;
  setThreadsError: Dispatch<SetStateAction<string>>;
  setUnreadTotal: Dispatch<SetStateAction<number>>;
  setSelectedPeerId: Dispatch<SetStateAction<string | null>>;
  setMobilePane: Dispatch<SetStateAction<'list' | 'thread'>>;
  setMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  setMessagesStatus: Dispatch<SetStateAction<'idle' | 'loading' | 'error' | 'ready'>>;
  setMessagesError: Dispatch<SetStateAction<string>>;
  setActivePeer: Dispatch<SetStateAction<ChatPeer | null>>;
  setHasMore: Dispatch<SetStateAction<boolean>>;
}

export function useChatSync({
  currentUser,
  selectedPeerId,
  isMobile,
  mobilePane,
  threads,
  threadsStatus,
  messages,
  reloadThreadsToken,
  reloadMessagesToken,
  timelineRef,
  selectedPeerIdRef,
  currentUserIdRef,
  isMobileRef,
  mobilePaneRef,
  onUnreadChangeRef,
  pendingScrollActionRef,
  setThreads,
  setThreadsStatus,
  setThreadsError,
  setUnreadTotal,
  setSelectedPeerId,
  setMobilePane,
  setMessages,
  setMessagesStatus,
  setMessagesError,
  setActivePeer,
  setHasMore,
}: UseChatSyncOptions) {
  const markingReadPeerRef = useRef<string | null>(null);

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
}
