import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const MIN_X = -3.0;
const MAX_X = 2.0;
const INITIAL_X = -2.2;
const BX = -1.6;
const BY = -1.4;

function yForX(x: number): number {
  return 0.4 + 0.45 * x;
}

const construction: GeometryConstruction = {
  title: 'Осевая симметрия относительно прямой',
  instruction: 'Перемещайте точку A и следите за положением симметричной ей точки A₁.',
  prompt: 'Как расположены отрезок AA₁ и ось симметрии l, и что происходит с отрезком AB при отражении?',
  controlLabel: 'Координата точки A',
  min: MIN_X,
  max: MAX_X,
  step: 0.1,
  initial: INITIAL_X,
  boundingBox: [-3.9, 2.5, 3.9, -2.5],
  describe(value: number) {
    const dist = Math.abs(value);
    if (dist < 0.05) {
      return 'Точка A лежит на оси l и совпадает с точкой A₁';
    }
    return `Расстояние от A до оси l равно ${dist.toFixed(1)} · Расстояние от A₁ до оси l равно ${dist.toFixed(1)}`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const fixedVertex = {
      fixed: true, highlight: false, size: 3.5, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const axisTop = board.create('point', [0, 2.25], hidden);
    const axisBottom = board.create('point', [0, -2.25], hidden);
    board.create('segment', [axisBottom, axisTop], {
      strokeColor: colors.ink, strokeWidth: 2, highlight: false,
    });
    board.create('text', [0.16, 2.05, 'l'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 15, strokeColor: colors.muted,
    });

    const railStart = board.create('point', [MIN_X, yForX(MIN_X)], hidden);
    const railEnd = board.create('point', [MAX_X, yForX(MAX_X)], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted, strokeWidth: 1, dash: 3, highlight: false,
    });

    const a = board.create('glider', [INITIAL_X, yForX(INITIAL_X), rail], {
      name: 'A',
      size: 6.5,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [-16, 12] },
    });

    const a1 = board.create('point', [() => -a.X(), () => a.Y()], {
      ...fixedVertex,
      name: 'A₁',
      size: 4.5,
      strokeColor: colors.accent,
      fillColor: colors.paper,
      strokeWidth: 2,
      label: { ...label, strokeColor: colors.accent, offset: [8, 12] },
    });

    const m = board.create('point', [0, () => a.Y()], {
      ...fixedVertex,
      name: 'M',
      size: 3,
      visible: () => Math.abs(a.X()) > 0.15,
      label: { ...label, offset: [8, -14] },
    });

    const b = board.create('point', [BX, BY], {
      ...fixedVertex, name: 'B', label: { ...label, offset: [-16, -14] },
    });
    const b1 = board.create('point', [-BX, BY], {
      ...fixedVertex, name: 'B₁', label: { ...label, offset: [8, -14] },
    });

    board.create('segment', [a, a1], {
      strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false,
    });
    board.create('segment', [b, b1], {
      strokeColor: colors.muted, strokeWidth: 1.2, dash: 2, highlight: false,
    });
    board.create('segment', [a, b], {
      strokeColor: colors.ink, strokeWidth: 2, highlight: false,
    });
    board.create('segment', [a1, b1], {
      strokeColor: colors.accent, strokeWidth: 2, highlight: false,
    });

    board.create('nonreflexangle', [a, m, axisTop], {
      name: '',
      radius: 0.24,
      fillColor: colors.accentSoft,
      fillOpacity: 0.45,
      strokeColor: colors.muted,
      visible: () => Math.abs(a.X()) > 0.35,
    });

    const apply = (next: number) => {
      a.setPosition(JXG.COORDS_BY_USER, [next, yForX(next)]);
      board.update();
    };

    a.on('drag', () => onDrag(a.X()));

    return apply;
  },
};

export default construction;
