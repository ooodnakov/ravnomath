import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { ExternalLink, FileText, Paperclip } from 'lucide-react';
import { ApiError } from '../api';
import { showToast } from '../components/AppToaster';
import { AnnotatorNotesPanel } from './AnnotatorNotesPanel';
import { AnnotatorSvgLayer, type OcrHighlightBox } from './AnnotatorSvgLayer';
import { AnnotatorToolbar } from './AnnotatorToolbar';
import {
  COLOR_OPTIONS,
  ZOOM_STEPS,
  clamp01,
  clientPointToNormalized,
  computeAnnotatorMetrics,
  computeLiveDragBox,
  formatFileSize,
  nextZoomValue,
  roundCoord,
} from './annotatorMath';
import type { AnnotatorMode, DragRectState, PendingDraft, RotationDeg } from './annotatorMath';
import { createAttachmentAnnotation, deleteAttachmentAnnotation } from './teacherApi';
import type { PhotoAnnotation, SubmissionAttachment } from './teacherTypes';

const MIN_ZOOM = ZOOM_STEPS[0];
const MAX_ZOOM = ZOOM_STEPS[ZOOM_STEPS.length - 1];

function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(value * 100) / 100));
}

function stepZoom(currentZoom: number, delta: number): number {
  const exactIdx = ZOOM_STEPS.findIndex((step) => Math.abs(step - currentZoom) < 0.01);
  if (exactIdx >= 0) {
    return nextZoomValue(currentZoom, delta);
  }
  if (delta > 0) {
    return ZOOM_STEPS.find((step) => step > currentZoom + 0.005) ?? MAX_ZOOM;
  }
  if (delta < 0) {
    for (let i = ZOOM_STEPS.length - 1; i >= 0; i -= 1) {
      if (ZOOM_STEPS[i] < currentZoom - 0.005) return ZOOM_STEPS[i];
    }
    return MIN_ZOOM;
  }
  return clampZoom(currentZoom);
}

export interface PhotoFocusRequest {
  seq: number;
  attachmentId?: string | null;
  region?: { x: number; y: number; w: number; h: number } | null;
}

export interface PhotoAnnotatorProps {
  attachments: SubmissionAttachment[];
  allAttachments?: SubmissionAttachment[];
  preferredAttachmentId?: string | null;
  focusRequest?: PhotoFocusRequest | null;
  ocrHighlightsByAttachment?: ReadonlyMap<string, OcrHighlightBox[]>;
  shortcutsDisabled?: boolean;
  onHasPendingDraftChange?: (hasDraft: boolean) => void;
  onAnnotationCreated: (attachmentId: string, annotation: PhotoAnnotation) => void;
  onAnnotationDeleted: (attachmentId: string, annotationId: string) => void;
}

