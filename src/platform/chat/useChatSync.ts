import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from 'react';
import { ApiError } from '../../api';
import { fetchChatMessages, fetchChatThreads, markChatRead } from '../chatApi';
import type {
  ChatGroupInfo,
  ChatGroupThread,
  ChatMessage,
  ChatPeer,
  ChatThread,
} from '../chatApi';
import {
  MESSAGES_PAGE_LIMIT,
  POLL_INTERVAL_MS,
  WS_RECONCILE_INTERVAL_MS,
  buildUnifiedThreads,
  chatTargetKey,
  compareMessagesAsc,
  mergeMessages,
  sameChatTarget,
  sortGroupThreads,
  sortThreads,
} from './chatFormat';
import type { ChatCurrentUser, ChatTarget } from './chatFormat';
import { useChatWs } from './useChatWs';
import type { ChatWsEvent } from './useChatWs';

export type PendingScrollAction =
  | { kind: 'bottom' }
  | { kind: 'preserve'; prevScrollHeight: number; prevScrollTop: number }
  | null;

export interface TypingUserEntry {
  userId: string;
  fullName: string;
  expiresAt: number;
}

const TYPING_TTL_MS = 5000;

interface UseChatSyncOptions {
  currentUser: ChatCurrentUser | null;
  activeTarget: ChatTarget | null;
  isMobile: boolean;
  mobilePane: 'list' | 'thread';
  threads: ChatThread[];
  groupThreads: ChatGroupThread[];
  threadsStatus: 'loading' | 'error' | 'ready';
  messages: ChatMessage[];
  reloadThreadsToken: number;
  reloadMessagesToken: number;
  timelineRef: RefObject<HTMLDivElement | null>;
  activeTargetRef: MutableRefObject<ChatTarget | null>;
  currentUserIdRef: MutableRefObject<string | null>;
  isMobileRef: MutableRefObject<boolean>;
  mobilePaneRef: MutableRefObject<'list' | 'thread'>;
  onUnreadChangeRef: MutableRefObject<((total: number) => void) | undefined>;
  pendingScrollActionRef: MutableRefObject<PendingScrollAction>;
  setThreads: Dispatch<SetStateAction<ChatThread[]>>;
  setGroupThreads: Dispatch<SetStateAction<ChatGroupThread[]>>;
  setThreadsStatus: Dispatch<SetStateAction<'loading' | 'error' | 'ready'>>;
  setThreadsError: Dispatch<SetStateAction<string>>;
  setUnreadTotal: Dispatch<SetStateAction<number>>;
  setActiveTarget: Dispatch<SetStateAction<ChatTarget | null>>;
  setMobilePane: Dispatch<SetStateAction<'list' | 'thread'>>;
  setMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  setMessagesStatus: Dispatch<SetStateAction<'idle' | 'loading' | 'error' | 'ready'>>;
  setMessagesError: Dispatch<SetStateAction<string>>;
  setActivePeer: Dispatch<SetStateAction<ChatPeer | null>>;
  setActiveGroup: Dispatch<SetStateAction<ChatGroupInfo | null>>;
  setHasMore: Dispatch<SetStateAction<boolean>>;
  setNextCursor: Dispatch<SetStateAction<string | null>>;
  setTypingByKey: Dispatch<SetStateAction<Record<string, TypingUserEntry[]>>>;
}

function messageBelongsToTarget(
  msg: ChatMessage,
  target: ChatTarget,
  currentUserId: string,
): boolean {
  if (target.scope === 'group') {
    return msg.groupId === target.id;
  }
  if (msg.groupId) return false;
  const otherId = msg.teacherId === currentUserId ? msg.studentId : msg.teacherId;
  return otherId === target.id || msg.senderId === target.id;
}

function resolveDmPeerIdFromMessage(msg: ChatMessage, currentUserId: string): string | null {
  if (msg.groupId) return null;
  if (msg.teacherId && msg.studentId) {
    return msg.teacherId === currentUserId ? msg.studentId : msg.teacherId;
  }
  return msg.senderId !== currentUserId ? msg.senderId : null;
}

