import { useEffect, useRef } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Download, X } from 'lucide-react';
import { normalizeDownloadFilename } from './chatFormat';
import type { LightboxState } from './chatFormat';

export interface ChatLightboxProps {
  lightbox: LightboxState | null;
  setLightbox: Dispatch<SetStateAction<LightboxState | null>>;
  triggerRef: MutableRefObject<HTMLElement | null>;
}

export function ChatLightbox({ lightbox, setLightbox, triggerRef }: ChatLightboxProps) {
  const lightboxRef = useRef<HTMLDivElement | null>(null);
  const lightboxCloseBtnRef = useRef<HTMLButtonElement | null>(null);
  const lightboxStateRef = useRef(lightbox);
  lightboxStateRef.current = lightbox;

  const isLightboxOpen = lightbox !== null;

  // Lock body scroll and manage focus while lightbox is open.
  useEffect(() => {
    if (!isLightboxOpen) return;
    if (!triggerRef.current && document.activeElement instanceof HTMLElement) {
      triggerRef.current = document.activeElement;
    }
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    lightboxCloseBtnRef.current?.focus();

    return () => {
      document.body.style.overflow = prevOverflow;
      const trigger = triggerRef.current;
      triggerRef.current = null;
      if (trigger && trigger.isConnected) {
        trigger.focus();
      }
    };
  }, [isLightboxOpen, triggerRef]);

  // Close lightbox with Escape, navigate with arrow keys, and trap Tab focus.
  useEffect(() => {
    if (!isLightboxOpen) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const current = lightboxStateRef.current;
      if (!current) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        setLightbox(null);
      } else if (event.key === 'ArrowLeft' && current.images.length > 1) {
        event.preventDefault();
        setLightbox((prev) =>
          prev ? { ...prev, index: (prev.index - 1 + prev.images.length) % prev.images.length } : null,
        );
      } else if (event.key === 'ArrowRight' && current.images.length > 1) {
        event.preventDefault();
        setLightbox((prev) =>
          prev ? { ...prev, index: (prev.index + 1) % prev.images.length } : null,
        );
      } else if (event.key === 'Tab') {
        const container = lightboxRef.current;
        if (!container) return;
        const focusables = Array.from(
          container.querySelectorAll<HTMLElement>(
            'a[href], button:not(:disabled), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (focusables.length === 0) {
          event.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (event.shiftKey) {
          if (!active || active === first || !container.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !container.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isLightboxOpen, setLightbox]);

  if (!lightbox || typeof document === 'undefined') {
    return null;
  }

  const activeImage = lightbox.images[lightbox.index];

  return createPortal(
    <div
      ref={lightboxRef}
      className="chat-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label="Просмотр изображения"
      onClick={(event) => {
        if (event.target === event.currentTarget) setLightbox(null);
      }}
    >
      <div className="chat-lightbox__bar">
        <span className="chat-lightbox__title">
          {activeImage?.originalName}
          {lightbox.images.length > 1
            ? ` (${lightbox.index + 1} / ${lightbox.images.length})`
            : ''}
        </span>
        <div className="chat-lightbox__actions">
          <a
            href={activeImage?.url}
            download={normalizeDownloadFilename(
              activeImage?.originalName,
              activeImage?.mimeType,
            )}
            className="chat-lightbox__btn"
          >
            <Download size={16} aria-hidden="true" />
            <span>Скачать</span>
          </a>
          <button
            ref={lightboxCloseBtnRef}
            type="button"
            className="chat-lightbox__btn"
            aria-label="Закрыть просмотр"
            onClick={() => setLightbox(null)}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
      </div>

      {lightbox.images.length > 1 ? (
        <button
          type="button"
          className="chat-lightbox__btn chat-lightbox__nav chat-lightbox__nav--prev"
          aria-label="Предыдущее изображение"
          onClick={() =>
            setLightbox((prev) =>
              prev
                ? {
                    ...prev,
                    index: (prev.index - 1 + prev.images.length) % prev.images.length,
                  }
                : null,
            )
          }
        >
          <ChevronLeft size={20} aria-hidden="true" />
        </button>
      ) : null}

      <img
        src={activeImage?.url}
        alt={activeImage?.originalName ?? ''}
        width={1120}
        height={840}
        style={{ width: 'auto', height: 'auto' }}
        className="chat-lightbox__img"
      />

      {lightbox.images.length > 1 ? (
        <button
          type="button"
          className="chat-lightbox__btn chat-lightbox__nav chat-lightbox__nav--next"
          aria-label="Следующее изображение"
          onClick={() =>
            setLightbox((prev) =>
              prev ? { ...prev, index: (prev.index + 1) % prev.images.length } : null,
            )
          }
        >
          <ChevronRight size={20} aria-hidden="true" />
        </button>
      ) : null}
    </div>,
    document.body,
  );
}
