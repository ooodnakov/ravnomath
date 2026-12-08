import { useEffect, useId, useRef, useState } from 'react';
import { Camera, Check, FileText, Upload } from 'lucide-react';
import { ApiError } from '../api';
import { MathText } from '../math/MathText';
import { optimizeUploadFile } from './imageOptimize';
import { fetchQrUploadSession, uploadViaQrToken } from './mediaApi';
import type { QrUploadSessionInfo } from './mediaApi';
import { formatFileSize, isImageMime } from './SolutionUploader';
import type { SubmissionAttachment } from './studentTypes';
import './platform.css';

const MAX_FILE_BYTES = 15 * 1024 * 1024;
const ACCEPT_FILES = 'image/jpeg,image/png,image/webp,application/pdf';

export interface QrUploadPageProps {
  token: string;
}

function formatExpiry(expiresAt: string, nowMs: number): string {
  const diffMs = new Date(expiresAt).getTime() - nowMs;
  if (Number.isNaN(diffMs) || diffMs <= 0) return 'Ссылка истекла';
  const mins = Math.ceil(diffMs / 60_000);
  return `Действует ещё ${mins} мин`;
}

export function QrUploadPage({ token }: QrUploadPageProps) {
  const uid = useId();
  const cameraRef = useRef<HTMLInputElement | null>(null);
  const pickerRef = useRef<HTMLInputElement | null>(null);

  const [status, setStatus] = useState<'loading' | 'error' | 'ready'>('loading');
  const [session, setSession] = useState<QrUploadSessionInfo | null>(null);
  const [attachments, setAttachments] = useState<SubmissionAttachment[]>([]);
  const [loadError, setLoadError] = useState('');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [justUploaded, setJustUploaded] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    document.title = 'Загрузка фото решения — Математика';
    return () => {
      document.title = 'Математика';
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setStatus('loading');
    setLoadError('');

    fetchQrUploadSession(token, controller.signal)
      .then((info) => {
        setSession(info);
        setAttachments(info.attachments);
        setStatus('ready');
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setLoadError(
          err instanceof ApiError
            ? err.message
            : 'Ссылка истекла или не найдена.',
        );
        setStatus('error');
      });

    return () => controller.abort();
  }, [token]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  const expired = session ? new Date(session.expiresAt).getTime() <= nowMs : false;

  const handleFiles = async (files: File[]) => {
    if (files.length === 0 || uploading || expired) return;
    setUploadError(null);
    setJustUploaded(false);

    setUploading(true);
    let uploadedAny = false;
    try {
      for (const rawFile of files) {
        const isPdf = rawFile.type.toLowerCase() === 'application/pdf' || /\.pdf$/i.test(rawFile.name);
        if (isPdf && rawFile.size > MAX_FILE_BYTES) {
          setUploadError(`Файл «${rawFile.name}» больше 15 МБ.`);
          continue;
        }
        const optimized = await optimizeUploadFile(rawFile);
        const readyFile = optimized.file;
        if (readyFile.size > MAX_FILE_BYTES) {
          setUploadError(`Файл «${readyFile.name}» больше 15 МБ.`);
          continue;
        }
        const att = await uploadViaQrToken(token, readyFile);
        setAttachments((prev) =>
          prev.some((item) => item.id === att.id) ? prev : [...prev, att],
        );
        uploadedAny = true;
      }
      if (uploadedAny) setJustUploaded(true);
    } catch (err: unknown) {
      setUploadError(
        err instanceof ApiError
          ? err.message
          : 'Не получилось отправить фото. Попробуйте ещё раз.',
      );
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="qr-page">
      <a className="skip-link" href="#main-content">
        Перейти к содержанию
      </a>
      <header className="qr-page__bar">
        <div className="qr-page__bar-inner">
          <span className="wordmark">
            <span className="wordmark__mark" aria-hidden="true" />
            <span>Математика</span>
          </span>
          {session ? (
            <span className={`meta num${expired ? ' plan-due--overdue' : ''}`}>
              {formatExpiry(session.expiresAt, nowMs)}
            </span>
          ) : null}
        </div>
      </header>

      <main id="main-content" className="qr-page__main page-enter">
        {status === 'loading' ? (
          <p className="notice" role="status" aria-live="polite">
            Проверяем ссылку…
          </p>
        ) : status === 'error' || !session ? (
          <div className="sheet qr-page__card">
            <h1 className="qr-page__title">Ссылка недействительна</h1>
            <p className="meta">{loadError || 'Ссылка истекла или не найдена.'}</p>
            <p className="qr-page__note">
              Откройте задание на компьютере и нажмите «Снять с телефона (QR)», чтобы получить
              новую ссылку.
            </p>
          </div>
        ) : (
          <div className="sheet qr-page__card">
            <header className="qr-page__head">
              <p className="meta">{session.assignmentTitle}</p>
              <h1 className="qr-page__title">
                {session.questionId ? 'Фото решения задания' : 'Фото решения всей работы'}
              </h1>
              {session.questionPrompt ? (
                <div className="qr-page__prompt">
                  <MathText text={session.questionPrompt} />
                </div>
              ) : (
                <p className="meta">
                  Сфотографируйте страницы тетради — фото автоматически сожмутся и появятся в
                  работе на компьютере.
                </p>
              )}
            </header>

            {expired ? (
              <p className="notice notice--error" role="alert">
                Время ссылки истекло. Создайте новый QR-код на компьютере.
              </p>
            ) : (
              <div className="qr-page__controls">
                <input
                  ref={cameraRef}
                  id={`${uid}-camera`}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="sr-only"
                  disabled={uploading}
                  onChange={(e) => {
                    const list = e.target.files ? Array.from(e.target.files) : [];
                    e.target.value = '';
                    void handleFiles(list);
                  }}
                />
                <input
                  ref={pickerRef}
                  id={`${uid}-picker`}
                  type="file"
                  accept={ACCEPT_FILES}
                  multiple
                  className="sr-only"
                  disabled={uploading}
                  onChange={(e) => {
                    const list = e.target.files ? Array.from(e.target.files) : [];
                    e.target.value = '';
                    void handleFiles(list);
                  }}
                />

                <button
                  type="button"
                  className="btn btn--block qr-page__primary"
                  disabled={uploading}
                  onClick={() => cameraRef.current?.click()}
                >
                  <Camera size={20} aria-hidden="true" />
                  <span>{uploading ? 'Сжимаем и отправляем…' : 'Сфотографировать решение'}</span>
                </button>

                <button
                  type="button"
                  className="btn btn--secondary btn--block"
                  disabled={uploading}
                  onClick={() => pickerRef.current?.click()}
                >
                  <Upload size={18} aria-hidden="true" />
                  <span>Выбрать из галереи или PDF</span>
                </button>
              </div>
            )}

            {uploadError ? (
              <p className="notice notice--error" role="alert" aria-live="polite">
                {uploadError}
              </p>
            ) : null}

            {justUploaded ? (
              <div className="notice notice--success qr-page__ok" role="status" aria-live="polite">
                <Check size={17} aria-hidden="true" />
                <span>
                  Файл загружен и уже появился на компьютере. Можно добавить ещё лист или закрыть
                  страницу.
                </span>
              </div>
            ) : null}

            {attachments.length > 0 ? (
              <section className="qr-page__list" aria-label="Загруженные файлы">
                <p className="field__label num">Загружено ({attachments.length})</p>
                <div className="qr-page__grid">
                  {attachments.map((att) => (
                    <div key={att.id} className="qr-page__thumb-card">
                      {isImageMime(att.mimeType) ? (
                        <img
                          src={att.url}
                          alt={att.originalName}
                          className="qr-page__thumb"
                          width={140}
                          height={105}
                          loading="lazy"
                        />
                      ) : (
                        <div className="qr-page__pdf-box">
                          <FileText size={22} aria-hidden="true" />
                          <span>PDF</span>
                        </div>
                      )}
                      <span className="qr-page__thumb-name" title={att.originalName}>
                        {att.originalName}
                      </span>
                      <span className="meta num">{formatFileSize(att.sizeBytes)}</span>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}
          </div>
        )}
      </main>
    </div>
  );
}
