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
}

export default function GeometryModel({
  construction,
  title,
  prompt,
  backLink,
}: GeometryModelProps) {
  const model = constructions[construction];
  const headingId = useId();
  const Heading = backLink ? 'h1' : 'h3';
  const containerRef = useRef<HTMLDivElement>(null);
  const moveRef = useRef<((x: number) => void) | null>(null);
  const [value, setValue] = useState(model.initial);
  const description = model.describe(value);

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
      className={backLink ? 'geometry-lesson' : 'geometry-lesson geometry-lesson--embedded'}
      aria-labelledby={headingId}
    >
      <div className="geometry-lesson__header">
        <div>
          <Heading id={headingId} className="geometry-lesson__title">{title ?? model.title}</Heading>
          <p>{model.instruction}</p>
        </div>
        {backLink}
      </div>

      <div className="geometry-lesson__layout">
        <div className="geometry-lesson__model">
          <div className="geometry-lesson__board jxgbox" ref={containerRef} aria-hidden="true" />
          <div className="geometry-lesson__controls">
            <p className="geometry-lesson__status" role="status">{description}</p>
            <label>
              <span>{model.controlLabel}</span>
              <input
                type="range"
                min={model.min}
                max={model.max}
                step={model.step}
                value={value}
                aria-valuetext={description}
                onChange={(event) => moveRef.current?.(event.currentTarget.valueAsNumber)}
              />
            </label>
            <button type="button" className="btn btn--secondary" onClick={() => moveRef.current?.(model.initial)}>
              <RotateCcw size={16} aria-hidden="true" />
              Сбросить
            </button>
          </div>
        </div>

        <div className="geometry-lesson__notes">
          {backLink && construction === 'triangle-altitudes' ? (
            <>
              <h2>Где окажется точка H?</h2>
              <p>
                Высота идёт из вершины под прямым углом к противоположной стороне или её продолжению.
                Точка пересечения высот H называется ортоцентром.
              </p>
            </>
          ) : null}
          <p className="geometry-lesson__question">{prompt ?? model.prompt}</p>
        </div>
      </div>
    </section>
  );
}
