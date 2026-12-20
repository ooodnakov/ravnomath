import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { MessageSquare } from 'lucide-react';
import type { ChatAttachment, ChatMessage, ChatReactionKey } from '../chatApi';
import { localDayKey } from './chatFormat';
import { ChatMessageItem } from './ChatMessageItem';

export interface ChatMessageListProps {
  timelineRef: RefObject<HTMLDivElement | null>;
  activeTargetKey: string | null;
  editingMsgId: string | null;
  currentUserId: string;
  mode?: 'student' | 'teacher';
  messages: ChatMessage[];
  messagesStatus: 'idle' | 'loading' | 'error' | 'ready';
  messagesError: string;
  hasMore: boolean;
  loadingOlder: boolean;
  latestReadOwnMessageId: string | null;
  jumpToMessageRequest?: { id: string; nonce: number } | null;
  onRetry: () => void;
  onLoadOlder: () => Promise<void> | void;
  onToggleReaction: (messageId: string, reaction: ChatReactionKey) => Promise<void> | void;
  onDeleteMessage: (msg: ChatMessage) => Promise<void> | void;
  onStartEdit: (msg: ChatMessage) => void;
  onReply: (msg: ChatMessage) => void;
  onOpenLightbox: (images: ChatAttachment[], index: number, trigger: HTMLElement) => void;
  onNavigate?: (to: string) => void;
}

export function ChatMessageList({
  timelineRef,
  activeTargetKey,
  editingMsgId,
  currentUserId,
  mode,
  messages,
  messagesStatus,
  messagesError,
  hasMore,
  loadingOlder,
  latestReadOwnMessageId,
  jumpToMessageRequest,
  onRetry,
  onLoadOlder,
  onToggleReaction,
  onDeleteMessage,
  onStartEdit,
  onReply,
  onOpenLightbox,
  onNavigate,
}: ChatMessageListProps) {
  const [reactionPickerMsgId, setReactionPickerMsgId] = useState<string | null>(null);
  const [confirmDeleteMsgId, setConfirmDeleteMsgId] = useState<string | null>(null);
  const [openActionsMsgId, setOpenActionsMsgId] = useState<string | null>(null);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);

  const messageElRefs = useRef<Record<string, HTMLElement | null>>({});
  const copiedTimeoutRef = useRef<number | null>(null);
  const highlightTimeoutRef = useRef<number | null>(null);

  const dismissMenus = () => {
    setReactionPickerMsgId(null);
    setConfirmDeleteMsgId(null);
    setOpenActionsMsgId(null);
  };

  useEffect(() => {
    return () => {
      if (copiedTimeoutRef.current !== null) {
        window.clearTimeout(copiedTimeoutRef.current);
        copiedTimeoutRef.current = null;
      }
      if (highlightTimeoutRef.current !== null) {
        window.clearTimeout(highlightTimeoutRef.current);
        highlightTimeoutRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    setReactionPickerMsgId(null);
    setConfirmDeleteMsgId(null);
    setOpenActionsMsgId(null);
  }, [activeTargetKey, editingMsgId]);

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

  const scrollToMessage = useCallback((messageId: string) => {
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
  }, []);

  useEffect(() => {
    if (!jumpToMessageRequest) return;
    scrollToMessage(jumpToMessageRequest.id);
  }, [jumpToMessageRequest, scrollToMessage]);

  return (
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
          <button type="button" className="btn btn--secondary" onClick={onRetry}>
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
                onClick={() => void onLoadOlder()}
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
                Здесь можно обсудить урок, прикрепить фото тетради или PDF, сослаться на задание
                через / и написать формулы в $...$.
              </p>
            </div>
          ) : (
            messages.map((msg, index) => {
              const isOwn = msg.senderId === currentUserId;
              const prevMsg = index > 0 ? messages[index - 1] : null;
              const currDate = new Date(msg.createdAt);
              const prevDate = prevMsg ? new Date(prevMsg.createdAt) : null;
              const showDateSep =
                !Number.isNaN(currDate.getTime()) &&
                (!prevDate ||
                  Number.isNaN(prevDate.getTime()) ||
                  localDayKey(currDate) !== localDayKey(prevDate));
              const showSenderName =
                Boolean(msg.groupId) &&
                !isOwn &&
                (showDateSep || !prevMsg || prevMsg.senderId !== msg.senderId);
              const pickerOpen = reactionPickerMsgId === msg.id;
              const deleteConfirmOpen = confirmDeleteMsgId === msg.id;
              const actionsOpen =
                openActionsMsgId === msg.id || pickerOpen || deleteConfirmOpen;

              return (
                <ChatMessageItem
                  key={msg.id}
                  msg={msg}
                  isOwn={isOwn}
                  mode={mode}
                  showSenderName={showSenderName}
                  showDateSep={showDateSep}
                  isLatestReadOwn={isOwn && msg.id === latestReadOwnMessageId}
                  pickerOpen={pickerOpen}
                  deleteConfirmOpen={deleteConfirmOpen}
                  actionsOpen={actionsOpen}
                  isCopied={copiedMsgId === msg.id}
                  isHighlighted={highlightedMsgId === msg.id}
                  setArticleRef={(el) => {
                    messageElRefs.current[msg.id] = el;
                  }}
                  onScrollToMessage={scrollToMessage}
                  onOpenLightbox={(images, imgIdx, trigger) => {
                    dismissMenus();
                    onOpenLightbox(images, imgIdx, trigger);
                  }}
                  onNavigate={onNavigate}
                  onToggleActions={() => {
                    if (actionsOpen) {
                      dismissMenus();
                    } else {
                      setReactionPickerMsgId(null);
                      setConfirmDeleteMsgId(null);
                      setOpenActionsMsgId(msg.id);
                    }
                  }}
                  onToggleReactionPicker={() => {
                    setConfirmDeleteMsgId(null);
                    setReactionPickerMsgId((prev) => (prev === msg.id ? null : msg.id));
                  }}
                  onToggleReaction={(reaction) => {
                    setReactionPickerMsgId(null);
                    setOpenActionsMsgId(null);
                    void onToggleReaction(msg.id, reaction);
                  }}
                  onReply={() => {
                    dismissMenus();
                    onReply(msg);
                  }}
                  onCopy={() => {
                    setOpenActionsMsgId(null);
                    void handleCopyMessage(msg);
                  }}
                  onStartEdit={() => {
                    dismissMenus();
                    onStartEdit(msg);
                  }}
                  onRequestDelete={() => {
                    setReactionPickerMsgId(null);
                    setConfirmDeleteMsgId(msg.id);
                  }}
                  onConfirmDelete={() => {
                    dismissMenus();
                    void onDeleteMessage(msg);
                  }}
                  onCancelDelete={() => {
                    setConfirmDeleteMsgId(null);
                    setOpenActionsMsgId(null);
                  }}
                />
              );
            })
          )}
        </>
      )}
    </div>
  );
}
