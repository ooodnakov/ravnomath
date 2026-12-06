import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { Toast } from '@base-ui/react/toast';
import {
  ExternalLink,
  FileText,
  MapPin,
  MousePointer2,
  Paperclip,
  RotateCw,
  Square,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { ApiError } from '../api';
import { MathMarkdown } from '../math/MathMarkdown';
import { MathText } from '../math/MathText';
import { createAttachmentAnnotation, deleteAttachmentAnnotation } from './teacherApi';
import type {
  AnnotationGeometry,
  AnnotationKind,
  PhotoAnnotation,
  SubmissionAttachment,
} from './teacherTypes';

type AnnotatorMode = 'view' | 'pin' | 'rect';
type RotationDeg = 0 | 90 | 180 | 270;

const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5];

const COLOR_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '#1f4fd8', label: 'Синий цвет пометки' },
  { value: '#d64545', label: 'Красный цвет пометки' },
  { value: '#146b45', label: 'Зелёный цвет пометки' },
];

interface PendingDraft {
  kind: AnnotationKind;
  geometry: AnnotationGeometry;
}

interface DragRectState {
  pointerId: number;
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
}

export interface PhotoAnnotatorProps {
  attachments: SubmissionAttachment[];
  allAttachments?: SubmissionAttachment[];
  onAnnotationCreated: (attachmentId: string, annotation: PhotoAnnotation) => void;
  onAnnotationDeleted: (attachmentId: string, annotationId: string) => void;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function roundCoord(value: number): number {
  return Math.round(clamp01(value) * 10000) / 10000;
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes}\u00A0Б`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)}\u00A0КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')}\u00A0МБ`;
}

