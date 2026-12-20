import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { Camera, Send, X } from 'lucide-react';
import { AppSelect } from '../components/AppSelect';
import type { AppSelectOption } from '../components/AppSelect';
import { showToast } from '../components/AppToaster';
import { ApiError, isAbortError } from '../http';
import { fetchChatThreads, sendChatMessage } from '../platform/chatApi';
import type { ChatContextRef, ChatGroupThread, ChatThread } from '../platform/chatApi';

export interface SnapshotTargetHint {
  peerId: string | null;
  groupId: string | null;
  label: string;
}

export interface WhiteboardSnapshotDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  boardId: string;
  boardTitle: string;
  boardUrl: string;
  blob: Blob | null;
  defaultTarget: SnapshotTargetHint;
  onSent?: () => void;
}

function encodeTarget(scope: 'dm' | 'group', id: string): string {
  return `${scope}:${id}`;
}

function decodeTarget(value: string): { scope: 'dm' | 'group'; id: string } | null {
  if (value.startsWith('group:')) {
    const id = value.slice('group:'.length).trim();
    return id ? { scope: 'group', id } : null;
  }
  if (value.startsWith('dm:')) {
    const id = value.slice('dm:'.length).trim();
    return id ? { scope: 'dm', id } : null;
  }
  return null;
}

