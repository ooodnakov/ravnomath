import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const BASE_HALF = 3.4;
const HEIGHT = 3.0;
const MAX_X = 3.1;
const INITIAL_X = 2.5;
const STEP = 0.1;
const RIGHT_X = Math.sqrt(BASE_HALF ** 2 - HEIGHT ** 2);

function describeTriangle(x: number) {
  if (Math.abs(x - RIGHT_X) < 1e-8) return 'Прямоугольный · H совпадает с C';
  return x < RIGHT_X
    ? 'Тупоугольный · H вне треугольника'
    : 'Остроугольный · H внутри треугольника';
}

export default {
  title: 'Высоты треугольника',
  instruction: 'Передвиньте вершину C и проследите, где пересекаются три высоты.',
  prompt: 'Что произойдёт с точкой H, когда угол при вершине C станет тупым?',
  controlLabel: 'Положение вершины C',
  min: 0,
  max: MAX_X,
  step: STEP,
  initial: INITIAL_X,
  boundingBox: [-3.95, 4.2, 3.95, -0.52],
  describe: describeTriangle,
  setup(board, { ink, accent, muted, paper }, onDrag) {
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
      label: { ...label, strokeColor: accent, offset: [11, 16] },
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
      size: 4.5,
      strokeWidth: 2,
      strokeColor: accent,
      fillColor: paper,
      label: { ...label, strokeColor: accent, offset: [-24, -5] },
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

    c.on('drag', () => onDrag(c.X()));
    return (next) => {
      c.setPosition(JXG.COORDS_BY_USER, [next, HEIGHT]);
      board.update();
    };
  },
} satisfies GeometryConstruction;
