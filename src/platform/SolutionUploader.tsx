import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ClipboardEvent, DragEvent } from 'react';
import {
  Check,
  Copy,
  FileText,
  QrCode,
  RefreshCw,
  Trash2,
  Upload,
  X,
  ZoomIn,
} from 'lucide-react';
import { Dialog } from '@base-ui/react/dialog';
import { ApiError } from '../api';
import { optimizeUploadFile } from './imageOptimize';
import {
  createQrUploadToken,
  deleteAttachment,
  fetchDraftAttachments,
  uploadSolutionFile,
} from './mediaApi';
import type { MediaTarget } from './mediaApi';
import { encodeQrSvg } from './qr';
import type { QrTokenResponse, SubmissionAttachment } from './studentTypes';

const MAX_FILE_BYTES = 15 * 1024 * 1024;
const MAX_ATTACHMENTS_PER_QUESTION = 10;
const MAX_ATTACHMENTS_WHOLE_WORK = 20;
const ALLOWED_MIME = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
]);
const ACCEPT_ATTR = 'image/jpeg,image/png,image/webp,application/pdf';
const QR_POLL_INTERVAL_MS = 3000;

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 Б';
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} МБ`;
}

export function isImageMime(mime: string): boolean {
  return mime.startsWith('image/');
}

function isSupportedPreOptimize(file: File): boolean {
  const mime = file.type.toLowerCase();
  if (mime === 'application/pdf' || /\.pdf$/i.test(file.name)) return true;
  if (mime.startsWith('image/')) return true;
  return /\.(jpe?g|png|webp|gif|bmp|avif|heic|heif)$/i.test(file.name);
}

function validateFinalFile(file: File): string | null {
  const mime = file.type.toLowerCase();
  const extOk = /\.(jpe?g|png|webp|pdf)$/i.test(file.name);
  if (mime && !ALLOWED_MIME.has(mime) && !extOk) {
    return `Файл «${file.name}» не поддерживается. Нужен JPG, PNG, WebP или PDF.`;
  }
  if (!mime && !extOk) {
    return `Файл «${file.name}» не поддерживается. Нужен JPG, PNG, WebP или PDF.`;
  }
  if (file.size > MAX_FILE_BYTES) {
    return `Файл «${file.name}» больше 15 МБ. Сожмите изображение или разделите PDF.`;
  }
  if (file.size === 0) {
    return `Файл «${file.name}» пустой.`;
  }
  return null;
}

function normalizeClipboardFile(file: File): File {
  const rawName = file.name.trim();
  if (rawName && rawName.toLowerCase() !== 'image.png' && rawName.toLowerCase() !== 'image.jpg') {
    return file;
  }
  const now = new Date();
  const stamp = `${String(now.getHours()).padStart(2, '0')}-${String(now.getMinutes()).padStart(2, '0')}-${String(now.getSeconds()).padStart(2, '0')}`;
  const ext = file.type === 'image/jpeg' ? 'jpg' : file.type === 'image/webp' ? 'webp' : 'png';
  return new File([file], `screenshot-${stamp}.${ext}`, {
    type: file.type || 'image/png',
    lastModified: file.lastModified || Date.now(),
  });
}

function extractClipboardFiles(data: DataTransfer | null | undefined): File[] {
  if (!data) return [];
  const files: File[] = [];
  const items = Array.from(data.items ?? []);
  for (const item of items) {
    if (item.kind !== 'file') continue;
    const f = item.getAsFile();
    if (f && (ALLOWED_MIME.has(f.type) || f.type.startsWith('image/'))) {
      files.push(normalizeClipboardFile(f));
    }
  }
  if (files.length === 0 && data.files?.length) {
    for (const f of Array.from(data.files)) {
      if (ALLOWED_MIME.has(f.type) || f.type.startsWith('image/')) {
        files.push(normalizeClipboardFile(f));
      }
    }
  }
  return files;
}

function remainingMinutesLabel(expiresAt: string, nowMs: number): string {
  const diffMs = new Date(expiresAt).getTime() - nowMs;
  if (Number.isNaN(diffMs) || diffMs <= 0) return 'Срок действия истёк';
  const totalSec = Math.ceil(diffMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins >= 1) {
    return `Действует ещё ${mins} мин ${String(secs).padStart(2, '0')} с`;
  }
  return `Действует ещё ${secs} с`;
}

export interface SolutionUploaderProps {
  assignmentId?: string;
  homeworkId?: string;
  questionId: string;
  attachments: SubmissionAttachment[];
  onAttachmentsChange: (
    updater: (prev: SubmissionAttachment[]) => SubmissionAttachment[],
  ) => void;
  onUploadingChange?: (uploading: boolean) => void;
  disabled?: boolean;
  listenWindowPaste?: boolean;
}

export function SolutionUploader({
  assignmentId,
  homeworkId,
  questionId,
  attachments,
  onAttachmentsChange,
  onUploadingChange,
  disabled = false,
  listenWindowPaste = false,
}: SolutionUploaderProps) {
  const uid = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [zoomAttachment, setZoomAttachment] = useState<SubmissionAttachment | null>(null);

  // QR modal state
  const [qrOpen, setQrOpen] = useState(false);
  const [qrLoading, setQrLoading] = useState(false);
  const [qrError, setQrError] = useState<string | null>(null);
  const [qrData, setQrData] = useState<QrTokenResponse | null>(null);
  const [copied, setCopied] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const qrAbortRef = useRef<AbortController | null>(null);
  const pollAbortRef = useRef<AbortController | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const deletedIdsRef = useRef<Set<string>>(new Set());
  const onAttachmentsChangeRef = useRef(onAttachmentsChange);
  onAttachmentsChangeRef.current = onAttachmentsChange;
  const onUploadingChangeRef = useRef(onUploadingChange);
  onUploadingChangeRef.current = onUploadingChange;

  useEffect(() => {
    onUploadingChangeRef.current?.(uploadingCount > 0);
  }, [uploadingCount]);

  useEffect(() => {
    return () => {
      onUploadingChangeRef.current?.(false);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    };
  }, []);

  const target = useMemo<MediaTarget | null>(() => {
    if (assignmentId) return { assignmentId };
    if (homeworkId) return { homeworkId };
    return null;
  }, [assignmentId, homeworkId]);

  const isWholeWork = questionId === '';

  const questionAttachments = useMemo(
    () => attachments.filter((att) => att.questionId === questionId),
    [attachments, questionId],
  );

  const uploadFiles = useCallback(
    async (files: File[]) => {
      if (disabled || !target || files.length === 0) return;
      setError(null);
      setStatusNote(null);

      const slotLimit = isWholeWork ? MAX_ATTACHMENTS_WHOLE_WORK : MAX_ATTACHMENTS_PER_QUESTION;
      const remaining = slotLimit - questionAttachments.length;
      if (remaining <= 0) {
        setError(
          isWholeWork
            ? `Можно прикрепить не больше ${slotLimit} общих файлов к работе.`
            : `Можно прикрепить не больше ${slotLimit} файлов к одному заданию.`,
        );
        return;
      }

      const toUpload = files.slice(0, remaining);
      if (files.length > remaining) {
        setError(
          `Загрузим первые ${remaining} из ${files.length}: максимум ${slotLimit} файлов.`,
        );
      }

      const candidateFiles: File[] = [];
      for (const file of toUpload) {
        if (file.size === 0) {
          setError(`Файл «${file.name}» пустой.`);
          continue;
        }
        if (!isSupportedPreOptimize(file)) {
          setError(`Файл «${file.name}» не поддерживается. Нужен JPG, PNG, WebP или PDF.`);
          continue;
        }
        // Reject oversized PDFs immediately; images get a chance to compress first.
        const isPdf = file.type.toLowerCase() === 'application/pdf' || /\.pdf$/i.test(file.name);
        if (isPdf && file.size > MAX_FILE_BYTES) {
          setError(`Файл «${file.name}» больше 15 МБ. Разделите PDF на части.`);
          continue;
        }
        candidateFiles.push(file);
      }
      if (candidateFiles.length === 0) return;

      setUploadingCount((c) => c + candidateFiles.length);
      let optimizedCount = 0;
      let savedBytes = 0;

      for (const rawFile of candidateFiles) {
        try {
          const optimized = await optimizeUploadFile(rawFile);
          const readyFile = optimized.file;
          const finalErr = validateFinalFile(readyFile);
          if (finalErr) {
            setError(finalErr);
            continue;
          }

          const uploaded = await uploadSolutionFile(readyFile, target, questionId);
          if (optimized.optimized) {
            optimizedCount += 1;
            savedBytes += Math.max(0, optimized.originalBytes - optimized.finalBytes);
          }
          onAttachmentsChangeRef.current((prev) =>
            prev.some((a) => a.id === uploaded.id) ? prev : [...prev, uploaded],
          );
        } catch (err: unknown) {
          setError(
            err instanceof ApiError
              ? err.message
              : `Не получилось загрузить «${rawFile.name}». Попробуйте ещё раз.`,
          );
        } finally {
          setUploadingCount((c) => Math.max(0, c - 1));
        }
      }

      if (optimizedCount > 0) {
        setStatusNote(
          savedBytes >= 8 * 1024
            ? `Фото оптимизировано перед отправкой (сэкономлено ${formatFileSize(savedBytes)}, метаданные удалены).`
            : 'Фото подготовлено перед отправкой, метаданные EXIF удалены.',
        );
      }
    },
    [disabled, target, questionAttachments.length, isWholeWork, questionId],
  );

  // Sheet-level Ctrl+V clipboard screenshot paste (e.g. for the whole-work solution card)
  useEffect(() => {
    if (!listenWindowPaste || disabled || !target) return;

    const onWindowPaste = (event: globalThis.ClipboardEvent) => {
      if (event.defaultPrevented || qrOpen || zoomAttachment !== null) return;
      const evtTarget = event.target as HTMLElement | null;
      // If paste happened inside another uploader (e.g. per-question uploader), let that uploader handle it.
      if (evtTarget?.closest('.uploader') && !rootRef.current?.contains(evtTarget)) {
        return;
      }
      const pastedFiles = extractClipboardFiles(event.clipboardData);
      if (pastedFiles.length === 0) return;
      event.preventDefault();
      void uploadFiles(pastedFiles);
    };

    window.addEventListener('paste', onWindowPaste);
    return () => window.removeEventListener('paste', onWindowPaste);
  }, [listenWindowPaste, disabled, target, qrOpen, zoomAttachment, uploadFiles]);

  const handleDelete = async (attachmentId: string) => {
    if (disabled || deletingId) return;
    setDeletingId(attachmentId);
    setError(null);
    deletedIdsRef.current.add(attachmentId);
    try {
      await deleteAttachment(attachmentId);
      onAttachmentsChangeRef.current((prev) => prev.filter((a) => a.id !== attachmentId));
      if (zoomAttachment?.id === attachmentId) setZoomAttachment(null);
    } catch (err: unknown) {
      deletedIdsRef.current.delete(attachmentId);
      setError(
        err instanceof ApiError
          ? err.message
          : 'Не получилось удалить файл. Попробуйте ещё раз.',
      );
    } finally {
      setDeletingId(null);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
    if (disabled) return;
    const files = Array.from(event.dataTransfer.files);
    void uploadFiles(files);
  };

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const pastedFiles = extractClipboardFiles(event.clipboardData);
    if (pastedFiles.length > 0) {
      event.preventDefault();
      event.stopPropagation();
      void uploadFiles(pastedFiles);
    }
  };

  const requestQrToken = useCallback(async () => {
    if (!target) return;
    qrAbortRef.current?.abort();
    const controller = new AbortController();
    qrAbortRef.current = controller;

    setQrLoading(true);
    setQrError(null);
    setCopied(false);
    try {
      const res = await createQrUploadToken(target, questionId, controller.signal);
      if (controller.signal.aborted) return;
      setQrData(res);
      setNowMs(Date.now());
    } catch (err: unknown) {
      if (
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return;
      }
      setQrError(
        err instanceof ApiError
          ? err.message
          : 'Не получилось создать QR-код. Попробуйте ещё раз.',
      );
    } finally {
      if (!controller.signal.aborted) {
        setQrLoading(false);
      }
    }
  }, [target, questionId]);

  // Fetch QR token on open and abort on close/unmount
  useEffect(() => {
    if (!qrOpen) {
      qrAbortRef.current?.abort();
      qrAbortRef.current = null;
      return;
    }
    void requestQrToken();
    return () => {
      qrAbortRef.current?.abort();
      qrAbortRef.current = null;
    };
  }, [qrOpen, requestQrToken]);

  // Live 3s polling for phone uploads + 1s timer tick while modal is open and visible
  useEffect(() => {
    if (!qrOpen || !target) return;

    const tick = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);

    const pollOnce = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      pollAbortRef.current?.abort();
      const controller = new AbortController();
      pollAbortRef.current = controller;

      fetchDraftAttachments(target, controller.signal)
        .then((latest) => {
          if (controller.signal.aborted) return;
          onAttachmentsChangeRef.current((prev) => {
            const otherQuestions = prev.filter((a) => a.questionId !== questionId);
            const forThis = latest.filter(
              (a) => a.questionId === questionId && !deletedIdsRef.current.has(a.id),
            );
            const prevSig = prev
              .filter((a) => a.questionId === questionId)
              .map((a) => `${a.id}:${a.url}`)
              .join('|');
            const nextSig = forThis.map((a) => `${a.id}:${a.url}`).join('|');
            if (prevSig === nextSig) return prev;
            return [...otherQuestions, ...forThis];
          });
        })
        .catch(() => {
          // Quietly ignore aborted or transient polling failures.
        });
    };

    const poll = window.setInterval(pollOnce, QR_POLL_INTERVAL_MS);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        setNowMs(Date.now());
        pollOnce();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      window.clearInterval(tick);
      window.clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      pollAbortRef.current?.abort();
      pollAbortRef.current = null;
    };
  }, [qrOpen, target, questionId]);

  const qrUrl = useMemo(() => {
    if (!qrData) return '';
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const path = qrData.uploadPath.startsWith('/')
      ? qrData.uploadPath
      : `/${qrData.uploadPath}`;
    return `${origin}${path}`;
  }, [qrData]);

  const qrSvg = useMemo(() => {
    if (!qrUrl) return null;
    try {
      return encodeQrSvg(qrUrl, 4);
    } catch {
      return null;
    }
  }, [qrUrl]);

  const qrExpired = qrData ? new Date(qrData.expiresAt).getTime() <= nowMs : false;

  const handleCopyLink = async () => {
    if (!qrUrl) return;
    try {
      await navigator.clipboard.writeText(qrUrl);
      setCopied(true);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        setCopied(false);
      }, 2000);
    } catch {
      // Clipboard API unavailable; input remains selectable.
    }
  };

  if (!target) return null;

  return (
    <div
      ref={rootRef}
      className="uploader"
      data-disabled={disabled || undefined}
      onPaste={handlePaste}
    >
      <div
        className={`uploader__drop${dragActive ? ' uploader__drop--active' : ''}`}
        tabIndex={disabled ? -1 : 0}
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={handleDrop}
      >
        <input
          ref={fileInputRef}
          id={`${uid}-file`}
          type="file"
          accept={ACCEPT_ATTR}
          multiple
          className="sr-only"
          disabled={disabled}
          onChange={(e) => {
            const list = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = '';
            void uploadFiles(list);
          }}
        />

        <div className="uploader__actions">
          <button
            type="button"
            className="btn btn--secondary uploader__btn"
            disabled={disabled || uploadingCount > 0}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={16} aria-hidden="true" />
            <span>{uploadingCount > 0 ? 'Загружаем…' : 'Выбрать фото или PDF'}</span>
          </button>

          <button
            type="button"
            className="btn btn--secondary uploader__btn"
            disabled={disabled}
            onClick={() => setQrOpen(true)}
          >
            <QrCode size={16} aria-hidden="true" />
            <span>Снять с телефона (QR)</span>
          </button>
        </div>

        <p className="uploader__hint meta">
          Перетащите фото, вставьте Ctrl+V, выберите файл или снимите с телефона по QR · JPG, PNG,
          WebP, PDF до 15 МБ
        </p>
      </div>

      {statusNote && !error ? (
        <p className="uploader__status meta" role="status" aria-live="polite">
          {statusNote}
        </p>
      ) : null}

      {error ? (
        <p className="field__error uploader__error" role="alert" aria-live="polite">
          {error}
        </p>
      ) : null}

      {questionAttachments.length > 0 ? (
        <ul className="uploader__grid" aria-label="Прикреплённые файлы">
          {questionAttachments.map((att) => {
            const image = isImageMime(att.mimeType);
            const busy = deletingId === att.id;
            return (
              <li key={att.id} className="uploader__card">
                {image ? (
                  <button
                    type="button"
                    className="uploader__thumb-btn"
                    aria-label={`Увеличить «${att.originalName}»`}
                    onClick={() => setZoomAttachment(att)}
                  >
                    <img
                      src={att.url}
                      alt={att.originalName}
                      className="uploader__thumb"
                      width={160}
                      height={112}
                      loading="lazy"
                    />
                    <span className="uploader__zoom-hint" aria-hidden="true">
                      <ZoomIn size={15} />
                    </span>
                  </button>
                ) : (
                  <a
                    href={att.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="uploader__pdf-tile"
                  >
                    <FileText size={22} aria-hidden="true" />
                    <span className="uploader__pdf-label">PDF</span>
                  </a>
                )}

                <div className="uploader__card-foot">
                  <div className="uploader__card-meta">
                    <span className="uploader__card-name" title={att.originalName}>
                      {att.originalName}
                    </span>
                    <span className="meta num">{formatFileSize(att.sizeBytes)}</span>
                  </div>
                  <button
                    type="button"
                    className="wb-icon-btn uploader__delete"
                    aria-label={`Удалить «${att.originalName}»`}
                    title="Удалить файл"
                    disabled={disabled || busy}
                    onClick={() => void handleDelete(att.id)}
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}

      {/* Image lightbox dialog */}
      <Dialog.Root
        open={zoomAttachment !== null}
        onOpenChange={(open) => {
          if (!open) setZoomAttachment(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop className="pf-dialog-backdrop" />
          <Dialog.Popup className="pf-dialog-popup pf-dialog-popup--wide">
            <div className="pf-dialog-head">
              <Dialog.Title className="pf-dialog-title">
                {zoomAttachment?.originalName ?? 'Фото решения'}
              </Dialog.Title>
              <Dialog.Close className="wb-icon-btn" aria-label="Закрыть просмотр">
                <X size={18} aria-hidden="true" />
              </Dialog.Close>
            </div>
            {zoomAttachment ? (
              <div className="pf-lightbox-body">
                <img
                  src={zoomAttachment.url}
                  alt={zoomAttachment.originalName}
                  width={
                    zoomAttachment.width && zoomAttachment.width > 0
                      ? zoomAttachment.width
                      : 1200
                  }
                  height={
                    zoomAttachment.height && zoomAttachment.height > 0
                      ? zoomAttachment.height
                      : 900
                  }
                  style={{ height: 'auto' }}
                  className="pf-lightbox-img"
                />
                <div className="pf-lightbox-foot">
                  <span className="meta num">{formatFileSize(zoomAttachment.sizeBytes)}</span>
                  <a
                    href={zoomAttachment.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn--secondary"
                  >
                    Открыть в новой вкладке
                  </a>
                </div>
              </div>
            ) : null}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>

      {/* QR mobile camera upload modal */}
      <Dialog.Root open={qrOpen} onOpenChange={setQrOpen}>
        <Dialog.Portal>
          <Dialog.Backdrop className="pf-dialog-backdrop" />
          <Dialog.Popup className="pf-dialog-popup">
            <div className="pf-dialog-head">
              <Dialog.Title className="pf-dialog-title">
                Загрузить фото с телефона
              </Dialog.Title>
              <Dialog.Close className="wb-icon-btn" aria-label="Закрыть окно">
                <X size={18} aria-hidden="true" />
              </Dialog.Close>
            </div>

            <Dialog.Description className="pf-dialog-desc">
              {isWholeWork
                ? 'Откройте камеру телефона и наведите на код. Сделанные фотографии появятся в разделе решений автоматически.'
                : 'Откройте камеру телефона и наведите на код. Сделанные фотографии появятся в этом задании автоматически.'}
            </Dialog.Description>

            {qrLoading ? (
              <p className="notice" role="status" aria-live="polite">
                Создаём временную ссылку…
              </p>
            ) : qrError ? (
              <div className="notice notice--error student-error" role="alert">
                <span>{qrError}</span>
                <button
                  type="button"
                  className="btn btn--quiet student-error__action"
                  onClick={() => void requestQrToken()}
                >
                  Повторить
                </button>
              </div>
            ) : qrData ? (
              <div className="qr-modal__body">
                {qrSvg ? (
                  <div className="qr-frame" data-expired={qrExpired || undefined}>
                    <svg
                      className="qr-svg"
                      viewBox={`0 0 ${qrSvg.viewBoxSize} ${qrSvg.viewBoxSize}`}
                      role="img"
                      aria-label="QR-код для загрузки фото с телефона"
                      shapeRendering="crispEdges"
                    >
                      <rect
                        width={qrSvg.viewBoxSize}
                        height={qrSvg.viewBoxSize}
                        fill="#ffffff"
                      />
                      <path d={qrSvg.path} fill="#151b20" />
                    </svg>
                  </div>
                ) : null}

                <div className="qr-timer-row">
                  <span className={`meta num${qrExpired ? ' plan-due--overdue' : ''}`}>
                    {remainingMinutesLabel(qrData.expiresAt, nowMs)}
                  </span>
                  <button
                    type="button"
                    className="btn btn--quiet qr-refresh"
                    onClick={() => void requestQrToken()}
                  >
                    <RefreshCw size={15} aria-hidden="true" />
                    <span>Обновить код</span>
                  </button>
                </div>

                <div className="qr-link-row">
                  <label className="sr-only" htmlFor={`${uid}-qr-url`}>
                    Ссылка для загрузки с телефона
                  </label>
                  <input
                    id={`${uid}-qr-url`}
                    type="text"
                    readOnly
                    className="input qr-link-input"
                    value={qrUrl}
                    onFocus={(e) => e.currentTarget.select()}
                  />
                  <button
                    type="button"
                    className="btn btn--secondary qr-copy-btn"
                    onClick={() => void handleCopyLink()}
                  >
                    {copied ? (
                      <>
                        <Check size={16} aria-hidden="true" />
                        <span>Скопировано</span>
                      </>
                    ) : (
                      <>
                        <Copy size={16} aria-hidden="true" />
                        <span>Скопировать</span>
                      </>
                    )}
                  </button>
                </div>

                <div className="qr-live-status" role="status" aria-live="polite">
                  {questionAttachments.length > 0 ? (
                    <>
                      <p className="qr-live-status__title num">
                        {isWholeWork
                          ? `Прикреплено общих файлов к работе: ${questionAttachments.length}`
                          : `Прикреплено файлов к этому заданию: ${questionAttachments.length}`}
                      </p>
                      <div className="qr-live-thumbs">
                        {questionAttachments.map((att) =>
                          isImageMime(att.mimeType) ? (
                            <img
                              key={att.id}
                              src={att.url}
                              alt={att.originalName}
                              className="qr-live-thumb"
                              width={56}
                              height={56}
                            />
                          ) : (
                            <span key={att.id} className="qr-live-pdf">
                              <FileText size={16} aria-hidden="true" />
                            </span>
                          ),
                        )}
                      </div>
                    </>
                  ) : (
                    <p className="meta">Ожидаем фото с телефона… Проверка каждые 3 секунды.</p>
                  )}
                </div>
              </div>
            ) : null}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
