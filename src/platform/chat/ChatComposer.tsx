import { useLayoutEffect, useRef } from 'react';
import type { ChangeEvent, ClipboardEvent, FormEvent, KeyboardEvent, RefObject } from 'react';
import { Check, FileText, Paperclip, Pencil, Reply, SendHorizontal, Sigma, X } from 'lucide-react';
import { MathText } from '../../math/MathText';
import type { ChatMessage } from '../chatApi';
import {
  MAX_PENDING_FILES,
  collapseSnippet,
  formatBytes,
  hasMathFormula,
} from './chatFormat';
import type { PendingFileItem } from './chatFormat';

export interface ChatComposerProps {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  selectedPeerId: string | null;
  mobilePane: 'list' | 'thread';
  isMobile: boolean;
  currentUserId: string;
  messages: ChatMessage[];
  draft: string;
  pendingFiles: PendingFileItem[];
  editingMsg: ChatMessage | null;
  replyingTo: ChatMessage | null;
  sending: boolean;
  sendError: string;
  onDraftChange: (value: string, clearError?: boolean) => void;
  onAddFiles: (files: File[]) => void;
  onRemovePendingFile: (id: string) => void;
  onClearEditing: () => void;
  onCancelEditOrReply: () => void;
  onCancelReply: () => void;
  onStartEditMessage: (msg: ChatMessage) => void;
  onSend: () => Promise<void> | void;
}

export function ChatComposer({
  textareaRef,
  selectedPeerId,
  mobilePane,
  isMobile,
  currentUserId,
  messages,
  draft,
  pendingFiles,
  editingMsg,
  replyingTo,
  sending,
  sendError,
  onDraftChange,
  onAddFiles,
  onRemovePendingFile,
  onClearEditing,
  onCancelEditOrReply,
  onCancelReply,
  onStartEditMessage,
  onSend,
}: ChatComposerProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = '0px';
    const scrollHeight = el.scrollHeight;
    const nextHeight = Math.min(Math.max(scrollHeight, 44), 144);
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = scrollHeight > 144 ? 'auto' : 'hidden';
  }, [draft, selectedPeerId, mobilePane, textareaRef]);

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

  const handleInsertFormula = () => {
    const el = textareaRef.current;
    if (!el) {
      onDraftChange(`${draft}$ $`);
      return;
    }
    const start = el.selectionStart ?? draft.length;
    const end = el.selectionEnd ?? draft.length;
    const selected = draft.slice(start, end);
    const wrapped = selected ? `$${selected}$` : '$$';
    const next = `${draft.slice(0, start)}${wrapped}${draft.slice(end)}`;
    onDraftChange(next);
    requestAnimationFrame(() => {
      el.focus();
      const cursorPos = selected ? start + wrapped.length : start + 1;
      el.setSelectionRange(cursorPos, cursorPos);
    });
  };

  const handleComposerSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void onSend();
  };

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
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
    : Boolean(draft.trim()) || pendingFiles.length > 0;

  return (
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
          onChange={(event) => onDraftChange(event.target.value, true)}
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
  );
}
