import type { AnnotationGeometry, AnnotationKind } from './teacherTypes';

export type AnnotatorMode = 'view' | 'pin' | 'rect';
export type RotationDeg = 0 | 90 | 180 | 270;

export const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5];

export const COLOR_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '#1f4fd8', label: 'Синий цвет пометки' },
  { value: '#d64545', label: 'Красный цвет пометки' },
  { value: '#146b45', label: 'Зелёный цвет пометки' },
];

export interface PendingDraft {
  kind: AnnotationKind;
  geometry: AnnotationGeometry;
}

export interface DragRectState {
  pointerId: number;
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
}

export interface AnnotatorMetrics {
  natW: number;
  natH: number;
  renderW: number;
  renderH: number;
  boxW: number;
  boxH: number;
  pinRadius: number;
  strokeUnit: number;
  fontUnit: number;
  badgeSize: number;
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function roundCoord(value: number): number {
  return Math.round(clamp01(value) * 10000) / 10000;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes}\u00A0Б`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)}\u00A0КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')}\u00A0МБ`;
}

export function computeAnnotatorMetrics(
  imgSize: { width: number; height: number } | null,
  stageWidth: number,
  zoom: number,
  rotation: RotationDeg,
): AnnotatorMetrics {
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

  return {
    natW,
    natH,
    renderW,
    renderH,
    boxW,
    boxH,
    pinRadius,
    strokeUnit,
    fontUnit,
    badgeSize,
  };
}

export function nextZoomValue(currentZoom: number, delta: number): number {
  const idx = ZOOM_STEPS.findIndex((s) => Math.abs(s - currentZoom) < 0.01);
  const currentIdx = idx >= 0 ? idx : ZOOM_STEPS.indexOf(1);
  const nextIdx = Math.max(0, Math.min(ZOOM_STEPS.length - 1, currentIdx + delta));
  return ZOOM_STEPS[nextIdx];
}

export function clientPointToNormalized(
  svg: SVGSVGElement | null,
  clientX: number,
  clientY: number,
  natW: number,
  natH: number,
): { x: number; y: number } | null {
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
}

export function computeLiveDragBox(
  dragRect: DragRectState | null,
  natW: number,
  natH: number,
): { x: number; y: number; w: number; h: number } | null {
  if (!dragRect) return null;
  return {
    x: Math.min(dragRect.startX, dragRect.currentX) * natW,
    y: Math.min(dragRect.startY, dragRect.currentY) * natH,
    w: Math.abs(dragRect.currentX - dragRect.startX) * natW,
    h: Math.abs(dragRect.currentY - dragRect.startY) * natH,
  };
}