export function WhiteboardSnapshotDialog({
  open,
  onOpenChange,
  boardId,
  boardTitle,
  boardUrl,
  blob,
  defaultTarget,
  onSent,
}: WhiteboardSnapshotDialogProps) {
  const [threads, setThreads] = useState<ChatThread[]>([]);
  const [groupThreads, setGroupThreads] = useState<ChatGroupThread[]>([]);
  const [loadingTargets, setLoadingTargets] = useState(false);
  const [targetsError, setTargetsError] = useState<string | null>(null);
  const [selectedValue, setSelectedValue] = useState('');
  const [caption, setCaption] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  const captionInputRef = useRef<HTMLInputElement | null>(null);
  const captionId = useId();

  // Manage object URL for PNG preview cleanly
  useEffect(() => {
    if (!open || !blob) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(blob);
    setPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [open, blob]);

  // Reset form state & load threads when dialog opens
  useEffect(() => {
    if (!open) return;

    const preferredValue = defaultTarget.groupId
      ? encodeTarget('group', defaultTarget.groupId)
      : defaultTarget.peerId
        ? encodeTarget('dm', defaultTarget.peerId)
        : '';

    setSelectedValue(preferredValue);
    setCaption('');
    setSendError(null);
    setTargetsError(null);
    setLoadingTargets(true);

    const controller = new AbortController();
    fetchChatThreads(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setThreads(res.threads);
        setGroupThreads(res.groupThreads);
        setSelectedValue((current) => {
          if (current) return current;
          if (res.threads.length > 0) return encodeTarget('dm', res.threads[0].peerId);
          if (res.groupThreads.length > 0) return encodeTarget('group', res.groupThreads[0].groupId);
          return '';
        });
        setLoadingTargets(false);
      })
      .catch((err) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setTargetsError(err instanceof ApiError ? err.message : 'Не получилось загрузить диалоги.');
        setLoadingTargets(false);
      });

    const raf = requestAnimationFrame(() => {
      captionInputRef.current?.focus();
    });

    return () => {
      controller.abort();
      cancelAnimationFrame(raf);
    };
  }, [open, defaultTarget.groupId, defaultTarget.peerId]);

  const targetOptions = useMemo<AppSelectOption[]>(() => {
    const options: AppSelectOption[] = [];
    const seen = new Set<string>();

    if (defaultTarget.groupId) {
      const val = encodeTarget('group', defaultTarget.groupId);
      const match = groupThreads.find((g) => g.groupId === defaultTarget.groupId);
      options.push({
        value: val,
        label: match
          ? `Группа: ${match.groupName}`
          : defaultTarget.label || 'Чат группы',
      });
      seen.add(val);
    } else if (defaultTarget.peerId) {
      const val = encodeTarget('dm', defaultTarget.peerId);
      const match = threads.find((t) => t.peerId === defaultTarget.peerId);
      options.push({
        value: val,
        label: match ? match.peerName : defaultTarget.label || 'Собеседник',
      });
      seen.add(val);
    }

    for (const group of groupThreads) {
      const val = encodeTarget('group', group.groupId);
      if (seen.has(val)) continue;
      seen.add(val);
      options.push({ value: val, label: `Группа: ${group.groupName}` });
    }

    for (const thread of threads) {
      const val = encodeTarget('dm', thread.peerId);
      if (seen.has(val)) continue;
      seen.add(val);
      options.push({ value: val, label: thread.peerName });
    }

    return options;
  }, [defaultTarget.groupId, defaultTarget.label, defaultTarget.peerId, groupThreads, threads]);

  const parsedTarget = decodeTarget(selectedValue);
  const defaultBody = `Снимок доски «${boardTitle}»`;

  const handleSubmit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!blob || !parsedTarget || sending) return;

    setSending(true);
    setSendError(null);
    try {
      const file = new File([blob], 'whiteboard-snapshot.png', { type: 'image/png' });
      const contextRef: ChatContextRef = {
        type: 'whiteboard',
        id: boardId,
        title: boardTitle,
        url: boardUrl,
      };
      await sendChatMessage({
        ...(parsedTarget.scope === 'group'
          ? { groupId: parsedTarget.id }
          : { peerId: parsedTarget.id }),
        body: caption.trim() || defaultBody,
        files: [file],
        contextRef,
      });
      showToast({ title: 'Снимок отправлен в чат', type: 'success' });
      onSent?.();
      onOpenChange(false);
    } catch (err) {
      setSendError(err instanceof ApiError ? err.message : 'Не получилось отправить снимок в чат.');
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      void handleSubmit();
    }
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && sending) return;
        onOpenChange(nextOpen);
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="wb-formula-backdrop" />
        <Dialog.Popup className="sheet wb-formula-dialog wb-snapshot-dialog">
          <div className="wb-formula-dialog__head">
            <div className="wb-formula-dialog__title-row">
              <Camera size={18} aria-hidden="true" />
              <Dialog.Title className="wb-formula-dialog__title">
                Отправить снимок в чат
              </Dialog.Title>
            </div>
            <Dialog.Close
              type="button"
              className="btn btn--quiet wb-formula-dialog__close"
              aria-label="Закрыть окно снимка"
              disabled={sending}
            >
              <X size={18} aria-hidden="true" />
            </Dialog.Close>
          </div>

          <form className="wb-formula-dialog__form" onSubmit={handleSubmit}>
            {previewUrl ? (
              <div className="wb-snapshot-preview">
                <img
                  src={previewUrl}
                  alt={`Предпросмотр снимка доски «${boardTitle}»`}
                  className="wb-snapshot-preview__img"
                />
              </div>
            ) : null}

            <div className="wb-snapshot-field">
              <span className="wb-formula-dialog__label">Получатель</span>
              {loadingTargets && targetOptions.length === 0 ? (
                <p className="muted wb-snapshot-hint" role="status">
                  Загружаем список диалогов…
                </p>
              ) : targetOptions.length === 0 ? (
                <p className="notice" role="status">
                  Нет доступных диалогов для отправки снимка.
                </p>
              ) : (
                <AppSelect
                  value={selectedValue}
                  onValueChange={setSelectedValue}
                  options={targetOptions}
                  ariaLabel="Чат для отправки снимка"
                  disabled={sending}
                />
              )}
              {targetsError && targetOptions.length === 0 ? (
                <p className="notice notice--error" role="alert">
                  {targetsError}
                </p>
              ) : null}
            </div>

            <div className="wb-snapshot-field">
              <label className="wb-formula-dialog__label" htmlFor={captionId}>
                Комментарий (необязательно)
              </label>
              <input
                id={captionId}
                ref={captionInputRef}
                type="text"
                className="wb-boards-create__input"
                value={caption}
                onChange={(event) => setCaption(event.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={defaultBody}
                maxLength={500}
                disabled={sending}
              />
            </div>

            {sendError ? (
              <p className="notice notice--error" role="alert">
                {sendError}
              </p>
            ) : null}

            <div className="wb-formula-dialog__foot">
              <span className="muted wb-formula-dialog__hint">
                Прикрепится PNG и ссылка на доску
              </span>
              <div className="wb-formula-dialog__actions">
                <Dialog.Close
                  type="button"
                  className="btn btn--secondary"
                  disabled={sending}
                >
                  Отмена
                </Dialog.Close>
                <button
                  type="submit"
                  className="btn"
                  disabled={sending || !blob || !parsedTarget}
                >
                  <Send size={15} aria-hidden="true" />
                  <span>{sending ? 'Отправляем…' : 'Отправить в чат'}</span>
                </button>
              </div>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
