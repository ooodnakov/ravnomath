import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ChangeEvent, ClipboardEvent, FormEvent, KeyboardEvent, RefObject } from 'react';
import {
  Check,
  FileText,
  Paperclip,
  Pencil,
  Reply,
  SendHorizontal,
  Sigma,
  X,
} from 'lucide-react';
import { MathText } from '../../math/MathText';
import type {
  ChatContextRef,
  ChatMention,
  ChatMentionCandidate,
  ChatMessage,
} from '../chatApi';
import { ChatComposerPopover } from './ChatComposerPopover';
import type { ComposerPopoverItem } from './ChatComposerPopover';
import { ChatContextCard } from './ChatContextCard';
import {
  CHAT_MATH_SNIPPETS,
  MAX_PENDING_FILES,
  applyTriggerReplacement,
  collapseSnippet,
  detectComposerTrigger,
  formatBytes,
  hasMathFormula,
  insertMathSnippet,
} from './chatFormat';
import type {
  ChatQuickTemplate,
  ComposerTrigger,
  MathSnippetSpec,
  PendingFileItem,
} from './chatFormat';

export interface ChatComposerProps {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  activeTargetKey: string | null;
  selectedPeerId: string | null;
  selectedGroupId: string | null;
  mobilePane: 'list' | 'thread';
  isMobile: boolean;
  isStaff: boolean;
  currentUserId: string;
  messages: ChatMessage[];
  draft: string;
  pendingFiles: PendingFileItem[];
  pendingContextRef: ChatContextRef | null;
  editingMsg: ChatMessage | null;
  replyingTo: ChatMessage | null;
  sending: boolean;
  sendError: string;
  onDraftChange: (value: string, clearError?: boolean) => void;
  onAddFiles: (files: File[]) => void;
  onRemovePendingFile: (id: string) => void;
  onSetContextRef: (ref: ChatContextRef | null) => void;
  onAddMention: (mention: ChatMention) => void;
  onSwitchToPeer: (peerId: string) => void;
  onClearEditing: () => void;
  onCancelEditOrReply: () => void;
  onCancelReply: () => void;
  onStartEditMessage: (msg: ChatMessage) => void;
  onSend: () => Promise<void> | void;
}

