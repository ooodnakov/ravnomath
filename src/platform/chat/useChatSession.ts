import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../../api';
import {
  deleteChatMessage,
  editChatMessage,
  fetchChatMessages,
  fetchChatThreads,
  sendChatMessage,
  sendGroupBroadcast,
  toggleChatReaction,
} from '../chatApi';
import type {
  ChatContextRef,
  ChatGroupInfo,
  ChatGroupThread,
  ChatMention,
  ChatMessage,
  ChatPeer,
  ChatReactionKey,
  ChatThread,
} from '../chatApi';
import {
  MESSAGES_PAGE_LIMIT,
  applyOptimisticReaction,
  chatTargetKey,
  filterActiveMentions,
  loadChatDrafts,
  mergeMessages,
  resolvePaginationCursor,
  sameChatTarget,
  saveChatDraft,
  updateGroupThreadsAfterSend,
  updateThreadsAfterSend,
} from './chatFormat';
import type { ChatCurrentUser, ChatHeaderPeer, ChatTarget } from './chatFormat';
import { useChatAttachments } from './useChatAttachments';
import { useChatSync } from './useChatSync';
import type { PendingScrollAction, TypingUserEntry } from './useChatSync';

interface UseChatSessionOptions {
  currentUser: ChatCurrentUser | null;
  initialPeerId: string | null;
  initialGroupId?: string | null;
  initialContextRef?: ChatContextRef | null;
  isMobile: boolean;
  onUnreadChange?: (total: number) => void;
}

function resolveInitialTarget(
  initialPeerId: string | null | undefined,
  initialGroupId: string | null | undefined,
): ChatTarget | null {
  const cleanGroup = initialGroupId?.trim() || null;
  if (cleanGroup) return { scope: 'group', id: cleanGroup };
  const cleanPeer = initialPeerId?.trim() || null;
  if (cleanPeer) return { scope: 'dm', id: cleanPeer };
  return null;
}

