import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import JXG from 'jsxgraph';
import { RotateCcw } from 'lucide-react';
import type { GeometryBlockSpec } from './geometry';
import './geometry-lesson.css';

const BASE_HALF = 3;
const HEIGHT = 2.4;
const MAX_X = 2.8;
const INITIAL_X = 2.2;
const STEP = 0.1;
const RIGHT_X = Math.sqrt(BASE_HALF ** 2 - HEIGHT ** 2);

function describeTriangle(x: number) {
  if (Math.abs(x - RIGHT_X) < 1e-8) return 'Прямоугольный · H совпадает с C';
  return x < RIGHT_X
    ? 'Тупоугольный · H вне треугольника'
    : 'Остроугольный · H внутри треугольника';
}

interface TriangleAltitudesProps extends Pick<GeometryBlockSpec, 'title' | 'prompt'> {
  backLink?: ReactNode;
}

export default function TriangleAltitudes({
  title = 'Высоты треугольника',
  prompt = 'Что произойдёт с точкой H, когда угол при вершине C станет тупым?',
  backLink,
}: TriangleAltitudesProps) {
  const headingId = useId();
  const Heading = backLink ? 'h1' : 'h3';
  const containerRef = useRef<HTMLDivElement>(null);
  const moveRef = useRef<((x: number) => void) | null>(null);
  const [x, setX] = useState(INITIAL_X);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const theme = getComputedStyle(container);
    const ink = theme.getPropertyValue('--ink').trim();
    const accent = theme.getPropertyValue('--accent').trim();
    const muted = theme.getPropertyValue('--ink-3').trim();
    const paper = theme.getPropertyValue('--surface').trim();
    // The JSXGraph declarations omit these two supported runtime flags.
    const options: Partial<JXG.BoardAttributes> & {
      keyboard: { enabled: boolean };
      zoom: JXG.ZoomOptions & { enabled: boolean };
    } = {
      boundingbox: [-3.65, 4.25, 3.65, -0.5],
      keepaspectratio: true,
      showNavigation: false,
      showCopyright: false,
      showInfobox: false,
      keyboard: { enabled: false },
      pan: { enabled: false },
      zoom: { enabled: false, wheel: false },
    };
    const board = JXG.JSXGraph.initBoard(container, options);

    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: ink, fontSize: 16 };
    const fixedVertex = {
      fixed: true, highlight: false, size: 3, strokeColor: ink, fillColor: ink, label,
    };
    const side = { strokeColor: ink, strokeWidth: 2, highlight: false };
    const altitude = { strokeColor: muted, strokeWidth: 1.5, dash: 2, highlight: false };

    const a = board.create('point', [-BASE_HALF, 0], {
      ...fixedVertex,
      name: 'A',
      label: { ...label, offset: [-17, -14] },
    });
    const b = board.create('point', [BASE_HALF, 0], {
      ...fixedVertex,
      name: 'B',
      label: { ...label, offset: [8, -14] },
    });
    const start = board.create('point', [0, HEIGHT], hidden);
    const end = board.create('point', [MAX_X, HEIGHT], hidden);
    const rail = board.create('segment', [start, end], { ...altitude, strokeWidth: 1, dash: 3 });
    const c = board.create('glider', [INITIAL_X, HEIGHT, rail], {
      name: 'C',
      size: 7,
      strokeWidth: 2,
      strokeColor: accent,
      fillColor: accent,
      highlightStrokeColor: accent,
      highlightFillColor: paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: accent, offset: [11, -16] },
    });

    const ab = board.create('segment', [a, b], side);
    const bc = board.create('segment', [b, c], side);
    const ca = board.create('segment', [c, a], side);
    const h = board.create('point', [
      () => c.X(),
      () => (BASE_HALF ** 2 - c.X() ** 2) / HEIGHT,
    ], {
      ...fixedVertex,
      name: 'H',
      size: 4,
      strokeColor: accent,
      fillColor: paper,
      label: { ...label, strokeColor: accent, offset: [-19, 13] },
    });

    for (const [vertex, opposite] of [[a, bc], [b, ca], [c, ab]] as const) {
      const foot = board.create('orthogonalprojection', [vertex, opposite], hidden);
      board.create('segment', [vertex, foot], altitude);
      board.create('segment', [foot, h], {
        ...altitude,
        visible: () => c.X() < RIGHT_X,
      });
      if (vertex !== c) {
        board.create('segment', [c, foot], {
          ...side,
          dash: 3,
          strokeWidth: 1,
          visible: () => c.X() < RIGHT_X,
        });
      }
    }

    const move = (next: number) => {
      c.setPosition(JXG.COORDS_BY_USER, [next, HEIGHT]);
      board.update();
      setX(next);
    };
    c.on('drag', () => move(Math.round(c.X() / STEP) * STEP));
    moveRef.current = move;

    return () => {
      moveRef.current = null;
      JXG.JSXGraph.freeBoard(board);
    };
  }, []);

  return (
    <section
      className={backLink ? 'geometry-lesson' : 'geometry-lesson geometry-lesson--embedded'}
      aria-labelledby={headingId}
    >
      <div className="geometry-lesson__header">
        <div>
          <Heading id={headingId} className="geometry-lesson__title">{title}</Heading>
          <p>Передвиньте вершину C и проследите, где пересекаются три высоты.</p>
        </div>
        {backLink}
      </div>

      <div className="geometry-lesson__layout">
        <div className="geometry-lesson__model">
          <div className="geometry-lesson__board jxgbox" ref={containerRef} aria-hidden="true" />
          <div className="geometry-lesson__controls">
            <p className="geometry-lesson__status" role="status">{describeTriangle(x)}</p>
            <label>
              <span>Положение вершины C</span>
              <input
                type="range"
                min={0}
                max={MAX_X}
                step={STEP}
                value={x}
                aria-valuetext={describeTriangle(x)}
                onChange={(event) => moveRef.current?.(event.currentTarget.valueAsNumber)}
              />
            </label>
            <button type="button" className="btn btn--secondary" onClick={() => moveRef.current?.(INITIAL_X)}>
              <RotateCcw size={16} aria-hidden="true" />
              Сбросить
            </button>
          </div>
        </div>

        <div className="geometry-lesson__notes">
          {backLink ? (
            <>
              <h2>Где окажется точка H?</h2>
              <p>
                Высота идёт из вершины под прямым углом к противоположной стороне или её продолжению.
                Точка пересечения высот H называется ортоцентром.
              </p>
            </>
          ) : null}
          <p className="geometry-lesson__question">{prompt}</p>
        </div>
      </div>
    </section>
  );
}
