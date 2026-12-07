import type { PointerEvent as ReactPointerEvent, RefObject } from 'react';
import { clamp01 } from './annotatorMath';
import type { AnnotatorMetrics, AnnotatorMode, PendingDraft, RotationDeg } from './annotatorMath';
import type { PhotoAnnotation } from './teacherTypes';

export interface OcrHighlightBox {
  id: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface AnnotatorSvgLayerProps {
  svgRef: RefObject<SVGSVGElement | null>;
  mode: AnnotatorMode;
  rotation: RotationDeg;
  color: string;
  metrics: AnnotatorMetrics;
  annotations: PhotoAnnotation[];
  ocrHighlights?: OcrHighlightBox[];
  selectedAnnId: string | null;
  pendingDraft: PendingDraft | null;
  liveDragBox: { x: number; y: number; w: number; h: number } | null;
  nextNumber: number;
  onPointerDown: (event: ReactPointerEvent<SVGSVGElement>) => void;
  onPointerMove: (event: ReactPointerEvent<SVGSVGElement>) => void;
  onPointerUp: (event: ReactPointerEvent<SVGSVGElement>) => void;
  onPointerCancel: () => void;
  onSelectMarker: (annotationId: string) => void;
}

export function AnnotatorSvgLayer({
  svgRef,
  mode,
  rotation,
  color,
  metrics,
  annotations,
  ocrHighlights = [],
  selectedAnnId,
  pendingDraft,
  liveDragBox,
  nextNumber,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onSelectMarker,
}: AnnotatorSvgLayerProps) {
  const { natW, natH, pinRadius, strokeUnit, fontUnit, badgeSize } = metrics;

  return (
    <svg
      ref={svgRef}
      className={`annotator-svg annotator-svg--${mode}`}
      viewBox={`0 0 ${natW} ${natH}`}
      preserveAspectRatio="none"
      role="img"
      aria-label="Слой пометок на фото решения"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
    >
      {ocrHighlights.map((box) => {
        const rx = clamp01(box.x) * natW;
        const ry = clamp01(box.y) * natH;
        const rw = clamp01(box.w) * natW;
        const rh = clamp01(box.h) * natH;
        const tagW = Math.max(badgeSize * 2.2, box.label.length * fontUnit * 0.7 + strokeUnit * 4);
        const tagH = badgeSize * 0.95;
        return (
          <g key={box.id} pointerEvents="none" className="annotator-ocr-box">
            <rect
              x={rx}
              y={ry}
              width={rw}
              height={rh}
              fill="#1f4fd8"
              fillOpacity={0.07}
              stroke="#1f4fd8"
              strokeWidth={strokeUnit * 1.15}
              strokeDasharray={`${strokeUnit * 4} ${strokeUnit * 2.5}`}
              rx={strokeUnit * 1.5}
            />
            {box.label ? (
              <g transform={`translate(${rx + strokeUnit * 2} ${Math.max(strokeUnit * 2, ry + strokeUnit * 2)}) rotate(${-rotation})`}>
                <rect
                  x={0}
                  y={0}
                  width={tagW}
                  height={tagH}
                  rx={strokeUnit * 1.5}
                  fill="#1f4fd8"
                  fillOpacity={0.92}
                />
                <text
                  x={tagW / 2}
                  y={tagH / 2}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill="#ffffff"
                  fontSize={fontUnit * 0.82}
                  fontWeight={600}
                  fontFamily="Golos Text Variable, system-ui, sans-serif"
                >
                  {box.label}
                </text>
              </g>
            ) : null}
          </g>
        );
      })}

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
                onSelectMarker(ann.id);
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
              onSelectMarker(ann.id);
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
  );
}
