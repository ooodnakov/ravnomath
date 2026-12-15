import JXG from 'jsxgraph';
import type { GeometryConstruction } from './types';

const AX = -2.0;
const AY = -0.3;
const BX = 2.0;
const BY = 0.3;
const CX = 0.0;
const MIN_Y = -2.0;
const MAX_Y = 2.0;
const INITIAL_Y = 1.5;
const STEP = 0.1;

const numFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });

function planeCorners(cy: number): [number, number][] {
  const ux = BX - AX;
  const uy = BY - AY;
  const vx = 0.45;
  const vy = cy;
  return [
    [AX - 0.18 * ux - 0.25 * vx, AY - 0.18 * uy - 0.25 * vy],
    [BX + 0.18 * ux - 0.25 * vx, BY + 0.18 * uy - 0.25 * vy],
    [BX + 0.18 * ux + 1.35 * vx, BY + 0.18 * uy + 1.35 * vy],
    [AX - 0.18 * ux + 1.35 * vx, AY - 0.18 * uy + 1.35 * vy],
  ];
}

export default {
  title: 'Аксиома A₁: плоскость через три точки',
  instruction: 'Перемещайте точку C вдоль вертикальной направляющей и наблюдайте за положением плоскости α.',
  prompt: 'Что происходит с плоскостью α в момент, когда точка C попадает на прямую AB?',
  controlLabel: 'Положение точки C',
  min: MIN_Y,
  max: MAX_Y,
  step: STEP,
  initial: INITIAL_Y,
  boundingBox: [-3.3, 3.6, 3.6, -3.5],
  describe(value: number) {
    if (Math.abs(value) < 0.08) {
      return 'Точки A, B, C лежат на одной прямой — через них проходит бесконечно много плоскостей';
    }
    return `Отклонение C от прямой AB: ${numFormat.format(Math.abs(value))} · точки не коллинеарны, плоскость α единственна`;
  },
  setup(board: JXG.Board, colors, onDrag: (value: number) => void) {
    const hidden = { visible: false, fixed: true, name: '' };
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const fixedPt = {
      fixed: true, highlight: false, size: 3.5, strokeColor: colors.ink, fillColor: colors.ink, label,
    };

    const a = board.create('point', [AX, AY], {
      ...fixedPt, name: 'A', label: { ...label, offset: [-16, -14] },
    });
    const b = board.create('point', [BX, BY], {
      ...fixedPt, name: 'B', label: { ...label, offset: [8, -14] },
    });

    const railStart = board.create('point', [CX, MIN_Y], hidden);
    const railEnd = board.create('point', [CX, MAX_Y], hidden);
    const rail = board.create('segment', [railStart, railEnd], {
      strokeColor: colors.muted, strokeWidth: 1.3, dash: 2, highlight: false,
    });

    const c = board.create('glider', [CX, INITIAL_Y, rail], {
      name: 'C',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [10, 8] },
    });

    const p0 = board.create('point', [() => planeCorners(c.Y())[0][0], () => planeCorners(c.Y())[0][1]], hidden);
    const p1 = board.create('point', [() => planeCorners(c.Y())[1][0], () => planeCorners(c.Y())[1][1]], hidden);
    const p2 = board.create('point', [() => planeCorners(c.Y())[2][0], () => planeCorners(c.Y())[2][1]], hidden);
    const p3 = board.create('point', [() => planeCorners(c.Y())[3][0], () => planeCorners(c.Y())[3][1]], hidden);

    board.create('polygon', [p0, p1, p2, p3], {
      fillColor: colors.accentSoft,
      fillOpacity: 0.45,
      borders: { strokeColor: colors.muted, strokeWidth: 1.4, highlight: false },
      highlight: false,
    });

    board.create('line', [a, b], {
      strokeColor: colors.ink, strokeWidth: 1.8, highlight: false,
    });
    board.create('segment', [a, c], {
      strokeColor: colors.accent, strokeWidth: 1.8, dash: 2, highlight: false,
    });
    board.create('segment', [b, c], {
      strokeColor: colors.accent, strokeWidth: 1.8, dash: 2, highlight: false,
    });

    board.create('text', [
      () => planeCorners(c.Y())[3][0] + 0.28,
      () => planeCorners(c.Y())[3][1] + (c.Y() >= 0 ? -0.32 : 0.32),
      'α',
    ], {
      display: 'internal', fontSize: 16, strokeColor: colors.accent, highlight: false, fixed: true,
    });

    c.on('drag', () => {
      const clamped = Math.max(MIN_Y, Math.min(MAX_Y, c.Y()));
      onDrag(clamped);
    });

    return (value: number) => {
      c.setPosition(JXG.COORDS_BY_USER, [CX, value]);
      board.update();
    };
  },
} satisfies GeometryConstruction;
