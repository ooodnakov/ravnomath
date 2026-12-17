import { useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../../api';
import {
  deleteChatMessage,
  editChatMessage,
  fetchChatMessages,
  fetchChatThreads,
  sendChatMessage,
  toggleChatReaction,
} from '../chatApi';
import type { ChatMessage, ChatPeer, ChatReactionKey, ChatThread } from '../chatApi';
import {
  MESSAGES_PAGE_LIMIT,
  applyOptimisticReaction,
  mergeMessages,
  updateThreadsAfterSend,
} from './chatFormat';
import type { ChatCurrentUser, ChatHeaderPeer } from './chatFormat';
import { useChatAttachments } from './useChatAttachments';
import { useChatSync } from './useChatSync';
import type { PendingScrollAction } from './useChatSync';

interface UseChatSessionOptions {
  currentUser: ChatCurrentUser | null;
  initialPeerId: string | null;
  isMobile: boolean;
  onUnreadChange?: (total: number) => void;
}

export function useChatSession({
  currentUser,
  initialPeerId,
  isMobile,
  onUnreadChange,
}: UseChatSessionOptions) {
  const cleanInitialPeerId = initialPeerId?.trim() || null;

  const [threadsStatus, setThreadsStatus] = useState<'loading' | 'error' | 'ready'>('loading');
  const [threads, setThreads] = useState<ChatThread[]>([]);
  const [threadsError, setThreadsError] = useState('');
  const [unreadTotal, setUnreadTotal] = useState(0);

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
  const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
  const [editingMsg, setEditingMsg] = useState<ChatMessage | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [reloadThreadsToken, setReloadThreadsToken] = useState(0);
  const [reloadMessagesToken, setReloadMessagesToken] = useState(0);

  const timelineRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const onUnreadChangeRef = useRef(onUnreadChange);
  onUnreadChangeRef.current = onUnreadChange;

  const selectedPeerIdRef = useRef(selectedPeerId);
  selectedPeerIdRef.current = selectedPeerId;

  const draftRef = useRef(draft);
  draftRef.current = draft;

  const threadsRef = useRef(threads);
  threadsRef.current = threads;

  const isMountedRef = useRef(true);

  const mobilePaneRef = useRef(mobilePane);
  mobilePaneRef.current = mobilePane;

  const isMobileRef = useRef(isMobile);
  isMobileRef.current = isMobile;

  const currentUserIdRef = useRef(currentUser?.id ?? null);
  currentUserIdRef.current = currentUser?.id ?? null;

  const draftsByPeerRef = useRef<Record<string, string>>({});
  const pendingScrollActionRef = useRef<PendingScrollAction>(null);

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
    selectedPeerId,
    isEditing: Boolean(editingMsg),
    onError: setSendError,
  });

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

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
      clearPendingFiles();
    }
    setMobilePane('thread');
  }, [cleanInitialPeerId, clearPendingFiles]);

  useChatSync({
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
  });

  const selectedThread = useMemo(
    () => (selectedPeerId ? threads.find((item) => item.peerId === selectedPeerId) ?? null : null),
    [threads, selectedPeerId],
  );

  const headerPeer = useMemo<ChatHeaderPeer | null>(() => {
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
  }, [activePeer, selectedThread]);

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

  const updateDraft = (nextVal: string, clearError = false) => {
    setDraft(nextVal);
    if (selectedPeerId && !editingMsg) {
      draftsByPeerRef.current[selectedPeerId] = nextVal;
    }
    if (clearError && sendError) setSendError('');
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
      setDraft(selectedPeerId ? draftsByPeerRef.current[selectedPeerId] ?? '' : '');
    }
    setReplyingTo(null);
    setSendError('');
  };

  const handleToggleReaction = async (messageId: string, reaction: ChatReactionKey) => {
    setMessages((prev) => applyOptimisticReaction(prev, messageId, reaction));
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
    try {
      const res = await deleteChatMessage(msg.id);
      setMessages((prev) => prev.map((item) => (item.id === msg.id ? res.message : item)));
      if (editingMsg?.id === msg.id) cancelEditOrReply();
      if (replyingTo?.id === msg.id) setReplyingTo(null);
      void fetchChatThreads()
        .then((fresh) => {
          if (!isMountedRef.current) return;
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
        setThreads((prev) => updateThreadsAfterSend(prev, targetPeerId, sent));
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

  return {
    threadsStatus,
    threads,
    threadsError,
    unreadTotal,
    selectedPeerId,
    mobilePane,
    setMobilePane,
    messagesStatus,
    messagesError,
    headerPeer,
    messages,
    hasMore,
    loadingOlder,
    latestReadOwnMessageId,
    draft,
    updateDraft,
    pendingFiles,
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
    handleSelectThread,
    handleLoadOlder,
    startEditMessage,
    startReplyMessage,
    cancelEditOrReply,
    handleToggleReaction,
    handleDeleteMessage,
    handleSend,
  };
}
