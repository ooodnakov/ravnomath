import JXG from 'jsxgraph';
import type { GeometryColors, GeometryConstruction } from './types';

const X_VAL = 3;
const Y_VAL = 4;
const MIN = 0;
const MAX = 6;
const STEP = 0.5;
const INITIAL = 3;
const fmt = new Intl.NumberFormat('ru', { maximumFractionDigits: 2 });

function proj(x: number, y: number, z: number): [number, number] {
  return [y - 0.45 * x, z - 0.35 * x];
}

export default {
  title: 'Координаты точки M(x; y; z) и расстояние |OM|',
  instruction: 'Перетаскивайте точку M по вертикали или меняйте аппликату z ползунком.',
  prompt: 'При каком значении аппликаты z расстояние |OM| от начала координат до точки M(3; 4; z) равно 5?',
  controlLabel: 'Аппликата z',
  min: MIN,
  max: MAX,
  step: STEP,
  initial: INITIAL,
  boundingBox: [-2.6, 6.4, 5.6, -2.1],
  describe(value: number) {
    const z = Math.max(MIN, Math.min(MAX, value));
    const dist = Math.hypot(X_VAL, Y_VAL, z);
    return `M(${X_VAL}; ${Y_VAL}; ${fmt.format(z)}) · Проекция Mxy(${X_VAL}; ${Y_VAL}; 0) · |OM| = √(${X_VAL * X_VAL + Y_VAL * Y_VAL} + z²) ≈ ${fmt.format(dist)}`;
  },
  setup(board: JXG.Board, colors: GeometryColors, onDrag: (value: number) => void) {
    let zVal = INITIAL;
    const label = { display: 'internal' as const, strokeColor: colors.ink, fontSize: 15 };
    const hidden = { visible: false, fixed: true, name: '' };

    const pO = board.create('point', proj(0, 0, 0), {
      name: 'O', fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-16, 10] },
    });

    // 3D coordinate axes Ox, Oy, Oz
    const axX = board.create('point', proj(4.6, 0, 0), hidden);
    const axY = board.create('point', proj(0, 5.1, 0), hidden);
    const axZ = board.create('point', proj(0, 0, 6.0), hidden);
    board.create('arrow', [pO, axX], { strokeColor: colors.muted, strokeWidth: 1.3, highlight: false });
    board.create('arrow', [pO, axY], { strokeColor: colors.muted, strokeWidth: 1.3, highlight: false });
    board.create('arrow', [pO, axZ], { strokeColor: colors.muted, strokeWidth: 1.3, highlight: false });

    board.create('text', [proj(4.6, 0, 0)[0] - 0.3, proj(4.6, 0, 0)[1] - 0.25, 'x'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 14, strokeColor: colors.muted,
    });
    board.create('text', [proj(0, 5.1, 0)[0] - 0.1, proj(0, 5.1, 0)[1] - 0.28, 'y'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 14, strokeColor: colors.muted,
    });
    board.create('text', [proj(0, 0, 6.0)[0] + 0.18, proj(0, 0, 6.0)[1] - 0.15, 'z'], {
      display: 'internal', fixed: true, highlight: false, fontSize: 14, strokeColor: colors.muted,
    });

    // Projections in Oxy
    const [mxyX, mxyY] = proj(X_VAL, Y_VAL, 0);
    const pX = board.create('point', proj(X_VAL, 0, 0), {
      name: '3', fixed: true, highlight: false, size: 2.5, strokeColor: colors.muted, fillColor: colors.muted,
      label: { ...label, strokeColor: colors.muted, offset: [-16, 4] },
    });
    const pY = board.create('point', proj(0, Y_VAL, 0), {
      name: '4', fixed: true, highlight: false, size: 2.5, strokeColor: colors.muted, fillColor: colors.muted,
      label: { ...label, strokeColor: colors.muted, offset: [-4, 12] },
    });
    const pMxy = board.create('point', [mxyX, mxyY], {
      name: 'Mxy', fixed: true, highlight: false, size: 3, strokeColor: colors.ink, fillColor: colors.ink,
      label: { ...label, offset: [-10, -22] },
    });

    board.create('segment', [pX, pMxy], { strokeColor: colors.muted, strokeWidth: 1.3, dash: 2, highlight: false });
    board.create('segment', [pY, pMxy], { strokeColor: colors.muted, strokeWidth: 1.3, dash: 2, highlight: false });
    board.create('segment', [pO, pMxy], { strokeColor: colors.ink, strokeWidth: 1.6, dash: 2, highlight: false });

    // Vertical rail for M(3, 4, z)
    const railBot = board.create('point', proj(X_VAL, Y_VAL, MIN), hidden);
    const railTop = board.create('point', proj(X_VAL, Y_VAL, MAX), hidden);
    const rail = board.create('segment', [railBot, railTop], { visible: false });

    const pM = board.create('glider', [...proj(X_VAL, Y_VAL, INITIAL), rail], {
      name: 'M', size: 6, strokeWidth: 2, strokeColor: colors.accent, fillColor: colors.accent,
      highlightStrokeColor: colors.accent, highlightFillColor: colors.paper,
      precision: { mouse: 19, touch: 23, pen: 23, hasPoint: 23 },
      label: { ...label, strokeColor: colors.accent, offset: [10, 14] },
    });

    board.create('segment', [pMxy, pM], { strokeColor: colors.accent, strokeWidth: 2, dash: 2, highlight: false });
    board.create('segment', [pO, pM], { strokeColor: colors.accent, strokeWidth: 2.6, highlight: false });

    board.create('text', [mxyX + 0.25, () => mxyY + zVal / 2, () => `z = ${fmt.format(zVal)}`], {
      display: 'internal', fixed: true, highlight: false, fontSize: 14, strokeColor: colors.accent,
      visible: () => zVal > 0.05,
    });
    board.create('text', [0.22, () => Math.max(0.65, (mxyY + zVal) * 0.62 + 1.05), () => `|OM| ≈ ${fmt.format(Math.hypot(X_VAL, Y_VAL, zVal))}`], {
      display: 'internal', fixed: true, highlight: false, fontSize: 14, strokeColor: colors.accent,
    });

    const apply = (value: number) => {
      zVal = Math.max(MIN, Math.min(MAX, value));
      pM.setPosition(JXG.COORDS_BY_USER, proj(X_VAL, Y_VAL, zVal));
      board.update();
    };

    pM.on('drag', () => {
      const clamped = Math.max(MIN, Math.min(MAX, pM.Y() - mxyY));
      zVal = clamped;
      onDrag(clamped);
    });

    return apply;
  },
} satisfies GeometryConstruction;
