import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const RADIUS = 2;
const CHORD_Y = 0.5;
const HALF_AB = Math.sqrt(RADIUS * RADIUS - CHORD_Y * CHORD_Y);
const MIN_X = -1.5;
const MAX_X = 1.5;
const STEP = 0.05;
const INITIAL_X = 0.4;
const CD_ANGLE = (65 * Math.PI) / 180;
const UX = Math.cos(CD_ANGLE);
const UY = Math.sin(CD_ANGLE);

const numFormat = new Intl.NumberFormat('ru', { maximumFractionDigits: 2 });

function cdEndpoints(mx: number): { cx: number; cy: number; dx: number; dy: number; cm: number; md: number } {
  const bCoef = mx * UX + CHORD_Y * UY;
  const cCoef = mx * mx + CHORD_Y * CHORD_Y - RADIUS * RADIUS;
  const disc = Math.sqrt(Math.max(0, bCoef * bCoef - cCoef));
  const t1 = -bCoef - disc;
  const t2 = -bCoef + disc;
  return {
    cx: mx + t1 * UX,
    cy: CHORD_Y + t1 * UY,
    dx: mx + t2 * UX,
    dy: CHORD_Y + t2 * UY,
    cm: Math.abs(t1),
    md: Math.abs(t2),
  };
}

const intersectingChords: GeometryConstruction = {
  title: 'Произведение отрезков пересекающихся хорд',
  instruction: 'Перемещайте точку M вдоль хорды AB или используйте ползунок.',
  prompt: 'Сохраняется ли равенство AM · MB = CM · MD при перемещении точки M?',
  controlLabel: 'Положение точки M на хорде AB',
  min: MIN_X,
  max: MAX_X,
  step: STEP,
  initial: INITIAL_X,
  boundingBox: [-2.5, 2.45, 2.5, -2.45],
  describe(value: number) {
    const mx = Math.max(MIN_X, Math.min(MAX_X, value));
    const am = mx + HALF_AB;
    const mb = HALF_AB - mx;
    const { cm, md } = cdEndpoints(mx);
    return `AM·MB = ${numFormat.format(am)} · ${numFormat.format(mb)} = ${numFormat.format(am * mb)} | CM·MD = ${numFormat.format(cm)} · ${numFormat.format(md)} = ${numFormat.format(cm * md)}`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const fixedPoint = {
      fixed: true,
      highlight: false,
      size: 3,
      strokeColor: colors.ink,
      fillColor: colors.ink,
    };

    const center = board.create('point', [0, 0], {
      ...fixedPoint,
      name: 'O',
      strokeColor: colors.muted,
      fillColor: colors.muted,
      label: { ...label, strokeColor: colors.muted, offset: [-14, -14] },
    });

    board.create('circle', [center, RADIUS], {
      strokeColor: colors.muted,
      strokeWidth: 1.5,
      highlight: false,
    });

    const a = board.create('point', [-HALF_AB, CHORD_Y], {
      ...fixedPoint,
      name: 'A',
      label: { ...label, offset: [-18, 6] },
    });

    const b = board.create('point', [HALF_AB, CHORD_Y], {
      ...fixedPoint,
      name: 'B',
      label: { ...label, offset: [8, 6] },
    });

    const chordAB = board.create('segment', [a, b], {
      strokeColor: colors.ink,
      strokeWidth: 2,
      highlight: false,
    });

    const m = board.create('glider', [INITIAL_X, CHORD_Y, chordAB], {
      name: 'M',
      size: 6,
      strokeWidth: 2,
      strokeColor: colors.accent,
      fillColor: colors.accent,
      highlightStrokeColor: colors.accent,
      highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [6, -18] },
    });

    const c = board.create('point', [() => cdEndpoints(m.X()).cx, () => cdEndpoints(m.X()).cy], {
      ...fixedPoint,
      name: 'C',
      strokeColor: colors.accent,
      fillColor: colors.accent,
      label: { ...label, strokeColor: colors.accent, offset: [-14, -14] },
    });

    const d = board.create('point', [() => cdEndpoints(m.X()).dx, () => cdEndpoints(m.X()).dy], {
      ...fixedPoint,
      name: 'D',
      strokeColor: colors.accent,
      fillColor: colors.accent,
      label: { ...label, strokeColor: colors.accent, offset: [6, 8] },
    });

    board.create('segment', [c, d], {
      strokeColor: colors.accent,
      strokeWidth: 2,
      highlight: false,
    });

    const apply = (value: number) => {
      m.setPosition(JXG.COORDS_BY_USER, [value, CHORD_Y]);
      board.update();
    };

    m.on('drag', () => {
      onDrag(m.X());
    });

    return apply;
  },
} satisfies GeometryConstruction;

export default intersectingChords;