export function useChatSync({
  currentUser,
  activeTarget,
  isMobile,
  mobilePane,
  threads,
  groupThreads,
  threadsStatus,
  messages,
  reloadThreadsToken,
  reloadMessagesToken,
  timelineRef,
  activeTargetRef,
  currentUserIdRef,
  isMobileRef,
  mobilePaneRef,
  onUnreadChangeRef,
  pendingScrollActionRef,
  setThreads,
  setGroupThreads,
  setThreadsStatus,
  setThreadsError,
  setUnreadTotal,
  setActiveTarget,
  setMobilePane,
  setMessages,
  setMessagesStatus,
  setMessagesError,
  setActivePeer,
  setActiveGroup,
  setHasMore,
  setNextCursor,
  setTypingByKey,
}: UseChatSyncOptions) {
  const markingReadKeyRef = useRef<string | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const markTargetReadSafe = useCallback(async (target: ChatTarget) => {
    const userId = currentUserIdRef.current;
    if (!userId || !target.id) return;
    const key = chatTargetKey(target);
    if (markingReadKeyRef.current === key) return;
    markingReadKeyRef.current = key;
    try {
      const res = await markChatRead(
        target.scope === 'group' ? { groupId: target.id } : { peerId: target.id },
      );
      const nowIso = new Date().toISOString();
      if (target.scope === 'group') {
        setGroupThreads((prev) =>
          prev.map((item) => (item.groupId === target.id ? { ...item, unreadCount: 0 } : item)),
        );
      } else {
        setThreads((prev) =>
          prev.map((item) => (item.peerId === target.id ? { ...item, unreadCount: 0 } : item)),
        );
      }
      if (sameChatTarget(activeTargetRef.current, target)) {
        setMessages((prev) =>
          prev.map((msg) =>
            msg.senderId !== userId && !msg.readAt ? { ...msg, readAt: nowIso } : msg,
          ),
        );
      }
      setUnreadTotal(res.unreadTotal);
      onUnreadChangeRef.current?.(res.unreadTotal);
    } catch {
      // Transient failure; next sync will retry marking read.
    } finally {
      if (markingReadKeyRef.current === key) {
        markingReadKeyRef.current = null;
      }
    }
  }, []);

  const refreshThreadsLight = useCallback(() => {
    void fetchChatThreads()
      .then((fresh) => {
        if (!isMountedRef.current) return;
        setThreads(fresh.threads);
        setGroupThreads(fresh.groupThreads);
        setUnreadTotal(fresh.unreadTotal);
        onUnreadChangeRef.current?.(fresh.unreadTotal);
      })
      .catch(() => {});
  }, []);

  const handleWsEvent = useCallback(
    (event: ChatWsEvent) => {
      const userId = currentUserIdRef.current;
      if (!userId) return;
      const currentTarget = activeTargetRef.current;
      const isThreadVisible = !isMobileRef.current || mobilePaneRef.current === 'thread';
      const isDocVisible =
        typeof document === 'undefined' || document.visibilityState === 'visible';

      if (event.type === 'chat:unread') {
        setUnreadTotal(event.unreadTotal);
        onUnreadChangeRef.current?.(event.unreadTotal);
        return;
      }

      if (event.type === 'chat:typing') {
        if (event.userId === userId) return;
        const targetKey = `${event.scope}:${event.id}`;
        const expiresAt = Date.now() + TYPING_TTL_MS;
        setTypingByKey((prev) => {
          const existing = (prev[targetKey] ?? []).filter(
            (item) => item.userId !== event.userId && item.expiresAt > Date.now(),
          );
          return {
            ...prev,
            [targetKey]: [
              ...existing,
              { userId: event.userId, fullName: event.fullName, expiresAt },
            ],
          };
        });
        return;
      }

      if (event.type === 'chat:reaction') {
        setMessages((prev) =>
          prev.map((msg) =>
            msg.id === event.messageId ? { ...msg, reactions: event.reactions } : msg,
          ),
        );
        return;
      }

      if (event.type === 'chat:read') {
        if (event.unreadTotal !== null && event.readerId === userId) {
          setUnreadTotal(event.unreadTotal);
          onUnreadChangeRef.current?.(event.unreadTotal);
        }
        if (event.scope === 'group') {
          if (event.readerId === userId) {
            setGroupThreads((prev) =>
              prev.map((item) =>
                item.groupId === event.id ? { ...item, unreadCount: 0 } : item,
              ),
            );
          }
        } else {
          if (event.readerId === userId) {
            setThreads((prev) =>
              prev.map((item) =>
                item.peerId === event.id ? { ...item, unreadCount: 0 } : item,
              ),
            );
          } else if (
            currentTarget &&
            currentTarget.scope === 'dm' &&
            (currentTarget.id === event.readerId || currentTarget.id === event.id)
          ) {
            setMessages((prev) =>
              prev.map((msg) =>
                msg.senderId === userId && !msg.readAt
                  ? { ...msg, readAt: event.readAt }
                  : msg,
              ),
            );
          }
        }
        return;
      }

      if (event.type === 'chat:edited' || event.type === 'chat:deleted') {
        const updated = event.message;
        setMessages((prev) =>
          prev.map((msg) => (msg.id === updated.id ? updated : msg)),
        );
        if (updated.groupId) {
          setGroupThreads((prev) =>
            prev.map((g) =>
              g.lastMessageId === updated.id
                ? {
                    ...g,
                    lastMessageBody: updated.deletedAt ? null : updated.body,
                    lastMessageAttachmentCount: updated.deletedAt
                      ? 0
                      : updated.attachments.length,
                  }
                : g,
            ),
          );
        } else {
          setThreads((prev) =>
            prev.map((t) =>
              t.lastMessageId === updated.id
                ? {
                    ...t,
                    lastMessageBody: updated.deletedAt ? null : updated.body,
                    lastMessageAttachmentCount: updated.deletedAt
                      ? 0
                      : updated.attachments.length,
                  }
                : t,
            ),
          );
        }
        if (event.type === 'chat:deleted') {
          refreshThreadsLight();
        }
        return;
      }

      if (event.type === 'chat:message') {
        const incoming = event.message;
        const isOwn = incoming.senderId === userId;

        // Clear typing indicator for this sender in this scope.
        const msgKey = incoming.groupId
          ? `group:${incoming.groupId}`
          : (() => {
              const peerId = resolveDmPeerIdFromMessage(incoming, userId);
              return peerId ? `dm:${peerId}` : null;
            })();
        if (msgKey) {
          setTypingByKey((prev) => {
            const list = prev[msgKey];
            if (!list || list.length === 0) return prev;
            const nextList = list.filter((entry) => entry.userId !== incoming.senderId);
            if (nextList.length === list.length) return prev;
            const next = { ...prev };
            if (nextList.length === 0) {
              delete next[msgKey];
            } else {
              next[msgKey] = nextList;
            }
            return next;
          });
        }

        const isInActive =
          currentTarget !== null && messageBelongsToTarget(incoming, currentTarget, userId);

        if (isInActive) {
          const timelineEl = timelineRef.current;
          const isNearBottom = timelineEl
            ? timelineEl.scrollHeight - timelineEl.scrollTop - timelineEl.clientHeight < 120
            : true;
          setMessages((prev) => {
            const exists = prev.some((m) => m.id === incoming.id);
            const merged = mergeMessages(prev, [incoming]);
            if (!exists && (isNearBottom || isOwn)) {
              pendingScrollActionRef.current = { kind: 'bottom' };
            }
            return merged;
          });
          if (!isOwn && isThreadVisible && isDocVisible && currentTarget) {
            void markTargetReadSafe(currentTarget);
          }
        }

        const shouldIncrementUnread =
          !isOwn && !(isInActive && isThreadVisible && isDocVisible);

        if (incoming.groupId) {
          let found = false;
          setGroupThreads((prev) => {
            const next = prev.map((g) => {
              if (g.groupId !== incoming.groupId) return g;
              found = true;
              return {
                ...g,
                lastMessageId: incoming.id,
                lastMessageBody: incoming.body,
                lastMessageSenderId: incoming.senderId,
                lastMessageSenderName: incoming.senderName || g.lastMessageSenderName,
                lastMessageAt: incoming.createdAt,
                lastMessageAttachmentCount: incoming.attachments.length,
                unreadCount: shouldIncrementUnread ? g.unreadCount + 1 : g.unreadCount,
              };
            });
            return found ? sortGroupThreads(next) : prev;
          });
          if (!found) {
            refreshThreadsLight();
          } else if (shouldIncrementUnread) {
            setUnreadTotal((prev) => {
              const next = prev + 1;
              onUnreadChangeRef.current?.(next);
              return next;
            });
          }
        } else {
          const peerId = resolveDmPeerIdFromMessage(incoming, userId);
          if (peerId) {
            let found = false;
            setThreads((prev) => {
              const next = prev.map((t) => {
                if (t.peerId !== peerId) return t;
                found = true;
                return {
                  ...t,
                  lastMessageId: incoming.id,
                  lastMessageBody: incoming.body,
                  lastMessageSenderId: incoming.senderId,
                  lastMessageAt: incoming.createdAt,
                  lastMessageAttachmentCount: incoming.attachments.length,
                  unreadCount: shouldIncrementUnread ? t.unreadCount + 1 : t.unreadCount,
                };
              });
              return found ? sortThreads(next) : prev;
            });
            if (!found) {
              refreshThreadsLight();
            } else if (shouldIncrementUnread) {
              setUnreadTotal((prev) => {
                const next = prev + 1;
                onUnreadChangeRef.current?.(next);
                return next;
              });
            }
          }
        }
      }
    },
    [markTargetReadSafe, refreshThreadsLight],
  );

  const isThreadVisible = !isMobile || mobilePane === 'thread';
  const { connected: wsConnected, sendTyping } = useChatWs({
    enabled: Boolean(currentUser),
    activeTarget,
    isThreadVisible,
    onEvent: handleWsEvent,
  });

  // Periodic cleanup for expired typing indicators.
  useEffect(() => {
    if (!currentUser) return;
    const id = window.setInterval(() => {
      const now = Date.now();
      setTypingByKey((prev) => {
        let changed = false;
        const next: Record<string, TypingUserEntry[]> = {};
        for (const [key, list] of Object.entries(prev)) {
          const alive = list.filter((item) => item.expiresAt > now);
          if (alive.length !== list.length) changed = true;
          if (alive.length > 0) next[key] = alive;
        }
        return changed ? next : prev;
      });
    }, 1500);
    return () => window.clearInterval(id);
  }, [currentUser?.id, setTypingByKey]);

  // Initial thread load.
  useEffect(() => {
    if (!currentUser) {
      setThreads([]);
      setGroupThreads([]);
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
        setGroupThreads(res.groupThreads);
        setUnreadTotal(res.unreadTotal);
        setThreadsStatus('ready');
        onUnreadChangeRef.current?.(res.unreadTotal);

        const unified = buildUnifiedThreads(res.threads, res.groupThreads);
        if (!activeTargetRef.current && unified.length > 0) {
          const first = unified[0];
          const firstTarget: ChatTarget =
            first.kind === 'group'
              ? { scope: 'group', id: first.group.groupId }
              : { scope: 'dm', id: first.thread.peerId };
          if (!isMobileRef.current) {
            setActiveTarget(firstTarget);
          } else if (unified.length === 1) {
            setActiveTarget(firstTarget);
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

  // Auto-select first available thread when desktop or single thread.
  useEffect(() => {
    if (!currentUser || threadsStatus !== 'ready') return;
    if (activeTarget) return;
    const unified = buildUnifiedThreads(threads, groupThreads);
    if (unified.length === 0) return;
    const first = unified[0];
    const firstTarget: ChatTarget =
      first.kind === 'group'
        ? { scope: 'group', id: first.group.groupId }
        : { scope: 'dm', id: first.thread.peerId };
    if (!isMobile) {
      setActiveTarget(firstTarget);
    } else if (unified.length === 1) {
      setActiveTarget(firstTarget);
      setMobilePane('thread');
    }
  }, [currentUser, threadsStatus, threads, groupThreads, activeTarget, isMobile]);

  // Fetch messages when active target changes.
  useEffect(() => {
    if (!currentUser || !activeTarget) {
      setMessages([]);
      setActivePeer(null);
      setActiveGroup(null);
      setHasMore(false);
      setNextCursor(null);
      setMessagesStatus('idle');
      setMessagesError('');
      return;
    }

    const controller = new AbortController();
    const targetSnapshot: ChatTarget = { ...activeTarget };
    setMessagesStatus('loading');
    setMessagesError('');
    setMessages([]);
    setHasMore(false);
    setNextCursor(null);
    setActivePeer(null);
    setActiveGroup(null);

    const requestParams =
      targetSnapshot.scope === 'group'
        ? { groupId: targetSnapshot.id, limit: MESSAGES_PAGE_LIMIT }
        : { peerId: targetSnapshot.id, limit: MESSAGES_PAGE_LIMIT };

    fetchChatMessages(requestParams, controller.signal)
      .then((res) => {
        if (controller.signal.aborted || !sameChatTarget(activeTargetRef.current, targetSnapshot)) {
          return;
        }
        const sorted = [...res.messages].sort(compareMessagesAsc);
        pendingScrollActionRef.current = { kind: 'bottom' };
        setActivePeer(res.peer);
        setActiveGroup(res.group);
        setMessages(sorted);
        setHasMore(res.hasMore);
        setNextCursor(res.nextCursor);
        setMessagesStatus('ready');

        const visible = !isMobileRef.current || mobilePaneRef.current === 'thread';
        const hasUnreadFromOther = sorted.some(
          (msg) => msg.senderId !== currentUser.id && !msg.readAt && !msg.deletedAt,
        );
        if (visible && hasUnreadFromOther) {
          void markTargetReadSafe(targetSnapshot);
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
  }, [
    currentUser?.id,
    activeTarget?.scope,
    activeTarget?.id,
    reloadMessagesToken,
    markTargetReadSafe,
  ]);

  // Mark active thread read when unread count appears while viewing it.
  useEffect(() => {
    if (!currentUser || !activeTarget) return;
    if (isMobile && mobilePane !== 'thread') return;
    if (activeTarget.scope === 'group') {
      const group = groupThreads.find((item) => item.groupId === activeTarget.id);
      if (group && group.unreadCount > 0) {
        void markTargetReadSafe(activeTarget);
      }
    } else {
      const thread = threads.find((item) => item.peerId === activeTarget.id);
      if (thread && thread.unreadCount > 0) {
        void markTargetReadSafe(activeTarget);
      }
    }
  }, [currentUser, activeTarget, isMobile, mobilePane, threads, groupThreads, markTargetReadSafe]);

  // Polling fallback (8s when WS disconnected, 45s reconciliation heartbeat when WS connected).
  useEffect(() => {
    if (!currentUser) return;
    let disposed = false;
    let inFlight = false;
    let pollController: AbortController | null = null;
    const pollInterval = wsConnected ? WS_RECONCILE_INTERVAL_MS : POLL_INTERVAL_MS;

    const pollOnce = async () => {
      if (disposed || inFlight) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      inFlight = true;
      const controller = new AbortController();
      pollController = controller;

      try {
        const target = activeTargetRef.current;
        const shouldPollMessages =
          Boolean(target) && (!isMobileRef.current || mobilePaneRef.current === 'thread');

        const threadsPromise = fetchChatThreads(controller.signal);
        const messagesPromise =
          shouldPollMessages && target
            ? fetchChatMessages(
                target.scope === 'group'
                  ? { groupId: target.id, limit: MESSAGES_PAGE_LIMIT }
                  : { peerId: target.id, limit: MESSAGES_PAGE_LIMIT },
                controller.signal,
              )
            : Promise.resolve(null);

        const [threadsRes, messagesRes] = await Promise.allSettled([
          threadsPromise,
          messagesPromise,
        ]);

        if (disposed || controller.signal.aborted) return;

        let threadUnreadCount = 0;
        if (threadsRes.status === 'fulfilled') {
          setThreads(threadsRes.value.threads);
          setGroupThreads(threadsRes.value.groupThreads);
          setUnreadTotal(threadsRes.value.unreadTotal);
          setThreadsStatus('ready');
          onUnreadChangeRef.current?.(threadsRes.value.unreadTotal);

          if (target) {
            if (target.scope === 'group') {
              const matched = threadsRes.value.groupThreads.find(
                (item) => item.groupId === target.id,
              );
              threadUnreadCount = matched?.unreadCount ?? 0;
            } else {
              const matched = threadsRes.value.threads.find((item) => item.peerId === target.id);
              threadUnreadCount = matched?.unreadCount ?? 0;
            }
          }
        }

        if (
          messagesRes.status === 'fulfilled' &&
          messagesRes.value &&
          target &&
          sameChatTarget(activeTargetRef.current, target)
        ) {
          const payload = messagesRes.value;
          setActivePeer(payload.peer);
          setActiveGroup(payload.group);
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

          const hasUnreadOtherMsg = payload.messages.some(
            (msg) => msg.senderId !== currentUser.id && !msg.readAt && !msg.deletedAt,
          );
          if (hasUnreadOtherMsg || threadUnreadCount > 0) {
            void markTargetReadSafe(target);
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
    }, pollInterval);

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
  }, [currentUser?.id, wsConnected, markTargetReadSafe]);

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
  }, [messages, activeTarget?.scope, activeTarget?.id, mobilePane]);

  return {
    wsConnected,
    sendTyping,
    refreshThreadsLight,
  };
}