export function PhotoAnnotator({
  attachments,
  allAttachments,
  preferredAttachmentId = null,
  focusRequest = null,
  ocrHighlightsByAttachment,
  shortcutsDisabled = false,
  onHasPendingDraftChange,
  onAnnotationCreated,
  onAnnotationDeleted,
}: PhotoAnnotatorProps) {
  const [showAllFiles, setShowAllFiles] = useState(false);
  const visibleAttachments = useMemo(() => {
    if (attachments.length > 0 && !showAllFiles) return attachments;
    if (allAttachments && allAttachments.length > 0) return allAttachments;
    return attachments;
  }, [attachments, allAttachments, showAllFiles]);

  const [activeId, setActiveId] = useState<string>('');
  const [zoom, setZoom] = useState<number>(1);
  const [rotation, setRotation] = useState<RotationDeg>(0);
  const [mode, setMode] = useState<AnnotatorMode>('pin');
  const [color, setColor] = useState<string>(COLOR_OPTIONS[0].value);

  const [selectedAnnId, setSelectedAnnId] = useState<string | null>(null);
  const [pendingDraft, setPendingDraft] = useState<PendingDraft | null>(null);
  const [draftComment, setDraftComment] = useState<string>('');
  const [savingDraft, setSavingDraft] = useState(false);
  const [deletingAnnId, setDeletingAnnId] = useState<string | null>(null);

  const [imgSize, setImgSize] = useState<{ width: number; height: number } | null>(null);
  const [stageWidth, setStageWidth] = useState<number>(620);
  const [dragRect, setDragRect] = useState<DragRectState | null>(null);
  const [stageFocused, setStageFocused] = useState(false);
  const [isPinching, setIsPinching] = useState(false);

  const sectionRef = useRef<HTMLElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const commentInputRef = useRef<HTMLTextAreaElement | null>(null);
  const focusTimerRef = useRef<number | null>(null);
  const lastHandledFocusSeqRef = useRef<number>(0);

  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const draftCommentRef = useRef(draftComment);
  draftCommentRef.current = draftComment;
  const escapeStateRef = useRef({
    hasPendingDraft: false,
    hasDragRect: false,
    hasSelection: false,
  });
  escapeStateRef.current = {
    hasPendingDraft: pendingDraft !== null,
    hasDragRect: dragRect !== null,
    hasSelection: selectedAnnId !== null,
  };

  const touchPointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStateRef = useRef<{ initialDistance: number; initialZoom: number } | null>(null);
  const lastTouchPinAtRef = useRef<number>(0);

  const clearTouchPointer = useCallback((pointerId: number) => {
    if (!touchPointersRef.current.has(pointerId)) return;
    touchPointersRef.current.delete(pointerId);
    if (touchPointersRef.current.size < 2) {
      pinchStateRef.current = null;
      setIsPinching(false);
    } else if (touchPointersRef.current.size === 2) {
      const pts = [...touchPointersRef.current.values()];
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      pinchStateRef.current =
        dist > 8 ? { initialDistance: dist, initialZoom: zoomRef.current } : null;
    }
  }, []);

  const clearAllTouchPointers = useCallback(() => {
    touchPointersRef.current.clear();
    pinchStateRef.current = null;
    setIsPinching(false);
  }, []);

  const activeAttachment = useMemo(() => {
    if (visibleAttachments.length === 0) return null;
    return visibleAttachments.find((item) => item.id === activeId) ?? visibleAttachments[0];
  }, [visibleAttachments, activeId]);

  const isPdf = Boolean(
    activeAttachment &&
      (activeAttachment.mimeType === 'application/pdf' ||
        activeAttachment.originalName.toLowerCase().endsWith('.pdf')),
  );

  useEffect(() => {
    if (!activeAttachment) return;
    setActiveId(activeAttachment.id);
    setZoom(1);
    setRotation(0);
    setSelectedAnnId(null);
    setPendingDraft(null);
    setDraftComment('');
    setDragRect(null);
    clearAllTouchPointers();
    setImgSize(
      activeAttachment.width && activeAttachment.height
        ? { width: activeAttachment.width, height: activeAttachment.height }
        : null,
    );
  }, [activeAttachment?.id, clearAllTouchPointers]);

  useEffect(() => {
    if (attachments.length > 0) {
      setShowAllFiles(false);
    }
  }, [attachments]);

  useEffect(() => {
    if (!preferredAttachmentId) return;
    if (visibleAttachments.some((item) => item.id === preferredAttachmentId)) {
      setActiveId(preferredAttachmentId);
    }
  }, [preferredAttachmentId, visibleAttachments]);

  useEffect(() => {
    if (!focusRequest || focusRequest.seq === lastHandledFocusSeqRef.current) return;
    if (focusRequest.attachmentId) {
      if (visibleAttachments.some((item) => item.id === focusRequest.attachmentId)) {
        if (activeId !== focusRequest.attachmentId) {
          setActiveId(focusRequest.attachmentId);
          return;
        }
      } else if (allAttachments?.some((item) => item.id === focusRequest.attachmentId)) {
        setShowAllFiles(true);
        setActiveId(focusRequest.attachmentId);
        return;
      }
    }

    lastHandledFocusSeqRef.current = focusRequest.seq;
    setStageFocused(true);
    if (focusTimerRef.current !== null) {
      window.clearTimeout(focusTimerRef.current);
    }
    focusTimerRef.current = window.setTimeout(() => {
      setStageFocused(false);
      focusTimerRef.current = null;
    }, 1200);

    const targetRegion = focusRequest.region;
    const rafId = window.requestAnimationFrame(() => {
      const reduceMotion =
        typeof window !== 'undefined' &&
        Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
      const scrollBehavior: ScrollBehavior = reduceMotion ? 'auto' : 'smooth';

      const sectionEl = sectionRef.current;
      if (sectionEl) {
        const rect = sectionEl.getBoundingClientRect();
        const needsViewportScroll =
          rect.top < 0 || rect.top > window.innerHeight * 0.6 || rect.bottom < 120;
        if (needsViewportScroll) {
          sectionEl.scrollIntoView({ behavior: scrollBehavior, block: 'start' });
        }
      }

      const stage = stageRef.current;
      if (!stage) return;
      if (targetRegion) {
        const currentMetrics = computeAnnotatorMetrics(imgSize, stageWidth, zoom, rotation);
        const cx = clamp01(targetRegion.x + targetRegion.w / 2);
        const cy = clamp01(targetRegion.y + targetRegion.h / 2);
        let vx = cx;
        let vy = cy;
        if (rotation === 90) {
          vx = 1 - cy;
          vy = cx;
        } else if (rotation === 180) {
          vx = 1 - cx;
          vy = 1 - cy;
        } else if (rotation === 270) {
          vx = cy;
          vy = 1 - cx;
        }
        const targetTop = Math.max(
          0,
          Math.round(vy * currentMetrics.boxH + 12 - stage.clientHeight * 0.42),
        );
        const targetLeft = Math.max(
          0,
          Math.round(vx * currentMetrics.boxW + 12 - stage.clientWidth * 0.5),
        );
        stage.scrollTo({ top: targetTop, left: targetLeft, behavior: scrollBehavior });
      }
    });

    return () => window.cancelAnimationFrame(rafId);
  }, [focusRequest, visibleAttachments, allAttachments, activeId, imgSize, stageWidth, zoom, rotation]);

  useEffect(() => {
    return () => {
      if (focusTimerRef.current !== null) {
        window.clearTimeout(focusTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const width = Math.floor(entry.contentRect.width);
      if (width > 120) setStageWidth(width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [activeAttachment?.id]);

  useEffect(() => {
    if (pendingDraft && commentInputRef.current) {
      commentInputRef.current.focus();
    }
  }, [pendingDraft]);

  useEffect(() => {
    onHasPendingDraftChange?.(pendingDraft !== null);
  }, [pendingDraft, onHasPendingDraftChange]);

  useEffect(() => {
    return () => {
      onHasPendingDraftChange?.(false);
    };
  }, [onHasPendingDraftChange]);

  useEffect(() => {
    const onWindowPointerEnd = (event: PointerEvent) => {
      if (event.pointerType === 'touch') {
        clearTouchPointer(event.pointerId);
      }
    };
    window.addEventListener('pointerup', onWindowPointerEnd);
    window.addEventListener('pointercancel', onWindowPointerEnd);
    window.addEventListener('blur', clearAllTouchPointers);
    return () => {
      window.removeEventListener('pointerup', onWindowPointerEnd);
      window.removeEventListener('pointercancel', onWindowPointerEnd);
      window.removeEventListener('blur', clearAllTouchPointers);
    };
  }, [clearTouchPointer, clearAllTouchPointers]);

  useEffect(() => {
    if (!activeAttachment || isPdf || shortcutsDisabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      const isEditable =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        Boolean(target?.isContentEditable);

      if (event.key === 'Escape') {
        if (target === commentInputRef.current) {
          event.preventDefault();
          setPendingDraft(null);
          setDraftComment('');
          setDragRect(null);
          return;
        }
        if (isEditable) return;
        const { hasPendingDraft, hasDragRect, hasSelection } = escapeStateRef.current;
        if (hasPendingDraft || hasDragRect || hasSelection) {
          event.preventDefault();
          setPendingDraft(null);
          setDraftComment('');
          setDragRect(null);
          setSelectedAnnId(null);
        }
        return;
      }

      if (isEditable) return;

      const key = event.key.toLowerCase();
      if (key === 'v' || key === 'м') {
        event.preventDefault();
        setMode('view');
      } else if (key === 'p' || key === 'з') {
        event.preventDefault();
        setMode('pin');
      } else if (key === 'r' || key === 'к') {
        event.preventDefault();
        setMode('rect');
      } else if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        setZoom((cur) => stepZoom(cur, 1));
      } else if (event.key === '-' || event.key === '−') {
        event.preventDefault();
        setZoom((cur) => stepZoom(cur, -1));
      } else if (event.key === '0') {
        event.preventDefault();
        setZoom(1);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeAttachment, isPdf, shortcutsDisabled]);

  const hasExtraFiles =
    allAttachments !== undefined &&
    allAttachments.length > attachments.length &&
    allAttachments.length > 0;

  if (!activeAttachment) {
    return (
      <div className="annotator-empty">
        <div className="annotator-empty__row">
          <Paperclip size={16} aria-hidden="true" />
          <span>К этому заданию файлы не прикреплены.</span>
        </div>
        {hasExtraFiles ? (
          <button
            type="button"
            className="btn btn--secondary teacher-btn-sm"
            onClick={() => setShowAllFiles(true)}
          >
            Показать все файлы работы ({allAttachments?.length ?? 0})
          </button>
        ) : null}
      </div>
    );
  }

  const metrics = computeAnnotatorMetrics(imgSize, stageWidth, zoom, rotation);
  const { natW, natH, renderW, renderH, boxW, boxH } = metrics;

  const handleStagePointerDownCapture = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'touch' || isPdf) return;
    touchPointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (touchPointersRef.current.size === 2) {
      const pts = [...touchPointersRef.current.values()];
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      if (dist > 8) {
        pinchStateRef.current = { initialDistance: dist, initialZoom: zoomRef.current };
        setIsPinching(true);
      }
      setDragRect(null);
      if (
        lastTouchPinAtRef.current > 0 &&
        Date.now() - lastTouchPinAtRef.current < 350 &&
        draftCommentRef.current === ''
      ) {
        setPendingDraft(null);
        lastTouchPinAtRef.current = 0;
      }
    } else if (touchPointersRef.current.size > 2) {
      pinchStateRef.current = null;
    }
  };

  const handleStagePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'touch' || !touchPointersRef.current.has(event.pointerId)) return;
    touchPointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (touchPointersRef.current.size !== 2) return;

    const pts = [...touchPointersRef.current.values()];
    const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    if (dist <= 8) return;

    if (!pinchStateRef.current) {
      pinchStateRef.current = { initialDistance: dist, initialZoom: zoomRef.current };
      setIsPinching(true);
      return;
    }

    const { initialDistance, initialZoom } = pinchStateRef.current;
    setZoom(clampZoom(initialZoom * (dist / initialDistance)));
  };

  const handleStagePointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'touch') return;
    clearTouchPointer(event.pointerId);
  };

  const handleSvgPointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 || isPdf || mode === 'view') return;
    if (event.pointerType === 'touch' && touchPointersRef.current.size >= 2) return;
    const target = event.target as Element | null;
    if (target?.closest('[data-annotation-marker="true"]')) return;

    const pt = clientPointToNormalized(svgRef.current, event.clientX, event.clientY, natW, natH);
    if (!pt) return;

    if (mode === 'pin') {
      if (event.pointerType === 'touch') {
        lastTouchPinAtRef.current = Date.now();
      } else {
        lastTouchPinAtRef.current = 0;
      }
      setSelectedAnnId(null);
      setPendingDraft({ kind: 'pin', geometry: { x: pt.x, y: pt.y } });
      setDraftComment('');
      return;
    }

    if (mode === 'rect') {
      if (dragRect) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      setSelectedAnnId(null);
      setPendingDraft(null);
      setDragRect({
        pointerId: event.pointerId,
        startX: pt.x,
        startY: pt.y,
        currentX: pt.x,
        currentY: pt.y,
      });
    }
  };

  const handleSvgPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!dragRect || event.pointerId !== dragRect.pointerId) return;
    const pt = clientPointToNormalized(svgRef.current, event.clientX, event.clientY, natW, natH);
    if (!pt) return;
    setDragRect((prev) => (prev ? { ...prev, currentX: pt.x, currentY: pt.y } : null));
  };

  const handleSvgPointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!dragRect || event.pointerId !== dragRect.pointerId) return;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // ignore if capture already released
    }
    const x = roundCoord(Math.min(dragRect.startX, dragRect.currentX));
    const y = roundCoord(Math.min(dragRect.startY, dragRect.currentY));
    const w = roundCoord(Math.abs(dragRect.currentX - dragRect.startX));
    const h = roundCoord(Math.abs(dragRect.currentY - dragRect.startY));
    setDragRect(null);

    if (w < 0.015 || h < 0.015) return;
    setPendingDraft({ kind: 'rect', geometry: { x, y, w, h } });
    setDraftComment('');
  };

  const handleSaveDraft = async () => {
    if (!pendingDraft || savingDraft) return;
    setSavingDraft(true);
    try {
      const created = await createAttachmentAnnotation(activeAttachment.id, {
        kind: pendingDraft.kind,
        geometry: pendingDraft.geometry,
        commentMd: draftComment.trim(),
        color,
      });
      onAnnotationCreated(activeAttachment.id, created);
      setPendingDraft(null);
      setDraftComment('');
      setSelectedAnnId(created.id);
      showToast({ title: 'Пометка сохранена', type: 'success', timeout: 3000 });
    } catch (error) {
      showToast({
        title: 'Не получилось сохранить пометку',
        description: error instanceof ApiError ? error.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setSavingDraft(false);
    }
  };

  const handleDeleteAnnotation = async (annotationId: string) => {
    if (deletingAnnId) return;
    setDeletingAnnId(annotationId);
    try {
      await deleteAttachmentAnnotation(activeAttachment.id, annotationId);
      onAnnotationDeleted(activeAttachment.id, annotationId);
      if (selectedAnnId === annotationId) setSelectedAnnId(null);
      showToast({ title: 'Пометка удалена', type: 'success', timeout: 3000 });
    } catch (error) {
      showToast({
        title: 'Не получилось удалить пометку',
        description: error instanceof ApiError ? error.message : 'Попробуйте ещё раз.',
        type: 'error',
        timeout: 5000,
      });
    } finally {
      setDeletingAnnId(null);
    }
  };

  const annotations = activeAttachment.annotations ?? [];
  const nextNumber = annotations.length + 1;
  const liveDragBox = computeLiveDragBox(dragRect, natW, natH);

  return (
    <section ref={sectionRef} className="annotator" aria-label="Вложения и разметка решения">
      <div className="annotator-head">
        <div className="annotator-files" role="tablist" aria-label="Файлы решения">
          {visibleAttachments.map((file, idx) => {
            const isActive = file.id === activeAttachment.id;
            const annCount = file.annotations?.length ?? 0;
            const ocrCount = ocrHighlightsByAttachment?.get(file.id)?.length ?? 0;
            return (
              <button
                key={file.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={`annotator-file-tab${isActive ? ' annotator-file-tab--active' : ''}${ocrCount > 0 ? ' annotator-file-tab--ocr' : ''}`}
                onClick={() => setActiveId(file.id)}
              >
                {file.mimeType === 'application/pdf' ? (
                  <FileText size={15} aria-hidden="true" />
                ) : (
                  <Paperclip size={15} aria-hidden="true" />
                )}
                <span>Страница {idx + 1}</span>
                {annCount > 0 ? <span className="annotator-file-tab__count num">{annCount}</span> : null}
              </button>
            );
          })}
        </div>

        <div className="annotator-head__meta">
          {hasExtraFiles ? (
            <button
              type="button"
              className="btn btn--quiet teacher-btn-sm"
              onClick={() => setShowAllFiles((v) => !v)}
            >
              {showAllFiles
                ? `Файлы к заданию (${attachments.length})`
                : `Все файлы работы (${allAttachments?.length ?? 0})`}
            </button>
          ) : null}
          <a
            className="btn btn--quiet teacher-btn-sm"
            href={activeAttachment.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            <ExternalLink size={15} aria-hidden="true" />
            <span>Открыть</span>
          </a>
        </div>
      </div>

      {!isPdf ? (
        <AnnotatorToolbar
          mode={mode}
          color={color}
          zoom={zoom}
          rotation={rotation}
          onModeChange={setMode}
          onColorChange={setColor}
          onZoomStep={(delta) => setZoom((cur) => stepZoom(cur, delta))}
          onZoomReset={() => setZoom(1)}
          onRotate={() => setRotation((prev) => (((prev + 90) % 360) as RotationDeg))}
        />
      ) : null}

      {isPdf ? (
        <div className="annotator-pdf-wrap">
          <div className="annotator-file-caption meta">
            <span>{activeAttachment.originalName || 'PDF-файл'}</span>
            {activeAttachment.sizeBytes > 0 ? (
              <span className="num">{formatFileSize(activeAttachment.sizeBytes)}</span>
            ) : null}
          </div>
          <iframe
            className="annotator-pdf"
            src={activeAttachment.url}
            title={activeAttachment.originalName || 'PDF-решение ученика'}
          />
        </div>
      ) : (
        <div
          ref={stageRef}
          className={`annotator-stage${dragRect ? ' annotator-stage--dragging' : ''}${isPinching ? ' annotator-stage--pinching' : ''}${stageFocused ? ' annotator-stage--focused' : ''}`}
          onPointerDownCapture={handleStagePointerDownCapture}
          onPointerMove={handleStagePointerMove}
          onPointerUp={handleStagePointerEnd}
          onPointerCancel={handleStagePointerEnd}
        >
          <div
            className="annotator-rotator"
            style={{ width: `${boxW}px`, height: `${boxH}px` }}
          >
            <div
              className="annotator-surface"
              style={{
                width: `${renderW}px`,
                height: `${renderH}px`,
                transform: `translate(-50%, -50%) rotate(${rotation}deg)`,
              }}
            >
              <img
                src={activeAttachment.url}
                alt={activeAttachment.originalName || 'Фото решения ученика'}
                width={natW}
                height={natH}
                className="annotator-image"
                draggable={false}
                onLoad={(event) => {
                  const nw = event.currentTarget.naturalWidth;
                  const nh = event.currentTarget.naturalHeight;
                  if (nw > 0 && nh > 0) setImgSize({ width: nw, height: nh });
                }}
              />
              <AnnotatorSvgLayer
                svgRef={svgRef}
                mode={mode}
                rotation={rotation}
                color={color}
                metrics={metrics}
                annotations={annotations}
                ocrHighlights={ocrHighlightsByAttachment?.get(activeAttachment.id) ?? []}
                selectedAnnId={selectedAnnId}
                pendingDraft={pendingDraft}
                liveDragBox={liveDragBox}
                nextNumber={nextNumber}
                onPointerDown={handleSvgPointerDown}
                onPointerMove={handleSvgPointerMove}
                onPointerUp={handleSvgPointerUp}
                onPointerCancel={() => setDragRect(null)}
                onSelectMarker={(annId) => {
                  setSelectedAnnId(annId);
                  setPendingDraft(null);
                }}
              />
            </div>
          </div>
        </div>
      )}

      {!isPdf && !pendingDraft ? (
        <p className="annotator-hint meta">
          {mode === 'pin'
            ? 'Нажмите на нужное место на фото, чтобы поставить пронумерованный пин.'
            : mode === 'rect'
              ? 'Проведите мышью по фото, чтобы выделить фрагмент рамкой.'
              : 'Нажмите на пометку на фото или в списке ниже, чтобы открыть комментарий.'}
        </p>
      ) : null}

      <AnnotatorNotesPanel
        attachmentId={activeAttachment.id}
        annotations={annotations}
        selectedAnnId={selectedAnnId}
        pendingDraft={pendingDraft}
        draftComment={draftComment}
        color={color}
        nextNumber={nextNumber}
        savingDraft={savingDraft}
        deletingAnnId={deletingAnnId}
        commentInputRef={commentInputRef}
        onDraftCommentChange={setDraftComment}
        onCancelDraft={() => {
          setPendingDraft(null);
          setDraftComment('');
        }}
        onSaveDraft={() => void handleSaveDraft()}
        onSelectAnnotation={setSelectedAnnId}
        onDeleteAnnotation={(id) => void handleDeleteAnnotation(id)}
      />
    </section>
  );
}
