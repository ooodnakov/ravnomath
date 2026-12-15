import { MapPin, MousePointer2, RotateCw, Square, ZoomIn, ZoomOut } from 'lucide-react';
import { COLOR_OPTIONS, ZOOM_STEPS } from './annotatorMath';
import type { AnnotatorMode, RotationDeg } from './annotatorMath';

export interface AnnotatorToolbarProps {
  mode: AnnotatorMode;
  color: string;
  zoom: number;
  rotation: RotationDeg;
  onModeChange: (mode: AnnotatorMode) => void;
  onColorChange: (color: string) => void;
  onZoomStep: (delta: number) => void;
  onZoomReset: () => void;
  onRotate: () => void;
}

export function AnnotatorToolbar({
  mode,
  color,
  zoom,
  rotation,
  onModeChange,
  onColorChange,
  onZoomStep,
  onZoomReset,
  onRotate,
}: AnnotatorToolbarProps) {
  return (
    <div className="annotator-toolbar" role="toolbar" aria-label="Инструменты разметки">
      <div className="annotator-toolgroup" aria-label="Режим разметки">
        <button
          type="button"
          className={`annotator-tool${mode === 'view' ? ' annotator-tool--active' : ''}`}
          aria-pressed={mode === 'view'}
          aria-label="Просмотр (V)"
          title="Просмотр (V)"
          onClick={() => onModeChange('view')}
        >
          <MousePointer2 size={15} aria-hidden="true" />
          <span>Просмотр</span>
        </button>
        <button
          type="button"
          className={`annotator-tool${mode === 'pin' ? ' annotator-tool--active' : ''}`}
          aria-pressed={mode === 'pin'}
          aria-label="Пин (P)"
          title="Пин (P)"
          onClick={() => onModeChange('pin')}
        >
          <MapPin size={15} aria-hidden="true" />
          <span>Пин</span>
        </button>
        <button
          type="button"
          className={`annotator-tool${mode === 'rect' ? ' annotator-tool--active' : ''}`}
          aria-pressed={mode === 'rect'}
          aria-label="Рамка (R)"
          title="Рамка (R)"
          onClick={() => onModeChange('rect')}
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
            onClick={() => onColorChange(swatch.value)}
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
          aria-label="Уменьшить (−)"
          title="Уменьшить (−)"
          disabled={zoom <= ZOOM_STEPS[0]}
          onClick={() => onZoomStep(-1)}
        >
          <ZoomOut size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="annotator-zoom-reset num"
          aria-label="Сбросить масштаб до 100% (0)"
          title="100% (0)"
          onClick={onZoomReset}
        >
          {Math.round(zoom * 100)}%
        </button>
        <button
          type="button"
          className="annotator-icon-btn"
          aria-label="Увеличить (+)"
          title="Увеличить (+)"
          disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]}
          onClick={() => onZoomStep(1)}
        >
          <ZoomIn size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="annotator-icon-btn"
          aria-label={`Повернуть на 90 градусов, сейчас ${rotation} градусов`}
          title="Повернуть на 90°"
          onClick={onRotate}
        >
          <RotateCw size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
