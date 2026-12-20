import { useEffect, useId, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { FileText, Paperclip, SendHorizontal, Users, X } from 'lucide-react';
import { ApiError } from '../../api';
import { MathText } from '../../math/MathText';
import type { ChatContextRef, SendGroupBroadcastResponse } from '../chatApi';
import {
  ALLOWED_MIME_TYPES,
  MAX_FILE_BYTES,
  MAX_PENDING_FILES,
  MAX_TOTAL_FILE_BYTES,
  formatBytes,
  formatStudentCount,
  hasMathFormula,
} from './chatFormat';

export interface ChatGroupBroadcastModalProps {
  groupId: string;
  groupName: string;
  memberCount: number;
  initialContextRef?: ChatContextRef | null;
  onClose: () => void;
  onSendBroadcast: (
    groupId: string,
    payload: { body: string; files?: File[]; contextRef?: ChatContextRef | null },
  ) => Promise<SendGroupBroadcastResponse>;
}

export function ChatGroupBroadcastModal({
  groupId,
  groupName,
  memberCount,
  initialContextRef = null,
  onClose,
  onSendBroadcast,
}: ChatGroupBroadcastModalProps) {
  const titleId = useId();
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [sentResult, setSentResult] = useState<number | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    textareaRef.current?.focus();
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !sending) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, sending]);

  const handleFilesChange = (event: ChangeEvent<HTMLInputElement>) => {
    const incoming = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = '';
    if (incoming.length === 0) return;

    let totalBytes = files.reduce((sum, f) => sum + f.size, 0);
    const added: File[] = [];
    let err = '';

    for (const file of incoming) {
      if (files.length + added.length >= MAX_PENDING_FILES) {
        err = `Можно прикрепить не более ${MAX_PENDING_FILES} файлов.`;
        break;
      }
      if (file.size > MAX_FILE_BYTES) {
        err = `Файл «${file.name}» больше 15 МБ.`;
        continue;
      }
      if (totalBytes + file.size > MAX_TOTAL_FILE_BYTES) {
        err = 'Общий размер файлов не должен превышать 20 МБ.';
        continue;
      }
      const mime = file.type.toLowerCase();
      if (mime && !ALLOWED_MIME_TYPES.has(mime)) {
        err = 'Допускаются только изображения JPEG, PNG, WebP или PDF.';
        continue;
      }
      totalBytes += file.size;
      added.push(file);
    }

    setError(err);
    if (added.length > 0) {
      setFiles((prev) => [...prev, ...added]);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleanBody = body.trim();
    if (!cleanBody && files.length === 0) {
      setError('Напишите сообщение или прикрепите файл.');
      return;
    }
    setSending(true);
    setError('');
    try {
      const res = await onSendBroadcast(groupId, {
        body: cleanBody,
        files,
        contextRef: initialContextRef,
      });
      setSentResult(res.sentCount);
      setBody('');
      setFiles([]);
    } catch (err: unknown) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Не получилось отправить рассылку. Попробуйте ещё раз.',
      );
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      className="chat-modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !sending) onClose();
      }}
    >
      <div
        className="sheet chat-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="chat-modal__head">
          <div className="chat-modal__head-info">
            <h2 id={titleId} className="chat-modal__title">
              Рассылка в личку
            </h2>
            <p className="chat-modal__sub">
              <Users size={14} aria-hidden="true" />
              <span>
                {groupName} · {formatStudentCount(memberCount)}
              </span>
            </p>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="Закрыть окно рассылки"
            disabled={sending}
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <p className="chat-modal__desc">
          Каждый ученик этой группы получит отдельное личное сообщение от вас. Ответы придут в
          личные диалоги.
        </p>

        {error ? (
          <div className="notice notice--error" role="alert">
            {error}
          </div>
        ) : null}

        {sentResult !== null ? (
          <div className="chat-modal__done">
            <div className="notice notice--success" role="status">
              Рассылка отправлена. Получателей: {sentResult}.
            </div>
            <div className="chat-modal__actions">
              <button type="button" className="btn" onClick={onClose}>
                Готово
              </button>
            </div>
          </div>
        ) : (
          <form className="chat-modal__form" onSubmit={handleSubmit}>
            <label className="sr-only" htmlFor={`${titleId}-body`}>
              Текст рассылки
            </label>
            <textarea
              id={`${titleId}-body`}
              ref={textareaRef}
              rows={4}
              className="chat-modal__textarea"
              placeholder="Напишите сообщение для всех учеников группы…"
              value={body}
              disabled={sending}
              onChange={(event) => {
                setBody(event.target.value);
                if (error) setError('');
              }}
            />

            {hasMathFormula(body) ? (
              <div className="chat-composer__math-preview" aria-live="polite">
                <span className="chat-composer__math-preview-label">Предпросмотр формулы</span>
                <MathText text={body} />
              </div>
            ) : null}

            {files.length > 0 ? (
              <div className="chat-modal__files">
                {files.map((file, idx) => (
                  <div key={`${file.name}-${idx}`} className="chat-modal__file-chip">
                    <FileText size={14} aria-hidden="true" />
                    <span className="chat-modal__file-name">{file.name}</span>
                    <span className="meta num">{formatBytes(file.size)}</span>
                    <button
                      type="button"
                      className="chat-modal__file-remove"
                      aria-label={`Убрать файл ${file.name}`}
                      onClick={() =>
                        setFiles((prev) => prev.filter((_, i) => i !== idx))
                      }
                    >
                      <X size={14} aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            ) : null}

            <div className="chat-modal__footer">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="image/jpeg,image/png,image/webp,application/pdf"
                className="sr-only"
                onChange={handleFilesChange}
              />
              <button
                type="button"
                className="btn btn--secondary"
                disabled={sending || files.length >= MAX_PENDING_FILES}
                onClick={() => fileInputRef.current?.click()}
              >
                <Paperclip size={16} aria-hidden="true" />
                <span>Прикрепить файл</span>
              </button>

              <div className="chat-modal__actions">
                <button
                  type="button"
                  className="btn btn--quiet"
                  disabled={sending}
                  onClick={onClose}
                >
                  Отмена
                </button>
                <button
                  type="submit"
                  className="btn"
                  disabled={sending || (!body.trim() && files.length === 0)}
                >
                  <SendHorizontal size={16} aria-hidden="true" />
                  <span>{sending ? 'Отправляем…' : 'Отправить всем'}</span>
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
