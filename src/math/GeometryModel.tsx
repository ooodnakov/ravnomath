import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import JXG from 'jsxgraph';
import { RotateCcw } from 'lucide-react';
import type { GeometryBlockSpec } from './geometry';
import type { GeometryConstruction } from './geometry-constructions/types';
import triangleAltitudes from './geometry-constructions/triangle-altitudes';
import pythagoreanSquares from './geometry-constructions/pythagorean-squares';
import similarTriangles from './geometry-constructions/similar-triangles';
import inscribedAngle from './geometry-constructions/inscribed-angle';
import './geometry-lesson.css';

const constructions: Record<GeometryBlockSpec['construction'], GeometryConstruction> = {
  'triangle-altitudes': triangleAltitudes,
  'pythagorean-squares': pythagoreanSquares,
  'similar-triangles': similarTriangles,
  'inscribed-angle': inscribedAngle,
};

interface GeometryModelProps extends GeometryBlockSpec {
  backLink?: ReactNode;
  standalone?: boolean;
}

export default function GeometryModel({
  construction,
  title,
  prompt,
  backLink,
  standalone,
}: GeometryModelProps) {
  const model = constructions[construction];
  const headingId = useId();
  const isStandalone = Boolean(standalone || backLink);
  const Heading = isStandalone ? 'h1' : 'h3';
  const containerRef = useRef<HTMLDivElement>(null);
  const moveRef = useRef<((x: number) => void) | null>(null);
  const [value, setValue] = useState(model.initial);
  const description = model.describe(value);

  useEffect(() => {
    setValue(model.initial);
  }, [model]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const theme = getComputedStyle(container);
    const ink = theme.getPropertyValue('--ink').trim();
    const accent = theme.getPropertyValue('--accent').trim();
    const muted = theme.getPropertyValue('--ink-3').trim();
    const paper = theme.getPropertyValue('--surface').trim();
    const accentSoft = theme.getPropertyValue('--accent-soft').trim();
    // The JSXGraph declarations omit these two supported runtime flags.
    const options: Partial<JXG.BoardAttributes> & {
      keyboard: { enabled: boolean };
      zoom: JXG.ZoomOptions & { enabled: boolean };
    } = {
      boundingbox: model.boundingBox,
      keepaspectratio: true,
      showNavigation: false,
      showCopyright: false,
      showInfobox: false,
      keyboard: { enabled: false },
      pan: { enabled: false },
      zoom: { enabled: false, wheel: false },
    };
    const board = JXG.JSXGraph.initBoard(container, options);

    const update = model.setup(board, { ink, accent, muted, paper, accentSoft }, (position) => {
      const snapped = model.min + Math.round((position - model.min) / model.step) * model.step;
      const next = Number(Math.min(model.max, Math.max(model.min, snapped)).toFixed(8));
      moveRef.current?.(next);
    });
    moveRef.current = (next) => {
      update(next);
      setValue(next);
    };
    return () => {
      moveRef.current = null;
      JXG.JSXGraph.freeBoard(board);
    };
  }, [model]);

  return (
    <section
      className={isStandalone ? 'geometry-lesson' : 'geometry-lesson geometry-lesson--embedded'}
      aria-labelledby={headingId}
    >
      <div className="geometry-lesson__header">
        <div className="geometry-lesson__header-copy">
          <Heading id={headingId} className="geometry-lesson__title">{title ?? model.title}</Heading>
          <p className="geometry-lesson__instruction">{model.instruction}</p>
        </div>
        {backLink}
      </div>

      <div className="geometry-lesson__layout">
        <div className="geometry-lesson__model">
          <div className="geometry-lesson__board jxgbox" ref={containerRef} aria-hidden="true" />
          <div className="geometry-lesson__controls">
            <div className="geometry-lesson__status-row">
              <p className="geometry-lesson__status" role="status">
                <span className="geometry-lesson__status-dot" aria-hidden="true" />
                <span>{description}</span>
              </p>
            </div>
            <div className="geometry-lesson__slider-row">
              <label className="geometry-lesson__slider-field">
                <span className="geometry-lesson__slider-label">{model.controlLabel}</span>
                <input
                  className="geometry-lesson__range"
                  type="range"
                  min={model.min}
                  max={model.max}
                  step={model.step}
                  value={value}
                  aria-valuetext={description}
                  onChange={(event) => moveRef.current?.(event.currentTarget.valueAsNumber)}
                />
              </label>
              <button
                type="button"
                className="btn btn--secondary geometry-lesson__reset"
                onClick={() => moveRef.current?.(model.initial)}
              >
                <RotateCcw size={16} aria-hidden="true" />
                <span>Сбросить</span>
              </button>
            </div>
          </div>
        </div>

        <aside className="geometry-lesson__notes" aria-label="Пояснение к модели">
          {isStandalone && construction === 'triangle-altitudes' ? (
            <div className="geometry-lesson__study">
              <h2 className="geometry-lesson__notes-title">Где окажется точка H?</h2>
              <p className="geometry-lesson__notes-text">
                Высота идёт из вершины под прямым углом к противоположной стороне или её продолжению.
                Точка пересечения высот H называется ортоцентром.
              </p>
              <dl className="geometry-lesson__legend">
                <div className="geometry-lesson__legend-row">
                  <dt>
                    <span className="geometry-lesson__swatch geometry-lesson__swatch--solid" aria-hidden="true" />
                    Стороны
                  </dt>
                  <dd>Треугольник ABC</dd>
                </div>
                <div className="geometry-lesson__legend-row">
                  <dt>
                    <span className="geometry-lesson__swatch geometry-lesson__swatch--dashed" aria-hidden="true" />
                    Высоты
                  </dt>
                  <dd>Перпендикуляры и продолжения</dd>
                </div>
              </dl>
            </div>
          ) : null}
          <div className="geometry-lesson__question">
            <span className="geometry-lesson__question-label">Наблюдение</span>
            <p className="geometry-lesson__question-text">{prompt ?? model.prompt}</p>
          </div>
        </aside>
      </div>
    </section>
  );
}
