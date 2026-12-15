import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const R1 = 2.0;
const R2 = 1.2;
const MIN_D = 0.0;
const MAX_D = 4.0;
const STEP = 0.1;
const INITIAL_D = 2.4;
const EPS = 0.04;

const numFormat = new Intl.NumberFormat('ru', { maximumFractionDigits: 1 });

function intersectionCoords(d: number): { hasAny: boolean; hasTwo: boolean; x: number; h: number } {
  const diff = Math.abs(R1 - R2);
  const sum = R1 + R2;
  if (d < 0.001 || d < diff - EPS || d > sum + EPS) {
    return { hasAny: false, hasTwo: false, x: 0, h: 0 };
  }
  const clampedD = Math.min(sum, Math.max(diff, d));
  const x = (clampedD * clampedD - R2 * R2 + R1 * R1) / (2 * clampedD);
  const h = Math.sqrt(Math.max(0, R1 * R1 - x * x));
  const hasTwo = d > diff + EPS && d < sum - EPS;
  return { hasAny: true, hasTwo, x, h };
}

const twoCirclesIntersection: GeometryConstruction = {
  title: 'Взаимное расположение двух окружностей',
  instruction: 'Перемещайте центр O₂ вдоль линии центров или меняйте расстояние d ползунком.',
  prompt: 'При каких значениях расстояния d окружности имеют 2, 1 или 0 общих точек?',
  controlLabel: 'Расстояние между центрами d (R = 2, r = 1,2)',
  min: MIN_D,
  max: MAX_D,
  step: STEP,
  initial: INITIAL_D,
  boundingBox: [-2.5, 2.5, 5.7, -2.5],
  describe(value: number) {
    const d = Math.max(MIN_D, Math.min(MAX_D, value));
    const sum = R1 + R2;
    const diff = R1 - R2;
    const dStr = numFormat.format(d);
    if (d > sum + EPS) {
      return `d = ${dStr} > R + r (3,2) · 0 общих точек (окружности лежат одна вне другой)`;
    }
    if (Math.abs(d - sum) <= EPS) {
      return `d = ${dStr} = R + r (3,2) · 1 общая точка (внешнее касание)`;
    }
    if (d > diff + EPS) {
      return `d = ${dStr} (0,8 < d < 3,2) · 2 общие точки (окружности пересекаются)`;
    }
    if (Math.abs(d - diff) <= EPS) {
      return `d = ${dStr} = R − r (0,8) · 1 общая точка (внутреннее касание)`;
    }
    return `d = ${dStr} < R − r (0,8) · 0 общих точек (меньшая окружность внутри большей)`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const hidden = { visible: false, fixed: true, name: '' };

    const o1 = board.create('point', [0, 0], {
      name: 'O₁',
      fixed: true,
      highlight: false,
      size: 3,
      strokeColor: colors.ink,
      fillColor: colors.ink,
      label: { ...label, offset: [-26, -18] },
    });

    board.create('circle', [o1, R1], {
      strokeColor: colors.ink,
      strokeWidth: 2,
      highlight: false,
    });

    const trackStart = board.create('point', [MIN_D, 0], hidden);
    const trackEnd = board.create('point', [MAX_D, 0], hidden);
    const track = board.create('segment', [trackStart, trackEnd], {
      strokeColor: colors.muted,
      strokeWidth: 1.5,
      dash: 2,
      highlight: false,
    });

    const o2 = board.create('glider', [INITIAL_D, 0, track], {
      name: 'O₂',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [10, -18] },
    });

    board.create('circle', [o2, R2], {
      strokeColor: colors.accent,
      strokeWidth: 2,
      highlight: false,
    });

    board.create('segment', [o1, o2], {
      strokeColor: colors.accent,
      strokeWidth: 1.5,
      highlight: false,
    });

    const p = board.create('point', [() => intersectionCoords(o2.X()).x, () => intersectionCoords(o2.X()).h], {
      name: 'A',
      fixed: true,
      highlight: false,
      size: 4,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      visible: () => intersectionCoords(o2.X()).hasAny,
      label: { ...label, strokeColor: colors.accent, offset: [10, 14] },
    });

    const q = board.create('point', [() => intersectionCoords(o2.X()).x, () => -intersectionCoords(o2.X()).h], {
      name: 'B',
      fixed: true,
      highlight: false,
      size: 4,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      visible: () => intersectionCoords(o2.X()).hasTwo,
      label: { ...label, strokeColor: colors.accent, offset: [10, -20] },
    });

    board.create('segment', [p, q], {
      strokeColor: colors.muted,
      strokeWidth: 1.5,
      dash: 2,
      highlight: false,
      visible: () => intersectionCoords(o2.X()).hasTwo,
    });

    const apply = (value: number) => {
      o2.setPosition(JXG.COORDS_BY_USER, [value, 0]);
      board.update();
    };

    o2.on('drag', () => {
      onDrag(o2.X());
    });

    return apply;
  },
} satisfies GeometryConstruction;

export default twoCirclesIntersection;
