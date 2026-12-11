import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const BASE_C = 4.0;
const SIDE_B = 2.8;
const AX = -2.0;
const BX = 2.0;
const BASE_Y = -0.5;
const MIN_A = 0.8;
const MAX_A = 6.2;
const INITIAL_A = 3.4;

const RAIL_X = -2.5;
const RAIL_W = 5.0;
const RAIL_Y = -3.85;

function intersectUpper(aLen: number): { x: number; y: number } | null {
  const dx = (BASE_C * BASE_C + SIDE_B * SIDE_B - aLen * aLen) / (2 * BASE_C);
  const hSq = SIDE_B * SIDE_B - dx * dx;
  if (hSq <= 1e-6) return null;
  return { x: AX + dx, y: BASE_Y + Math.sqrt(hSq) };
}

const construction: GeometryConstruction = {
  title: 'Построение треугольника по трём сторонам',
  instruction: 'Изменяйте длину стороны a с помощью шкалы и следите за пересечением окружностей.',
  prompt: 'При каком значении стороны a окружности с центрами A и B перестают пересекаться?',
  controlLabel: 'Длина стороны a (радиус из B)',
  min: MIN_A,
  max: MAX_A,
  step: 0.1,
  initial: INITIAL_A,
  boundingBox: [-5.4, 3.8, 8.6, -4.6],
  describe(value: number) {
    const a = Number(value.toFixed(1));
    if (a <= BASE_C - SIDE_B + 1e-6) {
      return `c = 4.0, b = 2.8, a = ${a.toFixed(1)} · Сумма a + b ≤ c, треугольник не существует`;
    }
    return `c = 4.0, b = 2.8, a = ${a.toFixed(1)} · Окружности пересекаются в точке C`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    let sideA = INITIAL_A;
    const current = () => sideA;
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const fixedVertex = {
      fixed: true, highlight: false, size: 3.5, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const a = board.create('point', [AX, BASE_Y], {
      ...fixedVertex, name: 'A', label: { ...label, offset: [-16, -14] },
    });
    const b = board.create('point', [BX, BASE_Y], {
      ...fixedVertex, name: 'B', label: { ...label, offset: [8, -14] },
    });

    board.create('segment', [a, b], { strokeColor: colors.ink, strokeWidth: 2.2, highlight: false });

    board.create('circle', [a, SIDE_B], {
      strokeColor: colors.muted, strokeWidth: 1.5, dash: 2, highlight: false,
    });
    board.create('circle', [b, () => current()], {
      strokeColor: colors.accent, strokeWidth: 1.5, dash: 2, highlight: false,
    });

    const c = board.create('point', [
      () => intersectUpper(current())?.x ?? AX,
      () => intersectUpper(current())?.y ?? BASE_Y,
    ], {
      ...fixedVertex,
      name: 'C',
      size: 4.5,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      visible: () => intersectUpper(current()) !== null,
      label: { ...label, strokeColor: colors.accent, offset: [-6, 15] },
    });

    board.create('segment', [a, c], {
      strokeColor: colors.ink,
      strokeWidth: 2,
      highlight: false,
      visible: () => intersectUpper(current()) !== null,
    });
    board.create('segment', [b, c], {
      strokeColor: colors.accent,
      strokeWidth: 2,
      highlight: false,
      visible: () => intersectUpper(current()) !== null,
    });

    const railStart = board.create('point', [RAIL_X, RAIL_Y], hidden);
    const railEnd = board.create('point', [RAIL_X + RAIL_W, RAIL_Y], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted, strokeWidth: 2, highlight: false,
    });
    const slider = board.create('glider', [
      RAIL_X + RAIL_W * ((INITIAL_A - MIN_A) / (MAX_A - MIN_A)),
      RAIL_Y,
      rail,
    ], {
      name: '',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
    });

    board.create('text', [RAIL_X, RAIL_Y - 0.4, 'a'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 14, strokeColor: colors.muted,
    });

    const apply = (next: number) => {
      sideA = next;
      slider.setPosition(JXG.COORDS_BY_USER, [
        RAIL_X + RAIL_W * ((next - MIN_A) / (MAX_A - MIN_A)),
        RAIL_Y,
      ]);
      board.update();
    };

    slider.on('drag', () => {
      const raw = MIN_A + ((slider.X() - RAIL_X) / RAIL_W) * (MAX_A - MIN_A);
      sideA = raw;
      onDrag(raw);
    });

    return apply;
  },
};

export default construction;