export function useChatSession({
  currentUser,
  initialPeerId,
  initialGroupId = null,
  initialContextRef = null,
  isMobile,
  onUnreadChange,
}: UseChatSessionOptions) {
  const initialTarget = resolveInitialTarget(initialPeerId, initialGroupId);
  const initialDrafts = useMemo(() => loadChatDrafts(), []);

  const [threadsStatus, setThreadsStatus] = useState<'loading' | 'error' | 'ready'>('loading');
  const [threads, setThreads] = useState<ChatThread[]>([]);
  const [groupThreads, setGroupThreads] = useState<ChatGroupThread[]>([]);
  const [threadsError, setThreadsError] = useState('');
  const [unreadTotal, setUnreadTotal] = useState(0);

  const [activeTarget, setActiveTarget] = useState<ChatTarget | null>(initialTarget);
  const [mobilePane, setMobilePane] = useState<'list' | 'thread'>(
    initialTarget ? 'thread' : 'list',
  );

  const [messagesStatus, setMessagesStatus] = useState<'idle' | 'loading' | 'error' | 'ready'>(
    'idle',
  );
  const [messagesError, setMessagesError] = useState('');
  const [activePeer, setActivePeer] = useState<ChatPeer | null>(null);
  const [activeGroup, setActiveGroup] = useState<ChatGroupInfo | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const [draft, setDraft] = useState(() =>
    initialTarget ? initialDrafts[chatTargetKey(initialTarget)] ?? '' : '',
  );
  const [pendingContextRef, setPendingContextRef] = useState<ChatContextRef | null>(
    initialContextRef,
  );
  const [pendingMentions, setPendingMentions] = useState<ChatMention[]>([]);
  const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
  const [editingMsg, setEditingMsg] = useState<ChatMessage | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [typingByKey, setTypingByKey] = useState<Record<string, TypingUserEntry[]>>({});
  const [reloadThreadsToken, setReloadThreadsToken] = useState(0);
  const [reloadMessagesToken, setReloadMessagesToken] = useState(0);

  const timelineRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const onUnreadChangeRef = useRef(onUnreadChange);
  onUnreadChangeRef.current = onUnreadChange;

  const activeTargetRef = useRef<ChatTarget | null>(activeTarget);
  activeTargetRef.current = activeTarget;

  const draftRef = useRef(draft);
  draftRef.current = draft;

  const threadsRef = useRef(threads);
  threadsRef.current = threads;

  const groupThreadsRef = useRef(groupThreads);
  groupThreadsRef.current = groupThreads;

  const isMountedRef = useRef(true);

  const mobilePaneRef = useRef(mobilePane);
  mobilePaneRef.current = mobilePane;

  const isMobileRef = useRef(isMobile);
  isMobileRef.current = isMobile;

  const currentUserIdRef = useRef(currentUser?.id ?? null);
  currentUserIdRef.current = currentUser?.id ?? null;

  const draftsByKeyRef = useRef<Record<string, string>>({ ...initialDrafts });
  const pendingScrollActionRef = useRef<PendingScrollAction>(null);

  const activeTargetKey = activeTarget ? chatTargetKey(activeTarget) : null;
  const selectedPeerId = activeTarget?.scope === 'dm' ? activeTarget.id : null;
  const selectedGroupId = activeTarget?.scope === 'group' ? activeTarget.id : null;

  const {
    pendingFiles,
    isDraggingFiles,
    addFilesToPending,
    removePendingFile,
    clearPendingFiles,
    handleStageDragOver,
    handleStageDragLeave,
    handleStageDrop,
  } = useChatAttachments({
    activeTargetKey,
    isEditing: Boolean(editingMsg),
    onError: setSendError,
  });

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const persistDraftForKey = useCallback((key: string, value: string) => {
    if (value.length > 0) {
      draftsByKeyRef.current[key] = value;
    } else {
      delete draftsByKeyRef.current[key];
    }
    draftsByKeyRef.current = saveChatDraft(key, value);
  }, []);

  // Sync external initialPeerId / initialGroupId changes.
  const externalTargetScope = initialTarget?.scope ?? null;
  const externalTargetId = initialTarget?.id ?? null;
  useEffect(() => {
    if (!externalTargetScope || !externalTargetId) return;
    const nextTarget: ChatTarget = { scope: externalTargetScope, id: externalTargetId };
    if (!sameChatTarget(activeTargetRef.current, nextTarget)) {
      if (activeTargetRef.current) {
        persistDraftForKey(chatTargetKey(activeTargetRef.current), draftRef.current);
      }
      setActiveTarget(nextTarget);
      setDraft(draftsByKeyRef.current[chatTargetKey(nextTarget)] ?? '');
      setSendError('');
      setReplyingTo(null);
      setEditingMsg(null);
      setPendingMentions([]);
      clearPendingFiles();
    }
    setMobilePane('thread');
  }, [externalTargetScope, externalTargetId, clearPendingFiles, persistDraftForKey]);

  // Sync external initialContextRef when navigated into chat with context query params.
  const initialCtxSerialized = initialContextRef ? JSON.stringify(initialContextRef) : '';
  useEffect(() => {
    if (!initialContextRef) return;
    setPendingContextRef(initialContextRef);
  }, [initialCtxSerialized]);

  const { wsConnected, sendTyping, refreshThreadsLight } = useChatSync({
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
  });

  // Load saved draft when activeTarget auto-selects on first mount.
  const prevTargetKeyRef = useRef<string | null>(activeTargetKey);
  useEffect(() => {
    if (prevTargetKeyRef.current === activeTargetKey) return;
    prevTargetKeyRef.current = activeTargetKey;
    if (activeTargetKey && !editingMsg) {
      setDraft(draftsByKeyRef.current[activeTargetKey] ?? '');
    }
  }, [activeTargetKey, editingMsg]);

  const selectedThread = useMemo(
    () => (selectedPeerId ? threads.find((item) => item.peerId === selectedPeerId) ?? null : null),
    [threads, selectedPeerId],
  );

  const selectedGroupThread = useMemo(
    () =>
      selectedGroupId
        ? groupThreads.find((item) => item.groupId === selectedGroupId) ?? null
        : null,
    [groupThreads, selectedGroupId],
  );

  const headerPeer = useMemo<ChatHeaderPeer | null>(() => {
    if (activeTarget?.scope !== 'dm') return null;
    if (activePeer && activePeer.id) {
      return { name: activePeer.fullName, role: activePeer.role, grade: activePeer.grade };
    }
    if (selectedThread) {
      return {
        name: selectedThread.peerName,
        role: selectedThread.peerRole,
        grade: selectedThread.peerGrade,
      };
    }
    return null;
  }, [activeTarget?.scope, activePeer, selectedThread]);

  const headerGroup = useMemo(() => {
    if (activeTarget?.scope !== 'group') return null;
    if (activeGroup && activeGroup.id) {
      return {
        id: activeGroup.id,
        name: activeGroup.name,
        teacherId: activeGroup.teacherId,
        teacherName: activeGroup.teacherName,
        memberCount:
          selectedGroupThread?.memberCount ??
          activeGroup.members.filter((m) => m.role === 'student').length,
        members: activeGroup.members,
      };
    }
    if (selectedGroupThread) {
      return {
        id: selectedGroupThread.groupId,
        name: selectedGroupThread.groupName,
        teacherId: selectedGroupThread.teacherId,
        teacherName: selectedGroupThread.teacherName,
        memberCount: selectedGroupThread.memberCount,
        members: selectedGroupThread.members,
      };
    }
    return null;
  }, [activeTarget?.scope, activeGroup, selectedGroupThread]);

  const typingUsers = useMemo(() => {
    if (!activeTargetKey) return [];
    const now = Date.now();
    return (typingByKey[activeTargetKey] ?? []).filter((entry) => entry.expiresAt > now);
  }, [typingByKey, activeTargetKey]);

  const latestReadOwnMessageId = useMemo(() => {
    if (!currentUser || activeTarget?.scope === 'group') return null;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const msg = messages[i];
      if (msg.senderId === currentUser.id && msg.readAt && !msg.deletedAt) {
        return msg.id;
      }
    }
    return null;
  }, [messages, currentUser, activeTarget?.scope]);

  const updateDraft = useCallback(
    (nextVal: string, clearError = false) => {
      setDraft(nextVal);
      if (activeTargetRef.current && !editingMsg) {
        persistDraftForKey(chatTargetKey(activeTargetRef.current), nextVal);
        if (nextVal.trim().length > 0) {
          sendTyping(activeTargetRef.current);
        }
      }
      if (clearError && sendError) setSendError('');
    },
    [editingMsg, persistDraftForKey, sendError, sendTyping],
  );

  const addPendingMention = useCallback((mention: ChatMention) => {
    setPendingMentions((prev) => {
      if (prev.some((m) => m.userId === mention.userId)) return prev;
      return [...prev, mention];
    });
  }, []);

  const handleSelectTarget = useCallback(
    (target: ChatTarget) => {
      const current = activeTargetRef.current;
      if (current && !sameChatTarget(current, target) && !editingMsg) {
        persistDraftForKey(chatTargetKey(current), draftRef.current);
      }
      if (!sameChatTarget(current, target)) {
        setActiveTarget(target);
        setDraft(draftsByKeyRef.current[chatTargetKey(target)] ?? '');
        setSendError('');
        setReplyingTo(null);
        setEditingMsg(null);
        setPendingMentions([]);
        setPendingContextRef(null);
        clearPendingFiles();
      }
      setMobilePane('thread');
    },
    [clearPendingFiles, editingMsg, persistDraftForKey],
  );

  const handleSelectThread = useCallback(
    (peerId: string) => {
      handleSelectTarget({ scope: 'dm', id: peerId });
    },
    [handleSelectTarget],
  );

  const handleLoadOlder = async () => {
    if (!activeTarget || loadingOlder || !hasMore || messages.length === 0) return;
    const beforeCursor = resolvePaginationCursor(nextCursor, messages);
    if (!beforeCursor) return;

    const targetSnapshot: ChatTarget = { ...activeTarget };
    const timelineEl = timelineRef.current;
    const prevScrollHeight = timelineEl?.scrollHeight ?? 0;
    const prevScrollTop = timelineEl?.scrollTop ?? 0;

    setLoadingOlder(true);
    try {
      const res = await fetchChatMessages({
        ...(targetSnapshot.scope === 'group'
          ? { groupId: targetSnapshot.id }
          : { peerId: targetSnapshot.id }),
        before: beforeCursor,
        limit: MESSAGES_PAGE_LIMIT,
      });
      if (!sameChatTarget(activeTargetRef.current, targetSnapshot)) return;
      pendingScrollActionRef.current = {
        kind: 'preserve',
        prevScrollHeight,
        prevScrollTop,
      };
      setMessages((prev) => mergeMessages(prev, res.messages));
      setHasMore(res.hasMore);
      setNextCursor(res.nextCursor);
    } catch (err: unknown) {
      if (!sameChatTarget(activeTargetRef.current, targetSnapshot)) return;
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
    if (activeTarget && !editingMsg) {
      persistDraftForKey(chatTargetKey(activeTarget), draft);
    }
    setReplyingTo(null);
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

  const startReplyMessage = (msg: ChatMessage) => {
    setEditingMsg(null);
    setReplyingTo(msg);
    textareaRef.current?.focus();
  };

  const cancelEditOrReply = () => {
    if (editingMsg) {
      setEditingMsg(null);
      setDraft(activeTarget ? draftsByKeyRef.current[chatTargetKey(activeTarget)] ?? '' : '');
    }
    setReplyingTo(null);
    setSendError('');
  };

  const handleToggleReaction = async (messageId: string, reaction: ChatReactionKey) => {
    let previousReactions: ChatMessage['reactions'] | null = null;
    setMessages((prev) => {
      const target = prev.find((m) => m.id === messageId);
      if (target) previousReactions = target.reactions;
      return applyOptimisticReaction(prev, messageId, reaction);
    });
    try {
      const res = await toggleChatReaction(messageId, reaction);
      setMessages((prev) =>
        prev.map((msg) => (msg.id === messageId ? { ...msg, reactions: res.reactions } : msg)),
      );
    } catch (err: unknown) {
      if (previousReactions !== null) {
        const snapshot = previousReactions;
        setMessages((prev) =>
          prev.map((msg) => (msg.id === messageId ? { ...msg, reactions: snapshot } : msg)),
        );
      }
      setSendError(
        err instanceof ApiError ? err.message : 'Не получилось обновить реакцию.',
      );
    }
  };

  const handleDeleteMessage = async (msg: ChatMessage) => {
    try {
      const res = await deleteChatMessage(msg.id);
      setMessages((prev) => prev.map((item) => (item.id === msg.id ? res.message : item)));
      if (editingMsg?.id === msg.id) cancelEditOrReply();
      if (replyingTo?.id === msg.id) setReplyingTo(null);
      refreshThreadsLight();
    } catch (err: unknown) {
      setSendError(
        err instanceof ApiError ? err.message : 'Не получилось удалить сообщение.',
      );
    }
  };

  const handleSend = async () => {
    if (!currentUser || !activeTarget || sending) return;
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
        if (res.message.groupId) {
          setGroupThreads((prev) =>
            prev.map((g) =>
              g.lastMessageId === res.message.id
                ? { ...g, lastMessageBody: res.message.body }
                : g,
            ),
          );
        } else {
          setThreads((prev) =>
            prev.map((t) =>
              t.lastMessageId === res.message.id
                ? { ...t, lastMessageBody: res.message.body }
                : t,
            ),
          );
        }
        setEditingMsg(null);
        setDraft(draftsByKeyRef.current[chatTargetKey(activeTarget)] ?? '');
      } catch (err: unknown) {
        setSendError(
          err instanceof ApiError ? err.message : 'Не получилось сохранить изменения.',
        );
      } finally {
        setSending(false);
      }
      return;
    }

    if (!body && pendingFiles.length === 0 && !pendingContextRef) return;

    const targetSnapshot: ChatTarget = { ...activeTarget };
    const targetKey = chatTargetKey(targetSnapshot);
    const filesToSend = pendingFiles.map((item) => item.file);
    const replyToId = replyingTo?.id ?? null;
    const contextRefToSend = pendingContextRef;
    const mentionsToSend = filterActiveMentions(body, pendingMentions);

    setSending(true);
    setSendError('');

    try {
      const res = await sendChatMessage({
        ...(targetSnapshot.scope === 'group'
          ? { groupId: targetSnapshot.id }
          : { peerId: targetSnapshot.id }),
        body,
        files: filesToSend,
        replyToId,
        contextRef: contextRefToSend,
        mentions: mentionsToSend,
      });
      const sent = res.message;

      if (sameChatTarget(activeTargetRef.current, targetSnapshot)) {
        pendingScrollActionRef.current = { kind: 'bottom' };
        setMessages((prev) => mergeMessages(prev, [sent]));
        setDraft('');
        persistDraftForKey(targetKey, '');
        setReplyingTo(null);
        setPendingContextRef(null);
        setPendingMentions([]);
        clearPendingFiles();
      } else {
        persistDraftForKey(targetKey, '');
      }

      if (targetSnapshot.scope === 'group') {
        const groupExists = groupThreadsRef.current.some(
          (item) => item.groupId === targetSnapshot.id,
        );
        if (!groupExists) {
          refreshThreadsLight();
        } else {
          setGroupThreads((prev) => updateGroupThreadsAfterSend(prev, targetSnapshot.id, sent));
        }
      } else {
        const threadExists = threadsRef.current.some((item) => item.peerId === targetSnapshot.id);
        if (!threadExists) {
          void fetchChatThreads()
            .then((fresh) => {
              if (!isMountedRef.current) return;
              setThreads(fresh.threads);
              setGroupThreads(fresh.groupThreads);
              setUnreadTotal(fresh.unreadTotal);
              onUnreadChangeRef.current?.(fresh.unreadTotal);
            })
            .catch(() => {});
        } else {
          setThreads((prev) => updateThreadsAfterSend(prev, targetSnapshot.id, sent));
        }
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

  const handleSendGroupBroadcast = useCallback(
    async (
      groupId: string,
      payload: { body: string; files?: File[]; contextRef?: ChatContextRef | null },
    ) => {
      const res = await sendGroupBroadcast(groupId, payload);
      refreshThreadsLight();
      return res;
    },
    [refreshThreadsLight],
  );

  return {
    threadsStatus,
    threads,
    groupThreads,
    threadsError,
    unreadTotal,
    activeTarget,
    activeTargetKey,
    selectedPeerId,
    selectedGroupId,
    mobilePane,
    setMobilePane,
    messagesStatus,
    messagesError,
    headerPeer,
    headerGroup,
    typingUsers,
    wsConnected,
    messages,
    hasMore,
    nextCursor,
    loadingOlder,
    latestReadOwnMessageId,
    draft,
    updateDraft,
    pendingFiles,
    pendingContextRef,
    setPendingContextRef,
    pendingMentions,
    addPendingMention,
    isDraggingFiles,
    replyingTo,
    setReplyingTo,
    editingMsg,
    setEditingMsg,
    sending,
    sendError,
    timelineRef,
    textareaRef,
    reloadThreads: () => setReloadThreadsToken((token) => token + 1),
    reloadMessages: () => setReloadMessagesToken((token) => token + 1),
    addFilesToPending,
    removePendingFile,
    handleStageDragOver,
    handleStageDragLeave,
    handleStageDrop,
    handleSelectTarget,
    handleSelectThread,
    handleLoadOlder,
    startEditMessage,
    startReplyMessage,
    cancelEditOrReply,
    handleToggleReaction,
    handleDeleteMessage,
    handleSend,
    handleSendGroupBroadcast,
  };
}