export function ChatComposer({
  textareaRef,
  activeTargetKey,
  selectedPeerId,
  selectedGroupId,
  mobilePane,
  isMobile,
  isStaff,
  currentUserId,
  messages,
  draft,
  pendingFiles,
  pendingContextRef,
  editingMsg,
  replyingTo,
  sending,
  sendError,
  onDraftChange,
  onAddFiles,
  onRemovePendingFile,
  onSetContextRef,
  onAddMention,
  onSwitchToPeer,
  onClearEditing,
  onCancelEditOrReply,
  onCancelReply,
  onStartEditMessage,
  onSend,
}: ChatComposerProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [mathBarOpen, setMathBarOpen] = useState(false);
  const [cursorPos, setCursorPos] = useState<number>(draft.length);
  const [popoverDismissedFor, setPopoverDismissedFor] = useState<string | null>(null);
  const [popoverActiveIndex, setPopoverActiveIndex] = useState(0);
  const [popoverItems, setPopoverItems] = useState<ComposerPopoverItem[]>([]);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = '0px';
    const scrollHeight = el.scrollHeight;
    const nextHeight = Math.min(Math.max(scrollHeight, 44), 144);
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = scrollHeight > 144 ? 'auto' : 'hidden';
  }, [draft, activeTargetKey, mobilePane, textareaRef]);

  // Reset popover state when switching conversations or entering edit mode.
  useEffect(() => {
    setPopoverDismissedFor(null);
    setPopoverActiveIndex(0);
    setPopoverItems([]);
  }, [activeTargetKey, editingMsg?.id]);

  const rawTrigger: ComposerTrigger | null = editingMsg
    ? null
    : detectComposerTrigger(draft, cursorPos);
  const triggerKey = rawTrigger
    ? `${rawTrigger.kind}:${rawTrigger.start}:${rawTrigger.query}`
    : null;
  const activeTrigger =
    rawTrigger && triggerKey !== popoverDismissedFor ? rawTrigger : null;

  useEffect(() => {
    setPopoverActiveIndex(0);
  }, [triggerKey]);

  const syncCursorFromInput = () => {
    const el = textareaRef.current;
    if (el) {
      setCursorPos(el.selectionStart ?? draft.length);
    }
  };

  const applyDraftWithCursor = useCallback(
    (nextText: string, nextCursor: number) => {
      onDraftChange(nextText, true);
      setCursorPos(nextCursor);
      setPopoverDismissedFor(null);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextCursor, nextCursor);
        }
      });
    },
    [onDraftChange, textareaRef],
  );

  const handleSelectMention = useCallback(
    (candidate: ChatMentionCandidate) => {
      if (!activeTrigger || activeTrigger.kind !== 'mention') return;
      const { text, cursor } = applyTriggerReplacement(
        draft,
        activeTrigger,
        `@${candidate.fullName} `,
      );
      onAddMention({ userId: candidate.id, fullName: candidate.fullName });
      applyDraftWithCursor(text, cursor);
    },
    [activeTrigger, applyDraftWithCursor, draft, onAddMention],
  );

  const handleSelectEntity = useCallback(
    (contextRef: ChatContextRef) => {
      if (!activeTrigger || activeTrigger.kind !== 'slash') return;
      const { text, cursor } = applyTriggerReplacement(draft, activeTrigger, '');
      onSetContextRef(contextRef);
      applyDraftWithCursor(text, cursor);
    },
    [activeTrigger, applyDraftWithCursor, draft, onSetContextRef],
  );

  const handleSelectTemplate = useCallback(
    (template: ChatQuickTemplate) => {
      if (!activeTrigger || activeTrigger.kind !== 'slash') return;
      const { text, cursor } = applyTriggerReplacement(draft, activeTrigger, template.text);
      applyDraftWithCursor(text, cursor);
    },
    [activeTrigger, applyDraftWithCursor, draft],
  );

  const handleSwitchPeerFromMention = useCallback(
    (peerId: string) => {
      setPopoverDismissedFor(triggerKey);
      onSwitchToPeer(peerId);
    },
    [onSwitchToPeer, triggerKey],
  );

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = '';
    if (files.length > 0) {
      onClearEditing();
      onAddFiles(files);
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
      onAddFiles(files);
    }
  };

  const handleInsertSnippet = (snippet: MathSnippetSpec) => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? draft.length;
    const end = el?.selectionEnd ?? draft.length;
    const { text, cursor } = insertMathSnippet(draft, start, end, snippet);
    applyDraftWithCursor(text, cursor);
  };

  const handleComposerSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void onSend();
  };

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (activeTrigger) {
      if (event.key === 'Escape') {
        event.preventDefault();
        setPopoverDismissedFor(triggerKey);
        return;
      }
      if (event.key === 'ArrowDown' && popoverItems.length > 0) {
        event.preventDefault();
        setPopoverActiveIndex((prev) => (prev + 1) % popoverItems.length);
        return;
      }
      if (event.key === 'ArrowUp' && popoverItems.length > 0) {
        event.preventDefault();
        setPopoverActiveIndex((prev) => (prev - 1 + popoverItems.length) % popoverItems.length);
        return;
      }
      if (
        (event.key === 'Enter' || event.key === 'Tab') &&
        !event.shiftKey &&
        !event.nativeEvent.isComposing &&
        popoverItems.length > 0
      ) {
        const chosen = popoverItems[popoverActiveIndex] ?? popoverItems[0];
        if (chosen) {
          event.preventDefault();
          if (chosen.kind === 'mention') {
            handleSelectMention(chosen.candidate);
          } else if (chosen.kind === 'entity') {
            handleSelectEntity(chosen.entity.contextRef);
          } else {
            handleSelectTemplate(chosen.template);
          }
          return;
        }
      }
    }

    if (event.key === 'Escape' && (editingMsg || replyingTo)) {
      event.preventDefault();
      onCancelEditOrReply();
      return;
    }

    if (
      event.key === 'ArrowUp' &&
      !draft &&
      !editingMsg &&
      pendingFiles.length === 0
    ) {
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        const candidate = messages[i];
        if (candidate.senderId === currentUserId && !candidate.deletedAt) {
          event.preventDefault();
          onStartEditMessage(candidate);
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
      void onSend();
    }
  };

  const showMathPreview = hasMathFormula(draft);
  const canSubmit = editingMsg
    ? Boolean(draft.trim()) || editingMsg.attachments.length > 0
    : Boolean(draft.trim()) || pendingFiles.length > 0 || Boolean(pendingContextRef);

  return (
    <form className="chat-composer" onSubmit={handleComposerSubmit}>
      {activeTrigger ? (
        <ChatComposerPopover
          trigger={activeTrigger}
          peerId={selectedPeerId}
          groupId={selectedGroupId}
          isStaff={isStaff}
          activeIndex={popoverActiveIndex}
          onActiveIndexChange={setPopoverActiveIndex}
          onItemsChange={setPopoverItems}
          onSelectMention={handleSelectMention}
          onSwitchToPeer={handleSwitchPeerFromMention}
          onSelectEntity={handleSelectEntity}
          onSelectTemplate={handleSelectTemplate}
          onClose={() => setPopoverDismissedFor(triggerKey)}
        />
      ) : null}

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
            onClick={onCancelEditOrReply}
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
            onClick={onCancelReply}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {!editingMsg && pendingContextRef ? (
        <ChatContextCard
          contextRef={pendingContextRef}
          variant="composer"
          onRemove={() => onSetContextRef(null)}
        />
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
                onClick={() => onRemovePendingFile(item.id)}
              >
                <span className="chat-pending-item__remove-visual">
                  <X size={14} aria-hidden="true" />
                </span>
              </button>
            </div>
          ))}
        </div>
      ) : null}

      {mathBarOpen ? (
        <div className="chat-math-bar" role="toolbar" aria-label="Быстрые формулы">
          {CHAT_MATH_SNIPPETS.map((snippet) => (
            <button
              key={snippet.id}
              type="button"
              className="chat-math-bar__btn"
              title={snippet.title}
              aria-label={snippet.title}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handleInsertSnippet(snippet)}
            >
              <span className="chat-math-bar__visual">{snippet.label}</span>
            </button>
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
          data-active={mathBarOpen || undefined}
          aria-expanded={mathBarOpen}
          disabled={sending}
          title="Панель формул LaTeX"
          aria-label="Панель формул LaTeX"
          onClick={() => setMathBarOpen((prev) => !prev)}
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
                : 'Напишите сообщение… (@ — упомянуть, / — прикрепить урок или задание)'
          }
          value={draft}
          readOnly={sending}
          onChange={(event) => {
            onDraftChange(event.target.value, true);
            setCursorPos(event.target.selectionStart ?? event.target.value.length);
            setPopoverDismissedFor(null);
          }}
          onClick={syncCursorFromInput}
          onKeyUp={syncCursorFromInput}
          onSelect={syncCursorFromInput}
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
        Формулы в <code>$...$</code> · <code>@</code> упоминание · <code>/</code> урок, задание или
        доска
        <span className="chat-composer__hint-keys">
          {' '}
          · Enter — отправить, ↑ — редактировать последнее
        </span>
      </p>
    </form>
  );
}