export function PhotoAnnotator({
  attachments,
  allAttachments,
  onAnnotationCreated,
  onAnnotationDeleted,
}: PhotoAnnotatorProps) {
  const toast = Toast.useToastManager();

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

  const stageRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const commentInputRef = useRef<HTMLTextAreaElement | null>(null);

  const activeAttachment = useMemo(() => {
    if (visibleAttachments.length === 0) return null;
    return visibleAttachments.find((item) => item.id === activeId) ?? visibleAttachments[0];
  }, [visibleAttachments, activeId]);

  useEffect(() => {
    if (!activeAttachment) return;
    setActiveId(activeAttachment.id);
    setZoom(1);
    setRotation(0);
    setSelectedAnnId(null);
    setPendingDraft(null);
    setDraftComment('');
    setDragRect(null);
    setImgSize(
      activeAttachment.width && activeAttachment.height
        ? { width: activeAttachment.width, height: activeAttachment.height }
        : null,
    );
  }, [activeAttachment?.id]);

  useEffect(() => {
    if (attachments.length > 0) {
      setShowAllFiles(false);
    }
  }, [attachments]);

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

  const isPdf =
    activeAttachment.mimeType === 'application/pdf' ||
    activeAttachment.originalName.toLowerCase().endsWith('.pdf');

  const natW = imgSize?.width && imgSize.width > 0 ? imgSize.width : 1000;
  const natH = imgSize?.height && imgSize.height > 0 ? imgSize.height : 750;
  const isQuarterTurn = rotation === 90 || rotation === 270;

  const usableStageW = Math.max(240, stageWidth - 24);
  const visualNatW = isQuarterTurn ? natH : natW;
  const baseScale = Math.min(1.5, usableStageW / visualNatW);
  const renderW = Math.max(120, Math.round(natW * baseScale * zoom));
  const renderH = Math.max(120, Math.round(natH * baseScale * zoom));
  const boxW = isQuarterTurn ? renderH : renderW;
  const boxH = isQuarterTurn ? renderW : renderH;

  // Keep SVG markers proportional in screen pixels regardless of source resolution or zoom
  const pxPerSvgUnit = renderW / natW;
  const pinRadius = Math.max(8, Math.round(13 / pxPerSvgUnit));
  const strokeUnit = Math.max(1.5, 2.2 / pxPerSvgUnit);
  const fontUnit = Math.max(8, Math.round(13 / pxPerSvgUnit));
  const badgeSize = Math.max(14, Math.round(22 / pxPerSvgUnit));

  const clientToNormalized = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const ctm = svg.getScreenCTM();
    if (!ctm) return null;
    const pt = svg.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const local = pt.matrixTransform(ctm.inverse());
    return {
      x: roundCoord(local.x / natW),
      y: roundCoord(local.y / natH),
    };
  };

  const handleSvgPointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 || isPdf) return;
    if (mode === 'view') return;

    const target = event.target as Element | null;
    if (target?.closest('[data-annotation-marker="true"]')) {
      return;
    }

    const pt = clientToNormalized(event.clientX, event.clientY);
    if (!pt) return;

    if (mode === 'pin') {
      setSelectedAnnId(null);
      setPendingDraft({ kind: 'pin', geometry: { x: pt.x, y: pt.y } });
      setDraftComment('');
      return;
    }

    if (mode === 'rect') {
      if (dragRect) return; // multi-touch protection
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
    const pt = clientToNormalized(event.clientX, event.clientY);
    if (!pt) return;
    setDragRect((prev) =>
      prev ? { ...prev, currentX: pt.x, currentY: pt.y } : null,
    );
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

    if (w < 0.015 || h < 0.015) {
      return;
    }

    setPendingDraft({
      kind: 'rect',
      geometry: { x, y, w, h },
    });
    setDraftComment('');
  };

  const handleZoomStep = (delta: number) => {
    const idx = ZOOM_STEPS.findIndex((s) => Math.abs(s - zoom) < 0.01);
    const currentIdx = idx >= 0 ? idx : ZOOM_STEPS.indexOf(1);
    const nextIdx = Math.max(0, Math.min(ZOOM_STEPS.length - 1, currentIdx + delta));
    setZoom(ZOOM_STEPS[nextIdx]);
  };

  const handleRotate = () => {
    setRotation((prev) => (((prev + 90) % 360) as RotationDeg));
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
      toast.add({ title: 'Пометка сохранена', type: 'success', timeout: 3000 });
    } catch (error) {
      toast.add({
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
      toast.add({ title: 'Пометка удалена', type: 'success', timeout: 3000 });
    } catch (error) {
      toast.add({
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

  const liveDragBox = dragRect
    ? {
        x: Math.min(dragRect.startX, dragRect.currentX) * natW,
        y: Math.min(dragRect.startY, dragRect.currentY) * natH,
        w: Math.abs(dragRect.currentX - dragRect.startX) * natW,
        h: Math.abs(dragRect.currentY - dragRect.startY) * natH,
      }
    : null;

  return (
    <section className="annotator" aria-label="Вложения и разметка решения">
      <div className="annotator-head">
        <div className="annotator-files" role="tablist" aria-label="Файлы решения">
          {visibleAttachments.map((file, idx) => {
            const isActive = file.id === activeAttachment.id;
            const annCount = file.annotations?.length ?? 0;
            return (
              <button
                key={file.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={`annotator-file-tab${isActive ? ' annotator-file-tab--active' : ''}`}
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
        <div className="annotator-toolbar" role="toolbar" aria-label="Инструменты разметки">
          <div className="annotator-toolgroup" aria-label="Режим разметки">
            <button
              type="button"
              className={`annotator-tool${mode === 'view' ? ' annotator-tool--active' : ''}`}
              aria-pressed={mode === 'view'}
              onClick={() => setMode('view')}
            >
              <MousePointer2 size={15} aria-hidden="true" />
              <span>Просмотр</span>
            </button>
            <button
              type="button"
              className={`annotator-tool${mode === 'pin' ? ' annotator-tool--active' : ''}`}
              aria-pressed={mode === 'pin'}
              onClick={() => setMode('pin')}
            >
              <MapPin size={15} aria-hidden="true" />
              <span>Пин</span>
            </button>
            <button
              type="button"
              className={`annotator-tool${mode === 'rect' ? ' annotator-tool--active' : ''}`}
              aria-pressed={mode === 'rect'}
              onClick={() => setMode('rect')}
            >
              <Square size={15} aria-hidden="true" />
              <span>Рамка</span>
            </button>
          </div>

          <div className="annotator-toolgroup" aria-label="Цвет пометки">
            {COLOR_OPTIONS.map((swatch) => (
              <button
                key={swatch.value}
                type="button"
                className={`annotator-swatch${color === swatch.value ? ' annotator-swatch--active' : ''}`}
                aria-label={swatch.label}
                aria-pressed={color === swatch.value}
                onClick={() => setColor(swatch.value)}
              >
                <span
                  className="annotator-swatch__dot"
                  style={{ backgroundColor: swatch.value }}
                  aria-hidden="true"
                />
              </button>
            ))}
          </div>

          <div className="annotator-toolgroup annotator-toolgroup--zoom" aria-label="Масштаб и поворот">
            <button
              type="button"
              className="annotator-icon-btn"
              aria-label="Уменьшить"
              disabled={zoom <= ZOOM_STEPS[0]}
              onClick={() => handleZoomStep(-1)}
            >
              <ZoomOut size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="annotator-zoom-reset num"
              aria-label="Сбросить масштаб до 100%"
              onClick={() => setZoom(1)}
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              className="annotator-icon-btn"
              aria-label="Увеличить"
              disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]}
              onClick={() => handleZoomStep(1)}
            >
              <ZoomIn size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="annotator-icon-btn"
              aria-label={`Повернуть на 90 градусов, сейчас ${rotation} градусов`}
              onClick={handleRotate}
            >
              <RotateCw size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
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
          className={`annotator-stage${dragRect ? ' annotator-stage--dragging' : ''}`}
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
                  if (nw > 0 && nh > 0) {
                    setImgSize({ width: nw, height: nh });
                  }
                }}
              />
              <svg
                ref={svgRef}
                className={`annotator-svg annotator-svg--${mode}`}
                viewBox={`0 0 ${natW} ${natH}`}
                preserveAspectRatio="none"
                role="img"
                aria-label="Слой пометок на фото решения"
                onPointerDown={handleSvgPointerDown}
                onPointerMove={handleSvgPointerMove}
                onPointerUp={handleSvgPointerUp}
                onPointerCancel={() => setDragRect(null)}
              >
                {annotations.map((ann, idx) => {
                  const isSelected = ann.id === selectedAnnId;
                  const strokeColor = ann.color || '#1f4fd8';
                  const num = idx + 1;

                  if (ann.kind === 'rect') {
                    const rx = clamp01(ann.geometry.x) * natW;
                    const ry = clamp01(ann.geometry.y) * natH;
                    const rw = clamp01(ann.geometry.w ?? 0.1) * natW;
                    const rh = clamp01(ann.geometry.h ?? 0.1) * natH;
                    const badgeCx = rx + badgeSize * 0.5;
                    const badgeCy = ry + badgeSize * 0.5;

                    return (
                      <g
                        key={ann.id}
                        data-annotation-marker="true"
                        className="annotator-marker"
                        onClick={(event) => {
                          event.stopPropagation();
                          setSelectedAnnId(ann.id);
                          setPendingDraft(null);
                        }}
                      >
                        <rect
                          x={rx}
                          y={ry}
                          width={rw}
                          height={rh}
                          fill={strokeColor}
                          fillOpacity={isSelected ? 0.18 : 0.08}
                          stroke={strokeColor}
                          strokeWidth={isSelected ? strokeUnit * 1.6 : strokeUnit}
                          rx={strokeUnit * 1.5}
                        />
                        <g transform={`translate(${badgeCx} ${badgeCy}) rotate(${-rotation})`}>
                          <circle
                            cx={0}
                            cy={0}
                            r={pinRadius * 0.85}
                            fill={strokeColor}
                            stroke="#ffffff"
                            strokeWidth={strokeUnit * 0.9}
                          />
                          <text
                            x={0}
                            y={0}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill="#ffffff"
                            fontSize={fontUnit * 0.9}
                            fontWeight={600}
                            fontFamily="Golos Text Variable, system-ui, sans-serif"
                          >
                            {num}
                          </text>
                        </g>
                      </g>
                    );
                  }

                  const px = clamp01(ann.geometry.x) * natW;
                  const py = clamp01(ann.geometry.y) * natH;

                  return (
                    <g
                      key={ann.id}
                      data-annotation-marker="true"
                      className="annotator-marker"
                      transform={`translate(${px} ${py}) rotate(${-rotation})`}
                      onClick={(event) => {
                        event.stopPropagation();
                        setSelectedAnnId(ann.id);
                        setPendingDraft(null);
                      }}
                    >
                      {isSelected ? (
                        <circle
                          cx={0}
                          cy={0}
                          r={pinRadius + strokeUnit * 2.2}
                          fill="none"
                          stroke={strokeColor}
                          strokeWidth={strokeUnit}
                          strokeOpacity={0.65}
                        />
                      ) : null}
                      <circle
                        cx={0}
                        cy={0}
                        r={pinRadius}
                        fill={strokeColor}
                        stroke="#ffffff"
                        strokeWidth={strokeUnit}
                      />
                      <text
                        x={0}
                        y={0}
                        textAnchor="middle"
                        dominantBaseline="central"
                        fill="#ffffff"
                        fontSize={fontUnit}
                        fontWeight={600}
                        fontFamily="Golos Text Variable, system-ui, sans-serif"
                      >
                        {num}
                      </text>
                    </g>
                  );
                })}

                {liveDragBox ? (
                  <rect
                    x={liveDragBox.x}
                    y={liveDragBox.y}
                    width={liveDragBox.w}
                    height={liveDragBox.h}
                    fill={color}
                    fillOpacity={0.12}
                    stroke={color}
                    strokeWidth={strokeUnit}
                    strokeDasharray={`${strokeUnit * 3} ${strokeUnit * 2}`}
                  />
                ) : null}

                {pendingDraft && pendingDraft.kind === 'pin' ? (
                  <g
                    transform={`translate(${pendingDraft.geometry.x * natW} ${pendingDraft.geometry.y * natH}) rotate(${-rotation})`}
                  >
                    <circle
                      cx={0}
                      cy={0}
                      r={pinRadius}
                      fill={color}
                      fillOpacity={0.85}
                      stroke="#ffffff"
                      strokeWidth={strokeUnit}
                      strokeDasharray={`${strokeUnit * 2} ${strokeUnit}`}
                    />
                    <text
                      x={0}
                      y={0}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#ffffff"
                      fontSize={fontUnit}
                      fontWeight={600}
                      fontFamily="Golos Text Variable, system-ui, sans-serif"
                    >
                      {nextNumber}
                    </text>
                  </g>
                ) : null}

                {pendingDraft && pendingDraft.kind === 'rect' ? (
                  <rect
                    x={pendingDraft.geometry.x * natW}
                    y={pendingDraft.geometry.y * natH}
                    width={(pendingDraft.geometry.w ?? 0.1) * natW}
                    height={(pendingDraft.geometry.h ?? 0.1) * natH}
                    fill={color}
                    fillOpacity={0.14}
                    stroke={color}
                    strokeWidth={strokeUnit * 1.2}
                    strokeDasharray={`${strokeUnit * 3} ${strokeUnit * 2}`}
                  />
                ) : null}
              </svg>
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

      {pendingDraft ? (
        <div className="annotator-composer">
          <div className="annotator-composer__head">
            <span
              className="annotator-num-badge num"
              style={{ backgroundColor: color }}
              aria-hidden="true"
            >
              {nextNumber}
            </span>
            <span className="annotator-composer__title">
              {pendingDraft.kind === 'pin' ? 'Новый пин на фото' : 'Новая рамка на фото'}
            </span>
          </div>

          <label className="sr-only" htmlFor={`ann-comment-${activeAttachment.id}`}>
            Комментарий к пометке
          </label>
          <textarea
            ref={commentInputRef}
            id={`ann-comment-${activeAttachment.id}`}
            className="input annotator-composer__input"
            rows={2}
            value={draftComment}
            placeholder="Поясните ошибку или шаг решения, можно писать формулы в $...$…"
            onChange={(event) => setDraftComment(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                setPendingDraft(null);
                setDraftComment('');
                return;
              }
              if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
                void handleSaveDraft();
              }
            }}
          />

          {draftComment.trim() ? (
            <div className="annotator-preview">
              <span className="meta">Предпросмотр</span>
              <MathText text={draftComment.trim()} />
            </div>
          ) : null}

          <div className="annotator-composer__actions">
            <button
              type="button"
              className="btn btn--secondary teacher-btn-sm"
              onClick={() => {
                setPendingDraft(null);
                setDraftComment('');
              }}
              disabled={savingDraft}
            >
              Отмена
            </button>
            <button
              type="button"
              className="btn teacher-btn-sm"
              onClick={() => void handleSaveDraft()}
              disabled={savingDraft}
            >
              {savingDraft ? 'Сохраняем…' : 'Сохранить пометку'}
            </button>
          </div>
        </div>
      ) : null}

      {annotations.length > 0 ? (
        <ul className="annotator-list" aria-label="Список пометок на фото">
          {annotations.map((ann, idx) => {
            const isSelected = ann.id === selectedAnnId;
            return (
              <li
                key={ann.id}
                className={`annotator-item${isSelected ? ' annotator-item--selected' : ''}`}
              >
                <button
                  type="button"
                  className="annotator-item__main"
                  onClick={() => setSelectedAnnId(ann.id)}
                >
                  <span
                    className="annotator-num-badge num"
                    style={{ backgroundColor: ann.color || '#1f4fd8' }}
                  >
                    {idx + 1}
                  </span>
                  <div className="annotator-item__body">
                    <span className="annotator-item__kind meta">
                      {ann.kind === 'rect' ? 'Рамка' : 'Пин'}
                    </span>
                    <div className="annotator-item__text">
                      {ann.commentMd.trim() ? (
                        <MathMarkdown content={ann.commentMd} className="teacher-md-compact" />
                      ) : (
                        <span className="muted">Без комментария</span>
                      )}
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  className="annotator-item__delete"
                  aria-label={`Удалить пометку ${idx + 1}`}
                  disabled={deletingAnnId === ann.id}
                  onClick={() => void handleDeleteAnnotation(ann.id)}
                >
                  <Trash2 size={15} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
